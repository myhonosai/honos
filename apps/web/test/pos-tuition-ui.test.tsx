import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PosRead, PosSale, PosTuitionBill } from '@hon/contracts';
import { PosError, posApi } from '../src/components/school-pos/http';
import { AssignReceipt, PosTuition, billTitle, tuitionErrorText, tuitionInput } from '../src/components/school-pos/tuition';
import { posTabs } from '../src/components/school-pos/school-pos';
import { PosHistory } from '../src/components/school-pos/views';
import { id } from './account-status-fixtures';

// Gap list item 11 (0803): tuition at the register and assigning a contact to a walk-in receipt.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const school = id(2), person = id(30), invoice = id(40), key = id(77), saleId = id(300);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as PosError; } throw new Error('expected a failure'); };
const bill = (o: Partial<PosTuitionBill> = {}): PosTuitionBill => ({ invoiceId: invoice, billingAccountId: id(41), membershipId: id(42), payerName: 'Pat Lee', status: 'ISSUED', version: 2,
  currency: 'USD', totalMinor: 10000, paidMinor: 4000, balanceMinor: 6000, dueAt: '2026-12-01T08:00:00.000Z', overdue: true, forName: 'Mina Lee', cardPaymentOpen: false, ...o });
const receipt = (o = {}) => ({ paymentId: id(50), receiptNumber: 'POS-20261216-0002', paidAt: '2026-12-16T18:00:00.000Z', localDate: '2026-12-16', invoiceId: invoice,
  customer: { personId: person, name: 'Pat Lee' }, currency: 'USD', amountMinor: 6000, method: 'CHECK', reference: 'Check 1042', voided: false, takenBy: 'Front desk', ...o });
const read: PosRead = { schoolId: school, timezone: 'America/Los_Angeles', today: '2026-12-16', canManage: false, settings: { currency: 'USD', taxRateBps: 0, version: 1 }, items: [],
  todaySales: { count: 0, totalMinor: 0 }, shopify: { state: 'NOT_CONNECTED', shopName: null, items: [], unsent: { waiting: 0, failed: 0 }, madeToOrder: { state: 'NONE', pickup: false, unsent: { waiting: 0, failed: 0 } } } };
const sale = (customer: PosSale['customer']): PosSale => ({ saleId, receiptNumber: 'POS-20261216-0003', soldAt: '2026-12-16T18:05:00.000Z', localDate: '2026-12-16', customer,
  firstItem: 'Water', itemCount: 1, currency: 'USD', totalMinor: 200, refundedMinor: 0, method: 'CASH', status: 'PAID', schoolName: 'Synthetic Dojo', soldBy: 'Front desk',
  lines: [{ lineId: id(301), itemId: null, name: 'Water', sku: null, category: 'QUICK', unitPriceMinor: 200, quantity: 1, lineTotalMinor: 200, taxable: false, stockTracked: false, restockedQuantity: 0, shopifyVariantId: null, madeBy: null }],
  subtotalMinor: 200, discount: null, taxRateBps: 0, taxMinor: 0, reference: null, note: null, refunds: [], shopifyStock: { waiting: 0, done: 0, failed: 0 }, shopifyOrder: null });
const pat = { personId: person, name: 'Pat Lee' };

it('builds a desk payment only for a whole amount up to what is left, never on a bill a card payment holds', () => {
  expect(tuitionInput(school, pat, bill(), '60.00', 'CHECK', ' Check 1042 ', ' ')).toEqual({ ok: true, input: { schoolId: school, personId: person, invoiceId: invoice,
    expectedInvoiceVersion: 2, amountMinor: 6000, currency: 'USD', method: 'CHECK', reference: 'Check 1042', note: null } });
  expect(tuitionInput(school, pat, bill(), '25', 'CASH', '', '')).toMatchObject({ ok: true, input: { amountMinor: 2500 } });
  expect(tuitionInput(school, pat, bill(), '60.01', 'CASH', '', '')).toEqual({ ok: false, reason: 'TOO_MUCH' });
  for (const bad of ['', '0', '-5', '1.234', 'ten']) expect(tuitionInput(school, pat, bill(), bad, 'CASH', '', '')).toEqual({ ok: false, reason: 'AMOUNT' });
  expect(tuitionInput(school, pat, bill({ cardPaymentOpen: true }), '10', 'CASH', '', '')).toEqual({ ok: false, reason: 'HELD' });
  expect(tuitionInput(school, pat, bill({ currency: 'KRW', balanceMinor: 50000 }), '30000', 'CASH', '', '')).toMatchObject({ ok: true, input: { amountMinor: 30000, currency: 'KRW' } });
  expect(billTitle(bill())).toBe("Mina Lee's membership"); expect(billTitle(bill({ forName: null }))).toBe('Bill');
});

it('reads a contact’s bills as a plain GET and refuses an answer for another contact or a paid bill', async () => {
  const f = stub(json({ data: { personId: person, name: 'Pat Lee', bills: [bill()] } }));
  expect((await posApi.tuition(school, person, signal(), () => true)).bills[0]?.forName).toBe('Mina Lee');
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/school/schools/${school}/pos/tuition/${person}`);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  stub(json({ data: { personId: id(31), name: 'Other', bills: [] } }));
  expect((await fails(posApi.tuition(school, person, signal(), () => true))).kind).toBe('UNKNOWN');
  stub(json({ data: { personId: person, name: 'Pat Lee', bills: [bill({ status: 'PAID', paidMinor: 10000, balanceMinor: 0, overdue: false })] } }));
  expect((await fails(posApi.tuition(school, person, signal(), () => true))).kind).toBe('UNKNOWN');
});

it('sends a desk payment with the POS command and key; the receipt must be for exactly that payment', async () => {
  const built = tuitionInput(school, pat, bill(), '60', 'CHECK', 'Check 1042', '');
  if (!built.ok) throw new Error('expected an input');
  const f = stub(json({ data: { payment: receipt(), bill: bill({ status: 'PAID', version: 3, paidMinor: 10000, balanceMinor: 0, overdue: false }), replayed: false } }));
  expect((await posApi.recordTuition(built.input, key, signal(), () => true)).bill.status).toBe('PAID');
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe('/api/v1/school/pos/tuition-payments');
  expect(init.headers).toMatchObject({ 'X-HON-Human-Command': 'school-pos', 'Idempotency-Key': key });
  expect(JSON.parse(init.body as string)).toEqual(built.input);
  stub(json({ data: { payment: receipt({ amountMinor: 5999 }), bill: bill(), replayed: false } }));
  expect((await fails(posApi.recordTuition(built.input, key, signal(), () => true))).kind).toBe('UNKNOWN');
  const g = stub(json({}));
  expect((await fails(posApi.recordTuition({ ...built.input, method: 'BANK_TRANSFER' } as never, key, signal(), () => true))).kind).toBe('INVALID');
  expect(g).not.toHaveBeenCalled();
  stub(json({ code: 'POS_BILL_CHANGED', detail: 'This bill changed since it was shown.', outcome: 'NOT_SUBMITTED' }, 409));
  const changed = await fails(posApi.recordTuition(built.input, key, signal(), () => true));
  expect(changed.kind).toBe('CHANGED'); expect(tuitionErrorText(changed)).toBe('This bill changed since it was shown.');
});

it('says plainly what a refusal means and keeps an unknown outcome for the same request', () => {
  expect(tuitionErrorText(new PosError('DENIED'))).toMatch(/access/);
  expect(tuitionErrorText(new PosError('MISSING'))).toMatch(/no longer this contact/);
  expect(tuitionErrorText(new PosError('UNKNOWN'))).toMatch(/cannot be recorded twice/);
  expect(tuitionErrorText(new Error('x'))).toMatch(/cannot be recorded twice/);
});

it('assigns a contact to a receipt through one closed POST, and only a walk-in receipt offers it', async () => {
  const assigned = sale({ personId: person, name: 'Pat Lee' });
  const f = stub(json({ data: { sale: assigned, replayed: false } }));
  expect((await posApi.assign({ schoolId: school, saleId, personId: person }, key, signal(), () => true)).sale.customer.personId).toBe(person);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe('/api/v1/school/pos/assign');
  expect(JSON.parse(init.body as string)).toEqual({ schoolId: school, saleId, personId: person });
  stub(json({ data: { sale: sale({ personId: id(31), name: 'Someone else' }), replayed: false } }));
  expect((await fails(posApi.assign({ schoolId: school, saleId, personId: person }, key, signal(), () => true))).kind).toBe('UNKNOWN');
  const search = async () => [];
  expect(renderToStaticMarkup(<AssignReceipt read={read} sale={assigned} api={posApi} search={search} onAssigned={() => undefined}/>)).toBe('');
  expect(renderToStaticMarkup(<AssignReceipt read={read} sale={sale({ personId: null, name: 'Jo' })} api={posApi} search={search} onAssigned={() => undefined}/>)).toContain('Assign to a contact');
  const history = renderToStaticMarkup(<PosHistory read={read} range={null} sales={{ state: 'IDLE' }} selected={sale({ personId: null, name: 'Jo' })} outcome={null} locked={false} canRetry={false}
    onRange={() => undefined} onOpen={() => undefined} onClose={() => undefined} onRun={() => undefined} onTryAgain={() => undefined} assign={<span>ASSIGN-SLOT</span>}/>);
  expect(history).toContain('ASSIGN-SLOT');
});

it('opens on finding the contact who pays, with no bills or money shown yet', () => {
  const html = renderToStaticMarkup(<PosTuition read={read} api={posApi} search={async () => []}/>);
  expect(html).toContain('Who is paying?');
  expect(html).toContain('Find the parent or the student');
  expect(html).toContain('Pick a bill to take a payment against it.');
  expect(html).not.toContain('Take $');
});

it('shows the Tuition tab only when the server allows taking tuition (POS plus payment.record)', () => {
  expect(posTabs(false)).toEqual(['REGISTER', 'HISTORY', 'INVENTORY']);
  expect(posTabs(true)).toEqual(['REGISTER', 'TUITION', 'HISTORY', 'INVENTORY']);
});
