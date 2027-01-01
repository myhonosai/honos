/** HON OS schedule billing, piece 1 (0230): TEST-only schedule binding, verified paid-period evidence and the binding
 * lifecycle. Billing outcome only: a binding status never implies access, which is a separate outcome (`access`).
 * It never opens checkout, collects money, changes entitlements, or grants paid access. */
import { championsExactKeys as keys, championsIsInt as integer, championsIsTimestamp as timestamp,
  championsIsUuid as uuid, championsNullable as nullable, championsRecord as record } from './champions-club.js';

export const SAAS_SCHEDULE_BINDING_CONFIRMATION = 'BIND_TEST_ONLY_SCHEDULE_NO_COLLECTION' as const;
export const SAAS_SCHEDULE_BINDING_STATUSES = ['PENDING_PROVIDER_BINDING','BOUND_TEST_ONLY','ACTIVE','NEEDS_REVIEW','EXPIRED_UNPAID','VOIDED_PROVIDER_FAILED','CANCELLED_BEFORE_PAYMENT','REFUNDED_ENDED','SWITCHED_TO_LIFETIME'] as const;
export type SaasScheduleBindingStatus = typeof SAAS_SCHEDULE_BINDING_STATUSES[number];
export const SAAS_SCHEDULE_BINDING_REASONS = ['BINDING_REQUESTED','BINDING_OBSERVED_TEST_ONLY','FIRST_PAYMENT_VERIFIED','PROVIDER_CONFIRMED_NOT_CREATED',
  'PROVIDER_TERMS_MISMATCH','UNPAID_WINDOW_ELAPSED','AMOUNT_MISMATCH','OVERLAPPING_COVERED_PERIOD','REVERSAL_REVIEW_REQUIRED','UNLINKED_REVERSAL','PURCHASER_CANCELLED_BEFORE_PAYMENT','PERIOD_INTERVAL_MISMATCH','REVIEW_REFUND_VERIFIED','FOUNDER_SPOT_UNAVAILABLE','LIFETIME_SALE_LIMIT_REACHED','LIFETIME_REFUND_IN_WINDOW','SWITCHED_TO_LIFETIME','LIFETIME_SWITCH_SOURCE_CHANGED'] as const;
export type SaasScheduleBindingReason = typeof SAAS_SCHEDULE_BINDING_REASONS[number];
export type SaasScheduleEvidenceOutcome = 'APPLIED' | 'ALREADY_APPLIED' | 'ATTEMPT_FAILED' | 'NEEDS_REVIEW';
/** ENDED (0309): a verified refund inside the refund window ended a lifetime plan. */
export type SaasScheduleAccessActivation = 'APPLIED' | 'EXTENDED' | 'NEEDS_REVIEW' | 'NOT_ATTEMPTED' | 'ENDED';
const TERMINAL: readonly string[] = ['EXPIRED_UNPAID','VOIDED_PROVIDER_FAILED','CANCELLED_BEFORE_PAYMENT','REFUNDED_ENDED','SWITCHED_TO_LIFETIME'];
const BOUND: readonly string[] = ['BOUND_TEST_ONLY','ACTIVE','EXPIRED_UNPAID','CANCELLED_BEFORE_PAYMENT','REFUNDED_ENDED','SWITCHED_TO_LIFETIME'];

export interface SaasScheduleBindingInput {
  generationId: string;
  generationDigest: string;
  confirmation: typeof SAAS_SCHEDULE_BINDING_CONFIRMATION;
  /** 0811: the total the purchaser was shown. Required by the database when the organization has more than one location. */
  expectedLockedPriceMinor?: number;
}

/** 0811: present only when the organization had more than one active location when the plan was bound. */
export interface SaasScheduleLocations { count: number; extraCount: number; basePriceMinor: number; extraLocationPriceMinor: number }

export interface SaasScheduleRequirements {
  generationId: string;
  generationDigest: string;
  organizationId: string;
  schoolId: string;
  acceptanceId: string;
  acceptanceDigest: string;
  scheduleDigest: string;
  offerId: string;
  renewalOfferId: string;
  offerSetId: string;
  offerSetVersion: number;
  acceptedOfferDigest: string;
  disclosureVersion: string;
  disclosureText: string;
  termsReference: string;
  refundTerms: { termsReference: string; windowDays: number };
  /** Null only for a one-time (lifetime) purchase, which has nothing to cancel. */
  cancellationTerms: { termsReference: string; timing: 'END_OF_PAID_PERIOD' | null };
  /** The single price every qualifying payment must equal, locked at acceptance for as long as the school stays subscribed
   * (or, for ONE_TIME, the one lifetime payment). */
  lockedPriceMinor: number;
  /** 0811: lockedPriceMinor = basePriceMinor + extraCount x extraLocationPriceMinor. Absent for one location. */
  locations?: SaasScheduleLocations;
  currency: 'USD';
  billingInterval: 'MONTHLY' | 'ANNUAL' | 'ONE_TIME';
  priceRule: 'LOCKED_WHILE_SUBSCRIBED' | 'ONE_TIME_PURCHASE';
  periodCountingRule: 'DISTINCT_VERIFIED_PAID_PERIODS';
  automaticCalendarTransition: false;
  automaticCollectionEnabled: false;
}

export interface SaasScheduleBinding {
  bindingId: string;
  bindingKey: string;
  generationId: string;
  generationDigest: string;
  organizationId: string;
  schoolId: string;
  requirements: SaasScheduleRequirements;
  provider: SaasScheduleProvider;
  /** 0783: LIVE only on STRIPE, opened while the HQ owner's live payment program is on. A binding keeps its mode. */
  mode: SaasScheduleMode;
  status: SaasScheduleBindingStatus;
  statusReason: SaasScheduleBindingReason;
  version: number;
  providerAccountReference: string | null;
  providerSubscriptionReference: string | null;
  providerScheduleReference: string | null;
  requirementsDigest: string;
  qualifyingPaidPeriodCount: number;
  unresolvedReconciliation: boolean;
  accessDecidedSeparately: true;
  checkoutAvailable: false;
  billingEnabled: false;
  createdAt: string;
  boundAt: string | null;
  activatedAt: string | null;
  terminalAt: string | null;
}

export interface SaasScheduleBindingReceipt {
  binding: SaasScheduleBinding;
  replayed: boolean;
}

/** Internal, post-verification provider evidence. It is intentionally not a browser command payload. */
export interface SaasScheduleEvidenceReceipt {
  /** 0709: present only when this payment completed a switch to lifetime; the API stops that old schedule. */
  switchedFrom?: { bindingId: string; accountReference: string; subscriptionReference: string; scheduleReference: string;
    billingStatus: 'SWITCHED_TO_LIFETIME'; stopSchedule: 'NO_PRORATION_NO_REFUND' };
  providerEventId: string;
  bindingId: string;
  outcome: SaasScheduleEvidenceOutcome;
  reason: string;
  /** Billing outcome: the binding status after this event. */
  billingStatus: SaasScheduleBindingStatus;
  qualifyingPaidPeriodCount: number;
  /** Access outcome, decided separately and never derived from billingStatus. */
  access: { accessActivation: SaasScheduleAccessActivation; accessGranted: boolean; reason?: string };
  checkoutAvailable: false;
  billingEnabled: false;
}

const invalid = (): never => { throw new Error('INVALID_SAAS_INPUT'); };
const drift = (): never => { throw new Error('SAAS_CONTRACT_DRIFT'); };
const digest = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const text = (v: unknown, min = 1, max = 1000): v is string => typeof v === 'string' && v.trim() === v && v.length >= min && v.length <= max;
const fakeReference = (v: unknown): v is string => typeof v === 'string' && /^fake_[a-z0-9_-]{1,150}$/.test(v);
/** 0717: the schedule path runs on the deterministic fake or on Stripe TEST mode; a binding keeps the provider it was opened on. */
export type SaasScheduleProvider = 'STRIPE_SIMULATED' | 'STRIPE';
export const SAAS_SCHEDULE_PROVIDERS: readonly SaasScheduleProvider[] = Object.freeze(['STRIPE_SIMULATED', 'STRIPE']);
export type SaasScheduleMode = 'TEST' | 'LIVE';
const stripeId = (prefix: string) => (v: unknown): v is string => typeof v === 'string' && new RegExp('^' + prefix + '_[A-Za-z0-9]{1,100}$').test(v);
const anyReference = (v: unknown): v is string => fakeReference(v) || ['cus','sub','sub_sched','pi'].some(p => stripeId(p)(v));
/**
 * 0717, mirrors hon.saas_schedule_references_valid: fake_ references on STRIPE_SIMULATED; on STRIPE a cus_ customer and either
 * a sub_ subscription with a sub_sched_ schedule (recurring) or one pi_ payment intent used as both (ONE_TIME).
 */
export function saasScheduleReferencesValid(provider: unknown, interval: unknown, account: unknown, subscription: unknown, schedule: unknown): boolean {
  if (provider === 'STRIPE_SIMULATED') return [account, subscription, schedule].every(fakeReference);
  if (provider !== 'STRIPE' || !stripeId('cus')(account)) return false;
  if (interval === 'ONE_TIME') return stripeId('pi')(subscription) && schedule === subscription;
  return (interval === 'MONTHLY' || interval === 'ANNUAL') && stripeId('sub')(subscription) && stripeId('sub_sched')(schedule);
}
const recurringReferences = (a: unknown, s: unknown, sc: unknown) =>
  SAAS_SCHEDULE_PROVIDERS.some(p => saasScheduleReferencesValid(p, 'MONTHLY', a, s, sc));
const status = (v: unknown): v is SaasScheduleBindingStatus => (SAAS_SCHEDULE_BINDING_STATUSES as readonly unknown[]).includes(v);
const reason = (v: unknown): v is SaasScheduleBindingReason => (SAAS_SCHEDULE_BINDING_REASONS as readonly unknown[]).includes(v);

export function validateSaasScheduleBindingInput(value: unknown): SaasScheduleBindingInput {
  const r = record(value, invalid), expected = 'expectedLockedPriceMinor' in r;
  keys(r, ['generationId','generationDigest','confirmation',...(expected ? ['expectedLockedPriceMinor'] : [])], invalid);
  if (!uuid(r.generationId) || !digest(r.generationDigest) || r.confirmation !== SAAS_SCHEDULE_BINDING_CONFIRMATION
    || (expected && !integer(r.expectedLockedPriceMinor, 100, 10000000))) invalid();
  return Object.freeze({ generationId: (r.generationId as string).toLowerCase(), generationDigest: r.generationDigest, confirmation: r.confirmation,
    ...(expected ? { expectedLockedPriceMinor: r.expectedLockedPriceMinor } : {}) }) as SaasScheduleBindingInput;
}

export function validateSaasScheduleRequirements(value: unknown): SaasScheduleRequirements {
  const r = record(value, drift), grouped = 'locations' in r;
  keys(r, ['generationId','generationDigest','organizationId','schoolId','acceptanceId','acceptanceDigest','scheduleDigest','offerId','renewalOfferId',
    'offerSetId','offerSetVersion','acceptedOfferDigest','disclosureVersion','disclosureText','termsReference','refundTerms','cancellationTerms','lockedPriceMinor',
    'currency','billingInterval','priceRule','periodCountingRule','automaticCalendarTransition','automaticCollectionEnabled',...(grouped ? ['locations'] : [])], drift);
  if (grouped) {
    // 0811: a group plan is recurring and its locked price is exactly the first location plus each extra one.
    const l = record(r.locations, drift); keys(l, ['count','extraCount','basePriceMinor','extraLocationPriceMinor'], drift);
    if (!integer(l.count, 2, 1000) || l.extraCount !== (l.count as number) - 1 || !integer(l.basePriceMinor, 100, 10000000)
      || !integer(l.extraLocationPriceMinor, 100, 1000000) || r.billingInterval === 'ONE_TIME'
      || r.lockedPriceMinor !== (l.basePriceMinor as number) + (l.extraCount as number) * (l.extraLocationPriceMinor as number)) drift();
  }
  const refund = record(r.refundTerms, drift), cancellation = record(r.cancellationTerms, drift);
  keys(refund, ['termsReference','windowDays'], drift); keys(cancellation, ['termsReference','timing'], drift);
  if (![r.generationId,r.organizationId,r.schoolId,r.acceptanceId,r.offerId,r.renewalOfferId,r.offerSetId].every(uuid)
    || ![r.generationDigest,r.acceptanceDigest,r.scheduleDigest,r.acceptedOfferDigest].every(digest)
    || !integer(r.offerSetVersion, 1, 999999999) || !text(r.disclosureVersion, 1, 100) || !text(r.disclosureText, 10, 1000)
    || !text(r.termsReference, 1, 200) || refund.termsReference !== r.termsReference || !integer(refund.windowDays, 0, 365)
    || cancellation.termsReference !== r.termsReference
    || !integer(r.lockedPriceMinor, 100, 10000000) || r.currency !== 'USD' || !['MONTHLY','ANNUAL','ONE_TIME'].includes(r.billingInterval as string)
    || (r.billingInterval === 'ONE_TIME' ? cancellation.timing !== null || r.priceRule !== 'ONE_TIME_PURCHASE'
      : cancellation.timing !== 'END_OF_PAID_PERIOD' || r.priceRule !== 'LOCKED_WHILE_SUBSCRIBED')
    || r.periodCountingRule !== 'DISTINCT_VERIFIED_PAID_PERIODS' || r.automaticCalendarTransition !== false || r.automaticCollectionEnabled !== false) drift();
  return r as unknown as SaasScheduleRequirements;
}

export function validateSaasScheduleBinding(value: unknown): SaasScheduleBinding {
  const r = record(value, drift);
  keys(r, ['bindingId','bindingKey','generationId','generationDigest','organizationId','schoolId','requirements','provider','mode','status','statusReason',
    'version','providerAccountReference','providerSubscriptionReference','providerScheduleReference','requirementsDigest','qualifyingPaidPeriodCount',
    'unresolvedReconciliation','accessDecidedSeparately','checkoutAvailable','billingEnabled','createdAt','boundAt','activatedAt','terminalAt'], drift);
  const requirements = validateSaasScheduleRequirements(r.requirements);
  if (![r.bindingId,r.bindingKey,r.generationId,r.organizationId,r.schoolId].every(uuid) || !digest(r.generationDigest) || !digest(r.requirementsDigest)
    || requirements.generationId !== r.generationId || requirements.generationDigest !== r.generationDigest
    || requirements.organizationId !== r.organizationId || requirements.schoolId !== r.schoolId || !(SAAS_SCHEDULE_PROVIDERS as readonly unknown[]).includes(r.provider)
    || !(r.mode === 'TEST' || (r.mode === 'LIVE' && r.provider === 'STRIPE'))
    || !status(r.status) || !reason(r.statusReason) || !nullable(r.providerAccountReference, anyReference)
    || !nullable(r.providerSubscriptionReference, anyReference) || !nullable(r.providerScheduleReference, anyReference)
    || !integer(r.qualifyingPaidPeriodCount, 0, 1000) || typeof r.unresolvedReconciliation !== 'boolean'
    || !integer(r.version, 1, 1000000) || r.accessDecidedSeparately !== true || r.checkoutAvailable !== false || r.billingEnabled !== false
    || !timestamp(r.createdAt) || !nullable(r.boundAt, timestamp) || !nullable(r.activatedAt, timestamp) || !nullable(r.terminalAt, timestamp)) drift();
  const bound = BOUND.includes(r.status as string);
  if ((bound && (r.boundAt === null || !saasScheduleReferencesValid(r.provider,requirements.billingInterval,r.providerAccountReference,r.providerSubscriptionReference,r.providerScheduleReference)))
    || TERMINAL.includes(r.status as string) !== (r.terminalAt !== null) || (r.status === 'ACTIVE' && r.activatedAt === null)
    || (r.status === 'BOUND_TEST_ONLY' && r.activatedAt !== null)
    || (r.status === 'REFUNDED_ENDED' && (r.activatedAt === null || r.statusReason !== 'LIFETIME_REFUND_IN_WINDOW' || requirements.billingInterval !== 'ONE_TIME'))
    // 0709: only a paid recurring plan is switched to lifetime.
    || ((r.status === 'SWITCHED_TO_LIFETIME') !== (r.statusReason === 'SWITCHED_TO_LIFETIME'))
    || (r.status === 'SWITCHED_TO_LIFETIME' && (r.activatedAt === null || requirements.billingInterval === 'ONE_TIME'))) drift();
  if (r.status === 'PENDING_PROVIDER_BINDING' && (r.providerAccountReference !== null || r.providerSubscriptionReference !== null || r.providerScheduleReference !== null || r.boundAt !== null)) drift();
  return { ...r, requirements } as unknown as SaasScheduleBinding;
}

export function validateSaasScheduleBindingReceipt(value: unknown): SaasScheduleBindingReceipt {
  const r = record(value, drift); keys(r, ['binding','replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  return { binding: validateSaasScheduleBinding(r.binding), replayed: r.replayed as boolean };
}

/** B0 P3: the start receipt of a hosted-checkout provider (Stripe). Only Stripe's own checkout page may be returned; the
 * binding stays PENDING until Stripe's signed event binds it, and access still waits for verified payment evidence. */
export const SAAS_SCHEDULE_CHECKOUT_URL = /^https:\/\/checkout\.stripe\.com\/[A-Za-z0-9/_#%=?&.~-]{1,1900}$/;
export interface SaasScheduleCheckout { outcome: 'OPENED' | 'ALREADY_PAID'; checkoutUrl: string | null }
export interface SaasScheduleStartReceipt extends SaasScheduleBindingReceipt { checkout: SaasScheduleCheckout | null }
export function validateSaasScheduleStartReceipt(value: unknown): SaasScheduleStartReceipt {
  const r = record(value, drift);
  const { checkout, ...rest } = r;
  const receipt = validateSaasScheduleBindingReceipt(rest);
  if (checkout === undefined) return { ...receipt, checkout: null };
  const c = record(checkout, drift); keys(c, ['outcome','checkoutUrl'], drift);
  if (receipt.binding.status !== 'PENDING_PROVIDER_BINDING' || receipt.binding.provider !== 'STRIPE'
    || !(c.outcome === 'OPENED' ? typeof c.checkoutUrl === 'string' && SAAS_SCHEDULE_CHECKOUT_URL.test(c.checkoutUrl) : c.outcome === 'ALREADY_PAID' && c.checkoutUrl === null)) drift();
  return { ...receipt, checkout: { outcome: c.outcome as SaasScheduleCheckout['outcome'], checkoutUrl: c.checkoutUrl as string | null } };
}

export function validateSaasScheduleEvidenceReceipt(value: unknown): SaasScheduleEvidenceReceipt {
  const r = record(value, drift);
  const receiptKeys = ['providerEventId','bindingId','outcome','reason','billingStatus','qualifyingPaidPeriodCount','access','checkoutAvailable','billingEnabled'];
  keys(r, 'switchedFrom' in r ? [...receiptKeys,'switchedFrom'] : receiptKeys, drift);
  // 0709: a paid switch names the old plan whose schedule the API then stops (no proration, no refund).
  if ('switchedFrom' in r) {
    const f = record(r.switchedFrom, drift);
    keys(f, ['bindingId','accountReference','subscriptionReference','scheduleReference','billingStatus','stopSchedule'], drift);
    if (!uuid(f.bindingId) || f.bindingId === r.bindingId || !recurringReferences(f.accountReference,f.subscriptionReference,f.scheduleReference)
      || f.billingStatus !== 'SWITCHED_TO_LIFETIME' || f.stopSchedule !== 'NO_PRORATION_NO_REFUND'
      || r.outcome !== 'APPLIED' || r.billingStatus !== 'ACTIVE') drift();
  }
  const access = record(r.access, drift);
  keys(access, 'reason' in access ? ['accessActivation','accessGranted','reason'] : ['accessActivation','accessGranted'], drift);
  if (!text(r.providerEventId, 3, 200) || !uuid(r.bindingId) || !['APPLIED','ALREADY_APPLIED','ATTEMPT_FAILED','NEEDS_REVIEW'].includes(r.outcome as string)
    || typeof r.reason !== 'string' || !/^[A-Z_]{3,80}$/.test(r.reason) || !status(r.billingStatus) || !integer(r.qualifyingPaidPeriodCount, 0, 1000)
    || !['APPLIED','EXTENDED','NEEDS_REVIEW','NOT_ATTEMPTED','ENDED'].includes(access.accessActivation as string) || typeof access.accessGranted !== 'boolean'
    || ((access.accessActivation === 'ENDED') !== (r.reason === 'LIFETIME_REFUND_IN_WINDOW' && r.billingStatus === 'REFUNDED_ENDED' && r.outcome === 'APPLIED'))
    || ('reason' in access && (typeof access.reason !== 'string' || !/^[A-Z_]{3,80}$/.test(access.reason)))
    || (access.accessActivation !== 'APPLIED' && access.accessActivation !== 'EXTENDED' && access.accessGranted !== false)
    || r.checkoutAvailable !== false || r.billingEnabled !== false) drift();
  return r as unknown as SaasScheduleEvidenceReceipt;
}

/** Piece 2 (0235): the access outcome of a binding, reported beside (never derived from) its billing status. */
export interface SaasScheduleBindingAccess {
  /** ENDED (0309): a verified refund inside the refund window ended this lifetime plan; nothing is in effect.
   * SWITCHED (0709): this plan's access moved to the lifetime plan it was switched to. */
  accessActivation: 'APPLIED' | 'NEEDS_REVIEW' | 'NOT_ATTEMPTED' | 'ENDED' | 'SWITCHED';
  reason: string | null;
  /** End of the latest verified paid period (APPLIED only; null for a lifetime purchase, which never ends by time). */
  paidThrough: string | null;
  /** paidThrough plus the owner-approved 7-day grace: when access lapses if no renewal is verified (APPLIED only; null for
   * a lifetime purchase). */
  accessUntil: string | null;
}
export interface SaasScheduleBindingView extends SaasScheduleBinding { access: SaasScheduleBindingAccess; welcomeCredit: SaasScheduleWelcomeCreditAmounts;
  /** 0709: the switch to lifetime this binding is part of (either side), or null. */
  lifetimeSwitch: SaasLifetimeSwitch | null }
export interface SaasScheduleAccessRetryInput { expectedBindingVersion: number }
export interface SaasScheduleAccessRetryReceipt { bindingId: string; access: SaasScheduleBindingAccess & { accessGranted: boolean }; replayed: boolean }

/** `lifetime`: true for a ONE_TIME binding, false for a recurring one, undefined when the caller cannot tell (retry receipt). */
function validateBindingAccess(value: unknown, withGranted: boolean, lifetime?: boolean): SaasScheduleBindingAccess & { accessGranted?: boolean } {
  const a = record(value, drift);
  keys(a, withGranted ? ['accessActivation','reason','paidThrough','accessUntil','accessGranted'] : ['accessActivation','reason','paidThrough','accessUntil'], drift);
  const applied = a.accessActivation === 'APPLIED';
  const timed = timestamp(a.paidThrough) && timestamp(a.accessUntil) && Date.parse(a.accessUntil as string) > Date.parse(a.paidThrough as string);
  const openEnded = a.paidThrough === null && a.accessUntil === null;
  if (!['APPLIED','NEEDS_REVIEW','NOT_ATTEMPTED','ENDED','SWITCHED'].includes(a.accessActivation as string)
    || (a.accessActivation === 'NEEDS_REVIEW') !== (typeof a.reason === 'string' && /^[A-Z_]{3,80}$/.test(a.reason)) || (a.accessActivation !== 'NEEDS_REVIEW' && a.reason !== null)
    || (applied ? !(lifetime === true ? openEnded : lifetime === false ? timed : timed || openEnded) : !openEnded)
    || (withGranted && (typeof a.accessGranted !== 'boolean' || (a.accessGranted && !applied)))) drift();
  return a as unknown as SaasScheduleBindingAccess & { accessGranted?: boolean };
}

export function validateSaasScheduleBindingView(value: unknown): SaasScheduleBindingView {
  const r = record(value, drift);
  const { access, welcomeCredit, lifetimeSwitch, ...binding } = r;
  const checked = validateSaasScheduleBinding(binding);
  const credit = validateWelcomeCreditAmounts(welcomeCredit);
  const a = validateBindingAccess(access, false, checked.requirements.billingInterval === 'ONE_TIME');
  // Access can only have been applied after billing became ACTIVE; a review never relabels the billing status.
  if (a.accessActivation === 'APPLIED' && checked.status !== 'ACTIVE' && checked.status !== 'NEEDS_REVIEW') drift();
  // 0309: an ended lifetime plan reports ENDED, and only it does.
  if ((a.accessActivation === 'ENDED') !== (checked.status === 'REFUNDED_ENDED')) drift();
  // 0708: only a recurring plan can carry a welcome credit.
  if (credit.creditedMinor > 0 && checked.requirements.billingInterval === 'ONE_TIME') drift();
  // 0709: a switched plan reports SWITCHED, and only it does; a switch names this binding on one side.
  if ((a.accessActivation === 'SWITCHED') !== (checked.status === 'SWITCHED_TO_LIFETIME')) drift();
  const sw = lifetimeSwitch === null ? null : validateSaasLifetimeSwitch(lifetimeSwitch);
  if (sw && sw.fromBindingId !== checked.bindingId && sw.toBindingId !== checked.bindingId) drift();
  if (checked.status === 'SWITCHED_TO_LIFETIME' && (!sw || sw.fromBindingId !== checked.bindingId || sw.status !== 'SWITCHED')) drift();
  return { ...checked, access: a, welcomeCredit: credit, lifetimeSwitch: sw };
}

/** 0708: a HON OS plan's welcome credit, amounts only (never who referred the school). */
export interface SaasScheduleWelcomeCreditAmounts { creditedMinor: number; usedMinor: number; remainingMinor: number }
function validateWelcomeCreditAmounts(value: unknown): SaasScheduleWelcomeCreditAmounts {
  const r = record(value, drift); keys(r, ['creditedMinor','usedMinor','remainingMinor'], drift);
  if (!integer(r.creditedMinor, 0, 100000000) || !integer(r.usedMinor, 0, 100000000) || !integer(r.remainingMinor, 0, 100000000)
    || (r.usedMinor as number) + (r.remainingMinor as number) !== r.creditedMinor) drift();
  return { creditedMinor: r.creditedMinor as number, usedMinor: r.usedMinor as number, remainingMinor: r.remainingMinor as number };
}
/** 0708: HQ owner applies one approved Champions WELCOME_CREDIT entry to the referred school's HON OS plan. */
export interface SaasScheduleWelcomeCreditInput { rewardEntryId: string; expectedEntryVersion: number }
export function validateSaasScheduleWelcomeCreditInput(value: unknown): SaasScheduleWelcomeCreditInput {
  const r = record(value, invalid); keys(r, ['expectedEntryVersion','rewardEntryId'], invalid);
  if (!uuid(r.rewardEntryId) || !integer(r.expectedEntryVersion, 1, 999999999)) invalid();
  return Object.freeze({ rewardEntryId: r.rewardEntryId as string, expectedEntryVersion: r.expectedEntryVersion as number });
}
export interface SaasScheduleWelcomeCreditReceipt {
  welcomeCreditId: string; rewardEntryId: string; bindingId: string; organizationId: string; amountMinor: number;
  providerAccountReference: string; providerCreditKey: string; appliedAt: string; welcomeCredit: SaasScheduleWelcomeCreditAmounts;
  cashPayout: false; replayed: boolean;
}
export function validateSaasScheduleWelcomeCreditReceipt(value: unknown): SaasScheduleWelcomeCreditReceipt {
  const r = record(value, drift);
  keys(r, ['welcomeCreditId','rewardEntryId','bindingId','organizationId','amountMinor','providerAccountReference','providerCreditKey','appliedAt',
    'welcomeCredit','cashPayout','replayed'], drift);
  if (![r.welcomeCreditId,r.rewardEntryId,r.bindingId,r.organizationId,r.providerCreditKey].every(uuid) || !integer(r.amountMinor, 1, 100000)
    || !(fakeReference(r.providerAccountReference) || stripeId('cus')(r.providerAccountReference)) || !timestamp(r.appliedAt) || r.cashPayout !== false || typeof r.replayed !== 'boolean') drift();
  const credit = validateWelcomeCreditAmounts(r.welcomeCredit);
  if (credit.creditedMinor < (r.amountMinor as number)) drift();
  return { ...(r as object), welcomeCredit: credit } as SaasScheduleWelcomeCreditReceipt;
}

export function validateSaasScheduleAccessRetryInput(value: unknown): SaasScheduleAccessRetryInput {
  const r = record(value, drift); keys(r, ['expectedBindingVersion'], drift);
  if (!integer(r.expectedBindingVersion, 1, 999999999)) drift();
  return Object.freeze({ expectedBindingVersion: r.expectedBindingVersion as number });
}

export function validateSaasScheduleAccessRetryReceipt(value: unknown): SaasScheduleAccessRetryReceipt {
  const r = record(value, drift); keys(r, ['bindingId','access','replayed'], drift);
  if (!uuid(r.bindingId) || typeof r.replayed !== 'boolean') drift();
  return { bindingId: r.bindingId as string, access: validateBindingAccess(r.access, true) as SaasScheduleAccessRetryReceipt['access'], replayed: r.replayed as boolean };
}

/** 0324: a worker's list of plans past due after grace (ids only). */
export interface SaasSchedulePastDueList { bindingIds: string[] }
export function validateSaasSchedulePastDueList(value: unknown): SaasSchedulePastDueList {
  const r = record(value, drift); keys(r, ['bindingIds'], drift);
  if (!Array.isArray(r.bindingIds) || r.bindingIds.length > 200 || !r.bindingIds.every(uuid) || new Set(r.bindingIds).size !== r.bindingIds.length) drift();
  return { bindingIds: [...(r.bindingIds as string[])] };
}
/** 0324: one past-due suspension (terms v2): entitlement SUSPENDED, owner read-only window open. replayed on a repeat run. */
export interface SaasSchedulePastDueSuspension {
  bindingId: string; outcome: 'SUSPENDED'; paidThrough: string; graceEndedAt: string; suspendedAt: string; ownerReadOnlyUntil: string;
  policyVersion: number; replayed: boolean;
}
export function validateSaasSchedulePastDueSuspension(value: unknown): SaasSchedulePastDueSuspension {
  const r = record(value, drift);
  keys(r, ['bindingId','outcome','paidThrough','graceEndedAt','suspendedAt','ownerReadOnlyUntil','policyVersion','replayed'], drift);
  if (!uuid(r.bindingId) || r.outcome !== 'SUSPENDED' || ![r.paidThrough,r.graceEndedAt,r.suspendedAt,r.ownerReadOnlyUntil].every(timestamp)
    || !integer(r.policyVersion, 1, 1000) || typeof r.replayed !== 'boolean'
    || !(Date.parse(r.paidThrough as string) < Date.parse(r.graceEndedAt as string) && Date.parse(r.graceEndedAt as string) <= Date.parse(r.suspendedAt as string)
      && Date.parse(r.suspendedAt as string) < Date.parse(r.ownerReadOnlyUntil as string))) drift();
  return r as unknown as SaasSchedulePastDueSuspension;
}

/** 0709 (owner D3/D3a): switch from a monthly or annual plan straight to lifetime. The unused whole days of the current paid
 * period are credited off the lifetime price; no refund is ever sent. TEST provider only. */
export const SAAS_LIFETIME_SWITCH_CONFIRMATION = 'SWITCH_TO_LIFETIME_UNUSED_DAYS_CREDITED_NO_REFUND' as const;
export const SAAS_LIFETIME_SWITCH_STATUSES = ['AWAITING_PAYMENT','SWITCHED','SWITCHED_THEN_REFUNDED','NEEDS_REVIEW','NOT_COMPLETED'] as const;
export const SAAS_LIFETIME_SWITCH_REFUSALS = ['NO_ACTIVE_PLAN','SWITCH_IN_PROGRESS','BILLING_REVIEW_PENDING','ACCESS_EXCEPTION_ACTIVE','OTHER_BILLING_OPEN',
  'ACCESS_NOT_ACTIVE','NO_CURRENT_PAID_PERIOD'] as const;
export interface SaasLifetimeSwitchPlan { offerKind: string; billingInterval: 'MONTHLY' | 'ANNUAL'; lockedPriceMinor: number }
export interface SaasLifetimeSwitch {
  switchId: string; fromBindingId: string; toBindingId: string; fromPlan: SaasLifetimeSwitchPlan;
  fromPeriod: { startsAt: string; endsAt: string; paidMinor: number; unusedDays: number; periodDays: number };
  lifetimePriceMinor: number; creditMinor: number; amountDueMinor: number; providerCreditKey: string; quotedAt: string;
  status: typeof SAAS_LIFETIME_SWITCH_STATUSES[number]; lifetimeStartedAt: string | null; refundSent: false;
}
function validatePlan(value: unknown): SaasLifetimeSwitchPlan {
  const p = record(value, drift); keys(p, ['offerKind','billingInterval','lockedPriceMinor'], drift);
  if (!text(p.offerKind, 3, 60) || !['MONTHLY','ANNUAL'].includes(p.billingInterval as string) || !integer(p.lockedPriceMinor, 100, 10000000)) drift();
  return p as unknown as SaasLifetimeSwitchPlan;
}
export function validateSaasLifetimeSwitch(value: unknown): SaasLifetimeSwitch {
  const r = record(value, drift);
  keys(r, ['switchId','fromBindingId','toBindingId','fromPlan','fromPeriod','lifetimePriceMinor','creditMinor','amountDueMinor','providerCreditKey',
    'quotedAt','status','lifetimeStartedAt','refundSent'], drift);
  validatePlan(r.fromPlan);
  const p = record(r.fromPeriod, drift); keys(p, ['startsAt','endsAt','paidMinor','unusedDays','periodDays'], drift);
  if (![r.switchId,r.fromBindingId,r.toBindingId,r.providerCreditKey].every(uuid) || r.fromBindingId === r.toBindingId
    || !timestamp(p.startsAt) || !timestamp(p.endsAt) || Date.parse(p.endsAt as string) <= Date.parse(p.startsAt as string)
    || !integer(p.paidMinor, 0, 10000000) || !integer(p.periodDays, 1, 400) || !integer(p.unusedDays, 0, p.periodDays as number)
    || !integer(r.lifetimePriceMinor, 200, 10000000) || !integer(r.creditMinor, 0, (r.lifetimePriceMinor as number) - 100)
    || r.amountDueMinor !== (r.lifetimePriceMinor as number) - (r.creditMinor as number) || !timestamp(r.quotedAt)
    || !(SAAS_LIFETIME_SWITCH_STATUSES as readonly unknown[]).includes(r.status) || !nullable(r.lifetimeStartedAt, timestamp)
    || (r.lifetimeStartedAt !== null) !== (r.status === 'SWITCHED' || r.status === 'SWITCHED_THEN_REFUNDED')
    || r.refundSent !== false) drift();
  return r as unknown as SaasLifetimeSwitch;
}

export interface SaasLifetimeSwitchQuoteOffer {
  offerId: string; offerKind: 'LIFETIME' | 'FOUNDER_LIFETIME'; displayName: string; priceMinor: number; unusedDays: number; periodDays: number;
  creditMinor: number; amountDueMinor: number; availability: 'AVAILABLE' | 'SOLD_OUT' | 'NOT_ELIGIBLE';
}
export interface SaasLifetimeSwitchQuote {
  schoolId: string; quotedAt: string; eligible: boolean; refusal: typeof SAAS_LIFETIME_SWITCH_REFUSALS[number] | null;
  fromBindingId: string | null; fromBindingVersion: number | null; fromPlan: SaasLifetimeSwitchPlan | null;
  fromPeriod: { startsAt: string; endsAt: string; paidMinor: number } | null; offers: SaasLifetimeSwitchQuoteOffer[];
  refundSent: false; paidAccessProgram: 'ACTIVE' | 'INACTIVE'; chargesEnabled: false;
}
export function validateSaasLifetimeSwitchQuote(value: unknown): SaasLifetimeSwitchQuote {
  const r = record(value, drift);
  keys(r, ['schoolId','quotedAt','eligible','refusal','fromBindingId','fromBindingVersion','fromPlan','fromPeriod','offers','refundSent','paidAccessProgram','chargesEnabled'], drift);
  if (!uuid(r.schoolId) || !timestamp(r.quotedAt) || typeof r.eligible !== 'boolean' || !Array.isArray(r.offers) || r.refundSent !== false
    || !['ACTIVE','INACTIVE'].includes(r.paidAccessProgram as string) || r.chargesEnabled !== false) drift();
  if (r.eligible) {
    if (r.refusal !== null || !uuid(r.fromBindingId) || !integer(r.fromBindingVersion, 1, 1000000)) drift();
    validatePlan(r.fromPlan);
    const p = record(r.fromPeriod, drift); keys(p, ['startsAt','endsAt','paidMinor'], drift);
    if (!timestamp(p.startsAt) || !timestamp(p.endsAt) || !integer(p.paidMinor, 0, 10000000)) drift();
  } else if (!(SAAS_LIFETIME_SWITCH_REFUSALS as readonly unknown[]).includes(r.refusal) || r.fromBindingId !== null || r.fromBindingVersion !== null
    || r.fromPlan !== null || r.fromPeriod !== null || (r.offers as unknown[]).length !== 0) drift();
  for (const o of r.offers as unknown[]) {
    const x = record(o, drift);
    keys(x, ['offerId','offerKind','displayName','priceMinor','unusedDays','periodDays','creditMinor','amountDueMinor','availability'], drift);
    if (!uuid(x.offerId) || !['LIFETIME','FOUNDER_LIFETIME'].includes(x.offerKind as string) || !text(x.displayName, 1, 200)
      || !integer(x.priceMinor, 200, 10000000) || !integer(x.periodDays, 1, 400) || !integer(x.unusedDays, 0, x.periodDays as number)
      || !integer(x.creditMinor, 0, (x.priceMinor as number) - 100) || x.amountDueMinor !== (x.priceMinor as number) - (x.creditMinor as number)
      || !['AVAILABLE','SOLD_OUT','NOT_ELIGIBLE'].includes(x.availability as string)) drift();
  }
  return r as unknown as SaasLifetimeSwitchQuote;
}

export interface SaasLifetimeSwitchInput {
  generationId: string; generationDigest: string; fromBindingId: string; expectedFromVersion: number; expectedCreditMinor: number;
  confirmation: typeof SAAS_LIFETIME_SWITCH_CONFIRMATION;
}
export function validateSaasLifetimeSwitchInput(value: unknown): SaasLifetimeSwitchInput {
  const r = record(value, invalid);
  keys(r, ['confirmation','expectedCreditMinor','expectedFromVersion','fromBindingId','generationDigest','generationId'], invalid);
  if (!uuid(r.generationId) || !digest(r.generationDigest) || !uuid(r.fromBindingId) || !integer(r.expectedFromVersion, 1, 999999999)
    || !integer(r.expectedCreditMinor, 0, 10000000) || r.confirmation !== SAAS_LIFETIME_SWITCH_CONFIRMATION) invalid();
  return Object.freeze({ generationId: r.generationId as string, generationDigest: r.generationDigest as string, fromBindingId: r.fromBindingId as string,
    expectedFromVersion: r.expectedFromVersion as number, expectedCreditMinor: r.expectedCreditMinor as number, confirmation: SAAS_LIFETIME_SWITCH_CONFIRMATION });
}
export interface SaasLifetimeSwitchReceipt { binding: SaasScheduleBinding; lifetimeSwitch: SaasLifetimeSwitch; replayed: boolean }
export function validateSaasLifetimeSwitchReceipt(value: unknown): SaasLifetimeSwitchReceipt {
  const r = record(value, drift); keys(r, ['binding','lifetimeSwitch','replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  const binding = validateSaasScheduleBinding(r.binding), lifetimeSwitch = validateSaasLifetimeSwitch(r.lifetimeSwitch);
  if (lifetimeSwitch.toBindingId !== binding.bindingId || binding.requirements.billingInterval !== 'ONE_TIME'
    || binding.requirements.lockedPriceMinor !== lifetimeSwitch.lifetimePriceMinor) drift();
  return { binding, lifetimeSwitch, replayed: r.replayed as boolean };
}
export interface SaasHqLifetimeSwitch extends SaasLifetimeSwitch { organizationId: string; schoolId: string; schoolName: string }
export interface SaasHqLifetimeSwitchList { switches: SaasHqLifetimeSwitch[]; refundSent: false }
export function validateSaasHqLifetimeSwitchList(value: unknown): SaasHqLifetimeSwitchList {
  const r = record(value, drift); keys(r, ['switches','refundSent'], drift);
  if (!Array.isArray(r.switches) || r.refundSent !== false) drift();
  const switches = (r.switches as unknown[]).map(v => {
    const x = record(v, drift); const { organizationId, schoolId, schoolName, ...rest } = x;
    if (!uuid(organizationId) || !uuid(schoolId) || !text(schoolName, 1, 300)) drift();
    return { ...validateSaasLifetimeSwitch(rest), organizationId, schoolId, schoolName } as SaasHqLifetimeSwitch;
  });
  return { switches, refundSent: false };
}

// ---------- 0783: the HQ owner's live payment program for HON OS plans (starts OFF) ----------
/** Typed by the HQ owner to take real money; turning it off stops new live sign-ups only (live plans already paid keep running). */
export const SAAS_LIVE_PAYMENTS_ON_CONFIRMATION = 'TAKE_REAL_PAYMENTS_LIVE' as const;
export const SAAS_LIVE_PAYMENTS_OFF_CONFIRMATION = 'STOP_NEW_LIVE_SIGNUPS' as const;
/** 0784: tuition (schools' own Stripe accounts) is switched separately. Off stops every live tuition charge until it is on again. */
export const SAAS_LIVE_TUITION_ON_CONFIRMATION = 'TAKE_REAL_TUITION_LIVE' as const;
export const SAAS_LIVE_TUITION_OFF_CONFIRMATION = 'STOP_LIVE_TUITION' as const;
/**
 * 0809: paid access. On: a verified LIVE plan payment turns the school's plan on (to the paid period's end plus 7 days) and a
 * renewal extends it; a lapse ends it by the clock. Off: payments still settle, but none turns a plan on or extends one.
 */
export const SAAS_PAID_ACCESS_ON_CONFIRMATION = 'PAYMENTS_TURN_PLANS_ON' as const;
export const SAAS_PAID_ACCESS_OFF_CONFIRMATION = 'STOP_PAID_ACCESS' as const;
const LIVE_CONFIRMATIONS: Readonly<Record<string, string>> = Object.freeze({ TURN_ON_LIVE: SAAS_LIVE_PAYMENTS_ON_CONFIRMATION,
  TURN_OFF: SAAS_LIVE_PAYMENTS_OFF_CONFIRMATION, TURN_ON_LIVE_TUITION: SAAS_LIVE_TUITION_ON_CONFIRMATION, TURN_OFF_TUITION: SAAS_LIVE_TUITION_OFF_CONFIRMATION,
  TURN_ON_PAID_ACCESS: SAAS_PAID_ACCESS_ON_CONFIRMATION, TURN_OFF_PAID_ACCESS: SAAS_PAID_ACCESS_OFF_CONFIRMATION });
export interface SaasLivePaymentProgram {
  status: 'OFF' | 'LIVE'; tuitionStatus: 'OFF' | 'LIVE'; paidAccessStatus: 'OFF' | 'ON'; provider: 'STRIPE'; authorizationReference: string | null; version: number; changedAt: string;
  cardDataStored: false;
  /** ACTIVE while paid access is on (0809 setting) or the old owner-migration program is. */
  paidAccessProgram: 'ACTIVE' | 'INACTIVE';
  openLiveBindings: number;
  liveTuitionConnections: number;
  /** 0809: schools whose plan a verified payment turned on, and paid plans still waiting for HQ to review their access. */
  paidAccessSchools: number;
  accessReviewsOpen: number;
}
export interface SaasLivePaymentProgramInput {
  action: 'TURN_ON_LIVE' | 'TURN_OFF' | 'TURN_ON_LIVE_TUITION' | 'TURN_OFF_TUITION' | 'TURN_ON_PAID_ACCESS' | 'TURN_OFF_PAID_ACCESS';
  expectedVersion: number; authorizationReference: string;
  confirmation: typeof SAAS_LIVE_PAYMENTS_ON_CONFIRMATION | typeof SAAS_LIVE_PAYMENTS_OFF_CONFIRMATION
    | typeof SAAS_LIVE_TUITION_ON_CONFIRMATION | typeof SAAS_LIVE_TUITION_OFF_CONFIRMATION
    | typeof SAAS_PAID_ACCESS_ON_CONFIRMATION | typeof SAAS_PAID_ACCESS_OFF_CONFIRMATION;
}
export interface SaasLivePaymentProgramReceipt { program: SaasLivePaymentProgram; replayed: boolean }
/** What a new subscription at this school would open: OFF (nothing), TEST (no real money) or LIVE (real money). */
export interface SaasSchoolCheckoutMode { schoolId: string; mode: 'OFF' | 'TEST' | 'LIVE'; asOf: string }

export function validateSaasLivePaymentProgramInput(value: unknown): SaasLivePaymentProgramInput {
  const r = record(value, invalid);
  keys(r, ['action','expectedVersion','authorizationReference','confirmation'], invalid);
  if (!integer(r.expectedVersion, 1, 999_999_999) || !text(r.authorizationReference, 1, 200)
    || typeof r.action !== 'string' || !Object.hasOwn(LIVE_CONFIRMATIONS, r.action) || r.confirmation !== LIVE_CONFIRMATIONS[r.action]) invalid();
  return r as unknown as SaasLivePaymentProgramInput;
}
export function validateSaasLivePaymentProgram(value: unknown): SaasLivePaymentProgram {
  const r = record(value, drift);
  keys(r, ['status','tuitionStatus','paidAccessStatus','provider','authorizationReference','version','changedAt','cardDataStored','paidAccessProgram',
    'openLiveBindings','liveTuitionConnections','paidAccessSchools','accessReviewsOpen'], drift);
  if (!(r.status === 'OFF' || r.status === 'LIVE') || !(r.tuitionStatus === 'OFF' || r.tuitionStatus === 'LIVE')
    || !(r.paidAccessStatus === 'OFF' || r.paidAccessStatus === 'ON')
    || (r.paidAccessStatus === 'ON' && r.paidAccessProgram !== 'ACTIVE')
    || !integer(r.paidAccessSchools, 0, 1_000_000_000) || !integer(r.accessReviewsOpen, 0, 1_000_000_000)
    || ((r.status === 'LIVE' || r.tuitionStatus === 'LIVE' || r.paidAccessStatus === 'ON') && r.authorizationReference === null) || !integer(r.liveTuitionConnections, 0, 1_000_000_000) || r.provider !== 'STRIPE' || !nullable(r.authorizationReference, v => text(v, 1, 200))
    || (r.status === 'LIVE' && r.authorizationReference === null) || !integer(r.version, 1, 999_999_999) || !timestamp(r.changedAt)
    || r.cardDataStored !== false || !(r.paidAccessProgram === 'ACTIVE' || r.paidAccessProgram === 'INACTIVE')
    || !integer(r.openLiveBindings, 0, 1_000_000_000)) drift();
  return r as unknown as SaasLivePaymentProgram;
}
export function validateSaasLivePaymentProgramReceipt(value: unknown): SaasLivePaymentProgramReceipt {
  const r = record(value, drift); keys(r, ['program','replayed'], drift);
  validateSaasLivePaymentProgram(r.program);
  if (typeof r.replayed !== 'boolean') drift();
  return r as unknown as SaasLivePaymentProgramReceipt;
}
/** HQ read: the program plus what this API process runs (OFF = not set up, TEST = sandbox keys, LIVE = live keys). */
export interface SaasLivePaymentProgramView { program: SaasLivePaymentProgram; apiMode: 'OFF' | 'TEST' | 'LIVE'; tuitionApiMode: 'OFF' | 'TEST' | 'LIVE' }
export function validateSaasLivePaymentProgramView(value: unknown): SaasLivePaymentProgramView {
  const r = record(value, drift); keys(r, ['program','apiMode','tuitionApiMode'], drift);
  const modes = ['OFF','TEST','LIVE'];
  if (!modes.includes(r.apiMode as string) || !modes.includes(r.tuitionApiMode as string)) drift();
  return { program: validateSaasLivePaymentProgram(r.program), apiMode: r.apiMode as SaasLivePaymentProgramView['apiMode'], tuitionApiMode: r.tuitionApiMode as SaasLivePaymentProgramView['tuitionApiMode'] };
}
/** 0811: the school purchaser's view of how many locations a new plan covers and what each extra one costs. */
export interface SaasSchoolLocationPricing {
  schoolId: string; locationCount: number; extraLocationCount: number;
  extraLocationPrices: ReadonlyArray<{ offerKind: 'REGULAR_MONTHLY' | 'REGULAR_ANNUAL' | 'FOUNDER_MONTHLY' | 'FOUNDER_ANNUAL'; priceMinor: number }>;
  asOf: string;
}
const LOCATION_OFFER_KINDS: readonly string[] = ['REGULAR_MONTHLY','REGULAR_ANNUAL','FOUNDER_MONTHLY','FOUNDER_ANNUAL'];
export function validateSaasSchoolLocationPricing(value: unknown): SaasSchoolLocationPricing {
  const r = record(value, drift); keys(r, ['schoolId','locationCount','extraLocationCount','extraLocationPrices','asOf'], drift);
  if (!uuid(r.schoolId) || !integer(r.locationCount, 0, 1000) || r.extraLocationCount !== Math.max((r.locationCount as number) - 1, 0)
    || !Array.isArray(r.extraLocationPrices) || r.extraLocationPrices.length > LOCATION_OFFER_KINDS.length || !timestamp(r.asOf)) drift();
  const seen = new Set<string>();
  for (const p of r.extraLocationPrices as unknown[]) {
    const x = record(p, drift); keys(x, ['offerKind','priceMinor'], drift);
    if (!LOCATION_OFFER_KINDS.includes(x.offerKind as string) || seen.has(x.offerKind as string) || !integer(x.priceMinor, 100, 1000000)) drift();
    seen.add(x.offerKind as string);
  }
  return r as unknown as SaasSchoolLocationPricing;
}
/** 0811: what a new plan would charge for this offer (null: no extra-location price, so a group cannot buy it). */
export function saasLocationTotalMinor(pricing: SaasSchoolLocationPricing, offerKind: string, basePriceMinor: number): number | null {
  if (pricing.extraLocationCount === 0) return basePriceMinor;
  const unit = pricing.extraLocationPrices.find(p => p.offerKind === offerKind)?.priceMinor;
  return unit === undefined ? null : basePriceMinor + pricing.extraLocationCount * unit;
}

export function validateSaasSchoolCheckoutMode(value: unknown): SaasSchoolCheckoutMode {
  const r = record(value, drift); keys(r, ['schoolId','mode','asOf'], drift);
  if (!uuid(r.schoolId) || !(r.mode === 'OFF' || r.mode === 'TEST' || r.mode === 'LIVE') || !timestamp(r.asOf)) drift();
  return r as unknown as SaasSchoolCheckoutMode;
}

/**
 * 0812: the school's owner adds or closes a location after subscribing. A paying plan's change goes to the provider and
 * is recorded when it answers; an organization that is not billed yet changes at once. `expectedRecurringTotalMinor` is
 * the new monthly (or yearly) total the owner saw, or null when nothing is billed.
 */
export type SaasLocationChangeInput =
  | { kind: 'ADD'; schoolName: string; schoolSlug: string; timezone: string; expectedRecurringTotalMinor: number | null }
  | { kind: 'CLOSE'; schoolId: string; expectedRecurringTotalMinor: number | null };
export interface SaasLocationChange {
  changeId: string; organizationId: string; kind: 'ADD' | 'CLOSE'; status: 'PENDING_PROVIDER' | 'APPLIED' | 'FAILED';
  schoolId: string | null; schoolName: string | null; fromCount: number; toCount: number; billed: boolean;
  extraLocationPriceMinor: number | null; recurringTotalMinor: number | null; proratedAmountMinor: number | null;
  failureReason: 'PROVIDER_REJECTED' | 'PAYMENT_FAILED' | 'CHANGED_BEFORE_PROVIDER' | null; requestedAt: string; completedAt: string | null;
}
export interface SaasLocationChangeReceipt { change: SaasLocationChange; replayed: boolean }
export interface SaasLocationChangesView {
  schoolId: string; organizationId: string;
  /** Per location: memberships still running (they stop with the location) and open tuition autopay plans (block closing). */
  locations: Array<{ schoolId: string; name: string; closable: boolean; activeMembershipCount: number; openAutopayCount: number }>;
  billing: { billingInterval: 'MONTHLY' | 'ANNUAL' | 'ONE_TIME'; recurringTotalMinor: number; extraLocationPriceMinor: number | null;
    totalAfterAddMinor: number | null; totalAfterCloseMinor: number | null } | null;
  /** The plan bills a different count than the active locations (HQ changed one outside this path): HQ must settle it first. */
  canChange: boolean; countMismatch: boolean; changes: SaasLocationChange[]; asOf: string;
}
const TZ = /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+){0,2}$/;
const totalOrNull = (v: unknown) => v === null || integer(v, 100, 10_000_000);
export function validateSaasLocationChangeInput(value: unknown): SaasLocationChangeInput {
  const r = record(value, drift);
  if (r.kind === 'ADD') {
    keys(r, ['kind','schoolName','schoolSlug','timezone','expectedRecurringTotalMinor'], drift);
    if (typeof r.schoolName !== 'string' || r.schoolName.trim().length < 1 || r.schoolName.length > 120 || /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(r.schoolName)
      || typeof r.schoolSlug !== 'string' || r.schoolSlug.length > 80 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(r.schoolSlug)
      || typeof r.timezone !== 'string' || r.timezone.length > 64 || !TZ.test(r.timezone) || !totalOrNull(r.expectedRecurringTotalMinor)) drift();
  } else if (r.kind === 'CLOSE') {
    keys(r, ['kind','schoolId','expectedRecurringTotalMinor'], drift);
    if (!uuid(r.schoolId) || !totalOrNull(r.expectedRecurringTotalMinor)) drift();
  } else drift();
  return r as unknown as SaasLocationChangeInput;
}
const FAILURES: readonly string[] = ['PROVIDER_REJECTED','PAYMENT_FAILED','CHANGED_BEFORE_PROVIDER'];
export function validateSaasLocationChange(value: unknown): SaasLocationChange {
  const r = record(value, drift);
  keys(r, ['changeId','organizationId','kind','status','schoolId','schoolName','fromCount','toCount','billed','extraLocationPriceMinor',
    'recurringTotalMinor','proratedAmountMinor','failureReason','requestedAt','completedAt'], drift);
  if (!uuid(r.changeId) || !uuid(r.organizationId) || !(r.kind === 'ADD' || r.kind === 'CLOSE')
    || !['PENDING_PROVIDER','APPLIED','FAILED'].includes(r.status as string) || !nullable(r.schoolId, uuid)
    || !(r.schoolName === null || (typeof r.schoolName === 'string' && r.schoolName.length >= 1 && r.schoolName.length <= 120))
    || !integer(r.fromCount, 1, 20) || !integer(r.toCount, 1, 20) || r.toCount !== (r.fromCount as number) + (r.kind === 'ADD' ? 1 : -1)
    || typeof r.billed !== 'boolean' || !(r.billed ? integer(r.extraLocationPriceMinor, 100, 1_000_000) && integer(r.recurringTotalMinor, 100, 10_000_000)
      : r.extraLocationPriceMinor === null && r.recurringTotalMinor === null)
    || !(r.proratedAmountMinor === null || integer(r.proratedAmountMinor, 0, 10_000_000))
    || !(r.status === 'FAILED' ? FAILURES.includes(r.failureReason as string) : r.failureReason === null)
    || (r.status === 'APPLIED' && r.schoolId === null)
    || !timestamp(r.requestedAt) || !(r.status === 'PENDING_PROVIDER' ? r.completedAt === null : timestamp(r.completedAt))) drift();
  return r as unknown as SaasLocationChange;
}
export function validateSaasLocationChangeReceipt(value: unknown): SaasLocationChangeReceipt {
  const r = record(value, drift); keys(r, ['change','replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  return { change: validateSaasLocationChange(r.change), replayed: r.replayed as boolean };
}
export function validateSaasLocationChangesView(value: unknown): SaasLocationChangesView {
  const r = record(value, drift);
  keys(r, ['schoolId','organizationId','locations','billing','canChange','countMismatch','changes','asOf'], drift);
  if (!uuid(r.schoolId) || !uuid(r.organizationId) || !Array.isArray(r.locations) || r.locations.length < 1 || r.locations.length > 20
    || typeof r.canChange !== 'boolean' || typeof r.countMismatch !== 'boolean' || !Array.isArray(r.changes) || r.changes.length > 20 || !timestamp(r.asOf)) drift();
  for (const l of r.locations as unknown[]) {
    const x = record(l, drift); keys(x, ['schoolId','name','closable','activeMembershipCount','openAutopayCount'], drift);
    if (!uuid(x.schoolId) || typeof x.name !== 'string' || x.name.length < 1 || x.name.length > 200 || typeof x.closable !== 'boolean'
      || !integer(x.activeMembershipCount, 0, 10_000_000) || !integer(x.openAutopayCount, 0, 10_000_000)) drift();
  }
  if (r.billing !== null) {
    const b = record(r.billing, drift);
    keys(b, ['billingInterval','recurringTotalMinor','extraLocationPriceMinor','totalAfterAddMinor','totalAfterCloseMinor'], drift);
    if (!['MONTHLY','ANNUAL','ONE_TIME'].includes(b.billingInterval as string) || !integer(b.recurringTotalMinor, 0, 10_000_000)
      || !(b.extraLocationPriceMinor === null || integer(b.extraLocationPriceMinor, 100, 1_000_000))
      || !(b.totalAfterAddMinor === null || integer(b.totalAfterAddMinor, 0, 20_000_000))
      || !(b.totalAfterCloseMinor === null || integer(b.totalAfterCloseMinor, -1_000_000, 10_000_000))) drift();
  }
  (r.changes as unknown[]).forEach(validateSaasLocationChange);
  return r as unknown as SaasLocationChangesView;
}

/**
 * 0828 (owner, David 2027-01-01): a paying school moves to another plan of the same kind. A cheaper plan (Done With You
 * back to HON OS; a founder to the founder HON OS price) starts at the next bill, with no partial refund; a dearer one
 * starts now and the school pays the prorated difference now (`proratedAmountMinor`). `expectedRecurringTotalMinor` is
 * the new monthly (or yearly) total the owner saw.
 */
export interface SaasPlanChangeInput { toOfferId: string; expectedRecurringTotalMinor: number }
export interface SaasPlanChange {
  changeId: string; organizationId: string; status: 'PENDING_PROVIDER' | 'APPLIED' | 'FAILED';
  fromOfferId: string; fromPlanName: string; toOfferId: string; toPlanName: string;
  fromBasePriceMinor: number; toBasePriceMinor: number; recurringTotalMinor: number;
  failureReason: 'PROVIDER_REJECTED' | 'CHANGED_BEFORE_PROVIDER' | null; proratedAmountMinor: number | null;
  requestedAt: string; completedAt: string | null;
}
export interface SaasPlanChangeReceipt { change: SaasPlanChange; replayed: boolean }
export interface SaasPlanChangesView {
  schoolId: string; organizationId: string;
  plan: { offerId: string; planName: string; offerKind: string; billingInterval: 'MONTHLY' | 'ANNUAL'; basePriceMinor: number;
    recurringTotalMinor: number; nextBillAt: string | null } | null;
  options: Array<{ offerId: string; planName: string; basePriceMinor: number; recurringTotalMinor: number; monthlyPremiumCredits: number }>;
  canChange: boolean; changes: SaasPlanChange[]; asOf: string;
}
const planName = (v: unknown) => typeof v === 'string' && v.length >= 1 && v.length <= 200;
export function validateSaasPlanChangeInput(value: unknown): SaasPlanChangeInput {
  const r = record(value, drift); keys(r, ['toOfferId','expectedRecurringTotalMinor'], drift);
  if (!uuid(r.toOfferId) || !integer(r.expectedRecurringTotalMinor, 100, 10_000_000)) drift();
  return r as unknown as SaasPlanChangeInput;
}
export function validateSaasPlanChange(value: unknown): SaasPlanChange {
  const r = record(value, drift);
  keys(r, ['changeId','organizationId','status','fromOfferId','fromPlanName','toOfferId','toPlanName','fromBasePriceMinor','toBasePriceMinor',
    'recurringTotalMinor','failureReason','proratedAmountMinor','requestedAt','completedAt'], drift);
  if (!uuid(r.changeId) || !uuid(r.organizationId) || !['PENDING_PROVIDER','APPLIED','FAILED'].includes(r.status as string)
    || !uuid(r.fromOfferId) || !uuid(r.toOfferId) || !planName(r.fromPlanName) || !planName(r.toPlanName)
    || !integer(r.fromBasePriceMinor, 100, 10_000_000) || !integer(r.toBasePriceMinor, 100, 10_000_000)
    || r.toBasePriceMinor === r.fromBasePriceMinor || !integer(r.recurringTotalMinor, 100, 10_000_000)
    || !(r.proratedAmountMinor === null || (r.status === 'APPLIED' && (r.toBasePriceMinor as number) > (r.fromBasePriceMinor as number)
      && integer(r.proratedAmountMinor, 0, (r.toBasePriceMinor as number) - (r.fromBasePriceMinor as number))))
    || !(r.status === 'FAILED' ? r.failureReason === 'PROVIDER_REJECTED' || r.failureReason === 'CHANGED_BEFORE_PROVIDER' : r.failureReason === null)
    || !timestamp(r.requestedAt) || !(r.status === 'PENDING_PROVIDER' ? r.completedAt === null : timestamp(r.completedAt))) drift();
  return r as unknown as SaasPlanChange;
}
export function validateSaasPlanChangeReceipt(value: unknown): SaasPlanChangeReceipt {
  const r = record(value, drift); keys(r, ['change','replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  return { change: validateSaasPlanChange(r.change), replayed: r.replayed as boolean };
}
export function validateSaasPlanChangesView(value: unknown): SaasPlanChangesView {
  const r = record(value, drift);
  keys(r, ['schoolId','organizationId','plan','options','canChange','changes','asOf'], drift);
  if (!uuid(r.schoolId) || !uuid(r.organizationId) || !Array.isArray(r.options) || r.options.length > 20 || typeof r.canChange !== 'boolean'
    || !Array.isArray(r.changes) || r.changes.length > 20 || !timestamp(r.asOf)) drift();
  if (r.plan !== null) {
    const p = record(r.plan, drift);
    keys(p, ['offerId','planName','offerKind','billingInterval','basePriceMinor','recurringTotalMinor','nextBillAt'], drift);
    if (!uuid(p.offerId) || !planName(p.planName) || typeof p.offerKind !== 'string' || !(p.billingInterval === 'MONTHLY' || p.billingInterval === 'ANNUAL')
      || !integer(p.basePriceMinor, 100, 10_000_000) || !integer(p.recurringTotalMinor, 100, 10_000_000) || !nullable(p.nextBillAt, timestamp)) drift();
  } else if ((r.options as unknown[]).length) drift();
  for (const o of r.options as unknown[]) {
    const x = record(o, drift); keys(x, ['offerId','planName','basePriceMinor','recurringTotalMinor','monthlyPremiumCredits'], drift);
    if (!uuid(x.offerId) || !planName(x.planName) || !integer(x.basePriceMinor, 100, 10_000_000) || !integer(x.recurringTotalMinor, 100, 10_000_000)
      || !integer(x.monthlyPremiumCredits, 0, 10_000_000)) drift();
  }
  (r.changes as unknown[]).forEach(validateSaasPlanChange);
  return r as unknown as SaasPlanChangesView;
}
