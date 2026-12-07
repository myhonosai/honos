/**
 * Belt test page (0757): one page for a school's belt tests, like the owner's Manus CRM. A test has a kind, a fee, a payment
 * item name, a location and one or more dates; its roster lists every active student in the test's belt system with
 * Testing / Won't test, paid, test date, next belt, belt size and promotion. Requests are checked with the validators; answers
 * from the server are accepted only when the verifiers do (closed shapes: a missing, extra or ill-typed field is refused).
 */
export const BELT_TEST_READ_COMMAND = 'belt-test.read';
export const BELT_TEST_COMMAND = 'belt-test';
export const BELT_TEST_KINDS = ['REGULAR', 'BLACK_BELT', 'OTHER'] as const;
export type BeltTestKind = (typeof BELT_TEST_KINDS)[number];
export const BELT_TEST_LIMITS = { name: 160, text: 120, beltSize: 12, dates: 10, feeCents: 10_000_000 } as const;
const STATUSES = ['DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED'] as const;
const RESULTS = ['PENDING', 'PASSED', 'DEFERRED', 'NOT_PASSED', 'WITHDRAWN'] as const;
const DECISIONS = ['PENDING_INSTRUCTOR_DECISION', 'PROMOTED', 'DEFERRED', 'NOT_PROMOTED'] as const;

export interface BeltTestFields {
  name: string; kind: BeltTestKind; feeCents: number; paymentItem: string | null; location: string | null; dates: string[];
}
export interface BeltTestSummary extends BeltTestFields {
  testId: string; status: (typeof STATUSES)[number]; curriculumId: string; curriculumName: string; startsAt: string; revision: number;
}
export interface BeltTestRank { rankId: string; name: string; order: number; color: string | null }
export interface BeltTestStudent {
  enrollmentId: string; givenName: string; familyName: string; active: boolean; currentRankId: string | null; currentRankName: string | null;
  candidateId: string | null; candidateVersion: number | null; result: (typeof RESULTS)[number] | null; testing: boolean; testDate: string | null;
  paid: boolean; beltSize: string | null; nextRankId: string | null; decision: (typeof DECISIONS)[number] | null;
}
export interface BeltTestTotals { eligible: number; registered: number; paid: number; unpaidCents: number }
export interface BeltTestDetail extends BeltTestSummary { ranks: BeltTestRank[]; students: BeltTestStudent[]; summary: BeltTestTotals }
export interface BeltTestCurriculum { curriculumId: string; name: string }
export interface BeltTestPage { canPromote: boolean; curricula: BeltTestCurriculum[]; tests: BeltTestSummary[]; test: BeltTestDetail | null }

export type BeltTestCommand =
  | ({ operation: 'CREATE_TEST'; curriculumId: string } & BeltTestFields)
  | ({ operation: 'UPDATE_TEST'; testId: string; expectedRevision: number } & BeltTestFields)
  | { operation: 'ADD_ALL'; testId: string }
  | { operation: 'SET_TESTING'; testId: string; enrollmentId: string; testing: boolean; nextRankId: string | null }
  | { operation: 'SET_PAID'; testId: string; enrollmentId: string; paid: boolean }
  | { operation: 'SET_ENTRY'; testId: string; enrollmentId: string; testDate: string | null; nextRankId: string | null; beltSize: string | null }
  | { operation: 'PROMOTE'; testId: string; enrollmentId: string };
export interface BeltTestCommandResult {
  operation: BeltTestCommand['operation']; testId: string; enrollmentId?: string; added?: number; changed?: boolean; promotionDecisionId?: string; replayed: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
function invalid(): never { throw new Error('INVALID_BELT_TEST_INPUT'); }
function unverified(): never { throw new Error('UNVERIFIED_BELT_TEST'); }
function exact(value: unknown, keys: readonly string[], fail: () => never = invalid): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some((k) => !Object.hasOwn(row, k))) fail();
  return row;
}
function uuid(value: unknown, fail: () => never = invalid): string {
  if (typeof value !== 'string' || !UUID.test(value)) fail();
  return value.toLowerCase();
}
function line(value: unknown, max: number, fail: () => never = invalid): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || CONTROL.test(value)) fail();
  return value.trim();
}
function optionalLine(value: unknown, max: number, fail: () => never = invalid): string | null {
  if (value === null || (typeof value === 'string' && !value.trim())) return null;
  return line(value, max, fail);
}
function instant(value: unknown, fail: () => never = invalid): string {
  if (typeof value !== 'string' || !INSTANT.test(value) || Number.isNaN(Date.parse(value))) fail();
  return value;
}
function whole(value: unknown, min: number, max: number, fail: () => never = invalid): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail();
  return value;
}
const bool = (value: unknown, fail: () => never = invalid): boolean => { if (typeof value !== 'boolean') fail(); return value; };
const oneOf = <T extends string>(value: unknown, list: readonly T[], fail: () => never = invalid): T => {
  if (typeof value !== 'string' || !(list as readonly string[]).includes(value)) fail();
  return value as T;
};

/** Name 1..160, kind, fee in cents 0..10,000,000, payment item and location up to 120 (blank = none), 1..10 different dates. */
export function validateBeltTestFields(value: Record<string, unknown>): BeltTestFields {
  if (!Array.isArray(value.dates) || value.dates.length < 1 || value.dates.length > BELT_TEST_LIMITS.dates) invalid();
  const dates = value.dates.map((d) => instant(d));
  if (new Set(dates.map((d) => Math.floor(Date.parse(d) / 60000))).size !== dates.length) invalid();
  return {
    name: line(value.name, BELT_TEST_LIMITS.name), kind: oneOf(value.kind, BELT_TEST_KINDS), feeCents: whole(value.feeCents, 0, BELT_TEST_LIMITS.feeCents),
    paymentItem: optionalLine(value.paymentItem, BELT_TEST_LIMITS.text), location: optionalLine(value.location, BELT_TEST_LIMITS.text), dates,
  };
}
const FIELD_KEYS = ['name', 'kind', 'feeCents', 'paymentItem', 'location', 'dates'];
export function validateBeltTestCommand(value: unknown): BeltTestCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const op = (value as Record<string, unknown>).operation;
  switch (op) {
    case 'CREATE_TEST': {
      const r = exact(value, ['operation', 'curriculumId', ...FIELD_KEYS]);
      return { operation: op, curriculumId: uuid(r.curriculumId), ...validateBeltTestFields(r) };
    }
    case 'UPDATE_TEST': {
      const r = exact(value, ['operation', 'testId', 'expectedRevision', ...FIELD_KEYS]);
      return { operation: op, testId: uuid(r.testId), expectedRevision: whole(r.expectedRevision, 0, 999_999_999), ...validateBeltTestFields(r) };
    }
    case 'ADD_ALL': {
      const r = exact(value, ['operation', 'testId']);
      return { operation: op, testId: uuid(r.testId) };
    }
    case 'SET_TESTING': {
      const r = exact(value, ['operation', 'testId', 'enrollmentId', 'testing', 'nextRankId']);
      return { operation: op, testId: uuid(r.testId), enrollmentId: uuid(r.enrollmentId), testing: bool(r.testing), nextRankId: r.nextRankId === null ? null : uuid(r.nextRankId) };
    }
    case 'SET_PAID': {
      const r = exact(value, ['operation', 'testId', 'enrollmentId', 'paid']);
      return { operation: op, testId: uuid(r.testId), enrollmentId: uuid(r.enrollmentId), paid: bool(r.paid) };
    }
    case 'SET_ENTRY': {
      const r = exact(value, ['operation', 'testId', 'enrollmentId', 'testDate', 'nextRankId', 'beltSize']);
      return { operation: op, testId: uuid(r.testId), enrollmentId: uuid(r.enrollmentId), testDate: r.testDate === null ? null : instant(r.testDate),
        nextRankId: r.nextRankId === null ? null : uuid(r.nextRankId), beltSize: optionalLine(r.beltSize, BELT_TEST_LIMITS.beltSize) };
    }
    case 'PROMOTE': {
      const r = exact(value, ['operation', 'testId', 'enrollmentId']);
      return { operation: op, testId: uuid(r.testId), enrollmentId: uuid(r.enrollmentId) };
    }
    default: return invalid();
  }
}

const nullableUuid = (v: unknown): string | null => v === null ? null : uuid(v, unverified);
const nullableText = (v: unknown, max: number): string | null => {
  if (v === null) return null;
  if (typeof v !== 'string' || v.length > max) unverified();
  return v;
};
const name = (v: unknown, max = 200): string => { if (typeof v !== 'string' || v.length > max) unverified(); return v; };
const SUMMARY_KEYS = ['testId', 'name', 'status', 'curriculumId', 'curriculumName', 'startsAt', 'dates', 'kind', 'feeCents', 'paymentItem', 'location', 'revision'];
function summary(r: Record<string, unknown>): BeltTestSummary {
  if (!Array.isArray(r.dates) || r.dates.length < 1 || r.dates.length > BELT_TEST_LIMITS.dates) unverified();
  return {
    testId: uuid(r.testId, unverified), name: name(r.name, BELT_TEST_LIMITS.name), status: oneOf(r.status, STATUSES, unverified),
    curriculumId: uuid(r.curriculumId, unverified), curriculumName: name(r.curriculumName), startsAt: instant(r.startsAt, unverified),
    dates: r.dates.map((d) => instant(d, unverified)), kind: oneOf(r.kind, BELT_TEST_KINDS, unverified),
    feeCents: whole(r.feeCents, 0, BELT_TEST_LIMITS.feeCents, unverified), paymentItem: nullableText(r.paymentItem, BELT_TEST_LIMITS.text),
    location: nullableText(r.location, BELT_TEST_LIMITS.text), revision: whole(r.revision, 0, Number.MAX_SAFE_INTEGER, unverified),
  };
}
function student(value: unknown): BeltTestStudent {
  const r = exact(value, ['enrollmentId', 'givenName', 'familyName', 'active', 'currentRankId', 'currentRankName', 'candidateId', 'candidateVersion',
    'result', 'testing', 'testDate', 'paid', 'beltSize', 'nextRankId', 'decision'], unverified);
  return {
    enrollmentId: uuid(r.enrollmentId, unverified), givenName: name(r.givenName), familyName: name(r.familyName), active: bool(r.active, unverified),
    currentRankId: nullableUuid(r.currentRankId), currentRankName: nullableText(r.currentRankName, 200), candidateId: nullableUuid(r.candidateId),
    candidateVersion: r.candidateVersion === null ? null : whole(r.candidateVersion, 1, Number.MAX_SAFE_INTEGER, unverified),
    result: r.result === null ? null : oneOf(r.result, RESULTS, unverified), testing: bool(r.testing, unverified),
    testDate: r.testDate === null ? null : instant(r.testDate, unverified), paid: bool(r.paid, unverified),
    beltSize: nullableText(r.beltSize, BELT_TEST_LIMITS.beltSize), nextRankId: nullableUuid(r.nextRankId),
    decision: r.decision === null ? null : oneOf(r.decision, DECISIONS, unverified),
  };
}
const count = (v: unknown): number => whole(v, 0, Number.MAX_SAFE_INTEGER, unverified);
export function verifyBeltTestPage(value: unknown): BeltTestPage {
  const r = exact(value, ['canPromote', 'curricula', 'tests', 'test'], unverified);
  if (!Array.isArray(r.curricula) || !Array.isArray(r.tests)) unverified();
  let test: BeltTestDetail | null = null;
  if (r.test !== null) {
    const t = exact(r.test, [...SUMMARY_KEYS, 'ranks', 'students', 'summary'], unverified);
    if (!Array.isArray(t.ranks) || !Array.isArray(t.students)) unverified();
    const s = exact(t.summary, ['eligible', 'registered', 'paid', 'unpaidCents'], unverified);
    test = {
      ...summary(t),
      ranks: t.ranks.map((x: unknown) => {
        const y = exact(x, ['rankId', 'name', 'order', 'color'], unverified);
        return { rankId: uuid(y.rankId, unverified), name: name(y.name), order: whole(y.order, 1, Number.MAX_SAFE_INTEGER, unverified), color: nullableText(y.color, 40) };
      }),
      students: t.students.map(student),
      summary: { eligible: count(s.eligible), registered: count(s.registered), paid: count(s.paid), unpaidCents: count(s.unpaidCents) },
    };
  }
  return {
    canPromote: bool(r.canPromote, unverified),
    curricula: r.curricula.map((x: unknown) => { const y = exact(x, ['curriculumId', 'name'], unverified); return { curriculumId: uuid(y.curriculumId, unverified), name: name(y.name) }; }),
    tests: r.tests.map((x: unknown) => summary(exact(x, SUMMARY_KEYS, unverified))),
    test,
  };
}
export function verifyBeltTestCommandResult(value: unknown, input: BeltTestCommand): BeltTestCommandResult {
  const op = input.operation;
  const extra = op === 'ADD_ALL' ? ['added'] : op === 'SET_TESTING' ? ['enrollmentId', 'changed'] : op === 'PROMOTE' ? ['enrollmentId', 'promotionDecisionId']
    : op === 'SET_PAID' || op === 'SET_ENTRY' ? ['enrollmentId'] : [];
  const r = exact(value, ['operation', 'testId', ...extra, 'replayed'], unverified);
  if (r.operation !== op) unverified();
  const out: BeltTestCommandResult = { operation: op, testId: uuid(r.testId, unverified), replayed: bool(r.replayed, unverified) };
  if ('testId' in input && out.testId !== input.testId) unverified();
  if (Object.hasOwn(r, 'enrollmentId')) {
    out.enrollmentId = uuid(r.enrollmentId, unverified);
    if ('enrollmentId' in input && out.enrollmentId !== input.enrollmentId) unverified();
  }
  if (Object.hasOwn(r, 'added')) out.added = count(r.added);
  if (Object.hasOwn(r, 'changed')) out.changed = bool(r.changed, unverified);
  if (Object.hasOwn(r, 'promotionDecisionId')) out.promotionDecisionId = uuid(r.promotionDecisionId, unverified);
  return out;
}
