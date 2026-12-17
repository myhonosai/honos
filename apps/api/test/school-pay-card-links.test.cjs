const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const contracts = require('@hon/contracts');

// 0788: card-update links. The family opens a one-time link (no account) and saves a card on the school processor's page.
const loadAdapters = () => import(path.join(__dirname, '../dist/school-payments/school-payment-adapter.js'));
const loadService = () => import(path.join(__dirname, '../dist/school-payments/school-pay-card-link.service.js'));
const loadTransport = () => import(path.join(__dirname, '../dist/school-payments/public-card-link-transport.js'));
const PAYER = '44444444-4444-4444-8444-444444444444', CONN = '11111111-1111-4111-8111-111111111111', PERSON = '22222222-2222-4222-8222-222222222222';
const LINK = '33333333-3333-4333-8333-333333333333', MSG = '66666666-6666-4666-8666-666666666666';
const TOKEN = 'A'.repeat(42) + 'B';
const link = (patch = {}) => ({ linkId: LINK, billingAccountId: PAYER, recipientPersonId: PERSON, state: 'OPEN', opened: false,
  createdAt: '2026-12-15T08:00:00.000Z', expiresAt: '2026-12-29T08:00:00.000Z', closedAt: null, version: 1, ...patch });

test('0788 inputs are closed: a token, a confirmation and at most email and text; never a card number', () => {
  const ok = { channels: ['SMS', 'EMAIL'], token: TOKEN, confirmation: 'I_CONFIRM_SEND_CARD_LINK' };
  assert.deepEqual(contracts.validateSendSchoolPayCardLinkInput(ok).channels, ['EMAIL', 'SMS']);
  assert.deepEqual(contracts.validateSendSchoolPayCardLinkInput({ ...ok, channels: [] }).channels, []);
  for (const bad of [{ ...ok, channels: ['SMS', 'SMS'] }, { ...ok, channels: ['PUSH'] }, { ...ok, token: 'short' }, { ...ok, confirmation: 'yes' },
    { ...ok, cardNumber: '4242424242424242' }, { channels: ['SMS'], token: TOKEN }]) {
    assert.throws(() => contracts.validateSendSchoolPayCardLinkInput(bad), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(contracts.validateStartSchoolPayCardLinkInput({ consentTextVersion: 'card-link-v1' }), { consentTextVersion: 'card-link-v1' });
  assert.throws(() => contracts.validateStartSchoolPayCardLinkInput({ consentTextVersion: 'other' }));
  assert.throws(() => contracts.validateFinishSchoolPayCardLinkInput({ setupId: CONN, setupState: 'short' }));
  assert.equal(contracts.validateFinishSchoolPayCardLinkInput({ setupId: CONN, setupState: 's'.repeat(43) }).setupId, CONN);
});

test('0788 verifiers: 14-day links, closed states carry a close time, one open link, deliveries match the channels', () => {
  assert.equal(contracts.verifySchoolPayCardLink(link()).state, 'OPEN');
  assert.equal(contracts.verifySchoolPayCardLink(link({ state: 'USED', closedAt: '2026-12-16T08:00:00.000Z' })).state, 'USED');
  for (const bad of [link({ state: 'USED' }), link({ closedAt: '2026-12-16T08:00:00.000Z' }), link({ expiresAt: '2027-01-29T08:00:00.000Z' }), link({ state: 'SIGNED' }), link({ token: TOKEN })]) {
    assert.throws(() => contracts.verifySchoolPayCardLink(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(contracts.verifySchoolPayCardLinks({ billingAccountId: PAYER, available: true, links: [link()] }, PAYER).links.length, 1);
  assert.throws(() => contracts.verifySchoolPayCardLinks({ billingAccountId: PAYER, available: true, links: [link(), link({ linkId: MSG })] }), undefined, 'two open links');
  assert.throws(() => contracts.verifySchoolPayCardLinks({ billingAccountId: PAYER, available: true, links: [link()] }, CONN), undefined, 'another payer');
  const receipt = { link: link(), replacedLinkId: null, deliveries: [{ channel: 'SMS', outcome: 'QUEUED', messageId: MSG }, { channel: 'EMAIL', outcome: 'NO_CONSENT', messageId: null }] };
  assert.equal(contracts.verifySchoolPayCardLinkSendReceipt(receipt, { billingAccountId: PAYER, channels: ['EMAIL', 'SMS'] }).deliveries.length, 2);
  assert.throws(() => contracts.verifySchoolPayCardLinkSendReceipt(receipt, { billingAccountId: PAYER, channels: ['SMS'] }), undefined, 'channels must match');
  assert.throws(() => contracts.verifySchoolPayCardLinkSendReceipt({ ...receipt, deliveries: [{ channel: 'SMS', outcome: 'QUEUED', messageId: null }] }, { billingAccountId: PAYER, channels: ['SMS'] }));
  assert.throws(() => contracts.verifySchoolPayCardLinkSendReceipt({ ...receipt, replacedLinkId: LINK }, { billingAccountId: PAYER, channels: ['EMAIL', 'SMS'] }), undefined, 'replaces itself');
  // The family view: a closed link shows only its state and the school name.
  assert.deepEqual(contracts.verifySchoolPayCardLinkView({ state: 'USED', schoolName: 'Ideal' }), { state: 'USED', schoolName: 'Ideal' });
  assert.throws(() => contracts.verifySchoolPayCardLinkView({ state: 'USED', schoolName: 'Ideal', payerGivenName: 'Hana' }));
  const open = { state: 'OPEN', schoolName: 'Ideal', payerGivenName: 'Hana', expiresAt: '2026-12-29T08:00:00.000Z', available: true, currentMethod: null };
  assert.equal(contracts.verifySchoolPayCardLinkView(open).state, 'OPEN');
  assert.throws(() => contracts.verifySchoolPayCardLinkView({ ...open, billingAccountId: PAYER }), undefined, 'no ids reach the family');
});

const target = (patch = {}) => ({ available: true, billingAccountId: PAYER, connectionId: CONN, providerCode: 'STRIPE_CONNECT', mode: 'TEST', accountRef: 'acct_sim1234', customerRef: null, ...patch });
async function harness(answers) {
  const { SimulatedStripeConnectAdapter } = await loadAdapters();
  const { SchoolPayCardLinkService } = await loadService();
  const stripe = new SimulatedStripeConnectAdapter();
  const calls = [];
  const database = { async callSchoolPayCardLink(kind, values) { calls.push([kind, values]); const a = answers[kind]; return typeof a === 'function' ? a(values) : a; } };
  return { service: new SchoolPayCardLinkService(database, new Map([['STRIPE_CONNECT', stripe]])), stripe, calls };
}

test('0788 public start: opens the processor page for cards only, returns to /card/<token>, and keeps only the state hash', async () => {
  const h = await harness({ target: target(), start: (values) => ({ outcome: 'STARTED', setupId: JSON.parse(values[1]).setupId }) });
  const answer = await h.service.start(TOKEN, { consentTextVersion: 'card-link-v1' }, (t, s) => `https://app.example.test/card/${t}?setup=${s}`);
  assert.equal(answer.result, 'STARTED');
  const url = new URL(answer.setupUrl);
  assert.equal(url.pathname, `/card/${TOKEN}`);
  const state = url.searchParams.get('state'); assert.match(state, /^[A-Za-z0-9_-]{43}$/);
  const [kind, values] = h.calls.find(c => c[0] === 'start');
  assert.equal(kind, 'start'); assert.equal(values[0], TOKEN);
  const body = JSON.parse(values[1]);
  assert.deepEqual(Object.keys(body).sort(), ['connectionId', 'consentTextVersion', 'customerRef', 'setupId', 'setupRef', 'setupStateHash']);
  assert.equal(body.setupId, url.searchParams.get('setup'));
  assert.equal(body.setupStateHash, require('node:crypto').createHash('sha256').update(state).digest('hex'));
  assert.doesNotMatch(values[1], new RegExp(state));
  // A closed link, a connection that changed, a refused record and a mode mismatch never open anything for the family.
  assert.equal((await (await harness({ target: null })).service.start(TOKEN, { consentTextVersion: 'card-link-v1' }, () => 'https://x.test')).result, 'GONE');
  assert.equal((await (await harness({ target: { available: false } })).service.start(TOKEN, { consentTextVersion: 'card-link-v1' }, () => 'https://x.test')).result, 'CHANGED');
  assert.equal((await (await harness({ target: target(), start: { outcome: 'LIMIT' } })).service.start(TOKEN, { consentTextVersion: 'card-link-v1' }, () => 'https://x.test/card')).result, 'LIMIT');
  assert.equal((await (await harness({ target: target({ mode: 'LIVE' }) })).service.start(TOKEN, { consentTextVersion: 'card-link-v1' }, () => 'https://x.test')).result, 'UNAVAILABLE');
  assert.equal((await (await harness({ target: target() })).service.start('bad', { consentTextVersion: 'card-link-v1' }, () => 'https://x.test')).result, 'GONE');
  assert.equal((await (await harness({ target: target() })).service.start(TOKEN, {}, () => 'https://x.test')).result, 'INVALID');
});

test('0788 public finish: retrieves the saved card from the processor before recording it; a used link answers already saved', async () => {
  const h = await harness({});
  const { customerRef } = await h.stripe.ensureCustomer({ accountRef: 'acct_sim1234', billingAccountId: PAYER, customerRef: null });
  const begun = await h.stripe.beginMethodSetup({ accountRef: 'acct_sim1234', customerRef, setupId: CONN, methodKinds: ['CARD'], state: 's'.repeat(43), returnUrl: 'https://x.test/card' });
  const setup = { state: 'PENDING', setupId: CONN, version: 1, setupRef: begun.setupRef, providerCode: 'STRIPE_CONNECT', mode: 'TEST', accountRef: 'acct_sim1234', customerRef };
  let recorded;
  const database = { async callSchoolPayCardLink(kind, values) { if (kind === 'setup') return setup; if (kind === 'finish') { recorded = values; return 'SAVED'; } return null; } };
  const { SchoolPayCardLinkService } = await loadService();
  const service = new SchoolPayCardLinkService(database, new Map([['STRIPE_CONNECT', h.stripe]]));
  assert.equal(await service.finish(TOKEN, { setupId: CONN, setupState: 's'.repeat(43) }), 'SAVED');
  const body = JSON.parse(recorded[2]);
  assert.deepEqual(Object.keys(body).sort(), ['observation', 'setupState']);
  assert.deepEqual({ ...body.observation, methodRef: undefined }, { customerRef, methodRef: undefined, kind: 'CARD', brand: 'VISA', last4: '4242', expMonth: 12, expYear: 2034 });
  h.stripe.setupOutcomes.set(begun.setupRef, { incomplete: true });
  assert.equal(await service.finish(TOKEN, { setupId: CONN, setupState: 's'.repeat(43) }), 'INCOMPLETE');
  const used = new SchoolPayCardLinkService({ async callSchoolPayCardLink() { return { state: 'USED' }; } }, new Map([['STRIPE_CONNECT', h.stripe]]));
  assert.equal(await used.finish(TOKEN, { setupId: CONN, setupState: 's'.repeat(43) }), 'ALREADY_SAVED');
  const gone = new SchoolPayCardLinkService({ async callSchoolPayCardLink() { return null; } }, new Map());
  assert.equal(await gone.finish(TOKEN, { setupId: CONN, setupState: 's'.repeat(43) }), 'GONE');
  const broken = new SchoolPayCardLinkService({ async callSchoolPayCardLink() { throw new Error('db down'); } }, new Map());
  assert.equal(await broken.finish(TOKEN, { setupId: CONN, setupState: 's'.repeat(43) }), 'UNAVAILABLE');
  assert.equal(await gone.finish(TOKEN, { setupId: CONN, setupState: 'short' }), 'INVALID');
});

test('0788 public transport: three exact paths, no query, small JSON bodies, never cached', async () => {
  const { publicCardLinkTransport } = await loadTransport();
  const transport = publicCardLinkTransport({ admit: () => 0 });
  const run = (req) => new Promise((resolve) => {
    const res = { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b, headers: this.headers }); } };
    transport({ headers: {}, originalUrl: req.path, ...req }, res, () => resolve({ next: true, headers: res.headers }));
  });
  const read = await run({ method: 'GET', path: `/v1/public/card-links/${TOKEN}` });
  assert.equal(read.next, true); assert.equal(read.headers['Cache-Control'], 'no-store'); assert.equal(read.headers['X-Robots-Tag'], 'noindex');
  assert.equal((await run({ method: 'GET', path: `/v1/public/card-links/${TOKEN}`, originalUrl: `/v1/public/card-links/${TOKEN}?x=1` })).status, 400);
  assert.equal((await run({ method: 'POST', path: `/v1/public/card-links/${TOKEN}/charge`, headers: { 'content-type': 'application/json' } })).status, 400);
  assert.equal((await run({ method: 'POST', path: `/v1/public/card-links/${TOKEN}/setup`, headers: { 'content-type': 'text/plain' } })).status, 400);
  assert.equal((await run({ method: 'GET', path: '/v1/public/other' })).next, true);
});

test('0788 API wiring: staff routes under human-UI guards, public routes need no session, no fee and no charge', () => {
  const controller = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-card-link.controller.ts'), 'utf8');
  assert.match(controller, /@Get\('payers\/:billingAccountId\/card-links'\)/); assert.match(controller, /@Post\('payers\/:billingAccountId\/card-links'\)/);
  assert.equal((controller.match(/@UseGuards\(SchoolPayCardLink[A-Za-z]*HumanUiGuard\)/g) ?? []).length, 2);
  assert.match(controller, /@Controller\('public\/card-links'\)/);
  const service = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-card-link.service.ts'), 'utf8');
  const database = fs.readFileSync(path.join(__dirname, '../src/foundation/runtime-database.service.ts'), 'utf8');
  for (const fn of ['read_school_pay_card_links', 'send_school_pay_card_link']) assert.match(service, new RegExp(`hon\\.${fn}\\(`));
  for (const fn of ['read_school_pay_card_link', 'read_school_pay_card_link_target', 'start_school_pay_card_link_setup', 'read_school_pay_card_link_setup',
    'finish_school_pay_card_link_setup']) assert.match(database, new RegExp(`hon\\.${fn}\\(`));
  assert.doesNotMatch(service + controller, /application_fee|app_fee_money|cardNumber|cvc|createCharge|chargeOffSession/i);
  assert.match(service, /methodKinds: \['CARD'\]/);
  const main = fs.readFileSync(path.join(__dirname, '../src/main.ts'), 'utf8');
  assert.match(main, /app\.use\(publicCardLinkTransport\(\)\)/);
  const module = fs.readFileSync(path.join(__dirname, '../src/app.module.ts'), 'utf8');
  for (const name of ['SchoolPayCardLinkController,', 'PublicSchoolPayCardLinkController,', 'SchoolPayCardLinkService,']) assert.ok(module.includes(name), name);
});
