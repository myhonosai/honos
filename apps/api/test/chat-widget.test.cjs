const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
require('reflect-metadata');
const { PublicSiteChatService, publicSiteChatTransport, PublicChatWidgetController } = require('../dist/website/public-site-chat.js');
const { ChatWidgetSettingsService, ChatWidgetSettingsController, ChatWidgetHumanUiGuard, chatWidgetError, CHAT_WIDGET_COMMAND } = require('../dist/website/chat-widget-settings.controller.js');

// Mocked boundary tests for the 0781 chat bubble on a school's own website. The database behaviour (switch, code, token
// scope, limits, staff replies, custody) is proven against PostgreSQL by packages/database/scripts/test-school-chat-widget.mjs.
const KEY = 'c'.repeat(48), T = 'A'.repeat(43);
const view = { visitorName: 'Sam', messages: [{ id: randomUUID(), from: 'VISITOR', body: 'Hi', at: '2026-12-10T05:00:00.000Z' }] };
const startBody = (patch = {}) => ({ name: 'Sam', email: 'sam@example.invalid', message: 'Hi', clientMessageId: randomUUID(), ...patch });
function publicService(answer) {
  const calls = [];
  const reply = (name) => async (...args) => { calls.push([name, ...args]); if (answer instanceof Error) throw answer; return answer; };
  const db = { readChatWidgetFace: reply('face'), startChatWidgetChat: reply('start'), sendChatWidgetChat: reply('send'), readChatWidgetChat: reply('read') };
  return { chats: new PublicSiteChatService(db), calls };
}

test('0781 bubble face: only an exact OK answer shows; anything else is unavailable; a bad code never reaches the database', async () => {
  const ok = publicService({ result: 'OK', schoolName: 'Tiger Dojo', heading: 'Questions?', greeting: 'Hi!' });
  assert.deepEqual(await ok.chats.widgetFace(KEY), { result: 'ok', schoolName: 'Tiger Dojo', heading: 'Questions?', greeting: 'Hi!' });
  assert.deepEqual(ok.calls[0], ['face', KEY]);
  assert.deepEqual(await publicService({ result: 'UNAVAILABLE' }).chats.widgetFace(KEY), { result: 'unavailable' });
  assert.deepEqual(await publicService({ result: 'OK', schoolName: 'x', heading: 'x'.repeat(81), greeting: '' }).chats.widgetFace(KEY), { result: 'unavailable' });
  assert.deepEqual(await publicService(Object.assign(new Error('secret'), { code: 'XX000' })).chats.widgetFace(KEY), { result: 'unavailable' });
  const bad = publicService({ result: 'OK' });
  for (const key of ['', 'C'.repeat(48), 'c'.repeat(47), `${'c'.repeat(47)}g`, ['c'.repeat(48)]]) assert.deepEqual(await bad.chats.widgetFace(key), { result: 'invalid' });
  assert.equal(bad.calls.length, 0);
});

test('0781 bubble chat: start sends only the token hash; send and read need the code and a well-formed token', async () => {
  const s = publicService({ result: 'STARTED', ...view });
  const out = await s.chats.widgetStart(KEY, startBody());
  assert.equal(out.result, 'started');
  const [, key, , hash] = s.calls[0];
  assert.equal(key, KEY);
  assert.deepEqual(hash, createHash('sha256').update(Buffer.from(out.token, 'base64url')).digest());
  assert(!JSON.stringify(s.calls).includes(out.token));
  const r = publicService({ result: 'OK', ...view });
  assert.equal((await r.chats.widgetRead(KEY, T)).result, 'ok');
  assert.equal((await r.chats.widgetSend(KEY, T, { message: 'Hi', clientMessageId: randomUUID() })).result, 'ok');
  const n = r.calls.length;
  assert.deepEqual(await r.chats.widgetRead('nope', T), { result: 'invalid' });
  assert.deepEqual(await r.chats.widgetRead(KEY, 'short'), { result: 'invalid' });
  assert.deepEqual(await r.chats.widgetSend(KEY, T, { message: 'x', clientMessageId: randomUUID(), more: 1 }), { result: 'invalid' });
  assert.deepEqual(await r.chats.widgetStart(KEY, startBody({ website: 'bot' })), { result: 'invalid' });
  assert.deepEqual(await r.chats.widgetStart(KEY, null), { result: 'invalid' });
  assert.equal(r.calls.length, n);
  for (const [db, expected] of [['GONE', 'gone'], ['RATE_LIMITED', 'rate-limited'], ['UNAVAILABLE', 'unavailable'], ['WHAT', 'unavailable']]) {
    assert.equal((await publicService({ result: db, ...view }).chats.widgetRead(KEY, T)).result, expected, db);
  }
});

test('0781 bubble controller: face is 200 or 404, with no other status', async () => {
  const statuses = [];
  const res = () => ({ status(c) { statuses.push(c); return { json(b) { return b; } }; } });
  await new PublicChatWidgetController(publicService({ result: 'OK', schoolName: 'Tiger Dojo', heading: '', greeting: '' }).chats).face(KEY, res());
  await new PublicChatWidgetController(publicService({ result: 'UNAVAILABLE' }).chats).face(KEY, res());
  await new PublicChatWidgetController(publicService({ result: 'OK' }).chats).face('nope', res());
  assert.deepEqual(statuses, [200, 404, 400]);
});

test('0781 transport: canonical bubble paths; face is GET-only; no query', () => {
  const run = (method, path, originalUrl = path, headers = {}) => {
    let code = null, nexted = false;
    const res = { setHeader() {}, status(c) { code = c; return { json() {} }; } };
    publicSiteChatTransport()({ method, path, originalUrl, headers }, res, () => { nexted = true; });
    return nexted ? 'next' : code;
  };
  assert.equal(run('GET', `/v1/public/chat-widget/${KEY}/face`), 'next');
  assert.equal(run('GET', `/v1/public/chat-widget/${KEY}/messages`), 'next');
  assert.equal(run('GET', `/v1/public/chat-widget/${KEY}/start`), 400);
  assert.equal(run('POST', `/v1/public/chat-widget/${KEY}/face`, undefined, { 'content-type': 'application/json' }), 400);
  assert.equal(run('GET', `/v1/public/chat-widget/${KEY}/face`, `/v1/public/chat-widget/${KEY}/face?x=1`), 400);
  assert.equal(run('GET', `/v1/public/chat-widget/${'C'.repeat(48)}/face`), 400);
  assert.equal(run('GET', '/v1/public/chat-widget/short/face'), 400);
  assert.equal(run('POST', `/v1/public/chat-widget/${KEY}/start`, undefined, { 'content-type': 'text/plain' }), 400);
});

const ORG = '11111111-1111-4111-8111-111111111111', SCHOOL = '22222222-2222-4222-8222-222222222222', ME = '33333333-3333-4333-8333-333333333333';
const IDEM = '55555555-5555-4555-8555-555555555555';
const settings = (over = {}) => ({ enabled: true, heading: 'Questions?', greeting: 'Hi!', publicKey: KEY, version: 1, live: true, canManage: true, ...over });
function database({ allowed = true, answer = settings(), fail = null } = {}) {
  const calls = { resolve: [], queries: [], readOnly: [] };
  const client = { query: async (sql, params) => {
    calls.queries.push([sql, params]);
    if (/school_chat_widget/.test(sql)) { if (fail) throw fail; return { rows: [{ data: answer }] }; }
    return { rows: [] };
  } };
  return { calls,
    resolveAuthorizedScope: async (subject, school, permission) => { calls.resolve.push(permission); return allowed ? { principalId: ME, organizationId: ORG, schoolId: school } : undefined; },
    withTenantReadOnlyTransaction: async (context, work) => { calls.readOnly.push(true); return work(client); },
    withTenantTransaction: async (context, work) => { calls.readOnly.push(false); assert.equal(context.principalType, 'HUMAN_USER'); return work(client); } };
}
const req = { honIdentity: { externalSubject: 'auth0|coach' } };

test('0781 settings API: read is read-only with conversation.read and the verified subject; others are refused', async () => {
  const db = database();
  assert.deepEqual(await new ChatWidgetSettingsController(new ChatWidgetSettingsService(db)).read(req, ORG, SCHOOL, {}), { data: settings() });
  assert.deepEqual(db.calls.resolve, ['conversation.read']);
  assert.deepEqual(db.calls.readOnly, [true]);
  const [sql, params] = db.calls.queries.find(([q]) => /read_school_chat_widget/.test(q));
  assert.match(sql, /hon\.read_school_chat_widget\(\$1\)/);
  assert.deepEqual(params, ['auth0|coach']);
  await assert.rejects(new ChatWidgetSettingsController(new ChatWidgetSettingsService(database({ allowed: false }))).read(req, ORG, SCHOOL, {}), (e) => e.getStatus() === 403);
  await assert.rejects(new ChatWidgetSettingsController(new ChatWidgetSettingsService(database())).read({}, ORG, SCHOOL, {}), (e) => e.getStatus() === 403);
  await assert.rejects(new ChatWidgetSettingsController(new ChatWidgetSettingsService(database())).read(req, '99999999-9999-4999-8999-999999999999', SCHOOL, {}), (e) => e.getStatus() === 403);
  await assert.rejects(new ChatWidgetSettingsController(new ChatWidgetSettingsService(database({ answer: { ...settings(), extra: 1 } }))).read(req, ORG, SCHOOL, {}), (e) => e.getStatus() === 503);
});

test('0781 settings API: set validates body and key, sends the cleaned body; database errors map to closed codes', async () => {
  const db = database({ answer: { record: settings({ version: 2 }), replayed: false } });
  const api = new ChatWidgetSettingsController(new ChatWidgetSettingsService(db));
  const input = { enabled: true, heading: ' Questions? ', greeting: 'Hi!', newCode: false, expectedVersion: 1 };
  assert.equal((await api.set(req, ORG, SCHOOL, input, IDEM, {})).data.record.version, 2);
  const [sql, params] = db.calls.queries.find(([q]) => /set_school_chat_widget/.test(q));
  assert.match(sql, /current_setting\('app\.hon_request_id'\)::uuid/);
  assert.deepEqual(params, ['auth0|coach', JSON.stringify({ ...input, heading: 'Questions?' }), IDEM]);
  for (const body of [{ ...input, extra: 1 }, { ...input, enabled: 'yes' }, { ...input, heading: 'x'.repeat(81) }, { ...input, expectedVersion: -1 }, null])
    await assert.rejects(api.set(req, ORG, SCHOOL, body, IDEM, {}), (e) => e.getStatus() === 400);
  await assert.rejects(api.set(req, ORG, SCHOOL, input, undefined, {}), (e) => e.getResponse().code === 'IDEMPOTENCY_KEY_REQUIRED');
  await assert.rejects(api.set(req, ORG, SCHOOL, input, IDEM, { x: '1' }), (e) => e.getStatus() === 400);
  const code = (error) => { try { chatWidgetError(error); } catch (e) { return [e.getStatus(), e.getResponse().code]; } };
  assert.deepEqual(code(Object.assign(new Error('CHAT_WIDGET_STALE'), { code: '40001' })), [409, 'CHAT_WIDGET_STALE']);
  assert.deepEqual(code(Object.assign(new Error('x'), { code: '40001' })), [503, 'CHAT_WIDGET_TIMEOUT']);
  assert.deepEqual(code(Object.assign(new Error('x'), { code: '42501' })), [403, 'CHAT_WIDGET_FORBIDDEN']);
  assert.deepEqual(code(Object.assign(new Error('x'), { code: '22023' })), [400, 'INVALID_CHAT_WIDGET']);
  assert.deepEqual(code(Object.assign(new Error('x'), { code: '23505' })), [409, 'CHAT_WIDGET_IDEMPOTENCY_CONFLICT']);
  assert.deepEqual(code(new Error('secret detail')), [503, 'CHAT_WIDGET_UNAVAILABLE']);
});

test('0781 settings API: writes need the chat-widget human command', () => {
  assert.equal(CHAT_WIDGET_COMMAND, 'chat-widget');
  assert.equal(new ChatWidgetHumanUiGuard().command, 'chat-widget');
});
