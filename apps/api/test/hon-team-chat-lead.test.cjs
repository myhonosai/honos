const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BadRequestException } = require('@nestjs/common');
const { OpenRouterHonReplyRuntime, HON_SPOKEN_GUIDANCE, HON_TEAM_MEMBER_GUIDANCE, honReplySystemPrompt, honTeamLeadGuidance, honTeamChatMembers } = require('../dist/ai/hon-reply-provider-runtime.js');
const { honTeamChatHeader } = require('../dist/hon-conversation/hon-conversation.controller.js');
const { HON_REPLY_MODES } = require('@hon/contracts');

// Owner 2026-12-18: team chat is led by HON; only the teammate whose area a question is in answers.
const id = '11111111-1111-4111-8111-111111111111';
const S = HON_REPLY_MODES.STANDARD;
const input = { specialist: 'hon', providerId: 'OPENROUTER', modelId: 'approved/test', providerRequestId: id, replyMode: 'STANDARD', step: 1, question: 'Is everyone here?', facts: '{}',
  inputBudget: S.inputTokens, outputBudget: S.outputTokens, maxCostMicrounits: S.maxProviderCostMicrounits };
const approved = () => ({ OPENROUTER_API_KEY: 'test-key', OPENROUTER_PAID_CALL_APPROVED: 'true' });
const ok = () => ({ status: 200, ok: true, json: async () => ({ model: 'approved/test', choices: [{ finish_reason: 'stop', message: { content: 'Claire, Jordan and Lena are here.' } }], usage: { prompt_tokens: 300, completion_tokens: 8, cost: 0.0001 } }) });

test('X-HON-Team-Chat takes closed teammate keys only, without repeats; absent means not the team chat', () => {
  assert.equal(honTeamChatHeader(undefined), null);
  assert.deepEqual(honTeamChatHeader('jordan,hon,claire'), ['hon', 'claire', 'jordan'], 'fixed order');
  assert.deepEqual(honTeamChatHeader('hon'), ['hon']);
  for (const bad of ['', 'hon,hon', 'HON', 'hon,olivia', 'hon;claire', 'hon,claire,alex,jordan,lena,marcus,chad,maya,kai,hon']) {
    assert.throws(() => honTeamChatHeader(bad), (e) => e instanceof BadRequestException && e.getResponse().code === 'INVALID_HON_TEAM_CHAT', bad);
  }
});

test('HON leads: names who is here, hands off with a first HANDOFF line only to a teammate in the chat', () => {
  const g = honTeamLeadGuidance(['hon', 'claire', 'jordan']);
  assert.match(g, /Claire \(business performance/);
  assert.match(g, /Jordan \(operations/);
  assert.doesNotMatch(g, /Lena|Marcus/);
  assert.match(g, /"HANDOFF: <key>" with one of claire, jordan/);
  assert.match(g, /who is here/);
  assert.doesNotMatch(honTeamLeadGuidance(['hon']), /HANDOFF/, 'nobody to hand to');
  assert.deepEqual(honTeamChatMembers(['kai', 'olivia', 'hon']), ['hon', 'kai'], 'unknown keys are dropped');
});

test('the team guidance is added on first answers only, never for HQ, and written answers outside team chat are unchanged', () => {
  const written = honReplySystemPrompt('STANDARD', 1, 'hon');
  assert.equal(honReplySystemPrompt('STANDARD', 1, 'hon', 'STANDARD', 'hon', false, null), written);
  assert.equal(honReplySystemPrompt('STANDARD', 1, 'hon', 'STANDARD', 'hon', false, ['hon', 'claire']), `${written} ${honTeamLeadGuidance(['hon', 'claire'])}`);
  // Spoken stays last so it overrides the length instructions.
  assert.ok(honReplySystemPrompt('STANDARD', 1, 'hon', 'STANDARD', 'hon', true, ['hon', 'claire']).endsWith(HON_SPOKEN_GUIDANCE));
  assert.ok(honReplySystemPrompt('DETAILED', 1, 'jordan', 'STANDARD', 'hon', false, ['hon', 'jordan']).endsWith(HON_TEAM_MEMBER_GUIDANCE));
  assert.equal(honReplySystemPrompt('DETAILED', 2, 'hon', 'STANDARD', 'hon', false, ['hon']), honReplySystemPrompt('DETAILED', 2, 'hon'), 'a continuation is unchanged');
  assert.equal(honReplySystemPrompt('STANDARD', 1, 'hq_hon', 'STANDARD', 'hon', false, ['hon']), honReplySystemPrompt('STANDARD', 1, 'hq_hon'), 'HQ is unchanged');
});

test('the runtime sends the team prompt with the same budgets', async () => {
  const seen = [];
  const runtime = new OpenRouterHonReplyRuntime(approved, async (_url, init) => { seen.push(JSON.parse(init.body)); return ok(); });
  await runtime.generate({ ...input, team: ['hon', 'claire'] });
  await runtime.generate(input);
  assert.ok(seen[0].messages[0].content.endsWith(honTeamLeadGuidance(['hon', 'claire'])));
  assert.ok(!seen[1].messages[0].content.includes('Team chat: you lead'));
  assert.equal(seen[0].max_tokens, seen[1].max_tokens);
});
