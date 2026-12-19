/**
 * 0803 Point of Sale: tuition taken at the register and a contact assigned to a walk-in receipt. Each tuition payment is
 * an ordinary 0240 payment record against one open bill, with a POS receipt number; HON moves no money.
 */
import { accountClosed, accountUuid } from './school-owner-invitations.js';
import { POS_METHODS, validatePosSale, type PosMethod, type PosSale } from './pos.js';
import { verifyInvoiceBalance, type InvoiceBalance } from './tuition-payments.js';

function fail(response: boolean): never { throw new Error(response ? 'POS_RESPONSE_INVALID' : 'POS_INPUT_INVALID'); }
function closed(v: unknown, keys: readonly string[], response: boolean): Record<string, unknown> { try { return accountClosed(v, keys); } catch { fail(response); } }
function id(v: unknown, response: boolean): string { try { return accountUuid(v).toLowerCase(); } catch { fail(response); } }
function int(v: unknown, lo: number, hi: number, response: boolean): number { if (!Number.isInteger(v) || (v as number) < lo || (v as number) > hi) fail(response); return v as number; }
function bool(v: unknown, response: boolean): boolean { if (typeof v !== 'boolean') fail(response); return v; }
function text(v: unknown, max: number, response: boolean): string {
  // eslint-disable-next-line no-control-regex
  if (typeof v !== 'string' || v.length < 1 || v.length > max || v.trim() !== v || /[\x01-\x1f\x7f]/.test(v)) fail(response);
  return v;
}
function maybeText(v: unknown, max: number, response: boolean): string | null { return v === null ? null : text(v, max, response); }
function currency(v: unknown, response: boolean): string { if (typeof v !== 'string' || !/^[A-Z]{3}$/.test(v)) fail(response); return v; }
function method(v: unknown, response: boolean): PosMethod { if (!(POS_METHODS as readonly unknown[]).includes(v)) fail(response); return v as PosMethod; }
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
function date(v: unknown): string { if (typeof v !== 'string' || !DATE.test(v)) fail(true); return v; }
function iso(v: unknown): string { if (typeof v !== 'string' || !ISO.test(v)) fail(true); return v; }
/** A display name may be empty after trimming (a contact with only blanks); the database caps it at 120. */
function name(v: unknown): string | null { if (v === null) return null; if (typeof v !== 'string' || v.length > 120) fail(true); return v; }

// ---- Inputs (closed; the database checks every field again) ----

export interface PosTuitionPaymentInput {
  schoolId: string; personId: string; invoiceId: string; expectedInvoiceVersion: number; amountMinor: number; currency: string;
  method: PosMethod; reference: string | null; note: string | null;
}
export function validatePosTuitionPaymentInput(v: unknown): PosTuitionPaymentInput {
  const o = closed(v, ['schoolId', 'personId', 'invoiceId', 'expectedInvoiceVersion', 'amountMinor', 'currency', 'method', 'reference', 'note'], false);
  return Object.freeze({ schoolId: id(o.schoolId, false), personId: id(o.personId, false), invoiceId: id(o.invoiceId, false),
    expectedInvoiceVersion: int(o.expectedInvoiceVersion, 1, 999_999_999, false), amountMinor: int(o.amountMinor, 1, 100_000_000, false),
    currency: currency(o.currency, false), method: method(o.method, false), reference: maybeText(o.reference, 120, false), note: maybeText(o.note, 500, false) });
}

export interface PosAssignSaleInput { schoolId: string; saleId: string; personId: string }
export function validatePosAssignSaleInput(v: unknown): PosAssignSaleInput {
  const o = closed(v, ['schoolId', 'saleId', 'personId'], false);
  return Object.freeze({ schoolId: id(o.schoolId, false), saleId: id(o.saleId, false), personId: id(o.personId, false) });
}

// ---- Responses ----

/** One open bill at the register: the 0240 balance, who the membership is for, and whether a card payment holds it. */
export interface PosTuitionBill extends InvoiceBalance { forName: string | null; cardPaymentOpen: boolean }
function bill(v: unknown): PosTuitionBill {
  const o = closed(v, ['invoiceId', 'billingAccountId', 'membershipId', 'payerName', 'status', 'version', 'currency', 'totalMinor', 'paidMinor',
    'balanceMinor', 'dueAt', 'overdue', 'forName', 'cardPaymentOpen'], true);
  const { forName, cardPaymentOpen, ...balance } = o;
  let b: InvoiceBalance;
  try { b = verifyInvoiceBalance(balance); } catch { fail(true); }
  return Object.freeze({ ...b, forName: name(forName), cardPaymentOpen: bool(cardPaymentOpen, true) });
}

export interface PosTuitionDue { personId: string; name: string | null; bills: PosTuitionBill[] }
export function validatePosTuitionDue(v: unknown, personId?: string): PosTuitionDue {
  const o = closed(v, ['personId', 'name', 'bills'], true);
  if (!Array.isArray(o.bills) || o.bills.length > 50) fail(true);
  const out = { personId: id(o.personId, true), name: name(o.name), bills: o.bills.map(bill) };
  if (personId && out.personId !== personId.toLowerCase()) fail(true);
  if (out.bills.some(b => b.status !== 'ISSUED' || b.balanceMinor < 1)) fail(true);
  return Object.freeze(out);
}

export interface PosTuitionPayment {
  paymentId: string; receiptNumber: string; paidAt: string; localDate: string; invoiceId: string;
  customer: { personId: string; name: string | null }; currency: string; amountMinor: number; method: PosMethod; reference: string | null;
  /** The 0240 payment record was voided in Billing after the receipt was printed. */
  voided: boolean; takenBy: string | null;
}
function payment(v: unknown): PosTuitionPayment {
  const o = closed(v, ['paymentId', 'receiptNumber', 'paidAt', 'localDate', 'invoiceId', 'customer', 'currency', 'amountMinor', 'method', 'reference', 'voided', 'takenBy'], true);
  const c = closed(o.customer, ['personId', 'name'], true);
  if (typeof o.receiptNumber !== 'string' || !/^POS-\d{8}-\d{4,9}$/.test(o.receiptNumber)) fail(true);
  return Object.freeze({ paymentId: id(o.paymentId, true), receiptNumber: o.receiptNumber, paidAt: iso(o.paidAt), localDate: date(o.localDate),
    invoiceId: id(o.invoiceId, true), customer: { personId: id(c.personId, true), name: name(c.name) }, currency: currency(o.currency, true),
    amountMinor: int(o.amountMinor, 1, 100_000_000, true), method: method(o.method, true), reference: maybeText(o.reference, 120, true),
    voided: bool(o.voided, true), takenBy: name(o.takenBy) });
}

export interface PosTuitionPaymentResult { payment: PosTuitionPayment; bill: PosTuitionBill; replayed: boolean }
export function validatePosTuitionPaymentResult(v: unknown, input?: PosTuitionPaymentInput): PosTuitionPaymentResult {
  const o = closed(v, ['payment', 'bill', 'replayed'], true);
  const out = { payment: payment(o.payment), bill: bill(o.bill), replayed: bool(o.replayed, true) };
  if (out.payment.invoiceId !== out.bill.invoiceId || out.payment.currency !== out.bill.currency) fail(true);
  if (input && (out.payment.invoiceId !== input.invoiceId || out.payment.customer.personId !== input.personId
    || out.payment.amountMinor !== input.amountMinor || out.payment.method !== input.method)) fail(true);
  return Object.freeze(out);
}

export interface PosTuitionPayments { from: string; to: string; payments: PosTuitionPayment[] }
export function validatePosTuitionPayments(v: unknown): PosTuitionPayments {
  const o = closed(v, ['from', 'to', 'payments'], true);
  if (!Array.isArray(o.payments) || o.payments.length > 500) fail(true);
  return Object.freeze({ from: date(o.from), to: date(o.to), payments: o.payments.map(payment) });
}

export interface PosAssignSaleResult { sale: PosSale; replayed: boolean }
export function validatePosAssignSaleResult(v: unknown, input?: PosAssignSaleInput): PosAssignSaleResult {
  const o = closed(v, ['sale', 'replayed'], true);
  const out = { sale: validatePosSale(o.sale), replayed: bool(o.replayed, true) };
  if (input && (out.sale.saleId !== input.saleId || out.sale.customer.personId !== input.personId)) fail(true);
  return Object.freeze(out);
}
