import { createHash } from 'node:crypto';
import type { SaasScheduleBinding } from '@hon/contracts';

/**
 * B0 P2: turns a signature-verified Stripe TEST event into the closed evidence payload hon.ingest_saas_schedule_evidence
 * applies. The references always come from the binding the database already holds, and every reference Stripe names
 * must equal them, so an event can only ever speak for its own binding.
 */
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const ref = (v: unknown): string | null => str(v) ?? str(obj(v).id);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class ScheduleEvidenceRefused extends Error {
  constructor(readonly reason: string) { super(reason); this.name = 'ScheduleEvidenceRefused'; }
}
const refuse = (reason: string): never => { throw new ScheduleEvidenceRefused(reason); };
const amount = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 999_999_999 ? v as number : refuse('MALFORMED_EVENT'));
const iso = (seconds: unknown): string => (Number.isSafeInteger(seconds) && (seconds as number) > 0 && (seconds as number) < 32503680000
  ? new Date((seconds as number) * 1000).toISOString() : refuse('MALFORMED_EVENT'));

/** PostgreSQL jsonb text output (keys by length, then bytes; ", " and ": " separators), so the digest equals hon.saas_hon_os_digest. */
export function pgJsonbText(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('UNSUPPORTED_JSON_NUMBER');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(pgJsonbText).join(', ')}]`;
  const keys = Object.keys(value).sort((a, b) => {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length - y.length || Buffer.compare(x, y);
  });
  return `{${keys.map(k => `${JSON.stringify(k)}: ${pgJsonbText((value as Obj)[k])}`).join(', ')}}`;
}
export const scheduleEvidenceDigest = (payload: unknown) => createHash('sha256').update(pgJsonbText(payload), 'utf8').digest('hex');

export type StripeScheduleRoute =
  | { kind: 'CHECKOUT_COMPLETED'; bindingId: string; sessionReference: string }
  | { kind: 'CHECKOUT_CLOSED'; bindingId: string }
  | { kind: 'INVOICE'; bindingId: string }
  | { kind: 'CHARGE'; chargeReference: string }
  | { kind: 'NOT_SCHEDULE' };

const bindingFrom = (meta: unknown): string | null => {
  const id = obj(meta).honBindingId;
  if (id === undefined) return null;
  return typeof id === 'string' && UUID.test(id) ? id : refuse('MALFORMED_EVENT');
};

/** Which handler an event belongs to. Only events carrying HON schedule metadata (or charges, resolved server-side) leave B5. */
export function routeStripeScheduleEvent(event: Obj): StripeScheduleRoute {
  const type = str(event.type), data = obj(obj(event.data).object);
  switch (type) {
    case 'checkout.session.completed': case 'checkout.session.async_payment_succeeded': {
      const bindingId = bindingFrom(data.metadata), id = str(data.id);
      if (!bindingId) return { kind: 'NOT_SCHEDULE' };
      return id && /^cs_test_[A-Za-z0-9_]{1,200}$/.test(id) ? { kind: 'CHECKOUT_COMPLETED', bindingId, sessionReference: id } : refuse('MALFORMED_EVENT');
    }
    case 'checkout.session.expired': case 'checkout.session.async_payment_failed': {
      const bindingId = bindingFrom(data.metadata);
      return bindingId ? { kind: 'CHECKOUT_CLOSED', bindingId } : { kind: 'NOT_SCHEDULE' };
    }
    case 'invoice.paid': case 'invoice.payment_failed': {
      const line = obj((obj(data.lines).data as unknown[] | undefined)?.[0]);
      const bindingId = bindingFrom(obj(data.subscription_details).metadata) ?? bindingFrom(obj(obj(data.parent).subscription_details).metadata)
        ?? bindingFrom(line.metadata);
      return bindingId ? { kind: 'INVOICE', bindingId } : { kind: 'NOT_SCHEDULE' };
    }
    case 'charge.refunded': { const c = str(data.id); return c ? { kind: 'CHARGE', chargeReference: c } : refuse('MALFORMED_EVENT'); }
    case 'charge.dispute.created': { const c = ref(data.charge); return c ? { kind: 'CHARGE', chargeReference: c } : refuse('MALFORMED_EVENT'); }
    default: return { kind: 'NOT_SCHEDULE' };
  }
}

function base(event: Obj, binding: SaasScheduleBinding, eventType: string) {
  if (binding.provider !== 'STRIPE' || !binding.providerAccountReference || !binding.providerSubscriptionReference || !binding.providerScheduleReference)
    refuse('BINDING_NOT_BOUND');
  // 0782: the binding's own mode; the database refuses evidence whose mode is not its binding's.
  return { provider: 'STRIPE', mode: binding.mode, eventId: str(event.id) ?? refuse('MALFORMED_EVENT'), eventType, bindingId: binding.bindingId,
    accountReference: binding.providerAccountReference, subscriptionReference: binding.providerSubscriptionReference,
    scheduleReference: binding.providerScheduleReference, currency: 'USD', occurredAt: iso(event.created) };
}
const usd = (data: Obj) => (data.currency === 'usd' ? true : refuse('CURRENCY_MISMATCH'));

/** A paid lifetime checkout is the lifetime plan's one payment: its payment intent is the paid-period reference. */
export function lifetimeEvidenceFromCheckout(event: Obj, binding: SaasScheduleBinding) {
  const data = obj(obj(event.data).object); usd(data);
  const b = base(event, binding, 'invoice.paid');
  if (binding.requirements.billingInterval !== 'ONE_TIME' || ref(data.payment_intent) !== b.subscriptionReference
    || ref(data.customer) !== b.accountReference || data.payment_status !== 'paid') refuse('REFERENCE_MISMATCH');
  return { ...b, invoiceReference: b.subscriptionReference, relatedInvoiceReference: null,
    coveredPeriod: { startsAt: b.occurredAt, endsAt: null }, amountMinor: amount(data.amount_total) };
}

export function invoiceEvidence(event: Obj, binding: SaasScheduleBinding) {
  const data = obj(obj(event.data).object), type = str(event.type); usd(data);
  const b = base(event, binding, type ?? '');
  const subscription = ref(data.subscription) ?? ref(obj(obj(data.parent).subscription_details).subscription);
  if (binding.requirements.billingInterval === 'ONE_TIME' || subscription !== b.subscriptionReference || ref(data.customer) !== b.accountReference)
    refuse('REFERENCE_MISMATCH');
  if (type === 'invoice.payment_failed')
    return { ...b, invoiceReference: null, relatedInvoiceReference: null, coveredPeriod: null, amountMinor: amount(data.amount_due) };
  const period = obj(obj((obj(data.lines).data as unknown[] | undefined)?.[0]).period);
  const invoice = str(data.id);
  if (!invoice || !/^in_[A-Za-z0-9]{1,100}$/.test(invoice)) refuse('MALFORMED_EVENT');
  return { ...b, invoiceReference: invoice, relatedInvoiceReference: null,
    coveredPeriod: { startsAt: iso(period.start), endsAt: iso(period.end) }, amountMinor: amount(data.amount_paid) };
}

/** A refund or dispute, tied to the paid period through the invoice (recurring) or payment intent (lifetime) resolved by the API. */
export function chargeEvidence(event: Obj, binding: SaasScheduleBinding, relatedReference: string) {
  const data = obj(obj(event.data).object), type = str(event.type); usd(data);
  const b = base(event, binding, type ?? '');
  return { ...b, invoiceReference: null, relatedInvoiceReference: relatedReference, coveredPeriod: null,
    amountMinor: amount(type === 'charge.refunded' ? data.amount_refunded : data.amount) };
}
