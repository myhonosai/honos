import {
  BELT_TEST_COMMAND, BELT_TEST_READ_COMMAND, validateBeltTestCommand, verifyBeltTestCommandResult, verifyBeltTestPage,
  type BeltTestCommand, type BeltTestCommandResult, type BeltTestPage,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Belt test page (0757) from the browser: the school's tests (and one test's roster) and the belt test command. Each call
 * sends its own human-command marker; the server decides every permission for the verified school.
 */
export type Owned = () => boolean;
export interface BeltTestScope { organizationId: string; schoolId: string }
export type BeltTestErrorKind = 'SESSION' | 'DENIED' | 'CHANGED' | 'GRADED' | 'DECIDED' | 'NOT_TESTING' | 'NEXT_RANK' | 'CLOSED' | 'GONE' | 'BUSY' | 'INVALID' | 'UNKNOWN';
export class BeltTestError extends Error { constructor(readonly kind: BeltTestErrorKind) { super(kind); } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
function id(value: string): string { if (!UUID.test(value)) throw new BeltTestError('INVALID'); return value.toLowerCase(); }
const base = (s: BeltTestScope) => `/api/v1/organizations/${id(s.organizationId)}/schools/${id(s.schoolId)}/belt-tests`;
const codeOf = (v: unknown): string | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const inner = o.message && typeof o.message === 'object' ? (o.message as Record<string, unknown>).code : undefined;
  return typeof o.code === 'string' ? o.code : typeof inner === 'string' ? inner : null;
};

export function beltTestErrorKind(status: number, code: string | null): BeltTestErrorKind {
  if (status === 403) return 'DENIED';
  if (status === 404) return 'GONE';
  if (status === 400) return 'INVALID';
  if (status === 409) {
    switch (code) {
      case 'VERSION_CONFLICT': return 'CHANGED';
      case 'BELT_TEST_ALREADY_GRADED': return 'GRADED';
      case 'BELT_TEST_ALREADY_DECIDED': return 'DECIDED';
      case 'BELT_TEST_NOT_TESTING': return 'NOT_TESTING';
      case 'BELT_TEST_NEXT_RANK_REQUIRED': return 'NEXT_RANK';
      case 'BELT_TEST_CLOSED': return 'CLOSED';
      case 'BELT_TEST_DATE_NOT_FOUND': return 'CHANGED';
      case 'BELT_TEST_BUSY': return 'BUSY';
      case 'IDEMPOTENCY_KEY_REUSED': return 'INVALID';
      default: return 'UNKNOWN';
    }
  }
  return 'UNKNOWN';
}

async function exchange<T>(path: string, name: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned,
  command?: Readonly<{ body: unknown; key: string }>): Promise<T> {
  if (command && !UUID.test(command.key)) throw new BeltTestError('INVALID');
  let r: Response;
  try {
    r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', 'X-HON-Human-Command': name,
        ...(command ? { 'Content-Type': 'application/json', 'Idempotency-Key': command.key } : {}) },
      ...(command ? { body: JSON.stringify(command.body) } : {}) });
  } catch (error) { if (signal.aborted && !command) throw error; throw new BeltTestError('UNKNOWN'); }
  if (!command) signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new BeltTestError('SESSION'); }
  let value: unknown = null;
  if (!r.redirected && JSON_TYPE.test(r.headers.get('content-type') ?? '')) {
    let text: string;
    try { text = await r.text(); } catch { throw new BeltTestError('UNKNOWN'); }
    if (text.length > 5_000_000) throw new BeltTestError('UNKNOWN');
    try { value = JSON.parse(text) as unknown; } catch { value = null; }
  }
  if (r.status !== 200) throw new BeltTestError(beltTestErrorKind(r.status, codeOf(value)));
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data')) throw new Error('shape');
    return verify((value as { data: unknown }).data);
  } catch { throw new BeltTestError('UNKNOWN'); }
}

export interface BeltTestApi {
  read(scope: BeltTestScope, testId: string | null, signal: AbortSignal, owned: Owned): Promise<BeltTestPage>;
  command(scope: BeltTestScope, input: BeltTestCommand, key: string, signal: AbortSignal, owned: Owned): Promise<BeltTestCommandResult>;
}
export const beltTestApi: BeltTestApi = {
  read(scope, testId, signal, owned) {
    return Promise.resolve().then(() => exchange(testId ? `${base(scope)}/${id(testId)}` : base(scope), BELT_TEST_READ_COMMAND, verifyBeltTestPage, signal, owned));
  },
  command(scope, input, key, signal, owned) {
    return Promise.resolve().then(() => {
      let body: BeltTestCommand;
      try { body = validateBeltTestCommand(input); } catch { throw new BeltTestError('INVALID'); }
      return exchange(base(scope), BELT_TEST_COMMAND, (v) => verifyBeltTestCommandResult(v, body), signal, owned, { body, key });
    });
  },
};
