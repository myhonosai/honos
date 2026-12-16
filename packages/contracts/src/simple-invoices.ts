/**
 * SI1 (0558): the simple staff invoice. Staff pick who pays, list items with prices, and the total is their sum. The
 * invoice shows who it is from, how to pay, and can be printed, emailed or texted (through the existing message
 * commands). Creating an invoice moves no money.
 */
import { verifyListedInvoice, type ListedInvoice } from './tuition-payments.js';

export const SIMPLE_INVOICE_MAX_ITEMS = 30;
export const SIMPLE_INVOICE_MAX_QUANTITY = 1000;
export const SIMPLE_INVOICE_MAX_UNIT_MINOR = 100_000_000;
export const SIMPLE_INVOICE_MAX_TOTAL_MINOR = 2_147_483_647;
/** 0789: the highest tax rate, in basis points (5000 = 50%). */
export const SIMPLE_INVOICE_MAX_TAX_BP = 5000;

/** 0789: taxable marks an item the tax applies to; it is only accepted when the invoice has a tax. */
export interface SimpleInvoiceItemInput { description: string; quantity: number; unitAmountMinor: number; taxable?: boolean }
/** 0789: one tax line, e.g. { label: 'Sales tax', rateBp: 775 } for 7.75%. */
export interface SimpleInvoiceTaxInput { label: string; rateBp: number }
export interface CreateSimpleInvoiceInput {
  billingAccountId: string; dueDate: string; items: SimpleInvoiceItemInput[]; issue: boolean;
  payToPhone?: string; payToEmail?: string; otherWaysToPay?: string; note?: string; tax?: SimpleInvoiceTaxInput;
}
export interface InvoiceDetailItem { position: number; description: string; quantity: number; unitAmountMinor: number; amountMinor: number; taxable?: true }
/** 0789: the tax of an invoice: the rate on the sum of its taxable items, rounded half up to the minor unit. */
export interface InvoiceDetailTax { label: string; rateBp: number; taxableMinor: number; amountMinor: number }
export interface InvoiceDetail {
  invoice: ListedInvoice;
  /** A short reference people can read out: the first eight characters of the invoice id, upper case. */
  number: string;
  localToday: string; timezone: string; canIssue: boolean;
  /** Empty for invoices made before 0558 (one amount, no items). */
  items: InvoiceDetailItem[];
  note: string | null;
  billTo: { personId: string | null; name: string | null; email: string | null; phone: string | null };
  from: { schoolName: string; addressLines: string[]; phone: string | null; email: string | null };
  howToPay: { inApp: boolean; otherWays: string | null };
  /** 0789: present only when the invoice has tax. */
  tax?: InvoiceDetailTax;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{1,63}$/;
const PHONE = /^[0-9+()\-. ]{3,40}$/;

function invalid(): never { throw new Error('Invalid simple invoice data.'); }
function record(value: unknown, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => !keys.includes(key) && !optional.includes(key)) || keys.some(key => !(key in row))) invalid();
  return row;
}
function uuid(value: unknown): string { if (typeof value !== 'string' || !UUID.test(value)) invalid(); return value; }
function int(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > maximum) invalid();
  return value;
}
function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > maximum || value.trim() !== value || CONTROL.test(value)) invalid();
  return value;
}
/** Free text that may span lines (note, other ways to pay): only tab and newline are allowed among control characters. */
function prose(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > maximum || value.trim() !== value
    || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) invalid();
  return value;
}
function date(value: unknown): string {
  if (typeof value !== 'string' || !DATE.test(value)) invalid();
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) invalid();
  return value;
}
function bool(value: unknown): boolean { if (typeof value !== 'boolean') invalid(); return value; }
function nullable<T>(value: unknown, read: (value: unknown) => T): T | null { return value === null ? null : read(value); }
function email(value: unknown): string { const v = text(value, 200); if (!EMAIL.test(v)) invalid(); return v; }
function phone(value: unknown): string { const v = text(value, 40); if (!PHONE.test(v) || !/[0-9]/.test(v)) invalid(); return v; }

/** Local and server rules for the create command (the database checks the same again). */
export function validateCreateSimpleInvoiceInput(value: unknown): CreateSimpleInvoiceInput {
  const row = record(value, ['billingAccountId', 'dueDate', 'items', 'issue'], ['payToPhone', 'payToEmail', 'otherWaysToPay', 'note', 'tax']);
  if (!Array.isArray(row.items) || row.items.length < 1 || row.items.length > SIMPLE_INVOICE_MAX_ITEMS) invalid();
  let tax: SimpleInvoiceTaxInput | undefined;
  if ('tax' in row) {
    const t = record(row.tax, ['label', 'rateBp']);
    tax = { label: text(t.label, 40), rateBp: int(t.rateBp, 1, SIMPLE_INVOICE_MAX_TAX_BP) };
  }
  const items = row.items.map(entry => {
    const item = record(entry, ['description', 'quantity', 'unitAmountMinor'], ['taxable']);
    const parsed: SimpleInvoiceItemInput = { description: text(item.description, 200), quantity: int(item.quantity, 1, SIMPLE_INVOICE_MAX_QUANTITY),
      unitAmountMinor: int(item.unitAmountMinor, 0, SIMPLE_INVOICE_MAX_UNIT_MINOR) };
    if ('taxable' in item) { if (!tax) invalid(); parsed.taxable = bool(item.taxable); }
    return parsed;
  });
  const totals = simpleInvoiceTotals(items, tax ?? null);
  if (!totals || totals.totalMinor < 1 || (tax && totals.taxableMinor < 1)) invalid();
  const input: CreateSimpleInvoiceInput = { billingAccountId: uuid(row.billingAccountId).toLowerCase(), dueDate: date(row.dueDate), items, issue: bool(row.issue) };
  if ('payToPhone' in row) input.payToPhone = phone(row.payToPhone);
  if ('payToEmail' in row) input.payToEmail = email(row.payToEmail);
  if ('otherWaysToPay' in row) input.otherWaysToPay = prose(row.otherWaysToPay, 500);
  if ('note' in row) input.note = prose(row.note, 1000);
  if (tax) input.tax = tax;
  return input;
}

/** 0789: the tax on a taxable amount, rounded half up to the minor unit (the database computes the same). */
export function simpleInvoiceTax(taxableMinor: number, rateBp: number): number {
  return Math.floor((taxableMinor * rateBp + 5000) / 10000);
}
/** 0789: the item sum, the taxable part, the tax and the total the server will store, or null when out of range. */
export function simpleInvoiceTotals(items: readonly Pick<SimpleInvoiceItemInput, 'quantity' | 'unitAmountMinor' | 'taxable'>[], tax: Pick<SimpleInvoiceTaxInput, 'rateBp'> | null):
  { itemsMinor: number; taxableMinor: number; taxMinor: number; totalMinor: number } | null {
  const itemsMinor = simpleInvoiceTotal(items);
  if (itemsMinor === null) return null;
  const taxableMinor = tax ? items.reduce((sum, item) => sum + (item.taxable ? item.quantity * item.unitAmountMinor : 0), 0) : 0;
  const taxMinor = tax ? simpleInvoiceTax(taxableMinor, tax.rateBp) : 0;
  const totalMinor = itemsMinor + taxMinor;
  return totalMinor > SIMPLE_INVOICE_MAX_TOTAL_MINOR ? null : { itemsMinor, taxableMinor, taxMinor, totalMinor };
}

/** The total the server will store for these items (sum of quantity x price), or null when out of range. */
export function simpleInvoiceTotal(items: readonly Pick<SimpleInvoiceItemInput, 'quantity' | 'unitAmountMinor'>[]): number | null {
  let total = 0;
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || !Number.isInteger(item.unitAmountMinor) || item.quantity < 1 || item.unitAmountMinor < 0) return null;
    total += item.quantity * item.unitAmountMinor;
  }
  return total > SIMPLE_INVOICE_MAX_TOTAL_MINOR ? null : total;
}

export function verifyInvoiceDetail(value: unknown, invoiceId?: string): InvoiceDetail {
  const row = record(value, ['invoice', 'number', 'localToday', 'timezone', 'canIssue', 'items', 'note', 'billTo', 'from', 'howToPay'], ['tax']);
  const invoice = verifyListedInvoice(row.invoice);
  if (invoiceId !== undefined && invoice.invoiceId.toLowerCase() !== invoiceId.toLowerCase()) invalid();
  if (!Array.isArray(row.items) || row.items.length > SIMPLE_INVOICE_MAX_ITEMS) invalid();
  const items = row.items.map((entry, n) => {
    const item = record(entry, ['position', 'description', 'quantity', 'unitAmountMinor', 'amountMinor'], ['taxable']);
    const parsed: InvoiceDetailItem = { position: int(item.position, 1, SIMPLE_INVOICE_MAX_ITEMS), description: text(item.description, 200),
      quantity: int(item.quantity, 1, SIMPLE_INVOICE_MAX_QUANTITY), unitAmountMinor: int(item.unitAmountMinor, 0, SIMPLE_INVOICE_MAX_UNIT_MINOR),
      amountMinor: int(item.amountMinor, 0, SIMPLE_INVOICE_MAX_TOTAL_MINOR) };
    if (parsed.position !== n + 1 || parsed.amountMinor !== parsed.quantity * parsed.unitAmountMinor) invalid();
    if ('taxable' in item) { if (item.taxable !== true) invalid(); parsed.taxable = true; }
    return parsed;
  });
  let tax: InvoiceDetailTax | undefined;
  if ('tax' in row) {
    const t = record(row.tax, ['label', 'rateBp', 'taxableMinor', 'amountMinor']);
    tax = { label: text(t.label, 40), rateBp: int(t.rateBp, 1, SIMPLE_INVOICE_MAX_TAX_BP), taxableMinor: int(t.taxableMinor, 1, SIMPLE_INVOICE_MAX_TOTAL_MINOR),
      amountMinor: int(t.amountMinor, 0, SIMPLE_INVOICE_MAX_TOTAL_MINOR) };
    if (tax.amountMinor !== simpleInvoiceTax(tax.taxableMinor, tax.rateBp)) invalid();
    if (items.length > 0 && items.reduce((sum, item) => sum + (item.taxable ? item.amountMinor : 0), 0) !== tax.taxableMinor) invalid();
  } else if (items.some(item => item.taxable)) invalid();
  if (items.length > 0 && items.reduce((sum, item) => sum + item.amountMinor, 0) + (tax?.amountMinor ?? 0) !== invoice.totalMinor) invalid();
  const number = text(row.number, 8);
  if (!/^[0-9A-F]{8}$/.test(number) || number !== invoice.invoiceId.slice(0, 8).toUpperCase()) invalid();
  const billTo = record(row.billTo, ['personId', 'name', 'email', 'phone']);
  const from = record(row.from, ['schoolName', 'addressLines', 'phone', 'email']);
  if (!Array.isArray(from.addressLines) || from.addressLines.length > 4) invalid();
  const howToPay = record(row.howToPay, ['inApp', 'otherWays']);
  return {
    invoice, number, localToday: date(row.localToday), timezone: text(row.timezone, 100), canIssue: bool(row.canIssue), items,
    note: nullable(row.note, v => prose(v, 1000)),
    billTo: { personId: nullable(billTo.personId, uuid), name: nullable(billTo.name, v => text(v, 200)),
      email: nullable(billTo.email, v => text(v, 320)), phone: nullable(billTo.phone, v => text(v, 40)) },
    from: { schoolName: text(from.schoolName, 200), addressLines: from.addressLines.map(line => text(line, 300)),
      phone: nullable(from.phone, phone), email: nullable(from.email, email) },
    howToPay: { inApp: bool(howToPay.inApp), otherWays: nullable(howToPay.otherWays, v => prose(v, 500)) },
    ...(tax ? { tax } : {}),
  };
}

/** The create answer: the new invoice, exactly as asked (DRAFT, or ISSUED when issue was asked). */
export function verifySimpleInvoiceReceipt(value: unknown, input: CreateSimpleInvoiceInput): InvoiceDetail {
  const detail = verifyInvoiceDetail(value);
  const expected = simpleInvoiceTotals(input.items, input.tax ?? null);
  if (detail.invoice.status !== (input.issue ? 'ISSUED' : 'DRAFT') || detail.invoice.version !== (input.issue ? 2 : 1)
    || detail.invoice.billingAccountId.toLowerCase() !== input.billingAccountId.toLowerCase()
    || !expected || detail.invoice.totalMinor !== expected.totalMinor || detail.invoice.paidMinor !== 0 || detail.items.length !== input.items.length
    || detail.items.some((item, n) => item.description !== input.items[n]!.description || item.quantity !== input.items[n]!.quantity
      || item.unitAmountMinor !== input.items[n]!.unitAmountMinor || (item.taxable === true) !== (input.items[n]!.taxable === true))
    || (input.tax ? !detail.tax || detail.tax.label !== input.tax.label || detail.tax.rateBp !== input.tax.rateBp
      || detail.tax.taxableMinor !== expected.taxableMinor || detail.tax.amountMinor !== expected.taxMinor : detail.tax !== undefined)
    || detail.note !== (input.note ?? null) || detail.howToPay.otherWays !== (input.otherWaysToPay ?? null)
    || detail.from.phone !== (input.payToPhone ?? null) || detail.from.email !== (input.payToEmail ?? null)) invalid();
  return detail;
}

/** 0789: delivery history. A message's state: the 0243 delivery status, else QUEUED or CANCELLED (0424 rules). */
export const INVOICE_DELIVERY_STATUSES = ['DRAFT', 'QUEUED', 'CANCELLED', 'PENDING', 'SENDING', 'ACCEPTED', 'DELIVERED', 'BOUNCED', 'FAILED', 'SUPPRESSED', 'UNKNOWN'] as const;
export type InvoiceDeliveryStatus = (typeof INVOICE_DELIVERY_STATUSES)[number];
export const INVOICE_DELIVERY_FAILURES = ['CONSENT_MISSING', 'ADDRESS_MISSING', 'LEASE_EXPIRED', 'PROVIDER_UNKNOWN', 'PROVIDER_REJECTED',
  'INVALID_ADDRESS', 'RETRIES_EXHAUSTED', 'BOUNCED', 'DROPPED', 'UNDELIVERED', 'PROVIDER_FAILED'] as const;
export interface InvoiceDelivery { messageId: string; channel: 'EMAIL' | 'SMS'; recordedAt: string; status: InvoiceDeliveryStatus; failureCode: string | null }
export interface InvoiceDeliveries { invoiceId: string; deliveries: InvoiceDelivery[] }
export interface RecordInvoiceDeliveryInput { messageId: string }
export interface InvoiceDeliveryReceipt { invoiceId: string; delivery: InvoiceDelivery; replayed: boolean }
export const INVOICE_DELIVERY_COMMAND = 'billing.invoice.delivery.record';

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function verifyDelivery(value: unknown): InvoiceDelivery {
  const row = record(value, ['messageId', 'channel', 'recordedAt', 'status', 'failureCode']);
  if (row.channel !== 'EMAIL' && row.channel !== 'SMS') invalid();
  if (typeof row.recordedAt !== 'string' || !INSTANT.test(row.recordedAt) || Number.isNaN(Date.parse(row.recordedAt))) invalid();
  if (!INVOICE_DELIVERY_STATUSES.includes(row.status as InvoiceDeliveryStatus)) invalid();
  if (row.failureCode !== null && !INVOICE_DELIVERY_FAILURES.includes(row.failureCode as (typeof INVOICE_DELIVERY_FAILURES)[number])) invalid();
  return { messageId: uuid(row.messageId).toLowerCase(), channel: row.channel, recordedAt: row.recordedAt, status: row.status as InvoiceDeliveryStatus,
    failureCode: row.failureCode as string | null };
}
export function validateRecordInvoiceDeliveryInput(value: unknown): RecordInvoiceDeliveryInput {
  const row = record(value, ['messageId']);
  return { messageId: uuid(row.messageId).toLowerCase() };
}
export function verifyInvoiceDeliveries(value: unknown, invoiceId: string): InvoiceDeliveries {
  const row = record(value, ['invoiceId', 'deliveries']);
  if (uuid(row.invoiceId).toLowerCase() !== invoiceId.toLowerCase() || !Array.isArray(row.deliveries) || row.deliveries.length > 50) invalid();
  return { invoiceId: invoiceId.toLowerCase(), deliveries: row.deliveries.map(verifyDelivery) };
}
export function verifyInvoiceDeliveryReceipt(value: unknown, invoiceId: string, messageId: string): InvoiceDeliveryReceipt {
  const row = record(value, ['invoiceId', 'delivery', 'replayed']);
  const delivery = verifyDelivery(row.delivery);
  if (uuid(row.invoiceId).toLowerCase() !== invoiceId.toLowerCase() || delivery.messageId !== messageId.toLowerCase()) invalid();
  return { invoiceId: invoiceId.toLowerCase(), delivery, replayed: bool(row.replayed) };
}
