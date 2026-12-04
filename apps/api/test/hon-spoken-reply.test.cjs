const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BadRequestException } = require('@nestjs/common');
const { OpenRouterHonReplyRuntime, HON_SPOKEN_GUIDANCE, HON_REPLY_SYSTEM_PROMPT, honReplySystemPrompt } = require('../dist/ai/hon-reply-provider-runtime.js');
const { HonReplyService } = require('../dist/hon-conversation/hon-reply.service.js');
const { honReplyStyleSpoken } = require('../dist/hon-conversation/hon-conversation.controller.js');
const { HON_REPLY_MODES } = require('@hon/contracts');

// Voice conversation (owner 2026-12-04, "like ChatGPT voice"): a spoken question gets a short spoken-style answer.
const id = '11111111-1111-4111-8111-111111111111';
const S = HON_REPLY_MODES.STANDARD, D = HON_REPLY_MODES.DETAILED;
const input = { specialist: 'hon', providerId: 'OPENROUTER', modelId: 'approved/test', providerRequestId: id, replyMode: 'STANDARD', step: 1, question: 'How many trials today?', facts: '{"trials":3}',
  inputBudget: S.inputTokens, outputBudget: S.outputTokens, maxCostMicrounits: S.maxProviderCostMicrounits };
const approved = () => ({ OPENROUTER_API_KEY: 'test-key', OPENROUTER_PAID_CALL_APPROVED: 'true' });
const ok = () => ({ status: 200, ok: true, json: async () => ({ model: 'approved/test', choices: [{ finish_reason: 'stop', message: { content: 'Three trials today.' } }], usage: { prompt_tokens: 300, completion_tokens: 8, cost: 0.0001 } }) });

test('spoken style adds the spoken guidance last, for HON, analysts and HQ, on a first answer only', () => {
  assert.match(HON_SPOKEN_GUIDANCE, /one to three short sentences/);
  assert.match(HON_SPOKEN_GUIDANCE, /never the facts rules/);
  const written = honReplySystemPrompt('STANDARD', 1, 'hon');
  assert.equal(honReplySystemPrompt('STANDARD', 1, 'hon', 'STANDARD', 'hon', false), written, 'written answers are unchanged byte for byte');
  assert.equal(honReplySystemPrompt('STANDARD', 1, 'hon', 'STANDARD', 'hon', true), `${written} ${HON_SPOKEN_GUIDANCE}`);
  assert.ok(honReplySystemPrompt('STANDARD', 1, 'hon', 'STANDARD', 'hon', true).startsWith(HON_REPLY_SYSTEM_PROMPT));
  for (const analyst of ['claire', 'alex', 'jordan', 'lena', 'maya']) {
    assert.ok(honReplySystemPrompt('DETAILED', 1, analyst, 'STANDARD', 'hon', true).endsWith(HON_SPOKEN_GUIDANCE), analyst);
    assert.equal(honReplySystemPrompt('STANDARD', 1, analyst, 'STANDARD', 'hon', true), '', `${analyst} still answers only DETAILED`);
  }
  assert.ok(honReplySystemPrompt('STANDARD', 1, 'hq_hon', 'STANDARD', 'olivia', true).endsWith(HON_SPOKEN_GUIDANCE));
  assert.equal(honReplySystemPrompt('DETAILED', 2, 'hon', 'STANDARD', 'hon', true), honReplySystemPrompt('DETAILED', 2, 'hon'), 'a continuation stays written');
  assert.equal(honReplySystemPrompt('STANDARD', 1, 'hon', 'NOT_A_TONE', 'hon', true), '', 'an invalid tone is still refused');
  assert.equal(honReplySystemPrompt('STANDARD', 1, 'hon', 'STANDARD', 'hon', 'yes'), written, 'only a real true counts');
});

test('the runtime sends the spoken prompt with the same budgets', async () => {
  const seen = [];
  const runtime = new OpenRouterHonReplyRuntime(approved, async (_url, init) => { seen.push(JSON.parse(init.body)); return ok(); });
  await runtime.generate({ ...input, spoken: true });
  await runtime.generate(input);
  assert.ok(seen[0].messages[0].content.endsWith(HON_SPOKEN_GUIDANCE));
  assert.ok(!seen[1].messages[0].content.includes(HON_SPOKEN_GUIDANCE));
  assert.equal(seen[0].max_tokens, S.outputTokens); assert.equal(seen[0].max_tokens, seen[1].max_tokens);
});

test('X-HON-Reply-Style accepts only SPOKEN, absent means written', () => {
  assert.equal(honReplyStyleSpoken(undefined), false);
  assert.equal(honReplyStyleSpoken('SPOKEN'), true);
  for (const bad of ['spoken', '', 'SPOKEN ', 'WRITTEN', 'DETAILED']) {
    assert.throws(() => honReplyStyleSpoken(bad), (e) => e instanceof BadRequestException && e.getResponse().code === 'INVALID_HON_REPLY_STYLE', bad);
  }
});

function replyHarness() {
  const sent = [];
  const ref = { invocationId: id, workItemId: id, workVersion: 1, agentKey: 'hon', limits: { replyMode: 'STANDARD', taskClass: S.taskClass, inputBudget: S.inputTokens, outputBudget: S.outputTokens, maxProviderCostMicrounits: S.maxProviderCostMicrounits } };
  const client = { async query(sql) {
    if (/hon_reply_planning_reference/.test(sql)) return { rows: [{ data: ref }] };
    if (/prepare_hon_reply/.test(sql)) return { rows: [{ data: { ...input } }] };
    if (/hon_ai_tone/.test(sql)) return { rows: [{ tone: 'STANDARD' }] };
    return { rows: [{ data: null, r: false }] };
  } };
  const database = { async withTenantTransaction(_c, work) { return work(client); } };
  const plans = { async plan() { return { status: 'PLANNED', plan: { id } }; } };
  const provider = { readiness: () => 'READY', async generate(i) { sent.push(i); return { reply: 'Three.', inputTokens: 10, outputTokens: 2, providerCostMicrounits: 1, truncated: false, suggestions: [], followUps: [], sources: [] }; } };
  return { service: new HonReplyService(database, plans, provider), sent };
}
const scope = { organizationId: id, schoolId: id, principalId: id, externalSubject: 'verified-human' };

test('the reply service marks only a spoken request as spoken; the prepared invocation is otherwise unchanged', async () => {
  let h = replyHarness();
  await h.service.run(scope, id, { spoken: true });
  assert.deepEqual(h.sent[0], { ...input, tone: 'STANDARD', spoken: true });
  h = replyHarness();
  await h.service.run(scope, id);
  assert.equal('spoken' in h.sent[0], false);
  h = replyHarness();
  await h.service.run(scope, id, { spoken: 'true' });
  assert.equal('spoken' in h.sent[0], false, 'only a real true counts');
});
