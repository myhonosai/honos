'use strict';
// 0742 L2: Gemini Live call API. The token runtime against a fake transport, and the service against a fake database:
// switches, the exact locked token body, closed outcomes, one token per window, replay, release on failure, renew, end.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { GeminiLiveTokenRuntime, LiveProviderRuntimeError, liveTokenBody, MAX_LIVE_INSTRUCTION_BYTES } = require('../dist/agent-live/agent-live-runtime.js');
const { AgentLiveService, AGENT_LIVE_GUIDANCE, liveInstruction } = require('../dist/agent-live/agent-live.service.js');
const { AgentLiveController, AgentLiveReadHumanUiGuard, AgentLiveStartHumanUiGuard, AgentLiveRenewHumanUiGuard, AgentLiveEndHumanUiGuard } = require('../dist/agent-live/agent-live.controller.js');
const { AGENT_LIVE_AGENTS, AGENT_LIVE_LIMITS, AGENT_LIVE_VOICES, AGENT_SPEECH_VOICES, verifyAgentLiveStatus, verifyAgentLiveWindow, validateAgentLiveEndInput,
  schoolPlanFeatureForRoute } = require('@hon/contracts');

const READY = { GEMINI_API_KEY: 'test-key-not-real', GEMINI_LIVE_PAID_CALL_APPROVED: 'true', HON_LIVE_VOICE_APPROVED: 'true' };
const NOW = new Date('2026-12-05T18:00:00.000Z');
const ENDS = new Date('2026-12-05T18:01:00.000Z');
const SESSION = '6f1f8f0a-51a7-4d0e-9c59-3a6b1c1f0a11';
const REQ = '7a2b8f0a-51a7-4d0e-9c59-3a6b1c1f0a22';
const TOKEN = 'auth_tokens/abcDEF123_-xyz';
const INPUT = { providerId: 'GOOGLE_GEMINI', modelId: 'gemini-3.1-flash-live-preview', voice: 'Kore', providerRequestId: REQ, systemInstruction: 'You are HON.', windowEndsAt: ENDS, now: NOW };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function runtime(reply, env = READY) {
  const calls = [];
  const transport = async (url, init) => { calls.push({ url: String(url), init }); if (reply instanceof Error) throw reply; return typeof reply === 'function' ? reply(url, init) : reply; };
  return { calls, runtime: new GeminiLiveTokenRuntime(() => env, transport) };
}
const rejectsWith = (promise, outcome, reason) => assert.rejects(promise, (e) => e instanceof LiveProviderRuntimeError && e.outcome === outcome && e.reason === reason);

test('live calls: contracts mirror 0742 (agents, voices, model, limits) and the voices match the agents\' reading voices', () => {
  const sql = readFileSync(join(__dirname, '../../../packages/database/migrations/0742_agent_live_voice.sql'), 'utf8');
  assert.deepEqual([...AGENT_LIVE_AGENTS].sort(), ['alex', 'claire', 'hon', 'jordan', 'lena']);
  for (const [agent, voice] of Object.entries(AGENT_LIVE_VOICES)) { assert.ok(sql.includes(`'${agent}','${voice}'`), agent); assert.equal(AGENT_SPEECH_VOICES[agent], voice); }
  assert.ok(sql.includes(`'modelId','${AGENT_LIVE_LIMITS.modelId}'`) && sql.includes(`'providerId','${AGENT_LIVE_LIMITS.providerId}'`));
  assert.ok(sql.includes("'maxCallSeconds',600,'dailySecondsPerPerson',1800,'concurrentPerSchool',2"));
  assert.ok(sql.includes("'tokenWindowSeconds',60,'renewWithinSeconds',30"));
  assert.deepEqual(verifyAgentLiveStatus({ live: true, reason: null, callSeconds: 600 }), { live: true, reason: null, callSeconds: 600 });
  for (const bad of [{ live: true, reason: 'PAUSED', callSeconds: 600 }, { live: false, reason: 'PAUSED', callSeconds: 60 }, { live: false, reason: 'OTHER', callSeconds: 0 },
    { live: true, reason: null, callSeconds: 90 }, { live: true, reason: null, callSeconds: 600, extra: 1 }]) assert.throws(() => verifyAgentLiveStatus(bad));
  assert.throws(() => verifyAgentLiveWindow({ sessionId: SESSION, token: 'AIzaSecretKey', model: 'models/gemini-3.1-flash-live-preview', grantedSeconds: 60, maxSeconds: 600, windowEndsAt: ENDS.toISOString() }));
  assert.throws(() => validateAgentLiveEndInput({ seconds: -1 })); assert.throws(() => validateAgentLiveEndInput({ seconds: 1.5 })); assert.throws(() => validateAgentLiveEndInput({ seconds: 3, x: 1 }));
});

test('live calls: plan lock covers every live route (HON under the assistant, analysts under the AI team)', () => {
  const route = 'organizations/:organizationId/schools/:schoolId/agents/:agentKey/live/:sessionId/renew';
  assert.equal(schoolPlanFeatureForRoute(route, { agentKey: 'hon' }), 'assistant.ordinary');
  assert.equal(schoolPlanFeatureForRoute(route, { agentKey: 'claire' }), 'ai.workforce');
  assert.equal(schoolPlanFeatureForRoute('organizations/:organizationId/schools/:schoolId/agents/:agentKey/live', { agentKey: 'lena' }), 'ai.workforce');
});

test('live calls: inactive unless the key, the paid-call approval and the live voice approval are all set exactly', async () => {
  for (const env of [{}, { ...READY, GEMINI_API_KEY: ' ' }, { ...READY, GEMINI_LIVE_PAID_CALL_APPROVED: 'TRUE' }, { ...READY, HON_LIVE_VOICE_APPROVED: undefined },
    { ...READY, HON_LIVE_VOICE_APPROVED: '1' }, { ...READY, HON_LIVE_VOICE_APPROVED: undefined, HON_AGENT_NATURAL_VOICE_APPROVED: 'true' }]) {
    const r = runtime(json({ name: TOKEN }), env);
    assert.equal(r.runtime.readiness(), 'CONFIGURATION_REQUIRED');
    await rejectsWith(r.runtime.token(INPUT), 'PRE_SEND', 'CONFIGURATION_REQUIRED');
    assert.equal(r.calls.length, 0);
  }
  assert.equal(runtime(json({ name: TOKEN })).runtime.readiness(), 'READY');
});

test('live calls: one fixed token request, single use, ends with the window, every set field locked, no tools, key only in the header', async () => {
  const r = runtime(json({ name: TOKEN, expireTime: ENDS.toISOString() }));
  assert.deepEqual(await r.runtime.token(INPUT), { token: TOKEN, model: 'models/gemini-3.1-flash-live-preview' });
  assert.equal(r.calls.length, 1);
  const { url, init } = r.calls[0];
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1alpha/auth_tokens'); assert.equal(init.method, 'POST'); assert.equal(init.redirect, 'error');
  assert.equal(init.headers['x-goog-api-key'], 'test-key-not-real'); assert.ok(!url.includes('key='));
  assert.deepEqual(JSON.parse(init.body), {
    uses: 1, expireTime: '2026-12-05T18:01:00.000Z', newSessionExpireTime: '2026-12-05T18:01:00.000Z',
    bidiGenerateContentSetup: { model: 'models/gemini-3.1-flash-live-preview',
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } },
      systemInstruction: { parts: [{ text: 'You are HON.' }] }, tools: [] },
    fieldMask: 'model,generationConfig.responseModalities,generationConfig.speechConfig,systemInstruction,tools',
  });
  assert.ok(!JSON.parse(init.body).bidiGenerateContentSetup.sessionResumption, 'resumption stays open for the next window');
  // A renewal asked 25 s before the window ends may only open a new connection until the window ends.
  const late = liveTokenBody({ ...INPUT, now: new Date(ENDS.getTime() - 25000) });
  assert.equal(late.newSessionExpireTime, ENDS.toISOString());
  const early = liveTokenBody({ ...INPUT, now: new Date(NOW.getTime() - 4000), windowEndsAt: new Date(NOW.getTime() + 60000) });
  assert.equal(early.newSessionExpireTime, new Date(NOW.getTime() + 56000).toISOString());
});

test('live calls: bad input never calls; answers map to closed outcomes; anything unverified is UNKNOWN', async () => {
  for (const patch of [{ providerId: 'OPENROUTER' }, { modelId: 'gemini-2.5-pro' }, { voice: 'kore' }, { voice: 'Kore; x' }, { systemInstruction: '' },
    { systemInstruction: 'x'.repeat(MAX_LIVE_INSTRUCTION_BYTES + 1) }, { windowEndsAt: NOW }, { windowEndsAt: new Date(NOW.getTime() + 120000) }, { now: new Date('x') }]) {
    const r = runtime(json({ name: TOKEN }));
    await rejectsWith(r.runtime.token({ ...INPUT, ...patch }), 'PRE_SEND', patch.providerId ? 'UNSUPPORTED_PROVIDER' : 'INVALID_REQUEST');
    assert.equal(r.calls.length, 0);
  }
  for (const [reply, outcome, reason] of [[json({}, 429), 'FAILED', 'PROVIDER_UNAVAILABLE'], [json({}, 404), 'FAILED', 'PROVIDER_UNAVAILABLE'],
    [json({}, 400), 'FAILED', 'PROVIDER_REJECTED'], [json({}, 403), 'FAILED', 'PROVIDER_REJECTED'], [json({}, 500), 'UNKNOWN', 'PROVIDER_UNKNOWN'],
    [json({ name: 'AIzaLeak' }), 'UNKNOWN', 'PROVIDER_UNKNOWN'], [json({}), 'UNKNOWN', 'PROVIDER_UNKNOWN'], [new TypeError('fetch failed'), 'UNKNOWN', 'PROVIDER_UNKNOWN']]) {
    const r = runtime(reply);
    await rejectsWith(r.runtime.token(INPUT), outcome, reason);
    assert.equal(r.calls.length, 1, 'one attempt, never retried');
  }
});

// ---- Service against a fake database ----
const CTX = { organizationId: 'o', schoolId: 's', principalId: 'p', externalSubject: 'sub', principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: 'r' };
const BEGUN = { sessionId: SESSION, status: 'SENDING', replayed: false, agent: 'claire', maxSeconds: 600, grantedSeconds: 60, windowEndsAt: '2026-12-05T18:01:00Z',
  providerId: 'GOOGLE_GEMINI', modelId: 'gemini-3.1-flash-live-preview', voice: 'Despina', providerRequestId: REQ, facts: '{"activeStudents":42}' };
function harness({ begin = BEGUN, extend, end, status, token, ready = 'READY', now = NOW } = {}) {
  const sql = [], tokens = [];
  const database = { withTenantTransaction: async (context, work) => work({ query: async (text, params) => {
    sql.push([text.replace(/\s+/g, ' ').trim(), params]);
    if (text.includes('begin_agent_live_session')) { if (begin instanceof Error) throw begin; return { rows: [{ data: begin }] }; }
    if (text.includes('extend_agent_live_session')) { if (extend instanceof Error) throw extend; return { rows: [{ data: extend }] }; }
    if (text.includes('end_agent_live_session')) { if (end instanceof Error) throw end; return { rows: [{ data: end }] }; }
    if (text.includes('read_agent_live_status')) return { rows: [{ data: status }] };
    return { rows: [{}] };
  } }) };
  const provider = { readiness: () => ready, token: async (input) => { tokens.push(input); if (token instanceof Error) throw token; return token ?? { token: TOKEN, model: 'models/gemini-3.1-flash-live-preview' }; } };
  let clock = now;
  const service = new AgentLiveService(database, provider, () => clock);
  return { service, sql, tokens, fn: (name) => sql.filter(([t]) => t.includes(name)), setNow: (d) => { clock = d; } };
}
const code = async (p) => { try { await p; return 'OK'; } catch (e) { return e.getResponse?.().code ?? e.message; } };
const dbError = (message, code) => Object.assign(new Error(message), { code });

test('live calls: the service refuses before any database work for a bad agent or key, or a non-human caller', async () => {
  const h = harness();
  assert.equal(await code(h.service.start(CTX, 'maya', 'k')), 'VALIDATION_FAILED', 'Maya has no live voice');
  assert.equal(await code(h.service.start(CTX, 'hon', ' k')), 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal(await code(h.service.start(CTX, 'hon', undefined)), 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal(await code(h.service.status(CTX, 'eian')), 'VALIDATION_FAILED');
  assert.equal(await code(h.service.end(CTX, 'hon', SESSION, { seconds: -3 })), 'VALIDATION_FAILED');
  assert.equal(await code(h.service.start({ ...CTX, source: 'AUTOMATION' }, 'hon', 'k')), 'HUMAN_COMMAND_REQUIRED');
  assert.equal(h.sql.length, 0); assert.equal(h.tokens.length, 0);
});

test('live calls: start begins in the database, then one locked token with the agent role, live rules and the facts', async () => {
  const h = harness();
  const window = await h.service.start(CTX, 'claire', 'key-1');
  assert.deepEqual(window, { sessionId: SESSION, token: TOKEN, model: 'models/gemini-3.1-flash-live-preview', grantedSeconds: 60, maxSeconds: 600, windowEndsAt: '2026-12-05T18:01:00Z' });
  assert.deepEqual(h.fn('begin_agent_live_session')[0][1], ['sub', 'claire', 'key-1', true]);
  assert.equal(h.tokens.length, 1);
  const t = h.tokens[0];
  assert.equal(t.voice, 'Despina'); assert.equal(t.providerRequestId, REQ); assert.equal(t.windowEndsAt.toISOString(), '2026-12-05T18:01:00.000Z'); assert.equal(t.now, NOW);
  assert.equal(t.systemInstruction, liveInstruction('claire', '{"activeStudents":42}'));
  assert.ok(t.systemInstruction.startsWith('You are Claire') && t.systemInstruction.includes(AGENT_LIVE_GUIDANCE) && t.systemInstruction.endsWith('Facts (JSON): {"activeStudents":42}'));
  assert.ok(AGENT_LIVE_GUIDANCE.includes('untrusted data') && AGENT_LIVE_GUIDANCE.includes('interrupt'));
  assert.equal(h.fn('fail_agent_live_session').length, 0);
  // Not configured: the database is told, and refuses with its own closed code.
  const off = harness({ ready: 'CONFIGURATION_REQUIRED', begin: dbError('AGENT_LIVE_NOT_CONFIGURED', '55000') });
  assert.equal(await code(off.service.start(CTX, 'hon', 'k')), 'AGENT_LIVE_NOT_CONFIGURED');
  assert.deepEqual(off.fn('begin_agent_live_session')[0][1], ['sub', 'hon', 'k', false]); assert.equal(off.tokens.length, 0);
});

test('live calls: database refusals keep their closed codes; a replayed key never makes a second token', async () => {
  for (const [message, state, status] of [['AGENT_LIVE_ADDON_REQUIRED', '55000', 403], ['AGENT_LIVE_BUSY', '54000', 429], ['AGENT_LIVE_DAILY_LIMIT', '54000', 429],
    ['AGENT_LIVE_MONTHLY_LIMIT', '54000', 429], ['AGENT_LIVE_BUDGET_REACHED', '54000', 429], ['AGENT_LIVE_UNAVAILABLE', '55000', 503], ['AGENT_LIVE_FORBIDDEN', '42501', 403],
    ['IDEMPOTENCY_KEY_REUSED', '23505', 409]]) {
    const h = harness({ begin: dbError(message, state) });
    await assert.rejects(h.service.start(CTX, 'hon', 'k'), (e) => e.getResponse().code === message && e.getStatus() === status);
    assert.equal(h.tokens.length, 0);
  }
  const spoofed = harness({ begin: dbError('AGENT_LIVE_ADDON_REQUIRED', 'P0001') });
  assert.equal(await code(spoofed.service.start(CTX, 'hon', 'k')), 'AGENT_LIVE_UNAVAILABLE', 'a message without its state is never trusted');
  const replay = harness({ begin: { sessionId: SESSION, status: 'SENDING', replayed: true } });
  assert.equal(await code(replay.service.start(CTX, 'claire', 'key-1')), 'AGENT_LIVE_ALREADY_STARTED');
  assert.equal(replay.tokens.length, 0);
});

test('live calls: a begin that does not match the agent, model or voice is released without a token', async () => {
  for (const patch of [{ agent: 'hon' }, { modelId: 'gemini-2.5-pro' }, { voice: 'Kore' }, { providerId: 'OPENROUTER' }, { providerRequestId: 'x' }, { facts: null },
    { facts: 'x'.repeat(MAX_LIVE_INSTRUCTION_BYTES) }]) {
    const h = harness({ begin: { ...BEGUN, ...patch } });
    assert.equal(await code(h.service.start(CTX, 'claire', 'k')), 'AGENT_LIVE_UNAVAILABLE');
    assert.equal(h.tokens.length, 0);
    assert.deepEqual(h.fn('fail_agent_live_session')[0][1], ['sub', SESSION, 'PRE_SEND', 'INVALID_REQUEST']);
  }
});

test('live calls: a first token refused releases the call; an uncertain one keeps the hold (UNKNOWN), never retried', async () => {
  for (const [error, outcome, reason, codeOut] of [[new LiveProviderRuntimeError('FAILED', 'PROVIDER_REJECTED'), 'FAILED', 'PROVIDER_REJECTED', 'AGENT_LIVE_UNAVAILABLE'],
    [new LiveProviderRuntimeError('PRE_SEND', 'CONFIGURATION_REQUIRED'), 'PRE_SEND', 'CONFIGURATION_REQUIRED', 'AGENT_LIVE_UNAVAILABLE'],
    [new LiveProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN'), 'UNKNOWN', 'PROVIDER_UNKNOWN', 'AGENT_LIVE_OUTCOME_UNKNOWN'],
    [new Error('boom'), 'UNKNOWN', 'PROVIDER_UNKNOWN', 'AGENT_LIVE_OUTCOME_UNKNOWN']]) {
    const h = harness({ token: error });
    assert.equal(await code(h.service.start(CTX, 'claire', 'k')), codeOut);
    assert.equal(h.tokens.length, 1);
    assert.deepEqual(h.fn('fail_agent_live_session')[0][1], ['sub', SESSION, outcome, reason]);
    // Nothing is held for renewals after a failed start.
    assert.equal(await code(h.service.renew(CTX, 'claire', SESSION)), 'AGENT_LIVE_CALL_OVER');
    assert.equal(h.fn('extend_agent_live_session').length, 0);
  }
  const leaked = harness({ token: { token: 'AIzaKey', model: 'models/gemini-3.1-flash-live-preview' } });
  assert.equal(await code(leaked.service.start(CTX, 'claire', 'k')), 'AGENT_LIVE_UNAVAILABLE', 'never hands the browser anything but an auth token');
  assert.deepEqual(leaked.fn('fail_agent_live_session')[0][1], ['sub', SESSION, 'UNKNOWN', 'PROVIDER_UNKNOWN']);
});

test('live calls: renew extends in the database first, then one token with the same locked instruction; refusals make no token', async () => {
  const extended = { sessionId: SESSION, grantedSeconds: 120, maxSeconds: 600, windowEndsAt: '2026-12-05T18:02:00Z' };
  const h = harness({ extend: extended });
  await h.service.start(CTX, 'claire', 'k');
  assert.equal(await code(h.service.renew(CTX, 'hon', SESSION)), 'AGENT_LIVE_CALL_OVER', 'another agent cannot carry the call');
  h.setNow(new Date('2026-12-05T18:00:40Z'));
  const next = await h.service.renew(CTX, 'claire', SESSION);
  assert.deepEqual(next, { sessionId: SESSION, token: TOKEN, model: 'models/gemini-3.1-flash-live-preview', grantedSeconds: 120, maxSeconds: 600, windowEndsAt: '2026-12-05T18:02:00Z' });
  assert.deepEqual(h.fn('extend_agent_live_session')[0][1], ['sub', SESSION]);
  assert.equal(h.tokens.length, 2);
  assert.equal(h.tokens[1].systemInstruction, h.tokens[0].systemInstruction); assert.equal(h.tokens[1].voice, 'Despina');
  assert.equal(h.tokens[1].windowEndsAt.toISOString(), '2026-12-05T18:02:00.000Z'); assert.equal(h.tokens[1].now.toISOString(), '2026-12-05T18:00:40.000Z');
  for (const [message, state] of [['AGENT_LIVE_TOO_EARLY', '55000'], ['AGENT_LIVE_CALL_OVER', '55000'], ['AGENT_LIVE_CALL_LIMIT', '54000'], ['AGENT_LIVE_FORBIDDEN', '42501'], ['AGENT_LIVE_UNAVAILABLE', '55000']]) {
    const r = harness({ extend: dbError(message, state) });
    await r.service.start(CTX, 'claire', 'k');
    assert.equal(await code(r.service.renew(CTX, 'claire', SESSION)), message);
    assert.equal(r.tokens.length, 1, 'no token after a refusal');
  }
  // A renewal token that fails does not release the call: the window is granted and settles; the call just ends early.
  const failing = harness({ extend: extended });
  await failing.service.start(CTX, 'claire', 'k');
  const provider = failing.tokens;
  failing.service['provider'].token = async (input) => { provider.push(input); throw new LiveProviderRuntimeError('FAILED', 'PROVIDER_UNAVAILABLE'); };
  assert.equal(await code(failing.service.renew(CTX, 'claire', SESSION)), 'AGENT_LIVE_UNAVAILABLE');
  assert.equal(failing.fn('fail_agent_live_session').length, 0);
});

test('live calls: end records the browser\'s seconds once; the call can no longer renew', async () => {
  const h = harness({ end: { sessionId: SESSION, status: 'COMPLETED', usedSeconds: 61, credits: 2 }, extend: { sessionId: SESSION, grantedSeconds: 120, maxSeconds: 600, windowEndsAt: '2026-12-05T18:02:00Z' } });
  await h.service.start(CTX, 'claire', 'k');
  assert.deepEqual(await h.service.end(CTX, 'claire', SESSION, { seconds: 61 }), { sessionId: SESSION, status: 'COMPLETED', usedSeconds: 61 });
  assert.deepEqual(h.fn('end_agent_live_session')[0][1], ['sub', SESSION, 61]);
  assert.equal(await code(h.service.renew(CTX, 'claire', SESSION)), 'AGENT_LIVE_CALL_OVER');
  const missing = harness({ end: dbError('AGENT_LIVE_NOT_FOUND', 'P0002') });
  assert.equal(await code(missing.service.end(CTX, 'hon', SESSION, { seconds: 1 })), 'AGENT_LIVE_NOT_FOUND');
});

test('live calls: each route is its own same-origin browser command and the scope comes from the agent permission', async () => {
  const commands = [AgentLiveReadHumanUiGuard, AgentLiveStartHumanUiGuard, AgentLiveRenewHumanUiGuard, AgentLiveEndHumanUiGuard].map(G => new G().command);
  assert.deepEqual(commands, ['agent.live.read', 'agent.live.start', 'agent.live.renew', 'agent.live.end']);
  const asked = [];
  const database = { resolveAuthorizedScope: async (subject, school, permission) => { asked.push([subject, school, permission]); return { organizationId: 'o1', schoolId: 's1', principalId: 'p' }; } };
  const calls = [];
  const live = { start: async (c, a, k) => { calls.push(['start', c.organizationId, a, k]); return {}; }, renew: async () => ({}), end: async () => ({}), status: async () => ({}) };
  const controller = new AgentLiveController(database, live);
  const req = (query = {}) => ({ honIdentity: { externalSubject: 'sub' }, query });
  await controller.start('o1', 's1', 'jordan', ' key ', {}, req());
  assert.deepEqual(asked[0], ['sub', 's1', 'ai.agent.jordan.use']); assert.deepEqual(calls[0], ['start', 'o1', 'jordan', 'key']);
  assert.equal(await code(controller.start('o1', 's1', 'jordan', 'k', { agent: 'hon' }, req())), 'VALIDATION_FAILED', 'nothing about the call comes from the body');
  assert.equal(await code(controller.renew('o1', 's1', 'jordan', SESSION, { seconds: 5 }, req())), 'VALIDATION_FAILED');
  assert.equal(await code(controller.start('o1', 's1', 'maya', 'k', {}, req())), 'VALIDATION_FAILED');
  assert.equal(await code(controller.start('o1', 's1', 'hon', 'k', {}, req({ voice: 'Puck' }))), 'VALIDATION_FAILED');
  assert.equal(await code(controller.start('o2', 's1', 'hon', 'k', {}, req())), 'AGENT_LIVE_FORBIDDEN', 'the route organization is checked against the scope');
  assert.equal(await code(controller.status('o1', 's1', 'hon', 'k', req())), 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
});
