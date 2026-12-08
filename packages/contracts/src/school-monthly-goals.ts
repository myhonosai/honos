/**
 * Monthly goals on the school dashboard (0767). A school sets a revenue goal (like the Manus "Monthly Revenue Goal" card) and,
 * if it wants, appointments, renewals and upgrades goals for a month; the read shows what is done so far, today's target, what
 * is still needed, per remaining week and pace. A group owner can send goals from Organization CRM (kind MONTHLY_GOALS).
 * Counts and money totals only. Doc: docs/architecture/MONTHLY_GOALS_DASHBOARD.md.
 */
/** Same-origin browser command names (x-hon-human-command). */
export const SCHOOL_MONTHLY_GOALS_READ_COMMAND = 'planning.monthly-goals.read';
export const SCHOOL_MONTHLY_GOALS_SAVE_COMMAND = 'planning.monthly-goals.save';
export const SCHOOL_GOAL_METRICS = ['REVENUE', 'APPOINTMENTS', 'RENEWALS', 'UPGRADES'] as const;
export type SchoolGoalMetric = (typeof SCHOOL_GOAL_METRICS)[number];
export const SCHOOL_GOAL_LIMITS = { revenueMinorMax: 10_000_000_000, countMax: 100_000 } as const;
export const SCHOOL_GOAL_STATUSES = ['MET', 'ON_PACE', 'BEHIND', 'MISSED', 'NOT_STARTED'] as const;
export type SchoolGoalStatus = (typeof SCHOOL_GOAL_STATUSES)[number];

export interface SchoolMonthlyGoal {
  metric: SchoolGoalMetric; target: number; currency: string | null; version: number;
  source: 'SCHOOL' | 'ORGANIZATION'; mode: 'LOCKED' | 'STARTING_POINT' | null; organizationTarget: number | null;
  done: number; expectedByNow: number; difference: number; remaining: number; perWeek: number | null; status: SchoolGoalStatus;
}
export interface SchoolMonthlyGoals {
  schemaVersion: 'SCHOOL_MONTHLY_GOALS_V1'; schoolId: string; timezone: string; month: string; currentMonth: string; generatedAt: string;
  daysInMonth: number; dayOfMonth: number; daysLeft: number; weeksLeft: number; canEdit: boolean; organizationName: string;
  done: { revenue: { currency: string; collectedMinor: number }[]; appointments: number; renewals: number; upgrades: number };
  suggestedRevenue: { currency: string; monthlyMinor: number }[];
  goals: SchoolMonthlyGoal[];
}
export interface SaveSchoolMonthlyGoalInput {
  month: string; metric: SchoolGoalMetric; target: number | null; currency: string | null; expectedVersion: number | null;
}
export interface SaveSchoolMonthlyGoalResult {
  action: 'CREATED' | 'UPDATED' | 'REMOVED'; month: string; metric: SchoolGoalMetric;
  goal: { target: number; currency: string | null; version: number } | null; replayed: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const SCHOOL_GOAL_MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const CURRENCY = /^[A-Z]{3}$/;
function invalid(): never { throw new Error('VALIDATION_FAILED'); }
function fail(): never { throw new Error('Unverified school monthly goals.'); }
function exact(value: unknown, keys: readonly string[], bad: () => never): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some((k) => !Object.hasOwn(row, k))) bad();
  return row;
}
const int = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const metric = (v: unknown): v is SchoolGoalMetric => SCHOOL_GOAL_METRICS.includes(v as SchoolGoalMetric);
/** Largest target a goal type takes: cents for revenue, a count for the others. */
export const schoolGoalMax = (m: SchoolGoalMetric) => (m === 'REVENUE' ? SCHOOL_GOAL_LIMITS.revenueMinorMax : SCHOOL_GOAL_LIMITS.countMax);

/** Query string: nothing, or month=YYYY-MM. */
export function validateSchoolMonthlyGoalsQuery(value: unknown): { month?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const keys = Object.keys(value);
  if (keys.some((k) => k !== 'month')) invalid();
  const month = (value as Record<string, unknown>).month;
  if (month === undefined) return {};
  if (typeof month !== 'string' || !SCHOOL_GOAL_MONTH.test(month)) invalid();
  return { month };
}

/** One goal to set (target), change (target + expectedVersion) or remove (target null + expectedVersion). */
export function validateSaveSchoolMonthlyGoal(value: unknown): SaveSchoolMonthlyGoalInput {
  const r = exact(value, ['month', 'metric', 'target', 'currency', 'expectedVersion'], invalid);
  if (typeof r.month !== 'string' || !SCHOOL_GOAL_MONTH.test(r.month) || !metric(r.metric)) invalid();
  if (r.target !== null && !int(r.target, 1, schoolGoalMax(r.metric))) invalid();
  const wantsCurrency = r.metric === 'REVENUE' && r.target !== null;
  if (wantsCurrency ? typeof r.currency !== 'string' || !CURRENCY.test(r.currency) : r.currency !== null) invalid();
  if (r.expectedVersion !== null && !int(r.expectedVersion, 1, 999_999_999)) invalid();
  if (r.target === null && r.expectedVersion === null) invalid();
  return { month: r.month, metric: r.metric, target: r.target as number | null, currency: r.currency as string | null, expectedVersion: r.expectedVersion as number | null };
}

function goal(value: unknown): SchoolMonthlyGoal {
  const r = exact(value, ['metric', 'target', 'currency', 'version', 'source', 'mode', 'organizationTarget', 'done', 'expectedByNow', 'difference',
    'remaining', 'perWeek', 'status'], fail);
  if (!metric(r.metric) || !int(r.target, 1, schoolGoalMax(r.metric)) || !int(r.version, 1) || !int(r.done, Number.MIN_SAFE_INTEGER)
    || !int(r.expectedByNow, 0) || !int(r.difference, Number.MIN_SAFE_INTEGER) || !int(r.remaining, 0)
    || (r.perWeek !== null && !int(r.perWeek, 0)) || !SCHOOL_GOAL_STATUSES.includes(r.status as SchoolGoalStatus)) fail();
  if (r.metric === 'REVENUE' ? typeof r.currency !== 'string' || !CURRENCY.test(r.currency) : r.currency !== null) fail();
  if (r.source === 'SCHOOL') { if (r.mode !== null || r.organizationTarget !== null) fail(); }
  else if (r.source !== 'ORGANIZATION' || (r.mode !== 'LOCKED' && r.mode !== 'STARTING_POINT') || (r.organizationTarget !== null && !int(r.organizationTarget, 1))) fail();
  return { metric: r.metric, target: r.target as number, currency: r.currency as string | null, version: r.version as number,
    source: r.source as 'SCHOOL' | 'ORGANIZATION', mode: r.mode as SchoolMonthlyGoal['mode'], organizationTarget: r.organizationTarget as number | null,
    done: r.done as number, expectedByNow: r.expectedByNow as number, difference: r.difference as number, remaining: r.remaining as number,
    perWeek: r.perWeek as number | null, status: r.status as SchoolGoalStatus };
}

/** The database answer, bound to the school in use and the month asked for. */
export function verifySchoolMonthlyGoals(value: unknown, schoolId: string, month?: string): SchoolMonthlyGoals {
  const r = exact(value, ['schemaVersion', 'schoolId', 'timezone', 'month', 'currentMonth', 'generatedAt', 'daysInMonth', 'dayOfMonth', 'daysLeft',
    'weeksLeft', 'canEdit', 'organizationName', 'done', 'suggestedRevenue', 'goals'], fail);
  if (r.schemaVersion !== 'SCHOOL_MONTHLY_GOALS_V1' || typeof r.schoolId !== 'string' || !UUID.test(r.schoolId)
    || r.schoolId.toLowerCase() !== schoolId.toLowerCase() || typeof r.timezone !== 'string' || r.timezone.length > 100
    || typeof r.month !== 'string' || !SCHOOL_GOAL_MONTH.test(r.month) || (month !== undefined && r.month !== month)
    || typeof r.currentMonth !== 'string' || !SCHOOL_GOAL_MONTH.test(r.currentMonth) || typeof r.generatedAt !== 'string' || !UTC.test(r.generatedAt)
    || !int(r.daysInMonth, 28, 31) || !int(r.dayOfMonth, 0, r.daysInMonth as number) || !int(r.daysLeft, 0, 31) || !int(r.weeksLeft, 0, 5)
    || typeof r.canEdit !== 'boolean' || typeof r.organizationName !== 'string' || r.organizationName.length > 300
    || !Array.isArray(r.suggestedRevenue) || !Array.isArray(r.goals)) fail();
  const d = exact(r.done, ['revenue', 'appointments', 'renewals', 'upgrades'], fail);
  if (!Array.isArray(d.revenue) || !int(d.appointments, 0) || !int(d.renewals, 0) || !int(d.upgrades, 0)) fail();
  const revenue = d.revenue.map((x: unknown) => {
    const e = exact(x, ['currency', 'collectedMinor'], fail);
    if (typeof e.currency !== 'string' || !CURRENCY.test(e.currency) || !int(e.collectedMinor, Number.MIN_SAFE_INTEGER)) fail();
    return { currency: e.currency, collectedMinor: e.collectedMinor as number };
  });
  const suggestedRevenue = r.suggestedRevenue.map((x: unknown) => {
    const e = exact(x, ['currency', 'monthlyMinor'], fail);
    if (typeof e.currency !== 'string' || !CURRENCY.test(e.currency) || !int(e.monthlyMinor, 1)) fail();
    return { currency: e.currency, monthlyMinor: e.monthlyMinor as number };
  });
  const goals = r.goals.map(goal);
  if (new Set(goals.map((g) => g.metric)).size !== goals.length) fail();
  return { schemaVersion: 'SCHOOL_MONTHLY_GOALS_V1', schoolId: r.schoolId.toLowerCase(), timezone: r.timezone, month: r.month, currentMonth: r.currentMonth,
    generatedAt: r.generatedAt, daysInMonth: r.daysInMonth as number, dayOfMonth: r.dayOfMonth as number, daysLeft: r.daysLeft as number,
    weeksLeft: r.weeksLeft as number, canEdit: r.canEdit, organizationName: r.organizationName,
    done: { revenue, appointments: d.appointments as number, renewals: d.renewals as number, upgrades: d.upgrades as number }, suggestedRevenue, goals };
}

export function verifySaveSchoolMonthlyGoalResult(value: unknown, input: SaveSchoolMonthlyGoalInput): SaveSchoolMonthlyGoalResult {
  const r = exact(value, ['action', 'month', 'metric', 'goal', 'replayed'], fail);
  if (!['CREATED', 'UPDATED', 'REMOVED'].includes(r.action as string) || r.month !== input.month || r.metric !== input.metric || typeof r.replayed !== 'boolean') fail();
  if ((r.action === 'REMOVED') !== (r.goal === null)) fail();
  let saved: SaveSchoolMonthlyGoalResult['goal'] = null;
  if (r.goal !== null) {
    const g = exact(r.goal, ['target', 'currency', 'version'], fail);
    if (g.target !== input.target || g.currency !== input.currency || !int(g.version, 1)) fail();
    saved = { target: g.target as number, currency: g.currency as string | null, version: g.version as number };
  }
  return { action: r.action as SaveSchoolMonthlyGoalResult['action'], month: input.month, metric: input.metric, goal: saved, replayed: r.replayed };
}

/** Plain pace math for screens that preview a typed goal before it is saved (the database is the authority once saved). */
export function schoolGoalPace(target: number, done: number, dayOfMonth: number, daysInMonth: number, weeksLeft: number, money: boolean) {
  const raw = (target * dayOfMonth) / daysInMonth;
  const expectedByNow = money ? Math.round(raw) : Math.floor(raw);
  const remaining = Math.max(target - done, 0);
  const perWeek = weeksLeft > 0 ? (money ? Math.round(remaining / weeksLeft) : Math.ceil(remaining / weeksLeft)) : null;
  return { expectedByNow, difference: done - expectedByNow, remaining, perWeek };
}
