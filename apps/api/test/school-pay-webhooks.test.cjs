const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHmac } = require('node:crypto');
const contracts = require('@hon/contracts');

// B-TUI-2 piece 5b (0758): Stripe Connect webhooks for school charges, test mode only, no platform fee.
const loadHook = () => import(path.join(__dirname, '../dist/school-payments/school-pay-webhook.js'));
const loadService = () => import(path.join(__dirname, '../dist/school-payments/school-pay-webhook.service.js'));
const SECRET = 'whsec_0123456789abcdefABCDEF';
const NOW = 1_800_000_000;
const ATTEMPT = '55555555-5555-4555-8555-555555555555';
const sign = (text, at = NOW, secret = SECRET) => `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${text}`).digest('hex')}`;
const event = (patch = {}) => ({ id: 'evt_test123', object: 'event', type: 'payment_intent.succeeded', livemode: false, account: 'acct_school1',
  data: { object: { id: 'pi_1', object: 'payment_intent', status: 'succeeded', metadata: { hon_attempt_id: ATTEMPT } } }, ...patch });
const attempt = (patch = {}) => ({ attemptId: ATTEMPT, cycleId: '22222222-2222-4222-8222-222222222222', billingAccountId: '44444444-4444-4444-8444-444444444444',
  planId: '33333333-3333-4333-8333-333333333333', methodId: '44444444-4444-4444-8444-444444444445', providerCode: 'STRIPE_CONNECT', amountMinor: 9000, currency: 'USD',
  state: 'PROCESSING', failureClass: null, platformFee: 'NONE', version: 2, createdAt: '2026-11-13T07:00:00.000Z', updatedAt: '2026-11-13T07:00:01.000Z', finishedAt: null, ...patch });
const context = (patch = {}) => ({ attempt: attempt(patch), provider: { providerCode: 'STRIPE_CONNECT', accountRef: 'acct_school1', customerRef: 'cus_1', methodRef: 'pm_1',
  methodKind: 'US_BANK_ACCOUNT', connectionState: 'CONNECTED_ACTIVE' } });
const receipt = (patch = {}) => ({ event: { eventId: 'evt_test123', eventType: 'payment_intent.succeeded', outcome: 'APPLIED', reason: null, attemptId: ATTEMPT,
  attemptState: 'SUCCEEDED', receivedAt: '2026-11-13T07:00:02.000Z', ...patch }, replayed: false });

test('0758 signature: Stripe scheme, exact bytes, 300-second window, any matching v1', async () => {
  const { schoolPayStripeSignatureValid: valid } = await loadHook();
  const body = Buffer.from(JSON.stringify(event()));
  assert.equal(valid(body, sign(body.toString()), SECRET, NOW), true);
  assert.equal(valid(body, `${sign(body.toString())},v1=${'0'.repeat(64)}`, SECRET, NOW), true, 'one of several signatures matches');
  assert.equal(valid(body, sign(body.toString(), NOW - 301), SECRET, NOW), false, 'stale');
  assert.equal(valid(body, sign(body.toString(), NOW + 301), SECRET, NOW), false, 'from the future');
  assert.equal(valid(body, sign(body.toString(), NOW, 'whsec_another0123456789'), SECRET, NOW), false, 'another secret');
  assert.equal(valid(Buffer.from(body.toString() + ' '), sign(body.toString()), SECRET, NOW), false, 'changed bytes');
  for (const header of [undefined, '', 't=1', `v1=${'a'.repeat(64)}`, `t=x,v1=${'a'.repeat(64)}`, `t=${NOW},v0=${'a'.repeat(64)}`, 'x'.repeat(2049)]) {
    assert.equal(valid(body, header, SECRET, NOW), false, String(header).slice(0, 40));
  }
});

test('0758 secret: only HON_TUITION_STRIPE_WEBHOOK_SECRET, well formed, never the SaaS secret', async () => {
  const { schoolPayStripeWebhookSecretFromEnvironment: secret } = await loadHook();
  assert.equal(secret({}), null);
  assert.equal(secret({ HON_TUITION_STRIPE_WEBHOOK_SECRET: SECRET }), SECRET);
  assert.equal(secret({ HON_TUITION_STRIPE_WEBHOOK_SECRET: 'sk_test_123456789' }), null, 'not a signing secret');
  assert.equal(secret({ HON_TUITION_STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_WEBHOOK_SECRET: SECRET }), null, 'the SaaS endpoint secret is refused');
  assert.equal(secret({ STRIPE_WEBHOOK_SECRET: SECRET }), null, 'the SaaS secret is never read');
});

test('0758 hints: Connect events only; the attempt id only from a PaymentIntent', async () => {
  const { schoolPayStripeEventHints: hints } = await loadHook();
  const of = (value) => hints(Buffer.from(JSON.stringify(value)));
  assert.deepEqual(of(event()), { eventId: 'evt_test123', eventType: 'payment_intent.succeeded', livemode: false, accountRef: 'acct_school1', attemptId: ATTEMPT });
  assert.equal(of(event({ data: { object: { object: 'customer', metadata: { hon_attempt_id: ATTEMPT } } } })).attemptId, null);
  assert.equal(of(event({ data: { object: { object: 'payment_intent', metadata: { hon_attempt_id: 'x' } } } })).attemptId, null);
  assert.equal(of(event({ livemode: true })).livemode, true);
  for (const bad of [event({ account: undefined }), event({ object: 'list' }), event({ id: 'ch_1' }), event({ type: 'Payment' }), event({ livemode: 'false' }), event({ account: 'acct 1' })]) {
    assert.throws(() => of(bad), /INVALID_EVENT/, JSON.stringify(bad).slice(0, 60));
  }
  assert.throws(() => hints(Buffer.from('{')), /INVALID_EVENT/);
});

test('0758 transport: one POST path, raw JSON, no query, cookie, credentials or compression', async () => {
  const { schoolPayWebhookTransport, SCHOOL_PAY_STRIPE_WEBHOOK_PATH } = await loadHook();
  assert.equal(SCHOOL_PAY_STRIPE_WEBHOOK_PATH, '/v1/school-pay-webhooks/stripe');
  const middleware = schoolPayWebhookTransport();
  const run = (req) => new Promise((resolve) => {
    const res = { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, status(code) { this.statusCode = code; return this; }, json(body) { resolve({ res: this, body, next: false }); } };
    middleware({ method: 'POST', path: SCHOOL_PAY_STRIPE_WEBHOOK_PATH, originalUrl: SCHOOL_PAY_STRIPE_WEBHOOK_PATH, headers: { 'content-type': 'application/json' }, ...req }, res, () => resolve({ res, next: true }));
  });
  assert.equal((await run({ path: '/v1/schools', originalUrl: '/v1/schools' })).next, true, 'other paths pass through untouched');
  for (const req of [{ method: 'GET' }, { path: '/v1/school-pay-webhooks/square', originalUrl: '/v1/school-pay-webhooks/square' }, { originalUrl: `${SCHOOL_PAY_STRIPE_WEBHOOK_PATH}?x=1` },
    { headers: { 'content-type': 'application/json', cookie: 'a=b' } }, { headers: { 'content-type': 'application/json', authorization: 'Bearer x' } },
    { headers: { 'content-type': 'text/plain' } }, { headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } }]) {
    const { res, body, next } = await run(req);
    assert.equal(next, false); assert.equal(res.statusCode, 400); assert.deepEqual(body, { received: false });
    assert.equal(res.headers['Cache-Control'], 'no-store');
  }
});

function harness({ secret = SECRET, read = context(), found = { outcome: 'SUCCEEDED', chargeRef: 'pi_1', failureClass: null, amountMinor: 9000, currency: 'USD' },
  ready = 'READY', recordError, recorded = receipt(), mode = 'TEST' } = {}) {
  const calls = { read: [], record: [], find: 0 };
  const database = {
    async callSchoolPayProviderEvent(operation, payload) {
      if (operation === 'readCharge') { calls.read.push(JSON.parse(payload)); return read; }
      calls.record.push(JSON.parse(payload)); if (recordError) throw recordError; return recorded;
    },
  };
  const adapter = { providerCode: 'STRIPE_CONNECT', mode, readiness: () => ready, async findCharge(input) { calls.find += 1; calls.findInput = input; if (found instanceof Error) throw found; return found; } };
  return { calls, make: async () => { const { SchoolPayWebhookService } = await loadService(); return new SchoolPayWebhookService(database, new Map([['STRIPE_CONNECT', adapter]]), secret, () => NOW * 1000); } };
}
const deliver = async (h, value = event(), signature) => {
  const text = JSON.stringify(value);
  return (await h.make()).handleStripe(Buffer.from(text), signature ?? sign(text));
};
const status = async (promise) => { try { await promise; return 200; } catch (error) { return error.getStatus?.() ?? 0; } };

test('0758 service: the event is a hint; the processor re-read is what is recorded', async () => {
  const h = harness();
  const result = await deliver(h);
  assert.equal(result.event.outcome, 'APPLIED');
  assert.deepEqual(h.calls.read, [{ providerCode: 'STRIPE_CONNECT', accountRef: 'acct_school1', attemptId: ATTEMPT }]);
  assert.equal(h.calls.find, 1);
  assert.deepEqual(h.calls.findInput, { accountRef: 'acct_school1', customerRef: 'cus_1', attemptId: ATTEMPT, amountMinor: 9000, currency: 'USD', createdAt: '2026-11-13T07:00:00.000Z' });
  const [payload] = h.calls.record;
  assert.equal(payload.livemode, false); assert.equal(payload.supported, true); assert.match(payload.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(payload.observation, { outcome: 'SUCCEEDED', amountMinor: 9000, currency: 'USD', chargeRef: 'pi_1' });
  // The processor still says processing although the event says succeeded: that is what is recorded.
  const p = harness({ found: { outcome: 'PROCESSING', chargeRef: 'pi_1', failureClass: null, amountMinor: 9000, currency: 'USD' } });
  await deliver(p);
  assert.equal(p.calls.record[0].observation.outcome, 'PROCESSING');
  // 5d: nothing at the processor yet for an open attempt: asked again (503), nothing recorded.
  const none = harness({ found: null });
  assert.equal(await status(deliver(none)), 503, 'not visible yet: Stripe delivers again');
  assert.equal(none.calls.record.length, 0, 'nothing recorded');
  // A FAILED attempt with nothing at the processor is recorded with no observation (nothing to review).
  const failed = harness({ found: null, read: context({ state: 'FAILED', failureClass: 'DECLINED', version: 3, finishedAt: '2026-11-13T07:00:01.000Z' }) }); await deliver(failed);
  assert.equal('observation' in failed.calls.record[0], false, 'nothing at the processor: no observation');
});

test('0758 service: no processor call for settled, unknown, unsupported or unlinked events', async () => {
  for (const [label, h, value] of [
    ['settled', harness({ read: context({ state: 'SUCCEEDED', version: 3, finishedAt: '2026-11-13T07:00:01.000Z' }) }), event()],
    ['unknown attempt', harness({ read: null }), event()],
    ['unsupported', harness(), event({ type: 'customer.created' })],
    ['no metadata', harness(), event({ data: { object: { object: 'payment_intent', metadata: {} } } })],
  ]) {
    await deliver(h, value);
    assert.equal(h.calls.find, 0, label);
    assert.equal('observation' in h.calls.record[0], false, label);
  }
  const u = harness(); await deliver(u, event({ type: 'customer.created' }));
  assert.equal(u.calls.read.length, 0); assert.equal(u.calls.record[0].supported, false); assert.equal('attemptId' in u.calls.record[0], false);
});

test('0758 service: refusals and retries', async () => {
  assert.equal(await status(deliver(harness({ secret: null }))), 503, 'not configured');
  assert.equal(await status(deliver(harness(), event(), 't=1,v1=00')), 400, 'bad signature');
  const live = harness();
  assert.equal(await status(deliver(live, event({ livemode: true }))), 400, 'live mode');
  assert.equal(live.calls.read.length + live.calls.record.length, 0, 'a live event touches nothing');
  assert.equal(await status(deliver(harness({ ready: 'NOT_CONFIGURED' }))), 503, 'processor not ready: retry');
  assert.equal(await status(deliver(harness({ found: new Error('down') }))), 503, 'lookup failed: retry');
  assert.equal(await status(deliver(harness({ found: { outcome: 'SUCCEEDED', chargeRef: 'pi_1', failureClass: null, amountMinor: 1, currency: 'USD' } }))), 503, 'another amount: retry');
  assert.equal(await status(deliver(harness({ read: { ...context(), provider: { ...context().provider, accountRef: 'acct_other' } } }))), 503, 'a read for another account');
  assert.equal(await status(deliver(harness({ recordError: Object.assign(new Error('x'), { code: '23505' }) }))), 409, 'a changed body under a recorded id');
  assert.equal(await status(deliver(harness({ recordError: Object.assign(new Error('x'), { code: '40P01' }) }))), 503, 'deadlock: retry');
  assert.equal(await status(deliver(harness({ recorded: receipt({ eventId: 'evt_other' }) }))), 503, 'a receipt for another event');
});

test('0758 receipt verifier', () => {
  assert.equal(contracts.verifySchoolPayProviderEventReceipt(receipt()).event.outcome, 'APPLIED');
  assert.equal(contracts.verifySchoolPayProviderEventReceipt(receipt({ outcome: 'IGNORED', reason: 'NO_ATTEMPT', attemptId: null, attemptState: null })).event.attemptId, null);
  for (const bad of [receipt({ reason: 'NOT_FINAL' }), receipt({ outcome: 'NO_CHANGE' }), receipt({ outcome: 'IGNORED', reason: 'NO_ATTEMPT' }),
    receipt({ attemptState: null }), receipt({ outcome: 'MAYBE' }), { ...receipt(), extra: 1 }, { ...receipt(), replayed: 'no' }]) {
    assert.throws(() => contracts.verifySchoolPayProviderEventReceipt(bad), undefined, JSON.stringify(bad).slice(0, 90));
  }
  assert.deepEqual([...contracts.SCHOOL_PAY_STRIPE_CHARGE_EVENTS].sort(), ['payment_intent.canceled', 'payment_intent.payment_failed', 'payment_intent.processing',
    'payment_intent.requires_action', 'payment_intent.succeeded']);
});

test('0758 API: one unguarded webhook route, own transport before the JSON parser, never the SaaS webhook or a fee', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
  const controller = read('school-payments/school-pay-webhook.controller.ts');
  assert.match(controller, /@Controller\('school-pay-webhooks'\)/); assert.match(controller, /@Post\('stripe'\)/);
  assert.doesNotMatch(controller, /UseGuards/);
  const sources = ['school-pay-webhook.ts', 'school-pay-webhook.service.ts', 'school-pay-webhook.controller.ts'].map((f) => read(`school-payments/${f}`)).join('\n');
  assert.doesNotMatch(sources, /from '\.\.\/payments\/|PAYMENT_PROVIDER_ADAPTER|STRIPE_TEST_SECRET_KEY|application_fee|app_fee_money|chargeOffSession/);
  const main = read('main.ts');
  assert.ok(main.indexOf('app.use(schoolPayWebhookTransport())') > 0 && main.indexOf('app.use(schoolPayWebhookTransport())') < main.indexOf('app.use(generalJsonTransport())'), 'raw transport before the JSON parser');
  const module = read('app.module.ts');
  assert.match(module, /SchoolPayWebhookController,/); assert.match(module, /SchoolPayWebhookService,/);
  assert.match(module, /provide: SCHOOL_PAY_STRIPE_WEBHOOK_SECRET, useFactory: \(\) => schoolPayStripeWebhookSecretFromEnvironment\(\)/);
  const database = read('foundation/runtime-database.service.ts');
  assert.match(database, /SELECT hon\.read_school_pay_provider_charge\(\$1::jsonb\) AS data/); assert.match(database, /SELECT hon\.record_school_pay_provider_event\(\$1::jsonb\) AS data/);
});

test('0783: live tuition takes only live events; test tuition only test events', async () => {
  const live = harness({ mode: 'LIVE' });
  assert.equal((await deliver(live, event({ livemode: true }))).event.outcome, 'APPLIED');
  assert.equal(live.calls.record[0].livemode, true);
  assert.equal(await status(deliver(live, event({ livemode: false }))), 400, 'a test event at live tuition');
  const test = harness();
  assert.equal(await status(deliver(test, event({ livemode: true }))), 400, 'a live event at test tuition');
  assert.equal(test.calls.record.length, 0);
  const { schoolPayStripeWebhookSecretFromEnvironment } = await loadHook();
  const whsec = 'whsec_' + 'b'.repeat(32);
  assert.equal(schoolPayStripeWebhookSecretFromEnvironment({ HON_SCHOOL_PAY_LIVE_APPROVED: 'true', HON_TUITION_STRIPE_WEBHOOK_SECRET: whsec }), null);
  assert.equal(schoolPayStripeWebhookSecretFromEnvironment({ HON_SCHOOL_PAY_LIVE_APPROVED: 'true', HON_TUITION_STRIPE_LIVE_WEBHOOK_SECRET: whsec }), whsec);
});
