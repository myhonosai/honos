import {
  SCHOOL_MONTHLY_GOALS_READ_COMMAND, SCHOOL_MONTHLY_GOALS_SAVE_COMMAND, validateSaveSchoolMonthlyGoal, validateSchoolMonthlyGoalsQuery,
  verifySaveSchoolMonthlyGoalResult, verifySchoolMonthlyGoals,
  type SaveSchoolMonthlyGoalInput, type SaveSchoolMonthlyGoalResult, type SchoolMonthlyGoals,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Monthly goals on School Home (0767) from the browser: the month's goals with pace, and saving one goal. Each call sends its
 * own human-command marker; the server decides every permission for the verified school.
 */
export type Owned = () => boolean;
export interface MonthlyGoalsScope { organizationId: string; schoolId: string }
export type MonthlyGoalsErrorKind = 'SESSION' | 'DENIED' | 'LOCKED' | 'CHANGED' | 'NO_CHANGE' | 'BUSY' | 'INVALID' | 'UNKNOWN';
export class MonthlyGoalsError extends Error { constructor(readonly kind: MonthlyGoalsErrorKind) { super(kind); } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
function id(value: string): string { if (!UUID.test(value)) throw new MonthlyGoalsError('INVALID'); return value.toLowerCase(); }
const base = (s: MonthlyGoalsScope) => `/api/v1/organizations/${id(s.organizationId)}/schools/${id(s.schoolId)}/planning/monthly-goals`;
const codeOf = (v: unknown): string | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const inner = o.message && typeof o.message === 'object' ? (o.message as Record<string, unknown>).code : undefined;
  return typeof o.code === 'string' ? o.code : typeof inner === 'string' ? inner : null;
};

export function monthlyGoalsErrorKind(status: number, code: string | null): MonthlyGoalsErrorKind {
  if (status === 403) return code === 'ORGANIZATION_LOCKED' ? 'LOCKED' : 'DENIED';
  if (status === 400) return 'INVALID';
  if (status === 409) {
    switch (code) {
      case 'VERSION_CONFLICT': return 'CHANGED';
      case 'NO_CHANGE': return 'NO_CHANGE';
      case 'SCHOOL_MONTHLY_GOAL_BUSY': return 'BUSY';
      case 'IDEMPOTENCY_KEY_REUSED': return 'INVALID';
      default: return 'UNKNOWN';
    }
  }
  return 'UNKNOWN';
}

async function exchange<T>(path: string, name: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned,
  command?: Readonly<{ body: unknown; key: string }>): Promise<T> {
  if (command && !UUID.test(command.key)) throw new MonthlyGoalsError('INVALID');
  let r: Response;
  try {
    r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', 'X-HON-Human-Command': name,
        ...(command ? { 'Content-Type': 'application/json', 'Idempotency-Key': command.key } : {}) },
      ...(command ? { body: JSON.stringify(command.body) } : {}) });
  } catch (error) { if (signal.aborted && !command) throw error; throw new MonthlyGoalsError('UNKNOWN'); }
  if (!command) signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new MonthlyGoalsError('SESSION'); }
  let value: unknown = null;
  if (!r.redirected && JSON_TYPE.test(r.headers.get('content-type') ?? '')) {
    let text: string;
    try { text = await r.text(); } catch { throw new MonthlyGoalsError('UNKNOWN'); }
    if (text.length > 1_000_000) throw new MonthlyGoalsError('UNKNOWN');
    try { value = JSON.parse(text) as unknown; } catch { value = null; }
  }
  if (r.status !== 200) throw new MonthlyGoalsError(monthlyGoalsErrorKind(r.status, codeOf(value)));
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data')) throw new Error('shape');
    return verify((value as { data: unknown }).data);
  } catch { throw new MonthlyGoalsError('UNKNOWN'); }
}

export interface MonthlyGoalsApi {
  read(scope: MonthlyGoalsScope, month: string | null, signal: AbortSignal, owned: Owned): Promise<SchoolMonthlyGoals>;
  save(scope: MonthlyGoalsScope, input: SaveSchoolMonthlyGoalInput, key: string, signal: AbortSignal, owned: Owned): Promise<SaveSchoolMonthlyGoalResult>;
}
export const monthlyGoalsApi: MonthlyGoalsApi = {
  read(scope, month, signal, owned) {
    return Promise.resolve().then(() => {
      let query: { month?: string };
      try { query = validateSchoolMonthlyGoalsQuery(month ? { month } : {}); } catch { throw new MonthlyGoalsError('INVALID'); }
      const path = query.month ? `${base(scope)}?month=${query.month}` : base(scope);
      return exchange(path, SCHOOL_MONTHLY_GOALS_READ_COMMAND, v => verifySchoolMonthlyGoals(v, scope.schoolId, query.month), signal, owned);
    });
  },
  save(scope, input, key, signal, owned) {
    return Promise.resolve().then(() => {
      let body: SaveSchoolMonthlyGoalInput;
      try { body = validateSaveSchoolMonthlyGoal(input); } catch { throw new MonthlyGoalsError('INVALID'); }
      return exchange(base(scope), SCHOOL_MONTHLY_GOALS_SAVE_COMMAND, v => verifySaveSchoolMonthlyGoalResult(v, body), signal, owned, { body, key });
    });
  },
};
