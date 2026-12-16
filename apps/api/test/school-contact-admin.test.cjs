const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SchoolContactAdminController } = require('../dist/people/school-contact-admin.controller.js');
const { SchoolContactDuplicatesController } = require('../dist/people/school-contact-duplicates.controller.js');
const { SchoolContactAdminService } = require('../dist/people/school-contact-admin.service.js');

// C3 (0523): the merge / archive controller's closed requests and permission per call, and the service's input checks and
// error mapping (blockers are passed through as known codes only), without a database.
const ORG = '11111111-1111-4111-8111-111111111111';
const SCHOOL = '22222222-2222-4222-8222-222222222222';
const KEEP = '55555555-5555-4555-8555-555555555555';
const DUP = '66666666-6666-4666-8666-666666666666';
const HASH = 'a'.repeat(64);
const request = { honIdentity: { externalSubject: 'staff-subject' } };
const response = () => ({ statusCode: 0, status(code) { this.statusCode = code; return this; } });
const scopeDatabase = () => ({
  calls: [],
  async resolveAuthorizedScope(subject, schoolId, permission) { this.calls.push(permission); return { organizationId: ORG, schoolId: SCHOOL, principalId: 'p' }; },
});
const code = async (promise) => { try { await promise; return null; } catch (error) { return error.getResponse().code; } };
const body = async (promise) => { try { await promise; return null; } catch (error) { return error.getResponse(); } };
const context = { organizationId: ORG, schoolId: SCHOOL, principalId: 'p', principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'staff-subject',
  requestId: '77777777-7777-4777-8777-777777777777', correlationId: '77777777-7777-4777-8777-777777777777', idempotencyKey: 'key-1' };
const person = (personId, version = 3) => ({ personId, version, givenName: 'Kim', familyName: 'Lee', email: null, phoneE164: null });
const db = (data) => {
  const calls = [];
  const client = { async query(text, values) { if (/hon\.(read_school_contact|archive_school|restore_school|merge_school|dismiss_school_contact)/.test(text)) { calls.push([text, values]); return { rows: [{ data }] }; } return { rows: [] }; } };
  return { calls, async withTenantReadOnlyTransaction(_c, work) { return work(client); }, async withTenantTransaction(_c, work) { return work(client); } };
};
const failing = (error) => ({ async withTenantReadOnlyTransaction() { throw error; }, async withTenantTransaction() { throw error; } });
const pgError = (sqlState, message, hint) => Object.assign(new Error(message), { code: sqlState, hint });

test('school contact admin controller: each call resolves its own permission; keys and queries are closed', async () => {
  const scope = scopeDatabase();
  const admin = { calls: [], async archiveState(...a) { this.calls.push(['state', ...a]); return {}; }, async archive(...a) { this.calls.push(['archive', ...a]); return { receipt: {}, replayed: false }; },
    async mergePreview(...a) { this.calls.push(['preview', ...a]); return {}; }, async merge(...a) { this.calls.push(['merge', ...a]); return { receipt: {}, replayed: true }; } };
  const controller = new SchoolContactAdminController(scope, admin);
  await controller.archiveState(ORG, SCHOOL, KEEP, undefined, {}, request);
  const r = response();
  await controller.archive(ORG, SCHOOL, KEEP, 'key-1', {}, { version: 1 }, request, r);
  assert.equal(r.statusCode, 201);
  await controller.mergePreview(ORG, SCHOOL, KEEP, undefined, { mergePersonId: DUP }, request);
  const m = response();
  await controller.merge(ORG, SCHOOL, KEEP, 'key-2', {}, {}, request, m);
  assert.equal(m.statusCode, 200);
  assert.deepEqual(scope.calls, ['people.archive', 'people.archive', 'people.merge', 'people.merge']);
  assert.equal(await code(controller.archive(ORG, SCHOOL, KEEP, undefined, {}, {}, request, response())), 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal(await code(controller.archiveState(ORG, SCHOOL, KEEP, 'key', {}, request)), 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  assert.equal(await code(controller.mergePreview(ORG, SCHOOL, KEEP, undefined, { mergePersonId: DUP, x: '1' }, request)), 'VALIDATION_FAILED');
  assert.equal(await code(controller.restore(ORG, SCHOOL, KEEP, 'key-3', { a: '1' }, {}, request, response())), 'VALIDATION_FAILED');
});

test('school contact admin service: closed bodies before the database; verified receipts; fixed error codes', async () => {
  const touched = db(null);
  const service = new SchoolContactAdminService(touched);
  for (const value of [{}, { version: 0 }, { version: 1, extra: true }, { version: '1' }]) {
    assert.equal(await code(service.archive(context, KEEP, value, false)), 'VALIDATION_FAILED', JSON.stringify(value));
  }
  for (const value of [{ keepVersion: 1, mergePersonId: KEEP, mergeVersion: 1, planHash: HASH }, { keepVersion: 1, mergePersonId: DUP, mergeVersion: 1, planHash: 'x' },
    { keepVersion: 1, mergePersonId: DUP, mergeVersion: 1 }]) {
    assert.equal(await code(service.merge(context, KEEP, value)), 'VALIDATION_FAILED', JSON.stringify(value));
  }
  assert.equal(await code(service.mergePreview(context, KEEP, KEEP)), 'VALIDATION_FAILED');
  assert.equal(await code(service.archive({ ...context, source: 'AI_AGENT' }, KEEP, { version: 1 }, false)), 'HUMAN_COMMAND_REQUIRED');
  assert.equal(touched.calls.length, 0);

  const ok = db({ receipt: { personId: KEEP, version: 4, archived: true }, replayed: false });
  assert.deepEqual(await new SchoolContactAdminService(ok).archive(context, KEEP, { version: 3 }, false), { receipt: { personId: KEEP, version: 4, archived: true }, replayed: false });
  assert.deepEqual(JSON.parse(ok.calls[0][1][1]), { personId: KEEP, version: 3 });
  assert.equal(ok.calls[0][1][2], 'key-1');
  assert.equal(await code(new SchoolContactAdminService(ok).archive(context, KEEP, { version: 3 }, true)), 'SCHOOL_CONTACTS_UNAVAILABLE', 'a restore receipt must say archived false');

  const preview = { keep: person(KEEP), merge: person(DUP, 2), blockers: [], moves: { leads: 1, familyLinks: 0, billingAccounts: 0, consents: 1, conversations: 0,
    messages: 2, notes: 1, tasks: 0, tags: 1, fieldValues: 0, memberships: 0, attendance: 0, classes: 0, belts: 0, agreements: 0, activity: 0 }, stays: { consents: 0, studentHistory: 0 }, planHash: HASH };
  assert.equal((await new SchoolContactAdminService(db(preview)).mergePreview(context, KEEP, DUP)).planHash, HASH);
  assert.equal(await code(new SchoolContactAdminService(db({ ...preview, blockers: ['NOT_A_CODE'] })).mergePreview(context, KEEP, DUP)), 'SCHOOL_CONTACTS_UNAVAILABLE');
  // 0794: a preview is the full shape (messages move, so stays holds consents only); a kept 0523 receipt still replays.
  assert.equal(await code(new SchoolContactAdminService(db({ ...preview, stays: { consents: 0, studentHistory: 0, messages: 2 } })).mergePreview(context, KEEP, DUP)), 'SCHOOL_CONTACTS_UNAVAILABLE');
  assert.equal(await code(new SchoolContactAdminService(db({ ...preview, moves: { leads: 1, familyLinks: 0, billingAccounts: 0, consents: 1, conversations: 0 } })).mergePreview(context, KEEP, DUP)), 'SCHOOL_CONTACTS_UNAVAILABLE');
  const mergeBody = { keepVersion: 3, mergePersonId: DUP, mergeVersion: 2, planHash: HASH };
  const old = await new SchoolContactAdminService(db({ receipt: { keepPersonId: KEEP, keepVersion: 4, mergedPersonId: DUP, mergedVersion: 3,
    moved: { leads: 1, familyLinks: 0, billingAccounts: 0, consents: 1, conversations: 0 } }, replayed: true })).merge(context, KEEP, mergeBody);
  assert.deepEqual(old.receipt.moved, { leads: 1, familyLinks: 0, billingAccounts: 0, consents: 1, conversations: 0, messages: 0, notes: 0, tasks: 0, tags: 0, fieldValues: 0, memberships: 0, attendance: 0, classes: 0, belts: 0, agreements: 0, activity: 0 });
  const fresh = await new SchoolContactAdminService(db({ receipt: { keepPersonId: KEEP, keepVersion: 4, mergedPersonId: DUP, mergedVersion: 3, moved: preview.moves }, replayed: false })).merge(context, KEEP, mergeBody);
  assert.equal(fresh.receipt.moved.messages, 2);
  // 0805: a kept 0794 receipt replays with the student counts as 0; a student merge preview carries them and what stays.
  const m0794 = { leads: 0, familyLinks: 0, billingAccounts: 0, consents: 0, conversations: 0, messages: 1, notes: 0, tasks: 0, tags: 0, fieldValues: 0 };
  const r0794 = await new SchoolContactAdminService(db({ receipt: { keepPersonId: KEEP, keepVersion: 4, mergedPersonId: DUP, mergedVersion: 3, moved: m0794 }, replayed: true })).merge(context, KEEP, mergeBody);
  assert.deepEqual(r0794.receipt.moved, { ...m0794, memberships: 0, attendance: 0, classes: 0, belts: 0, agreements: 0, activity: 0 });
  const student = await new SchoolContactAdminService(db({ ...preview, moves: { ...preview.moves, memberships: 2, attendance: 9 }, stays: { consents: 0, studentHistory: 3 },
    blockers: ['SAME_PROGRAM_MEMBERSHIPS'] })).mergePreview(context, KEEP, DUP);
  assert.deepEqual([student.moves.memberships, student.moves.attendance, student.stays.studentHistory, student.blockers], [2, 9, 3, ['SAME_PROGRAM_MEMBERSHIPS']]);
  assert.equal(await code(new SchoolContactAdminService(db({ ...preview, moves: m0794 })).mergePreview(context, KEEP, DUP)), 'SCHOOL_CONTACTS_UNAVAILABLE', 'a preview is always the 0805 shape');
  assert.equal(await code(new SchoolContactAdminService(db({ ...preview, stays: { consents: 0 } })).mergePreview(context, KEEP, DUP)), 'SCHOOL_CONTACTS_UNAVAILABLE');

  assert.deepEqual(await body(new SchoolContactAdminService(failing(pgError('55000', 'SCHOOL_CONTACT_BLOCKED', '["HAS_OPEN_LEAD", "HAS_OPEN_BALANCE"]'))).archive(context, KEEP, { version: 3 }, false)),
    { code: 'SCHOOL_CONTACT_BLOCKED', blockers: ['HAS_OPEN_LEAD', 'HAS_OPEN_BALANCE'] });
  assert.deepEqual((await body(new SchoolContactAdminService(failing(pgError('55000', 'SCHOOL_CONTACT_BLOCKED', '["<script>"]'))).archive(context, KEEP, { version: 3 }, false))).blockers, []);
  for (const [error, expected] of [[pgError('42501', 'SCHOOL_CONTACT_ADMIN_FORBIDDEN'), 'SCHOOL_CONTACT_ADMIN_FORBIDDEN'], [pgError('P0002', 'SCHOOL_CONTACT_NOT_FOUND'), 'SCHOOL_CONTACT_NOT_FOUND'],
    [pgError('40001', 'SCHOOL_CONTACT_VERSION_CONFLICT'), 'SCHOOL_CONTACT_VERSION_CONFLICT'], [pgError('40001', 'SCHOOL_CONTACT_PREVIEW_STALE'), 'SCHOOL_CONTACT_PREVIEW_STALE'],
    [pgError('23505', 'IDEMPOTENCY_KEY_REUSED'), 'IDEMPOTENCY_KEY_REUSED'], [pgError('40001', 'IDEMPOTENCY_IN_PROGRESS'), 'SCHOOL_CONTACT_CONFLICT'], [pgError('57014', 'timeout'), 'SCHOOL_CONTACTS_UNAVAILABLE']]) {
    assert.equal(await code(new SchoolContactAdminService(failing(error)).archive(context, KEEP, { version: 3 }, false)), expected, error.message);
  }
});

test('contact duplicates (0794): people.merge per call, closed requests, verified groups and dismissal receipts', async () => {
  const scope = scopeDatabase();
  const admin = { calls: [], async duplicates(...a) { this.calls.push(['list', ...a]); return { groups: [] }; },
    async dismissDuplicate(...a) { this.calls.push(['dismiss', ...a]); return { receipt: {}, replayed: false }; } };
  const controller = new SchoolContactDuplicatesController(scope, admin);
  await controller.list(ORG, SCHOOL, undefined, {}, request);
  const r = response();
  await controller.dismiss(ORG, SCHOOL, 'key-1', {}, { personIds: [KEEP, DUP] }, request, r);
  assert.equal(r.statusCode, 201);
  assert.deepEqual(scope.calls, ['people.merge', 'people.merge']);
  assert.equal(await code(controller.list(ORG, SCHOOL, 'k', {}, request)), 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  assert.equal(await code(controller.list(ORG, SCHOOL, undefined, { a: '1' }, request)), 'VALIDATION_FAILED');
  assert.equal(await code(controller.dismiss(ORG, SCHOOL, undefined, {}, {}, request, response())), 'IDEMPOTENCY_KEY_REQUIRED');

  const dup = (personId, over = {}) => ({ personId, version: 1, givenName: 'Kim', familyName: 'Lee', email: 'kim@example.test', phoneE164: null,
    createdAt: '2026-12-01T10:00:00.000Z', student: false, memberships: 0, openLeads: 0, ...over });
  const groups = { groups: [{ reason: 'EMAIL', people: [dup(KEEP, { student: true, memberships: 1 }), dup(DUP)], suggestedKeepPersonId: KEEP }] };
  const read = db(groups);
  assert.equal((await new SchoolContactAdminService(read).duplicates(context)).groups[0].suggestedKeepPersonId, KEEP);
  assert.deepEqual(JSON.parse(read.calls[0][1][1]), {});
  for (const bad of [{ groups: [{ ...groups.groups[0], suggestedKeepPersonId: '77777777-7777-4777-8777-777777777777' }] }, { groups: [{ ...groups.groups[0], people: [dup(KEEP)] }] },
    { groups: [{ ...groups.groups[0], reason: 'BIRTHDAY' }] }, { groups: [{ ...groups.groups[0], people: [dup(KEEP), dup(KEEP)] }] }, { groups: [], extra: 1 }]) {
    assert.equal(await code(new SchoolContactAdminService(db(bad)).duplicates(context)), 'SCHOOL_CONTACTS_UNAVAILABLE', JSON.stringify(bad).slice(0, 80));
  }
  const touched = db(null);
  for (const bad of [{}, { personIds: [KEEP] }, { personIds: [KEEP, KEEP] }, { personIds: [KEEP, 'x'] }, { personIds: [KEEP, DUP], extra: 1 }]) {
    assert.equal(await code(new SchoolContactAdminService(touched).dismissDuplicate(context, bad)), 'VALIDATION_FAILED', JSON.stringify(bad));
  }
  assert.equal(touched.calls.length, 0);
  const [lo, hi] = [KEEP, DUP].sort();
  const ok = db({ receipt: { personIds: [lo, hi], dismissed: true }, replayed: false });
  assert.deepEqual((await new SchoolContactAdminService(ok).dismissDuplicate(context, { personIds: [DUP, KEEP] })).receipt, { personIds: [lo, hi], dismissed: true });
  assert.deepEqual(JSON.parse(ok.calls[0][1][1]), { personIds: [DUP, KEEP] });
  assert.equal(await code(new SchoolContactAdminService(db({ receipt: { personIds: [hi, lo], dismissed: true }, replayed: false })).dismissDuplicate(context, { personIds: [DUP, KEEP] })), 'SCHOOL_CONTACTS_UNAVAILABLE');
});
