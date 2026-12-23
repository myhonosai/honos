const { test } = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { StaffAlertsService, StaffAlertsController, StaffAlertsHumanUiGuard, staffAlertError, STAFF_ALERTS_COMMAND } = require('../dist/staff-alerts/staff-alerts.controller.js');

const ORG = '11111111-1111-4111-8111-111111111111', SCHOOL = '22222222-2222-4222-8222-222222222222', ME = '33333333-3333-4333-8333-333333333333';
const KEY = '55555555-5555-4555-8555-555555555555';
const view = (over = {}) => ({ newLeads: true, newMessages: false, newBookings: true, paymentFailures: false, expiringMemberships: true, promotions: false,
  canLeads: true, canMessages: true, canBookings: true, canPaymentFailures: false, canExpiringMemberships: true, canPromotions: true, version: 0, ...over });
const six = (on) => ({ newLeads: on, newMessages: on, newBookings: on, paymentFailures: on, expiringMemberships: on, promotions: on });

function database({ scopes = { 'conversation.read': true, 'people.read': true }, answer = view(), fail = null } = {}) {
  const calls = { resolve: [], queries: [], readOnly: [] };
  const client = { query: async (sql, params) => {
    calls.queries.push([sql, params]);
    if (/read_my_staff_alerts|set_my_staff_alerts/.test(sql)) { if (fail) throw fail; return { rows: [{ data: typeof answer === 'function' ? answer(params) : answer }] }; }
    return { rows: [] };
  } };
  return { calls,
    resolveAuthorizedScope: async (subject, school, permission) => { calls.resolve.push(permission);
      return scopes[permission] ? { principalId: ME, organizationId: ORG, schoolId: school } : undefined; },
    withTenantReadOnlyTransaction: async (context, work) => { calls.readOnly.push(true); return work(client); },
    withTenantTransaction: async (context, work) => { calls.readOnly.push(false); assert.equal(context.principalType, 'HUMAN_USER'); return work(client); } };
}
const req = { honIdentity: { externalSubject: 'auth0|coach' } };

test('0780 staff alerts API: reads own switches read-only with the verified subject', async () => {
  const db = database();
  const out = await new StaffAlertsController(new StaffAlertsService(db)).read(req, ORG, SCHOOL, {});
  assert.deepEqual(out, { data: view() });
  assert.deepEqual(db.calls.readOnly, [true]);
  const [sql, params] = db.calls.queries.find(([q]) => /read_my_staff_alerts/.test(q));
  assert.match(sql, /hon\.read_my_staff_alerts\(\$1\)/);
  assert.deepEqual(params, ['auth0|coach']);
  assert.match(db.calls.queries[0][0], /app\.hon_source','HUMAN_UI'/);
});

test('0780/0795 staff alerts API: staff who can see any one kind reach their switches; nobody else does', async () => {
  const db = database({ scopes: { 'people.read': true } });
  await new StaffAlertsController(new StaffAlertsService(db)).read(req, ORG, SCHOOL, {});
  assert.deepEqual(db.calls.resolve, ['conversation.read', 'people.read']);
  const payOnly = database({ scopes: { 'school_pay.read': true } });
  await new StaffAlertsController(new StaffAlertsService(payOnly)).read(req, ORG, SCHOOL, {});
  assert.deepEqual(payOnly.calls.resolve, ['conversation.read', 'people.read', 'schedule.session.read', 'school_pay.read']);
  const none = database({ scopes: {} });
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(none)).read(req, ORG, SCHOOL, {}), (e) => e.getStatus() === 403);
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(database())).read({}, ORG, SCHOOL, {}), (e) => e.getStatus() === 403);
  const other = database();
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(other)).read(req, '99999999-9999-4999-8999-999999999999', SCHOOL, {}), (e) => e.getStatus() === 403, 'a path naming another organization is refused');
});

test('0795 staff alerts API: set validates the body and key, sends exactly the six switches', async () => {
  const db = database({ answer: { record: view({ newMessages: true, version: 1 }), replayed: false } });
  const api = new StaffAlertsController(new StaffAlertsService(db));
  const out = await api.set(req, ORG, SCHOOL, six(true), KEY, {});
  assert.deepEqual(out, { data: { record: view({ newMessages: true, version: 1 }), replayed: false } });
  const [sql, params] = db.calls.queries.find(([q]) => /set_my_staff_alerts/.test(q));
  assert.match(sql, /current_setting\('app\.hon_request_id'\)::uuid/);
  assert.deepEqual(params, ['auth0|coach', JSON.stringify(six(true)), KEY]);
  assert.deepEqual(db.calls.readOnly, [false]);
  for (const body of [{ newLeads: true }, { newLeads: true, newMessages: true }, { ...six(true), promotions: 'yes' }, { ...six(true), extra: 1 }, null, []]) {
    await assert.rejects(api.set(req, ORG, SCHOOL, body, KEY, {}), (e) => e.getStatus() === 400);
  }
  await assert.rejects(api.set(req, ORG, SCHOOL, six(true), undefined, {}), (e) => e.getResponse().code === 'IDEMPOTENCY_KEY_REQUIRED');
  await assert.rejects(api.set(req, ORG, SCHOOL, six(true), KEY, { x: '1' }), (e) => e.getStatus() === 400);
});

test('0780 staff alerts API: database refusals map to clear errors, drift is never shown as saved', async () => {
  const cases = [['42501', 403, 'STAFF_ALERT_FORBIDDEN'], ['22023', 400, 'INVALID_STAFF_ALERTS'], ['23505', 409, 'STAFF_ALERT_IDEMPOTENCY_CONFLICT'], ['40001', 503, 'STAFF_ALERTS_TIMEOUT'], ['XX000', 503, 'STAFF_ALERTS_UNAVAILABLE']];
  for (const [code, status, name] of cases) {
    const db = database({ fail: Object.assign(new Error('x'), { code }) });
    await assert.rejects(new StaffAlertsController(new StaffAlertsService(db)).set(req, ORG, SCHOOL, six(false), KEY, {}),
      (e) => e.getStatus() === status && e.getResponse().code === name);
  }
  const drifted = database({ answer: { record: view(), replayed: false, extra: true } });
  const old = database({ answer: { record: { newLeads: true, newMessages: false, canLeads: true, canMessages: true, version: 0 }, replayed: false } });
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(old)).set(req, ORG, SCHOOL, six(false), KEY, {}), (e) => e.getStatus() === 503, 'a 0780-only answer is drift');
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(drifted)).set(req, ORG, SCHOOL, six(false), KEY, {}), (e) => e.getStatus() === 503);
  assert.throws(() => staffAlertError(Object.assign(new Error('x'), { code: '57014' })), (e) => e.getStatus() === 503);
});

test('0780 staff alerts API: writes need the staff-alerts human command header', () => {
  assert.equal(STAFF_ALERTS_COMMAND, 'staff-alerts');
  process.env.HON_PUBLIC_ORIGIN = 'https://app.myhonos.com';
  try {
    const guard = new StaffAlertsHumanUiGuard();
    const ctx = (headers) => ({ switchToHttp: () => ({ getRequest: () => ({ method: 'POST', headers: { cookie: 'x=1', origin: 'https://app.myhonos.com', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers } }) }) });
    assert.equal(guard.canActivate(ctx({ 'x-hon-human-command': 'staff-alerts' })), true);
    assert.throws(() => guard.canActivate(ctx({ 'x-hon-human-command': 'hon-conversation' })), (e) => e.getStatus() === 403);
  } finally { delete process.env.HON_PUBLIC_ORIGIN; }
});

const phone = (over = {}) => ({ phoneE164: '+15555550123', verified: false, codePending: true, leadTexts: true, canLeads: true, schoolCanText: true, version: 1, ...over });
function phoneDb(answer, fail = null) {
  const calls = { queries: [], readOnly: [] };
  const client = { query: async (sql, params) => {
    calls.queries.push([sql, params]);
    if (/staff_alert_phone/.test(sql)) { if (fail) throw fail; return { rows: [{ data: answer }] }; }
    return { rows: [] };
  } };
  return { calls, resolveAuthorizedScope: async (s, school) => ({ principalId: ME, organizationId: ORG, schoolId: school }),
    withTenantReadOnlyTransaction: async (c, work) => { calls.readOnly.push(true); return work(client); },
    withTenantTransaction: async (c, work) => { calls.readOnly.push(false); return work(client); } };
}

test('0820 text alerts API: reads own number read-only; set and verify send only the checked body', async () => {
  const read = phoneDb(phone());
  assert.deepEqual(await new StaffAlertsController(new StaffAlertsService(read)).readPhone(req, ORG, SCHOOL, {}), { data: phone() });
  assert.deepEqual(read.calls.readOnly, [true]);
  assert.deepEqual(read.calls.queries.find(([q]) => /read_my_staff_alert_phone\(\$1\)/.test(q))[1], ['auth0|coach']);

  const receipt = { record: phone(), codeQueued: true, codeAccepted: null, replayed: false };
  const set = phoneDb(receipt);
  const api = new StaffAlertsController(new StaffAlertsService(set));
  assert.deepEqual(await api.setPhone(req, ORG, SCHOOL, { phoneE164: '+15555550123', leadTexts: true }, KEY, {}), { data: receipt });
  assert.deepEqual(set.calls.queries.find(([q]) => /set_my_staff_alert_phone/.test(q))[1], ['auth0|coach', JSON.stringify({ phoneE164: '+15555550123', leadTexts: true }), KEY]);
  assert.deepEqual(set.calls.readOnly, [false]);
  for (const body of [{ phoneE164: '5555550123', leadTexts: true }, { phoneE164: '+15555550123' }, { phoneE164: null, leadTexts: 'yes' }, { phoneE164: null, leadTexts: true, x: 1 }, null]) {
    await assert.rejects(api.setPhone(req, ORG, SCHOOL, body, KEY, {}), (e) => e.getStatus() === 400);
  }
  await assert.rejects(api.setPhone(req, ORG, SCHOOL, { phoneE164: null, leadTexts: false }, 'nope', {}), (e) => e.getResponse().code === 'IDEMPOTENCY_KEY_REQUIRED');

  const ok = { record: phone({ verified: true, codePending: false }), codeQueued: false, codeAccepted: true, replayed: false };
  const verify = phoneDb(ok);
  const vapi = new StaffAlertsController(new StaffAlertsService(verify));
  assert.deepEqual(await vapi.verifyPhone(req, ORG, SCHOOL, { code: '012345' }, KEY, {}), { data: ok });
  assert.match(verify.calls.queries.find(([q]) => /verify_my_staff_alert_phone/.test(q))[0], /verify_my_staff_alert_phone\(\$1,\$2::jsonb,\$3,/);
  for (const body of [{ code: '12345' }, { code: 123456 }, { code: '123456', x: 1 }, {}]) {
    await assert.rejects(vapi.verifyPhone(req, ORG, SCHOOL, body, KEY, {}), (e) => e.getStatus() === 400);
  }
});

test('0820 text alerts API: code limit, used-up code and drift map to clear errors', async () => {
  const limit = phoneDb(null, Object.assign(new Error('STAFF_ALERT_CODE_LIMIT'), { code: 'P0001' }));
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(limit)).setPhone(req, ORG, SCHOOL, { phoneE164: '+15555550123', leadTexts: true }, KEY, {}),
    (e) => e.getStatus() === 429 && e.getResponse().code === 'STAFF_ALERT_CODE_LIMIT');
  const expired = phoneDb(null, Object.assign(new Error('STAFF_ALERT_CODE_EXPIRED'), { code: 'P0001' }));
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(expired)).verifyPhone(req, ORG, SCHOOL, { code: '123456' }, KEY, {}),
    (e) => e.getStatus() === 409 && e.getResponse().code === 'STAFF_ALERT_CODE_EXPIRED');
  const otherP0001 = phoneDb(null, Object.assign(new Error('SOMETHING_ELSE'), { code: 'P0001' }));
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(otherP0001)).verifyPhone(req, ORG, SCHOOL, { code: '123456' }, KEY, {}), (e) => e.getStatus() === 503);
  const drift = phoneDb({ record: phone(), codeQueued: true, replayed: false });
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(drift)).setPhone(req, ORG, SCHOOL, { phoneE164: null, leadTexts: false }, KEY, {}), (e) => e.getStatus() === 503);
  const badView = phoneDb({ ...phone(), phoneE164: '555' });
  await assert.rejects(new StaffAlertsController(new StaffAlertsService(badView)).readPhone(req, ORG, SCHOOL, {}), (e) => e.getStatus() === 503);
});
