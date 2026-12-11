import { BadRequestException, ConflictException, Inject, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import {
  SCHOOL_PAY_CHARGE_OPEN_STATES,
  SCHOOL_PAY_STRIPE_CHARGE_EVENTS,
  verifySchoolPayChargeContext,
  verifySchoolPayChargeObservation,
  verifySchoolPayProviderEventReceipt,
  type SchoolPayChargeContext,
  type SchoolPayChargeObservation,
  type SchoolPayProviderCode,
  type SchoolPayProviderEventReceipt,
} from '@hon/contracts';
import { createHash } from 'node:crypto';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { SCHOOL_PAYMENT_ADAPTERS, type SchoolPaymentAdapter } from './school-payment-adapter.js';
import { SCHOOL_PAY_STRIPE_WEBHOOK_SECRET, schoolPayStripeEventHints, schoolPayStripeSignatureValid, type SchoolPayStripeEventHints } from './school-pay-webhook.js';

const RETRY = () => new ServiceUnavailableException({ code: 'SCHOOL_PAY_WEBHOOK_RETRY' });
export const SCHOOL_PAY_WEBHOOK_CLOCK = Symbol('SCHOOL_PAY_WEBHOOK_CLOCK');

/**
 * B-TUI-2 piece 5b (0758): Stripe Connect events for the schools' own accounts, test mode only. The signature is checked
 * with the tuition endpoint secret; a live-mode event is refused. An event that names an open charge attempt is a hint:
 * the processor's own record is read again (the same lookup reconcile uses) and only that answer is recorded. A non-2xx
 * answer makes Stripe deliver the event again, so anything not settled for certain asks for a retry. HON takes no fee.
 */
@Injectable()
export class SchoolPayWebhookService {
  constructor(private readonly database: RuntimeDatabaseService,
    @Inject(SCHOOL_PAYMENT_ADAPTERS) private readonly adapters: Map<SchoolPayProviderCode, SchoolPaymentAdapter>,
    @Inject(SCHOOL_PAY_STRIPE_WEBHOOK_SECRET) private readonly secret: string | null,
    @Optional() @Inject(SCHOOL_PAY_WEBHOOK_CLOCK) private readonly now: () => number = Date.now) {}

  async handleStripe(rawBody: unknown, signature: string | undefined): Promise<SchoolPayProviderEventReceipt> {
    if (!this.secret) throw new ServiceUnavailableException({ code: 'SCHOOL_PAY_WEBHOOK_NOT_CONFIGURED' });
    if (!Buffer.isBuffer(rawBody) || !schoolPayStripeSignatureValid(rawBody, signature, this.secret, Math.floor(this.now() / 1000))) {
      throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    }
    let hints: SchoolPayStripeEventHints;
    try { hints = schoolPayStripeEventHints(rawBody); } catch { throw new BadRequestException({ code: 'INVALID_WEBHOOK' }); }
    // 0783: the event's mode must be this API's tuition mode (the database checks it against the HQ owner's switch too).
    const live = this.adapters.get('STRIPE_CONNECT')?.mode === 'LIVE';
    if (hints.livemode !== live) throw new BadRequestException({ code: 'SCHOOL_PAY_LIVE_MODE_REFUSED', detail: live ? 'Test-mode events are not accepted by live tuition.' : 'Live-mode events are not accepted. Tuition collection is in test mode.' });
    const supported = (SCHOOL_PAY_STRIPE_CHARGE_EVENTS as readonly string[]).includes(hints.eventType);
    const payload: Record<string, unknown> = {
      providerCode: 'STRIPE_CONNECT', eventId: hints.eventId, eventType: hints.eventType, accountRef: hints.accountRef, livemode: live,
      digest: createHash('sha256').update(rawBody).digest('hex'), supported,
    };
    if (supported && hints.attemptId) {
      payload.attemptId = hints.attemptId;
      const context = await this.context(hints);
      // A FAILED attempt is read again too: a late success there is money to review (recorded as CONFLICT LATE_SUCCESS).
      if (context && (SCHOOL_PAY_CHARGE_OPEN_STATES.includes(context.attempt.state) || context.attempt.state === 'FAILED')) {
        const observation = await this.observe(context);
        // 5d (pre-live): the event names an intent for an open attempt that Stripe's list does not show yet. Recording
        // NOT_FOUND_AT_PROVIDER would end Stripe's redelivery; asking again lets the next delivery settle it.
        if (!observation && context.attempt.state !== 'FAILED') throw RETRY();
        if (observation) payload.observation = this.settleInput(observation);
      }
    }
    return this.record(payload, hints.eventId);
  }

  private async context(hints: SchoolPayStripeEventHints): Promise<SchoolPayChargeContext | null> {
    let data: unknown;
    try {
      data = await this.database.callSchoolPayProviderEvent('readCharge',
        JSON.stringify({ providerCode: 'STRIPE_CONNECT', accountRef: hints.accountRef, attemptId: hints.attemptId }));
    } catch { throw RETRY(); }
    if (data === null) return null;
    try {
      const context = verifySchoolPayChargeContext(data, hints.attemptId!);
      if (context.provider.accountRef !== hints.accountRef) throw new Error('Unverified provider charge.');
      return context;
    } catch { throw RETRY(); }
  }

  /** The processor's own record of the charge (null: it has none). Any doubt asks Stripe to deliver the event again. */
  private async observe({ attempt, provider }: SchoolPayChargeContext): Promise<SchoolPayChargeObservation | null> {
    const adapter = this.adapters.get('STRIPE_CONNECT');
    if (!adapter || adapter.providerCode !== 'STRIPE_CONNECT' || adapter.readiness() !== 'READY') throw RETRY();
    const expect = { amountMinor: attempt.amountMinor, currency: attempt.currency };
    let found: SchoolPayChargeObservation | null;
    try {
      found = await adapter.findCharge({ accountRef: provider.accountRef, customerRef: provider.customerRef, attemptId: attempt.attemptId, ...expect, createdAt: attempt.createdAt });
    } catch { throw RETRY(); }
    if (found === null) return null;
    try { return verifySchoolPayChargeObservation(found, expect); } catch { throw RETRY(); }
  }

  private settleInput(observation: SchoolPayChargeObservation): Record<string, unknown> {
    return {
      outcome: observation.outcome, amountMinor: observation.amountMinor, currency: observation.currency,
      ...(observation.chargeRef !== null ? { chargeRef: observation.chargeRef } : {}), ...(observation.failureClass !== null ? { failureClass: observation.failureClass } : {}),
    };
  }

  private async record(payload: Record<string, unknown>, eventId: string): Promise<SchoolPayProviderEventReceipt> {
    let data: unknown;
    try { data = await this.database.callSchoolPayProviderEvent('record', JSON.stringify(payload)); }
    catch (error) {
      const { code } = (error ?? {}) as { code?: string };
      if (code === '23505') throw new ConflictException({ code: 'SCHOOL_PAY_PROVIDER_EVENT_CONFLICT' });
      if (code === '22023') throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
      throw RETRY();
    }
    try { return verifySchoolPayProviderEventReceipt(data, { eventId }); } catch { throw RETRY(); }
  }
}
