import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SCHOOL_SHELL_NAV, schoolShellActiveRoute } from '../src/components/school-shell/catalog';
import { AutopayError, autopayApi, autopayErrorFor, keepForRetry, money } from '../src/components/autopay/http';
import { autopayBody } from '../src/components/autopay/autopay';
import { AutopayView, discountBody, discountSummary, type AutopayViewProps } from '../src/components/autopay/view';
import { id } from './account-status-fixtures';

// B-TUI-2 pieces 4 + 5a web: staff run autopay (one payer, several students, sibling discount) on the school's own processor. Test mode, no HON fee.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), payerId = id(10), connectionId = id(30), methodId = id(40), planId = id(60), cycleId = id(70), attemptId = id(80), key = id(77);
const scope = { organizationId: org, schoolId: school };
const meta = { requestId: id(5), correlationId: id(5) };
const at = '2026-12-01T10:00:00.000Z';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as AutopayError; } throw new Error('expected a failure'); };
const method = (over: Record<string, unknown> = {}) => ({ methodId, billingAccountId: payerId, connectionId, kind: 'CARD', brand: 'VISA', last4: '4242', expMonth: 12, expYear: 2034,
  status: 'ACTIVE', isDefault: true, consentTextVersion: 'card-on-file-v1', version: 2, createdAt: at, removedAt: null, removeReason: null, ...over });
const plan = (over: Record<string, unknown> = {}) => ({ planId, billingAccountId: payerId, methodId, state: 'ACTIVE', consentTextVersion: 'autopay-v1', version: 3,
  createdAt: at, updatedAt: at, endedAt: null, endReason: null, ...over });
const rule = { version: 2, kind: 'PERCENT', secondValue: 10, laterValue: 15, currency: null, createdAt: at };
const cycle = (over: Record<string, unknown> = {}) => ({ cycleId, billingAccountId: payerId, planId, methodId, cycleDate: '2026-12-06', currency: 'USD', subtotalMinor: 30000,
  discountMinor: 1500, totalMinor: 28500, discountRuleVersion: 2, state: 'READY', createdAt: at,
  lines: [{ membershipId: id(90), scheduleId: id(91), periodAt: at, studentRank: 1, amountMinor: 15000, discountMinor: 0, invoiceId: id(92) },
    { membershipId: id(93), scheduleId: id(94), periodAt: at, studentRank: 2, amountMinor: 15000, discountMinor: 1500, invoiceId: id(95) }], ...over });
const payerRaw = (over: Record<string, unknown> = {}) => ({ billingAccountId: payerId, canManage: true, platformFee: 'NONE', currency: 'USD', schoolToday: '2026-12-06',
  payerName: 'Rivera family', plan: plan(), pastPlans: [], methods: [{ method: method(), autopayUsable: true }], discountRule: rule, preview: null, cycles: [cycle()], ...over });
const attempt = (over: Record<string, unknown> = {}) => ({ attemptId, cycleId, billingAccountId: payerId, planId, methodId, providerCode: 'STRIPE_CONNECT', amountMinor: 28500,
  currency: 'USD', state: 'SUCCEEDED', failureClass: null, platformFee: 'NONE', version: 2, createdAt: at, updatedAt: at, finishedAt: at, ...over });

it('reads a payer, the charges and the sibling discount as plain same-origin GETs, and refuses drift', async () => {
  const f = stub(json({ data: payerRaw(), meta }));
  const read = await autopayApi.payer(scope, payerId, signal(), () => true);
  expect(read.plan?.state).toBe('ACTIVE'); expect(read.cycles[0]?.totalMinor).toBe(28500);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/payments/payers/${payerId}/autopay`);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
  expect(Object.keys(init.headers as object).some((k) => /^x-hon|idempotency/i.test(k))).toBe(false);
  for (const bad of [payerRaw({ platformFee: 'PERCENT' }), payerRaw({ billingAccountId: id(11) }), payerRaw({ extra: 1 }), payerRaw({ cycles: [cycle({ totalMinor: 1 })] })]) {
    stub(json({ data: bad, meta }));
    expect((await fails(autopayApi.payer(scope, payerId, signal(), () => true))).kind).toBe('UNKNOWN');
  }
  const g = stub(json({ data: { billingAccountId: payerId, canManage: true, platformFee: 'NONE', attempts: [attempt()] }, meta }));
  expect((await autopayApi.charges(scope, payerId, signal(), () => true)).attempts).toHaveLength(1);
  expect((g.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/organizations/${org}/schools/${school}/payments/payers/${payerId}/autopay/charges`);
  const h = stub(json({ data: { canManage: true, rule, history: [rule] }, meta }));
  expect((await autopayApi.discount(scope, signal(), () => true)).rule?.secondValue).toBe(10);
  expect((h.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/organizations/${org}/schools/${school}/payments/sibling-discount`);
});

it('sends each command with its own human-command header and key, and verifies the receipt', async () => {
  let f = stub(json({ data: { plan: plan({ version: 1 }) }, meta }));
  await autopayApi.enroll(scope, payerId, { methodId, consentTextVersion: 'autopay-v1' }, key, signal(), () => true);
  const check = (fn: ReturnType<typeof stub>, path: string, command: string, body: unknown) => {
    const [p, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(p).toBe(`/api/v1/organizations/${org}/schools/${school}/payments/${path}`);
    expect(init).toMatchObject({ method: 'POST', headers: { 'X-HON-Human-Command': command, 'Idempotency-Key': key } });
    expect(JSON.parse(String(init.body))).toEqual(body);
  };
  check(f, `payers/${payerId}/autopay`, 'school_pay.autopay.enroll', { methodId, consentTextVersion: 'autopay-v1' });
  f = stub(json({ data: { plan: plan({ state: 'PAUSED', version: 4 }) }, meta }));
  await autopayApi.setState(scope, planId, { expectedVersion: 3, state: 'PAUSED' }, key, signal(), () => true);
  check(f, `autopay/${planId}/state`, 'school_pay.autopay.state', { expectedVersion: 3, state: 'PAUSED' });
  f = stub(json({ data: { cycle: cycle() }, meta }));
  await autopayApi.prepare(scope, planId, { expectedVersion: 3, cycleDate: '2026-12-06' }, key, signal(), () => true);
  check(f, `autopay/${planId}/cycles`, 'school_pay.autopay.cycle', { expectedVersion: 3, cycleDate: '2026-12-06' });
  f = stub(json({ data: { attempt: attempt() }, meta }));
  expect((await autopayApi.charge(scope, cycleId, { totalMinor: 28500, currency: 'USD' }, key, signal(), () => true)).state).toBe('SUCCEEDED');
  check(f, `autopay/cycles/${cycleId}/charge`, 'school_pay.autopay.charge', { totalMinor: 28500, currency: 'USD' });
  f = stub(json({ data: { attempt: attempt() }, meta }));
  await autopayApi.reconcile(scope, attemptId, key, signal(), () => true);
  check(f, `autopay/charges/${attemptId}/reconcile`, 'school_pay.autopay.reconcile', {});
  f = stub(json({ data: { rule: { ...rule, version: 3 } }, meta }));
  await autopayApi.setDiscount(scope, { basedOnVersion: 2, kind: 'PERCENT', secondValue: 10, laterValue: 15 }, key, signal(), () => true);
  check(f, 'sibling-discount', 'school_pay.discount.set', { basedOnVersion: 2, kind: 'PERCENT', secondValue: 10, laterValue: 15 });
  // A receipt for another cycle or a wrong state is refused as unknown.
  stub(json({ data: { attempt: attempt({ cycleId: id(71) }) }, meta }));
  expect((await fails(autopayApi.charge(scope, cycleId, { totalMinor: 28500, currency: 'USD' }, key, signal(), () => true))).kind).toBe('UNKNOWN');
  stub(json({ data: { plan: plan({ state: 'ACTIVE' }) }, meta }));
  expect((await fails(autopayApi.setState(scope, planId, { expectedVersion: 3, state: 'PAUSED' }, key, signal(), () => true))).kind).toBe('UNKNOWN');
  // Bad input never leaves the browser.
  const none = stub(json({}));
  expect((await fails(autopayApi.charge(scope, cycleId, { totalMinor: -1, currency: 'USD' }, key, signal(), () => true))).kind).toBe('INVALID');
  expect((await fails(autopayApi.enroll(scope, payerId, { methodId, consentTextVersion: 'autopay-v1' }, 'not-a-key', signal(), () => true))).kind).toBe('INVALID');
  expect(none).not.toHaveBeenCalled();
});

it('maps refusals to plain outcomes and keeps only unknown or rate-limited requests for Try again', () => {
  expect(autopayErrorFor(403, 'SCHOOL_PAY_AUTOPAY_FORBIDDEN').kind).toBe('DENIED');
  expect(autopayErrorFor(404, 'SCHOOL_PAY_AUTOPAY_NOT_FOUND').kind).toBe('GONE');
  expect(autopayErrorFor(409, 'VERSION_CONFLICT').kind).toBe('CHANGED');
  expect(autopayErrorFor(409, 'SCHOOL_PAY_AUTOPAY_METHOD_UNUSABLE').kind).toBe('METHOD_UNUSABLE');
  expect(autopayErrorFor(422, 'SCHOOL_PAY_AUTOPAY_NOTHING_DUE').kind).toBe('NOTHING_DUE');
  expect(autopayErrorFor(409, 'SCHOOL_PAY_CHARGE_AMOUNT_MISMATCH').kind).toBe('TOTAL_CHANGED');
  expect(autopayErrorFor(409, 'SCHOOL_PAY_CHARGE_EXISTS').kind).toBe('STATE');
  expect(autopayErrorFor(503, 'SCHOOL_PAY_PROVIDER_NOT_CONFIGURED').kind).toBe('NOT_CONFIGURED');
  expect(autopayErrorFor(500, null).kind).toBe('UNKNOWN');
  expect(keepForRetry(new AutopayError('UNKNOWN'))).toBe(true); expect(keepForRetry(new AutopayError('RATE'))).toBe(true);
  expect(keepForRetry(new AutopayError('DENIED'))).toBe(false);
});

it('builds bodies from the last verified read only', async () => {
  const { verifySchoolPayPayerAutopay } = await import('@hon/contracts');
  const read = verifySchoolPayPayerAutopay(payerRaw());
  expect(autopayBody('state', read, { state: 'PAUSED' })).toEqual({ expectedVersion: 3, state: 'PAUSED' });
  expect(() => autopayBody('state', read, { state: 'ACTIVE' })).toThrow();
  expect(autopayBody('charge', read, { cycleId: cycleId.toUpperCase() })).toEqual({ totalMinor: 28500, currency: 'USD' });
  expect(() => autopayBody('charge', read, { cycleId: id(71) })).toThrow();
  expect(() => autopayBody('enroll', read, { methodId })).toThrow(); // already on autopay
  const none = verifySchoolPayPayerAutopay(payerRaw({ plan: null, cycles: [] }));
  expect(autopayBody('enroll', none, { methodId })).toEqual({ methodId, consentTextVersion: 'autopay-v1' });
  expect(() => autopayBody('enroll', none, { methodId: id(41) })).toThrow();
  expect(() => autopayBody('cancel', read, { reason: '   ' })).toThrow();
  expect(autopayBody('cancel', read, { reason: ' moved  away ' })).toEqual({ expectedVersion: 3, reason: 'moved away' });
  const viewer = verifySchoolPayPayerAutopay(payerRaw({ canManage: false }));
  expect(() => autopayBody('state', viewer, { state: 'PAUSED' })).toThrow();
});

it('turns the sibling discount form into minor units and describes the rule', () => {
  expect(discountBody({ kind: 'PERCENT', second: '10', later: '15', currency: 'USD' }, 2)).toEqual({ basedOnVersion: 2, kind: 'PERCENT', secondValue: 10, laterValue: 15 });
  expect(discountBody({ kind: 'FIXED', second: '12.50', later: '20', currency: 'usd' }, 0)).toEqual({ basedOnVersion: 0, kind: 'FIXED', secondValue: 1250, laterValue: 2000, currency: 'USD' });
  expect(discountBody({ kind: 'NONE', second: '', later: '', currency: '' }, 4)).toEqual({ basedOnVersion: 4, kind: 'NONE' });
  expect(() => discountBody({ kind: 'PERCENT', second: '10.5', later: '15', currency: '' }, 2)).toThrow();
  expect(() => discountBody({ kind: 'FIXED', second: 'abc', later: '1', currency: 'USD' }, 2)).toThrow();
  expect(discountSummary(null)).toBe('No sibling discount.');
  expect(discountSummary({ ...rule, kind: 'PERCENT' } as never)).toContain('2nd student 10% off');
  expect(discountSummary({ version: 1, kind: 'FIXED', secondValue: 1250, laterValue: 2000, currency: 'USD', createdAt: at })).toContain('$12.50');
  expect(money(28500, 'USD')).toBe('$285.00');
});

const props = async (over: Partial<AutopayViewProps> = {}): Promise<AutopayViewProps> => {
  const { verifySchoolPayPayerAutopay, verifySchoolPayPayerCharges, verifySchoolPayDiscountRuleRead } = await import('@hon/contracts');
  return {
    waiting: false, concealed: false, hasSchool: true, schoolName: 'Tiger Dojo', payers: { state: 'READY', payers: [{ payerId, label: 'Mia Rivera, Leo Rivera' }] },
    payerId, payer: { state: 'READY', read: verifySchoolPayPayerAutopay(payerRaw()), charges: verifySchoolPayPayerCharges({ billingAccountId: payerId, canManage: true, platformFee: 'NONE', attempts: [attempt({ state: 'FAILED', failureClass: 'DECLINED' })] }) },
    discount: { state: 'READY', read: verifySchoolPayDiscountRuleRead({ canManage: true, rule, history: [rule] }) },
    form: null, outcome: null, locked: false, canRetry: false, ...over,
  };
};

it('shows the plan, the bills with their charges, the sibling discount and plain outcomes', async () => {
  const html = renderToStaticMarkup(<AutopayView {...await props()}/>);
  for (const text of ['Autopay', 'follows your school', 'Sibling discount', '2nd student 10% off', 'Rivera family', 'Visa ending 4242', 'Pause autopay',
    'Cancel autopay', '2026-12-06', '$285.00', 'sibling discount $15.00', 'Failed (card declined)', 'Try the charge again', 'HON takes no fee'])
    expect(html).toContain(text);
  const none = renderToStaticMarkup(<AutopayView {...await props({ form: { kind: 'enroll' } })} payer={{ state: 'READY', read: (await import('@hon/contracts')).verifySchoolPayPayerAutopay(payerRaw({ plan: null, cycles: [] })), charges: null }}/>);
  expect(none).toContain('not on autopay'); expect(none).toContain('I allow Tiger Dojo to charge my saved payment method automatically'); expect(none).toContain('data-testid="autopay-consent"');
  const charging = renderToStaticMarkup(<AutopayView {...await props({ form: { kind: 'charge', cycleId } })}/>);
  expect(charging).toContain('Charge $285.00 to the saved payment method now?');
  const viewer = renderToStaticMarkup(<AutopayView {...await props()} payer={{ state: 'READY', read: (await import('@hon/contracts')).verifySchoolPayPayerAutopay(payerRaw({ canManage: false })), charges: null }}/>);
  expect(viewer).not.toContain('Pause autopay'); expect(viewer).not.toContain('Charge now');
  expect(renderToStaticMarkup(<AutopayView {...await props({ outcome: { kind: 'UNKNOWN', action: 'charge' }, canRetry: true })}/>)).toContain('Try again');
  expect(renderToStaticMarkup(<AutopayView {...await props({ outcome: { kind: 'DONE', action: 'charge', charge: (await import('@hon/contracts')).verifySchoolPayChargeAttempt(attempt()) } })}/>)).toContain('Charge: Paid');
  const hidden = renderToStaticMarkup(<AutopayView {...await props({ concealed: true })}/>);
  expect(hidden).not.toContain('Rivera'); expect(hidden).toContain('Hidden while');
});

it('is a protected dynamic noindex page in the settings menu and the route manifest, with nothing kept in storage', () => {
  const page = readFileSync('src/app/staff/billing/autopay/page.tsx', 'utf8');
  expect(page).toContain("export const dynamic = 'force-dynamic'"); expect(page).toContain('requireVerifiedWebSession'); expect(page).toContain('index: false');
  expect(page).not.toMatch(/searchParams|organizationId|schoolId|fetch\(/);
  expect(schoolShellActiveRoute('/staff/billing/autopay')?.href).toBe('/staff/billing/autopay');
  expect(SCHOOL_SHELL_NAV.find((n) => n.key === 'settings')?.routes.some((r) => r.href === '/staff/billing/autopay')).toBe(true);
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8'));
  expect(manifest.routes.filter((r: { path: string }) => r.path === '/staff/billing/autopay')).toEqual([{ path: '/staff/billing/autopay', title: 'HON | Autopay' }]);
  const source = ['autopay.tsx', 'http.ts', 'view.tsx'].map((f) => readFileSync(`src/components/autopay/${f}`, 'utf8')).join('\n');
  expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|dangerouslySetInnerHTML/);
});
