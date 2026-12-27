// Golden master for area 2 of the code cleanup: every service command that copies the
// idempotency reservation block is driven to that block, and the earlier use of the same
// Idempotency-Key is answered in each of five ways (missing, another request, completed,
// completed without a body, still in progress). The outcome and the queries up to that point
// are pinned as they are today, so the shared helper can replace the copies without any change.
// Expected values come from the current code (characterization), not from a spec.
// Re-record on purpose only: HON_UPDATE_GOLDEN=1 node --test test/idempotency-reservations.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('reflect-metadata');

const U = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ORG = U(1), SCHOOL = U(2), PRINCIPAL = U(3), KEY = U(4), REQ = U(5), ID = U(6), ID2 = U(7), ID3 = U(8);
const ctx = (patch = {}) => ({ organizationId: ORG, schoolId: SCHOOL, principalId: PRINCIPAL, principalType: 'HUMAN_USER', source: 'HUMAN_UI',
  requestId: REQ, correlationId: REQ, idempotencyKey: KEY, externalSubject: 'signed-subject', ...patch });
const IDEM_INSERT = /INSERT INTO hon\.idempotency_records/, IDEM_SELECT = /FROM hon\.idempotency_records/;
function row(defaults) {
  return new Proxy({}, { get: (_t, k) => (typeof k === 'string' && k in defaults ? defaults[k] : (k === 'then' ? undefined : (typeof k === 'string' ? `v_${k}` : undefined))),
    has: () => true, ownKeys: () => Object.keys(defaults), getOwnPropertyDescriptor: (_t, k) => ({ enumerable: true, configurable: true, value: defaults[k] }) });
}
// What the earlier, unfinished or finished use of the same key looks like.
const MODES = {
  missing: null,
  otherRequest: () => ({ request_fingerprint: 'a-different-request', status: 'COMPLETED', response_body: { earlier: 'answer' } }),
  completed: (fp) => ({ request_fingerprint: fp, status: 'COMPLETED', response_body: { earlier: 'answer' } }),
  completedWithoutBody: (fp) => ({ request_fingerprint: fp, status: 'COMPLETED', response_body: null }),
  inProgress: (fp) => ({ request_fingerprint: fp, status: 'IN_PROGRESS', response_body: null }),
};
// The copies spell the same two statements with different spacing and optional ::uuid casts
// (the columns are uuid, so the casts change nothing). Those two are logged by name; any
// other spelling stays raw text, so a real change to either statement still shows.
const squash = (sql) => sql.replace(/::uuid/g, '').replace(/\s+/g, '');
const RESERVE = squash(`INSERT INTO hon.idempotency_records (organization_id, school_id, principal_id, idempotency_key, request_fingerprint, status, expires_at)
  VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS', now() + interval '24 hours')
  ON CONFLICT (organization_id, school_id, principal_id, idempotency_key) DO NOTHING RETURNING id`);
const READ_RECORD = squash(`SELECT request_fingerprint, status, response_body FROM hon.idempotency_records
  WHERE organization_id = $1 AND school_id = $2 AND principal_id = $3 AND idempotency_key = $4 FOR UPDATE`);
function label(text) {
  const squashed = squash(text);
  if (squashed === RESERVE) return '<reserve idempotency key>';
  if (squashed === READ_RECORD) return '<read idempotency record for update>';
  return text.replace(/\s+/g, ' ').trim();
}
function makeDb(mode, log, defaults) {
  let fingerprint;
  const client = { query: async (sql, values) => {
    const text = typeof sql === 'string' ? sql : sql.text;
    log.push([label(text), values ?? null]);
    if (IDEM_INSERT.test(text)) { fingerprint = values[4]; return { rowCount: 0, rows: [] }; }
    if (IDEM_SELECT.test(text)) { const r = MODES[mode]; return r ? { rowCount: 1, rows: [r(fingerprint)] } : { rowCount: 0, rows: [] }; }
    return { rowCount: 1, rows: [row(defaults)] };
  }, release() {} };
  const work = async (_c, fn) => fn(client);
  return new Proxy({ withTenantTransaction: work, withTenantReadOnlyTransaction: work }, { get: (t, k) => (k in t ? t[k] : (k === 'then' ? undefined : async () => row(defaults))) });
}
// Answers for every other query: the caller's own scope, an entitled tier, a found record.
const DEFAULTS = { principal_id: PRINCIPAL, organization_id: ORG, school_id: SCHOOL, organizationId: ORG, schoolId: SCHOOL, principalId: PRINCIPAL,
  tier: 'COMPLETE', id: ID, version: 1, status: 'ACTIVE', ok: true, allowed: true, locked: true, exists: true };
const D = (p) => require('../dist/' + p);
const T1 = '2027-03-01T17:00:00.000Z', T2 = '2027-03-01T18:00:00.000Z';
const auth = { externalSubject: 'signed-subject' };
const COMMANDS = [
  ['program.create', () => new (D('programs/program.service.js').ProgramService)(db()), (s) => s.create(ctx(), { name: 'Little Dragons', description: null, minimumAgeMonths: 48, maximumAgeMonths: 84 })],
  ['program-management.update', () => new (D('programs/program-management.service.js').ProgramManagementService)(db()), (s) => s.update(ctx(), ID, { expectedVersion: 3, name: 'Tigers', description: null, minimumAgeMonths: 48, maximumAgeMonths: 84 })],
  ['trial-appointment.schedule', () => new (D('crm/trial-appointment.service.js').TrialAppointmentService)(db()), (s) => s.schedule(ctx(), ID, { startsAt: T1, endsAt: T2 }, auth)],
  ['trial-appointment-outcome.record', () => new (D('crm/trial-appointment-outcome.service.js').TrialAppointmentOutcomeService)(db()), (s) => s.record(ctx(), ID, { status: 'NO_SHOW', expectedVersion: 1 }, auth), { status: 'SCHEDULED', appointmentType: 'TRIAL' }],
  ['trial-appointment-reschedule.reschedule', () => new (D('crm/trial-appointment-reschedule.service.js').TrialAppointmentRescheduleService)(db()), (s) => s.reschedule(ctx(), ID, { startsAt: T1, endsAt: T2, expectedVersion: 3 }, auth), { status: 'SCHEDULED', appointmentType: 'TRIAL', version: 3 }],
  ['lead.create', () => new (D('crm/lead.service.js').LeadService)(db()), (s) => s.create(ctx(), { pipelineId: ID2, pipelineStageId: ID3, primaryContact: { givenName: 'Ari', familyName: 'Stone' } })],
  ['pipeline.create', () => new (D('crm/pipeline.service.js').PipelineService)(db()), (s) => s.create(ctx(), { name: 'Main', stages: [{ name: 'New' }, { name: 'Won', terminalStatus: 'WON' }] })],
  ['pipeline.createStarter', () => new (D('crm/pipeline.service.js').PipelineService)(db()), (s) => s.createStarter(ctx(), auth)],
  ['pipeline.createFromTemplate', () => new (D('crm/pipeline.service.js').PipelineService)(db()), (s) => s.createFromTemplate(ctx(), auth, 'KIDS_PROGRAM')],
  ['billing-account.create', () => new (D('billing/billing-account.service.js').BillingAccountService)(db()), (s) => s.create(ctx(), { responsiblePersonId: ID2, currency: 'USD' }), { authorized: true }],
  ['membership.createDraft', () => new (D('billing/membership.service.js').MembershipService)(db()), (s) => s.createDraft(ctx(), { billingAccountId: ID, planId: ID2, studentId: ID3 })],
  ['invoice.issue', () => new (D('billing/invoice.service.js').InvoiceService)(db()), (s) => s.issue(ctx(), ID, { expectedVersion: 1 })],
  ['invoice.createDraft', () => new (D('billing/invoice.service.js').InvoiceService)(db()), (s) => s.createDraft(ctx(), { billingAccountId: ID2, membershipId: ID3, currency: 'USD', subtotalMinor: 1250, dueAt: '2030-05-01T09:15:30-07:00' })],
  ['curriculum-rank.create', () => new (D('curriculum/curriculum-rank.service.js').CurriculumRankService)(db()), (s) => s.create(ctx(), ID, { name: 'Yellow', sortOrder: 1 })],
  ['curriculum.create', () => new (D('curriculum/curriculum.service.js').CurriculumService)(db()), (s) => s.create(ctx(), { name: 'Kids' })],
  ['class-booking.create', () => new (D('schedule/class-booking.service.js').ClassBookingService)(db()), (s) => s.create(ctx(), ID, { studentProfileId: ID2, bookingKind: 'REGULAR' })],
  ['planned-absence-review.decide', () => new (D('schedule/planned-absence-review.service.js').PlannedAbsenceReviewService)(db()), (s) => s.decide(ctx(), ID, { decision: 'APPROVED', reviewNote: 'Private human rationale', expectedVersion: 1 }), { status: 'SUBMITTED' }],
  ['class-session.create', () => new (D('schedule/class-session.service.js').ClassSessionService)(db()), (s) => s.create(ctx(), { programId: ID, name: 'Morning fundamentals', roomName: 'Dojo A', startsAt: T1, endsAt: T2, capacity: 12, bookingPolicy: 'REQUIRED_BOOKING' })],
  ['agent-voice.save', () => new (D('preferences/agent-voice.service.js').AgentVoiceService)(db()), (s) => s.save(ctx(), { agentKey: 'HON', voiceChoice: 'DEFAULT' })],
  ['interface-theme.save', () => new (D('preferences/interface-theme.service.js').InterfaceThemeService)(db()), (s) => s.save(ctx(), { interfaceTheme: 'MODERN', selectedVia: 'SETTINGS' })],
  ['communication-consent.record', () => new (D('communication/communication-consent.service.js').CommunicationConsentService)(db()), (s) => s.record(ctx(), ID, 'SMS', { status: 'OPTED_OUT', source: 'STAFF', capturedAt: '2026-11-09T02:00:00.000Z', expectedVersion: 1 })],
  ['testing-candidate.register', () => new (D('testing/testing-candidate.service.js').TestingCandidateService)(db()), (s) => s.register(ctx(), ID, { studentCurriculumEnrollmentId: ID2, targetRankId: ID3, instructorNotes: '  PRIVATE_NOTE  ' })],
  ['testing-candidate.grade', () => new (D('testing/testing-candidate.service.js').TestingCandidateService)(db()), (s) => s.grade(ctx(), ID, { result: 'PASSED', instructorNotes: '  PRIVATE_NOTE  ', expectedVersion: 3 }), { result: 'PENDING', version: 3 }],
  ['promotion-decision.decide', () => new (D('testing/promotion-decision.service.js').PromotionDecisionService)(db()), (s) => s.decide(ctx(), ID, { expectedVersion: 3, status: 'PROMOTED', rationale: '  PRIVATE_RATIONALE  ' }), { result: 'PASSED', version: 3 }],
  ['testing-event.create', () => new (D('testing/testing-event.service.js').TestingEventService)(db()), (s) => s.create(ctx(), { curriculumId: ID, name: 'Spring test', startsAt: T1 })],
  ['ai-team.update', () => new (D('ai-team/ai-team.service.js').AiTeamService)(db()), (s) => s.update(ctx(), 'alex', { expectedVersion: 1, displayName: 'HON' })],
  ['person.create', () => new (D('people/person.service.js').PersonService)(db()), (s) => s.create(ctx(), { givenName: 'Sam', familyName: 'Lee' })],
  ['parent-planned-absence.request', () => new (D('families/parent-planned-absence.service.js').ParentPlannedAbsenceService)(db()), (s) => s.request({ organizationId: ORG, schoolId: SCHOOL, principalId: PRINCIPAL, familyId: ID2, accessLevel: 'FULL' }, ID2, ctx(), { studentProfileId: ID3, startsAt: T1, endsAt: T2, reason: 'Trip' }, 'signed-subject')],
  ['family.create', () => new (D('families/family.service.js').FamilyService)(db()), (s) => s.create(ctx(), { displayName: 'Lee family' })],
  ['family.addMember', () => new (D('families/family.service.js').FamilyService)(db()), (s) => s.addMember(ctx(), ID, { personId: ID2, relationship: 'GUARDIAN' })],
  ['knowledge-article.create', () => new (D('knowledge/knowledge-article.service.js').KnowledgeArticleService)(db()), (s) => s.create(ctx(), { title: 'Belt test rules', body: 'Arrive early.', audience: 'STAFF' })],
  ['knowledge-article.approve', () => new (D('knowledge/knowledge-article.service.js').KnowledgeArticleService)(db()), (s) => s.approve(ctx(), ID, { expectedVersion: 1, effectiveFrom: T1 }), { lifecycle: 'DRAFT', audience: 'STAFF' }],
  ['communication-message.create', () => new (D('communication/communication-message.service.js').CommunicationMessageService)(db()), (s) => s.create(ctx(), { recipientPersonId: ID2, channel: 'SMS', content: 'See you at class.' })],
  ['communication-message.queue', () => new (D('communication/communication-message.service.js').CommunicationMessageService)(db()), (s) => s.queue(ctx(), ID, { expectedVersion: 1 })],
  ['communication-message.cancel', () => new (D('communication/communication-message.service.js').CommunicationMessageService)(db()), (s) => s.changeSchedule(ctx(), ID, { expectedVersion: 1 }, 'CANCELLED')],
];
let current; function db() { return current(); }

const GOLDEN = path.join(__dirname, 'fixtures/idempotency-reservations.golden.json');
function outcomeOf(error) {
  if (typeof error?.getStatus === 'function') return { status: error.getStatus(), response: error.getResponse() };
  return { error: error?.message ?? String(error) };
}
async function record() {
  const entries = [];
  for (const [name, make, run, overrides] of COMMANDS) {
    for (const mode of Object.keys(MODES)) {
      const log = [];
      current = () => makeDb(mode, log, { ...DEFAULTS, ...overrides });
      let outcome;
      try { outcome = { value: await run(make()) }; } catch (error) { outcome = outcomeOf(error); }
      entries.push(JSON.parse(JSON.stringify({ name, mode, outcome, reachedReservation: log.some(([q]) => q === '<read idempotency record for update>' || IDEM_SELECT.test(q)), queries: log })));
    }
  }
  return entries;
}
const serialize = (entries) => `[\n${entries.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`;

test('every copied idempotency reservation keeps its exact outcome and queries for each earlier-use state', async () => {
  const entries = await record();
  for (const entry of entries) assert.equal(entry.reachedReservation, true, `${entry.name} no longer reaches its reservation`);
  if (process.env.HON_UPDATE_GOLDEN === '1') fs.writeFileSync(GOLDEN, serialize(entries));
  assert.equal(serialize(entries), fs.readFileSync(GOLDEN, 'utf8'));
});
