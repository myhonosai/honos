const { test } = require('node:test'); const assert = require('node:assert/strict');
const { AiAdsController } = require('../dist/ai-ads/ai-ads.controller.js');
const { AiAdsService } = require('../dist/ai-ads/ai-ads.service.js');
const { validateAiAdAsk, validateAiAdPlan, normalizeAiAdAnswer, validateAiAdsSwitchInput, AI_AD_LIMITS } = require('@hon/contracts');

const org = '11111111-1111-4111-8111-111111111111', school = '22222222-2222-4222-8222-222222222222', post = '33333333-3333-4333-8333-333333333333';
const request = (query = {}) => ({ honIdentity: { externalSubject: 'unit-subject' }, query });
const meta = { goal: 'Fill the Saturday kids class', language: 'en', channel: 'META_BOOST', targetId: post, accountId: null, finalUrl: null };
const google = { goal: 'More trial bookings', language: 'en', channel: 'GOOGLE_SEARCH', targetId: null, accountId: post, finalUrl: 'https://school.example/trial' };

test('the ask, the plan and the owner switch are closed shapes', () => {
  assert.deepEqual(validateAiAdAsk(meta), meta);
  assert.deepEqual(validateAiAdAsk(google), google);
  for (const bad of [{ ...meta, extra: 1 }, { ...meta, targetId: null }, { ...meta, accountId: post }, { ...google, finalUrl: 'http://x.example' }, { ...meta, goal: 'x'.repeat(601) }, { ...meta, channel: 'TIKTOK' }]) assert.throws(() => validateAiAdAsk(bad));
  const plan = { budgetCents: 2500, days: 5, reason: 'Kids class is half full', google: null };
  assert.deepEqual(validateAiAdPlan(plan, 'META_BOOST'), plan);
  for (const bad of [{ ...plan, days: 15 }, { ...plan, budgetCents: 99 }, { ...plan, reason: '<b>' }, { ...plan, google: {} }, { ...plan, extra: 1 }]) assert.throws(() => validateAiAdPlan(bad, 'META_BOOST'));
  assert.throws(() => validateAiAdPlan(plan, 'GOOGLE_SEARCH'));
  assert.deepEqual(normalizeAiAdAnswer({ budgetCents: '2500', days: ' 5 ', reason: '  Kids  class ' }, 'META_BOOST'), { budgetCents: 2500, days: 5, reason: 'Kids class', google: null });
  assert.deepEqual(validateAiAdsSwitchInput({ enabled: true, monthlyCapCents: 5000, expectedVersion: 0, pauseRunning: false }).monthlyCapCents, 5000);
  for (const bad of [{ enabled: true, monthlyCapCents: 0, expectedVersion: 0, pauseRunning: false }, { enabled: true, monthlyCapCents: AI_AD_LIMITS.maxBudgetCents + 1, expectedVersion: 0, pauseRunning: false },
    { enabled: 'yes', monthlyCapCents: 1, expectedVersion: 0, pauseRunning: false }, { enabled: false, monthlyCapCents: 0, expectedVersion: 0 }]) assert.throws(() => validateAiAdsSwitchInput(bad));
});

test('reading takes no key; the switch needs a key and the owner permission; scope must match the URL', async () => {
  const asked = []; const service = { read: async () => ({ ok: 1 }), setSwitch: async () => ({ ok: 2 }), ask: async () => ({ ok: 3 }) };
  const db = perms => ({ resolveAuthorizedScope: async (_s, schoolId, permission) => { asked.push(permission); return perms.includes(permission) ? { organizationId: org, schoolId } : null; } });
  const owner = new AiAdsController(db(['marketing.social.ads', 'marketing.ads.ai.configure']), service);
  await assert.rejects(owner.read(org, school, 'k', request()), e => e.getResponse().code === 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  await assert.rejects(owner.read(org, school, undefined, request({ x: '1' })), e => e.getResponse().code === 'AI_AD_INVALID');
  assert.deepEqual((await owner.read(org, school, undefined, request())).data, { ok: 1 });
  await assert.rejects(owner.setSwitch(org, school, undefined, {}, request()), e => e.getResponse().code === 'IDEMPOTENCY_KEY_REQUIRED');
  assert.deepEqual((await owner.setSwitch(org, school, 'key-1', {}, request())).data, { ok: 2 });
  assert.deepEqual(asked, ['marketing.social.ads', 'marketing.ads.ai.configure']);
  // Staff with ads access can read and ask but never change the cap.
  const staff = new AiAdsController(db(['marketing.social.ads']), service);
  assert.deepEqual((await staff.ask(org, school, 'key-2', meta, request())).data, { ok: 3 });
  await assert.rejects(staff.setSwitch(org, school, 'key-3', {}, request()), e => e.getResponse().code === 'AI_ADS_FORBIDDEN');
  const other = new AiAdsController({ resolveAuthorizedScope: async (_s, schoolId) => ({ organizationId: school, schoolId }) }, service);
  await assert.rejects(other.read(org, school, undefined, request()), e => e.getResponse().code === 'AI_ADS_FORBIDDEN');
});

test('the service refuses non-human callers, bad input and maps database refusals', async () => {
  const human = { principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'unit-subject', idempotencyKey: '44444444-4444-4444-8444-444444444444', requestId: 'r', correlationId: 'r' };
  const provider = { readiness: () => 'NOT_CONFIGURED' };
  const failing = (message, code) => new AiAdsService({ withTenantTransaction: async () => { throw Object.assign(new Error(message), { code }); } }, {}, provider, {});
  await assert.rejects(failing('x', '42501').read({ ...human, source: 'AGENT' }), e => e.getResponse().code === 'HUMAN_COMMAND_REQUIRED');
  await assert.rejects(failing('x', '42501').setSwitch(human, { enabled: true, monthlyCapCents: 0, expectedVersion: 0, pauseRunning: false }), e => e.getResponse().code === 'AI_ADS_INVALID');
  await assert.rejects(failing('x', '42501').ask({ ...human, idempotencyKey: 'not-a-uuid' }, meta), e => e.getResponse().code === 'IDEMPOTENCY_KEY_REQUIRED');
  await assert.rejects(failing('x', '42501').launch(human, 'nope'), e => e.getResponse().code === 'AI_AD_INVALID');
  await assert.rejects(failing('AI_ADS_STALE', '40001').setSwitch(human, { enabled: false, monthlyCapCents: 0, expectedVersion: 1, pauseRunning: true }), e => e.getStatus() === 409);
  await assert.rejects(failing('AI_AUTO_SEND_FORBIDDEN', '42501').setSwitch(human, { enabled: false, monthlyCapCents: 0, expectedVersion: 1, pauseRunning: true }), e => e.getResponse().code === 'AI_ADS_FORBIDDEN');
  await assert.rejects(failing('AI_ADS_OVER_SCHOOL_CAP', '22023').setSwitch(human, { enabled: true, monthlyCapCents: 9, expectedVersion: 1, pauseRunning: false }), e => e.getResponse().code === 'AI_ADS_OVER_SCHOOL_CAP');
  await assert.rejects(failing('x', 'XX000').read({ ...human, idempotencyKey: '' }), e => e.getStatus() === 503);
  await assert.rejects(failing('x', 'XX000').read(human), e => e.getResponse().code === 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
});

test('lowering the cap pauses each ad the database names with its own key, counting failures', async () => {
  const human = { principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'unit-subject', idempotencyKey: 'owner-key', requestId: 'r', correlationId: 'r' };
  const sw = { enabled: true, monthlyCapCents: 1000, currency: 'USD', version: 2, schoolMonthlyCapCents: 10000, committedThisMonthCents: 0, changedAt: '2027-01-01T00:00:00.000Z', changedBy: 'Sample Owner', canChange: true };
  const a = '55555555-5555-4555-8555-555555555555', b = '66666666-6666-4666-8666-666666666666';
  const client = { query: async sql => sql.includes('set_ai_ads_switch') ? { rows: [{ data: { switch: sw, replayed: false, toPause: [{ adId: a, version: 3 }, { adId: b, version: 4 }] } }] } : { rows: [] } };
  const keys = []; const ads = { operation: async (c, adId, op) => { keys.push([c.idempotencyKey, op.operation, op.expectedVersion]); if (adId === b) throw new Error('provider down'); return { ad: { status: 'PAUSED' } }; } };
  const service = new AiAdsService({ withTenantTransaction: async (_c, work) => work(client) }, {}, { readiness: () => 'READY' }, ads);
  const result = await service.setSwitch(human, { enabled: true, monthlyCapCents: 1000, expectedVersion: 1, pauseRunning: false });
  assert.deepEqual({ paused: result.paused, pauseFailed: result.pauseFailed, replayed: result.replayed }, { paused: 1, pauseFailed: 1, replayed: false });
  assert.deepEqual(keys, [[`owner-key:pause:${a}:3`, 'PAUSE', 3], [`owner-key:pause:${b}:4`, 'PAUSE', 4]]);
});
