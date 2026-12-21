const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const contracts = require('@hon/contracts');

// B-TUI-2 piece 1 (0258): school payment processor connections, test mode only, no platform fee.
const load = () => import(path.join(__dirname, '../dist/school-payments/school-payment-adapter.js'));
const ALL = { bankDebit: true, offSessionRecurring: true, oneTimeCard: true, refunds: true, storedCard: true };
const connection = (patch = {}) => ({
  connectionId: '11111111-1111-4111-8111-111111111111', providerCode: 'STRIPE_CONNECT', mode: 'TEST', state: 'CONNECTED_ACTIVE', accountRef: 'acct_sim1234',
  chargesEnabled: true, payoutsEnabled: true, requirementsDue: false, capabilities: ALL, isDefault: false, onboardingPending: false, version: 3,
  statusObservedAt: '2026-11-11T10:00:00.000Z', startedAt: '2026-11-11T09:00:00.000Z', endedAt: null, endReason: null, ...patch,
});

test('0258 inputs are closed', () => {
  assert.deepEqual(contracts.validateStartSchoolPayConnectionInput({ providerCode: 'SQUARE' }), { providerCode: 'SQUARE' });
  for (const bad of [{}, { providerCode: 'PAYPAL' }, { providerCode: 'SQUARE', mode: 'LIVE' }, { providerCode: 'square' }, null]) {
    assert.throws(() => contracts.validateStartSchoolPayConnectionInput(bad), undefined, JSON.stringify(bad));
  }
  const state = 'a'.repeat(43);
  assert.deepEqual(contracts.validateFinishSchoolPayOnboardingInput({ expectedVersion: 2, state }), { expectedVersion: 2, state });
  assert.deepEqual(contracts.validateFinishSchoolPayOnboardingInput({ expectedVersion: 2, state, authorizationCode: 'sim_abc' }).authorizationCode, 'sim_abc');
  for (const bad of [{ expectedVersion: 2, state: 'short' }, { expectedVersion: 0, state }, { expectedVersion: 2, state, authorizationCode: 'a b' }, { expectedVersion: 2, state, extra: 1 }]) {
    assert.throws(() => contracts.validateFinishSchoolPayOnboardingInput(bad), undefined, JSON.stringify(bad));
  }
  assert.throws(() => contracts.validateDisconnectSchoolPayInput({ expectedVersion: 1, reason: ' padded ' }));
  assert.throws(() => contracts.validateSchoolPayVersionInput({ expectedVersion: 1.5 }));
});

test('0258 connection verifier enforces the state rules', () => {
  assert.equal(contracts.verifySchoolPayConnection(connection()).state, 'CONNECTED_ACTIVE');
  // 0784: a live connection is valid on Stripe Connect; 0815: and on Square, never another provider.
  assert.equal(contracts.verifySchoolPayConnection(connection({ mode: 'LIVE' })).mode, 'LIVE');
  assert.equal(contracts.verifySchoolPayConnection(connection({ mode: 'LIVE', providerCode: 'SQUARE' })).mode, 'LIVE');
  const none = { ...contracts.NO_SCHOOL_PAY_CAPABILITIES };
  for (const bad of [
    connection({ mode: 'LIVE', providerCode: 'HON_PAY' }),
    connection({ mode: 'SANDBOX' }),
    connection({ state: 'CONNECTED_RESTRICTED' }), // capabilities while not active
    connection({ state: 'CONNECTED_RESTRICTED', capabilities: none, isDefault: true }), // default while not active
    connection({ state: 'DISCONNECTED', capabilities: none }), // ended without end facts
    connection({ state: 'PENDING_ONBOARDING', capabilities: none, onboardingPending: false, accountRef: null, endedAt: '2026-11-11T10:00:00.000Z', endReason: 'x' }),
    connection({ onboardingPending: true }),
    connection({ accountRef: null }),
    connection({ capabilities: { ...ALL, extra: true } }),
  ]) assert.throws(() => contracts.verifySchoolPayConnection(bad), undefined, JSON.stringify(bad));
  const processors = { canManage: true, platformFee: 'NONE', providers: [{ providerCode: 'STRIPE_CONNECT', displayName: 'Stripe', testSupported: true, liveAllowed: false }], connections: [connection()] };
  assert.equal(contracts.verifySchoolPaymentProcessors(processors).platformFee, 'NONE');
  assert.throws(() => contracts.verifySchoolPaymentProcessors({ ...processors, platformFee: 'PERCENT' }));
  assert.throws(() => contracts.verifySchoolPaymentProcessors({ ...processors, providers: [{ ...processors.providers[0], liveAllowed: true }] }));
  assert.throws(() => contracts.verifySchoolPaymentProcessors({ ...processors, connections: [connection(), connection({ connectionId: '22222222-2222-4222-8222-222222222222' })] }), undefined, 'two open per provider');
});

test('0258 capabilities are the adapter manifest narrowed by the provider', () => {
  const narrowed = contracts.narrowSchoolPayCapabilities({ ...ALL, bankDebit: false }, { ...ALL, refunds: false });
  assert.deepEqual(narrowed, { ...ALL, bankDebit: false, refunds: false });
});

test('0258 adapters: unconfigured by default, simulators only when asked and never in production', async () => {
  const { schoolPaymentAdaptersFromEnvironment, SchoolPaymentProviderError } = await load();
  for (const env of [{}, { HON_SCHOOL_PAY_SIMULATORS: '1', NODE_ENV: 'production' }, { HON_SCHOOL_PAY_SIMULATORS: 'true' }]) {
    const adapters = schoolPaymentAdaptersFromEnvironment(env);
    assert.deepEqual([...adapters.keys()], ['STRIPE_CONNECT', 'SQUARE']);
    for (const adapter of adapters.values()) {
      assert.equal(adapter.readiness(), 'NOT_CONFIGURED');
      await assert.rejects(adapter.retrieveStatus({ accountRef: 'acct_x123' }), (error) => error instanceof SchoolPaymentProviderError && error.outcome === 'PRE_SEND' && error.reason === 'NOT_CONFIGURED');
    }
  }
  const simulated = schoolPaymentAdaptersFromEnvironment({ HON_SCHOOL_PAY_SIMULATORS: '1', NODE_ENV: 'test' });
  assert.ok([...simulated.values()].every((adapter) => adapter.readiness() === 'READY'));
});

test('0258 simulators: Stripe account first, Square code exchange, status overrides, https or loopback returns only', async () => {
  const { SimulatedStripeConnectAdapter, SimulatedSquareAdapter, SchoolPaymentProviderError } = await load();
  const id = '33333333-3333-4333-8333-333333333333', state = 's'.repeat(43);
  const stripe = new SimulatedStripeConnectAdapter();
  const begun = await stripe.beginOnboarding({ connectionId: id, accountRef: null, state, returnUrl: 'https://app.example.test/staff/billing/payment-processors?connection=x' });
  assert.match(begun.accountRef, /^acct_sim[0-9a-f]{16}$/);
  assert.equal(new URL(begun.onboardingUrl).searchParams.get('state'), state);
  assert.deepEqual(await stripe.completeOnboarding({ connectionId: id, accountRef: begun.accountRef }), { accountRef: begun.accountRef });
  stripe.statuses.set(begun.accountRef, { requirementsDue: true });
  assert.equal((await stripe.retrieveStatus({ accountRef: begun.accountRef })).requirementsDue, true);
  await assert.rejects(stripe.beginOnboarding({ connectionId: id, accountRef: null, state, returnUrl: 'http://evil.example.test/x' }), SchoolPaymentProviderError);
  const square = new SimulatedSquareAdapter();
  assert.equal(square.manifest.bankDebit, false);
  const q = await square.beginOnboarding({ connectionId: id, accountRef: null, state, returnUrl: 'http://127.0.0.1:3000/x' });
  assert.equal(q.accountRef, null);
  const code = new URL(q.onboardingUrl).searchParams.get('code');
  const exchanged = await square.completeOnboarding({ connectionId: id, accountRef: null, authorizationCode: code });
  assert.match(exchanged.accountRef, /^MLSIM[0-9a-f]{16}$/);
  assert.match(exchanged.credential.accessToken, /^simacc_[0-9a-f]{24}$/);
  await assert.rejects(square.completeOnboarding({ connectionId: id, accountRef: null, authorizationCode: 'sim_wrong' }), (error) => error.outcome === 'FAILED');
  await square.disconnect({ accountRef: 'MLSIMabc' });
  assert.equal((await square.retrieveStatus({ accountRef: 'MLSIMabc', credential: exchanged.credential })).reauthorizationRequired, true);
  await assert.rejects(square.retrieveStatus({ accountRef: 'MLSIMabc' }), (error) => error.outcome === 'PRE_SEND', 'Square status needs the stored token');
});

test('0258 API: seven routes under human-UI guards; never the SaaS adapter, never a fee', () => {
  const controller = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-payment.controller.ts'), 'utf8');
  for (const route of [/@Get\(\)/, /@Post\('connections'\)/, /@Post\('connections\/:connectionId\/onboarding-link'\)/, /@Post\('connections\/:connectionId\/finish'\)/,
    /@Post\('connections\/:connectionId\/refresh'\)/, /@Post\('connections\/:connectionId\/default'\)/, /@Post\('connections\/:connectionId\/disconnect'\)/]) assert.match(controller, route);
  assert.equal((controller.match(/@UseGuards\(SchoolPay[A-Za-z]+HumanUiGuard\)/g) ?? []).length, 7);
  const sources = ['school-payment.service.ts', 'school-payment-adapter.ts', 'school-payment.controller.ts']
    .map((file) => fs.readFileSync(path.join(__dirname, '../src/school-payments', file), 'utf8')).join('\n');
  assert.doesNotMatch(sources, /from '\.\.\/payments\/|@Inject\(PAYMENT_PROVIDER_ADAPTER\)|(?<![A-Z_])STRIPE_TEST_SECRET_KEY|STRIPE_TEST_WEBHOOK_SECRET|application_fee|app_fee_money/);
  const service = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-payment.service.ts'), 'utf8');
  for (const fn of ['read_school_payment_processors', 'start_school_payment_connection', 'set_school_payment_onboarding_link', 'record_school_payment_status',
    'set_default_school_payment_connection', 'disconnect_school_payment_connection']) assert.match(service, new RegExp(`hon\\.${fn}\\(`));
  const module = fs.readFileSync(path.join(__dirname, '../src/app.module.ts'), 'utf8');
  assert.match(module, /provide: SCHOOL_PAYMENT_ADAPTERS, useFactory: \(\) => schoolPaymentAdaptersFromEnvironment\(\)/);
});

// B-TUI-2 piece 3 (0321): payer saved methods, test mode only, never a card number.
const PAYER = '44444444-4444-4444-8444-444444444444', CONN = '11111111-1111-4111-8111-111111111111';
const method = (patch = {}) => ({
  methodId: '55555555-5555-4555-8555-555555555555', billingAccountId: PAYER, connectionId: CONN, kind: 'CARD', brand: 'VISA', last4: '4242', expMonth: 12, expYear: 2034,
  status: 'ACTIVE', isDefault: true, consentTextVersion: 'card-on-file-v1', version: 1, createdAt: '2026-11-12T08:00:00.000Z', removedAt: null, removeReason: null, ...patch,
});
const setup = (patch = {}) => ({
  setupId: '66666666-6666-4666-8666-666666666666', billingAccountId: PAYER, connectionId: CONN, state: 'PENDING', setupRef: 'seti_sim0123456789abcdef', methodKinds: ['CARD'],
  consentTextVersion: 'card-on-file-v1', expiresAt: '2026-11-12T09:00:00.000Z', methodId: null, version: 1, createdAt: '2026-11-12T08:00:00.000Z', ...patch,
});

test('0321 inputs are closed and never take a card number', () => {
  assert.deepEqual(contracts.validateStartSchoolPayMethodSetupInput({ connectionId: CONN, methodKinds: ['US_BANK_ACCOUNT', 'CARD'], consentTextVersion: 'v1' }),
    { connectionId: CONN, methodKinds: ['CARD', 'US_BANK_ACCOUNT'], consentTextVersion: 'v1' });
  for (const bad of [{ connectionId: CONN, methodKinds: [], consentTextVersion: 'v1' }, { connectionId: CONN, methodKinds: ['CARD', 'CARD'], consentTextVersion: 'v1' },
    { connectionId: CONN, methodKinds: ['CASH'], consentTextVersion: 'v1' }, { connectionId: CONN, methodKinds: ['CARD'], consentTextVersion: 'V 1' },
    { connectionId: CONN, methodKinds: ['CARD'], consentTextVersion: 'v1', cardNumber: '4242424242424242' }, { connectionId: 'x', methodKinds: ['CARD'], consentTextVersion: 'v1' }]) {
    assert.throws(() => contracts.validateStartSchoolPayMethodSetupInput(bad), undefined, JSON.stringify(bad));
  }
  assert.throws(() => contracts.validateFinishSchoolPayMethodSetupInput({ expectedVersion: 1, setupState: 'short' }));
  assert.equal(contracts.validateFinishSchoolPayMethodSetupInput({ expectedVersion: 1, setupState: 's'.repeat(43) }).expectedVersion, 1);
  assert.throws(() => contracts.validateRemoveSchoolPayMethodInput({ expectedVersion: 1, reason: '' }));
});

test('0321 verifiers: card and bank facts, removed state, one default, expiry window', () => {
  assert.equal(contracts.verifySchoolPayMethod(method()).brand, 'VISA');
  assert.equal(contracts.verifySchoolPayMethod(method({ kind: 'US_BANK_ACCOUNT', brand: 'BANK', last4: '6789', expMonth: null, expYear: null, isDefault: false })).kind, 'US_BANK_ACCOUNT');
  for (const bad of [method({ kind: 'US_BANK_ACCOUNT' }), method({ brand: 'BANK' }), method({ expMonth: null }), method({ last4: '42' }), method({ cardNumber: '4242' }),
    method({ status: 'REMOVED' }), method({ status: 'REMOVED', isDefault: true, removedAt: '2026-11-12T08:30:00.000Z', removeReason: 'x' }), method({ expMonth: 13 })]) {
    assert.throws(() => contracts.verifySchoolPayMethod(bad), undefined, JSON.stringify(bad));
  }
  assert.throws(() => contracts.verifySchoolPayMethodSetup(setup({ state: 'COMPLETED' })), undefined, 'completed without a method');
  assert.throws(() => contracts.verifySchoolPayMethodSetup(setup({ expiresAt: '2026-11-12T10:00:00.000Z' })), undefined, 'longer than one hour');
  const payer = { billingAccountId: PAYER, canManage: true, platformFee: 'NONE', payerName: 'Avery Family',
    connections: [{ connectionId: CONN, providerCode: 'STRIPE_CONNECT', displayName: 'Stripe', accountRef: 'acct_sim1234', isDefault: true, storedCard: true, bankDebit: true, customerRef: null }],
    methods: [method()], setups: [setup()] };
  assert.equal(contracts.verifySchoolPayPayerMethods(payer, PAYER).methods.length, 1);
  assert.throws(() => contracts.verifySchoolPayPayerMethods({ ...payer, platformFee: 'PERCENT' }));
  assert.throws(() => contracts.verifySchoolPayPayerMethods({ ...payer, methods: [method(), method({ methodId: '77777777-7777-4777-8777-777777777777' })] }), undefined, 'two defaults');
  assert.throws(() => contracts.verifySchoolPayPayerMethods({ ...payer, methods: [method({ billingAccountId: CONN })] }), undefined, 'another payer');
  assert.throws(() => contracts.verifySchoolPayPayerMethods(payer, CONN), undefined, 'wrong payer');
  const expiring = { asOfMonth: '2026-11', methods: [{ methodId: method().methodId, billingAccountId: PAYER, payerName: 'A', connectionId: CONN, brand: 'VISA', last4: '4242', expMonth: 10, expYear: 2026, isDefault: true, expired: true }] };
  assert.equal(contracts.verifySchoolPayExpiringMethods(expiring).methods[0].expired, true);
  assert.throws(() => contracts.verifySchoolPayExpiringMethods({ ...expiring, methods: [{ ...expiring.methods[0], expired: false }] }), undefined, 'expired flag must match');
  assert.throws(() => contracts.verifySchoolPayExpiringMethods({ ...expiring, methods: [{ ...expiring.methods[0], expMonth: 3, expYear: 2027, expired: false }] }), undefined, 'beyond next month');
  assert.throws(() => contracts.verifySchoolPayMethodRemoval({ method: method(), providerMethodRef: 'pm_sim1', connectionId: CONN }, { methodId: method().methodId, billingAccountId: PAYER }), undefined, 'not removed');
});

test('0321 simulators: customer once, hosted setup, retrieval with overrides, Square cards only, unconfigured refuses before sending', async () => {
  const { SimulatedStripeConnectAdapter, SimulatedSquareAdapter, UnconfiguredSchoolPaymentAdapter, SchoolPaymentProviderError } = await load();
  const stripe = new SimulatedStripeConnectAdapter();
  const { customerRef } = await stripe.ensureCustomer({ accountRef: 'acct_sim1', billingAccountId: PAYER, customerRef: null });
  assert.match(customerRef, /^cus_sim[0-9a-f]{16}$/);
  assert.deepEqual(await stripe.ensureCustomer({ accountRef: 'acct_sim1', billingAccountId: PAYER, customerRef }), { customerRef });
  const begun = await stripe.beginMethodSetup({ accountRef: 'acct_sim1', customerRef, setupId: setup().setupId, methodKinds: ['CARD'], state: 's'.repeat(43), returnUrl: 'https://app.example.test/staff/billing/saved-payment-methods?setup=x' });
  assert.match(begun.setupRef, /^seti_sim[0-9a-f]{16}$/);
  assert.equal(new URL(begun.setupUrl).searchParams.get('state'), 's'.repeat(43));
  const card = await stripe.retrieveMethodSetup({ accountRef: 'acct_sim1', customerRef, setupRef: begun.setupRef });
  assert.deepEqual({ ...card, methodRef: undefined }, { customerRef, methodRef: undefined, kind: 'CARD', brand: 'VISA', last4: '4242', expMonth: 12, expYear: 2034 });
  stripe.setupOutcomes.set(begun.setupRef, { incomplete: true });
  await assert.rejects(stripe.retrieveMethodSetup({ accountRef: 'acct_sim1', customerRef, setupRef: begun.setupRef }), (error) => error.reason === 'SETUP_INCOMPLETE');
  await assert.rejects(stripe.retrieveMethodSetup({ accountRef: 'acct_other', customerRef, setupRef: begun.setupRef }), (error) => error.outcome === 'FAILED');
  const square = new SimulatedSquareAdapter();
  await assert.rejects(square.beginMethodSetup({ accountRef: 'MLSIM1', customerRef: 'SQCUSTSIM1', setupId: setup().setupId, methodKinds: ['US_BANK_ACCOUNT'], state: 's'.repeat(43), returnUrl: 'http://127.0.0.1/x' }),
    (error) => error instanceof SchoolPaymentProviderError && error.outcome === 'PRE_SEND');
  const unconfigured = new UnconfiguredSchoolPaymentAdapter('STRIPE_CONNECT');
  for (const call of [() => unconfigured.ensureCustomer(), () => unconfigured.beginMethodSetup(), () => unconfigured.retrieveMethodSetup(), () => unconfigured.detachMethod()]) {
    await assert.rejects(call(), (error) => error.outcome === 'PRE_SEND' && error.reason === 'NOT_CONFIGURED');
  }
});

test('0321 API: seven routes (0816 adds the Square card) under human-UI guards; provider references never reach the browser', () => {
  const controller = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-method.controller.ts'), 'utf8');
  for (const route of [/@Get\('payers\/:billingAccountId\/methods'\)/, /@Get\('saved-methods\/expiring'\)/, /@Post\('payers\/:billingAccountId\/method-setups'\)/,
    /@Post\('payers\/:billingAccountId\/method-setups\/:setupId\/finish'\)/, /@Post\('payers\/:billingAccountId\/methods\/:methodId\/default'\)/,
    /@Post\('payers\/:billingAccountId\/methods\/:methodId\/remove'\)/, /@Post\('payers\/:billingAccountId\/method-setups\/:setupId\/square-card'\)/]) assert.match(controller, route);
  assert.equal((controller.match(/@UseGuards\(SchoolPay[A-Za-z]+HumanUiGuard\)/g) ?? []).length, 7);
  assert.match(controller, /schoolPayPayerMethodsForBrowser\(data\)/); assert.match(controller, /schoolPaySetupForBrowser\(result\.receipt\.setup\)/);
  const service = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-method.service.ts'), 'utf8');
  for (const fn of ['read_school_pay_payer_methods', 'read_school_pay_expiring_methods', 'start_school_pay_method_setup', 'finish_school_pay_method_setup',
    'set_default_school_pay_method', 'remove_school_pay_method']) assert.match(service, new RegExp(`hon\\.${fn}\\(`));
  assert.doesNotMatch(service + controller, /from '\.\.\/payments\/|PAYMENT_PROVIDER_ADAPTER|STRIPE_TEST_SECRET_KEY|application_fee|app_fee_money|cardNumber|cvc/i);
  const module = fs.readFileSync(path.join(__dirname, '../src/app.module.ts'), 'utf8');
  assert.match(module, /SchoolPayMethodController,/); assert.match(module, /SchoolPayMethodService,/);
});

test('0321 browser views carry no provider account, customer or setup reference', () => {
  const full = { billingAccountId: PAYER, canManage: true, platformFee: 'NONE', payerName: 'Avery Family',
    connections: [{ connectionId: CONN, providerCode: 'STRIPE_CONNECT', displayName: 'Stripe', accountRef: 'acct_sim1234', isDefault: true, storedCard: true, bankDebit: true, customerRef: 'cus_sim1234' }],
    methods: [method()], setups: [setup()] };
  const view = contracts.schoolPayPayerMethodsForBrowser(contracts.verifySchoolPayPayerMethods(full, PAYER));
  assert.doesNotMatch(JSON.stringify(view), /acct_sim|cus_sim|seti_sim/);
  assert.equal(view.connections[0].hasCustomer, true);
  assert.deepEqual(contracts.verifySchoolPayPayerMethodsView(JSON.parse(JSON.stringify(view)), PAYER), view);
  assert.throws(() => contracts.verifySchoolPayPayerMethodsView(full, PAYER), undefined, 'a body with references is refused');
  assert.throws(() => contracts.verifySchoolPayPayerMethodsView({ ...view, setups: [setup()] }, PAYER), undefined, 'a setup with its reference is refused');
  const start = { setup: contracts.schoolPaySetupForBrowser(setup()), setupUrl: 'https://checkout.stripe.test/x' };
  assert.equal(contracts.verifySchoolPaySetupStartView(start, { billingAccountId: PAYER }).setupUrl, 'https://checkout.stripe.test/x');
  assert.throws(() => contracts.verifySchoolPaySetupStartView({ setup: setup(), setupUrl: null }));
});

// B-TUI-2 piece 4 (0322): autopay plans and the school's sibling discount, test mode only. Nothing is charged here.
test('0322 inputs are closed', () => {
  assert.deepEqual(contracts.validateSetSchoolPayDiscountRuleInput({ basedOnVersion: 0, kind: 'PERCENT', secondValue: 10, laterValue: 20 }),
    { basedOnVersion: 0, kind: 'PERCENT', secondValue: 10, laterValue: 20 });
  assert.equal(contracts.validateSetSchoolPayDiscountRuleInput({ basedOnVersion: 2, kind: 'FIXED', secondValue: 500, laterValue: 700, currency: 'USD' }).currency, 'USD');
  assert.deepEqual(contracts.validateSetSchoolPayDiscountRuleInput({ basedOnVersion: 1, kind: 'NONE' }), { basedOnVersion: 1, kind: 'NONE' });
  for (const bad of [{ basedOnVersion: 0, kind: 'PERCENT', secondValue: 101, laterValue: 0 }, { basedOnVersion: 0, kind: 'PERCENT', secondValue: 0, laterValue: 0 },
    { basedOnVersion: 0, kind: 'PERCENT', secondValue: 10, laterValue: 20, currency: 'USD' }, { basedOnVersion: 0, kind: 'FIXED', secondValue: 500, laterValue: 700 },
    { basedOnVersion: 0, kind: 'FIXED', secondValue: 500, laterValue: 700, currency: 'usd' }, { basedOnVersion: 0, kind: 'NONE', secondValue: 1, laterValue: 1 },
    { basedOnVersion: -1, kind: 'NONE' }, { basedOnVersion: 0, kind: 'PERCENT', secondValue: 10.5, laterValue: 20 }, { basedOnVersion: 0, kind: 'TIERED', secondValue: 1, laterValue: 1 }]) {
    assert.throws(() => contracts.validateSetSchoolPayDiscountRuleInput(bad), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(contracts.validateEnrollSchoolPayAutopayInput({ methodId: CONN, consentTextVersion: contracts.SCHOOL_PAY_AUTOPAY_CONSENT_VERSION }),
    { methodId: CONN, consentTextVersion: 'autopay-v1' });
  assert.throws(() => contracts.validateEnrollSchoolPayAutopayInput({ methodId: CONN, consentTextVersion: 'autopay-v1', amountMinor: 100 }));
  assert.throws(() => contracts.validateSetSchoolPayAutopayStateInput({ expectedVersion: 1, state: 'CANCELLED' }));
  assert.equal(contracts.validateSetSchoolPayAutopayStateInput({ expectedVersion: 1, state: 'PAUSED' }).state, 'PAUSED');
  assert.throws(() => contracts.validateCancelSchoolPayAutopayInput({ expectedVersion: 1, reason: '' }));
  assert.throws(() => contracts.validatePrepareSchoolPayAutopayCycleInput({ expectedVersion: 1, cycleDate: '2026-02-30' }));
  assert.throws(() => contracts.validatePrepareSchoolPayAutopayCycleInput({ expectedVersion: 0, cycleDate: '2026-11-12' }));
  assert.equal(contracts.validatePrepareSchoolPayAutopayCycleInput({ expectedVersion: 4, cycleDate: '2026-11-12' }).cycleDate, '2026-11-12');
});

test('0322 sibling discount: none for the first student, percent floors, fixed caps at the line and only in its currency', () => {
  const percent = { kind: 'PERCENT', secondValue: 10, laterValue: 20, currency: null };
  const fixed = { kind: 'FIXED', secondValue: 500, laterValue: 700, currency: 'USD' };
  assert.equal(contracts.schoolPaySiblingDiscount(percent, 1, 15000, 'USD'), 0);
  assert.equal(contracts.schoolPaySiblingDiscount(percent, 2, 12000, 'USD'), 1200);
  assert.equal(contracts.schoolPaySiblingDiscount(percent, 3, 9999, 'USD'), 1999);
  assert.equal(contracts.schoolPaySiblingDiscount(fixed, 2, 12000, 'USD'), 500);
  assert.equal(contracts.schoolPaySiblingDiscount(fixed, 3, 600, 'USD'), 600);
  assert.equal(contracts.schoolPaySiblingDiscount(fixed, 3, 12000, 'CAD'), 0);
  assert.equal(contracts.schoolPaySiblingDiscount({ kind: 'NONE', secondValue: null, laterValue: null, currency: null }, 3, 12000, 'USD'), 0);
  assert.equal(contracts.schoolPaySiblingDiscount(null, 2, 12000, 'USD'), 0);
  const rule = { version: 1, ...percent, createdAt: '2026-11-12T10:00:00.000Z' };
  assert.deepEqual(contracts.verifySchoolPayDiscountRule(rule), rule);
  assert.throws(() => contracts.verifySchoolPayDiscountRule({ ...rule, currency: 'USD' }), undefined, 'a percent rule has no currency');
  assert.throws(() => contracts.verifySchoolPayDiscountRule({ ...rule, kind: 'FIXED' }), undefined, 'a fixed rule needs its currency');
});

test('0322 API: eight routes under human-UI guards; no processor, adapter or fee', () => {
  const controller = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-autopay.controller.ts'), 'utf8');
  for (const route of [/@Get\('payers\/:billingAccountId\/autopay'\)/, /@Get\('sibling-discount'\)/, /@Post\('sibling-discount'\)/, /@Post\('payers\/:billingAccountId\/autopay'\)/,
    /@Post\('autopay\/:planId\/method'\)/, /@Post\('autopay\/:planId\/state'\)/, /@Post\('autopay\/:planId\/cancel'\)/, /@Post\('autopay\/:planId\/cycles'\)/]) assert.match(controller, route);
  assert.equal((controller.match(/@UseGuards\(SchoolPay[A-Za-z]+HumanUiGuard\)/g) ?? []).length, 13, 'eight 0322 routes, three 0759 routes and two 0761 routes');
  const guards = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-payment-human-ui.guard.ts'), 'utf8');
  for (const command of ['school_pay.autopay.read', 'school_pay.discount.read', 'school_pay.discount.set', 'school_pay.autopay.enroll', 'school_pay.autopay.method',
    'school_pay.autopay.state', 'school_pay.autopay.cancel', 'school_pay.autopay.cycle']) assert.match(guards, new RegExp(`'${command.replaceAll('.', '\\.')}'`));
  const service = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-autopay.service.ts'), 'utf8');
  for (const fn of ['read_school_pay_autopay', 'read_school_pay_discount_rule', 'set_school_pay_discount_rule', 'enroll_school_pay_autopay', 'change_school_pay_autopay_method',
    'set_school_pay_autopay_state', 'cancel_school_pay_autopay', 'prepare_school_pay_autopay_cycle']) assert.match(service, new RegExp(`hon\\.${fn}\\b`));
  assert.doesNotMatch(service + controller, /from '\.\.\/payments\/|PAYMENT_PROVIDER_ADAPTER|SCHOOL_PAYMENT_ADAPTER|school-payment-adapter|STRIPE_TEST_SECRET_KEY|application_fee|app_fee_money/i);
  const module = fs.readFileSync(path.join(__dirname, '../src/app.module.ts'), 'utf8');
  assert.match(module, /SchoolPayAutopayController,/); assert.match(module, /SchoolPayAutopayService,/);
});

// B-TUI-2 piece 5a (0337): charging a prepared autopay cycle with the saved method, test mode only. No HON fee.
test('0337 inputs and observations are closed', () => {
  assert.deepEqual(contracts.validateStartSchoolPayChargeInput({ totalMinor: 20000, currency: 'USD' }), { totalMinor: 20000, currency: 'USD' });
  for (const bad of [{ totalMinor: 0, currency: 'USD' }, { totalMinor: 1.5, currency: 'USD' }, { totalMinor: 20000, currency: 'usd' }, { totalMinor: 20000 },
    { totalMinor: 20000, currency: 'USD', applicationFee: 1 }, { totalMinor: 20000, currency: 'USD', outcome: 'SUCCEEDED' }, null, []]) {
    assert.throws(() => contracts.validateStartSchoolPayChargeInput(bad), undefined, JSON.stringify(bad));
  }
  const obs = (patch) => ({ outcome: 'SUCCEEDED', chargeRef: 'pi_1', failureClass: null, amountMinor: 100, currency: 'USD', ...patch });
  assert.equal(contracts.verifySchoolPayChargeObservation(obs({})).outcome, 'SUCCEEDED');
  assert.equal(contracts.verifySchoolPayChargeObservation(obs({ outcome: 'FAILED', chargeRef: null, failureClass: 'NOT_SENT' })).failureClass, 'NOT_SENT');
  assert.equal(contracts.verifySchoolPayChargeObservation(obs({ outcome: 'UNKNOWN', chargeRef: null })).chargeRef, null);
  for (const bad of [obs({ chargeRef: null }), obs({ outcome: 'PROCESSING', chargeRef: null }), obs({ outcome: 'FAILED', failureClass: null }), obs({ failureClass: 'DECLINED' }),
    obs({ outcome: 'PENDING' }), obs({ chargeRef: 'pi 1' }), obs({ amountMinor: 0 })]) assert.throws(() => contracts.verifySchoolPayChargeObservation(bad), undefined, JSON.stringify(bad));
  assert.throws(() => contracts.verifySchoolPayChargeObservation(obs({}), { amountMinor: 99 }), undefined, 'another amount');
  assert.ok(contracts.TUITION_PAYMENT_RECORD_METHODS.includes('PROVIDER') && !contracts.TUITION_PAYMENT_METHODS.includes('PROVIDER'), 'staff never enter PROVIDER');
});

test('0337 attempt verifier: states, failure classes, one live attempt per cycle; context refs stay API-side', () => {
  const at = (patch = {}) => ({ attemptId: '11111111-1111-4111-8111-111111111111', cycleId: '22222222-2222-4222-8222-222222222222', billingAccountId: PAYER,
    planId: '33333333-3333-4333-8333-333333333333', methodId: '44444444-4444-4444-8444-444444444445', providerCode: 'STRIPE_CONNECT', amountMinor: 20000, currency: 'USD',
    state: 'SUCCEEDED', failureClass: null, platformFee: 'NONE', version: 2, createdAt: '2026-11-13T07:00:00.000Z', updatedAt: '2026-11-13T07:00:01.000Z',
    finishedAt: '2026-11-13T07:00:01.000Z', ...patch });
  assert.equal(contracts.verifySchoolPayChargeAttempt(at()).state, 'SUCCEEDED');
  for (const bad of [at({ state: 'FAILED' }), at({ failureClass: 'DECLINED' }), at({ finishedAt: null }), at({ state: 'UNKNOWN' }), at({ state: 'PENDING' }), at({ platformFee: 'HON' }),
    at({ chargeRef: 'pi_1' })]) assert.throws(() => contracts.verifySchoolPayChargeAttempt(bad), undefined, JSON.stringify(bad).slice(0, 80));
  assert.equal(contracts.verifySchoolPayChargeAttempt(at({ state: 'PENDING', version: 1, finishedAt: null })).state, 'PENDING');
  const failed = at({ attemptId: '55555555-5555-4555-8555-555555555556', state: 'FAILED', failureClass: 'DECLINED' });
  assert.equal(contracts.verifySchoolPayPayerCharges({ billingAccountId: PAYER, canManage: true, platformFee: 'NONE', attempts: [at(), failed] }, PAYER).attempts.length, 2);
  assert.throws(() => contracts.verifySchoolPayPayerCharges({ billingAccountId: PAYER, canManage: true, platformFee: 'NONE',
    attempts: [at(), at({ attemptId: '66666666-6666-4666-8666-666666666666' })] }, PAYER), undefined, 'two live attempts for one cycle');
  const context = { attempt: at(), provider: { providerCode: 'STRIPE_CONNECT', accountRef: 'acct_1', customerRef: 'cus_1', methodRef: 'pm_1', methodKind: 'CARD', connectionState: 'CONNECTED_ACTIVE' } };
  assert.equal(contracts.verifySchoolPayChargeContext(context).provider.methodRef, 'pm_1');
  assert.throws(() => contracts.verifySchoolPayChargeContext({ ...context, provider: { ...context.provider, providerCode: 'SQUARE' } }), undefined, 'another provider');
});

// 0784 (review P3): an open attempt on a connection of the other mode is never looked up or charged by this API.
test('0784 runner reconcile skips a connection of the other mode', async () => {
  const { SchoolPayChargeService } = await import(path.join(__dirname, '../dist/school-payments/school-pay-charge.service.js'));
  const at = (patch = {}) => ({ attemptId: '11111111-1111-4111-8111-111111111111', cycleId: '22222222-2222-4222-8222-222222222222', billingAccountId: PAYER,
    planId: '33333333-3333-4333-8333-333333333333', methodId: '44444444-4444-4444-8444-444444444445', providerCode: 'STRIPE_CONNECT', amountMinor: 20000, currency: 'USD',
    state: 'SUCCEEDED', failureClass: null, platformFee: 'NONE', version: 2, createdAt: '2026-11-13T07:00:00.000Z', updatedAt: '2026-11-13T07:00:01.000Z',
    finishedAt: '2026-11-13T07:00:01.000Z', ...patch });
  let calls = 0;
  const adapter = { providerCode: 'STRIPE_CONNECT', mode: 'TEST', readiness: () => 'READY',
    findCharge: async () => { calls++; throw Object.assign(new Error('x'), { outcome: 'FAILED' }); },
    chargeOffSession: async () => { calls++; throw new Error('x'); } };
  const svc = new SchoolPayChargeService({}, new Map([['STRIPE_CONNECT', adapter]]));
  const provider = { providerCode: 'STRIPE_CONNECT', accountRef: 'acct_1', customerRef: 'cus_1', methodRef: 'pm_1', methodKind: 'CARD', connectionState: 'CONNECTED_ACTIVE', mode: 'LIVE' };
  const open = await svc.observe({ attempt: at({ state: 'UNKNOWN', version: 2, finishedAt: null }), provider }, false);
  assert.equal(open.outcome, 'UNKNOWN', 'a live attempt stays open under test keys');
  const fresh = await svc.observe({ attempt: at({ state: 'PENDING', version: 1, finishedAt: null }), provider }, true);
  assert.deepEqual([fresh.outcome, fresh.failureClass], ['FAILED', 'NOT_SENT']);
  assert.equal(calls, 0, 'the processor was never called');
  const ctx = { attempt: at(), provider };
  assert.equal(contracts.verifySchoolPayChargeContext(ctx).provider.mode, 'LIVE');
  assert.throws(() => contracts.verifySchoolPayChargeContext({ ...ctx, provider: { ...provider, mode: 'SANDBOX' } }), undefined, 'unknown mode');
});

test('0337 API: three routes under human-UI guards; references never reach the browser; no fee', () => {
  const controller = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-charge.controller.ts'), 'utf8');
  for (const route of [/@Get\('payers\/:billingAccountId\/autopay\/charges'\)/, /@Post\('autopay\/cycles\/:cycleId\/charge'\)/, /@Post\('autopay\/charges\/:attemptId\/reconcile'\)/]) assert.match(controller, route);
  assert.equal((controller.match(/@UseGuards\(SchoolPay[A-Za-z]+HumanUiGuard\)/g) ?? []).length, 3);
  assert.doesNotMatch(controller, /accountRef|customerRef|methodRef|\.provider\b/, 'the controller only returns attempts');
  const guards = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-payment-human-ui.guard.ts'), 'utf8');
  for (const command of ['school_pay.autopay.charge', 'school_pay.autopay.reconcile']) assert.match(guards, new RegExp(`'${command.replaceAll('.', '\\.')}'`));
  const service = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-charge.service.ts'), 'utf8');
  for (const fn of ['read_school_pay_autopay_charges', 'read_school_pay_charge_attempt', 'begin_school_pay_charge', 'finish_school_pay_charge']) assert.match(service, new RegExp(`hon\\.${fn}\\(`));
  assert.match(service, /verifySchoolPayChargeReceipt/);
  assert.doesNotMatch(service + controller, /from '\.\.\/payments\/|PAYMENT_PROVIDER_ADAPTER|STRIPE_TEST_SECRET_KEY|application_fee|app_fee_money/i);
  const module = fs.readFileSync(path.join(__dirname, '../src/app.module.ts'), 'utf8');
  assert.match(module, /SchoolPayChargeController,/); assert.match(module, /SchoolPayChargeService,/);
});

// B-TUI-2 piece 5c-1 (0759): the retry policy and the failed-payments list. Nothing here charges anyone; no HON fee.
test('0759 retry policy input and verifiers are closed', () => {
  assert.deepEqual(contracts.validateSetSchoolPayRetryPolicyInput({ basedOnVersion: 0, retryCount: 2, gapDays: [3, 4] }), { basedOnVersion: 0, retryCount: 2, gapDays: [3, 4] });
  assert.deepEqual(contracts.validateSetSchoolPayRetryPolicyInput({ basedOnVersion: 3, retryCount: 0, gapDays: [] }).gapDays, []);
  for (const bad of [{ basedOnVersion: 0, retryCount: 3, gapDays: [1, 1, 1] }, { basedOnVersion: 0, retryCount: 2, gapDays: [3] }, { basedOnVersion: 0, retryCount: 1, gapDays: [15] },
    { basedOnVersion: 0, retryCount: 1, gapDays: [0] }, { basedOnVersion: -1, retryCount: 0, gapDays: [] }, { basedOnVersion: 0, retryCount: 1, gapDays: ['3'] },
    { basedOnVersion: 0, retryCount: 0 }, { basedOnVersion: 0, retryCount: 0, gapDays: [], extra: 1 }, null, []]) {
    assert.throws(() => contracts.validateSetSchoolPayRetryPolicyInput(bad), undefined, JSON.stringify(bad));
  }
  const fallback = { version: 0, retryCount: 2, gapDays: [3, 4], isDefault: true, createdAt: null };
  assert.deepEqual(contracts.verifySchoolPayRetryPolicy(fallback), fallback);
  for (const bad of [{ ...fallback, gapDays: [3, 5] }, { ...fallback, version: 1 }, { ...fallback, createdAt: '2026-11-13T07:00:00.000Z' }, { ...fallback, retryCount: 1 }]) {
    assert.throws(() => contracts.verifySchoolPayRetryPolicy(bad), undefined, JSON.stringify(bad));
  }
  const set = { version: 2, retryCount: 1, gapDays: [5], isDefault: false, createdAt: '2026-11-13T07:00:00.000Z' };
  const history = [{ version: 2, retryCount: 1, gapDays: [5], createdAt: set.createdAt }, { version: 1, retryCount: 0, gapDays: [], createdAt: '2026-11-12T07:00:00.000Z' }];
  assert.equal(contracts.verifySchoolPayRetryPolicyRead({ canManage: true, policy: set, history }).history.length, 2);
  assert.throws(() => contracts.verifySchoolPayRetryPolicyRead({ canManage: true, policy: set, history: [] }), undefined, 'a set policy has history');
  assert.throws(() => contracts.verifySchoolPayRetryPolicyRead({ canManage: true, policy: fallback, history }), undefined, 'the default has none');
  assert.throws(() => contracts.verifySchoolPayRetryPolicyRead({ canManage: true, policy: set, history: [...history].reverse() }), undefined, 'newest first');
  assert.throws(() => contracts.verifySchoolPayRetryPolicyReceipt({ policy: fallback }), undefined, 'a receipt is never the default');
});

test('0759 failed-payments verifier: payer action, retries used and no provider reference', () => {
  const policy = { version: 0, retryCount: 2, gapDays: [3, 4], isDefault: true, createdAt: null };
  const item = (patch = {}, retry = {}) => ({ cycleId: '22222222-2222-4222-8222-222222222222', billingAccountId: PAYER, planId: '33333333-3333-4333-8333-333333333333',
    payerName: 'Test Payer', cycleDate: '2026-11-13', totalMinor: 20000, currency: 'USD', lastAttemptId: '11111111-1111-4111-8111-111111111111', failureClass: 'DECLINED',
    failedAt: '2026-11-13T07:00:00.000Z', retry: { failures: 1, nextRetryOn: '2026-11-16', reason: 'RETRY_SCHEDULED', ...retry }, ...patch });
  const list = (failed, conflicts = []) => ({ canManage: false, platformFee: 'NONE', policy, failed, conflicts });
  assert.equal(contracts.verifySchoolPayFailedPayments(list([item()])).failed[0].retry.nextRetryOn, '2026-11-16');
  assert.equal(contracts.verifySchoolPayFailedPayments(list([item({ failureClass: 'EXPIRED_CARD' }, { nextRetryOn: null, reason: 'PAYER_ACTION_NEEDED' })])).failed.length, 1);
  assert.equal(contracts.verifySchoolPayFailedPayments(list([item({}, { failures: 3, nextRetryOn: null, reason: 'RETRIES_USED' })])).failed.length, 1);
  assert.equal(contracts.verifySchoolPayFailedPayments(list([item({ failureClass: 'EXPIRED_CARD' }, { nextRetryOn: null, reason: 'PROVIDER_REVIEW' })])).failed.length, 1);
  assert.throws(() => contracts.verifySchoolPayFailedPayments(list([item({}, { reason: 'PROVIDER_REVIEW' })])), undefined, 'review has no next day');
  const conflict = { eventType: 'payment_intent.succeeded', reason: 'LATE_SUCCESS', attemptId: '11111111-1111-4111-8111-111111111111', attemptState: 'FAILED', receivedAt: '2026-11-13T08:00:00.000Z' };
  assert.equal(contracts.verifySchoolPayFailedPayments(list([], [conflict])).conflicts[0].reason, 'LATE_SUCCESS');
  for (const bad of [list([item({ failureClass: 'AUTHENTICATION_REQUIRED' })]), list([item({}, { nextRetryOn: null })]), list([item({}, { reason: 'NOT_FAILED', nextRetryOn: null })]),
    list([item({}, { failures: 2, nextRetryOn: null, reason: 'RETRIES_USED' })]), list([item({}, { failures: 3 })]), list([item(), item()]), list([item({ chargeRef: 'pi_1' })]),
    list([item({ totalMinor: 0 })]), list([], [{ ...conflict, accountRef: 'acct_1' }]), list([], [{ ...conflict, attemptState: null }]), { ...list([]), platformFee: 'HON' }]) {
    assert.throws(() => contracts.verifySchoolPayFailedPayments(bad), undefined, JSON.stringify(bad).slice(0, 100));
  }
});

test('0759 API: three routes under human-UI guards; nothing charges', () => {
  const controller = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-autopay.controller.ts'), 'utf8');
  for (const route of [/@Get\('retry-policy'\)/, /@Post\('retry-policy'\)/, /@Get\('autopay\/failed'\)/]) assert.match(controller, route);
  const guards = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-payment-human-ui.guard.ts'), 'utf8');
  for (const command of ['school_pay.retry_policy.read', 'school_pay.retry_policy.set', 'school_pay.autopay.failed.read']) assert.match(guards, new RegExp(`'${command.replaceAll('.', '\\.')}'`));
  const service = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-autopay.service.ts'), 'utf8');
  for (const fn of ['read_school_pay_retry_policy', 'set_school_pay_retry_policy', 'read_school_pay_failed_payments']) assert.match(service, new RegExp(`hon\\.${fn}\\b`));
  assert.doesNotMatch(service, /start_school_pay_charge|SCHOOL_PAYMENT_ADAPTER|application_fee/);
});

// B-TUI-2 piece 5c-2 (0760): the unattended autopay runner, test mode only. No HON fee; off unless an interval is set.
test('0760 runner verifiers: ordered schools, closed work items in reconcile, charge or retry, prepare order', () => {
  const school = n => ({ organizationId: '44444444-4444-4444-8444-444444444444', schoolId: `5555555${n}-5555-4555-8555-555555555555` });
  assert.equal(contracts.verifySchoolPayRunnerSchools({ schools: [school(1), school(2)] }, 50).length, 2);
  assert.equal(contracts.verifySchoolPayRunnerSchools({ schools: [school(3)] }, 50, school(2).schoolId).length, 1);
  for (const [bad, limit, after] of [[{ schools: [school(2), school(1)] }, 50], [{ schools: [school(1), school(1)] }, 50], [{ schools: [school(1)] }, 50, school(2).schoolId],
    [{ schools: [school(1), school(2)] }, 1], [{ schools: [{ ...school(1), extra: 1 }] }, 50], [{ schools: [], more: true }, 50], [{ schools: [{ schoolId: 'x', organizationId: 'y' }] }, 50]]) {
    assert.throws(() => contracts.verifySchoolPayRunnerSchools(bad, limit, after), undefined, JSON.stringify(bad));
  }
  const reconcile = { kind: 'RECONCILE', attemptId: '11111111-1111-4111-8111-111111111111' };
  const charge = { kind: 'CHARGE', cycleId: '22222222-2222-4222-8222-222222222222', providerCode: 'STRIPE_CONNECT' };
  const retry = { kind: 'RETRY', cycleId: '22222222-2222-4222-8222-222222222223', providerCode: 'SQUARE' };
  const prepare = { kind: 'PREPARE', planId: '33333333-3333-4333-8333-333333333333', providerCode: 'STRIPE_CONNECT' };
  const work = items => ({ schoolToday: '2026-11-13', items });
  assert.equal(contracts.verifySchoolPayRunnerWork(work([reconcile, charge, retry, prepare])).items.length, 4);
  assert.equal(contracts.verifySchoolPayRunnerWork(work([])).schoolToday, '2026-11-13');
  for (const bad of [work([prepare, charge]), work([charge, reconcile]), work([charge, charge]), work([{ ...charge, providerCode: 'PAYPAL' }]), work([{ ...charge, kind: 'REFUND' }]),
    work([{ ...reconcile, providerCode: 'SQUARE' }]), work([{ ...prepare, cycleId: charge.cycleId }]), work(Array(51).fill(0).map((_, i) => ({ ...reconcile, attemptId: `11111111-1111-4111-8111-${String(i).padStart(12, '0')}` }))),
    { schoolToday: '13/11/2026', items: [] }, { schoolToday: '2026-11-13', items: [], fee: 0 }, null]) {
    assert.throws(() => contracts.verifySchoolPayRunnerWork(bad), undefined, JSON.stringify(bad)?.slice(0, 100));
  }
  assert.equal(contracts.SCHOOL_PAY_RUNNER_PRINCIPAL_ID, '00000000-0000-4000-8000-000000000345');
  assert.equal(contracts.SCHOOL_PAY_RUNNER_SOURCE, 'AUTOPAY_RUNNER');
});

test('0760 runner wiring: own context, only runner entry points, no route, no fee, no live mode', () => {
  const runner = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-autopay-runner.ts'), 'utf8');
  for (const fn of ['read_school_pay_runner_work', 'read_school_pay_runner_attempt', 'prepare_school_pay_runner_cycle', 'begin_school_pay_runner_charge', 'finish_school_pay_runner_charge']) {
    assert.match(runner, new RegExp(`hon\\.${fn}\\(`));
  }
  assert.match(runner, /principalType: 'INTEGRATION'/); assert.match(runner, /SCHOOL_PAY_RUNNER_PRINCIPAL_ID/);
  assert.doesNotMatch(runner, /@Controller|@Get|@Post|application_fee|LIVE|start_school_pay_charge|hon\.finish_school_pay_charge/);
  const database = fs.readFileSync(path.join(__dirname, '../src/foundation/runtime-database.service.ts'), 'utf8');
  assert.match(database, /hon\.read_school_pay_runner_schools\(\$1::jsonb\)/);
  const module = fs.readFileSync(path.join(__dirname, '../src/app.module.ts'), 'utf8');
  assert.match(module, /SchoolPayAutopayRunner,/); assert.match(module, /SchoolPayAutopayRunnerScheduler,/);
});

test('0760 runner scheduler is off unless a valid interval is set, and runs one pass at a time', async () => {
  const { SchoolPayAutopayRunnerScheduler } = await import(path.join(__dirname, '../dist/school-payments/school-pay-autopay-runner.js'));
  const saved = process.env.HON_SCHOOL_PAY_RUNNER_INTERVAL_SECONDS;
  try {
    for (const value of [undefined, '', '299', '86401', '600.5', 'abc']) {
      if (value === undefined) delete process.env.HON_SCHOOL_PAY_RUNNER_INTERVAL_SECONDS; else process.env.HON_SCHOOL_PAY_RUNNER_INTERVAL_SECONDS = value;
      const scheduler = new SchoolPayAutopayRunnerScheduler({ runOnce: async () => assert.fail('never runs') });
      scheduler.onModuleInit(); assert.equal(scheduler.timer, undefined, String(value)); scheduler.onModuleDestroy();
    }
    process.env.HON_SCHOOL_PAY_RUNNER_INTERVAL_SECONDS = '300';
    let runs = 0; let release;
    const scheduler = new SchoolPayAutopayRunnerScheduler({ runOnce: () => { runs += 1; return new Promise(resolve => { release = resolve; }); } });
    scheduler.onModuleInit(); assert.notEqual(scheduler.timer, undefined);
    const first = scheduler.tick(); await scheduler.tick(); assert.equal(runs, 1, 'a second tick while running does nothing');
    release({ schools: 0, prepared: 0, charged: 0, retried: 0, reconciled: 0, skipped: 0, refused: 0, failed: 0 }); await first;
    scheduler.onModuleDestroy(); assert.equal(scheduler.timer, undefined);
  } finally {
    if (saved === undefined) delete process.env.HON_SCHOOL_PAY_RUNNER_INTERVAL_SECONDS; else process.env.HON_SCHOOL_PAY_RUNNER_INTERVAL_SECONDS = saved;
  }
});

// B-TUI-2 piece 5d-2 (0761): one review list for charges that need a person. Resolving records a decision; nothing charges.
test('0761 charge review verifiers: open then resolved, one open per attempt, no provider reference', () => {
  const review = (patch = {}) => ({ reviewId: '66666666-6666-4666-8666-666666666661', attemptId: '11111111-1111-4111-8111-111111111111',
    cycleId: '22222222-2222-4222-8222-222222222222', billingAccountId: PAYER, payerName: 'Test Payer', cycleDate: '2026-11-13', amountMinor: 20000,
    currency: 'USD', attemptState: 'FAILED', reason: 'LATE_SUCCESS', openedAt: '2026-11-13T08:00:00.000Z', version: 1, resolution: null, note: null, resolvedAt: null, ...patch });
  const done = (patch = {}) => review({ reviewId: '66666666-6666-4666-8666-666666666662', attemptId: '11111111-1111-4111-8111-111111111112', version: 2,
    resolution: 'PAYMENT_KEPT', note: 'Kept at Stripe.', resolvedAt: '2026-11-13T09:00:00.000Z', ...patch });
  const reviews = (open, resolved = []) => ({ canManage: true, platformFee: 'NONE', open, resolved });
  assert.equal(contracts.verifySchoolPayChargeReviews(reviews([review()], [done()])).resolved[0].resolution, 'PAYMENT_KEPT');
  assert.equal(contracts.verifySchoolPayChargeReview(review({ reason: 'INVOICE_CHANGED_AFTER_PAYMENT', attemptState: 'SUCCEEDED' })).reason, 'INVOICE_CHANGED_AFTER_PAYMENT');
  for (const bad of [reviews([review(), review({ reviewId: '66666666-6666-4666-8666-666666666663' })]), reviews([done()]), reviews([], [review()]),
    reviews([review({ note: 'x' })]), reviews([review({ resolution: 'PAYMENT_KEPT' })]), reviews([], [done({ resolvedAt: null })]), reviews([], [done({ resolvedAt: '2026-11-13T07:00:00.000Z' })]),
    reviews([review({ reason: 'INVOICE_CHANGED_AFTER_PAYMENT' })]), reviews([review({ chargeRef: 'pi_1' })]), reviews([review({ reason: 'REFUNDED' })]),
    reviews([review({ openedAt: '2026-11-13T09:00:00.000Z' }), review({ reviewId: '66666666-6666-4666-8666-666666666663', attemptId: '11111111-1111-4111-8111-111111111113' })]),
    reviews([], [done({ note: ' padded' })]), { ...reviews([]), platformFee: 'HON' }, { ...reviews([]), canManage: 'yes' }]) {
    assert.throws(() => contracts.verifySchoolPayChargeReviews(bad), undefined, JSON.stringify(bad).slice(0, 120));
  }
  const expect = { reviewId: '66666666-6666-4666-8666-666666666662', resolution: 'PAYMENT_KEPT' };
  assert.equal(contracts.verifySchoolPayChargeReviewReceipt({ review: done() }, expect).review.version, 2);
  assert.throws(() => contracts.verifySchoolPayChargeReviewReceipt({ review: done({ resolution: 'PAYMENT_RETURNED' }) }, expect), undefined, 'the decision sent');
  assert.throws(() => contracts.verifySchoolPayChargeReviewReceipt({ review: review() }, { ...expect, reviewId: review().reviewId }), undefined, 'a receipt is resolved');
  assert.deepEqual(contracts.validateResolveSchoolPayChargeReviewInput({ expectedVersion: 1, resolution: 'PAYMENT_RETURNED', note: 'Refunded in Stripe.' }),
    { expectedVersion: 1, resolution: 'PAYMENT_RETURNED', note: 'Refunded in Stripe.' });
  for (const bad of [{ expectedVersion: 2, resolution: 'PAYMENT_KEPT' }, { expectedVersion: 1, resolution: 'REFUND' }, { expectedVersion: 1, resolution: 'PAYMENT_KEPT', note: '' },
    { expectedVersion: 1, resolution: 'PAYMENT_KEPT', note: 'x'.repeat(501) }, { expectedVersion: 1, resolution: 'PAYMENT_KEPT', amountMinor: 1 }, { resolution: 'PAYMENT_KEPT' }]) {
    assert.throws(() => contracts.validateResolveSchoolPayChargeReviewInput(bad), undefined, JSON.stringify(bad));
  }
  const policy = { version: 0, retryCount: 2, gapDays: [3, 4], isDefault: true, createdAt: null };
  const failed = { cycleId: '22222222-2222-4222-8222-222222222222', billingAccountId: PAYER, planId: '33333333-3333-4333-8333-333333333333', payerName: 'Test Payer',
    cycleDate: '2026-11-13', totalMinor: 20000, currency: 'USD', lastAttemptId: '11111111-1111-4111-8111-111111111111', failureClass: 'EXPIRED_CARD',
    failedAt: '2026-11-13T07:00:00.000Z', retry: { failures: 1, nextRetryOn: null, reason: 'PAID_AT_PROVIDER' } };
  assert.equal(contracts.verifySchoolPayFailedPayments({ canManage: true, platformFee: 'NONE', policy, failed: [failed], conflicts: [] }).failed[0].retry.reason, 'PAID_AT_PROVIDER');
  assert.throws(() => contracts.verifySchoolPayFailedPayments({ canManage: true, platformFee: 'NONE', policy, failed: [{ ...failed, retry: { ...failed.retry, nextRetryOn: '2026-11-16' } }], conflicts: [] }));
});

test('0761 API: two routes under human-UI guards; resolving records a decision and charges nothing', () => {
  const controller = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-autopay.controller.ts'), 'utf8');
  for (const route of [/@Get\('charge-reviews'\)/, /@Post\('charge-reviews\/:reviewId\/resolve'\)/]) assert.match(controller, route);
  const guards = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-payment-human-ui.guard.ts'), 'utf8');
  for (const command of ['school_pay.charge_review.read', 'school_pay.charge_review.resolve']) assert.match(guards, new RegExp(`'${command.replaceAll('.', '\\.')}'`));
  const service = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-autopay.service.ts'), 'utf8');
  for (const fn of ['read_school_pay_charge_reviews', 'resolve_school_pay_charge_review']) assert.match(service, new RegExp(`hon\\.${fn}\\b`));
  assert.match(service, /SCHOOL_PAY_CHARGE_REVIEW_NOT_FOUND/); assert.match(service, /SCHOOL_PAY_CHARGE_REVIEW_RESOLVED/);
  assert.doesNotMatch(service, /\/v1\/refunds|refunds\.create|start_school_pay_charge|SCHOOL_PAYMENT_ADAPTER|application_fee/);
});

test('0784: live tuition only with the live flag and the live key; never beside test keys, Square sandbox or simulators', async () => {
  const { schoolPaymentAdaptersFromEnvironment, SchoolPayConfigurationError } = await load();
  const { StripeConnectTestAdapter } = await import(path.join(__dirname, '../dist/school-payments/school-payment-sandbox-adapters.js'));
  const LIVE = 'sk_live_' + 'a'.repeat(24), TEST = 'sk_test_' + 'a'.repeat(24);
  const live = schoolPaymentAdaptersFromEnvironment({ HON_SCHOOL_PAY_LIVE_APPROVED: 'true', HON_TUITION_STRIPE_LIVE_SECRET_KEY: LIVE });
  assert.deepEqual([live.get('STRIPE_CONNECT').mode, live.get('STRIPE_CONNECT').readiness(), live.get('SQUARE').readiness()], ['LIVE', 'READY', 'NOT_CONFIGURED']);
  // The live key alone, or the flag off, changes nothing.
  assert.equal(schoolPaymentAdaptersFromEnvironment({ HON_TUITION_STRIPE_LIVE_SECRET_KEY: LIVE }).get('STRIPE_CONNECT').readiness(), 'NOT_CONFIGURED');
  assert.equal(schoolPaymentAdaptersFromEnvironment({ HON_SCHOOL_PAY_LIVE_APPROVED: 'false', HON_TUITION_STRIPE_TEST_SECRET_KEY: TEST }).get('STRIPE_CONNECT').mode, 'TEST');
  for (const env of [{ HON_SCHOOL_PAY_LIVE_APPROVED: 'true' }, { HON_SCHOOL_PAY_LIVE_APPROVED: 'true', HON_TUITION_STRIPE_LIVE_SECRET_KEY: TEST },
    { HON_SCHOOL_PAY_LIVE_APPROVED: 'true', HON_TUITION_STRIPE_LIVE_SECRET_KEY: LIVE, HON_TUITION_STRIPE_TEST_SECRET_KEY: TEST },
    { HON_SCHOOL_PAY_LIVE_APPROVED: 'true', HON_TUITION_STRIPE_LIVE_SECRET_KEY: LIVE, HON_SCHOOL_PAY_SIMULATORS: '1' },
    { HON_SCHOOL_PAY_LIVE_APPROVED: 'yes', HON_TUITION_STRIPE_LIVE_SECRET_KEY: LIVE }])
    assert.throws(() => schoolPaymentAdaptersFromEnvironment(env), SchoolPayConfigurationError);
  // An object of the other mode is refused.
  const http = (livemode) => async () => ({ status: 200, body: { id: 'acct_x1', object: 'account', livemode, charges_enabled: true, payouts_enabled: true } });
  await assert.rejects(new StripeConnectTestAdapter(LIVE, http(false), 'LIVE').retrieveStatus({ accountRef: 'acct_x1' }), e => e.reason === 'LIVE_MODE_REFUSED');
  await assert.rejects(new StripeConnectTestAdapter(TEST, http(true)).retrieveStatus({ accountRef: 'acct_x1' }), e => e.reason === 'LIVE_MODE_REFUSED');
  assert.equal((await new StripeConnectTestAdapter(LIVE, http(true), 'LIVE').retrieveStatus({ accountRef: 'acct_x1' })).chargesEnabled, true);
  assert.throws(() => new StripeConnectTestAdapter(TEST, undefined, 'LIVE'));
});

test('0815: live Square beside live Stripe only with production app keys and the vault; production host only', async () => {
  const { schoolPaymentAdaptersFromEnvironment, SchoolPayConfigurationError } = await load();
  const { SquareAdapter } = await import(path.join(__dirname, '../dist/school-payments/school-payment-sandbox-adapters.js'));
  const { randomBytes } = require('node:crypto');
  const STRIPE = { HON_SCHOOL_PAY_LIVE_APPROVED: 'true', HON_TUITION_STRIPE_LIVE_SECRET_KEY: 'rk_live_' + 'a'.repeat(24) };
  const VAULT = { HON_SCHOOL_PAY_VAULT_KEY: randomBytes(32).toString('base64'), HON_SCHOOL_PAY_VAULT_KEY_ID: 'proof-1' };
  const SQ = { HON_TUITION_SQUARE_LIVE_APP_ID: 'sq0idp-abcdefghijklmnopqrstuv', HON_TUITION_SQUARE_LIVE_APP_SECRET: 'sq0csp-' + 'b'.repeat(43) };
  const both = schoolPaymentAdaptersFromEnvironment({ ...STRIPE, ...SQ, ...VAULT });
  assert.ok(both.get('SQUARE') instanceof SquareAdapter);
  assert.deepEqual([both.get('SQUARE').mode, both.get('SQUARE').readiness(), both.get('STRIPE_CONNECT').mode], ['LIVE', 'READY', 'LIVE']);
  // Not set: Stripe alone, Square off. Live Square keys without the live flag change nothing.
  assert.equal(schoolPaymentAdaptersFromEnvironment({ ...STRIPE, ...VAULT }).get('SQUARE').readiness(), 'NOT_CONFIGURED');
  assert.equal(schoolPaymentAdaptersFromEnvironment({ ...SQ, ...VAULT }).get('SQUARE').readiness(), 'NOT_CONFIGURED');
  for (const env of [{ ...STRIPE, ...VAULT, HON_TUITION_SQUARE_LIVE_APP_ID: SQ.HON_TUITION_SQUARE_LIVE_APP_ID },
    { ...STRIPE, ...SQ },
    { ...STRIPE, ...VAULT, HON_TUITION_SQUARE_LIVE_APP_ID: 'sandbox-sq0idb-abcdefghijklmnopqrstuv', HON_TUITION_SQUARE_LIVE_APP_SECRET: SQ.HON_TUITION_SQUARE_LIVE_APP_SECRET },
    { ...STRIPE, ...SQ, ...VAULT, HON_TUITION_SQUARE_SANDBOX_APP_SECRET: 'sandbox-sq0csb-' + 'c'.repeat(43) }])
    assert.throws(() => schoolPaymentAdaptersFromEnvironment(env), SchoolPayConfigurationError, JSON.stringify(Object.keys(env)));
  assert.throws(() => new SquareAdapter('sandbox-sq0idb-abcdefghijklmnopqrstuv', 'sandbox-sq0csb-' + 'b'.repeat(43), undefined, undefined, 'LIVE'));
  assert.throws(() => new SquareAdapter(SQ.HON_TUITION_SQUARE_LIVE_APP_ID, SQ.HON_TUITION_SQUARE_LIVE_APP_SECRET), e => e.reason === 'LIVE_MODE_REFUSED');
  const calls = [];
  const http = async (r) => { calls.push(r); return r.url.endsWith('/oauth2/token')
    ? { status: 200, body: { merchant_id: 'MLLIVE0001', access_token: 'EAAA' + 'x'.repeat(40), refresh_token: 'EQAA' + 'y'.repeat(40), expires_at: '2027-01-20T00:00:00Z' } }
    : { status: 200, body: { success: true } }; };
  const live = new SquareAdapter(SQ.HON_TUITION_SQUARE_LIVE_APP_ID, SQ.HON_TUITION_SQUARE_LIVE_APP_SECRET, http, () => new Date('2026-12-21T00:00:00Z'), 'LIVE');
  const { onboardingUrl } = await live.beginOnboarding({ connectionId: 'c', accountRef: null, state: 's'.repeat(43), returnUrl: 'https://app.example.test/x' });
  assert.equal(new URL(onboardingUrl).origin, 'https://connect.squareup.com');
  assert.match(new URL(onboardingUrl).searchParams.get('scope'), /ORDERS_WRITE/);
  assert.equal((await live.completeOnboarding({ connectionId: 'c', accountRef: null, authorizationCode: 'sq0cgp-code' })).accountRef, 'MLLIVE0001');
  await live.disconnect({ accountRef: 'MLLIVE0001' });
  for (const call of calls) assert.ok(call.url.startsWith('https://connect.squareup.com/'), call.url);
  // SQ-2 (0816): a live Square connection saves cards and charges them; one-time cards wait for SQ-3, refunds are not built.
  assert.deepEqual(live.manifest, { bankDebit: false, offSessionRecurring: true, oneTimeCard: false, refunds: false, storedCard: true });
  const { narrowSchoolPayCapabilities } = require('@hon/contracts');
  assert.deepEqual(narrowSchoolPayCapabilities(live.manifest, { bankDebit: true, offSessionRecurring: true, oneTimeCard: true, refunds: true, storedCard: true }),
    { bankDebit: false, offSessionRecurring: true, oneTimeCard: false, refunds: false, storedCard: true });
  const sandbox = new SquareAdapter('sandbox-sq0idb-abcdefghijklmnopqrstuv', 'sandbox-sq0csb-' + 'b'.repeat(43));
  assert.equal(sandbox.manifest.storedCard, true);
});
