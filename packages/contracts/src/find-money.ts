/**
 * Find money and Power hour (0810, docs/architecture/FIND_MONEY_AND_POWER_HOUR.md): money the school can still collect or
 * keep (past due, renewals, trials not joined, students at risk) and today's ranked call list. Each section is hidden
 * ({available: false}) when the reader may not see it. Closed shape: the API and web both verify every response.
 */
export const FIND_MONEY_OPENERS = ['COLLECT_BALANCE', 'BOOK_ENROLLMENT_TALK', 'REBOOK_TRIAL', 'WIN_BACK', 'RENEWAL_TALK', 'CHECK_IN'] as const;
export type FindMoneyOpener = (typeof FIND_MONEY_OPENERS)[number];
export const FIND_MONEY_NEXT_STEPS = ['CALL_TO_CHECK_IN', 'INVITE_BACK_TO_CLASS', 'PLAN_PROGRESS_TALK', 'REVIEW_TUITION_BALANCE', 'DISCUSS_RENEWAL'] as const;

export interface FindMoneyPastDue { personId: string; name: string; balanceMinor: number; currency: string; invoiceCount: number; oldestDueOn: string; daysLate: number }
export interface FindMoneyRenewal { personId: string; name: string; membershipId: string; endsOn: string; daysLeft: number; status: 'DUE' | 'LAPSED'; priceMinor: number | null; currency: string | null }
export interface FindMoneyTrial { personId: string; leadId: string; name: string; trialOn: string; outcome: 'COMPLETED' | 'NO_SHOW' }
export interface FindMoneyAtRisk { personId: string; name: string; membershipId: string; level: 'HIGH' | 'MEDIUM'; score: number; suggestedNextStep: (typeof FIND_MONEY_NEXT_STEPS)[number] }
export type FindMoneyReason =
  | { kind: 'PAST_DUE'; balanceMinor: number; currency: string; daysLate: number }
  | { kind: 'TRIAL'; outcome: 'COMPLETED' | 'NO_SHOW'; trialOn: string }
  | { kind: 'RENEWAL_LAPSED' | 'RENEWAL_DUE'; endsOn: string; daysLeft: number }
  | { kind: 'AT_RISK'; level: 'HIGH' | 'MEDIUM'; score: number };
export interface FindMoneyCall { personId: string; name: string; phone: string | null; reasons: FindMoneyReason[]; opener: FindMoneyOpener }
type Hidden = { available: false };
export interface FindMoney {
  schemaVersion: 'FIND_MONEY_V1'; asOf: string; localToday: string;
  pastDue: Hidden | { available: true; count: number; totals: { currency: string; balanceMinor: number; count: number }[]; items: FindMoneyPastDue[] };
  renewals: Hidden | { available: true; dueCount: number; lapsedCount: number; items: FindMoneyRenewal[] };
  trials: Hidden | { available: true; count: number; items: FindMoneyTrial[] };
  atRisk: Hidden | { available: true; highCount: number; mediumCount: number; items: FindMoneyAtRisk[] };
  callList: FindMoneyCall[]; phonesShown: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CURRENCY = /^[A-Z]{3}$/;
const PHONE = /^\+[1-9][0-9]{6,14}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

function invalid(): never { throw new Error('Invalid Find money data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  const actual = Object.keys(row);
  if (actual.length !== keys.length || keys.some(key => !actual.includes(key))) invalid();
  return row;
}
function int(value: unknown, minimum = 0, maximum = 1_000_000_000_000): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) invalid();
  return value;
}
function uuid(value: unknown): string { if (typeof value !== 'string' || !UUID.test(value)) invalid(); return value.toLowerCase(); }
function text(value: unknown): string { if (typeof value !== 'string' || value.length < 1 || value.length > 200 || CONTROL.test(value)) invalid(); return value; }
function currency(value: unknown): string { if (typeof value !== 'string' || !CURRENCY.test(value)) invalid(); return value; }
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T { if (typeof value !== 'string' || !allowed.includes(value as T)) invalid(); return value as T; }
function date(value: unknown): string {
  if (typeof value !== 'string' || !DATE.test(value) || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) invalid();
  return value;
}
function instant(value: unknown): string {
  if (typeof value !== 'string' || !INSTANT.test(value) || new Date(value).toISOString() !== value) invalid();
  return value;
}
function list<T>(value: unknown, max: number, item: (row: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > max) invalid();
  return value.map(item);
}
function hidden(value: unknown): value is Hidden {
  if (value && typeof value === 'object' && !Array.isArray(value) && (value as { available?: unknown }).available === false) { record(value, ['available']); return true; }
  return false;
}

function pastDue(value: unknown): FindMoneyPastDue {
  const r = record(value, ['personId', 'name', 'balanceMinor', 'currency', 'invoiceCount', 'oldestDueOn', 'daysLate']);
  return { personId: uuid(r.personId), name: text(r.name), balanceMinor: int(r.balanceMinor, 1), currency: currency(r.currency),
    invoiceCount: int(r.invoiceCount, 1, 100_000), oldestDueOn: date(r.oldestDueOn), daysLate: int(r.daysLate, 0, 100_000) };
}
function renewal(value: unknown): FindMoneyRenewal {
  const r = record(value, ['personId', 'name', 'membershipId', 'endsOn', 'daysLeft', 'status', 'priceMinor', 'currency']);
  const status = oneOf(r.status, ['DUE', 'LAPSED'] as const);
  const daysLeft = int(r.daysLeft, -31, 31);
  if (status === 'DUE' ? daysLeft < 0 : daysLeft > 0) invalid();
  if ((r.priceMinor === null) !== (r.currency === null)) invalid();
  return { personId: uuid(r.personId), name: text(r.name), membershipId: uuid(r.membershipId), endsOn: date(r.endsOn), daysLeft, status,
    priceMinor: r.priceMinor === null ? null : int(r.priceMinor), currency: r.currency === null ? null : currency(r.currency) };
}
function trial(value: unknown): FindMoneyTrial {
  const r = record(value, ['personId', 'leadId', 'name', 'trialOn', 'outcome']);
  return { personId: uuid(r.personId), leadId: uuid(r.leadId), name: text(r.name), trialOn: date(r.trialOn), outcome: oneOf(r.outcome, ['COMPLETED', 'NO_SHOW'] as const) };
}
function atRisk(value: unknown): FindMoneyAtRisk {
  const r = record(value, ['personId', 'name', 'membershipId', 'level', 'score', 'suggestedNextStep']);
  const level = oneOf(r.level, ['HIGH', 'MEDIUM'] as const), score = int(r.score, 30, 100);
  if ((level === 'HIGH') !== (score >= 50)) invalid();
  return { personId: uuid(r.personId), name: text(r.name), membershipId: uuid(r.membershipId), level, score, suggestedNextStep: oneOf(r.suggestedNextStep, FIND_MONEY_NEXT_STEPS) };
}
function reason(value: unknown): FindMoneyReason {
  const kind = (value as { kind?: unknown } | null)?.kind;
  switch (kind) {
    case 'PAST_DUE': { const r = record(value, ['kind', 'balanceMinor', 'currency', 'daysLate']); return { kind, balanceMinor: int(r.balanceMinor, 1), currency: currency(r.currency), daysLate: int(r.daysLate, 0, 100_000) }; }
    case 'TRIAL': { const r = record(value, ['kind', 'outcome', 'trialOn']); return { kind, outcome: oneOf(r.outcome, ['COMPLETED', 'NO_SHOW'] as const), trialOn: date(r.trialOn) }; }
    case 'RENEWAL_LAPSED': case 'RENEWAL_DUE': { const r = record(value, ['kind', 'endsOn', 'daysLeft']); return { kind, endsOn: date(r.endsOn), daysLeft: int(r.daysLeft, -31, 31) }; }
    case 'AT_RISK': { const r = record(value, ['kind', 'level', 'score']); return { kind, level: oneOf(r.level, ['HIGH', 'MEDIUM'] as const), score: int(r.score, 30, 100) }; }
    default: return invalid();
  }
}
const OPENER_FOR = (first: FindMoneyReason): FindMoneyOpener => first.kind === 'PAST_DUE' ? 'COLLECT_BALANCE'
  : first.kind === 'TRIAL' ? (first.outcome === 'COMPLETED' ? 'BOOK_ENROLLMENT_TALK' : 'REBOOK_TRIAL')
  : first.kind === 'RENEWAL_LAPSED' ? 'WIN_BACK' : first.kind === 'RENEWAL_DUE' ? 'RENEWAL_TALK' : 'CHECK_IN';
function call(value: unknown, phonesShown: boolean): FindMoneyCall {
  const r = record(value, ['personId', 'name', 'phone', 'reasons', 'opener']);
  const reasons = list(r.reasons, 4, reason);
  if (reasons.length < 1 || r.opener !== OPENER_FOR(reasons[0]!)) invalid();
  if (r.phone !== null && (!phonesShown || typeof r.phone !== 'string' || !PHONE.test(r.phone))) invalid();
  return { personId: uuid(r.personId), name: text(r.name), phone: r.phone as string | null, reasons, opener: r.opener as FindMoneyOpener };
}

export function verifyFindMoney(value: unknown): FindMoney {
  const r = record(value, ['schemaVersion', 'asOf', 'localToday', 'pastDue', 'renewals', 'trials', 'atRisk', 'callList', 'phonesShown']);
  if (r.schemaVersion !== 'FIND_MONEY_V1' || typeof r.phonesShown !== 'boolean') invalid();
  const pd = hidden(r.pastDue) ? { available: false as const } : (() => {
    const x = record(r.pastDue, ['available', 'count', 'totals', 'items']);
    if (x.available !== true) invalid();
    const totals = list(x.totals, 20, (t) => { const y = record(t, ['currency', 'balanceMinor', 'count']); return { currency: currency(y.currency), balanceMinor: int(y.balanceMinor, 1), count: int(y.count, 1) }; });
    const count = int(x.count);
    if (totals.reduce((sum, t) => sum + t.count, 0) !== count) invalid();
    return { available: true as const, count, totals, items: list(x.items, 25, pastDue) };
  })();
  const rn = hidden(r.renewals) ? { available: false as const } : (() => {
    const x = record(r.renewals, ['available', 'dueCount', 'lapsedCount', 'items']);
    if (x.available !== true) invalid();
    return { available: true as const, dueCount: int(x.dueCount), lapsedCount: int(x.lapsedCount), items: list(x.items, 25, renewal) };
  })();
  const tr = hidden(r.trials) ? { available: false as const } : (() => {
    const x = record(r.trials, ['available', 'count', 'items']);
    if (x.available !== true) invalid();
    return { available: true as const, count: int(x.count), items: list(x.items, 25, trial) };
  })();
  const ar = hidden(r.atRisk) ? { available: false as const } : (() => {
    const x = record(r.atRisk, ['available', 'highCount', 'mediumCount', 'items']);
    if (x.available !== true) invalid();
    return { available: true as const, highCount: int(x.highCount), mediumCount: int(x.mediumCount), items: list(x.items, 25, atRisk) };
  })();
  const callList = list(r.callList, 20, (row) => call(row, r.phonesShown as boolean));
  if (new Set(callList.map((c) => c.personId)).size !== callList.length) invalid();
  // A reason may only come from a section the reader can see.
  const visible = { PAST_DUE: pd.available, TRIAL: tr.available, RENEWAL_LAPSED: rn.available, RENEWAL_DUE: rn.available, AT_RISK: ar.available };
  if (callList.some((c) => c.reasons.some((x) => !visible[x.kind]))) invalid();
  return { schemaVersion: 'FIND_MONEY_V1', asOf: instant(r.asOf), localToday: date(r.localToday), pastDue: pd, renewals: rn, trials: tr, atRisk: ar, callList, phonesShown: r.phonesShown as boolean };
}
