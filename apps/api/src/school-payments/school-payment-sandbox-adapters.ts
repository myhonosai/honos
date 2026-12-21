import {
  verifySchoolPayChargeObservation, verifySchoolPayMethodObservation, verifySchoolPayObservation, verifySchoolPayOnceObservation, type SchoolPayCapabilities,
  type SchoolPayCardBrand, type SchoolPayChargeFailureClass, type SchoolPayChargeObservation, type SchoolPayMethodKind, type SchoolPayMethodObservation,
  type SchoolPayObservation, type SchoolPayOnceObservation, type SchoolPayOnceSurface,
} from '@hon/contracts';
import {
  SchoolPaymentProviderError, schoolPayChargeKey, schoolPayOnceKey, type SchoolPayChargeLookup, type SchoolPayChargeRequest, type SchoolPaymentAdapter,
  type SchoolPayOnceLookup, type SchoolPayOnceRequest, type SchoolPayOnceSession,
} from './school-payment-adapter.js';
import type { SchoolPayCredential } from './school-payment-vault.js';

/**
 * B-TUI-2 piece 2 (0320): the real provider clients for SCHOOL payments. Hosts are fixed here. Each adapter has one mode
 * (0784 Stripe, 0815 Square): a TEST adapter refuses live keys and a LIVE adapter refuses test keys at construction.
 * Credentials are the separate tuition ones (HON_TUITION_*), never HON's SaaS Stripe account. No call carries a fee.
 * Every answer is checked: a network failure, a timeout, a 5xx or an unexpected body is UNKNOWN, never success.
 */
export interface SchoolPayHttpRequest { method: 'GET' | 'POST' | 'DELETE'; url: string; headers: Record<string, string>; body?: string }
export interface SchoolPayHttpResponse { status: number; body: unknown }
export type SchoolPayHttp = (request: SchoolPayHttpRequest) => Promise<SchoolPayHttpResponse>;

const STRIPE_API = 'https://api.stripe.com';
const SQUARE_SANDBOX = 'https://connect.squareupsandbox.com';
/** SQ-1 (0815): Square's production host, used only by a LIVE adapter (the API's live tuition switch with live app keys). */
const SQUARE_PRODUCTION = 'https://connect.squareup.com';
const SQUARE_VERSION = '2025-01-23';
// ORDERS_* is for SQ-3 payment links (they create orders); asked now so schools that connect live never reconnect for it.
const SQUARE_SCOPES = 'MERCHANT_PROFILE_READ PAYMENTS_READ PAYMENTS_WRITE CUSTOMERS_READ CUSTOMERS_WRITE ORDERS_READ ORDERS_WRITE';
const ACCOUNT_REF = /^[A-Za-z0-9_-]{3,100}$/;
const TOKEN = /^[\x21-\x7e]{1,1024}$/;
const RENEW_WITHIN_MS = 7 * 24 * 60 * 60 * 1000;

/** fetch with a 15 s limit and no redirects; the body is parsed as JSON or null. */
export const defaultSchoolPayHttp: SchoolPayHttp = async ({ method, url, headers, body }) => {
  const response = await fetch(url, { method, headers, ...(body === undefined ? {} : { body }), redirect: 'error', signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  let parsed: unknown = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: response.status, body: parsed };
};

const unknown = (): never => { throw new SchoolPaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN'); };
const rejected = (): never => { throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED'); };
const object = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : unknown());
/** Square's OAuth error shapes: {errors:[{code}]} or {error:'invalid_grant'}. */
function grantInvalid(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const row = body as Record<string, unknown>;
  if (typeof row.error === 'string' && row.error.toLowerCase() === 'invalid_grant') return true;
  return Array.isArray(row.errors) && row.errors.some(e => !!e && typeof e === 'object' && String((e as Record<string, unknown>).code ?? '').toUpperCase() === 'INVALID_GRANT');
}
const PROVIDER_REF = /^[A-Za-z0-9_:-]{3,100}$/;
const providerRef = (value: unknown): string => (typeof value === 'string' && PROVIDER_REF.test(value) ? value : unknown());
const STRIPE_BRANDS: Record<string, SchoolPayCardBrand> = { visa: 'VISA', mastercard: 'MASTERCARD', amex: 'AMEX', discover: 'DISCOVER', jcb: 'JCB', diners: 'DINERS', unionpay: 'UNIONPAY' };
const stripeBrand = (value: unknown): SchoolPayCardBrand => (typeof value === 'string' ? STRIPE_BRANDS[value] ?? 'OTHER' : unknown());
const accountRef = (value: unknown): string => (typeof value === 'string' && ACCOUNT_REF.test(value) ? value : unknown());
/** Stripe decline and error codes to HON's failure classes (anything else is OTHER). */
function stripeFailure(error: Record<string, unknown> | null): SchoolPayChargeFailureClass {
  const codes = [error?.decline_code, error?.code].filter((v): v is string => typeof v === 'string');
  for (const code of codes) {
    if (code === 'authentication_required') return 'AUTHENTICATION_REQUIRED';
    if (code === 'insufficient_funds') return 'INSUFFICIENT_FUNDS';
    if (code === 'expired_card') return 'EXPIRED_CARD';
    if (['card_declined', 'generic_decline', 'do_not_honor', 'lost_card', 'stolen_card', 'fraudulent', 'pickup_card', 'restricted_card', 'transaction_not_allowed',
      'incorrect_cvc', 'incorrect_number', 'invalid_account', 'account_closed', 'debit_not_authorized'].includes(code)) return 'DECLINED';
  }
  return 'OTHER';
}
/** One PaymentIntent of one attempt, as an observation; the amount and currency must be the attempt's own. */
function stripeIntent(value: unknown, attemptId: string, amountMinor: number, currency: string): SchoolPayChargeObservation {
  const intent = object(value);
  const metadata = object(intent.metadata ?? {});
  if (typeof intent.id !== 'string' || !intent.id.startsWith('pi_') || metadata.hon_attempt_id !== attemptId
    || intent.amount !== amountMinor || intent.currency !== currency.toLowerCase()) return unknown();
  const chargeRef = providerRef(intent.id);
  const base = { chargeRef, amountMinor, currency };
  const lastError = intent.last_payment_error && typeof intent.last_payment_error === 'object' ? object(intent.last_payment_error) : null;
  switch (intent.status) {
    case 'succeeded': return verifySchoolPayChargeObservation({ ...base, outcome: 'SUCCEEDED', failureClass: null });
    case 'processing': return verifySchoolPayChargeObservation({ ...base, outcome: 'PROCESSING', failureClass: null });
    // Off session nobody can complete 3-D Secure: the payer has to authenticate in a later on-session payment.
    case 'requires_action': case 'requires_confirmation': return verifySchoolPayChargeObservation({ ...base, outcome: 'FAILED', failureClass: 'AUTHENTICATION_REQUIRED' });
    case 'requires_payment_method': return verifySchoolPayChargeObservation({ ...base, outcome: 'FAILED', failureClass: stripeFailure(lastError) });
    case 'canceled': return verifySchoolPayChargeObservation({ ...base, outcome: 'FAILED', failureClass: 'OTHER' });
    default: return unknown();
  }
}

/** One provider call. The error never carries the provider's text, the request or a credential. */
async function send(http: SchoolPayHttp, request: SchoolPayHttpRequest): Promise<SchoolPayHttpResponse> {
  let response: SchoolPayHttpResponse;
  try { response = await http(request); } catch { return unknown(); }
  if (!response || typeof response.status !== 'number' || response.status >= 500 || response.status === 429 || response.status < 200) return unknown();
  return response;
}
function hostedUrl(value: unknown, host: string): string {
  if (typeof value !== 'string') return unknown();
  let url: URL;
  try { url = new URL(value); } catch { return unknown(); }
  if (url.protocol !== 'https:' || url.hostname !== host || url.username || url.password || url.port) return unknown();
  return url.toString();
}
function returnWith(returnUrl: string, state: string | null): string {
  const url = new URL(returnUrl);
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
  if (state !== null) url.searchParams.set('state', state);
  return url.toString();
}

const STRIPE_ONCE_SURFACES: readonly SchoolPayOnceSurface[] = Object.freeze(['EMBEDDED', 'HOSTED'] as const);
/** One Checkout Session of one HON one-time payment; the amount, currency and payment id must be the payment's own. */
function stripeSession(value: unknown, paymentId: string, amountMinor: number, currency: string): Record<string, unknown> {
  const session = object(value);
  const metadata = object(session.metadata ?? {});
  if (typeof session.id !== 'string' || !session.id.startsWith('cs_') || session.mode !== 'payment' || metadata.hon_pay_once_id !== paymentId
    || session.client_reference_id !== paymentId || session.amount_total !== amountMinor || session.currency !== currency.toLowerCase()) return unknown();
  return session;
}

/** Intent states that can still move to success. */
const STRIPE_OPEN_INTENT = new Set(['requires_action', 'requires_confirmation', 'requires_payment_method']);
/** A charge request is long over after ten minutes; only then does a lookup cancel what it finds open. */
const STRIPE_CANCEL_AFTER_MS = 10 * 60 * 1000;

const STRIPE_MANIFEST: SchoolPayCapabilities = Object.freeze({ bankDebit: true, offSessionRecurring: true, oneTimeCard: true, refunds: true, storedCard: true });

/**
 * Stripe Connect: accounts with the full Stripe Dashboard, Stripe-hosted onboarding, direct charges. 0784: one fixed mode per
 * instance. TEST takes only test keys and refuses live objects; LIVE (real tuition, only through the API's live tuition
 * switch) takes only live keys and refuses test objects. A connection is served only by an adapter of its own mode.
 */
export class StripeConnectTestAdapter implements SchoolPaymentAdapter {
  readonly providerCode = 'STRIPE_CONNECT' as const;
  readonly manifest = STRIPE_MANIFEST;
  readonly credentialKind = 'NONE' as const;

  constructor(private readonly secretKey: string, private readonly http: SchoolPayHttp = defaultSchoolPayHttp, readonly mode: 'TEST' | 'LIVE' = 'TEST') {
    if (mode !== 'TEST' && mode !== 'LIVE') throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED');
    if (!(mode === 'LIVE' ? /^(sk|rk)_live_[A-Za-z0-9]{10,200}$/ : /^(sk|rk)_test_[A-Za-z0-9]{10,200}$/).test(secretKey))
      throw new SchoolPaymentProviderError('PRE_SEND', mode === 'LIVE' ? 'NOT_CONFIGURED' : 'LIVE_MODE_REFUSED');
  }
  readiness(): 'READY' { return 'READY'; }

  private async call(method: 'GET' | 'POST', path: string, form?: Record<string, string>, idempotencyKey?: string, connectedAccount?: string): Promise<SchoolPayHttpResponse> {
    const response = await send(this.http, {
      method, url: `${STRIPE_API}${path}`,
      headers: { Authorization: `Bearer ${this.secretKey}`, 'Stripe-Version': '2025-03-31.basil', Accept: 'application/json',
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        ...(connectedAccount ? { 'Stripe-Account': accountRef(connectedAccount) } : {}) },
      ...(form ? { body: new URLSearchParams(form).toString() } : {}),
    });
    // 0784: an object of the other mode never counts (Stripe marks every object with livemode).
    const body = response.body && typeof response.body === 'object' && !Array.isArray(response.body) ? response.body as Record<string, unknown> : null;
    if (body && typeof body.livemode === 'boolean' && body.livemode !== (this.mode === 'LIVE')) throw new SchoolPaymentProviderError('FAILED', 'LIVE_MODE_REFUSED');
    return response;
  }

  async beginOnboarding({ connectionId, accountRef: existing, state, returnUrl }: { connectionId: string; accountRef: string | null; state: string; returnUrl: string }) {
    const back = returnWith(returnUrl, state);
    const again = returnWith(returnUrl, null);
    let account = existing;
    if (account === null) {
      // The school's own account: full Stripe Dashboard, the school pays Stripe's fees, Stripe carries losses and collects
      // requirements. No personal data is sent; the school enters it on Stripe's page. The key makes a retry return the
      // same account (Stripe keeps idempotency keys for 24 hours).
      const created = await this.call('POST', '/v1/accounts', {
        'controller[stripe_dashboard][type]': 'full', 'controller[fees][payer]': 'account', 'controller[losses][payments]': 'stripe',
        'controller[requirement_collection]': 'stripe', 'metadata[hon_connection_id]': connectionId,
      }, `hon-school-pay-account-${connectionId}`);
      if (created.status !== 200) return rejected();
      account = accountRef(object(created.body).id);
    }
    const link = await this.call('POST', '/v1/account_links', { account, type: 'account_onboarding', return_url: back, refresh_url: again });
    if (link.status !== 200) return rejected();
    return { onboardingUrl: hostedUrl(object(link.body).url, 'connect.stripe.com'), accountRef: account };
  }

  async completeOnboarding({ accountRef: existing, authorizationCode }: { connectionId: string; accountRef: string | null; authorizationCode?: string }) {
    if (!existing || authorizationCode !== undefined) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    return { accountRef: existing };
  }

  async retrieveStatus({ accountRef: ref }: { accountRef: string }): Promise<SchoolPayObservation> {
    const response = await this.call('GET', `/v1/accounts/${encodeURIComponent(ref)}`);
    const body = object(response.body);
    if (response.status === 403 || (response.status !== 200 && object(body.error ?? {}).code === 'account_invalid')) {
      return verifySchoolPayObservation({ accountRef: ref, chargesEnabled: false, payoutsEnabled: false, requirementsDue: true, reauthorizationRequired: true,
        capabilities: { bankDebit: false, offSessionRecurring: false, oneTimeCard: false, refunds: false, storedCard: false } });
    }
    if (response.status !== 200) return rejected();
    if (body.id !== ref || typeof body.charges_enabled !== 'boolean' || typeof body.payouts_enabled !== 'boolean') return unknown();
    const requirements = object(body.requirements ?? {});
    const due = (key: string) => Array.isArray(requirements[key]) && (requirements[key] as unknown[]).length > 0;
    const capabilities = object(body.capabilities ?? {});
    const card = capabilities.card_payments === 'active';
    const ach = capabilities.us_bank_account_ach_payments === 'active';
    return verifySchoolPayObservation({
      accountRef: ref, chargesEnabled: body.charges_enabled, payoutsEnabled: body.payouts_enabled,
      requirementsDue: due('currently_due') || due('past_due') || (requirements.disabled_reason !== null && requirements.disabled_reason !== undefined),
      reauthorizationRequired: false,
      capabilities: { bankDebit: ach, offSessionRecurring: card, oneTimeCard: card, refunds: card, storedCard: card },
    });
  }

  /**
   * 0321: the payer's customer lives on the school's own account (direct charges), so every saved-method call carries
   * Stripe-Account. The idempotency key makes a retried create return the same customer, never an orphan.
   */
  async ensureCustomer({ accountRef: account, billingAccountId, customerRef }: { accountRef: string; billingAccountId: string; customerRef: string | null }) {
    if (customerRef !== null) return { customerRef: providerRef(customerRef) };
    const created = await this.call('POST', '/v1/customers', { 'metadata[hon_billing_account_id]': billingAccountId },
      `hon-school-pay-customer-${account}-${billingAccountId}`, account);
    if (created.status !== 200) return rejected();
    return { customerRef: providerRef(object(created.body).id) };
  }

  /** 0321: Stripe Checkout in setup mode on the school's account; the payer enters the card or bank details on Stripe's page. */
  async beginMethodSetup({ accountRef: account, customerRef, setupId, methodKinds, state, returnUrl }: { accountRef: string; customerRef: string; setupId: string; methodKinds: readonly SchoolPayMethodKind[]; state: string; returnUrl: string }) {
    if (!methodKinds.length) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const form: Record<string, string> = { mode: 'setup', customer: providerRef(customerRef), success_url: returnWith(returnUrl, state), cancel_url: returnWith(returnUrl, null),
      'metadata[hon_setup_id]': setupId };
    [...methodKinds].sort().forEach((kind, i) => { form[`payment_method_types[${i}]`] = kind === 'CARD' ? 'card' : 'us_bank_account'; });
    const created = await this.call('POST', '/v1/checkout/sessions', form, `hon-school-pay-setup-${setupId}`, account);
    if (created.status !== 200) return rejected();
    const body = object(created.body);
    return { setupRef: providerRef(body.id), setupUrl: hostedUrl(body.url, 'checkout.stripe.com') };
  }

  /** 0321: the saved method read from Stripe with the platform key (the browser return proves nothing). */
  async retrieveMethodSetup({ accountRef: account, customerRef, setupRef }: { accountRef: string; customerRef: string; setupRef: string }): Promise<SchoolPayMethodObservation> {
    const response = await this.call('GET', `/v1/checkout/sessions/${encodeURIComponent(providerRef(setupRef))}?expand[]=setup_intent.payment_method`, undefined, undefined, account);
    if (response.status !== 200) return rejected();
    const session = object(response.body);
    if (session.id !== setupRef || session.mode !== 'setup' || session.customer !== customerRef) return unknown();
    const intent = session.setup_intent && typeof session.setup_intent === 'object' ? object(session.setup_intent) : null;
    if (session.status !== 'complete' || !intent || intent.status !== 'succeeded') throw new SchoolPaymentProviderError('FAILED', 'SETUP_INCOMPLETE');
    const method = object(intent.payment_method);
    if (method.customer !== customerRef) return unknown();
    if (method.type === 'card') {
      const card = object(method.card);
      return verifySchoolPayMethodObservation({ customerRef, methodRef: providerRef(method.id), kind: 'CARD', brand: stripeBrand(card.brand), last4: card.last4,
        expMonth: card.exp_month, expYear: card.exp_year });
    }
    if (method.type === 'us_bank_account') {
      const bank = object(method.us_bank_account);
      return verifySchoolPayMethodObservation({ customerRef, methodRef: providerRef(method.id), kind: 'US_BANK_ACCOUNT', brand: 'BANK', last4: bank.last4, expMonth: null, expYear: null });
    }
    return unknown();
  }

  /** 0321: detach a removed method from the payer's customer on the school's account. */
  async detachMethod({ accountRef: account, methodRef }: { accountRef: string; methodRef: string }): Promise<void> {
    const response = await this.call('POST', `/v1/payment_methods/${encodeURIComponent(providerRef(methodRef))}/detach`, {}, `hon-school-pay-detach-${methodRef}`, account);
    if (response.status !== 200) return rejected();
  }

  /**
   * 0337: a direct charge on the school's own account: a PaymentIntent confirmed off session with the saved method, no
   * application fee, and the attempt's idempotency key, so a resend within Stripe's 24-hour key window returns the same
   * intent. A card decline answers 402 with the intent attached; that is a FAILED observation, never UNKNOWN.
   */
  async chargeOffSession({ accountRef: account, customerRef, methodRef, methodKind, attemptId, amountMinor, currency }: SchoolPayChargeRequest): Promise<SchoolPayChargeObservation> {
    if (!Number.isInteger(amountMinor) || amountMinor < 1 || !/^[A-Z]{3}$/.test(currency)) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const response = await this.call('POST', '/v1/payment_intents', {
      amount: String(amountMinor), currency: currency.toLowerCase(), customer: providerRef(customerRef), payment_method: providerRef(methodRef),
      'payment_method_types[0]': methodKind === 'CARD' ? 'card' : 'us_bank_account', off_session: 'true', confirm: 'true',
      'metadata[hon_attempt_id]': attemptId,
    }, schoolPayChargeKey(attemptId), account);
    if (response.status === 200) return this.closed(response.body, stripeIntent(response.body, attemptId, amountMinor, currency), account, attemptId);
    const error = object(object(response.body ?? {}).error ?? {});
    if (response.status === 402) {
      if (error.payment_intent && typeof error.payment_intent === 'object') {
        const observed = stripeIntent(error.payment_intent, attemptId, amountMinor, currency);
        if (observed.outcome !== 'FAILED') return unknown();
        return this.closed(error.payment_intent, verifySchoolPayChargeObservation({ ...observed, failureClass: observed.failureClass === 'OTHER' ? stripeFailure(error) : observed.failureClass }), account, attemptId);
      }
      return verifySchoolPayChargeObservation({ outcome: 'FAILED', chargeRef: null, failureClass: stripeFailure(error), amountMinor, currency });
    }
    // A concurrent request with the same key is still running at Stripe: its outcome is not known yet.
    if (response.status === 409 || error.code === 'idempotency_key_in_use') return unknown();
    return rejected();
  }

  /**
   * 0337: the PaymentIntent Stripe holds for one attempt, found on the payer's customer by the attempt id in its metadata
   * (created from ten minutes before the attempt). More than one, or a page that might hide it, is UNKNOWN.
   */
  async findCharge({ accountRef: account, customerRef, attemptId, amountMinor, currency, createdAt }: SchoolPayChargeLookup): Promise<SchoolPayChargeObservation | null> {
    const since = Math.floor(new Date(createdAt).getTime() / 1000) - 600;
    if (!Number.isFinite(since)) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const query = new URLSearchParams({ customer: providerRef(customerRef), 'created[gte]': String(since), limit: '100' });
    const response = await this.call('GET', `/v1/payment_intents?${query.toString()}`, undefined, undefined, account);
    if (response.status !== 200) return rejected();
    const body = object(response.body);
    if (!Array.isArray(body.data)) return unknown();
    const matches = body.data.filter(row => object(object(row).metadata ?? {}).hon_attempt_id === attemptId);
    if (matches.length > 1) return unknown();
    if (matches.length === 0) return body.has_more === false ? null : unknown();
    const observed = stripeIntent(matches[0], attemptId, amountMinor, currency);
    if (observed.outcome !== 'FAILED' || !STRIPE_OPEN_INTENT.has(String(object(matches[0]).status))) return observed;
    // 5d: a failed intent still open is cancelled, but only once the request that created it is surely over.
    if (Date.now() - Date.parse(createdAt) < STRIPE_CANCEL_AFTER_MS) return unknown();
    return this.closed(matches[0], observed, account, attemptId);
  }

  /**
   * 5d (pre-live): a FAILED observation of an intent Stripe still holds open (it needs a new payment method, a
   * confirmation or the payer's authentication) is cancelled first, so it can never succeed later beside a retry. The
   * cancel has its own idempotency key; if Stripe does not confirm it, the answer is UNKNOWN and reconcile tries again.
   */
  private async closed(body: unknown, observed: SchoolPayChargeObservation, account: string, attemptId: string): Promise<SchoolPayChargeObservation> {
    if (observed.outcome !== 'FAILED' || observed.chargeRef === null || !STRIPE_OPEN_INTENT.has(String(object(body).status))) return observed;
    const cancel = await this.call('POST', `/v1/payment_intents/${providerRef(observed.chargeRef)}/cancel`, { cancellation_reason: 'abandoned' },
      `hon-school-pay-cancel-${attemptId}`, account);
    const intent = cancel.status === 200 ? object(cancel.body) : null;
    if (!intent || intent.id !== observed.chargeRef || intent.status !== 'canceled') return unknown();
    return observed;
  }

  oneTimeSurfaces(): readonly SchoolPayOnceSurface[] { return STRIPE_ONCE_SURFACES; }

  /**
   * 0529: a Checkout Session in payment mode on the school's own account (a direct charge, no application fee), card
   * only, one line with the payment's label and amount, the payment id in client_reference_id and in the session and
   * PaymentIntent metadata, the expiry HON fixed at start, and the payment's idempotency key (every parameter comes from
   * the stored start, so a resend is identical). EMBEDDED returns the client secret, HOSTED Stripe's checkout URL.
   */
  async beginOneTimePayment({ accountRef: account, paymentId, amountMinor, currency, label, payerEmail, surface, returnUrl, providerExpiresAt }: SchoolPayOnceRequest): Promise<SchoolPayOnceSession> {
    const expires = Math.floor(Date.parse(providerExpiresAt) / 1000);
    if (!Number.isInteger(amountMinor) || amountMinor < 1 || !/^[A-Z]{3}$/.test(currency) || !Number.isFinite(expires) || !label || label.length > 120) {
      throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    }
    const back = returnWith(returnUrl, null);
    const form: Record<string, string> = {
      mode: 'payment', ui_mode: surface === 'EMBEDDED' ? 'embedded' : 'hosted', 'payment_method_types[0]': 'card',
      'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': currency.toLowerCase(), 'line_items[0][price_data][unit_amount]': String(amountMinor),
      'line_items[0][price_data][product_data][name]': label, client_reference_id: paymentId, 'metadata[hon_pay_once_id]': paymentId,
      'payment_intent_data[metadata][hon_pay_once_id]': paymentId, expires_at: String(expires),
      // EMBEDDED stays on the page for a card payment (if_required), so a kiosk tablet keeps its in-memory state; return_url is
      // only for a payment method that must redirect.
      ...(surface === 'EMBEDDED' ? { return_url: back, redirect_on_completion: 'if_required' } : { success_url: back, cancel_url: back }),
      ...(payerEmail ? { customer_email: payerEmail } : {}),
    };
    const response = await this.call('POST', '/v1/checkout/sessions', form, schoolPayOnceKey(paymentId), account);
    if (response.status === 409) return unknown();
    if (response.status !== 200) return rejected();
    const session = stripeSession(response.body, paymentId, amountMinor, currency);
    if (session.status !== 'open') return unknown();
    if (surface === 'EMBEDDED') {
      if (typeof session.client_secret !== 'string' || !TOKEN.test(session.client_secret)) return unknown();
      return { sessionRef: providerRef(session.id), clientSecret: session.client_secret, url: null };
    }
    return { sessionRef: providerRef(session.id), clientSecret: null, url: hostedUrl(session.url, 'checkout.stripe.com') };
  }

  /** 0529: the session as Stripe holds it. complete + paid is SUCCEEDED with its PaymentIntent; complete + unpaid PROCESSING. */
  async findOneTimePayment({ accountRef: account, paymentId, sessionRef, amountMinor, currency }: SchoolPayOnceLookup): Promise<SchoolPayOnceObservation> {
    const response = await this.call('GET', `/v1/checkout/sessions/${encodeURIComponent(providerRef(sessionRef))}`, undefined, undefined, account);
    if (response.status !== 200) return rejected();
    const session = stripeSession(response.body, paymentId, amountMinor, currency);
    if (session.id !== sessionRef) return unknown();
    const base = { sessionRef, amountMinor, currency, failureClass: null };
    if (session.status === 'open') return verifySchoolPayOnceObservation({ ...base, outcome: 'OPEN', paymentRef: null });
    if (session.status === 'expired') return verifySchoolPayOnceObservation({ ...base, outcome: 'EXPIRED', paymentRef: null });
    if (session.status !== 'complete') return unknown();
    if (session.payment_status === 'unpaid') return verifySchoolPayOnceObservation({ ...base, outcome: 'PROCESSING', paymentRef: null });
    if (session.payment_status !== 'paid') return unknown();
    const intent = typeof session.payment_intent === 'string' ? session.payment_intent : object(session.payment_intent ?? null).id;
    if (typeof intent !== 'string' || !intent.startsWith('pi_')) return unknown();
    return verifySchoolPayOnceObservation({ ...base, outcome: 'SUCCEEDED', paymentRef: providerRef(intent) });
  }

  /** 0529: expire an open session. Stripe answers 400 for a session that is no longer open; the caller retrieves it next. */
  async expireOneTimePayment({ accountRef: account, sessionRef }: SchoolPayOnceLookup): Promise<void> {
    const response = await this.call('POST', `/v1/checkout/sessions/${encodeURIComponent(providerRef(sessionRef))}/expire`, {}, undefined, account);
    if (response.status === 200 || response.status === 400) return;
    return rejected();
  }

  /** A full-dashboard account is the school's: the platform's secret key cannot revoke it, and HON never deletes it. */
  async disconnect(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'REVOKE_NOT_SUPPORTED'); }
}

/** Square idempotency keys are at most 45 characters: a short kind and the id's 32 hex digits (or the setup ref). */
const squareKey = (kind: string, id: string): string => `hon-${kind}-${id.replaceAll('-', '').slice(0, 38)}`;
const SQUARE_BRANDS: Record<string, SchoolPayCardBrand> = { VISA: 'VISA', MASTERCARD: 'MASTERCARD', AMERICAN_EXPRESS: 'AMEX', DISCOVER: 'DISCOVER', DISCOVER_DINERS: 'DINERS', JCB: 'JCB', CHINA_UNIONPAY: 'UNIONPAY' };
/** A Square error answer: 401/403 and 4xx are refusals; anything else stays UNKNOWN (send() already made 5xx/429 UNKNOWN). */
function squareRefused(response: SchoolPayHttpResponse): never {
  if (response.status >= 400 && response.status < 500) return rejected();
  return unknown();
}
/** Square payment error codes to HON's failure classes. */
function squareFailure(errors: Record<string, unknown>[]): SchoolPayChargeFailureClass {
  const codes = errors.map(e => String(e.code ?? ''));
  if (codes.includes('INSUFFICIENT_FUNDS')) return 'INSUFFICIENT_FUNDS';
  if (codes.some(c => c === 'CARD_EXPIRED' || c === 'INVALID_EXPIRATION' || c === 'EXPIRATION_FAILURE')) return 'EXPIRED_CARD';
  if (codes.some(c => c === 'CARD_DECLINED_VERIFICATION_REQUIRED' || c === 'BUYER_VERIFICATION_REQUIRED')) return 'AUTHENTICATION_REQUIRED';
  if (codes.some(c => ['GENERIC_DECLINE', 'CARD_DECLINED', 'CVV_FAILURE', 'ADDRESS_VERIFICATION_FAILURE', 'INVALID_ACCOUNT', 'CARD_NOT_SUPPORTED', 'CARD_DECLINED_CALL_ISSUER',
    'TRANSACTION_LIMIT', 'VOICE_FAILURE', 'PAN_FAILURE', 'ALLOWABLE_PIN_TRIES_EXCEEDED', 'INVALID_CARD', 'BLOCKED_BY_BLOCKLIST'].includes(c))) return 'DECLINED';
  return 'OTHER';
}
/** One Square payment of one attempt, as an observation; reference, amount and currency must be the attempt's own. */
function squarePayment(value: unknown, attemptId: string, amountMinor: number, currency: string): SchoolPayChargeObservation {
  const payment = object(value);
  const money = object(payment.amount_money ?? {});
  if (payment.reference_id !== attemptId || money.amount !== amountMinor || money.currency !== currency) return unknown();
  const base = { chargeRef: providerRef(payment.id), amountMinor, currency };
  switch (payment.status) {
    case 'COMPLETED': return verifySchoolPayChargeObservation({ ...base, outcome: 'SUCCEEDED', failureClass: null });
    case 'APPROVED': case 'PENDING': return verifySchoolPayChargeObservation({ ...base, outcome: 'PROCESSING', failureClass: null });
    case 'FAILED': case 'CANCELED': return verifySchoolPayChargeObservation({ ...base, outcome: 'FAILED', failureClass: 'OTHER' });
    default: return unknown();
  }
}

const SQUARE_MANIFEST: SchoolPayCapabilities = Object.freeze({ bankDebit: false, offSessionRecurring: true, oneTimeCard: true, refunds: true, storedCard: true });
/**
 * Live Square saves cards and charges them (SQ-2, 0816) and takes one-time card payments through payment links (SQ-3,
 * 0817). Refunds are not built, so a live connection never claims them.
 */
const SQUARE_LIVE_MANIFEST: SchoolPayCapabilities = Object.freeze({ bankDebit: false, offSessionRecurring: true, oneTimeCard: true, refunds: false, storedCard: true });

/**
 * Square: OAuth code flow into the school's own seller account; tokens go to the vault. One fixed mode per instance (SQ-1,
 * 0815): TEST takes only sandbox app keys and talks only to Square's sandbox; LIVE (real tuition, only through the API's
 * live tuition switch) takes only production app keys and talks only to Square's production host.
 */
export class SquareAdapter implements SchoolPaymentAdapter {
  readonly providerCode = 'SQUARE' as const;
  readonly manifest: SchoolPayCapabilities;
  readonly credentialKind = 'OAUTH_TOKENS' as const;
  private readonly host: string;

  constructor(private readonly applicationId: string, private readonly applicationSecret: string,
    private readonly http: SchoolPayHttp = defaultSchoolPayHttp, private readonly now: () => Date = () => new Date(), readonly mode: 'TEST' | 'LIVE' = 'TEST') {
    if (mode !== 'TEST' && mode !== 'LIVE') throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED');
    const [id, secret] = mode === 'LIVE' ? ['sq0idp-', 'sq0csp-'] : ['sandbox-sq0idb-', 'sandbox-sq0csb-'];
    if (!new RegExp(`^${id}[A-Za-z0-9_-]{10,100}$`).test(applicationId) || !new RegExp(`^${secret}[A-Za-z0-9_-]{10,200}$`).test(applicationSecret)) {
      throw new SchoolPaymentProviderError('PRE_SEND', mode === 'LIVE' ? 'NOT_CONFIGURED' : 'LIVE_MODE_REFUSED');
    }
    this.host = mode === 'LIVE' ? SQUARE_PRODUCTION : SQUARE_SANDBOX;
    this.manifest = mode === 'LIVE' ? SQUARE_LIVE_MANIFEST : SQUARE_MANIFEST;
  }
  readiness(): 'READY' { return 'READY'; }

  private call(method: 'GET' | 'POST' | 'DELETE', path: string, authorization: string | null, body?: Record<string, unknown>): Promise<SchoolPayHttpResponse> {
    return send(this.http, {
      method, url: `${this.host}${path}`,
      headers: { ...(authorization === null ? {} : { Authorization: authorization }), 'Square-Version': SQUARE_VERSION, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  private credentialFrom(response: SchoolPayHttpResponse, expectedMerchant?: string): { accountRef: string; credential: SchoolPayCredential } {
    if (response.status === 400 || response.status === 401 || response.status === 403) return rejected();
    if (response.status !== 200) return unknown();
    const body = object(response.body);
    const merchant = accountRef(body.merchant_id);
    if (expectedMerchant !== undefined && merchant !== expectedMerchant) return unknown();
    const expires = typeof body.expires_at === 'string' ? new Date(body.expires_at) : null;
    if (typeof body.access_token !== 'string' || !TOKEN.test(body.access_token) || typeof body.refresh_token !== 'string' || !TOKEN.test(body.refresh_token)
      || !expires || Number.isNaN(expires.getTime())) return unknown();
    return { accountRef: merchant, credential: { accessToken: body.access_token, refreshToken: body.refresh_token, accessExpiresAt: expires.toISOString() } };
  }

  async beginOnboarding({ state, returnUrl }: { connectionId: string; accountRef: string | null; state: string; returnUrl: string }) {
    returnWith(returnUrl, state); // the redirect itself is the one set in the Square app
    const url = new URL(`${this.host}/oauth2/authorize`);
    url.searchParams.set('client_id', this.applicationId);
    url.searchParams.set('scope', SQUARE_SCOPES);
    url.searchParams.set('session', 'false');
    url.searchParams.set('state', state);
    return { onboardingUrl: url.toString(), accountRef: null };
  }

  async completeOnboarding({ authorizationCode }: { connectionId: string; accountRef: string | null; authorizationCode?: string }) {
    if (authorizationCode === undefined) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const response = await this.call('POST', '/oauth2/token', null, {
      client_id: this.applicationId, client_secret: this.applicationSecret, grant_type: 'authorization_code', code: authorizationCode,
    });
    return this.credentialFrom(response);
  }

  needsRenewal(credential: SchoolPayCredential): boolean {
    return new Date(credential.accessExpiresAt).getTime() - this.now().getTime() < RENEW_WITHIN_MS;
  }

  async renewCredential({ accountRef: ref, credential }: { accountRef: string; credential: SchoolPayCredential }): Promise<SchoolPayCredential> {
    const response = await this.call('POST', '/oauth2/token', null, {
      client_id: this.applicationId, client_secret: this.applicationSecret, grant_type: 'refresh_token', refresh_token: credential.refreshToken,
    });
    // A seller who revoked HON (or a dead refresh token) answers 401 or invalid_grant: that is a known outcome, not UNKNOWN.
    if (response.status === 401 || (response.status === 400 && grantInvalid(response.body))) throw new SchoolPaymentProviderError('FAILED', 'GRANT_REVOKED');
    return this.credentialFrom(response, ref).credential;
  }

  async retrieveStatus({ accountRef: ref, credential }: { accountRef: string; credential?: SchoolPayCredential }): Promise<SchoolPayObservation> {
    if (!credential) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const bearer = `Bearer ${credential.accessToken}`;
    const revoked = () => verifySchoolPayObservation({ accountRef: ref, chargesEnabled: false, payoutsEnabled: false, requirementsDue: true, reauthorizationRequired: true,
      capabilities: { bankDebit: false, offSessionRecurring: false, oneTimeCard: false, refunds: false, storedCard: false } });
    const merchantResponse = await this.call('GET', `/v2/merchants/${encodeURIComponent(ref)}`, bearer);
    if (merchantResponse.status === 401) return revoked();
    if (merchantResponse.status !== 200) return rejected();
    const merchant = object(object(merchantResponse.body).merchant);
    if (merchant.id !== ref || typeof merchant.status !== 'string') return unknown();
    const locationsResponse = await this.call('GET', '/v2/locations', bearer);
    if (locationsResponse.status === 401) return revoked();
    if (locationsResponse.status !== 200) return rejected();
    const locations = object(locationsResponse.body).locations ?? [];
    if (!Array.isArray(locations)) return unknown();
    const cardLocation = locations.some(l => { const row = object(l); return row.status === 'ACTIVE' && Array.isArray(row.capabilities) && row.capabilities.includes('CREDIT_CARD_PROCESSING'); });
    const active = merchant.status === 'ACTIVE';
    const charges = active && cardLocation;
    return verifySchoolPayObservation({
      accountRef: ref, chargesEnabled: charges, payoutsEnabled: active, requirementsDue: !charges, reauthorizationRequired: false,
      capabilities: { bankDebit: false, offSessionRecurring: charges, oneTimeCard: charges, refunds: charges, storedCard: charges },
    });
  }

  /** SQ-2 (0816): the seller's bearer token; every card and payment call needs it. */
  private bearer(credential: SchoolPayCredential | undefined): string {
    if (!credential || !TOKEN.test(credential.accessToken)) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    return `Bearer ${credential.accessToken}`;
  }

  /** SQ-2: the payer's customer on the school's seller account, tagged with HON's billing account (a retry returns the same one). */
  async ensureCustomer({ billingAccountId, customerRef, credential }: { accountRef: string; billingAccountId: string; customerRef: string | null; credential?: SchoolPayCredential }) {
    const bearer = this.bearer(credential);
    if (customerRef !== null) return { customerRef: providerRef(customerRef) };
    const response = await this.call('POST', '/v2/customers', bearer, { idempotency_key: squareKey('u', billingAccountId), reference_id: billingAccountId });
    if (response.status !== 200) return squareRefused(response);
    const customer = object(object(response.body).customer);
    if (customer.reference_id !== billingAccountId) return unknown();
    return { customerRef: providerRef(customer.id) };
  }

  /**
   * SQ-2: Square has no hosted save-card page, so the "setup page" is HON's own return page with Square's Web Payments SDK
   * (application id and a card-capable location of the seller; both are public). The card token the SDK makes goes to
   * attachCard; the setup reference is fixed per setup and tags the saved card, so retrieval finds exactly that card.
   */
  async beginMethodSetup({ setupId, methodKinds, state, returnUrl, credential }: { accountRef: string; customerRef: string; setupId: string; methodKinds: readonly SchoolPayMethodKind[]; state: string; returnUrl: string; credential?: SchoolPayCredential }) {
    if (methodKinds.length !== 1 || methodKinds[0] !== 'CARD') throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const location = await this.cardLocation(this.bearer(credential));
    const url = new URL(returnWith(returnUrl, state));
    url.searchParams.set('squareCard', this.mode === 'LIVE' ? 'production' : 'sandbox');
    url.searchParams.set('squareApp', this.applicationId);
    url.searchParams.set('squareLocation', location);
    return { setupRef: `sqsetup_${setupId.replaceAll('-', '')}`, setupUrl: url.toString() };
  }

  /** The seller's first active location that takes cards (every card payment and saved card is made there). */
  private async cardLocation(bearer: string): Promise<string> {
    const response = await this.call('GET', '/v2/locations', bearer);
    if (response.status !== 200) return squareRefused(response);
    const locations = object(response.body).locations ?? [];
    if (!Array.isArray(locations)) return unknown();
    const location = locations.map(object).find(l => l.status === 'ACTIVE' && Array.isArray(l.capabilities) && l.capabilities.includes('CREDIT_CARD_PROCESSING'));
    if (!location) return rejected();
    return accountRef(location.id);
  }

  /** SQ-2: save the browser's one-time card token as a card on file of the payer, tagged with the setup. A decline is FAILED. */
  async attachCard({ customerRef, setupRef, sourceId, credential }: { accountRef: string; customerRef: string; setupRef: string; sourceId: string; credential?: SchoolPayCredential }): Promise<void> {
    const bearer = this.bearer(credential);
    const response = await this.call('POST', '/v2/cards', bearer, {
      idempotency_key: squareKey('k', providerRef(setupRef)), source_id: sourceId,
      card: { customer_id: providerRef(customerRef), reference_id: providerRef(setupRef) },
    });
    if (response.status !== 200) return squareRefused(response);
    const card = object(object(response.body).card);
    if (card.customer_id !== customerRef || card.reference_id !== setupRef) return unknown();
  }

  /** SQ-2: the saved card of one setup, read from Square with the seller's token (the browser return proves nothing). */
  async retrieveMethodSetup({ customerRef, setupRef, credential }: { accountRef: string; customerRef: string; setupRef: string; credential?: SchoolPayCredential }): Promise<SchoolPayMethodObservation> {
    const bearer = this.bearer(credential);
    const query = new URLSearchParams({ customer_id: providerRef(customerRef), reference_id: providerRef(setupRef) });
    const response = await this.call('GET', `/v2/cards?${query.toString()}`, bearer);
    if (response.status !== 200) return squareRefused(response);
    const cards = object(response.body).cards ?? [];
    if (!Array.isArray(cards)) return unknown();
    const mine = cards.map(object).filter(c => c.customer_id === customerRef && c.reference_id === setupRef && c.enabled === true);
    if (mine.length === 0) throw new SchoolPaymentProviderError('FAILED', 'SETUP_INCOMPLETE');
    if (mine.length > 1) return unknown();
    const card = mine[0]!;
    return verifySchoolPayMethodObservation({ customerRef, methodRef: providerRef(card.id), kind: 'CARD', brand: SQUARE_BRANDS[String(card.card_brand)] ?? 'OTHER',
      last4: card.last_4, expMonth: card.exp_month, expYear: card.exp_year });
  }

  /** SQ-2: disable a removed card on file (Square keeps it disabled; it can never be charged again). */
  async detachMethod({ methodRef, credential }: { accountRef: string; methodRef: string; credential?: SchoolPayCredential }): Promise<void> {
    const response = await this.call('POST', `/v2/cards/${encodeURIComponent(providerRef(methodRef))}/disable`, this.bearer(credential), {});
    if (response.status !== 200) return squareRefused(response);
  }

  /**
   * SQ-2: one merchant-initiated payment of a card on file on the school's own seller account (no app fee), completed at
   * once, with the attempt id as reference and a per-attempt idempotency key, so a resend returns the same payment. A
   * card decline is a FAILED observation (with the failed payment's id when Square gives one), never UNKNOWN.
   */
  async chargeOffSession({ customerRef, methodRef, methodKind, attemptId, amountMinor, currency, credential }: SchoolPayChargeRequest): Promise<SchoolPayChargeObservation> {
    if (methodKind !== 'CARD' || !Number.isInteger(amountMinor) || amountMinor < 1 || !/^[A-Z]{3}$/.test(currency)) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const response = await this.call('POST', '/v2/payments', this.bearer(credential), {
      idempotency_key: squareKey('c', attemptId), source_id: providerRef(methodRef), customer_id: providerRef(customerRef),
      amount_money: { amount: amountMinor, currency }, autocomplete: true, reference_id: attemptId,
      customer_details: { customer_initiated: false, seller_keyed_in: false },
    });
    const body = response.body && typeof response.body === 'object' ? response.body as Record<string, unknown> : {};
    if (response.status === 200) return squarePayment(body.payment, attemptId, amountMinor, currency);
    const errors = Array.isArray(body.errors) ? body.errors.map(object) : [];
    if (errors.some(e => e.category === 'PAYMENT_METHOD_ERROR')) {
      const payment = body.payment && typeof body.payment === 'object' ? squarePayment(body.payment, attemptId, amountMinor, currency) : null;
      if (payment && payment.outcome !== 'FAILED') return unknown();
      return verifySchoolPayChargeObservation({ outcome: 'FAILED', chargeRef: payment?.chargeRef ?? null, failureClass: squareFailure(errors), amountMinor, currency });
    }
    return squareRefused(response);
  }

  /**
   * SQ-2: the payment Square holds for one attempt, found by its reference id among the seller's payments made from ten
   * minutes before the attempt to a day after it (a resend inside the key window lands there). Two matches, or a page
   * that might hide one, is UNKNOWN.
   */
  async findCharge({ attemptId, amountMinor, currency, createdAt, credential }: SchoolPayChargeLookup): Promise<SchoolPayChargeObservation | null> {
    const since = Date.parse(createdAt) - 600_000;
    if (!Number.isFinite(since)) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const bearer = this.bearer(credential);
    const matches: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const query = new URLSearchParams({ begin_time: new Date(since).toISOString(), end_time: new Date(since + 600_000 + 86_400_000).toISOString(),
        sort_order: 'ASC', limit: '100', ...(cursor ? { cursor } : {}) });
      const response = await this.call('GET', `/v2/payments?${query.toString()}`, bearer);
      if (response.status !== 200) return squareRefused(response);
      const body = object(response.body ?? {});
      const payments = body.payments ?? [];
      if (!Array.isArray(payments)) return unknown();
      matches.push(...payments.map(object).filter(p => p.reference_id === attemptId));
      cursor = typeof body.cursor === 'string' && body.cursor ? body.cursor : null;
      if (!cursor) break;
    }
    if (cursor || matches.length > 1) return unknown();
    return matches.length ? squarePayment(matches[0], attemptId, amountMinor, currency) : null;
  }
  /** A payment link's page is Square's own (square.link in production, sandbox.square.link in the sandbox). */
  oneTimeSurfaces(): readonly SchoolPayOnceSurface[] { return ['HOSTED']; }

  /**
   * SQ-3 (0817): a one-time payment is a Square payment link on the seller's card location: one line for the payment's
   * label and amount, the order tagged with the payment id, back to HON after paying, with a per-payment idempotency key
   * so a resend gets the same link. The session reference keeps the link and its order (`link:order`).
   */
  async beginOneTimePayment({ paymentId, amountMinor, currency, label, payerEmail, surface, returnUrl, credential }: SchoolPayOnceRequest): Promise<SchoolPayOnceSession> {
    if (surface !== 'HOSTED' || !Number.isInteger(amountMinor) || amountMinor < 1 || !/^[A-Z]{3}$/.test(currency) || !label || label.length > 120) {
      throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    }
    const back = returnWith(returnUrl, null), bearer = this.bearer(credential);
    const location = await this.cardLocation(bearer);
    const response = await this.call('POST', '/v2/online-checkout/payment-links', bearer, {
      idempotency_key: squareKey('o', paymentId),
      order: { location_id: location, reference_id: paymentId, line_items: [{ name: label, quantity: '1', base_price_money: { amount: amountMinor, currency } }] },
      checkout_options: { redirect_url: back, allow_tipping: false },
      ...(payerEmail ? { pre_populated_data: { buyer_email: payerEmail } } : {}),
    });
    if (response.status !== 200) return squareRefused(response);
    const link = object(object(response.body).payment_link);
    if (typeof link.id !== 'string' || typeof link.order_id !== 'string') return unknown();
    return { sessionRef: `${providerRef(link.id)}:${providerRef(link.order_id)}`, clientSecret: null,
      url: hostedUrl(link.url, this.mode === 'LIVE' ? 'square.link' : 'sandbox.square.link') };
  }

  private static parts(sessionRef: string): { link: string; order: string } {
    const [link, order, rest] = providerRef(sessionRef).split(':');
    if (!link || !order || rest !== undefined) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    return { link, order };
  }

  /**
   * SQ-3: the link's order as Square holds it, which must be this payment's (reference, amount, currency). A tender is the
   * payer's payment, read for its status; no tender is still payable (OPEN) or closed unpaid (a cancelled order: EXPIRED).
   */
  async findOneTimePayment({ paymentId, sessionRef, amountMinor, currency, credential }: SchoolPayOnceLookup): Promise<SchoolPayOnceObservation> {
    const { order: orderId } = SquareAdapter.parts(sessionRef), bearer = this.bearer(credential);
    const response = await this.call('GET', `/v2/orders/${encodeURIComponent(orderId)}`, bearer);
    if (response.status !== 200) return squareRefused(response);
    const order = object(object(response.body).order);
    const total = object(order.total_money ?? {});
    if (order.id !== orderId || order.reference_id !== paymentId || total.amount !== amountMinor || total.currency !== currency) return unknown();
    const tenders = order.tenders ?? [];
    if (!Array.isArray(tenders) || tenders.length > 1) return unknown();
    const base = { sessionRef, amountMinor, currency, failureClass: null, paymentRef: null };
    if (tenders.length === 0) {
      if (order.state === 'OPEN' || order.state === 'DRAFT') return verifySchoolPayOnceObservation({ ...base, outcome: 'OPEN' });
      if (order.state === 'CANCELED') return verifySchoolPayOnceObservation({ ...base, outcome: 'EXPIRED' });
      return unknown();
    }
    const paymentRef = object(tenders[0]).payment_id;
    if (typeof paymentRef !== 'string') return unknown();
    const paid = await this.call('GET', `/v2/payments/${encodeURIComponent(providerRef(paymentRef))}`, bearer);
    if (paid.status !== 200) return squareRefused(paid);
    const payment = object(object(paid.body).payment), money = object(payment.amount_money ?? {});
    if (payment.id !== paymentRef || payment.order_id !== orderId || money.amount !== amountMinor || money.currency !== currency) return unknown();
    if (payment.status === 'COMPLETED') return verifySchoolPayOnceObservation({ ...base, outcome: 'SUCCEEDED', paymentRef: providerRef(paymentRef) });
    if (payment.status === 'APPROVED' || payment.status === 'PENDING') return verifySchoolPayOnceObservation({ ...base, outcome: 'PROCESSING' });
    return unknown();
  }

  /** SQ-3: delete the link (Square cancels its unpaid order). A link already gone answers 404; the caller retrieves the order next. */
  async expireOneTimePayment({ sessionRef, credential }: SchoolPayOnceLookup): Promise<void> {
    const { link } = SquareAdapter.parts(sessionRef);
    const response = await this.call('DELETE', `/v2/online-checkout/payment-links/${encodeURIComponent(link)}`, this.bearer(credential));
    if (response.status === 200 || response.status === 404) return;
    return squareRefused(response);
  }

  /** Revokes this application's access to the merchant (all its tokens). The seller account itself stays. */
  async disconnect({ accountRef: ref }: { accountRef: string }): Promise<void> {
    const response = await this.call('POST', '/oauth2/revoke', `Client ${this.applicationSecret}`, { client_id: this.applicationId, merchant_id: ref });
    if (response.status !== 200 || object(response.body).success !== true) return rejected();
  }
}
