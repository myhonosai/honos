/**
 * B-TUI-2 piece 5c-2 (0760): the unattended autopay runner, test mode only. The runner works each school on its own
 * school-local day: it reconciles open attempts, charges due cycles, retries failures the 0759 policy schedules and
 * prepares today's cycles. Only TEST connections can be charged, and HON takes no fee.
 */
import { SCHOOL_PAY_PROVIDER_CODES, type SchoolPayProviderCode } from './school-payments.js';

/** The runner's fixed code-owned INTEGRATION principal (0760). */
export const SCHOOL_PAY_RUNNER_PRINCIPAL_ID = '00000000-0000-4000-8000-000000000345';
export const SCHOOL_PAY_RUNNER_SOURCE = 'AUTOPAY_RUNNER';
export const SCHOOL_PAY_RUNNER_KINDS = ['RECONCILE', 'CHARGE', 'RETRY', 'PREPARE'] as const;
export type SchoolPayRunnerKind = (typeof SCHOOL_PAY_RUNNER_KINDS)[number];

export interface SchoolPayRunnerSchool { organizationId: string; schoolId: string }
export type SchoolPayRunnerItem =
  | { kind: 'RECONCILE'; attemptId: string }
  | { kind: 'CHARGE' | 'RETRY'; cycleId: string; providerCode: SchoolPayProviderCode }
  | { kind: 'PREPARE'; planId: string; providerCode: SchoolPayProviderCode };
export interface SchoolPayRunnerWork { schoolToday: string; items: SchoolPayRunnerItem[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;

function invalid(): never { throw new Error('Invalid school autopay runner data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !(key in row))) invalid();
  return row;
}
function uuid(value: unknown): string { if (typeof value !== 'string' || !UUID.test(value)) invalid(); return value.toLowerCase(); }
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T { if (typeof value !== 'string' || !allowed.includes(value as T)) invalid(); return value as T; }
function list(value: unknown, maximum: number): unknown[] { if (!Array.isArray(value) || value.length > maximum) invalid(); return value; }

export function verifySchoolPayRunnerSchools(value: unknown, limit: number, after?: string): SchoolPayRunnerSchool[] {
  const row = record(value, ['schools']);
  const schools = list(row.schools, limit).map(v => {
    const s = record(v, ['organizationId', 'schoolId']);
    return { organizationId: uuid(s.organizationId), schoolId: uuid(s.schoolId) };
  });
  if (schools.some((s, i) => (i > 0 && s.schoolId <= schools[i - 1]!.schoolId) || (after !== undefined && s.schoolId <= after.toLowerCase()))) invalid();
  return schools;
}

export function verifySchoolPayRunnerWork(value: unknown): SchoolPayRunnerWork {
  const row = record(value, ['schoolToday', 'items']);
  if (typeof row.schoolToday !== 'string' || !DATE.test(row.schoolToday)) invalid();
  const items = list(row.items, 50).map((v): SchoolPayRunnerItem => {
    const kind = oneOf((v as Record<string, unknown> | null)?.kind, SCHOOL_PAY_RUNNER_KINDS);
    if (kind === 'RECONCILE') { const r = record(v, ['kind', 'attemptId']); return { kind, attemptId: uuid(r.attemptId) }; }
    if (kind === 'PREPARE') {
      const r = record(v, ['kind', 'planId', 'providerCode']);
      return { kind, planId: uuid(r.planId), providerCode: oneOf(r.providerCode, SCHOOL_PAY_PROVIDER_CODES) };
    }
    const r = record(v, ['kind', 'cycleId', 'providerCode']);
    return { kind, cycleId: uuid(r.cycleId), providerCode: oneOf(r.providerCode, SCHOOL_PAY_PROVIDER_CODES) };
  });
  const order = (item: SchoolPayRunnerItem) => item.kind === 'RECONCILE' ? 1 : item.kind === 'PREPARE' ? 3 : 2;
  if (items.some((item, i) => i > 0 && order(item) < order(items[i - 1]!))) invalid();
  const ids = items.map(item => 'attemptId' in item ? item.attemptId : 'cycleId' in item ? item.cycleId : item.planId);
  if (new Set(ids).size !== ids.length) invalid();
  return { schoolToday: row.schoolToday, items };
}
