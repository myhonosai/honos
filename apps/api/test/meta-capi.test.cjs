const { test } = require('node:test');
const assert = require('node:assert/strict');
const contracts = require('@hon/contracts');
const { MetaCapiVault, metaCapiVaultFromEnvironment, metaCapiSending } = require('../dist/marketing/meta-capi/meta-capi-vault.js');
const { MetaCapiClient, metaCapiBody, metaCapiOutcome, metaGraphVersion } = require('../dist/marketing/meta-capi/meta-capi-transport.js');
const { MetaCapiWorker } = require('../dist/marketing/meta-capi/meta-capi-worker.js');
const { MetaCapiService } = require('../dist/marketing/meta-capi/meta-capi.service.js');

// 0801 Meta Conversions API: sealed token, closed body, closed outcomes, worker off unless the owner approved sends.
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const KEY = Buffer.alloc(32, 7).toString('base64');
const TOKEN = 'EAAGtestTokenValue_1234567890abcd';
const env = { HON_META_CAPI_APPROVED: 'true', HON_COMMUNICATION_WORKER_DATABASE_URL: 'postgresql://worker@localhost/x', HON_META_CAPI_VAULT_KEY: KEY, HON_META_CAPI_VAULT_KEY_ID: 'k1' };
const vault = () => metaCapiVaultFromEnvironment(env);
const off = { enabled: false, datasetId: null, tokenSaved: false, tokenHint: null, enabledSince: null, version: 0, updatedAt: null,
  last7Days: { sent: 0, failed: 0, skipped: 0 }, waiting: 0, lastFailure: null };

test('0801 vault seals, opens only for the same school, dataset and key, and never keeps the token in the sealed text', () => {
  const v = vault();
  const binding = { schoolId: B, datasetId: '123456789012' };
  const sealed = v.seal(binding, TOKEN);
  assert.equal(sealed.keyId, 'k1');
  assert.equal(sealed.hint, 'abcd');
  assert.match(sealed.digest, /^[0-9a-f]{64}$/);
  assert.ok(!sealed.sealed.includes(TOKEN) && !sealed.sealed.includes(Buffer.from(TOKEN).toString('base64url')));
  assert.notEqual(v.seal(binding, TOKEN).sealed, sealed.sealed, 'fresh IV per seal');
  assert.equal(v.open(binding, 'k1', sealed.sealed), TOKEN);
  assert.throws(() => v.open({ schoolId: C, datasetId: '123456789012' }, 'k1', sealed.sealed));
  assert.throws(() => v.open({ schoolId: B, datasetId: '999999999999' }, 'k1', sealed.sealed));
  assert.throws(() => v.open(binding, 'k2', sealed.sealed));
  assert.throws(() => new MetaCapiVault(Buffer.alloc(32, 9), 'k1').open(binding, 'k1', sealed.sealed));
  const parts = sealed.sealed.split('.');
  parts[2] = parts[2].slice(0, -2) + (parts[2].endsWith('AA') ? 'AB' : 'AA');
  assert.throws(() => v.open(binding, 'k1', parts.join('.')));
  assert.throws(() => v.seal(binding, 'short'));
  assert.throws(() => v.seal(binding, 'has space in the token value!!'));
});

test('0801 sends only with owner approval, the worker login and a valid vault key', () => {
  assert.equal(metaCapiSending(env), true);
  assert.equal(metaCapiSending({ ...env, HON_META_CAPI_APPROVED: 'TRUE' }), false);
  assert.equal(metaCapiSending({ ...env, HON_META_CAPI_APPROVED: undefined }), false);
  assert.equal(metaCapiSending({ ...env, HON_COMMUNICATION_WORKER_DATABASE_URL: '' }), false);
  assert.equal(metaCapiSending({ ...env, HON_META_CAPI_VAULT_KEY: Buffer.alloc(16).toString('base64') }), false);
  assert.equal(metaCapiSending({ ...env, HON_META_CAPI_VAULT_KEY_ID: 'Bad Id' }), false);
  assert.equal(metaGraphVersion({}), 'v23.0');
  assert.equal(metaGraphVersion({ HON_META_GRAPH_VERSION: 'v24.0' }), 'v24.0');
  assert.equal(metaGraphVersion({ HON_META_GRAPH_VERSION: '../x' }), 'v23.0');
});

test('0801 request body carries Meta lead id, time and event id only', () => {
  const body = metaCapiBody({ eventId: A, datasetId: '123456789012', accessToken: TOKEN, metaLeadId: '123456789012345', eventName: 'Joined', eventTime: new Date('2026-12-16T00:00:00Z') });
  assert.deepEqual(body, { data: [{ event_name: 'Joined', event_time: 1797379200, event_id: A, action_source: 'system_generated',
    user_data: { lead_id: '123456789012345' }, custom_data: { event_source: 'crm', lead_event_source: 'HON OS' } }], access_token: TOKEN });
});

test('0801 Meta answers map to closed outcomes', () => {
  assert.deepEqual(metaCapiOutcome(200, { events_received: 1, fbtrace_id: 'AbC_1' }), { outcome: 'SENT', traceId: 'AbC_1' });
  assert.deepEqual(metaCapiOutcome(200, { events_received: 1, fbtrace_id: 'bad trace!' }), { outcome: 'SENT', traceId: 'none' });
  assert.deepEqual(metaCapiOutcome(200, { events_received: 0 }), { outcome: 'FAILED', failureCode: 'META_NOT_RECEIVED' });
  assert.deepEqual(metaCapiOutcome(429, null), { outcome: 'RETRYABLE', failureCode: 'META_RATE_LIMITED' });
  assert.deepEqual(metaCapiOutcome(503, null), { outcome: 'RETRYABLE', failureCode: 'META_SERVER_ERROR' });
  assert.deepEqual(metaCapiOutcome(400, { error: { code: 190 } }), { outcome: 'FAILED', failureCode: 'META_TOKEN_INVALID' });
  assert.deepEqual(metaCapiOutcome(401, {}), { outcome: 'FAILED', failureCode: 'META_TOKEN_INVALID' });
  assert.deepEqual(metaCapiOutcome(400, { error: { code: 17 } }), { outcome: 'RETRYABLE', failureCode: 'META_RATE_LIMITED' });
  assert.deepEqual(metaCapiOutcome(400, { error: { code: 200 } }), { outcome: 'FAILED', failureCode: 'META_PERMISSION_DENIED' });
  assert.deepEqual(metaCapiOutcome(400, { error: { code: 100 } }), { outcome: 'FAILED', failureCode: 'META_REFUSED' });
});

test('0801 client posts to the dataset over HTTPS with the token in the body and maps no answer to retry', async () => {
  const client = new MetaCapiClient();
  const calls = [];
  client.fetcher = async (url, init) => { calls.push({ url, init }); return { status: 200, json: async () => ({ events_received: 1, fbtrace_id: 'T1' }) }; };
  const event = { eventId: A, datasetId: '123456789012', accessToken: TOKEN, metaLeadId: '123456789012345', eventName: 'Joined', eventTime: new Date() };
  assert.deepEqual(await client.send(event), { outcome: 'SENT', traceId: 'T1' });
  assert.match(calls[0].url, /^https:\/\/graph\.facebook\.com\/v\d\d\.0\/123456789012\/events$/);
  assert.ok(!calls[0].url.includes(TOKEN));
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(JSON.parse(calls[0].init.body).access_token, TOKEN);
  client.fetcher = async () => { throw new Error('offline'); };
  assert.deepEqual(await client.send(event), { outcome: 'RETRYABLE', failureCode: 'NO_ANSWER' });
});

function store(rows) {
  const recorded = [];
  return { recorded, claims: 0, isConfigured: () => true,
    async claim() { this.claims += 1; return rows; },
    async record(eventId, leaseToken, outcome) { recorded.push({ eventId, leaseToken, outcome }); return { recorded: true }; } };
}

test('0801 worker does nothing, not even a claim, unless sends are approved', async () => {
  const s = store([]);
  const worker = new MetaCapiWorker(s, { send: async () => { throw new Error('must not send'); } });
  for (const e of [{}, { ...env, HON_META_CAPI_APPROVED: 'false' }, { ...env, HON_META_CAPI_VAULT_KEY: '' }]) {
    assert.deepEqual(await worker.runOnce(25, 120, e), { claimed: 0, sent: 0, failed: 0, retrying: 0, errors: 0 });
  }
  assert.equal(s.claims, 0);
});

test('0801 worker opens the token, sends, records, and refuses a claim it cannot verify or open', async () => {
  const v = vault();
  const sealed = v.seal({ schoolId: B, datasetId: '123456789012' }, TOKEN);
  const good = { eventId: A, leaseToken: C, schoolId: B, datasetId: '123456789012', sealedToken: sealed.sealed, tokenKeyId: 'k1',
    metaLeadId: '123456789012345', eventName: 'Joined', eventTime: new Date('2026-12-15T10:00:00Z'), attempts: 1 };
  const s = store([good, { ...good, metaLeadId: 'abc' }, { ...good, schoolId: '44444444-4444-4444-8444-444444444444' }, { ...good, eventId: B }]);
  const sent = [];
  const answers = [{ outcome: 'SENT', traceId: 'T' }, { outcome: 'RETRYABLE', failureCode: 'META_SERVER_ERROR' }];
  const worker = new MetaCapiWorker(s, { send: async event => { sent.push(event); return answers.shift(); } });
  const summary = await worker.runOnce(25, 120, env);
  assert.deepEqual(summary, { claimed: 4, sent: 1, failed: 2, retrying: 1, errors: 0 });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].accessToken, TOKEN);
  assert.deepEqual(s.recorded.map(r => r.outcome), [{ outcome: 'SENT', traceId: 'T' }, { outcome: 'FAILED', failureCode: 'UNVERIFIED_CLAIM' },
    { outcome: 'FAILED', failureCode: 'TOKEN_NOT_OPENED' }, { outcome: 'RETRYABLE', failureCode: 'META_SERVER_ERROR' }]);
});

test('0801 save input is closed and receipts are verified exactly', () => {
  const base = { datasetId: '123456789012', enabled: false, expectedVersion: 0 };
  assert.deepEqual(contracts.validateSaveMetaCapiInput(base), base);
  assert.deepEqual(contracts.validateSaveMetaCapiInput({ ...base, accessToken: TOKEN }), { ...base, accessToken: TOKEN });
  assert.deepEqual(contracts.validateSaveMetaCapiInput({ ...base, accessToken: null }), { ...base, accessToken: null });
  for (const bad of [{ ...base, datasetId: '12' }, { ...base, enabled: 'yes' }, { ...base, accessToken: 'short' }, { ...base, datasetId: null, accessToken: TOKEN },
    { ...base, extra: 1 }, { ...base, expectedVersion: -1 }, null, []]) {
    assert.throws(() => contracts.validateSaveMetaCapiInput(bad), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(contracts.verifyMetaCapiSettings(off), off);
  const on = { ...off, enabled: true, datasetId: '123456789012', tokenSaved: true, tokenHint: 'abcd', enabledSince: '2026-12-16T00:00:00.000Z', version: 1, updatedAt: '2026-12-16T00:00:00.000Z' };
  assert.deepEqual(contracts.verifyMetaCapiSettings(on, { ...base, enabled: true, accessToken: TOKEN }), on);
  assert.throws(() => contracts.verifyMetaCapiSettings(on, { ...base, enabled: true, accessToken: 'EAAGotherTokenValue_123456789wxyz' }));
  assert.throws(() => contracts.verifyMetaCapiSettings(on, { ...base, enabled: true, accessToken: null }));
  for (const bad of [{ ...on, tokenSaved: false, tokenHint: null }, { ...on, enabledSince: null }, { ...off, tokenHint: 'abcd' }, { ...off, sealedToken: 'v1.x' },
    { ...off, lastFailure: { code: 'bad code', at: '2026-12-16T00:00:00Z' } }, { ...off, version: 1 }]) {
    assert.throws(() => contracts.verifyMetaCapiSettings(bad), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(contracts.verifyMetaCapiPage({ settings: off, sending: false }), { settings: off, sending: false });
});

test('0801 service refuses before any database call, and will not take a token without a vault', async () => {
  const saved = { ...process.env };
  delete process.env.HON_META_CAPI_VAULT_KEY;
  try {
    const database = new Proxy({}, { get: () => () => { throw new Error('database must not be reached'); } });
    const service = new MetaCapiService(database);
    const staff = { organizationId: A, schoolId: B, principalId: C, principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'subject', requestId: A, correlationId: A, idempotencyKey: 'k' };
    await assert.rejects(() => service.read(staff), e => e.response.code === 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
    await assert.rejects(() => service.read({ ...staff, idempotencyKey: '', source: 'AI_AGENT' }), e => e.response.code === 'HUMAN_COMMAND_REQUIRED');
    await assert.rejects(() => service.read({ ...staff, idempotencyKey: '', externalSubject: '' }), e => e.response.code === 'META_CAPI_FORBIDDEN');
    await assert.rejects(() => service.save({ ...staff, idempotencyKey: '' }, { datasetId: null, enabled: false, expectedVersion: 0 }), e => e.response.code === 'IDEMPOTENCY_KEY_REQUIRED');
    await assert.rejects(() => service.save(staff, { datasetId: null, enabled: false, expectedVersion: 0, sealed: 'x' }), e => e.response.code === 'VALIDATION_FAILED');
    await assert.rejects(() => service.save(staff, { datasetId: '123456789012', enabled: true, expectedVersion: 0, accessToken: TOKEN }), e => e.response.code === 'META_CAPI_NOT_CONFIGURED');
  } finally { process.env = saved; }
});

test('0801 worker does not send an event with under 15 seconds of its lease left', async () => {
  const v = vault();
  const sealed = v.seal({ schoolId: B, datasetId: '123456789012' }, TOKEN);
  const good = { eventId: A, leaseToken: C, schoolId: B, datasetId: '123456789012', sealedToken: sealed.sealed, tokenKeyId: 'k1',
    metaLeadId: '123456789012345', eventName: 'Joined', eventTime: new Date(), attempts: 1 };
  const s = store([good, { ...good, eventId: B }]);
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  try {
    const worker = new MetaCapiWorker(s, { send: async () => { clock += 140_000; return { outcome: 'SENT', traceId: 'T' }; } });
    const summary = await worker.runOnce(10, 150, env);
    assert.deepEqual(summary, { claimed: 2, sent: 1, failed: 0, retrying: 0, errors: 1 });
    assert.equal(s.recorded.length, 1);
  } finally { Date.now = realNow; }
});
