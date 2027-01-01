import { PaymentProviderError, WebhookVerificationError } from './payment-provider.js';
import { STRIPE_API_VERSION, supportedEventApiVersion, verifyStripeSignature } from './stripe-test-mode-adapter.js';
import type { ProviderBalanceCreditObservation, ProviderBalanceCreditRequest, ProviderChargeBinding, ProviderScheduleBindingObservation,
  ProviderScheduleBindingRequest, ProviderScheduleCancelObservation, ProviderScheduleCancelRequest, ProviderScheduleCheckoutObservation,
  ProviderScheduleCheckoutRequest, ProviderLocationChangeObservation, ProviderLocationChangeRequest, ProviderPlanChangeObservation, ProviderPlanChangeRequest, ProviderScheduleLookupMiss, ProviderScheduleObservation, ProviderScheduleStopObservation,
  ProviderSubscriptionScheduleAdapter } from './subscription-schedule-provider.js';
import { boundedJson } from '../foundation/bounded-json.js';

/**
 * B0 P2: HON OS subscriptions on Stripe. 0783 (B1): one class, one fixed mode per instance. A TEST adapter takes only test
 * keys and refuses every live object and live event; a LIVE adapter takes only live keys and refuses every test object and
 * test event. A binding is served only by an adapter of its own mode (the service and the database both check).
 *  - openCheckout: a Stripe-hosted Checkout page (card details never reach HON), one per binding (idempotency = binding key).
 *  - bindOrFindSchedule: only from a completed, paid checkout session named by Stripe's signed event. A recurring plan gets a
 *    subscription schedule created from its subscription (one locked price, no proration); a lifetime purchase is the payment
 *    intent itself. HON grants access only later, from verified paid-period evidence in the database.
 *  - Never refunds. Never creates anything from a lookup.
 */
const API = 'https://api.stripe.com/v1';
const RE = { cus: /^cus_[A-Za-z0-9]{1,100}$/, sub: /^sub_[A-Za-z0-9]{1,100}$/, sched: /^sub_sched_[A-Za-z0-9]{1,100}$/,
  pi: /^pi_[A-Za-z0-9]{1,100}$/, in: /^in_[A-Za-z0-9]{1,100}$/, ch: /^ch_[A-Za-z0-9]{1,100}$/, cs: { TEST: /^cs_test_[A-Za-z0-9_]{1,200}$/, LIVE: /^cs_live_[A-Za-z0-9_]{1,200}$/ },
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/ };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const ref = (v: unknown): string | null => str(v) ?? str(obj(v).id);
const must = (value: string | null, pattern: RegExp): string => {
  if (!value || !pattern.test(value)) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
  return value;
};

export interface StripeScheduleTestConfig {
  secretKey: string; webhookSecret: string;
  /** 0783: LIVE takes real money; selected only by the API's live switch with live keys. Default TEST. */
  mode?: 'TEST' | 'LIVE';
  /** Deterministic simulator in tests; real fetch otherwise. */
  transport?: typeof fetch; now?: () => number;
}

export class StripeScheduleTestAdapter implements ProviderSubscriptionScheduleAdapter {
  readonly identity: 'STRIPE_TEST' | 'STRIPE_LIVE'; readonly mode: 'TEST' | 'LIVE';
  private readonly transport: typeof fetch;
  private readonly now: () => number;
  private readonly live: boolean;
  private readonly csPattern: RegExp;
  constructor(private readonly config: StripeScheduleTestConfig) {
    const mode = config.mode ?? 'TEST';
    if (mode !== 'TEST' && mode !== 'LIVE') throw new PaymentProviderError('PRE_SEND', 'NOT_CONFIGURED');
    this.mode = mode; this.live = mode === 'LIVE'; this.identity = this.live ? 'STRIPE_LIVE' : 'STRIPE_TEST'; this.csPattern = RE.cs[mode];
    // A key of the other mode is refused before anything is sent.
    if (!(this.live ? /^(sk|rk)_live_[A-Za-z0-9]{8,}$/ : /^(sk|rk)_test_[A-Za-z0-9]{8,}$/).test(config.secretKey))
      throw new PaymentProviderError('PRE_SEND', this.live ? 'NOT_CONFIGURED' : 'LIVE_MODE_REFUSED');
    if (!/^whsec_[A-Za-z0-9+/=_-]{8,}$/.test(config.webhookSecret)) throw new PaymentProviderError('PRE_SEND', 'NOT_CONFIGURED');
    this.transport = config.transport ?? fetch;
    this.now = config.now ?? Date.now;
  }

  private async call(method: 'GET' | 'POST' | 'DELETE', path: string, form: URLSearchParams | null, idempotencyKey: string | null): Promise<Obj> {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 15000);
    const query = method !== 'POST' && form ? `?${form}` : '';
    try {
      // Fixed host, no redirects, never retried here: a caller retries with the same idempotency key.
      const response = await this.transport(`${API}${path}${query}`, {
        method, redirect: 'error', signal: controller.signal,
        headers: { Authorization: `Bearer ${this.config.secretKey}`, 'Stripe-Version': STRIPE_API_VERSION,
          ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
        ...(method === 'POST' ? { body: form?.toString() ?? '' } : {}),
      });
      // 0812: with payment_behavior=error_if_incomplete a declined charge is a 402 and Stripe made no change.
      if (response.status === 402) { await response.body?.cancel().catch(() => {}); throw new PaymentProviderError('FAILED', 'PAYMENT_FAILED'); }
      if ([400, 401, 403, 404, 409].includes(response.status)) { await response.body?.cancel().catch(() => {}); throw new PaymentProviderError('FAILED', 'PROVIDER_REJECTED'); }
      if (!response.ok) throw new Error('UNCERTAIN_RESPONSE');
      const body = obj(await boundedJson(response, 262144));
      // Every Stripe object carries livemode where it has one: it must be this adapter's mode.
      if (typeof body.livemode === 'boolean' && body.livemode !== this.live) throw new PaymentProviderError('FAILED', 'LIVE_MODE_REFUSED');
      return body;
    } catch (error) {
      if (error instanceof PaymentProviderError) throw error;
      throw new PaymentProviderError(method === 'GET' ? 'FAILED' : 'UNKNOWN', 'PROVIDER_UNKNOWN');
    } finally { clearTimeout(timer); }
  }

  private async search(kind: 'subscriptions' | 'payment_intents', field: 'honBindingId' | 'honBindingKey', value: string): Promise<Obj | null> {
    if (!RE.uuid.test(value)) throw new PaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const list = await this.call('GET', `/${kind}/search`, new URLSearchParams({ query: `metadata['${field}']:'${value}'`, limit: '2' }), null);
    const data = Array.isArray(list.data) ? list.data.map(obj).filter(o => obj(o.metadata)[field] === value) : [];
    if (data.length > 1) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    return data[0] ?? null;
  }

  async openCheckout(request: ProviderScheduleCheckoutRequest): Promise<ProviderScheduleCheckoutObservation> {
    const r = request.requirements, oneTime = r.billingInterval === 'ONE_TIME';
    if (!RE.uuid.test(request.bindingId) || !RE.uuid.test(request.bindingKey) || r.currency !== 'USD'
      || !Number.isSafeInteger(request.amountMinor) || request.amountMinor < 100 || request.amountMinor > 10_000_000
      || !/^https:\/\//.test(request.successUrl) || !/^https:\/\//.test(request.cancelUrl)
      || typeof request.productName !== 'string' || request.productName.length < 3 || request.productName.length > 200)
      throw new PaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    if (request.reopen) {
      // A replayed start may come after the first session was paid but before Stripe's event bound it: never sell twice.
      const paid = await this.search(oneTime ? 'payment_intents' : 'subscriptions', 'honBindingId', request.bindingId);
      if (paid && (!oneTime || paid.status === 'succeeded' || paid.status === 'processing'))
        return { outcome: 'ALREADY_PAID', bindingId: request.bindingId, sessionReference: null, checkoutUrl: null };
    }
    const f = new URLSearchParams();
    f.set('mode', oneTime ? 'payment' : 'subscription');
    f.set('client_reference_id', request.bindingId);
    f.set('payment_method_types[0]', 'card');
    for (const [k, v] of [['honBindingId', request.bindingId], ['honBindingKey', request.bindingKey], ['honMode', this.live ? 'live' : 'test']] as const) {
      f.set(`metadata[${k}]`, v);
      f.set(oneTime ? `payment_intent_data[metadata][${k}]` : `subscription_data[metadata][${k}]`, v);
    }
    if (oneTime) f.set('customer_creation', 'always');
    // 0811: a group plan shows the first location and each extra location as separate lines; together they are exactly the
    // locked amount the database expects on every paid period, so a mismatch is refused before anything is sent.
    const l = r.locations, lines: Array<[string, number, number]> = [];
    if (l) {
      if (oneTime || !Number.isSafeInteger(l.extraCount) || l.extraCount < 1 || l.count !== l.extraCount + 1
        || l.basePriceMinor + l.extraCount * l.extraLocationPriceMinor !== request.amountMinor || request.amountMinor !== r.initialAmountMinor)
        throw new PaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
      lines.push([request.productName, l.basePriceMinor, 1], [`Extra location${l.extraCount > 1 ? 's' : ''}`, l.extraLocationPriceMinor, l.extraCount]);
    } else lines.push([request.productName, request.amountMinor, 1]);
    lines.forEach(([name, unit, quantity], i) => {
      f.set(`line_items[${i}][quantity]`, String(quantity));
      f.set(`line_items[${i}][price_data][currency]`, 'usd');
      f.set(`line_items[${i}][price_data][unit_amount]`, String(unit));
      f.set(`line_items[${i}][price_data][product_data][name]`, name);
      if (!oneTime) f.set(`line_items[${i}][price_data][recurring][interval]`, r.billingInterval === 'ANNUAL' ? 'year' : 'month');
    });
    f.set('success_url', request.successUrl); f.set('cancel_url', request.cancelUrl);
    const session = await this.call('POST', '/checkout/sessions', f, `hon-schedule-checkout-${request.bindingKey}`);
    const id = must(str(session.id), this.csPattern), url = str(session.url);
    if (session.client_reference_id !== request.bindingId || obj(session.metadata).honBindingId !== request.bindingId)
      throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    if (session.status === 'complete') return { outcome: 'ALREADY_PAID', bindingId: request.bindingId, sessionReference: id, checkoutUrl: null };
    if (session.status !== 'open' || !url || !(this.live ? /^https:\/\/checkout\.stripe\.com\// : /^https:\/\/(checkout\.stripe\.com|checkout\.simulated\.invalid)\//).test(url))
      throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    return { outcome: 'OPENED', bindingId: request.bindingId, sessionReference: id, checkoutUrl: url };
  }

  private observation(request: ProviderScheduleBindingRequest, outcome: 'BOUND' | 'ALREADY_BOUND', account: string, subscription: string, schedule: string): ProviderScheduleBindingObservation {
    const recurring = request.requirements.billingInterval !== 'ONE_TIME';
    return { identity: this.identity, mode: this.mode, outcome, bindingId: request.bindingId, bindingKey: request.bindingKey,
      requirementsDigest: request.requirementsDigest, accountReference: account, subscriptionReference: subscription, scheduleReference: schedule,
      automaticCalendarTransition: recurring, automaticCollectionEnabled: recurring };
  }

  /** A recurring subscription's schedule: the existing one, or one created from the subscription (idempotent on the binding key). */
  private async scheduleFor(subscription: Obj, bindingKey: string): Promise<string> {
    const existing = ref(subscription.schedule);
    if (existing) return must(existing, RE.sched);
    const sub = must(str(subscription.id), RE.sub);
    try {
      const created = await this.call('POST', '/subscription_schedules', new URLSearchParams({ from_subscription: sub }), `hon-schedule-${bindingKey}`);
      return must(str(created.id), RE.sched);
    } catch (error) {
      // Another delivery may have attached a schedule first: read it back rather than create a second one.
      if (!(error instanceof PaymentProviderError) || error.outcome !== 'FAILED') throw error;
      return must(ref((await this.call('GET', `/subscriptions/${sub}`, null, null)).schedule), RE.sched);
    }
  }

  async bindOrFindSchedule(request: ProviderScheduleBindingRequest): Promise<ProviderScheduleBindingObservation> {
    const cs = request.checkoutSessionReference;
    if (!cs || !this.csPattern.test(cs)) throw new PaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const q = new URLSearchParams(); q.append('expand[]', 'subscription');
    const s = await this.call('GET', `/checkout/sessions/${cs}`, q, null), meta = obj(s.metadata);
    const oneTime = request.requirements.billingInterval === 'ONE_TIME';
    if (meta.honBindingId !== request.bindingId || meta.honBindingKey !== request.bindingKey || s.status !== 'complete'
      || s.payment_status !== 'paid' || s.mode !== (oneTime ? 'payment' : 'subscription'))
      throw new PaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    const account = must(ref(s.customer), RE.cus);
    if (oneTime) { const pi = must(ref(s.payment_intent), RE.pi); return this.observation(request, 'BOUND', account, pi, pi); }
    const subscription = obj(s.subscription);
    const sub = must(str(subscription.id), RE.sub);
    if (obj(subscription.metadata).honBindingId !== request.bindingId || ref(subscription.customer) !== account)
      throw new PaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    return this.observation(request, 'BOUND', account, sub, await this.scheduleFor(subscription, request.bindingKey));
  }

  /** Worker lookup by the original binding key. Never creates a schedule; anything not definite is UNKNOWN (records nothing). */
  async findByBindingKey(request: ProviderScheduleBindingRequest): Promise<ProviderScheduleBindingObservation | ProviderScheduleLookupMiss> {
    const unknown: ProviderScheduleLookupMiss = { identity: this.identity, mode: this.mode, outcome: 'UNKNOWN', bindingId: request.bindingId,
      bindingKey: request.bindingKey, requirementsDigest: request.requirementsDigest };
    const oneTime = request.requirements.billingInterval === 'ONE_TIME';
    const found = await this.search(oneTime ? 'payment_intents' : 'subscriptions', 'honBindingKey', request.bindingKey);
    if (!found || obj(found.metadata).honBindingId !== request.bindingId) return unknown;
    const account = ref(found.customer);
    if (!account || !RE.cus.test(account)) return unknown;
    if (oneTime) {
      const pi = str(found.id);
      return pi && RE.pi.test(pi) && found.status === 'succeeded' ? this.observation(request, 'ALREADY_BOUND', account, pi, pi) : unknown;
    }
    const sub = str(found.id), sched = ref(found.schedule);
    return sub && RE.sub.test(sub) && sched && RE.sched.test(sched) ? this.observation(request, 'ALREADY_BOUND', account, sub, sched) : unknown;
  }

  /** The parity check is a deterministic-fake proof only; a live Stripe schedule is checked by the database from its evidence. */
  async inspectSchedule(): Promise<ProviderScheduleObservation> { throw new PaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }

  async cancelUnpaidSchedule(request: ProviderScheduleCancelRequest): Promise<ProviderScheduleCancelObservation> {
    const base = { identity: this.identity, mode: this.mode, bindingId: request.bindingId, accountReference: request.accountReference,
      subscriptionReference: request.subscriptionReference, scheduleReference: request.scheduleReference };
    if (RE.pi.test(request.subscriptionReference)) {
      const pi = await this.call('GET', `/payment_intents/${request.subscriptionReference}`, null, null);
      if (pi.status === 'succeeded' || pi.status === 'processing') return { ...base, outcome: 'COLLECTED' };
      if (pi.status !== 'canceled') await this.call('POST', `/payment_intents/${request.subscriptionReference}/cancel`, null, `hon-cancel-${request.bindingId}`);
      return { ...base, outcome: 'CANCELLED_NOTHING_COLLECTED' };
    }
    must(request.subscriptionReference, RE.sub);
    const paid = await this.call('GET', '/invoices', new URLSearchParams({ subscription: request.subscriptionReference, status: 'paid', limit: '1' }), null);
    if (!Array.isArray(paid.data) || paid.data.length > 0) return { ...base, outcome: 'COLLECTED' };
    const sub = await this.call('GET', `/subscriptions/${request.subscriptionReference}`, null, null);
    if (sub.status !== 'canceled')
      await this.call('DELETE', `/subscriptions/${request.subscriptionReference}`, new URLSearchParams({ prorate: 'false', invoice_now: 'false' }), null);
    return { ...base, outcome: 'CANCELLED_NOTHING_COLLECTED' };
  }

  async creditCustomerBalance(request: ProviderBalanceCreditRequest): Promise<ProviderBalanceCreditObservation> {
    must(request.accountReference, RE.cus);
    if (request.currency !== 'USD' || !Number.isSafeInteger(request.amountMinor) || request.amountMinor < 1 || request.amountMinor > 10_000_000
      || !/^[A-Za-z0-9_-]{8,200}$/.test(request.creditKey)) throw new PaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const f = new URLSearchParams({ amount: String(-request.amountMinor), currency: 'usd', 'metadata[honCreditKey]': request.creditKey });
    const t = await this.call('POST', `/customers/${request.accountReference}/balance_transactions`, f, `hon-credit-${request.creditKey}`);
    if (t.amount !== -request.amountMinor || ref(t.customer) !== request.accountReference) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    return { outcome: 'CREDITED', creditKey: request.creditKey, amountMinor: request.amountMinor };
  }

  /** Cancels the subscription now (which ends its schedule): no proration, no final invoice, never a refund. Safe to repeat. */
  async stopScheduleNoRefund(request: ProviderScheduleCancelRequest): Promise<ProviderScheduleStopObservation> {
    must(request.subscriptionReference, RE.sub); must(request.scheduleReference, RE.sched);
    const sub = await this.call('GET', `/subscriptions/${request.subscriptionReference}`, null, null);
    if (sub.status !== 'canceled')
      await this.call('DELETE', `/subscriptions/${request.subscriptionReference}`, new URLSearchParams({ prorate: 'false', invoice_now: 'false' }), null);
    return { outcome: 'STOPPED_NO_REFUND', bindingId: request.bindingId, scheduleReference: request.scheduleReference, refundSent: false };
  }

  /**
   * 0812: set how many extra locations a bound recurring plan bills. The plan's base line never changes. An ADD is charged
   * now for the rest of the period (always_invoice) and is refused with no change if that charge is declined
   * (error_if_incomplete); a CLOSE takes the line down from the next bill with no proration and never a refund. A schedule
   * still attached from checkout (one phase, ends by releasing the subscription) is released first, so the subscription
   * itself can carry the new count. Idempotent on the change key; a change already in place is read back, never sent twice.
   */
  async changeLocations(request: ProviderLocationChangeRequest): Promise<ProviderLocationChangeObservation> {
    const r = request, interval = r.billingInterval === 'ANNUAL' ? 'year' : r.billingInterval === 'MONTHLY' ? 'month' : null;
    const count = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 19;
    if (!interval || !RE.uuid.test(r.bindingId) || !RE.uuid.test(r.changeKey) || !count(r.extraCountBefore) || !count(r.extraCountAfter)
      || Math.abs(r.extraCountAfter - r.extraCountBefore) !== 1 || r.prorate !== (r.extraCountAfter > r.extraCountBefore)
      || !Number.isSafeInteger(r.basePriceMinor) || r.basePriceMinor < 100 || !Number.isSafeInteger(r.extraLocationPriceMinor) || r.extraLocationPriceMinor < 100)
      throw new PaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    must(r.accountReference, RE.cus); must(r.subscriptionReference, RE.sub); must(r.scheduleReference, RE.sched);
    const schedule = await this.call('GET', `/subscription_schedules/${r.scheduleReference}`, null, null);
    if (ref(schedule.subscription) !== r.subscriptionReference && schedule.status !== 'released') throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    if (schedule.status === 'active' || schedule.status === 'not_started') {
      // Only HON's own checkout schedule (one phase, releasing at its end) is released; anything else is left alone.
      if (!Array.isArray(schedule.phases) || schedule.phases.length !== 1 || schedule.end_behavior !== 'release')
        throw new PaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
      await this.call('POST', `/subscription_schedules/${r.scheduleReference}/release`, new URLSearchParams(), `hon-location-release-${r.bindingId}`);
    } else if (schedule.status !== 'released' && schedule.status !== 'completed') throw new PaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    const q = new URLSearchParams(); q.append('expand[]', 'latest_invoice');
    const sub = await this.call('GET', `/subscriptions/${r.subscriptionReference}`, q, null);
    if (ref(sub.customer) !== r.accountReference || obj(sub.metadata).honBindingId !== r.bindingId) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    if (sub.status !== 'active' && sub.status !== 'past_due' && sub.status !== 'trialing') throw new PaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    const items = (Array.isArray(obj(sub.items).data) ? obj(sub.items).data as unknown[] : []).map(obj);
    const unit = (i: Obj) => obj(i.price).unit_amount, quantity = (i: Obj) => i.quantity;
    const baseItems = items.filter(i => unit(i) === r.basePriceMinor && quantity(i) === 1);
    const extras = items.filter(i => !baseItems.includes(i));
    // The plan must be exactly its base line plus at most one extra-location line at this plan's extra price.
    if (baseItems.length !== 1 || extras.length > 1 || (extras[0] && unit(extras[0]) !== r.extraLocationPriceMinor))
      throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    const extra = extras[0] ?? null, current = extra ? quantity(extra) : 0;
    const done = (s: Obj, sentAt: number | null): ProviderLocationChangeObservation => {
      if (!r.prorate) return { outcome: 'APPLIED', changeKey: r.changeKey, invoiceReference: null, proratedAmountMinor: null,
        changedAt: sentAt === null ? null : new Date(sentAt).toISOString() };
      const invoice = obj(s.latest_invoice), id = str(invoice.id);
      // The ADD's own proration invoice, paid now; anything else is not a definite answer.
      if (!id || !RE.in.test(id) || invoice.billing_reason !== 'subscription_update' || invoice.status !== 'paid' || !Number.isSafeInteger(invoice.amount_paid)
        || (invoice.amount_paid as number) < 0 || (invoice.amount_paid as number) > r.extraLocationPriceMinor
        || !Number.isSafeInteger(invoice.created) || (invoice.created as number) <= 0) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
      return { outcome: 'APPLIED', changeKey: r.changeKey, invoiceReference: id, proratedAmountMinor: invoice.amount_paid as number,
        changedAt: new Date((invoice.created as number) * 1000).toISOString() };
    };
    if (current === r.extraCountAfter) return done(sub, null);
    // Someone else changed the count (HQ, the Stripe dashboard): this call sends nothing, so the change definitely failed.
    if (current !== r.extraCountBefore) throw new PaymentProviderError('FAILED', 'CHANGED_BEFORE_PROVIDER');
    const f = new URLSearchParams();
    if (extra && r.extraCountAfter > 0) {
      f.set('items[0][id]', must(str(extra.id), /^si_[A-Za-z0-9]{1,100}$/)); f.set('items[0][quantity]', String(r.extraCountAfter));
    } else if (extra) {
      f.set('items[0][id]', must(str(extra.id), /^si_[A-Za-z0-9]{1,100}$/)); f.set('items[0][deleted]', 'true');
    } else {
      const product = await this.call('POST', '/products', new URLSearchParams({ name: 'Extra locations', 'metadata[honBindingId]': r.bindingId }),
        `hon-location-product-${r.bindingId}`);
      f.set('items[0][price_data][currency]', 'usd'); f.set('items[0][price_data][product]', must(str(product.id), /^prod_[A-Za-z0-9]{1,100}$/));
      f.set('items[0][price_data][unit_amount]', String(r.extraLocationPriceMinor)); f.set('items[0][price_data][recurring][interval]', interval);
      f.set('items[0][quantity]', String(r.extraCountAfter));
    }
    f.set('proration_behavior', r.prorate ? 'always_invoice' : 'none');
    if (r.prorate) f.set('payment_behavior', 'error_if_incomplete');
    f.set('metadata[honLocationChangeKey]', r.changeKey);
    f.append('expand[]', 'latest_invoice');
    const sentAt = this.now();
    return done(await this.call('POST', `/subscriptions/${r.subscriptionReference}`, f, `hon-location-${r.changeKey}`), sentAt);
  }

  /**
   * 0828: move a bound recurring plan's base line from one plan's price to another's. A downgrade has no proration, so the
   * period already paid is never refunded and the next bill charges the new price. An upgrade is charged now for the rest
   * of the period (always_invoice) and refused with no change if that charge is declined (error_if_incomplete), as a
   * location ADD. Extra-location lines never change. A schedule still attached from checkout is released first, as for a
   * location change. Idempotent on the change key; a base line already at the new price is read back, never sent twice; a
   * base line at neither price means someone else changed it.
   */
  async changePlan(request: ProviderPlanChangeRequest): Promise<ProviderPlanChangeObservation> {
    const r = request, interval = r.billingInterval === 'ANNUAL' ? 'year' : r.billingInterval === 'MONTHLY' ? 'month' : null;
    const price = (n: number) => Number.isSafeInteger(n) && n >= 100 && n <= 10_000_000;
    if (!interval || !RE.uuid.test(r.bindingId) || !RE.uuid.test(r.changeKey) || !price(r.fromBasePriceMinor) || !price(r.toBasePriceMinor)
      || r.toBasePriceMinor === r.fromBasePriceMinor || r.prorate !== (r.toBasePriceMinor > r.fromBasePriceMinor))
      throw new PaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    must(r.accountReference, RE.cus); must(r.subscriptionReference, RE.sub); must(r.scheduleReference, RE.sched);
    const schedule = await this.call('GET', `/subscription_schedules/${r.scheduleReference}`, null, null);
    if (ref(schedule.subscription) !== r.subscriptionReference && schedule.status !== 'released') throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    if (schedule.status === 'active' || schedule.status === 'not_started') {
      if (!Array.isArray(schedule.phases) || schedule.phases.length !== 1 || schedule.end_behavior !== 'release')
        throw new PaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
      await this.call('POST', `/subscription_schedules/${r.scheduleReference}/release`, new URLSearchParams(), `hon-plan-release-${r.bindingId}`);
    } else if (schedule.status !== 'released' && schedule.status !== 'completed') throw new PaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    const q = new URLSearchParams(); q.append('expand[]', 'latest_invoice');
    const sub = await this.call('GET', `/subscriptions/${r.subscriptionReference}`, q, null);
    if (ref(sub.customer) !== r.accountReference || obj(sub.metadata).honBindingId !== r.bindingId) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    if (sub.status !== 'active' && sub.status !== 'past_due' && sub.status !== 'trialing') throw new PaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    const items = (Array.isArray(obj(sub.items).data) ? obj(sub.items).data as unknown[] : []).map(obj);
    const unit = (i: Obj) => obj(i.price).unit_amount;
    const at = (n: number) => items.filter(i => unit(i) === n && i.quantity === 1);
    const done = (s: Obj, sentAt: number | null): ProviderPlanChangeObservation => {
      if (!r.prorate) return { outcome: 'APPLIED', changeKey: r.changeKey, invoiceReference: null, proratedAmountMinor: null,
        changedAt: sentAt === null ? null : new Date(sentAt).toISOString() };
      const invoice = obj(s.latest_invoice), id = str(invoice.id), most = r.toBasePriceMinor - r.fromBasePriceMinor;
      // The upgrade's own proration invoice, paid now; anything else is not a definite answer.
      if (!id || !RE.in.test(id) || invoice.billing_reason !== 'subscription_update' || invoice.status !== 'paid' || !Number.isSafeInteger(invoice.amount_paid)
        || (invoice.amount_paid as number) < 0 || (invoice.amount_paid as number) > most
        || !Number.isSafeInteger(invoice.created) || (invoice.created as number) <= 0) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
      return { outcome: 'APPLIED', changeKey: r.changeKey, invoiceReference: id, proratedAmountMinor: invoice.amount_paid as number,
        changedAt: new Date((invoice.created as number) * 1000).toISOString() };
    };
    if (at(r.toBasePriceMinor).length === 1 && at(r.fromBasePriceMinor).length === 0) return done(sub, null);
    // Nothing is sent: the base line is at neither plan's price, so someone else changed it.
    if (at(r.fromBasePriceMinor).length === 0 && at(r.toBasePriceMinor).length === 0) throw new PaymentProviderError('FAILED', 'CHANGED_BEFORE_PROVIDER');
    if (at(r.fromBasePriceMinor).length !== 1 || at(r.toBasePriceMinor).length !== 0) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    const baseItem = at(r.fromBasePriceMinor)[0]!;
    const f = new URLSearchParams();
    f.set('items[0][id]', must(str(baseItem.id), /^si_[A-Za-z0-9]{1,100}$/));
    f.set('items[0][price_data][currency]', 'usd');
    f.set('items[0][price_data][product]', must(ref(obj(baseItem.price).product), /^prod_[A-Za-z0-9]{1,100}$/));
    f.set('items[0][price_data][unit_amount]', String(r.toBasePriceMinor)); f.set('items[0][price_data][recurring][interval]', interval);
    f.set('items[0][quantity]', '1');
    f.set('proration_behavior', r.prorate ? 'always_invoice' : 'none');
    if (r.prorate) f.set('payment_behavior', 'error_if_incomplete');
    f.set('metadata[honPlanChangeKey]', r.changeKey);
    f.append('expand[]', 'latest_invoice');
    const sentAt = this.now();
    const updated = await this.call('POST', `/subscriptions/${r.subscriptionReference}`, f, `hon-plan-${r.changeKey}`);
    const after = (Array.isArray(obj(updated.items).data) ? obj(updated.items).data as unknown[] : []).map(obj);
    if (after.filter(i => unit(i) === r.toBasePriceMinor && i.quantity === 1).length !== 1) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
    return done(updated, sentAt);
  }

  verifyScheduleEvent(rawBody: Buffer, signatureHeader: string | undefined): Record<string, unknown> {
    verifyStripeSignature(rawBody, signatureHeader, this.config.webhookSecret, Math.floor(this.now() / 1000));
    let e: Obj;
    try { e = obj(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody))); } catch { throw new WebhookVerificationError('MALFORMED_EVENT'); }
    if (e.object !== 'event' || !str(e.type) || !/^evt_[A-Za-z0-9_]{1,200}$/.test(str(e.id) ?? '') || typeof e.livemode !== 'boolean'
      || !Number.isSafeInteger(e.created)) throw new WebhookVerificationError('MALFORMED_EVENT');
    if (e.livemode !== this.live) throw new WebhookVerificationError('LIVE_MODE_REFUSED');
    if (!supportedEventApiVersion(e.api_version)) throw new WebhookVerificationError('UNSUPPORTED_API_VERSION');
    return e;
  }

  /** Which binding a refunded or disputed charge paid for, read over the authenticated API (charges carry no binding themselves). */
  async resolveChargeBinding(chargeReference: string): Promise<ProviderChargeBinding | null> {
    must(chargeReference, RE.ch);
    const q = new URLSearchParams(); q.append('expand[]', 'invoice'); q.append('expand[]', 'payment_intent');
    const charge = await this.call('GET', `/charges/${chargeReference}`, q, null);
    const invoice = obj(charge.invoice), pi = obj(charge.payment_intent);
    const invoiceBinding = obj(obj(invoice.subscription_details).metadata).honBindingId;
    if (typeof invoiceBinding === 'string' && RE.uuid.test(invoiceBinding))
      return { bindingId: invoiceBinding, relatedReference: must(str(invoice.id), RE.in) };
    const piBinding = obj(pi.metadata).honBindingId;
    if (typeof piBinding === 'string' && RE.uuid.test(piBinding) && !str(invoice.id))
      return { bindingId: piBinding, relatedReference: must(str(pi.id), RE.pi) };
    return null;
  }
}

/** 0783: the same adapter in LIVE mode (real money). Construct only through scheduleProviderFromEnvironment. */
export class StripeScheduleLiveAdapter extends StripeScheduleTestAdapter {
  constructor(config: Omit<StripeScheduleTestConfig, 'mode'>) { super({ ...config, mode: 'LIVE' }); }
}

/** Thrown at startup for a configuration that mixes test and live, or turns live on without both live credentials. */
export class SchedulePaymentsConfigurationError extends Error {}

/**
 * Default: unconfigured (no provider). TEST when HON_SAAS_SCHEDULE_STRIPE_TEST=1 with both Stripe TEST credentials.
 * 0783 LIVE only when HON_SAAS_LIVE_PAYMENTS_APPROVED=true (set at deploy with the owner's OK) with both live credentials
 * (STRIPE_LIVE_SECRET_KEY, STRIPE_LIVE_WEBHOOK_SECRET). The API refuses to start with the live switch on next to the test
 * switch, or without both live credentials, so it can never silently run test while the owner thinks it is live, or the
 * reverse. New live sign-ups still also need the HQ owner's live payment program (database) to be on.
 */
export function scheduleProviderFromEnvironment(env: Record<string, string | undefined> = process.env): StripeScheduleTestAdapter | null {
  const liveFlag = env.HON_SAAS_LIVE_PAYMENTS_APPROVED?.trim();
  const testOn = env.HON_SAAS_SCHEDULE_STRIPE_TEST?.trim() === '1';
  if (liveFlag !== undefined && liveFlag !== '' && liveFlag !== 'true' && liveFlag !== 'false')
    throw new SchedulePaymentsConfigurationError('HON_SAAS_LIVE_PAYMENTS_APPROVED must be true or false.');
  if (liveFlag === 'true') {
    if (testOn) throw new SchedulePaymentsConfigurationError('Live payments are on: remove HON_SAAS_SCHEDULE_STRIPE_TEST (test and live cannot run together).');
    const secretKey = env.STRIPE_LIVE_SECRET_KEY?.trim(), webhookSecret = env.STRIPE_LIVE_WEBHOOK_SECRET?.trim();
    if (!secretKey || !webhookSecret) throw new SchedulePaymentsConfigurationError('Live payments are on but STRIPE_LIVE_SECRET_KEY or STRIPE_LIVE_WEBHOOK_SECRET is missing.');
    try { return new StripeScheduleLiveAdapter({ secretKey, webhookSecret }); }
    catch { throw new SchedulePaymentsConfigurationError('STRIPE_LIVE_SECRET_KEY must be a live secret or restricted key; STRIPE_LIVE_WEBHOOK_SECRET must be a webhook signing secret.'); }
  }
  if (!testOn) return null;
  const secretKey = env.STRIPE_TEST_SECRET_KEY?.trim(), webhookSecret = env.STRIPE_TEST_WEBHOOK_SECRET?.trim();
  if (!secretKey || !webhookSecret) return null;
  return new StripeScheduleTestAdapter({ secretKey, webhookSecret });
}
