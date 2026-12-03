const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { PublicSiteChatService, publicSiteChatTransport } = require('../dist/website/public-site-chat.js');
const contracts = require('@hon/contracts');

// Mocked boundary tests for the 0734 website chat API. The database behaviour (switch, token scope, matching, limits,
// staff replies) is proven against PostgreSQL by packages/database/scripts/test-school-web-chat.mjs.
const view = { visitorName: 'Sam', messages: [{ id: randomUUID(), from: 'VISITOR', body: 'Hi', at: '2026-12-03T05:00:00.000Z' }] };
const startBody = (patch = {}) => ({ name: 'Sam', email: 'sam@example.invalid', message: 'Hi', clientMessageId: randomUUID(), ...patch });
function service(answer) {
  const calls = [];
  const db = {
    async startSchoolWebChat(...args) { calls.push(['start', ...args]); if (answer instanceof Error) throw answer; return answer; },
    async sendSchoolWebChat(...args) { calls.push(['send', ...args]); if (answer instanceof Error) throw answer; return answer; },
    async readSchoolWebChat(...args) { calls.push(['read', ...args]); if (answer instanceof Error) throw answer; return answer; },
  };
  return { chats: new PublicSiteChatService(db), calls };
}

test('start makes a 43-character token, sends only its SHA-256 to the database and returns the token once', async () => {
  const { chats, calls } = service({ result: 'STARTED', ...view });
  const out = await chats.start('tiger-dojo', startBody({ name: ' Sam ', email: 'Sam@Example.Invalid' }));
  assert.equal(out.result, 'started'); assert.match(out.token, /^[A-Za-z0-9_-]{43}$/);
  contracts.verifyWebsiteChatResult(out);
  const [, slug, body, hash] = calls[0];
  assert.equal(slug, 'tiger-dojo'); assert.equal(body.name, 'Sam'); assert.equal(body.email, 'sam@example.invalid');
  assert.deepEqual(hash, createHash('sha256').update(Buffer.from(out.token, 'base64url')).digest());
  assert(!JSON.stringify(calls).includes(out.token), 'the token itself never reaches the database');
});

test('start refuses bad input, honeypot fills and bad slugs without calling the database', async () => {
  const { chats, calls } = service({ result: 'STARTED', ...view });
  for (const [slug, input] of [['Tiger', startBody()], ['tiger-dojo', null], ['tiger-dojo', []], ['tiger-dojo', startBody({ website: 'x' })],
    ['tiger-dojo', startBody({ email: undefined })], ['tiger-dojo', startBody({ mobile: '555' })], ['tiger-dojo', startBody({ message: '' })],
    ['tiger-dojo', startBody({ message: 'x'.repeat(1001) })], ['tiger-dojo', startBody({ extra: 1 })], ['tiger-dojo', startBody({ clientMessageId: 'x' })]]) {
    if (input && 'email' in input && input.email === undefined) delete input.email;
    assert.deepEqual(await chats.start(slug, input), { result: 'invalid' }, JSON.stringify([slug, input]));
  }
  assert.equal(calls.length, 0);
  assert.equal((await chats.start('tiger-dojo', startBody({ website: '' }))).result, 'started');
});

test('database outcomes map to closed results and errors never leak', async () => {
  for (const [db, expected] of [['OK', 'ok'], ['RECORDED', 'ok'], ['REPLAYED', 'ok'], ['GONE', 'gone'], ['RATE_LIMITED', 'rate-limited'], ['UNAVAILABLE', 'unavailable'], ['WHAT', 'unavailable']]) {
    const { chats } = service({ result: db, ...view });
    assert.equal((await chats.read('tiger-dojo', 'A'.repeat(43))).result, expected, db);
  }
  const { chats } = service(Object.assign(new Error('relation secret detail sam@example.invalid'), { code: '22023' }));
  assert.deepEqual(await chats.send('tiger-dojo', 'A'.repeat(43), { message: 'x', clientMessageId: randomUUID() }), { result: 'unavailable' });
  const bad = service({ result: 'OK', visitorName: 'Sam', messages: [{ id: 'x', from: 'STAFF', body: 'Hi', at: 'now' }] });
  assert.deepEqual(await bad.chats.read('tiger-dojo', 'A'.repeat(43)), { result: 'unavailable' }, 'a malformed database answer is not passed on');
});

test('send and read need a well-formed token header', async () => {
  const { chats, calls } = service({ result: 'OK', ...view });
  for (const token of [undefined, '', 'short', 'A'.repeat(44), 'A'.repeat(42) + '=', ['A'.repeat(43)]]) {
    assert.deepEqual(await chats.read('tiger-dojo', token), { result: 'invalid' });
    assert.deepEqual(await chats.send('tiger-dojo', token, { message: 'x', clientMessageId: randomUUID() }), { result: 'invalid' });
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await chats.send('tiger-dojo', 'A'.repeat(43), { message: 'x', clientMessageId: randomUUID(), more: 1 }), { result: 'invalid' });
});

test('transport: canonical paths only, no query, GET without a body, POST JSON only', () => {
  const run = (method, path, originalUrl = path, headers = {}) => {
    let code = null, nexted = false;
    const res = { setHeader() {}, status(c) { code = c; return { json() {} }; } };
    publicSiteChatTransport()({ method, path, originalUrl, headers }, res, () => { nexted = true; });
    return nexted ? 'next' : code;
  };
  assert.equal(run('GET', '/v1/public/site-chat/tiger-dojo/messages'), 'next');
  assert.equal(run('GET', '/v1/other'), 'next');
  assert.equal(run('GET', '/v1/public/sites/tiger-dojo'), 'next', 'the published-site path keeps its own transport');
  assert.equal(run('GET', '/v1/public/site-chat/tiger-dojo/start'), 400);
  assert.equal(run('GET', '/v1/public/site-chat/tiger-dojo/messages', '/v1/public/site-chat/tiger-dojo/messages?x=1'), 400);
  assert.equal(run('GET', '/v1/public/site-chat/Tiger-Dojo/messages'), 400);
  assert.equal(run('GET', '/V1/PUBLIC/SITE-CHAT/tiger-dojo/messages'), 400);
  assert.equal(run('GET', '/v1/public/site-chat/tiger-dojo/messages', undefined, { 'content-length': '3' }), 400);
  assert.equal(run('DELETE', '/v1/public/site-chat/tiger-dojo/messages'), 400);
  assert.equal(run('POST', '/v1/public/site-chat/tiger-dojo/start', undefined, { 'content-type': 'text/plain' }), 400);
  assert.equal(run('POST', '/v1/public/site-chat/tiger-dojo/start', undefined, { 'content-type': 'application/json', 'content-encoding': 'gzip' }), 400);
  assert.equal(run('POST', '/v1/public/site-chat/tiger-dojo/other', undefined, { 'content-type': 'application/json' }), 400);
});

test('contracts: start/send validators and the visitor view', () => {
  const phoneOnly = startBody({ mobile: '+15125550100', message: ' Hi\u0007 ' }); delete phoneOnly.email;
  assert.deepEqual(contracts.validateWebsiteChatStart(phoneOnly).message, 'Hi');
  assert.throws(() => contracts.validateWebsiteChatStart({ name: 'Sam', message: 'Hi', clientMessageId: randomUUID() }));
  assert.throws(() => contracts.validateWebsiteChatSend({ message: 'x'.repeat(1001), clientMessageId: randomUUID() }));
  assert.throws(() => contracts.verifyWebsiteChatResult({ result: 'started', chat: view }));
  assert.throws(() => contracts.verifyWebsiteChatResult({ result: 'gone', chat: view }));
  assert.deepEqual(contracts.verifyWebsiteChatResult({ result: 'gone' }), { result: 'gone' });
  // The staff contact panel accepts the visitor block for a web chat only in its exact shape.
  const contact = { person: null, lead: null, nextAppointment: null, peopleWithNumber: 0, schoolCanText: false };
  assert.equal(contracts.verifyConversationContact(contact).visitor, undefined);
  const visitor = { name: 'Sam', email: 'sam@example.invalid', phone: null, chatOn: true, lastVisitorAt: '2026-12-03T05:00:00.000Z', possibleMatch: null };
  assert.deepEqual(contracts.verifyConversationContact({ ...contact, visitor }).visitor, visitor);
  assert.throws(() => contracts.verifyConversationContact({ ...contact, visitor: { ...visitor, extra: 1 } }));
  const { possibleMatch: _omit, ...noMatchKey } = visitor;
  assert.throws(() => contracts.verifyConversationContact({ ...contact, visitor: noMatchKey }));
  const match = { personId: randomUUID(), name: 'Ada Parent', matchedBy: 'EMAIL', leadId: null };
  assert.deepEqual(contracts.verifyConversationContact({ ...contact, visitor: { ...visitor, possibleMatch: match } }).visitor.possibleMatch, match);
  assert.throws(() => contracts.verifyConversationContact({ ...contact, visitor: { ...visitor, possibleMatch: { ...match, matchedBy: 'NAME' } } }));
});
