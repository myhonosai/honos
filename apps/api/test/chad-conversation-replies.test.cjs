const { test } = require('node:test');
const assert = require('node:assert/strict');
const contracts = require('@hon/contracts');
const { ChadReplyDispatcher } = require('../dist/communication/delivery/chad-reply-dispatcher.js');
const { CommunicationDispatchScheduler } = require('../dist/communication/delivery/communication-dispatcher.js');
const { ConversationTestProviderRuntimeError } = require('../dist/ai/conversation-test-provider-runtime.js');
const { SchoolConversationsService } = require('../dist/conversations/school-conversations.service.js');
const { SchoolConversationsController } = require('../dist/conversations/school-conversations.controller.js');

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const turn = (n) => ({ turnId: `00000000-0000-4000-8000-00000000000${n}`, providerId: 'OPENROUTER', modelId: 'm/x', providerRequestId: `00000000-0000-4000-9000-00000000000${n}`,
  request: '{"question":"hi"}', inputBudget: 12000, outputBudget: 600, maxCostMicrounits: 20000 });
const paid = (answer) => ({ answer, inputTokens: 10, outputTokens: 5, providerCostMicrounits: 7 });

function store(turns, { recordFails = false } = {}) {
  const calls = { claim: [], fail: [], record: [] };
  return { calls, isConfigured: () => true,
    claimChadReplies: async (limit) => { calls.claim.push(limit); return turns; },
    failChadReply: async (id, outcome, reason) => { calls.fail.push([id, outcome, reason]); },
    recordChadReply: async (id, result) => { if (recordFails) throw new Error('db gone'); calls.record.push([id, result]); return 'SENT'; } };
}
const provider = (generate, readiness = 'READY') => ({ readiness: () => readiness, generate });

test('0814 worker: claims nothing while the provider is not READY', async () => {
  const s = store([turn(1)]);
  const summary = await new ChadReplyDispatcher(s, provider(async () => { throw new Error('never'); }, 'CONFIGURATION_REQUIRED')).runOnce();
  assert.deepEqual(summary, { claimed: 0, recorded: 0, failed: 0, unknown: 0 });
  assert.equal(s.calls.claim.length, 0);
});

test('0814 worker: records paid answers, fails refused calls, marks lost answers UNKNOWN, never calls twice', async () => {
  const s = store([turn(1), turn(2), turn(3), turn(4)]);
  let n = 0;
  const seen = [];
  const summary = await new ChadReplyDispatcher(s, provider(async (inv) => {
    seen.push(inv.turnId); n += 1;
    if (n === 2) throw new ConversationTestProviderRuntimeError('FAILED', 'PROVIDER_REJECTED');
    if (n === 3) throw new Error('socket hang up');
    if (n === 4) return { ...paid({ reply: 'x' }), inputTokens: 0 };
    return paid({ reply: 'We open at 4pm.', needsStaff: false });
  })).runOnce();
  assert.deepEqual(summary, { claimed: 4, recorded: 1, failed: 1, unknown: 2 });
  assert.deepEqual(s.calls.claim, [5]);
  assert.deepEqual(seen, [turn(1).turnId, turn(2).turnId, turn(3).turnId, turn(4).turnId]);
  assert.deepEqual(s.calls.record, [[turn(1).turnId, { usage: { inputTokens: 10, outputTokens: 5, providerCostMicrounits: 7 }, answer: { reply: 'We open at 4pm.', needsStaff: false } }]]);
  assert.deepEqual(s.calls.fail, [[turn(2).turnId, 'FAILED', 'PROVIDER_REJECTED'], [turn(3).turnId, 'UNKNOWN', 'PROVIDER_UNKNOWN'], [turn(4).turnId, 'UNKNOWN', 'PROVIDER_UNKNOWN']]);
});

test('0814 worker: a paid non-JSON answer is still recorded (as null) so its usage is kept', async () => {
  const s = store([turn(1)]);
  await new ChadReplyDispatcher(s, provider(async () => paid(null))).runOnce();
  assert.equal(s.calls.record[0][1].answer, null);
});

test('0814 worker: an answer that cannot be recorded is left for the UNKNOWN sweep, not failed or retried', async () => {
  const s = store([turn(1)], { recordFails: true });
  const summary = await new ChadReplyDispatcher(s, provider(async () => paid({ reply: 'hi', needsStaff: false }))).runOnce();
  assert.deepEqual(summary, { claimed: 1, recorded: 0, failed: 0, unknown: 1 });
  assert.equal(s.calls.fail.length, 0);
});

test('0814 scheduler: a Chad error does not stop the school posts in the same tick', async () => {
  let posts = 0;
  const none = { runOnce: async () => ({ claimed: 0 }) };
  const scheduler = new CommunicationDispatchScheduler(none, none, { runOnce: async () => { posts += 1; return { claimed: 0 }; } }, none, none, none, none,
    { runOnce: async () => { throw new Error('database gone'); } });
  await scheduler.tick();
  assert.equal(posts, 1);
});

test('0814 contracts: AI-authored messages, closed Chad commands and view', () => {
  const msg = { messageId: A, direction: 'OUTBOUND', author: 'AI', staffName: 'Chad (AI)', body: 'Hi!', mediaCount: 0, at: '2026-12-20T10:00:00.000Z', delivery: 'QUEUED' };
  assert.equal(contracts.verifyConversationMessage(msg).author, 'AI');
  assert.throws(() => contracts.verifyConversationMessage({ ...msg, direction: 'INBOUND', delivery: null }), undefined, 'an inbound message is the contact');
  assert.deepEqual(contracts.validateChadReplyCommandInput({ action: 'TAKE_OVER' }), { action: 'TAKE_OVER' });
  assert.deepEqual(contracts.validateChadReplyCommandInput({ action: 'DISMISS_DRAFT', turnId: A }), { action: 'DISMISS_DRAFT', turnId: A });
  for (const bad of [{ action: 'DISMISS_DRAFT' }, { action: 'HAND_BACK', turnId: A }, { action: 'SEND' }, { action: 'TAKE_OVER', extra: 1 }, [], null]) {
    assert.throws(() => contracts.validateChadReplyCommandInput(bad), undefined, JSON.stringify(bad));
  }
  const view = { conversationId: A, mode: 'AI', needsStaff: true, version: 2, draft: { turnId: B, reply: 'We open at 4pm.', reason: 'NOT_AUTOMATIC', at: '2026-12-20T10:00:00.000Z' } };
  assert.deepEqual(contracts.verifyChadReplyView(view, A), view);
  assert.throws(() => contracts.verifyChadReplyView(view, B), undefined, 'another conversation');
  assert.throws(() => contracts.verifyChadReplyView({ ...view, mode: 'HUMAN' }, A));
  assert.throws(() => contracts.verifyChadReplyView({ ...view, draft: { ...view.draft, reply: '' } }, A));
});

test('0814 staff endpoints: refuse before any database call, then pass the closed command and verify the receipt', async () => {
  let calls = 0;
  const database = new Proxy({}, { get: () => () => { calls += 1; throw new Error('database must not be reached'); } });
  const service = new SchoolConversationsService(database);
  const staff = { organizationId: A, schoolId: B, principalId: C, principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'subject', requestId: A, correlationId: A, idempotencyKey: '' };
  const cmd = { ...staff, idempotencyKey: 'k1' };
  await assert.rejects(() => service.chad(staff, 'nope'), (e) => e.response.code === 'VALIDATION_FAILED');
  await assert.rejects(() => service.chad({ ...staff, source: 'AI_AGENT' }, A), (e) => e.response.code === 'HUMAN_COMMAND_REQUIRED');
  await assert.rejects(() => service.setChad(cmd, A, { action: 'TAKE_OVER', conversationId: B }), (e) => e.response.code === 'VALIDATION_FAILED');
  await assert.rejects(() => service.setChad(cmd, A, { action: 'SEND' }), (e) => e.response.code === 'VALIDATION_FAILED');
  await assert.rejects(() => service.setChad(staff, A, { action: 'TAKE_OVER' }), (e) => e.response.code === 'IDEMPOTENCY_KEY_REQUIRED');
  const controller = new SchoolConversationsController(database, service);
  const req = { honIdentity: { externalSubject: 'subject' }, originalUrl: '/x' };
  const res = { status: () => res };
  await assert.rejects(() => controller.chad(A, B, A, {}, 'k', req), (e) => e.response.code === 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  await assert.rejects(() => controller.setChad(A, B, A, {}, { action: 'TAKE_OVER' }, undefined, req, res), (e) => e.response.code === 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal(calls, 0);

  const sql = [];
  const view = { conversationId: A, mode: 'STAFF', needsStaff: false, version: 1, draft: null };
  const client = { query: async (text, values) => { sql.push([text, values]); return text.includes('set_chad_reply_state') ? { rows: [{ data: { receipt: view, replayed: false } }] } : { rows: [] }; } };
  const live = new SchoolConversationsService({ withTenantTransaction: async (_ctx, fn) => fn(client) });
  assert.deepEqual(await live.setChad(cmd, A, { action: 'TAKE_OVER' }), { receipt: view, replayed: false });
  const call = sql.find(([text]) => text.includes('set_chad_reply_state'));
  assert.deepEqual(JSON.parse(call[1][1]), { action: 'TAKE_OVER', conversationId: A });
  const missing = new SchoolConversationsService({ withTenantTransaction: async () => { throw Object.assign(new Error('CHAD_REPLY_NOT_FOUND'), { code: 'P0002' }); } });
  await assert.rejects(() => missing.setChad(cmd, A, { action: 'DISMISS_DRAFT', turnId: B }), (e) => e.getStatus() === 404 && e.response.code === 'CHAD_REPLY_NOT_FOUND');
});

test('0819 worker: replies use the reply prompt that explains who is texting; the test chat keeps its own prompt', async () => {
  const { OpenRouterConversationTestRuntime, CONVERSATION_REPLY_SYSTEM_PROMPT, CONVERSATION_TEST_SYSTEM_PROMPT } = require('../dist/ai/conversation-test-provider-runtime.js');
  const seen = [];
  const s = store([turn(1)]);
  await new ChadReplyDispatcher(s, provider(async (inv) => { seen.push(inv.prompt); return paid({ reply: 'hi', needsStaff: false }); })).runOnce();
  assert.deepEqual(seen, ['REPLY']);
  for (const word of ['contact.type', 'MEMBER', 'LEAD', 'recent', 'contact.instructions']) assert.ok(CONVERSATION_REPLY_SYSTEM_PROMPT.includes(word), word);
  assert.ok(!CONVERSATION_TEST_SYSTEM_PROMPT.includes('contact.type'));
  // The reply prompt plus the largest request the database builds (10,000 bytes) fits the 12,000 input budget.
  assert.ok(Buffer.byteLength(CONVERSATION_REPLY_SYSTEM_PROMPT, 'utf8') + 10000 + 128 <= 12000);
  const bodies = [];
  const transport = async (_url, init) => { bodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ model: 'm/x', choices: [{ finish_reason: 'stop', message: { content: '{"reply":"hi","needsStaff":false}' } }], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.0001 } }), { status: 200 }); };
  const runtime = new OpenRouterConversationTestRuntime(() => ({ OPENROUTER_API_KEY: 'k', OPENROUTER_PAID_CALL_APPROVED: 'true' }), transport);
  await runtime.generate({ ...turn(1), prompt: 'REPLY' });
  await runtime.generate(turn(2));
  assert.equal(bodies[0].messages[0].content, CONVERSATION_REPLY_SYSTEM_PROMPT);
  assert.equal(bodies[1].messages[0].content, CONVERSATION_TEST_SYSTEM_PROMPT);
});
