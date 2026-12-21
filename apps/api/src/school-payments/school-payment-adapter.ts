import { createHash } from 'node:crypto';
import {
  NO_SCHOOL_PAY_CAPABILITIES,
  SCHOOL_PAY_PROVIDER_CODES,
  verifySchoolPayMethodObservation,
  verifySchoolPayObservation,
  verifySchoolPayChargeObservation,
  verifySchoolPayOnceObservation,
  type SchoolPayCapabilities,
  type SchoolPayChargeFailureClass,
  type SchoolPayChargeObservation,
  type SchoolPayMethodKind,
  type SchoolPayMethodObservation,
  type SchoolPayObservation,
  type SchoolPayOnceObservation,
  type SchoolPayOnceSurface,
  type SchoolPayProviderCode,
} from '@hon/contracts';
import type { SchoolPayCredential } from './school-payment-vault.js';
import { schoolPaymentVaultFromEnvironment } from './school-payment-vault.js';
import { SquareAdapter, StripeConnectTestAdapter } from './school-payment-sandbox-adapters.js';

/**
 * B-TUI-2 provider seam for SCHOOL payments (tuition), separate from the SaaS PAYMENT_PROVIDER_ADAPTER: HON's own money
 * never uses these adapters and these adapters never touch HON's SaaS account, keys or webhooks. Every provider-specific
 * call lives behind this interface, so HON's own processor later is one more adapter. TEST/SANDBOX MODE ONLY. HON takes
 * no fee on any school payment, so no adapter ever sends an application fee.
 */
export interface SchoolPaymentAdapter {
  readonly providerCode: SchoolPayProviderCode;
  /** 0784: TEST (sandbox) or LIVE (real tuition). A connection is served only by an adapter of its own mode. */
  readonly mode: 'TEST' | 'LIVE';
  /** What the adapter can do at all; the provider's own status narrows it per connection. */
  readonly manifest: SchoolPayCapabilities;
  /** OAUTH_TOKENS: the provider gives per-school tokens that HON keeps sealed in the 0320 vault. NONE: the platform key is enough. */
  readonly credentialKind: 'NONE' | 'OAUTH_TOKENS';
  readiness(): 'READY' | 'NOT_CONFIGURED';
  /** A hosted onboarding (Stripe Account Link) or authorization (Square OAuth) URL that returns to `returnUrl` with `state`. */
  beginOnboarding(input: { connectionId: string; accountRef: string | null; state: string; returnUrl: string }): Promise<{ onboardingUrl: string; accountRef: string | null }>;
  /** After the school returns: the provider account the school authorized (Square exchanges the authorization code). */
  completeOnboarding(input: { connectionId: string; accountRef: string | null; authorizationCode?: string }): Promise<{ accountRef: string; credential?: SchoolPayCredential }>;
  /** Authenticated retrieval of the account's status. Never derived from a browser return. */
  retrieveStatus(input: { accountRef: string; credential?: SchoolPayCredential }): Promise<SchoolPayObservation>;
  /** OAUTH_TOKENS providers: whether the access token should be renewed before use, and the renewal. */
  needsRenewal?(credential: SchoolPayCredential): boolean;
  renewCredential?(input: { accountRef: string; credential: SchoolPayCredential }): Promise<SchoolPayCredential>;
  /** Revoke HON's access to the school's account; the school's own account and objects stay. */
  disconnect(input: { accountRef: string }): Promise<void>;
  /** 0321: the payer's customer on the school's account (created once; an existing reference is returned as is). */
  ensureCustomer(input: { accountRef: string; billingAccountId: string; customerRef: string | null; credential?: SchoolPayCredential }): Promise<{ customerRef: string }>;
  /**
   * 0321: a hosted page where the payer enters a card or bank account (Stripe SetupIntent / Checkout setup mode, Square Web
   * Payments SDK card on file) that returns to `returnUrl` with `state`. The card number never reaches HON.
   */
  beginMethodSetup(input: { accountRef: string; customerRef: string; setupId: string; methodKinds: readonly SchoolPayMethodKind[]; state: string; returnUrl: string; credential?: SchoolPayCredential }): Promise<{ setupRef: string; setupUrl: string }>;
  /**
   * SQ-2 (0816): providers whose card form runs on HON's own page (Square Web Payments SDK) save the browser's one-time card
   * token to the payer's customer here, tagged with the setup. Hosted-page providers do not have this step.
   */
  attachCard?(input: { accountRef: string; customerRef: string; setupRef: string; sourceId: string; credential?: SchoolPayCredential }): Promise<void>;
  /** 0321: authenticated retrieval of the saved method of one setup; never derived from a browser return. */
  retrieveMethodSetup(input: { accountRef: string; customerRef: string; setupRef: string; credential?: SchoolPayCredential }): Promise<SchoolPayMethodObservation>;
  /** 0321: detach a removed method from the payer's customer at the provider. */
  detachMethod(input: { accountRef: string; methodRef: string; credential?: SchoolPayCredential }): Promise<void>;
  /**
   * 0337: one off-session charge of a saved method on the school's account (a direct charge; no application fee), with the
   * provider idempotency key hon-school-pay-charge-<attemptId>, so a resend never charges twice while the provider keeps
   * the key. A decline is a FAILED observation; anything ambiguous throws UNKNOWN.
   */
  chargeOffSession(input: SchoolPayChargeRequest): Promise<SchoolPayChargeObservation>;
  /** 0337: the provider's own record of the charge made for one attempt, or null when the provider has none. */
  findCharge(input: SchoolPayChargeLookup): Promise<SchoolPayChargeObservation | null>;
  /** 0529: the surfaces this adapter can show a one-time payment on in this environment (none: not offered). */
  oneTimeSurfaces(): readonly SchoolPayOnceSurface[];
  /**
   * 0529: create (or, with the same idempotency key hon-school-pay-once-<paymentId> and the same parameters, get back) the
   * provider session of one one-time payment on the school's account: a direct charge, no application fee.
   */
  beginOneTimePayment(input: SchoolPayOnceRequest): Promise<SchoolPayOnceSession>;
  /** 0529: authenticated retrieval of one session; never derived from a browser return. */
  findOneTimePayment(input: SchoolPayOnceLookup): Promise<SchoolPayOnceObservation>;
  /** 0529: close an open session so it can no longer be paid. A session that is already closed is not an error. */
  expireOneTimePayment(input: SchoolPayOnceLookup): Promise<void>;
}

export interface SchoolPayOnceRequest {
  accountRef: string; paymentId: string; amountMinor: number; currency: string; label: string; payerEmail: string | null;
  surface: SchoolPayOnceSurface; returnUrl: string; providerExpiresAt: string;
  /** SQ-3 (0817): the school's opened token, for a provider that acts with one (Square). */
  credential?: SchoolPayCredential;
}
export interface SchoolPayOnceSession { sessionRef: string; clientSecret: string | null; url: string | null }
export interface SchoolPayOnceLookup { accountRef: string; paymentId: string; sessionRef: string; amountMinor: number; currency: string; credential?: SchoolPayCredential }
/** The provider idempotency key of one one-time payment. */
export const schoolPayOnceKey = (paymentId: string): string => `hon-school-pay-once-${paymentId}`;

export interface SchoolPayChargeRequest {
  accountRef: string; customerRef: string; methodRef: string; methodKind: SchoolPayMethodKind; attemptId: string; amountMinor: number; currency: string;
  /** SQ-2 (0816): the school's opened OAuth token for OAUTH_TOKENS providers. */
  credential?: SchoolPayCredential;
}
export interface SchoolPayChargeLookup { accountRef: string; customerRef: string; attemptId: string; amountMinor: number; currency: string; createdAt: string; credential?: SchoolPayCredential }
/** The provider idempotency key of one charge attempt. */
export const schoolPayChargeKey = (attemptId: string): string => `hon-school-pay-charge-${attemptId}`;

/** PRE_SEND: nothing reached the provider. FAILED: the provider refused. UNKNOWN: it may have acted. */
export class SchoolPaymentProviderError extends Error {
  constructor(readonly outcome: 'PRE_SEND' | 'FAILED' | 'UNKNOWN',
    readonly reason: 'NOT_CONFIGURED' | 'LIVE_MODE_REFUSED' | 'INVALID_REQUEST' | 'PROVIDER_REJECTED' | 'PROVIDER_UNKNOWN' | 'REVOKE_NOT_SUPPORTED' | 'SETUP_INCOMPLETE'
      /** The school withdrew HON's access (a renewal answered 401 or invalid_grant): record reauthorization required. */
      | 'GRANT_REVOKED') { super(reason); }
}

export const SCHOOL_PAYMENT_ADAPTERS = Symbol('SCHOOL_PAYMENT_ADAPTERS');

/** Every call refused before sending: the provider has no test credentials in this environment. */
export class UnconfiguredSchoolPaymentAdapter implements SchoolPaymentAdapter {
  readonly mode = 'TEST' as const;
  readonly manifest = NO_SCHOOL_PAY_CAPABILITIES;
  readonly credentialKind = 'NONE' as const;
  constructor(readonly providerCode: SchoolPayProviderCode) {}
  readiness(): 'NOT_CONFIGURED' { return 'NOT_CONFIGURED'; }
  async beginOnboarding(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async completeOnboarding(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async retrieveStatus(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async disconnect(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async ensureCustomer(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async beginMethodSetup(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async retrieveMethodSetup(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async detachMethod(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async chargeOffSession(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async findCharge(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  oneTimeSurfaces(): readonly SchoolPayOnceSurface[] { return []; }
  async beginOneTimePayment(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async findOneTimePayment(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
  async expireOneTimePayment(): Promise<never> { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
}

const ALL: SchoolPayCapabilities = Object.freeze({ bankDebit: true, offSessionRecurring: true, oneTimeCard: true, refunds: true, storedCard: true });

export interface SimulatedAccountStatus { chargesEnabled: boolean; payoutsEnabled: boolean; requirementsDue: boolean; reauthorizationRequired: boolean }
/** What the simulated payer entered on the hosted setup page; `incomplete` means the payer left without saving. */
/**
 * What the simulated processor does with one attempt's charge. `lostAnswer`: it charged but the answer never arrived
 * (UNKNOWN). `neverArrived`: the request never reached it (UNKNOWN, and nothing charged).
 */
export interface SimulatedChargeOutcome { outcome: 'SUCCEEDED' | 'PROCESSING' | 'FAILED'; failureClass: SchoolPayChargeFailureClass; lostAnswer: boolean; neverArrived: boolean }
export interface SimulatedSetupOutcome { kind: SchoolPayMethodKind; brand: SchoolPayMethodObservation['brand']; last4: string; expMonth: number | null; expYear: number | null; incomplete: boolean; customerRef: string }

/**
 * Deterministic in-process stand-ins for the Stripe Connect test API and the Square sandbox (no network, no credentials).
 * The "hosted" page returns straight to HON. Account status can be overridden per account to exercise every state.
 */
abstract class SimulatedSchoolPaymentAdapter implements SchoolPaymentAdapter {
  abstract readonly providerCode: SchoolPayProviderCode;
  readonly mode: 'TEST' | 'LIVE' = 'TEST';
  abstract readonly manifest: SchoolPayCapabilities;
  abstract readonly credentialKind: 'NONE' | 'OAUTH_TOKENS';
  readonly statuses = new Map<string, Partial<SimulatedAccountStatus>>();
  readonly revoked = new Set<string>();
  readiness(): 'READY' { return 'READY'; }
  protected ref(prefix: string, connectionId: string): string {
    return `${prefix}${createHash('sha256').update(`${this.providerCode}:${connectionId}`).digest('hex').slice(0, 16)}`;
  }
  protected returnTo(returnUrl: string, state: string, extra: Record<string, string> = {}): string {
    const url = new URL(returnUrl);
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    url.searchParams.set('state', state);
    for (const [key, value] of Object.entries(extra)) url.searchParams.set(key, value);
    return url.toString();
  }
  abstract beginOnboarding(input: { connectionId: string; accountRef: string | null; state: string; returnUrl: string }): Promise<{ onboardingUrl: string; accountRef: string | null }>;
  abstract completeOnboarding(input: { connectionId: string; accountRef: string | null; authorizationCode?: string }): Promise<{ accountRef: string; credential?: SchoolPayCredential }>;
  async retrieveStatus({ accountRef }: { accountRef: string; credential?: SchoolPayCredential }): Promise<SchoolPayObservation> {
    const status = this.statuses.get(accountRef) ?? {};
    return verifySchoolPayObservation({
      accountRef,
      chargesEnabled: status.chargesEnabled ?? true,
      payoutsEnabled: status.payoutsEnabled ?? true,
      requirementsDue: status.requirementsDue ?? false,
      reauthorizationRequired: this.revoked.has(accountRef) || (status.reauthorizationRequired ?? false),
      capabilities: { ...this.manifest },
    });
  }
  async disconnect({ accountRef }: { accountRef: string }): Promise<void> { this.revoked.add(accountRef); }

  protected abstract readonly refs: { customer: string; setup: string; method: string; charge: string };
  /** Per setup reference: what the payer "entered". The default is a test Visa ending 4242 (or a bank account ending 6789). */
  readonly setupOutcomes = new Map<string, Partial<SimulatedSetupOutcome>>();
  readonly setups = new Map<string, { accountRef: string; customerRef: string; methodKinds: readonly SchoolPayMethodKind[] }>();
  readonly detached = new Set<string>();
  protected hash(value: string): string { return createHash('sha256').update(`${this.providerCode}:${value}`).digest('hex').slice(0, 16); }
  async ensureCustomer({ accountRef, billingAccountId, customerRef }: { accountRef: string; billingAccountId: string; customerRef: string | null }) {
    if (this.revoked.has(accountRef)) throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    return { customerRef: customerRef ?? `${this.refs.customer}${this.hash(`${accountRef}:${billingAccountId}`)}` };
  }
  async beginMethodSetup({ accountRef, customerRef, setupId, methodKinds, state, returnUrl }: { accountRef: string; customerRef: string; setupId: string; methodKinds: readonly SchoolPayMethodKind[]; state: string; returnUrl: string }) {
    if (this.revoked.has(accountRef)) throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    if (methodKinds.includes('US_BANK_ACCOUNT') && !this.manifest.bankDebit) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    const setupRef = `${this.refs.setup}${this.hash(setupId)}`;
    const setupUrl = this.returnTo(returnUrl, state);
    this.setups.set(setupRef, { accountRef, customerRef, methodKinds: [...methodKinds] });
    return { setupRef, setupUrl };
  }
  async retrieveMethodSetup({ accountRef, customerRef, setupRef }: { accountRef: string; customerRef: string; setupRef: string }): Promise<SchoolPayMethodObservation> {
    const setup = this.setups.get(setupRef);
    if (!setup || setup.accountRef !== accountRef || setup.customerRef !== customerRef) throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    const outcome = this.setupOutcomes.get(setupRef) ?? {};
    if (outcome.incomplete) throw new SchoolPaymentProviderError('FAILED', 'SETUP_INCOMPLETE');
    const kind = outcome.kind ?? setup.methodKinds[0] ?? 'CARD';
    const card = kind === 'CARD';
    return verifySchoolPayMethodObservation({
      customerRef: outcome.customerRef ?? customerRef, methodRef: `${this.refs.method}${this.hash(setupRef)}`, kind,
      brand: outcome.brand ?? (card ? 'VISA' : 'BANK'), last4: outcome.last4 ?? (card ? '4242' : '6789'),
      expMonth: outcome.expMonth !== undefined ? outcome.expMonth : card ? 12 : null, expYear: outcome.expYear !== undefined ? outcome.expYear : card ? 2034 : null,
    });
  }
  async detachMethod({ methodRef }: { accountRef: string; methodRef: string }): Promise<void> { this.detached.add(methodRef); }

  /** Per attempt: what the processor does. The default is an immediate success. */
  readonly chargeOutcomes = new Map<string, Partial<SimulatedChargeOutcome>>();
  /** Charges the simulated processor holds, by provider idempotency key (a resend returns the first answer). */
  readonly charges = new Map<string, SchoolPayChargeObservation & { accountRef: string; customerRef: string; methodRef: string }>();
  chargeCalls = 0;
  async chargeOffSession({ accountRef, customerRef, methodRef, methodKind, attemptId, amountMinor, currency }: SchoolPayChargeRequest): Promise<SchoolPayChargeObservation> {
    if (this.revoked.has(accountRef)) throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    if (methodKind === 'US_BANK_ACCOUNT' && !this.manifest.bankDebit) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    this.chargeCalls += 1;
    const key = schoolPayChargeKey(attemptId);
    const plan = this.chargeOutcomes.get(attemptId) ?? {};
    if (plan.neverArrived) { this.chargeOutcomes.set(attemptId, { ...plan, neverArrived: false }); throw new SchoolPaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN'); }
    let held = this.charges.get(key);
    if (!held) {
      const outcome = plan.outcome ?? (methodKind === 'US_BANK_ACCOUNT' ? 'PROCESSING' : 'SUCCEEDED');
      held = verifySchoolPayChargeObservation({ outcome, chargeRef: `${this.refs.charge}${this.hash(key)}`, failureClass: outcome === 'FAILED' ? plan.failureClass ?? 'DECLINED' : null,
        amountMinor, currency }) as SchoolPayChargeObservation & { accountRef: string; customerRef: string; methodRef: string };
      held = { ...held, accountRef, customerRef, methodRef };
      this.charges.set(key, held);
    }
    if (plan.lostAnswer) { this.chargeOutcomes.set(attemptId, { ...plan, lostAnswer: false }); throw new SchoolPaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN'); }
    return { outcome: held.outcome, chargeRef: held.chargeRef, failureClass: held.failureClass, amountMinor: held.amountMinor, currency: held.currency };
  }
  async findCharge({ accountRef, customerRef, attemptId }: SchoolPayChargeLookup): Promise<SchoolPayChargeObservation | null> {
    const held = this.charges.get(schoolPayChargeKey(attemptId));
    if (!held || held.accountRef !== accountRef || held.customerRef !== customerRef) return null;
    return { outcome: held.outcome, chargeRef: held.chargeRef, failureClass: held.failureClass, amountMinor: held.amountMinor, currency: held.currency };
  }
  /**
   * 0529: one-time payment sessions the simulated processor holds, by provider idempotency key (a resend returns the
   * first session). Test hooks below pay, fail or expire a session as the payer or the processor would.
   */
  readonly onceSessions = new Map<string, { accountRef: string; paymentId: string; sessionRef: string; amountMinor: number; currency: string; surface: SchoolPayOnceSurface;
    providerExpiresAt: string; outcome: SchoolPayOnceObservation['outcome']; paymentRef: string | null; failureClass: SchoolPayOnceObservation['failureClass'] }>();
  /** Per payment: the next begin/find/expire call never arrives or its answer is lost (UNKNOWN); `refuseBegin`: a 4xx. */
  readonly onceFaults = new Map<string, { beginLost?: boolean; beginNeverArrived?: boolean; refuseBegin?: boolean; findLost?: boolean; expireLost?: boolean }>();
  onceBeginCalls = 0;
  oneTimeSurfaces(): readonly SchoolPayOnceSurface[] { return this.onceSurfaces; }
  protected abstract readonly onceSurfaces: readonly SchoolPayOnceSurface[];
  async beginOneTimePayment({ accountRef, paymentId, amountMinor, currency, label, surface, returnUrl, providerExpiresAt }: SchoolPayOnceRequest): Promise<SchoolPayOnceSession> {
    if (!this.onceSurfaces.includes(surface) || !Number.isInteger(amountMinor) || amountMinor < 1 || !/^[A-Z]{3}$/.test(currency) || !label) {
      throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    }
    this.returnTo(returnUrl, 'x');
    if (this.revoked.has(accountRef)) throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    this.onceBeginCalls += 1;
    const key = schoolPayOnceKey(paymentId), fault = this.onceFaults.get(paymentId) ?? {};
    if (fault.beginNeverArrived) { this.onceFaults.set(paymentId, { ...fault, beginNeverArrived: false }); throw new SchoolPaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN'); }
    if (fault.refuseBegin) throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    let held = this.onceSessions.get(key);
    if (held && (held.accountRef !== accountRef || held.amountMinor !== amountMinor || held.currency !== currency || held.surface !== surface || held.providerExpiresAt !== providerExpiresAt)) {
      throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED'); // a reused key with other parameters
    }
    if (!held) {
      held = { accountRef, paymentId, sessionRef: `${this.onceRefs.session}${this.hash(key)}`, amountMinor, currency, surface, providerExpiresAt,
        outcome: 'OPEN', paymentRef: null, failureClass: null };
      this.onceSessions.set(key, held);
    }
    if (fault.beginLost) { this.onceFaults.set(paymentId, { ...fault, beginLost: false }); throw new SchoolPaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN'); }
    return { sessionRef: held.sessionRef, clientSecret: surface === 'EMBEDDED' ? `${held.sessionRef}_secret_sim` : null,
      url: surface === 'HOSTED' ? `https://checkout.simulated.invalid/pay/${held.sessionRef}` : null };
  }
  private onceHeld({ accountRef, paymentId, sessionRef }: SchoolPayOnceLookup) {
    const held = this.onceSessions.get(schoolPayOnceKey(paymentId));
    if (!held || held.accountRef !== accountRef || held.sessionRef !== sessionRef) throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    return held;
  }
  async findOneTimePayment(input: SchoolPayOnceLookup): Promise<SchoolPayOnceObservation> {
    const fault = this.onceFaults.get(input.paymentId) ?? {};
    if (fault.findLost) { this.onceFaults.set(input.paymentId, { ...fault, findLost: false }); throw new SchoolPaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN'); }
    const held = this.onceHeld(input);
    return verifySchoolPayOnceObservation({ outcome: held.outcome, sessionRef: held.sessionRef, paymentRef: held.paymentRef, failureClass: held.failureClass,
      amountMinor: held.amountMinor, currency: held.currency }, { amountMinor: input.amountMinor, currency: input.currency });
  }
  async expireOneTimePayment(input: SchoolPayOnceLookup): Promise<void> {
    const fault = this.onceFaults.get(input.paymentId) ?? {};
    if (fault.expireLost) { this.onceFaults.set(input.paymentId, { ...fault, expireLost: false }); throw new SchoolPaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN'); }
    const held = this.onceHeld(input);
    if (held.outcome === 'OPEN') held.outcome = 'EXPIRED';
  }
  /** Test hook: the payer pays (or a card is refused, or payment is still clearing) on the processor's form. */
  settleOnce(paymentId: string, outcome: 'SUCCEEDED' | 'PROCESSING' | 'FAILED' | 'EXPIRED'): void {
    const held = this.onceSessions.get(schoolPayOnceKey(paymentId));
    if (!held) throw new Error('No simulated session for this payment.');
    held.outcome = outcome;
    held.paymentRef = outcome === 'SUCCEEDED' ? `${this.refs.charge}${this.hash(`once:${paymentId}`)}` : null;
    held.failureClass = outcome === 'FAILED' ? 'DECLINED' : null;
  }
  protected abstract readonly onceRefs: { session: string };

  /** Test hook: the processor settles a held charge (a bank debit clearing or bouncing). */
  settleCharge(attemptId: string, outcome: 'SUCCEEDED' | 'FAILED', failureClass: SchoolPayChargeFailureClass = 'INSUFFICIENT_FUNDS'): void {
    const key = schoolPayChargeKey(attemptId), held = this.charges.get(key);
    if (!held) throw new Error('No simulated charge for this attempt.');
    this.charges.set(key, { ...held, outcome, failureClass: outcome === 'FAILED' ? failureClass : null });
  }
}

/** Stripe Connect (test mode): the connected account exists before onboarding, like Accounts + Account Links. */
export class SimulatedStripeConnectAdapter extends SimulatedSchoolPaymentAdapter {
  readonly providerCode = 'STRIPE_CONNECT' as const;
  readonly manifest = ALL;
  protected readonly refs = { customer: 'cus_sim', setup: 'seti_sim', method: 'pm_sim', charge: 'pi_sim' };
  protected readonly onceRefs = { session: 'cs_sim' };
  protected readonly onceSurfaces: readonly SchoolPayOnceSurface[] = Object.freeze(['EMBEDDED', 'HOSTED'] as const);
  readonly credentialKind = 'NONE' as const;
  async beginOnboarding({ connectionId, accountRef, state, returnUrl }: { connectionId: string; accountRef: string | null; state: string; returnUrl: string }) {
    const account = accountRef ?? this.ref('acct_sim', connectionId);
    return { onboardingUrl: this.returnTo(returnUrl, state), accountRef: account };
  }
  async completeOnboarding({ accountRef, authorizationCode }: { connectionId: string; accountRef: string | null; authorizationCode?: string }) {
    if (!accountRef || authorizationCode !== undefined) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    return { accountRef };
  }
}

/**
 * Square (sandbox): OAuth code flow; the merchant is known only after the code exchange. Cards only for recurring. Like
 * the real sandbox it hands back synthetic per-school tokens (30-day access token), which HON seals in the vault.
 */
export class SimulatedSquareAdapter extends SimulatedSchoolPaymentAdapter {
  readonly providerCode = 'SQUARE' as const;
  readonly manifest: SchoolPayCapabilities = Object.freeze({ ...ALL, bankDebit: false });
  protected readonly refs = { customer: 'SQCUSTSIM', setup: 'sqsetup_sim', method: 'ccof:sim', charge: 'sqpay_sim' };
  /** A Square payment link is the processor's own page: hosted only. */
  protected readonly onceRefs = { session: 'sqlink_sim' };
  protected readonly onceSurfaces: readonly SchoolPayOnceSurface[] = Object.freeze(['HOSTED'] as const);
  readonly credentialKind = 'OAUTH_TOKENS' as const;
  /** Access tokens seen by status calls and renewals (the proof checks the vault round trip with them). */
  readonly seenTokens: string[] = [];
  renewals = 0;
  now: () => Date = () => new Date();
  private token(kind: string, connectionId: string): string { return `sim${kind}_${createHash('sha256').update(`${kind}:${connectionId}:${this.renewals}`).digest('hex').slice(0, 24)}`; }
  needsRenewal(credential: SchoolPayCredential): boolean { return new Date(credential.accessExpiresAt).getTime() - this.now().getTime() < 7 * 86_400_000; }
  async renewCredential({ credential }: { accountRef: string; credential: SchoolPayCredential }): Promise<SchoolPayCredential> {
    this.renewals += 1;
    return { accessToken: this.token('acc', credential.refreshToken), refreshToken: credential.refreshToken, accessExpiresAt: new Date(this.now().getTime() + 30 * 86_400_000).toISOString() };
  }
  override async retrieveStatus(input: { accountRef: string; credential?: SchoolPayCredential }): Promise<SchoolPayObservation> {
    if (!input.credential) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    this.seenTokens.push(input.credential.accessToken);
    return super.retrieveStatus(input);
  }
  async beginOnboarding({ connectionId, state, returnUrl }: { connectionId: string; accountRef: string | null; state: string; returnUrl: string }) {
    return { onboardingUrl: this.returnTo(returnUrl, state, { code: `sim_${connectionId.replaceAll('-', '')}` }), accountRef: null };
  }
  async completeOnboarding({ connectionId, authorizationCode }: { connectionId: string; accountRef: string | null; authorizationCode?: string }) {
    if (authorizationCode === undefined) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    if (authorizationCode !== `sim_${connectionId.replaceAll('-', '')}`) throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED');
    return { accountRef: this.ref('MLSIM', connectionId), credential: { accessToken: this.token('acc', connectionId), refreshToken: this.token('ref', connectionId),
      accessExpiresAt: new Date(this.now().getTime() + 30 * 86_400_000).toISOString() } };
  }
  /** SQ-2 (0816): like real Square, every card and charge call needs the school's token from the vault. */
  private used(credential: SchoolPayCredential | undefined): void {
    if (!credential) throw new SchoolPaymentProviderError('PRE_SEND', 'INVALID_REQUEST');
    this.seenTokens.push(credential.accessToken);
  }
  override async ensureCustomer(input: { accountRef: string; billingAccountId: string; customerRef: string | null; credential?: SchoolPayCredential }) { this.used(input.credential); return super.ensureCustomer(input); }
  override async beginMethodSetup(input: { accountRef: string; customerRef: string; setupId: string; methodKinds: readonly SchoolPayMethodKind[]; state: string; returnUrl: string; credential?: SchoolPayCredential }) {
    this.used(input.credential); return super.beginMethodSetup(input);
  }
  override async retrieveMethodSetup(input: { accountRef: string; customerRef: string; setupRef: string; credential?: SchoolPayCredential }) { this.used(input.credential); return super.retrieveMethodSetup(input); }
  override async detachMethod(input: { accountRef: string; methodRef: string; credential?: SchoolPayCredential }) { this.used(input.credential); return super.detachMethod(input); }
  override async chargeOffSession(input: SchoolPayChargeRequest) { this.used(input.credential); return super.chargeOffSession(input); }
  override async findCharge(input: SchoolPayChargeLookup) { this.used(input.credential); return super.findCharge(input); }
  override async beginOneTimePayment(input: SchoolPayOnceRequest) { this.used(input.credential); return super.beginOneTimePayment(input); }
  override async findOneTimePayment(input: SchoolPayOnceLookup) { this.used(input.credential); return super.findOneTimePayment(input); }
  override async expireOneTimePayment(input: SchoolPayOnceLookup) { this.used(input.credential); return super.expireOneTimePayment(input); }
}

/**
 * The adapters for this process. HON_SCHOOL_PAY_SIMULATORS=1 (never in production) keeps the in-process simulators.
 * Otherwise a provider gets its real TEST/SANDBOX adapter only when its separate tuition credentials are present and
 * valid (a live key is refused) and, for token providers, the vault key is set; else it stays NOT_CONFIGURED.
 * HON's SaaS Stripe key is never read here.
 */
export class SchoolPayConfigurationError extends Error {}
/** 0784: live tuition is on for this API only with HON_SCHOOL_PAY_LIVE_APPROVED=true (set at deploy with the owner's OK). */
export function schoolPayLiveApproved(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env.HON_SCHOOL_PAY_LIVE_APPROVED?.trim();
  if (flag !== undefined && flag !== '' && flag !== 'true' && flag !== 'false') throw new SchoolPayConfigurationError('HON_SCHOOL_PAY_LIVE_APPROVED must be true or false.');
  return flag === 'true';
}
/**
 * 0815: live Square, optional beside live Stripe. Both production app keys set means Square must work: a half-set pair, a
 * sandbox-looking key or a missing vault key stops the start (a typo never silently leaves Square off). Neither set = off.
 */
function liveSquareAdapter(env: NodeJS.ProcessEnv): SquareAdapter | null {
  const id = env.HON_TUITION_SQUARE_LIVE_APP_ID?.trim(), secret = env.HON_TUITION_SQUARE_LIVE_APP_SECRET?.trim();
  if (!id && !secret) return null;
  if (!id || !secret) throw new SchoolPayConfigurationError('Live Square needs both HON_TUITION_SQUARE_LIVE_APP_ID and HON_TUITION_SQUARE_LIVE_APP_SECRET.');
  if (!schoolPaymentVaultFromEnvironment(env)) throw new SchoolPayConfigurationError('Live Square needs the school payment vault key.');
  try { return new SquareAdapter(id, secret, undefined, undefined, 'LIVE'); }
  catch { throw new SchoolPayConfigurationError('HON_TUITION_SQUARE_LIVE_APP_ID/_SECRET must be Square production application keys (sq0idp-/sq0csp-).'); }
}
export function schoolPaymentAdaptersFromEnvironment(env: NodeJS.ProcessEnv = process.env): Map<SchoolPayProviderCode, SchoolPaymentAdapter> {
  if (schoolPayLiveApproved(env)) {
    // Real tuition: Stripe Connect on the live key, and Square (0815) on its production app keys when they are set. Test keys,
    // Square's sandbox and the simulators cannot run beside them.
    if (env.HON_TUITION_STRIPE_TEST_SECRET_KEY || env.HON_TUITION_SQUARE_SANDBOX_APP_ID || env.HON_TUITION_SQUARE_SANDBOX_APP_SECRET || env.HON_SCHOOL_PAY_SIMULATORS === '1')
      throw new SchoolPayConfigurationError('Live tuition is on: remove the tuition test keys, Square sandbox settings and simulators.');
    const key = env.HON_TUITION_STRIPE_LIVE_SECRET_KEY?.trim();
    if (!key) throw new SchoolPayConfigurationError('Live tuition is on but HON_TUITION_STRIPE_LIVE_SECRET_KEY is missing.');
    let live: SchoolPaymentAdapter;
    try { live = new StripeConnectTestAdapter(key, undefined, 'LIVE'); }
    catch { throw new SchoolPayConfigurationError('HON_TUITION_STRIPE_LIVE_SECRET_KEY must be a live secret or restricted key.'); }
    const squareLive = liveSquareAdapter(env);
    return new Map<SchoolPayProviderCode, SchoolPaymentAdapter>(SCHOOL_PAY_PROVIDER_CODES.map(code =>
      [code, code === 'STRIPE_CONNECT' ? live : code === 'SQUARE' && squareLive ? squareLive : new UnconfiguredSchoolPaymentAdapter(code)]));
  }
  const simulate = env.HON_SCHOOL_PAY_SIMULATORS === '1' && env.NODE_ENV !== 'production';
  const real = (code: SchoolPayProviderCode): SchoolPaymentAdapter => {
    try {
      if (code === 'STRIPE_CONNECT' && env.HON_TUITION_STRIPE_TEST_SECRET_KEY) return new StripeConnectTestAdapter(env.HON_TUITION_STRIPE_TEST_SECRET_KEY);
      if (code === 'SQUARE' && env.HON_TUITION_SQUARE_SANDBOX_APP_ID && env.HON_TUITION_SQUARE_SANDBOX_APP_SECRET && schoolPaymentVaultFromEnvironment(env)) {
        return new SquareAdapter(env.HON_TUITION_SQUARE_SANDBOX_APP_ID, env.HON_TUITION_SQUARE_SANDBOX_APP_SECRET);
      }
    } catch { /* a live or malformed credential: not configured */ }
    return new UnconfiguredSchoolPaymentAdapter(code);
  };
  return new Map<SchoolPayProviderCode, SchoolPaymentAdapter>(SCHOOL_PAY_PROVIDER_CODES.map(code => [code,
    !simulate ? real(code) : code === 'STRIPE_CONNECT' ? new SimulatedStripeConnectAdapter() : new SimulatedSquareAdapter()]));
}
