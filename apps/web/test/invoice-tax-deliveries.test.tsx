import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  simpleInvoiceTax, simpleInvoiceTotals, validateCreateSimpleInvoiceInput, verifyInvoiceDeliveries, verifyInvoiceDeliveryReceipt, verifyInvoiceDetail,
  verifySimpleInvoiceReceipt, type InvoiceDetail,
} from '@hon/contracts';
import { addItemRow, buildCreateInput, emptyForm, formFromDetail, formTotals, formatTaxRate, invoiceMessage, parseTaxRate, updateItemRow } from '../src/components/simple-invoice/simple-invoice-model';
import { readInvoiceDeliveries, recordInvoiceDelivery } from '../src/components/simple-invoice/simple-invoice-http';
import { InvoiceBuilderView, InvoiceDetailView, canRecordPayment } from '../src/components/simple-invoice/simple-invoices';
import { id } from './account-status-fixtures';

// 0789: invoice tax, Duplicate, Record payment and Sent history on the Invoices page.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), scope = { organizationId: org, schoolId: school }, account = id(41), person = id(60), invoiceId = id(40), messageId = id(70);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (...responses: Response[]) => { const f = vi.fn(async () => responses.shift()!); vi.stubGlobal('fetch', f); return f; };
// $129 tuition (taxed) + 2 x $5 fee (not taxed) at 7.75%: tax = round(12900 * 0.0775) = 999.75 -> 1000.
const taxedBody = (invoice: Record<string, unknown> = {}) => ({
  invoice: { invoiceId, billingAccountId: account, membershipId: null, payerName: 'Jordan Rivera', status: 'ISSUED', version: 2, currency: 'USD',
    totalMinor: 14900, paidMinor: 0, balanceMinor: 14900, dueAt: '2026-12-04T07:59:59.000Z', overdue: false, createdAt: '2026-11-19T05:00:00.000Z', ...invoice },
  number: invoiceId.slice(0, 8).toUpperCase(), localToday: '2026-11-18', timezone: 'America/Los_Angeles', canIssue: true,
  items: [{ position: 1, description: 'Monthly tuition', quantity: 1, unitAmountMinor: 12900, amountMinor: 12900, taxable: true },
    { position: 2, description: 'Belt test fee', quantity: 2, unitAmountMinor: 500, amountMinor: 1000 }],
  note: null, billTo: { personId: person, name: 'Jordan Rivera', email: 'jordan@example.test', phone: '555-0100' },
  from: { schoolName: 'Example Dojo', addressLines: [], phone: null, email: null }, howToPay: { inApp: false, otherWays: 'Cash' },
  tax: { label: 'Sales tax', rateBp: 775, taxableMinor: 12900, amountMinor: 1000 } });
const taxed = (invoice: Record<string, unknown> = {}): InvoiceDetail => verifyInvoiceDetail(taxedBody(invoice), invoiceId);

it('computes tax half up on the taxable items only, like the database', () => {
  expect(simpleInvoiceTax(12900, 775)).toBe(1000);
  expect(simpleInvoiceTax(100, 5)).toBe(0);
  expect(simpleInvoiceTax(1000, 5)).toBe(1);
  expect(simpleInvoiceTotals([{ quantity: 1, unitAmountMinor: 12900, taxable: true }, { quantity: 2, unitAmountMinor: 500 }], { rateBp: 775 }))
    .toEqual({ itemsMinor: 13900, taxableMinor: 12900, taxMinor: 1000, totalMinor: 14900 });
  expect(parseTaxRate('7.75')).toBe(775); expect(parseTaxRate('7.75%')).toBe(775); expect(parseTaxRate('50')).toBe(5000);
  expect(parseTaxRate('0')).toBeNull(); expect(parseTaxRate('50.01')).toBeNull(); expect(parseTaxRate('7.755')).toBeNull(); expect(parseTaxRate('abc')).toBeNull();
  expect(formatTaxRate(775)).toBe('7.75%'); expect(formatTaxRate(800)).toBe('8%'); expect(formatTaxRate(750)).toBe('7.5%');
});

it('accepts tax only in the closed shape: a taxable flag needs a tax, and a tax needs a taxed item', () => {
  const base = { billingAccountId: account, dueDate: '2026-12-03', issue: false, items: [{ description: 'Tuition', quantity: 1, unitAmountMinor: 12900 }] };
  expect(() => validateCreateSimpleInvoiceInput({ ...base, items: [{ ...base.items[0], taxable: true }] })).toThrow();
  expect(() => validateCreateSimpleInvoiceInput({ ...base, tax: { label: 'Sales tax', rateBp: 775 } })).toThrow();
  expect(() => validateCreateSimpleInvoiceInput({ ...base, tax: { label: 'Sales tax', rateBp: 5001 }, items: [{ ...base.items[0], taxable: true }] })).toThrow();
  expect(() => validateCreateSimpleInvoiceInput({ ...base, tax: { label: 'Sales tax', rateBp: 775, extra: 1 }, items: [{ ...base.items[0], taxable: true }] })).toThrow();
  expect(validateCreateSimpleInvoiceInput({ ...base, tax: { label: 'Sales tax', rateBp: 775 }, items: [{ ...base.items[0], taxable: true }] }).tax).toEqual({ label: 'Sales tax', rateBp: 775 });
});

it('reads a taxed invoice only when the tax adds up, and an untaxed one exactly as before', () => {
  expect(taxed().tax).toEqual({ label: 'Sales tax', rateBp: 775, taxableMinor: 12900, amountMinor: 1000 });
  expect(taxed().items[0]!.taxable).toBe(true);
  expect(() => verifyInvoiceDetail({ ...taxedBody(), tax: { label: 'Sales tax', rateBp: 775, taxableMinor: 12900, amountMinor: 999 } })).toThrow();
  expect(() => verifyInvoiceDetail({ ...taxedBody(), tax: { label: 'Sales tax', rateBp: 775, taxableMinor: 13900, amountMinor: 1077 } })).toThrow();
  expect(() => verifyInvoiceDetail(taxedBody({ totalMinor: 13900, balanceMinor: 13900 }))).toThrow();
  const { tax: _t, ...noTax } = taxedBody({ totalMinor: 13900, balanceMinor: 13900 });
  expect(() => verifyInvoiceDetail(noTax)).toThrow(); // a taxed item without a tax
  const items = noTax.items.map(({ taxable: _x, ...rest }) => rest);
  expect(verifyInvoiceDetail({ ...noTax, items }).tax).toBeUndefined();
  const input = validateCreateSimpleInvoiceInput({ billingAccountId: account, dueDate: '2026-12-03', issue: true, otherWaysToPay: 'Cash', tax: { label: 'Sales tax', rateBp: 775 },
    items: [{ description: 'Monthly tuition', quantity: 1, unitAmountMinor: 12900, taxable: true }, { description: 'Belt test fee', quantity: 2, unitAmountMinor: 500, taxable: false }] });
  expect(verifySimpleInvoiceReceipt(taxedBody(), input).invoice.totalMinor).toBe(14900);
  expect(() => verifySimpleInvoiceReceipt({ ...taxedBody(), tax: { label: 'VAT', rateBp: 775, taxableMinor: 12900, amountMinor: 1000 } }, input)).toThrow();
});

it('builds a taxed create command from the form, and names the tax problem plainly', () => {
  let f = emptyForm('2026-12-03');
  f = updateItemRow(f, f.items[0]!.rowId, { description: 'Monthly tuition', price: '129' });
  f = addItemRow(f);
  f = updateItemRow(f, f.items[1]!.rowId, { description: 'Belt test fee', quantity: '2', price: '5', taxable: false });
  const plain = buildCreateInput(f, account, 'USD', false);
  expect(plain.ok && plain.input).toEqual({ billingAccountId: account, dueDate: '2026-12-03', issue: false,
    items: [{ description: 'Monthly tuition', quantity: 1, unitAmountMinor: 12900 }, { description: 'Belt test fee', quantity: 2, unitAmountMinor: 500 }] });
  const withTax = { ...f, taxRate: '7.75' };
  expect(formTotals(withTax, 'USD')).toEqual({ itemsMinor: 13900, taxMinor: 1000, totalMinor: 14900, rateBp: 775 });
  const built = buildCreateInput(withTax, account, 'USD', true);
  expect(built.ok && built.input.tax).toEqual({ label: 'Sales tax', rateBp: 775 });
  expect(built.ok && built.input.items.map((i) => i.taxable)).toEqual([true, false]);
  expect(buildCreateInput({ ...f, taxRate: '75' }, account, 'USD', true)).toEqual({ ok: false, problem: 'TAX' });
  expect(buildCreateInput({ ...withTax, taxLabel: ' ' }, account, 'USD', true)).toEqual({ ok: false, problem: 'TAX' });
  const none = updateItemRow(withTax, withTax.items[0]!.rowId, { taxable: false });
  expect(buildCreateInput(none, account, 'USD', true)).toEqual({ ok: false, problem: 'TAX' });
});

it('Duplicate copies items, tax, pay-to and note into a new form with a new due date', () => {
  const f = formFromDetail(taxed(), '2026-12-02');
  expect(f.dueDate).toBe('2026-12-02');
  expect(f.items.map((r) => [r.description, r.quantity, r.price, r.taxable])).toEqual([['Monthly tuition', '1', '129.00', true], ['Belt test fee', '2', '5.00', false]]);
  expect([f.taxLabel, f.taxRate, f.otherWaysToPay, f.note]).toEqual(['Sales tax', '7.75', 'Cash', '']);
  const again = buildCreateInput(f, account, 'USD', true);
  expect(again.ok && again.input.tax).toEqual({ label: 'Sales tax', rateBp: 775 });
  const html = renderToStaticMarkup(<InvoiceBuilderView form={f} payer={{ personId: person, name: 'Jordan Rivera' }} payerQuery="" payerResults={{ state: 'IDLE' }}
    currency="USD" schoolName="Example Dojo" busy={false} problem={null} copiedFrom={taxed().number}/>);
  expect(html).toContain(`A copy of INV-${taxed().number}`);
  expect(html).toContain('Item 1 taxed');
  expect(html).toContain('$10.00'); // the tax shown live
  expect(html).toContain('$149.00');
});

it('shows the subtotal, the tax line and (T) on taxed items on the invoice, and in the email', () => {
  const html = renderToStaticMarkup(<InvoiceDetailView detail={taxed()} send={null} busy={false}/>);
  expect(html).toContain('Subtotal'); expect(html).toContain('Sales tax (7.75%)'); expect(html).toContain('(T)');
  expect(invoiceMessage(taxed(), 'EMAIL', null)).toContain('Sales tax (7.75%): $10.00');
});

it('offers Record payment only on an issued invoice with a balance, and Duplicate on any invoice', () => {
  const props = { send: null, busy: false, onDuplicate: () => {}, onPayStart: () => {} };
  expect(canRecordPayment(taxed())).toBe(true);
  expect(canRecordPayment(taxed({ status: 'DRAFT', version: 1 }))).toBe(false);
  expect(canRecordPayment(taxed({ status: 'PAID', paidMinor: 14900, balanceMinor: 0 }))).toBe(false);
  expect(renderToStaticMarkup(<InvoiceDetailView detail={taxed()} {...props}/>)).toContain('Record payment');
  expect(renderToStaticMarkup(<InvoiceDetailView detail={taxed({ status: 'DRAFT', version: 1 })} {...props}/>)).not.toContain('Record payment');
  expect(renderToStaticMarkup(<InvoiceDetailView detail={taxed({ status: 'DRAFT', version: 1 })} {...props}/>)).toContain('Duplicate');
  const panel = renderToStaticMarkup(<InvoiceDetailView detail={taxed()} {...props}
    pay={{ phase: 'FAILED', fields: { amount: '149.00', method: 'CHECK', receivedOn: '2026-11-18', reference: '1042' }, reason: 'That is more than the balance left to pay.', retry: false }}/>);
  expect(panel).toContain('Record a payment you received'); expect(panel).toContain('That is more than the balance left to pay.');
  expect(panel).toContain('HON does not charge anything');
});

it('shows Sent history in plain words', () => {
  const items = [{ messageId, channel: 'EMAIL' as const, recordedAt: '2026-11-19T18:00:00.000Z', status: 'DELIVERED' as const, failureCode: null },
    { messageId: id(71), channel: 'SMS' as const, recordedAt: '2026-11-19T17:00:00.000Z', status: 'SUPPRESSED' as const, failureCode: 'CONSENT_MISSING' }];
  const html = renderToStaticMarkup(<InvoiceDetailView detail={taxed()} send={null} busy={false} deliveries={{ state: 'READY', items }}/>);
  expect(html).toContain('Sent history'); expect(html).toContain('Email · Nov 19, 2026'); expect(html).toContain('Delivered'); expect(html).toContain('Not sent (no consent or address)');
  expect(renderToStaticMarkup(<InvoiceDetailView detail={taxed()} send={null} busy={false} deliveries={{ state: 'READY', items: [] }}/>)).toContain('Not emailed or texted from this page yet.');
});

it('reads and records deliveries with a plain GET and its own command marker and key, and checks the answers', async () => {
  const delivery = { messageId, channel: 'EMAIL', recordedAt: '2026-11-19T18:00:00.000Z', status: 'QUEUED', failureCode: null };
  const f = stub(json({ data: { invoiceId, deliveries: [delivery] }, meta: {} }), json({ data: { invoiceId, delivery, replayed: false }, meta: {} }, 201),
    json({ data: { invoiceId, delivery: { ...delivery, messageId: id(72) }, replayed: false }, meta: {} }, 201), json({ code: 'INVOICE_DELIVERY_NOT_RECORDABLE' }, 409));
  expect((await readInvoiceDeliveries(scope, invoiceId)).deliveries).toHaveLength(1);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/billing/invoices/${invoiceId}/deliveries`);
  expect(init.method).toBe('GET'); expect((init.headers as Record<string, string>)['Idempotency-Key']).toBeUndefined();
  const key = id(80);
  expect((await recordInvoiceDelivery(scope, invoiceId, messageId, key)).delivery.messageId).toBe(messageId);
  const [, post] = f.mock.calls[1] as unknown as [string, RequestInit];
  expect(post.method).toBe('POST');
  expect(post.headers).toMatchObject({ 'X-HON-Human-Command': 'billing.invoice.delivery.record', 'Idempotency-Key': key });
  expect(JSON.parse(post.body as string)).toEqual({ messageId });
  await expect(recordInvoiceDelivery(scope, invoiceId, messageId, key)).rejects.toMatchObject({ kind: 'UNKNOWN' }); // another message's receipt
  await expect(recordInvoiceDelivery(scope, invoiceId, messageId, key)).rejects.toMatchObject({ kind: 'KEY_REUSED' });
  expect(() => verifyInvoiceDeliveries({ invoiceId: id(99), deliveries: [] }, invoiceId)).toThrow();
  expect(() => verifyInvoiceDeliveryReceipt({ invoiceId, delivery: { ...delivery, status: 'SENT' }, replayed: false }, invoiceId, messageId)).toThrow();
});
