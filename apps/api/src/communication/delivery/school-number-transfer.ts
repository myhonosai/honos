import { Inject, Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { emitTelemetry } from '../../observability/telemetry.js';
import { TWILIO_INBOUND_PATH, TWILIO_STATUS_PATH, TWILIO_VOICE_PATH, twilioPublicOrigin } from './twilio-text-provider.js';
import { schoolServiceFriendlyName, TWILIO_NUMBER_CLIENT, type TwilioNumberClient } from './twilio-numbers.js';
import {
  SchoolTwilioAccounts, TwilioProvisioningError, type TwilioSubaccountStore, type TwilioSubaccountVault,
} from './twilio-subaccounts.js';
import { SCHOOL_NUMBER_PURCHASE_SETUP, type SchoolNumberPurchaseSetup } from './school-number-purchase.js';

export interface SchoolNumberTransferClaim {
  transferId: string; leaseToken: string; schoolId: string; organizationId: string; phoneE164: string;
  gainingAccountSid: string | null; attempt: number; outcomeUnknown: boolean;
}
export interface SchoolNumberTransferResult {
  transferId: string; leaseToken: string; outcome: 'WAITING' | 'CONNECTED' | 'FAILED' | 'UNKNOWN' | 'RETRY';
  accountSid?: string; numberSid?: string; serviceSid?: string; failureCode?: string; waitSeconds?: number;
}
export interface SchoolNumberTransferStore extends TwilioSubaccountStore {
  claimSchoolNumberTransfers?(limit: number, leaseSeconds: number): Promise<SchoolNumberTransferClaim[]>;
  recordSchoolNumberTransfer?(result: SchoolNumberTransferResult): Promise<{ status: string; version: number }>;
}

export const SCHOOL_NUMBER_TRANSFER_STORE = Symbol('SCHOOL_NUMBER_TRANSFER_STORE');

const LEASE_SECONDS = 300;
const BATCH = 5;
const CODE = /^[A-Z_]{3,60}$/;
/** How long to wait between checks while Twilio Support moves the number (days, usually). */
export const TRANSFER_CHECK_SECONDS = 3 * 60 * 60;
/** How long to wait after a step Twilio refused for now (switch off, unreachable, busy subaccount). */
export const TRANSFER_RETRY_SECONDS = 15 * 60;

/**
 * 0743 (docs/architecture/SCHOOL_NUMBER_TRANSFER.md): for each HQ-approved "bring my number" transfer, makes sure the
 * school has its HON subaccount (so the owner and HQ can name it to Twilio Support), then checks every few hours
 * whether the number has arrived on it. When it has: HON's voice URL on the number, the school's Messaging Service
 * (found or made) holding it, and the school's sender recorded DISABLED until its A2P campaign is approved. It never
 * buys a number and never contacts Twilio Support. Nothing runs unless the same provisioning switch, vault and public
 * origin as number purchases (HON_TWILIO_PROVISIONING_APPROVED) are all set. Every step reads before it creates.
 */
@Injectable()
export class SchoolNumberTransferWorker {
  constructor(@Inject(SCHOOL_NUMBER_TRANSFER_STORE) private readonly store: SchoolNumberTransferStore,
    @Inject(TWILIO_NUMBER_CLIENT) private readonly numbers: TwilioNumberClient,
    @Inject(SCHOOL_NUMBER_PURCHASE_SETUP) private readonly setup: SchoolNumberPurchaseSetup) {}

  private ready(): { vault: TwilioSubaccountVault; origin: string } | null {
    const vault = this.setup.vault();
    const origin = (this.setup.origin ?? (() => twilioPublicOrigin(process.env)))();
    if (this.numbers.readiness() !== 'READY' || this.setup.provisioning.readiness() !== 'READY' || !vault || !origin
      || !this.store.isConfigured() || !this.store.claimSchoolNumberTransfers || !this.store.recordSchoolNumberTransfer
      || !this.store.readTwilioWebhookAccount) return null;
    return { vault, origin };
  }

  async runOnce(): Promise<{ claimed: number; waiting: number; connected: number; failed: number; unknown: number; retry: number; leaseLost: number }> {
    const summary = { claimed: 0, waiting: 0, connected: 0, failed: 0, unknown: 0, retry: 0, leaseLost: 0 };
    const ready = this.ready();
    if (!ready) return summary;
    const claims = await this.store.claimSchoolNumberTransfers!(BATCH, LEASE_SECONDS);
    summary.claimed = claims.length;
    for (const claim of claims) {
      const result = await this.check(claim, ready.vault, ready.origin);
      try {
        await this.store.recordSchoolNumberTransfer!(result);
        if (result.outcome === 'WAITING') summary.waiting += 1;
        else if (result.outcome === 'CONNECTED') summary.connected += 1;
        else if (result.outcome === 'FAILED') summary.failed += 1;
        else if (result.outcome === 'UNKNOWN') summary.unknown += 1;
        else summary.retry += 1;
      } catch (error) {
        // The lease ran out and another attempt owns the transfer; it re-reads Twilio, so nothing is lost or doubled.
        if ((error as { message?: string })?.message === 'TRANSFER_LEASE_LOST') summary.leaseLost += 1;
        else summary.unknown += 1;
      }
    }
    return summary;
  }

  private async check(claim: SchoolNumberTransferClaim, vault: TwilioSubaccountVault, origin: string): Promise<SchoolNumberTransferResult> {
    const base = { transferId: claim.transferId, leaseToken: claim.leaseToken };
    const retry = (failureCode: string): SchoolNumberTransferResult => ({ ...base, outcome: 'RETRY', failureCode, waitSeconds: TRANSFER_RETRY_SECONDS });
    let accountSid: string | undefined;
    try {
      const account = await new SchoolTwilioAccounts(this.store, this.setup.provisioning, vault).ensure(claim.schoolId);
      if (account.outcome === 'BUSY') return retry('SUBACCOUNT_BUSY');
      if (account.outcome === 'NOT_READY') return retry('PROVISIONING_NOT_READY');
      if (claim.gainingAccountSid && claim.gainingAccountSid !== account.accountSid) return { ...base, outcome: 'FAILED', failureCode: 'TWILIO_ACCOUNT_MISMATCH' };
      const row = await this.store.readTwilioWebhookAccount!(account.accountSid);
      if (!row || row.schoolId.toLowerCase() !== claim.schoolId.toLowerCase()) return { ...base, outcome: 'FAILED', failureCode: 'TWILIO_ACCOUNT_MISMATCH' };
      accountSid = account.accountSid;
      let authToken: string;
      try { authToken = vault.open({ schoolId: claim.schoolId, accountSid }, row.vaultKeyId, row.sealedAuthToken); }
      catch { return retry('SUBACCOUNT_TOKEN_UNAVAILABLE'); }
      const sub = { accountSid, authToken };
      const number = await this.numbers.findIncomingNumber(sub, claim.phoneE164);
      if (!number) return { ...base, outcome: 'WAITING', accountSid, waitSeconds: TRANSFER_CHECK_SECONDS };
      await this.numbers.configureNumber(sub, number.numberSid, `${origin}${TWILIO_VOICE_PATH}`);
      const name = schoolServiceFriendlyName(claim.schoolId);
      const urls = { inboundUrl: `${origin}${TWILIO_INBOUND_PATH}`, statusUrl: `${origin}${TWILIO_STATUS_PATH}` };
      const service = await this.numbers.findService(sub, name) ?? await this.numbers.createService(sub, name, urls);
      if (!await this.numbers.serviceHasNumber(sub, service.serviceSid, number.numberSid)) {
        await this.numbers.addNumberToService(sub, service.serviceSid, number.numberSid);
      }
      return { ...base, outcome: 'CONNECTED', accountSid, numberSid: number.numberSid, serviceSid: service.serviceSid };
    } catch (error) {
      if (error instanceof TwilioProvisioningError) {
        const failureCode = CODE.test(error.code) ? error.code : 'TWILIO_PROVISIONING_FAILED';
        if (error.outcome === 'RETRYABLE') return retry(failureCode);
        if (error.outcome === 'FAILED') return { ...base, outcome: 'FAILED', failureCode, ...(accountSid ? { accountSid } : {}) };
      }
      // A step may have reached Twilio without an answer, or a local error came after one: the next claim re-reads.
      return { ...base, outcome: 'UNKNOWN', failureCode: 'OUTCOME_UNKNOWN' };
    }
  }
}

/**
 * Optional in-process loop. Off unless HON_COMMUNICATION_WORKER_DATABASE_URL and
 * HON_SCHOOL_NUMBER_TRANSFER_INTERVAL_SECONDS (60-3600) are both set; one run at a time.
 */
@Injectable()
export class SchoolNumberTransferScheduler implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  constructor(@Optional() private readonly worker?: SchoolNumberTransferWorker) {}

  onModuleInit(): void {
    const raw = process.env.HON_SCHOOL_NUMBER_TRANSFER_INTERVAL_SECONDS;
    if (!raw || !process.env.HON_COMMUNICATION_WORKER_DATABASE_URL || !this.worker) return;
    const seconds = Number(raw);
    if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 3600) {
      emitTelemetry('error', 'communication.number_transfer_interval_invalid', { component: 'school-number-transfer' });
      return;
    }
    this.timer = setInterval(() => { void this.tick(); }, seconds * 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async tick(): Promise<void> {
    if (this.running || !this.worker) return;
    this.running = true;
    try {
      const summary = await this.worker.runOnce();
      if (summary.claimed) emitTelemetry('info', 'communication.number_transfer_completed', { component: 'school-number-transfer', message: JSON.stringify(summary) });
    } catch {
      emitTelemetry('error', 'communication.number_transfer_failed', { component: 'school-number-transfer' });
    } finally { this.running = false; }
  }
}
