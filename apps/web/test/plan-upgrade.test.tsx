import React from 'react';
import { readFileSync } from 'node:fs';
import { randomUUID as K } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAAS_COMMANDS, honOsLaunchScheduleTerms, saasLocationTotalMinor } from '@hon/contracts';
import { prepareCheckoutTerms, readLocationPricing, readScheduleBinding, readSchoolPriceSchedules, subscribe, UpgradeError } from '../src/components/plan-upgrade/http';
import { classifyBinding } from '../src/components/school-subscription/checkout-return';
import { SubscribeToPlan } from '../src/components/school-subscription/subscribe';
import { PLAN_UPGRADE_HREF } from '../src/components/school-shell/plan-features';
// @ts-expect-error synthetic fixture module without types
import { sampleGeneration } from '../../../packages/database/scripts/subscription-generation-fixture.mjs';

const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } });
const fail = (status: number, code: string) => new Response(JSON.stringify({ code }), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.restoreAllMocks());

function chain() {
  const g = sampleGeneration(honOsLaunchScheduleTerms('REGULAR_MONTHLY'));
  const r = g.acceptance.schedule;
  const requirements = { generationId: g.generationId, generationDigest: g.generationDigest, organizationId: g.organizationId, schoolId: g.schoolId,
    acceptanceId: g.acceptance.acceptanceId, acceptanceDigest: g.acceptance.acceptanceDigest, scheduleDigest: r.scheduleDigest, offerId: r.offerId,
    renewalOfferId: r.renewalOfferId, offerSetId: r.offerSetId, offerSetVersion: 1, acceptedOfferDigest: r.acceptedOfferDigest, disclosureVersion: r.disclosureVersion,
    disclosureText: r.disclosureText, termsReference: r.termsReference, refundTerms: r.refundTerms, cancellationTerms: r.cancellationTerms, lockedPriceMinor: 24900,
    currency: 'USD', billingInterval: 'MONTHLY', priceRule: 'LOCKED_WHILE_SUBSCRIBED', periodCountingRule: 'DISTINCT_VERIFIED_PAID_PERIODS',
    automaticCalendarTransition: false, automaticCollectionEnabled: false };
  const binding = { bindingId: K(), bindingKey: K(), generationId: g.generationId, generationDigest: g.generationDigest, organizationId: g.organizationId, schoolId: g.schoolId,
    requirements, provider: 'STRIPE_SIMULATED', mode: 'TEST', status: 'PENDING_PROVIDER_BINDING', statusReason: 'BINDING_REQUESTED', version: 1,
    providerAccountReference: null, providerSubscriptionReference: null, providerScheduleReference: null, requirementsDigest: 'e'.repeat(64), qualifyingPaidPeriodCount: 0,
    unresolvedReconciliation: false, accessDecidedSeparately: true, checkoutAvailable: false, billingEnabled: false, createdAt: '2031-01-01T00:00:00.000Z', boundAt: null, activatedAt: null, terminalAt: null };
  const preview = { organizationId: g.organizationId, schoolId: g.schoolId, schedule: r, acceptanceDigest: g.acceptance.acceptanceDigest, canAcknowledge: true, blockers: [],
    purchaseAvailable: false, paymentAuthorized: false, accessGranted: false, asOf: '2031-01-01T00:00:00.000Z' };
  return { g, binding, preview };
}

describe('plan upgrade (0707): Upgrade -> Subscribe on the 0230 schedule path', () => {
  it('the Upgrade button lands on the Subscribe section', () => {
    expect(PLAN_UPGRADE_HREF).toBe('/staff/subscription#subscribe');
    expect(readFileSync('src/components/school-subscription/subscribe.tsx', 'utf8')).toContain('id="subscribe"');
  });
  it('subscribes with three exact server commands, one key each, and reports the provider-unavailable state', async () => {
    const { g, binding, preview } = chain();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => {
      const p = String(path);
      if (p.endsWith('hon-os-price-acceptances')) return ok({ acceptance: g.acceptance, replayed: false });
      if (p.endsWith('hon-os-subscription-generations')) return ok({ generation: g, replayed: false });
      return ok({ binding, replayed: false });
    });
    const keys = { accept: K(), generation: K(), binding: K() };
    const result = await subscribe(g.schoolId, preview as never, keys);
    expect(result.binding.bindingId).toBe(binding.bindingId);
    expect(result.checkout).toBeNull();
    expect(fetch.mock.calls.map(c => String(c[0]))).toEqual([`/api/v1/schools/${g.schoolId}/hon-os-price-acceptances`,
      `/api/v1/schools/${g.schoolId}/hon-os-subscription-generations`, `/api/v1/schools/${g.schoolId}/hon-os-subscription-schedule-bindings`]);
    const sent = fetch.mock.calls.map(c => c[1] as RequestInit & { headers: Record<string, string> });
    expect(sent.map(i => [i.method, i.headers['X-HON-Human-Command'], i.headers['Idempotency-Key']])).toEqual([
      ['POST', SAAS_COMMANDS.acceptPriceSchedule, keys.accept], ['POST', SAAS_COMMANDS.recordSubscriptionGeneration, keys.generation],
      ['POST', SAAS_COMMANDS.startScheduleBinding, keys.binding]]);
    for (const i of sent) expect(i).toMatchObject({ credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error' });
    expect(JSON.parse(String(sent[0]!.body))).toEqual({ scheduleId: preview.schedule.scheduleId, scheduleDigest: preview.schedule.scheduleDigest,
      acceptanceDigest: preview.acceptanceDigest, confirmation: 'ACCEPT_INITIAL_AND_SCHEDULED_RENEWAL_PRICES' });
    expect(JSON.parse(String(sent[2]!.body))).toEqual({ generationId: g.generationId, generationDigest: g.generationDigest, confirmation: 'BIND_TEST_ONLY_SCHEDULE_NO_COLLECTION' });
    fetch.mockImplementation(async (path) => String(path).endsWith('schedule-bindings') ? fail(503, 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE')
      : String(path).endsWith('generations') ? ok({ generation: g, replayed: true }) : ok({ acceptance: g.acceptance, replayed: true }));
    await expect(subscribe(g.schoolId, preview as never, keys)).rejects.toMatchObject({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', status: 503 });
    fetch.mockImplementation(async () => ok({ acceptance: { ...g.acceptance, schoolId: K() }, replayed: false }));
    await expect(subscribe(g.schoolId, preview as never, keys)).rejects.toBeInstanceOf(UpgradeError);
  });
  it('reads only the exact school schedules and refuses drift', async () => {
    const school = K(), list = { schoolId: school, schedules: [{ offerId: K(), scheduleId: K(), version: 1 }], asOf: '2031-01-01T00:00:00.000Z' };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok(list));
    await expect(readSchoolPriceSchedules(school)).resolves.toEqual(list);
    expect(fetch.mock.calls[0]![0]).toBe(`/api/v1/schools/${school}/hon-os-price-schedules`);
    expect((fetch.mock.calls[0]![1] as RequestInit).method).toBe('GET');
    fetch.mockImplementation(async () => ok({ ...list, schoolId: K() }));
    await expect(readSchoolPriceSchedules(school)).rejects.toBeInstanceOf(UpgradeError);
  });
  it('HQ prepares checkout terms once per published price (expected version 0); a second try is a 409', async () => {
    const { g } = chain(), s = g.acceptance.schedule;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok({ schedule: s, replayed: false }));
    const key = K();
    await expect(prepareCheckoutTerms(s.offerId, 3, key)).resolves.toMatchObject({ scheduleId: s.scheduleId });
    const [path, init] = fetch.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(path).toBe('/api/v1/hq/saas/price-schedules');
    expect([init.headers['X-HON-Human-Command'], init.headers['Idempotency-Key']]).toEqual([SAAS_COMMANDS.recordPriceSchedule, key]);
    expect(JSON.parse(String(init.body))).toMatchObject({ offerId: s.offerId, renewalOfferId: s.offerId, expectedOfferSetRevision: 3, expectedVersion: 0 });
    fetch.mockImplementation(async () => fail(409, 'SAAS_VERSION_CONFLICT'));
    await expect(prepareCheckoutTerms(s.offerId, 3, K())).rejects.toMatchObject({ code: 'SAAS_VERSION_CONFLICT', status: 409, uncertain: false });
  });
  it('while payments are not connected the Subscribe section says so and starts nothing', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const account = { context: { organizationId: K(), schoolId: K() }, plan: { payments: { status: 'DISABLED', mode: null } } } as never;
    const html = renderToStaticMarkup(<SubscribeToPlan account={account} offers={[]}/>);
    expect(html).toContain('data-subscribe-unavailable');
    expect(html).toContain('Subscribing is not available yet');
    expect(html).not.toContain('data-subscribe-confirm');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('B0 P3: Subscribe goes to Stripe Checkout; the return re-reads the binding', () => {
  const stripe = (b: Record<string, unknown>) => ({ ...b, provider: 'STRIPE' });
  it('returns Stripe\'s own page only for a pending STRIPE binding; anything else is refused as unknown', async () => {
    const { g, binding, preview } = chain();
    const keys = { accept: K(), generation: K(), binding: K() };
    let start: unknown = { binding: stripe(binding), replayed: false, checkout: { outcome: 'OPENED', checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_A1#abc' } };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (path) => {
      const p = String(path);
      if (p.endsWith('hon-os-price-acceptances')) return ok({ acceptance: g.acceptance, replayed: false });
      if (p.endsWith('hon-os-subscription-generations')) return ok({ generation: g, replayed: false });
      return ok(start);
    });
    await expect(subscribe(g.schoolId, preview as never, keys)).resolves.toMatchObject({ checkout: { outcome: 'OPENED', checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_A1#abc' } });
    start = { binding: stripe(binding), replayed: true, checkout: { outcome: 'ALREADY_PAID', checkoutUrl: null } };
    await expect(subscribe(g.schoolId, preview as never, keys)).resolves.toMatchObject({ checkout: { outcome: 'ALREADY_PAID' } });
    for (const bad of [
      { binding: stripe(binding), replayed: false, checkout: { outcome: 'OPENED', checkoutUrl: 'https://evil.example/pay' } },
      { binding: stripe(binding), replayed: false, checkout: { outcome: 'OPENED', checkoutUrl: 'https://checkout.simulated.invalid/x' } },
      { binding, replayed: false, checkout: { outcome: 'OPENED', checkoutUrl: 'https://checkout.stripe.com/c/pay/x' } },
      { binding: stripe(binding), replayed: false, checkout: { outcome: 'ALREADY_PAID', checkoutUrl: 'https://checkout.stripe.com/c/pay/x' } },
      { binding: stripe(binding), replayed: false, checkout: { outcome: 'OPENED', checkoutUrl: 'https://checkout.stripe.com/c/pay/x', extra: 1 } },
    ]) { start = bad; await expect(subscribe(g.schoolId, preview as never, keys)).rejects.toMatchObject({ code: 'UNKNOWN', uncertain: true }); }
  });
  it('reads only the school\'s own binding and decides the return state from the server answer', async () => {
    const { g, binding } = chain();
    const view = (over: Record<string, unknown>, access: Record<string, unknown> = { accessActivation: 'NOT_ATTEMPTED', reason: null, paidThrough: null, accessUntil: null }) =>
      ({ ...stripe(binding), ...over, access, welcomeCredit: { creditedMinor: 0, usedMinor: 0, remainingMinor: 0 }, lifetimeSwitch: null });
    const bound = { status: 'BOUND_TEST_ONLY', statusReason: 'BINDING_OBSERVED_TEST_ONLY', version: 2, providerAccountReference: 'cus_A1', providerSubscriptionReference: 'sub_S1', providerScheduleReference: 'sub_sched_C1', boundAt: '2031-01-01T00:00:01.000Z' };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok(view(bound)));
    const v = await readScheduleBinding(g.schoolId, binding.bindingId);
    expect(fetch.mock.calls[0]![0]).toBe(`/api/v1/schools/${g.schoolId}/hon-os-subscription-schedule-bindings/${binding.bindingId}`);
    expect(classifyBinding(v)).toBe('checking');
    expect(classifyBinding(view({ status: 'PENDING_PROVIDER_BINDING' }) as never)).toBe('checking');
    expect(classifyBinding(view({ ...bound, status: 'ACTIVE', statusReason: 'FIRST_PAYMENT_VERIFIED', qualifyingPaidPeriodCount: 1, activatedAt: '2031-01-01T00:00:02.000Z' },
      { accessActivation: 'APPLIED', reason: null, paidThrough: '2031-02-01T00:00:00.000Z', accessUntil: '2031-02-08T00:00:00.000Z' }) as never)).toBe('active');
    expect(classifyBinding(view({ ...bound, status: 'NEEDS_REVIEW', statusReason: 'AMOUNT_MISMATCH' }) as never)).toBe('review');
    expect(classifyBinding(view({ ...bound, status: 'CANCELLED_BEFORE_PAYMENT' }) as never)).toBe('ended');
    fetch.mockImplementation(async () => ok(view({ ...bound, schoolId: K() })));
    await expect(readScheduleBinding(g.schoolId, binding.bindingId)).rejects.toBeInstanceOf(UpgradeError);
  });
  it('the page sends the browser to the returned checkout page and says card details go only to Stripe', () => {
    const src = readFileSync('src/components/school-subscription/subscribe.tsx', 'utf8');
    expect(src).toContain('window.location.assign(started.checkout.checkoutUrl)');
    expect(renderToStaticMarkup(<SubscribeToPlan account={null} offers={null}/>)).toContain('Verifying your school');
    expect(readFileSync('src/app/staff/subscription/page.tsx', 'utf8')).toContain('returnBinding={binding}');
  });
});

describe('0811: a group pays per location and confirms the total it saw', () => {
  const pricing = (schoolId: string, count: number) => ({ schoolId, locationCount: count, extraLocationCount: count - 1, asOf: '2031-01-01T00:00:00.000Z',
    extraLocationPrices: [{ offerKind: 'REGULAR_MONTHLY', priceMinor: 19700 }, { offerKind: 'REGULAR_ANNUAL', priceMinor: 165900 },
      { offerKind: 'FOUNDER_MONTHLY', priceMinor: 15760 }, { offerKind: 'FOUNDER_ANNUAL', priceMinor: 118200 }] });
  it('reads the school\'s own location count and extra-location prices, and refuses another school\'s answer', async () => {
    const school = K();
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok(pricing(school, 3)));
    const p = await readLocationPricing(school);
    expect(fetch.mock.calls[0]![0]).toBe(`/api/v1/schools/${school}/hon-os-subscription-schedule-bindings/location-pricing`);
    expect(saasLocationTotalMinor(p, 'REGULAR_MONTHLY', 24900)).toBe(64300);
    expect(saasLocationTotalMinor(p, 'FOUNDER_MONTHLY', 19920)).toBe(19920 + 2 * 15760);
    expect(saasLocationTotalMinor(p, 'REGULAR_ANNUAL', 209700)).toBe(209700 + 2 * 165900);
    expect(saasLocationTotalMinor(p, 'FOUNDER_LIFETIME', 149400)).toBeNull();
    expect(saasLocationTotalMinor(pricing(school, 1) as never, 'FOUNDER_LIFETIME', 149400)).toBe(149400);
    fetch.mockImplementation(async () => ok(pricing(K(), 3)));
    await expect(readLocationPricing(school)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    fetch.mockImplementation(async () => ok({ ...pricing(school, 3), extraLocationCount: 1 }));
    await expect(readLocationPricing(school)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
  it('sends the confirmed total with the binding start, and a changed location count comes back as its own refusal', async () => {
    const { g, binding, preview } = chain();
    const keys = { accept: K(), generation: K(), binding: K() };
    const bodies: unknown[] = [];
    let refuse = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => {
      const p = String(path);
      if (p.endsWith('hon-os-price-acceptances')) return ok({ acceptance: g.acceptance, replayed: false });
      if (p.endsWith('hon-os-subscription-generations')) return ok({ generation: g, replayed: false });
      bodies.push(JSON.parse(String(init!.body)));
      return refuse ? fail(422, 'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED') : ok({ binding, replayed: false });
    });
    await subscribe(g.schoolId, preview as never, keys, 64300);
    expect(bodies[0]).toMatchObject({ generationId: g.generationId, expectedLockedPriceMinor: 64300 });
    await subscribe(g.schoolId, preview as never, keys);
    expect(Object.hasOwn(bodies[1] as object, 'expectedLockedPriceMinor')).toBe(false);
    refuse = true;
    await expect(subscribe(g.schoolId, preview as never, keys, 64300)).rejects.toMatchObject({ code: 'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED', status: 422, uncertain: false });
  });
  it('the Subscribe page offers a price only once it knows the location count, and sends that total', () => {
    const src = readFileSync('src/components/school-subscription/subscribe.tsx', 'utf8');
    expect(src).toContain('Promise.all([readSchoolPriceSchedules(schoolId), readLocationPricing(schoolId)])');
    expect(src).toContain('totalOf(o) !== null');
    expect(src).toContain('subscribe(schoolId, preview, k, total)');
    expect(src).toContain('data-subscribe-locations');
  });
});
