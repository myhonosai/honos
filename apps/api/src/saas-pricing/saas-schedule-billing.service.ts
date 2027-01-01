import { BadRequestException, Inject, Injectable, Optional, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import type { SaasScheduleBinding } from '@hon/contracts';
import { randomUUID } from 'node:crypto';
import { saasUuid, validateSaasScheduleAccessRetryInput, validateSaasScheduleAccessRetryReceipt, validateSaasScheduleBindingInput,
  validateSaasScheduleBindingReceipt, validateSaasScheduleBindingView, validateSaasScheduleEvidenceReceipt, validateSaasSchedulePastDueList,
  validateSaasSchedulePastDueSuspension, validateSaasScheduleWelcomeCreditInput, validateSaasScheduleWelcomeCreditReceipt,
  validateSaasLifetimeSwitchQuote, validateSaasLifetimeSwitchInput, validateSaasLifetimeSwitchReceipt, validateSaasHqLifetimeSwitchList,
  validateSaasLivePaymentProgram, validateSaasLivePaymentProgramInput, validateSaasLivePaymentProgramReceipt, validateSaasSchoolCheckoutMode,
  validateSaasSchoolLocationPricing, validateSaasLocationChangeInput, validateSaasLocationChangeReceipt, validateSaasLocationChangesView,
  validateSaasPlanChangeInput, validateSaasPlanChangeReceipt, validateSaasPlanChangesView, type SaasPlanChangeReceipt,
  type SaasLocationChangeReceipt, type SaasScheduleRequirements } from '@hon/contracts';
import { SaasBillingService } from '../saas-billing/saas-billing.service.js';
import { SUBSCRIPTION_SCHEDULE_PROVIDER, type ProviderScheduleRequirements, type ProviderSubscriptionScheduleAdapter } from '../payments/subscription-schedule-provider.js';
import { PaymentProviderError, WebhookVerificationError } from '../payments/payment-provider.js';
import type { ProviderLocationChangeRequest, ProviderPlanChangeRequest } from '../payments/subscription-schedule-provider.js';
import { SCHOOL_PAYMENT_ADAPTERS } from '../school-payments/school-payment-adapter.js';
import { chargeEvidence, invoiceEvidence, lifetimeEvidenceFromCheckout, routeStripeScheduleEvent, ScheduleEvidenceRefused,
  scheduleEvidenceDigest } from '../payments/stripe-schedule-evidence.js';

const PRODUCT: Record<SaasScheduleRequirements['billingInterval'], string> = {
  MONTHLY: 'HON OS (monthly)', ANNUAL: 'HON OS (annual)', ONE_TIME: 'HON OS (lifetime)' };
/** B0 P2: what a school is told while a hosted checkout is pending. Access still turns on only from verified evidence. */
export interface SaasScheduleCheckout { outcome: 'OPENED' | 'ALREADY_PAID'; checkoutUrl: string | null }

/** 0812: the database's provider instruction for a billed location change, checked exactly before anything is sent. */
function locationInstruction(v: unknown): (ProviderLocationChangeRequest & { mode: 'TEST' | 'LIVE' }) | null {
  if (v === null) return null;
  const r = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const keys = ['accountReference','basePriceMinor','billingInterval','bindingId','changeKey','extraCountAfter','extraCountBefore',
    'extraLocationPriceMinor','mode','prorate','scheduleReference','subscriptionReference'];
  const n = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x);
  const s = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= 200;
  if (Object.keys(r).sort().join() !== keys.join() || !s(r.bindingId) || !s(r.changeKey) || !(r.mode === 'TEST' || r.mode === 'LIVE')
    || !s(r.accountReference) || !s(r.subscriptionReference) || !s(r.scheduleReference) || !(r.billingInterval === 'MONTHLY' || r.billingInterval === 'ANNUAL')
    || !n(r.basePriceMinor) || !n(r.extraCountBefore) || !n(r.extraCountAfter) || !n(r.extraLocationPriceMinor) || typeof r.prorate !== 'boolean')
    throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
  return r as unknown as ProviderLocationChangeRequest & { mode: 'TEST' | 'LIVE' };
}

/** 0828: the database's provider instruction for a plan change, checked exactly before anything is sent. */
function planInstruction(v: unknown): (ProviderPlanChangeRequest & { mode: 'TEST' | 'LIVE' }) | null {
  if (v === null) return null;
  const r = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const keys = ['accountReference','billingInterval','bindingId','changeKey','fromBasePriceMinor','mode','prorate','scheduleReference','subscriptionReference','toBasePriceMinor'];
  const n = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 100;
  const s = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length <= 200;
  if (Object.keys(r).sort().join() !== keys.join() || !s(r.bindingId) || !s(r.changeKey) || !(r.mode === 'TEST' || r.mode === 'LIVE')
    || !s(r.accountReference) || !s(r.subscriptionReference) || !s(r.scheduleReference) || !(r.billingInterval === 'MONTHLY' || r.billingInterval === 'ANNUAL')
    || !n(r.fromBasePriceMinor) || !n(r.toBasePriceMinor) || r.toBasePriceMinor === r.fromBasePriceMinor
    || r.prorate !== ((r.toBasePriceMinor as number) > (r.fromBasePriceMinor as number)))
    throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
  return r as unknown as ProviderPlanChangeRequest & { mode: 'TEST' | 'LIVE' };
}

const parse = <T>(fn: () => T): T => { try { return fn(); } catch { throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' }); } };

function providerRequirements(r: SaasScheduleRequirements): ProviderScheduleRequirements {
  return Object.freeze({ generationId:r.generationId, generationDigest:r.generationDigest, organizationId:r.organizationId, schoolId:r.schoolId,
    acceptanceId:r.acceptanceId, acceptanceDigest:r.acceptanceDigest, scheduleDigest:r.scheduleDigest, offerId:r.offerId,
    offerSetId:r.offerSetId, offerSetVersion:r.offerSetVersion, acceptedOfferDigest:r.acceptedOfferDigest,
    disclosureVersion:r.disclosureVersion, disclosureText:r.disclosureText, currency:r.currency,
    // One locked price for as long as the school stays subscribed: no introductory phase, renewal equals the first charge.
    initialAmountMinor:r.lockedPriceMinor, renewalAmountMinor:r.lockedPriceMinor, billingInterval:r.billingInterval, introductoryPaidPeriods:0,
    periodCountingRule:r.periodCountingRule, refundTerms:Object.freeze({...r.refundTerms}), cancellationTerms:Object.freeze({...r.cancellationTerms}),
    // 0811: a group plan's charge is split on the provider's page into the first location and each extra one.
    ...(r.locations ? { locations:Object.freeze({...r.locations}) } : {}) });
}

/**
 * B2 uses a two-transaction protocol: DB intent -> test-only idempotent adapter -> DB observation.
 * The default adapter is unconfigured, so this service refuses before any network I/O or billing effect.
 */
@Injectable()
export class SaasScheduleBillingService {
  constructor(private readonly billing: SaasBillingService,
    @Inject(SUBSCRIPTION_SCHEDULE_PROVIDER) private readonly provider: ProviderSubscriptionScheduleAdapter,
    /** 0784: the tuition adapters, only to tell whether this API runs live tuition. */
    @Optional() @Inject(SCHOOL_PAYMENT_ADAPTERS) private readonly tuition: Map<string, { readonly mode: 'TEST' | 'LIVE'; readiness(): string }> | null = null) {}

  /**
   * 0783: a binding is served only by an adapter of its own mode, so a test key can never act on a live plan, or a live
   * key on a test plan. Checked before any provider call; the database checks the same on everything recorded.
   */
  private ownMode(binding: SaasScheduleBinding): void {
    if (binding.mode !== this.provider.mode)
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH', detail: 'This plan was opened in another payment mode; nothing was sent to the provider.' });
  }

  async start(subject: string, school: unknown, body: unknown, key: unknown) {
    const [s,input,k] = parse(() => [saasUuid(school), validateSaasScheduleBindingInput(body), saasUuid(key)] as const);
    const intent = await this.billing.call('startScheduleBinding', [subject,s,JSON.stringify(input),k,randomUUID(),randomUUID()], validateSaasScheduleBindingReceipt);
    // An observed binding is the durable result for every later identical command; never re-contact an adapter.
    if (intent.binding.status !== 'PENDING_PROVIDER_BINDING') return intent;
    this.ownMode(intent.binding);
    // B0 P2: a hosted-checkout provider (Stripe test mode) binds only after the school pays on the provider's page.
    if (this.provider.openCheckout)
      return { ...intent, checkout: await this.openCheckout(intent.binding, intent.binding.requirements.lockedPriceMinor, intent.replayed) };
    // The original human command already committed the intent. A replayed pending receipt means its adapter/observation
    // outcome is uncertain, not that a second provider operation is authorized. Preserve the original identity for a
    // separate reconciliation worker rather than calling bindOrFindSchedule again from this browser retry path.
    if (intent.replayed) throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED', detail: 'The original binding is pending reconciliation; retry did not contact a provider or create another schedule.' });
    let observation;
    try {
      observation = await this.provider.bindOrFindSchedule({ bindingId:intent.binding.bindingId, bindingKey:intent.binding.bindingKey,
        requirementsDigest:intent.binding.requirementsDigest, requirements:providerRequirements(intent.binding.requirements) });
    } catch {
      // The intent is durable but the adapter outcome is unknown. A browser retry preserves the binding and enters
      // reconciliation without adapter I/O; only a future privileged reconciler may inspect the original binding key.
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', detail: 'Do not assume a provider binding took effect; the original binding requires reconciliation before any further provider inspection.' });
    }
    return this.billing.call('recordScheduleBindingObservation', [intent.binding.bindingId,JSON.stringify(observation),randomUUID(),randomUUID()], validateSaasScheduleBindingReceipt);
  }

  /** 0783, HQ (owner or billing operator): the live payment program, plus whether this API itself runs in live mode. */
  async readLiveProgram(subject: string) {
    const program = await this.billing.call('readLivePaymentProgram',[subject],validateSaasLivePaymentProgram);
    return { program, apiMode: this.apiMode(), tuitionApiMode: this.tuitionApiMode() };
  }
  /**
   * 0783, live human HQ owner only (database-enforced): turn real payments on (confirmation TAKE_REAL_PAYMENTS_LIVE) or stop
   * new live sign-ups; 0784 tuition; 0809 paid access (PAYMENTS_TURN_PLANS_ON / STOP_PAID_ACCESS, database refuses it unless
   * live plans are on). Turning on is refused here unless this API already runs the live adapter, so a school is never sent
   * to a test payment page while HQ shows live, or the reverse.
   */
  async setLiveProgram(subject: string, body: unknown, key: unknown) {
    const [input,k] = parse(() => [validateSaasLivePaymentProgramInput(body), saasUuid(key)] as const);
    if (input.action === 'TURN_ON_LIVE' && this.apiMode() !== 'LIVE')
      throw new ServiceUnavailableException({ code: 'SAAS_LIVE_PAYMENTS_NOT_CONFIGURED', detail: 'The server is not set up for live payments yet; nothing changed.' });
    // 0809: paid access follows real money only, so it also needs this API to run the live plan adapter.
    if (input.action === 'TURN_ON_PAID_ACCESS' && this.apiMode() !== 'LIVE')
      throw new ServiceUnavailableException({ code: 'SAAS_LIVE_PAYMENTS_NOT_CONFIGURED', detail: 'The server is not set up for live payments yet; nothing changed.' });
    if (input.action === 'TURN_ON_LIVE_TUITION' && this.tuitionApiMode() !== 'LIVE')
      throw new ServiceUnavailableException({ code: 'SAAS_LIVE_TUITION_NOT_CONFIGURED', detail: 'The server is not set up for live tuition yet; nothing changed.' });
    return this.billing.call('setLivePaymentProgram',[subject,JSON.stringify(input),k,randomUUID(),randomUUID()],validateSaasLivePaymentProgramReceipt);
  }
  /** 0783, school purchaser: what a new subscription would open. OFF unless the database program and this API agree. */
  async readCheckoutMode(subject: string, school: unknown) {
    const r = await this.billing.call('readSchoolCheckoutMode',[subject,parse(() => saasUuid(school))],validateSaasSchoolCheckoutMode);
    return r.mode === this.apiMode() ? r : { ...r, mode: 'OFF' as const };
  }
  /** 0811, school purchaser: how many locations a new plan covers and each extra location's price. */
  readLocationPricing(subject: string, school: unknown) {
    const s = parse(() => saasUuid(school));
    return this.billing.call('readSchoolLocationPricing',[subject,s],validateSaasSchoolLocationPricing).then(r => {
      if (r.schoolId.toLowerCase() !== s.toLowerCase()) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
      return r;
    });
  }
  /** 0812, group owner or purchaser at every location: the organization's locations, the total after one more or one fewer, recent changes. */
  readLocationChanges(subject: string, school: unknown) {
    const s = parse(() => saasUuid(school));
    return this.billing.call('readLocationChanges',[subject,s],validateSaasLocationChangesView).then(r => {
      if (r.schoolId.toLowerCase() !== s.toLowerCase()) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
      return r;
    });
  }

  /**
   * 0812, group owner or purchaser at every location (owner, David 2026-12-19: "Owner adds it, sees new total"): add or close
   * a location. The database records the request after checking the confirmed new total. With nothing billed it happens at
   * once. A paying plan's change goes to the provider (ADD charged now for the rest of the period; CLOSE off the next bill,
   * never a refund) and is recorded only from a definite answer: a declined charge, a refusal or a count someone else changed
   * records FAILED (nothing created); an unknown outcome leaves the change pending for "Check again" (resumeLocationChange) or
   * the same request with the same key (idempotent; a change already in place is read back, never sent twice).
   */
  async changeLocations(subject: string, school: unknown, body: unknown, key: unknown): Promise<SaasLocationChangeReceipt> {
    const [s,input,k] = parse(() => [saasUuid(school), validateSaasLocationChangeInput(body), saasUuid(key)] as const);
    const raw = await this.billing.call('requestLocationChange',[subject,s,JSON.stringify(input),k,randomUUID(),randomUUID()], v => v);
    return this.driveLocationChange(subject, s, raw);
  }

  /** 0812 "Check again": any person allowed to change this organization's locations finishes a change still in flight. */
  async resumeLocationChange(subject: string, school: unknown, change: unknown): Promise<SaasLocationChangeReceipt> {
    const [s,c] = parse(() => [saasUuid(school), saasUuid(change)] as const);
    const raw = await this.billing.call('resumeLocationChange',[subject,s,c], v => v);
    const r = await this.driveLocationChange(subject, s, raw);
    if (r.change.changeId.toLowerCase() !== c.toLowerCase()) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
    return r;
  }

  private async driveLocationChange(subject: string, s: string, raw: unknown): Promise<SaasLocationChangeReceipt> {
    const intent = validateSaasLocationChangeReceipt({ change: (raw as Record<string, unknown>)?.change, replayed: (raw as Record<string, unknown>)?.replayed });
    const instruction = locationInstruction((raw as Record<string, unknown>)?.provider ?? null);
    if (intent.change.status !== 'PENDING_PROVIDER' || !instruction) return intent;
    if (instruction.changeKey !== intent.change.changeId) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
    if (instruction.mode !== this.provider.mode || !this.provider.changeLocations)
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH', detail: 'The location change is saved and waits; nothing was sent to the provider.' });
    const { mode: _mode, ...request } = instruction;
    let outcome: Record<string, unknown>;
    try {
      const o = await this.provider.changeLocations(request);
      if (o.outcome !== 'APPLIED' || o.changeKey !== request.changeKey) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
      outcome = { status: 'APPLIED', changedAt: o.changedAt, invoiceReference: o.invoiceReference, proratedAmountMinor: o.proratedAmountMinor };
    } catch (error) {
      // Only a definite "nothing changed" is recorded as FAILED; anything else stays pending for "Check again".
      const reason = error instanceof PaymentProviderError ? error.reason : null;
      const definite = error instanceof PaymentProviderError && (error.outcome === 'PRE_SEND' || (error.outcome === 'FAILED'
        && (reason === 'PAYMENT_FAILED' || reason === 'PROVIDER_REJECTED' || reason === 'CHANGED_BEFORE_PROVIDER')));
      if (!definite) throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', detail: 'The location change is saved; use Check again. Do not assume it took effect.' });
      outcome = { status: 'FAILED', failureReason: reason === 'PAYMENT_FAILED' || reason === 'CHANGED_BEFORE_PROVIDER' ? reason : 'PROVIDER_REJECTED' };
    }
    const done = await this.billing.call('completeLocationChange',[subject,s,intent.change.changeId,JSON.stringify(outcome),randomUUID(),randomUUID()],
      v => validateSaasLocationChangeReceipt({ change: (v as Record<string, unknown>)?.change, replayed: (v as Record<string, unknown>)?.replayed }));
    return { change: done.change, replayed: intent.replayed };
  }

  /** 0828, the same people who may change locations: the plan now, the cheaper plans it can move to with the new total, recent changes. */
  readPlanChanges(subject: string, school: unknown) {
    const s = parse(() => saasUuid(school));
    return this.billing.call('readPlanChanges',[subject,s],validateSaasPlanChangesView).then(r => {
      if (r.schoolId.toLowerCase() !== s.toLowerCase()) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
      return r;
    });
  }

  /**
   * 0828 (owner, David 2027-01-01: "downgrade any time, effective at the next bill, no partial refund"): move a paying plan to
   * a cheaper plan of the same kind after confirming the new total. The provider swaps the base price with no proration, so
   * the period already paid keeps its plan and the next bill is the new price. Recorded only from a definite answer; an
   * unknown outcome stays pending for "Check again" or the same request with the same key (never sent twice).
   */
  async changePlan(subject: string, school: unknown, body: unknown, key: unknown): Promise<SaasPlanChangeReceipt> {
    const [s,input,k] = parse(() => [saasUuid(school), validateSaasPlanChangeInput(body), saasUuid(key)] as const);
    const raw = await this.billing.call('requestPlanChange',[subject,s,JSON.stringify(input),k,randomUUID(),randomUUID()], v => v);
    return this.drivePlanChange(subject, s, raw);
  }

  /** 0828 "Check again": any person allowed to change this organization's plan finishes a change still in flight. */
  async resumePlanChange(subject: string, school: unknown, change: unknown): Promise<SaasPlanChangeReceipt> {
    const [s,c] = parse(() => [saasUuid(school), saasUuid(change)] as const);
    const raw = await this.billing.call('resumePlanChange',[subject,s,c], v => v);
    const r = await this.drivePlanChange(subject, s, raw);
    if (r.change.changeId.toLowerCase() !== c.toLowerCase()) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
    return r;
  }

  private async drivePlanChange(subject: string, s: string, raw: unknown): Promise<SaasPlanChangeReceipt> {
    const intent = validateSaasPlanChangeReceipt({ change: (raw as Record<string, unknown>)?.change, replayed: (raw as Record<string, unknown>)?.replayed });
    const instruction = planInstruction((raw as Record<string, unknown>)?.provider ?? null);
    if (intent.change.status !== 'PENDING_PROVIDER' || !instruction) return intent;
    if (instruction.changeKey !== intent.change.changeId) throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
    if (instruction.mode !== this.provider.mode || !this.provider.changePlan)
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH', detail: 'The plan change is saved and waits; nothing was sent to the provider.' });
    const { mode: _mode, ...request } = instruction;
    let outcome: Record<string, unknown>;
    try {
      const o = await this.provider.changePlan(request);
      if (o.outcome !== 'APPLIED' || o.changeKey !== request.changeKey) throw new PaymentProviderError('UNKNOWN', 'PROVIDER_UNKNOWN');
      outcome = { status: 'APPLIED', changedAt: o.changedAt, invoiceReference: o.invoiceReference, proratedAmountMinor: o.proratedAmountMinor };
    } catch (error) {
      // Only a definite "nothing changed" is recorded as FAILED; anything else stays pending for "Check again".
      const reason = error instanceof PaymentProviderError ? error.reason : null;
      const definite = error instanceof PaymentProviderError && (error.outcome === 'PRE_SEND' || (error.outcome === 'FAILED'
        && (reason === 'PROVIDER_REJECTED' || reason === 'CHANGED_BEFORE_PROVIDER')));
      if (!definite) throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', detail: 'The plan change is saved; use Check again. Do not assume it took effect.' });
      outcome = { status: 'FAILED', failureReason: reason === 'CHANGED_BEFORE_PROVIDER' ? reason : 'PROVIDER_REJECTED' };
    }
    const done = await this.billing.call('completePlanChange',[subject,s,intent.change.changeId,JSON.stringify(outcome),randomUUID(),randomUUID()],
      v => validateSaasPlanChangeReceipt({ change: (v as Record<string, unknown>)?.change, replayed: (v as Record<string, unknown>)?.replayed }));
    return { change: done.change, replayed: intent.replayed };
  }

  private tuitionApiMode(): 'OFF' | 'TEST' | 'LIVE' {
    const stripe = this.tuition?.get('STRIPE_CONNECT');
    return !stripe || stripe.readiness() !== 'READY' ? 'OFF' : stripe.mode;
  }
  private apiMode(): 'OFF' | 'TEST' | 'LIVE' {
    // The default unconfigured provider (no Stripe adapter set up) can never take a payment.
    return this.provider.identity === 'UNCONFIGURED' || !this.provider.mode ? 'OFF' : this.provider.mode;
  }

  read(subject: string, school: unknown, binding: unknown) {
    const [s,b] = parse(() => [saasUuid(school),saasUuid(binding)] as const);
    return this.billing.call('readScheduleBinding',[subject,s,b],validateSaasScheduleBindingView);
  }
  readHq(subject: string, binding: unknown) {
    return this.billing.call('readScheduleBindingHq',[subject,parse(() => saasUuid(binding))],validateSaasScheduleBindingView);
  }

  /** HQ owner only (database-enforced): re-run access activation for an ACTIVE binding whose access is in review. */
  async retryAccess(subject: string, binding: unknown, body: unknown, key: unknown) {
    const [b,input,k] = parse(() => [saasUuid(binding), validateSaasScheduleAccessRetryInput(body), saasUuid(key)] as const);
    return this.billing.call('retryScheduleAccess',[subject,b,JSON.stringify(input),k,randomUUID(),randomUUID()],validateSaasScheduleAccessRetryReceipt);
  }

  /**
   * Privileged worker only (no route). A PENDING binding whose provider outcome is unknown: look the original binding key up
   * (never create), then record exactly one definite answer. UNKNOWN or a provider error records nothing and stays retryable.
   */
  async reconcilePending(binding: SaasScheduleBinding) {
    if (binding.status !== 'PENDING_PROVIDER_BINDING') return { binding, replayed: true };
    this.ownMode(binding);
    const request = { bindingId:binding.bindingId, bindingKey:binding.bindingKey, requirementsDigest:binding.requirementsDigest,
      requirements:providerRequirements(binding.requirements) };
    let found;
    try { found = await this.provider.findByBindingKey(request); }
    catch { throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' }); }
    if (found.outcome === 'UNKNOWN') throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' });
    if (found.outcome === 'BOUND' || found.outcome === 'ALREADY_BOUND')
      return this.billing.call('recordScheduleBindingObservation', [binding.bindingId,JSON.stringify(found),randomUUID(),randomUUID()], validateSaasScheduleBindingReceipt);
    return this.billing.call('recordScheduleBindingReconciliation', [binding.bindingId,JSON.stringify(found)], validateSaasScheduleBindingReceipt);
  }

  /**
   * Privileged worker only (no route). A bound binding that was never paid: ask the provider to cancel it, and only a
   * confirmed "cancelled, nothing collected" is recorded. The database still refuses unless the owner-recorded unpaid
   * window has elapsed and no money evidence exists.
   */
  async expireUnpaid(binding: SaasScheduleBinding) {
    if (binding.status !== 'BOUND_TEST_ONLY' || !binding.providerAccountReference || !binding.providerSubscriptionReference || !binding.providerScheduleReference)
      throw new BadRequestException({ code: 'SAAS_SCHEDULE_BINDING_NOT_EXPIRABLE' });
    this.ownMode(binding);
    let observed;
    try {
      observed = await this.provider.cancelUnpaidSchedule({ bindingId:binding.bindingId, accountReference:binding.providerAccountReference,
        subscriptionReference:binding.providerSubscriptionReference, scheduleReference:binding.providerScheduleReference });
    } catch { throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' }); }
    if (observed.outcome !== 'CANCELLED_NOTHING_COLLECTED') throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED' });
    return this.billing.call('recordScheduleBindingExpiry', [binding.bindingId,JSON.stringify(observed)], validateSaasScheduleBindingReceipt);
  }

  /**
   * Worker (0324): plans whose 7-day grace after the last paid period has passed with no renewal. Ids only; each one is
   * suspended by its own command, which rechecks everything under the organization and binding locks.
   */
  listPastDue(limit = 50) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
    return this.billing.call('listSchedulePastDueBindings', [String(limit)], validateSaasSchedulePastDueList);
  }

  /** Worker (0324): suspend one past-due plan (owner terms v2). The database decides from its own clock; safe to repeat. */
  suspendPastDue(bindingId: unknown) {
    const id = parse(() => saasUuid(bindingId));
    return this.billing.call('recordSchedulePastDueSuspension', [id], validateSaasSchedulePastDueSuspension);
  }

  /**
   * School purchaser, before the first payment (owner OD-4: cancel at no cost). Reads the binding through the school-scoped
   * read (authority + exact school), asks the provider to cancel, and records only a confirmed "cancelled, nothing
   * collected". The database rechecks authority, status and money evidence after its locks.
   */
  async cancelBeforePayment(subject: string, school: unknown, bindingId: unknown, key: unknown) {
    const [s,b,k] = parse(() => [saasUuid(school),saasUuid(bindingId),saasUuid(key)] as const);
    const binding = await this.billing.call('readScheduleBinding',[subject,s,b],validateSaasScheduleBindingView);
    if (binding.status === 'CANCELLED_BEFORE_PAYMENT') return { binding, replayed: true };
    if (binding.status !== 'BOUND_TEST_ONLY' || binding.qualifyingPaidPeriodCount !== 0 || !binding.providerAccountReference
      || !binding.providerSubscriptionReference || !binding.providerScheduleReference)
      throw new UnprocessableEntityException({ code: 'SAAS_SCHEDULE_BINDING_NOT_CANCELLABLE' });
    this.ownMode(binding);
    let observed;
    try {
      observed = await this.provider.cancelUnpaidSchedule({ bindingId:binding.bindingId, accountReference:binding.providerAccountReference,
        subscriptionReference:binding.providerSubscriptionReference, scheduleReference:binding.providerScheduleReference });
    } catch { throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' }); }
    // A collected or unknown provider answer is never recorded as a no-cost cancellation.
    if (observed.outcome !== 'CANCELLED_NOTHING_COLLECTED') throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED' });
    return this.billing.call('cancelScheduleBinding',[subject,s,b,JSON.stringify(observed),k,randomUUID(),randomUUID()],validateSaasScheduleBindingReceipt);
  }

  /**
   * 0708, HQ owner only (database-enforced): record one approved welcome credit on the referred school's HON OS plan,
   * then ask the provider to put the same amount on the customer's balance under the credit's key. A provider failure
   * leaves the recorded credit in place; a retry with the same idempotency key replays the record and re-sends the same
   * idempotent provider credit. Until the provider applies it, the next renewal arrives at full price and is held for review.
   */
  async applyWelcomeCredit(subject: string, binding: unknown, body: unknown, key: unknown) {
    const [b,input,k] = parse(() => [saasUuid(binding), validateSaasScheduleWelcomeCreditInput(body), saasUuid(key)] as const);
    const receipt = await this.billing.call('applyScheduleWelcomeCredit',
      [subject,input.rewardEntryId,JSON.stringify({ bindingId:b, expectedEntryVersion:input.expectedEntryVersion }),k,randomUUID(),randomUUID()],
      validateSaasScheduleWelcomeCreditReceipt);
    let observed;
    try {
      observed = await this.provider.creditCustomerBalance({ accountReference:receipt.providerAccountReference, amountMinor:receipt.amountMinor,
        currency:'USD', creditKey:receipt.providerCreditKey });
    } catch {
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', detail: 'The credit is recorded; retry with the same idempotency key to send it to the provider.' });
    }
    if (observed.outcome !== 'CREDITED' || observed.creditKey !== receipt.providerCreditKey || observed.amountMinor !== receipt.amountMinor)
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED' });
    return { ...receipt, providerCredited: true as const };
  }

  /** 0709: the school's switch-to-lifetime quote (credit for the unused whole days of its current paid period). */
  lifetimeSwitchQuote(subject: string, school: unknown) {
    return this.billing.call('readLifetimeSwitchQuote',[subject,parse(() => saasUuid(school))],validateSaasLifetimeSwitchQuote);
  }
  /** 0709: HQ list of switches to lifetime, newest first. */
  hqLifetimeSwitches(subject: string, limit = 100) {
    return this.billing.call('readHqLifetimeSwitches',[subject,String(limit)],validateSaasHqLifetimeSwitchList);
  }

  /**
   * 0709: sign up for a switch to lifetime. Same two-transaction protocol as start() (DB intent -> idempotent TEST adapter
   * -> DB observation), then the fixed switch credit goes on the new customer's provider balance under the switch's own
   * key, so the one-time charge is the lifetime price minus the credit. If that credit fails, the sign-up stays; a retry
   * with the same idempotency key re-sends the same idempotent credit. Until it lands, a full-price payment is held for
   * review, never counted. No refund is ever sent.
   */
  async startLifetimeSwitch(subject: string, school: unknown, body: unknown, key: unknown) {
    const [s,input,k] = parse(() => [saasUuid(school), validateSaasLifetimeSwitchInput(body), saasUuid(key)] as const);
    const intent = await this.billing.call('startLifetimeSwitch',[subject,s,JSON.stringify(input),k,randomUUID(),randomUUID()],validateSaasLifetimeSwitchReceipt);
    // B0 P2: with Stripe Checkout the switch credit is taken off the one-time price itself (a payment page does not use
    // the customer balance), so the school pays exactly the amount due and no balance credit is sent.
    if (intent.binding.status === 'PENDING_PROVIDER_BINDING') this.ownMode(intent.binding);
    if (this.provider.openCheckout) {
      if (intent.binding.status !== 'PENDING_PROVIDER_BINDING') return { ...intent, providerCredited: true };
      return { ...intent, providerCredited: true, checkout: await this.openCheckout(intent.binding, intent.lifetimeSwitch.amountDueMinor, intent.replayed) };
    }
    let bound = intent;
    if (intent.binding.status === 'PENDING_PROVIDER_BINDING') {
      if (intent.replayed) throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED', detail: 'The original switch binding is pending reconciliation; retry did not contact a provider or create another schedule.' });
      let observation;
      try {
        observation = await this.provider.bindOrFindSchedule({ bindingId:intent.binding.bindingId, bindingKey:intent.binding.bindingKey,
          requirementsDigest:intent.binding.requirementsDigest, requirements:providerRequirements(intent.binding.requirements) });
      } catch {
        throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', detail: 'Do not assume a provider binding took effect; the original binding requires reconciliation before any further provider inspection.' });
      }
      const observed = await this.billing.call('recordScheduleBindingObservation', [intent.binding.bindingId,JSON.stringify(observation),randomUUID(),randomUUID()], validateSaasScheduleBindingReceipt);
      bound = { ...intent, binding: observed.binding };
    }
    if (bound.binding.status !== 'BOUND_TEST_ONLY' || bound.lifetimeSwitch.creditMinor === 0 || !bound.binding.providerAccountReference)
      return { ...bound, providerCredited: bound.lifetimeSwitch.creditMinor === 0 };
    let credited;
    try {
      credited = await this.provider.creditCustomerBalance({ accountReference:bound.binding.providerAccountReference, amountMinor:bound.lifetimeSwitch.creditMinor,
        currency:'USD', creditKey:bound.lifetimeSwitch.providerCreditKey });
    } catch {
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', detail: 'The switch is recorded; retry with the same idempotency key to send its credit to the provider.' });
    }
    if (credited.outcome !== 'CREDITED' || credited.creditKey !== bound.lifetimeSwitch.providerCreditKey || credited.amountMinor !== bound.lifetimeSwitch.creditMinor)
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED' });
    return { ...bound, providerCredited: true };
  }

  /**
   * B0 P2: open (or, on a replay of the same start command, reopen) the provider's hosted checkout for a PENDING binding.
   * Idempotent on the binding key at the provider. A replay first asks the provider whether this binding was already paid,
   * so a school can never be sold the same plan twice. Nothing is recorded here: the binding stays PENDING until the
   * provider's signed checkout-completed event binds it.
   */
  private async openCheckout(binding: SaasScheduleBinding, amountMinor: number, reopen: boolean): Promise<SaasScheduleCheckout> {
    const origin = process.env.HON_PUBLIC_ORIGIN;
    if (!origin || !/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin)) throw new ServiceUnavailableException({ code: 'SAAS_PAYMENTS_NOT_CONFIGURED' });
    const back = `${origin}/staff/subscription?binding=${binding.bindingId}`;
    let opened;
    try {
      opened = await this.provider.openCheckout!({ bindingId:binding.bindingId, bindingKey:binding.bindingKey, requirementsDigest:binding.requirementsDigest,
        requirements:providerRequirements(binding.requirements), amountMinor, productName:PRODUCT[binding.requirements.billingInterval],
        successUrl:`${back}&result=success`, cancelUrl:`${back}&result=cancelled`, reopen });
    } catch {
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', detail: 'Nothing was charged by HON. Retry the same request with the same key to reopen the same checkout.' });
    }
    if (opened.bindingId !== binding.bindingId || (opened.outcome === 'OPENED') !== (typeof opened.checkoutUrl === 'string'))
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_BINDING_RECONCILIATION_REQUIRED' });
    return { outcome: opened.outcome, checkoutUrl: opened.checkoutUrl };
  }

  /**
   * B0 P2 webhook route. Returns null for events that are not HON OS schedule events (the B5 checkout handler takes them).
   * The signature is verified first; only then is the binding named in the signed event read (STRIPE bindings only), and
   * every reference Stripe names must equal the binding's. Paid evidence before the bind is recorded is refused by the
   * database (not ready), so the non-2xx answer makes Stripe redeliver it.
   */
  async handleStripeWebhook(rawBody: unknown, signature: string | undefined): Promise<{ outcome: string; replayed: boolean } | null> {
    if (!this.provider.verifyScheduleEvent) return null;
    if (!Buffer.isBuffer(rawBody)) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    let event: Record<string, unknown>, route;
    try { event = this.provider.verifyScheduleEvent(rawBody, signature); route = routeStripeScheduleEvent(event); }
    catch (error) {
      if (error instanceof WebhookVerificationError || error instanceof ScheduleEvidenceRefused) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
      throw error;
    }
    if (route.kind === 'NOT_SCHEDULE') return null;
    if (route.kind === 'CHECKOUT_CLOSED') return { outcome: 'CHECKOUT_CLOSED_NOTHING_RECORDED', replayed: false };
    let bindingId: string, related: string | null = null;
    if (route.kind === 'CHARGE') {
      let found;
      try { found = await this.provider.resolveChargeBinding!(route.chargeReference); }
      catch { throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' }); }
      if (!found) return null;
      bindingId = found.bindingId; related = found.relatedReference;
    } else bindingId = route.bindingId;
    let { binding } = await this.billing.call('readScheduleBindingForProvider', [bindingId], validateSaasScheduleBindingReceipt);
    // 0783: an event signed with one mode's secret never acts on a binding of the other mode.
    if (binding.mode !== this.provider.mode) throw new BadRequestException({ code: 'INVALID_WEBHOOK', reason: 'MODE_MISMATCH' });
    try {
      if (route.kind === 'CHECKOUT_COMPLETED') {
        if (binding.status === 'PENDING_PROVIDER_BINDING') {
          let observation;
          try {
            observation = await this.provider.bindOrFindSchedule({ bindingId:binding.bindingId, bindingKey:binding.bindingKey,
              requirementsDigest:binding.requirementsDigest, requirements:providerRequirements(binding.requirements), checkoutSessionReference:route.sessionReference });
          } catch { throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE' }); }
          binding = (await this.billing.call('recordScheduleBindingObservation', [binding.bindingId,JSON.stringify(observation),randomUUID(),randomUUID()],
            validateSaasScheduleBindingReceipt)).binding;
        }
        // A recurring plan's first payment arrives as its own invoice.paid; a lifetime payment is this checkout.
        if (binding.requirements.billingInterval !== 'ONE_TIME') return { outcome: 'BOUND', replayed: false };
        const evidence = lifetimeEvidenceFromCheckout(event, binding);
        const r = await this.ingestVerifiedTestEvidence(evidence, scheduleEvidenceDigest(evidence));
        return { outcome: r.outcome, replayed: false };
      }
      if (binding.status === 'PENDING_PROVIDER_BINDING') throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_EVENT_NOT_READY' });
      // 0812: a location ADD's proration invoice is not a paid period. A failed one changed nothing (the ADD was refused);
      // a paid one is acknowledged once its change records it, and redelivered (503) until then.
      const invoice = route.kind === 'INVOICE' ? (event.data as { object?: Record<string, unknown> } | undefined)?.object ?? {} : null;
      if (invoice && invoice.billing_reason === 'subscription_update') {
        if (event.type === 'invoice.payment_failed') return { outcome: 'LOCATION_CHANGE_NOT_CHARGED', replayed: false };
        const id = typeof invoice.id === 'string' && /^in_[A-Za-z0-9]{1,100}$/.test(invoice.id) ? invoice.id : null;
        if (!id) throw new BadRequestException({ code: 'INVALID_WEBHOOK', reason: 'MALFORMED_EVENT' });
        const { known } = await this.billing.call('locationChangeInvoiceKnown',[binding.bindingId,id], v => {
          const r = v as { known?: unknown }; if (typeof r?.known !== 'boolean') throw new Error('drift'); return { known: r.known };
        });
        if (!known) throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_EVENT_NOT_READY' });
        return { outcome: 'LOCATION_CHANGE_INVOICE', replayed: false };
      }
      const evidence = route.kind === 'INVOICE' ? invoiceEvidence(event, binding) : chargeEvidence(event, binding, related!);
      const r = await this.ingestVerifiedTestEvidence(evidence, scheduleEvidenceDigest(evidence));
      return { outcome: r.outcome, replayed: false };
    } catch (error) {
      if (error instanceof ScheduleEvidenceRefused) throw new BadRequestException({ code: 'INVALID_WEBHOOK', reason: error.reason });
      throw error;
    }
  }

  /**
   * Internal only: caller must already have verified raw provider bytes and selected the fixed TEST adapter.
   * 0709: after a paid switch, the old plan's schedule is stopped with no proration and no refund. The switch is already
   * final in the database. If the stop fails or is not confirmed exactly, this throws 503 so the webhook is NOT acknowledged
   * and the provider redelivers: the replay returns the stored receipt (with switchedFrom) and the idempotent stop is tried
   * again, so the old plan can never keep charging a lifetime school silently. Any old-plan renewal that still arrives is
   * held for review.
   */
  async ingestVerifiedTestEvidence(event: unknown, digest: unknown) {
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
    const receipt = await this.billing.call('ingestScheduleEvidence',[JSON.stringify(event),digest],validateSaasScheduleEvidenceReceipt);
    if (!receipt.switchedFrom) return receipt;
    const from = receipt.switchedFrom;
    const retry = 'The switch to lifetime is recorded; redeliver this event to stop the old schedule (no proration, no refund).';
    let r;
    try {
      r = await this.provider.stopScheduleNoRefund({ bindingId:from.bindingId, accountReference:from.accountReference,
        subscriptionReference:from.subscriptionReference, scheduleReference:from.scheduleReference });
    } catch {
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', detail: retry });
    }
    if (r?.outcome !== 'STOPPED_NO_REFUND' || r.bindingId !== from.bindingId || r.scheduleReference !== from.scheduleReference || r.refundSent !== false)
      throw new ServiceUnavailableException({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', detail: retry });
    return { ...receipt, oldScheduleStopped: true as const };
  }
}
