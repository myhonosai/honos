const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const C = require('@hon/contracts');
const { CommunicationWebhookController, communicationWebhookTransport } = require('../dist/communication/delivery/communication-webhook.controller.js');
const { SendGridEventWebhookVerifier } = require('../dist/communication/delivery/sendgrid-email-provider.js');
const { TwilioWebhookVerifier } = require('../dist/communication/delivery/twilio-text-provider.js');
const { SchoolGoogleLeadsService, googleLeadKeyHash } = require('../dist/marketing/social/school-google-leads.service.js');

const HOOK = '11111111-1111-4111-8111-111111111111';
const STAGE = '22222222-2222-4222-8222-222222222222';
const google = (over = {}) => ({
  lead_id: 'TeSter-123-ABCDEFGHIJKLMNOPQRSTUVWXYZ-abcdefghijklmnopqrstuvwxyz-0123456789-AaBbCcDdEeFfGgHhIiJjKkLl', api_version: '1.0', form_id: 40000000000,
  campaign_id: 12345678901, google_key: 'school-key', is_test: false, gcl_id: 'TeStGcLiD-123', adgroup_id: 20000000000, creative_id: 30000000000,
  user_column_data: [{ column_name: 'Full Name', string_value: 'Ada Lovelace', column_id: 'FULL_NAME' }, { column_name: 'User Email', string_value: 'ada@example.test', column_id: 'EMAIL' },
    { column_name: 'User Phone', string_value: '+15555550101', column_id: 'PHONE_NUMBER' }, { column_name: 'What class?', string_value: 'Kids', column_id: 'OTHER' }],
  future_field: { anything: true }, ...over,
});

test('Google lead form body: key and lead read; ids as strings; only name, email and phone kept; unknown fields ignored; bad shapes refused', () => {
  const { key, lead } = C.parseGoogleLeadWebhook(google());
  assert.equal(key, 'school-key');
  assert.deepEqual(lead, { leadId: google().lead_id, formId: '40000000000', campaignId: '12345678901', adgroupId: '20000000000', creativeId: '30000000000',
    gclid: 'TeStGcLiD-123', isTest: false, fullName: 'Ada Lovelace', firstName: null, lastName: null, email: 'ada@example.test', phone: '+15555550101' });
  assert.equal(C.parseGoogleLeadWebhook(google({ is_test: true })).lead.isTest, true);
  const split = C.parseGoogleLeadWebhook(google({ user_column_data: [{ column_id: 'FIRST_NAME', string_value: 'Ada' }, { column_id: 'LAST_NAME', string_value: 'L' }, { column_id: 'EMAIL', string_value: 'a@b.test' }] })).lead;
  assert.deepEqual([split.fullName, split.firstName, split.lastName], [null, 'Ada', 'L']);
  assert.equal(C.parseGoogleLeadWebhook(google({ form_id: '../x', gcl_id: 'a b' })).lead.formId, null);
  for (const bad of [null, [], google({ google_key: undefined }), google({ google_key: '' }), google({ lead_id: 'a b' }), google({ lead_id: 7 }),
    google({ is_test: 'yes' }), google({ user_column_data: {} })]) assert.throws(() => C.parseGoogleLeadWebhook(bad), JSON.stringify(bad)?.slice(0, 40));
});

test('Google webhook controller: key hashed before the database; 200 for created, test, replay, invalid contact and a turned-off hook; 403 wrong key; 429; 503', async () => {
  const calls = [];
  const run = async (outcome, body = Buffer.from(JSON.stringify(google())), hook = HOOK) => {
    const store = { isConfigured: () => true, recordGoogleLead: async (h, k, l) => { calls.push([h, k, l]); if (outcome instanceof Error) throw outcome; return { outcome, leadId: null }; } };
    const controller = new CommunicationWebhookController(store, new SendGridEventWebhookVerifier(() => ({})), new TwilioWebhookVerifier(() => ({})));
    try { return { status: 200, body: await controller.googleLead({ body }, hook) }; } catch (error) { return { status: error.getStatus(), code: error.getResponse().code }; }
  };
  for (const outcome of ['CREATED', 'TEST', 'REPLAYED', 'INVALID_CONTACT', 'SCHOOL_INACTIVE', 'DISABLED']) assert.deepEqual(await run(outcome), { status: 200, body: { received: true } }, outcome);
  assert.deepEqual(calls[0].slice(0, 2), [HOOK, createHash('sha256').update('school-key').digest('hex')]);
  assert.equal(JSON.stringify(calls[0][2]).includes('school-key'), false);
  assert.equal(JSON.stringify(calls[0][2]).includes('Kids'), false);
  assert.deepEqual(await run('NOT_FOUND'), { status: 403, code: 'GOOGLE_LEAD_KEY_REFUSED' });
  assert.deepEqual(await run('RATE_LIMITED'), { status: 429, code: 'GOOGLE_LEAD_RATE_LIMITED' });
  assert.deepEqual(await run(Object.assign(new Error('x'), { code: '22023' })), { status: 422, code: 'GOOGLE_LEAD_INVALID' });
  assert.deepEqual(await run(new Error('database down')), { status: 503, code: 'COMMUNICATION_WEBHOOK_RETRY' });
  const before = calls.length;
  assert.equal((await run('CREATED', Buffer.from('not json'))).status, 400);
  assert.equal((await run('CREATED', Buffer.from(JSON.stringify(google({ google_key: undefined }))))).status, 400);
  assert.equal((await run('CREATED', undefined, 'not-a-uuid')).status, 400);
  assert.equal((await run('CREATED', Buffer.alloc(70_000, 32))).status, 400);
  assert.equal(calls.length, before, 'nothing reaches the database for a refused body');
  const unconfigured = new CommunicationWebhookController({ isConfigured: () => false }, new SendGridEventWebhookVerifier(() => ({})), new TwilioWebhookVerifier(() => ({})));
  await assert.rejects(unconfigured.googleLead({ body: Buffer.from(JSON.stringify(google())) }, HOOK), e => e.getStatus() === 503);
});

test('Google webhook transport: POST JSON only, no query, cookie, credentials or compression, 64 KB at most', async () => {
  const transport = communicationWebhookTransport();
  const call = (over = {}) => new Promise((resolve) => {
    const req = Object.assign(require('node:stream').Readable.from([Buffer.from('{"a":1}')]), { method: 'POST', path: '/v1/communications/webhooks/google-leads/' + HOOK,
      originalUrl: '/v1/communications/webhooks/google-leads/' + HOOK, headers: { 'content-type': 'application/json', 'content-length': '7' } }, over);
    const res = { statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json() { resolve(this.statusCode); } };
    transport(req, res, () => resolve(Buffer.isBuffer(req.body) ? 'next' : 'no-body'));
  });
  assert.equal(await call(), 'next');
  assert.equal(await call({ method: 'GET' }), 400);
  assert.equal(await call({ originalUrl: '/v1/communications/webhooks/google-leads/' + HOOK + '?x=1' }), 400);
  assert.equal(await call({ headers: { 'content-type': 'text/plain', 'content-length': '7' } }), 400);
  assert.equal(await call({ headers: { 'content-type': 'application/json', 'content-length': '70000' } }), 400);
  assert.equal(await call({ headers: { 'content-type': 'application/json', cookie: 'a=b' } }), 400);
  assert.equal(await call({ path: '/v1/communications/webhooks/google-leads/x', originalUrl: '/v1/communications/webhooks/google-leads/x' }), 400);
});

test('school settings input is strict; the first save must make a key; a new key is 32 random bytes and only its SHA-256 reaches the database', async () => {
  const ok = { expectedVersion: null, pipelineStageId: STAGE, status: 'ACTIVE', newKey: true };
  assert.deepEqual(C.validateGoogleLeadSetInput(ok), ok);
  for (const bad of [{ ...ok, newKey: false }, { ...ok, expectedVersion: 0 }, { ...ok, status: 'ON' }, { ...ok, pipelineStageId: 'x' }, { ...ok, extra: 1 }, null])
    assert.throws(() => C.validateGoogleLeadSetInput(bad), JSON.stringify(bad));
  const hook = { hookId: HOOK, pipelineId: STAGE, pipelineStageId: STAGE, status: 'ACTIVE', version: 1, keySetAt: '2026-12-06T07:00:00Z', updatedAt: '2026-12-06T07:00:00Z',
    leads30Days: 0, skipped30Days: 0, lastLeadAt: null, lastTestAt: null };
  const seen = [];
  const database = { withTenantTransaction: async (_c, body) => body({ query: async (sql, args) => { if (args && /set_school_google_lead_hook/.test(sql)) seen.push(args); return { rows: [{ data: { record: { hook }, replayed: seen.length > 1 } }] }; } }) };
  const service = new SchoolGoogleLeadsService(database);
  const context = { principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'sub', idempotencyKey: 'k1', requestId: HOOK, correlationId: HOOK };
  process.env.HON_PUBLIC_API_ORIGIN = 'https://api.example.test';
  try {
    const first = await service.save(context, ok);
    assert.match(first.result.key, C.GOOGLE_LEAD_KEY);
    assert.equal(first.result.webhookUrl, 'https://api.example.test/v1/communications/webhooks/google-leads/' + HOOK);
    const sent = JSON.parse(seen[0][1]);
    assert.deepEqual(Object.keys(sent).sort(), ['expectedVersion', 'keySha256', 'pipelineStageId', 'status']);
    assert.equal(sent.keySha256, googleLeadKeyHash(first.result.key));
    assert.equal(seen[0][1].includes(first.result.key), false);
    const replay = await service.save(context, ok);
    assert.equal(replay.replayed, true); assert.equal(replay.result.key, null);
  } finally { delete process.env.HON_PUBLIC_API_ORIGIN; }
  const read = new SchoolGoogleLeadsService({ withTenantReadOnlyTransaction: async (_c, body) => body({ query: async () => ({ rows: [{ data: { hook } }] }) }) });
  assert.deepEqual(await read.read({ ...context, idempotencyKey: '' }), { hook, webhookUrl: null });
});
