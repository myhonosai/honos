import {
  ORGANIZATION_PROGRAM_TAKE_UPDATE_COMMAND, PROGRAM_COMMANDS, validateProgramId, verifyOrganizationLocationResult, verifySchoolOrganizationPrograms,
  type OrganizationLocationResult, type SchoolOrganizationPrograms, validateProgramVersionInput, validateReorderProgramsInput, validateUpdateProgramInput, verifyManagedProgram,
  verifyProgramList, type ManagedProgram, type ProgramList, type ReorderProgramsInput, type UpdateProgramInput,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';
import { AddProgramError, programApi } from '../class-series/add-program';
import type { CardScope, Owned } from './cards-http';

/**
 * Calendar settings → Programs: list every program (archived too), add one (the existing program.create command), change its
 * details, put the active ones in order, archive and restore it. Every command sends its own X-HON-Human-Command and Idempotency-Key; the server checks
 * program.manage, the version and every field again.
 */
export type ProgramErrorKind = 'SESSION' | 'DENIED' | 'GONE' | 'CHANGED' | 'EXISTS' | 'ORG_LOCKED' | 'INVALID' | 'RATE' | 'UNKNOWN';
export class ProgramError extends Error { constructor(readonly kind: ProgramErrorKind) { super(kind); } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const RESPONSE_MAX = 2_000_000;
function id(value: string): string { if (!UUID.test(value)) throw new ProgramError('INVALID'); return value.toLowerCase(); }
const base = (scope: CardScope) => `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/programs`;
function checked<T>(validate: () => T): T { try { return validate(); } catch { throw new ProgramError('INVALID'); } }

/** What a refused answer means. Only these exact answers are definitive; anything else is UNKNOWN (same key may be resent). */
export function programErrorKind(status: number, code: string | null): ProgramErrorKind {
  if ((status === 409 || status === 403) && code === 'ORGANIZATION_LOCKED') return 'ORG_LOCKED';
  if (status === 403) return 'DENIED';
  if (status === 404) return 'GONE';
  if (status === 400) return 'INVALID';
  if (status === 429) return 'RATE';
  if (status === 409 && code === 'VERSION_CONFLICT') return 'CHANGED';
  if (status === 409 && (code === 'PROGRAM_NAME_EXISTS' || code === 'ORGANIZATION_CRM_PROGRAM_NAME_EXISTS')) return 'EXISTS';
  if (status === 409 && code === 'IDEMPOTENCY_KEY_REUSED') return 'INVALID';
  return 'UNKNOWN';
}
const codeOf = (v: unknown): string | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const inner = o.message && typeof o.message === 'object' ? (o.message as Record<string, unknown>).code : undefined;
  return typeof o.code === 'string' ? o.code : typeof inner === 'string' ? inner : null;
};

async function exchange<T>(path: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned, command?: Readonly<{ name: string; body: unknown; key: string }>): Promise<T> {
  if (command && !UUID.test(command.key)) throw new ProgramError('INVALID');
  let r: Response;
  try {
    r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name, 'Idempotency-Key': command.key } : {}) },
      ...(command ? { body: JSON.stringify(command.body) } : {}) });
  } catch (error) { if (signal.aborted) throw error; throw new ProgramError('UNKNOWN'); }
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new ProgramError('SESSION'); }
  let value: unknown = null;
  if (!r.redirected && JSON_TYPE.test(r.headers.get('content-type') ?? '')) {
    const text = await r.text();
    if (text.length > RESPONSE_MAX) throw new ProgramError('UNKNOWN');
    try { value = JSON.parse(text) as unknown; } catch { value = null; }
  }
  if (r.status !== 200) throw new ProgramError(programErrorKind(r.status, codeOf(value)));
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data')) throw new Error('shape');
    return verify((value as { data: unknown }).data);
  } catch { throw new ProgramError('UNKNOWN'); }
}

export interface ProgramsApi {
  list(scope: CardScope, signal: AbortSignal, owned: Owned): Promise<ProgramList>;
  create(scope: CardScope, name: string, key: string, signal: AbortSignal, owned: Owned): Promise<{ programId: string; name: string }>;
  update(scope: CardScope, programId: string, input: UpdateProgramInput, key: string, signal: AbortSignal, owned: Owned): Promise<ManagedProgram>;
  archive(scope: CardScope, programId: string, expectedVersion: number, key: string, signal: AbortSignal, owned: Owned): Promise<ManagedProgram>;
  restore(scope: CardScope, programId: string, expectedVersion: number, key: string, signal: AbortSignal, owned: Owned): Promise<ManagedProgram>;
  reorder(scope: CardScope, programs: ReorderProgramsInput['programs'], key: string, signal: AbortSignal, owned: Owned): Promise<ProgramList>;
  /** 0746: programs here that came from the organization (Locked or Starting point). */
  organization?(scope: CardScope, signal: AbortSignal, owned: Owned): Promise<SchoolOrganizationPrograms>;
  takeOrganizationUpdate?(scope: CardScope, programId: string, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationLocationResult>;
}

const sameProgram = (programId: string) => (v: unknown) => { const p = verifyManagedProgram(v); if (p.programId !== programId) throw new Error('other'); return p; };
function version(scope: CardScope, programId: string, expectedVersion: number, key: string, signal: AbortSignal, owned: Owned, action: 'archive' | 'restore') {
  return Promise.resolve().then(() => {
    const pid = checked(() => validateProgramId(programId)), body = checked(() => validateProgramVersionInput({ expectedVersion }));
    return exchange(`${base(scope)}/${pid}/${action}`, sameProgram(pid), signal, owned, { name: PROGRAM_COMMANDS[action], body, key });
  });
}

export const programsApi: ProgramsApi = {
  list(scope, signal, owned) { return Promise.resolve().then(() => exchange(base(scope), verifyProgramList, signal, owned)); },
  async create(scope, name, key, signal, owned) {
    try { return await programApi.create(scope, name, key, signal, owned); }
    catch (error) {
      const kind = error instanceof AddProgramError ? error.kind : 'UNKNOWN';
      throw new ProgramError(kind);
    }
  },
  update(scope, programId, input, key, signal, owned) {
    return Promise.resolve().then(() => {
      const pid = checked(() => validateProgramId(programId)), body = checked(() => validateUpdateProgramInput(input));
      return exchange(`${base(scope)}/${pid}/update`, sameProgram(pid), signal, owned, { name: PROGRAM_COMMANDS.update, body, key });
    });
  },
  archive(scope, programId, expectedVersion, key, signal, owned) { return version(scope, programId, expectedVersion, key, signal, owned, 'archive'); },
  restore(scope, programId, expectedVersion, key, signal, owned) { return version(scope, programId, expectedVersion, key, signal, owned, 'restore'); },
  reorder(scope, programs, key, signal, owned) {
    return Promise.resolve().then(() => {
      const body = checked(() => validateReorderProgramsInput({ programs }));
      return exchange(`${base(scope)}/reorder`, verifyProgramList, signal, owned, { name: PROGRAM_COMMANDS.reorder, body, key });
    });
  },
  organization(scope, signal, owned) { return Promise.resolve().then(() => exchange(`${base(scope)}/organization`, verifySchoolOrganizationPrograms, signal, owned)); },
  takeOrganizationUpdate(scope, programId, key, signal, owned) {
    return Promise.resolve().then(() => {
      const pid = checked(() => validateProgramId(programId));
      return exchange(`${base(scope)}/${pid}/take-organization-update`, verifyOrganizationLocationResult, signal, owned,
        { name: ORGANIZATION_PROGRAM_TAKE_UPDATE_COMMAND, body: {}, key });
    });
  },
};
