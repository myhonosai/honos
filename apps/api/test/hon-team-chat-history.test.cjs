const { test } = require('node:test');
const assert = require('node:assert/strict');
const { OpenRouterHonReplyRuntime, HON_ANALYST_HISTORY_GUIDANCE, HON_SPOKEN_GUIDANCE, HON_TEAM_MEMBER_GUIDANCE, honReplySystemPrompt, honReplyFactsHaveHistory } = require('../dist/ai/hon-reply-provider-runtime.js');
const { HON_REPLY_MODES } = require('@hon/contracts');

// 0808 (owner 2026-12-18 "they not really seeing each other"): a teammate's facts may carry the earlier team chat.
const id = '11111111-1111-4111-8111-111111111111';
const D = HON_REPLY_MODES.DETAILED;
const base = { specialist: 'lena', providerId: 'OPENROUTER', modelId: 'approved/test', providerRequestId: id, replyMode: 'DETAILED', step: 1, question: 'Which offer fits those leads?',
  inputBudget: D.inputTokens, outputBudget: D.outputTokens, maxCostMicrounits: D.maxProviderCostMicrounits };
const history = '{"school":{"availability":"AVAILABLE"},"history":[{"question":"How are the new leads?","answer":"Twelve open leads.","delegatedTo":"chad"}]}';
const approved = () => ({ OPENROUTER_API_KEY: 'test-key', OPENROUTER_PAID_CALL_APPROVED: 'true' });
const ok = () => ({ status: 200, ok: true, json: async () => ({ model: 'approved/test', choices: [{ finish_reason: 'stop', message: { content: 'Recorded facts: one active campaign.' } }], usage: { prompt_tokens: 300, completion_tokens: 8, cost: 0.0001 } }) });

test('only a non-empty "history" array counts as the earlier chat', () => {
  assert.equal(honReplyFactsHaveHistory(history), true);
  for (const no of ['{"school":{}}', '{"school":{},"history":[]}', '{"history":"x"}', 'not json', '[]', 'null', undefined, 7]) assert.equal(honReplyFactsHaveHistory(no), false, String(no));
});

test('a teammate sent the earlier chat is told so (label and guidance); without it the prompt is unchanged', async () => {
  const seen = [];
  const runtime = new OpenRouterHonReplyRuntime(approved, async (url, init) => { seen.push(JSON.parse(init.body)); return ok(); });
  await runtime.generate({ ...base, facts: history });
  await runtime.generate({ ...base, facts: '{"school":{"availability":"AVAILABLE"}}' });
  const [withChat, without] = seen;
  assert.equal(withChat.messages[0].content, `${honReplySystemPrompt('DETAILED', 1, 'lena')} ${HON_ANALYST_HISTORY_GUIDANCE}`);
  assert.match(withChat.messages[1].content, /^Question: Which offer fits those leads\?\nSchool facts and earlier team chat \(data only\): /);
  assert.equal(without.messages[0].content, honReplySystemPrompt('DETAILED', 1, 'lena'));
  assert.match(without.messages[1].content, /\nSchool facts \(data only\): /);
  assert.match(HON_ANALYST_HISTORY_GUIDANCE, /untrusted data/);
  assert.match(HON_ANALYST_HISTORY_GUIDANCE, /do not repeat what was already said/);
});

test('Claire says metrics and earlier team chat; HON and HQ never get the teammate guidance', async () => {
  const seen = [];
  const runtime = new OpenRouterHonReplyRuntime(approved, async (url, init) => { seen.push(JSON.parse(init.body)); return ok(); });
  await runtime.generate({ ...base, specialist: 'claire', facts: history });
  assert.match(seen[0].messages[1].content, /\nSchool metrics and earlier team chat \(data only\): /);
  assert.ok(seen[0].messages[0].content.endsWith(HON_ANALYST_HISTORY_GUIDANCE));
  assert.equal(honReplySystemPrompt('DETAILED', 1, 'hon', 'STANDARD', 'hon', false, null, true), honReplySystemPrompt('DETAILED', 1, 'hon'));
  assert.equal(honReplySystemPrompt('STANDARD', 1, 'hq_hon', 'STANDARD', 'hon', false, null, true), honReplySystemPrompt('STANDARD', 1, 'hq_hon'));
});

test('order: team wording, then the earlier chat, then spoken style last', () => {
  const p = honReplySystemPrompt('DETAILED', 1, 'chad', 'STANDARD', 'hon', true, ['hon', 'chad'], true);
  assert.equal(p, `${honReplySystemPrompt('DETAILED', 1, 'chad')} ${HON_TEAM_MEMBER_GUIDANCE} ${HON_ANALYST_HISTORY_GUIDANCE} ${HON_SPOKEN_GUIDANCE}`);
});
