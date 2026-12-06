import {
  SCHOOL_SOP_ACKNOWLEDGE_COMMAND, SCHOOL_SOP_COMMAND, SCHOOL_SOP_READ_COMMAND, validateSchoolSopCommand, verifySchoolSopAcknowledgement,
  verifySchoolSopCommandResult, verifySchoolSopList, verifySchoolSopRead,
  type SchoolSopAcknowledgement, type SchoolSopCommand, type SchoolSopCommandResult, type SchoolSopList, type SchoolSopRead,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Staff SOPs (0751) from the browser: the list, one SOP with its text, the SOP command (sop.manage) and acknowledging the
 * current version. Each call sends its own human-command marker; the server decides every permission.
 */
export type Owned = () => boolean;
export interface SopScope { organizationId: string; schoolId: string }
export type SopErrorKind = 'SESSION' | 'DENIED' | 'LOCKED' | 'CHANGED' | 'EXISTS' | 'NO_CHANGE' | 'LIMIT' | 'GONE' | 'INVALID' | 'UNKNOWN';
export class SopError extends Error { constructor(readonly kind: SopErrorKind) { super(kind); } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
function id(value: string): string { if (!UUID.test(value)) throw new SopError('INVALID'); return value.toLowerCase(); }
const base = (s: SopScope) => `/api/v1/organizations/${id(s.organizationId)}/schools/${id(s.schoolId)}/sops`;
const codeOf = (v: unknown): string | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const inner = o.message && typeof o.message === 'object' ? (o.message as Record<string, unknown>).code : undefined;
  return typeof o.code === 'string' ? o.code : typeof inner === 'string' ? inner : null;
};

export function sopErrorKind(status: number, code: string | null): SopErrorKind {
  if (status === 403) return code === 'ORGANIZATION_LOCKED' ? 'LOCKED' : 'DENIED';
  if (status === 404) return 'GONE';
  if (status === 400) return 'INVALID';
  if (status === 409 && (code === 'VERSION_CONFLICT' || code === 'SOP_NOT_CURRENT')) return 'CHANGED';
  if (status === 409 && code === 'SOP_TITLE_EXISTS') return 'EXISTS';
  if (status === 409 && code === 'SOP_NO_CHANGE') return 'NO_CHANGE';
  if (status === 409 && code === 'SOP_LIMIT') return 'LIMIT';
  if (status === 409 && code === 'IDEMPOTENCY_KEY_REUSED') return 'INVALID';
  return 'UNKNOWN';
}

async function exchange<T>(path: string, name: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned,
  command?: Readonly<{ body: unknown; key: string | null }>): Promise<T> {
  if (command?.key && !UUID.test(command.key)) throw new SopError('INVALID');
  let r: Response;
  try {
    r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', 'X-HON-Human-Command': name,
        ...(command ? { 'Content-Type': 'application/json', ...(command.key ? { 'Idempotency-Key': command.key } : {}) } : {}) },
      ...(command ? { body: JSON.stringify(command.body) } : {}) });
  } catch (error) { if (signal.aborted && !command) throw error; throw new SopError('UNKNOWN'); }
  if (!command) signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new SopError('SESSION'); }
  let value: unknown = null;
  if (!r.redirected && JSON_TYPE.test(r.headers.get('content-type') ?? '')) {
    let text: string;
    try { text = await r.text(); } catch { throw new SopError('UNKNOWN'); }
    if (text.length > 2_000_000) throw new SopError('UNKNOWN');
    try { value = JSON.parse(text) as unknown; } catch { value = null; }
  }
  if (r.status !== 200) throw new SopError(sopErrorKind(r.status, codeOf(value)));
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data')) throw new Error('shape');
    return verify((value as { data: unknown }).data);
  } catch { throw new SopError('UNKNOWN'); }
}

export interface SchoolSopApi {
  list(scope: SopScope, signal: AbortSignal, owned: Owned): Promise<SchoolSopList>;
  read(scope: SopScope, sopId: string, signal: AbortSignal, owned: Owned): Promise<SchoolSopRead>;
  command(scope: SopScope, input: SchoolSopCommand, key: string, signal: AbortSignal, owned: Owned): Promise<SchoolSopCommandResult>;
  acknowledge(scope: SopScope, sopId: string, version: number, signal: AbortSignal, owned: Owned): Promise<SchoolSopAcknowledgement>;
}
export const schoolSopApi: SchoolSopApi = {
  list(scope, signal, owned) { return Promise.resolve().then(() => exchange(base(scope), SCHOOL_SOP_READ_COMMAND, verifySchoolSopList, signal, owned)); },
  read(scope, sopId, signal, owned) {
    return Promise.resolve().then(() => exchange(`${base(scope)}/${id(sopId)}`, SCHOOL_SOP_READ_COMMAND, verifySchoolSopRead, signal, owned));
  },
  command(scope, input, key, signal, owned) {
    return Promise.resolve().then(() => {
      let body: SchoolSopCommand;
      try { body = validateSchoolSopCommand(input); } catch { throw new SopError('INVALID'); }
      return exchange(base(scope), SCHOOL_SOP_COMMAND, (v) => verifySchoolSopCommandResult(v, body.operation), signal, owned, { body, key });
    });
  },
  acknowledge(scope, sopId, version, signal, owned) {
    return Promise.resolve().then(() => exchange(`${base(scope)}/${id(sopId)}/acknowledge`, SCHOOL_SOP_ACKNOWLEDGE_COMMAND,
      (v) => verifySchoolSopAcknowledgement(v, sopId, version), signal, owned, { body: { version }, key: null }));
  },
};
