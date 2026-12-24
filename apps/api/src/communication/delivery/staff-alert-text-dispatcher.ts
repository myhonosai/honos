import { Inject, Injectable } from '@nestjs/common';
import {
  COMMUNICATION_PROVIDER_ADAPTERS,
  CommunicationProviderError,
  type CommunicationProviderAdapter,
} from './communication-provider.js';
import { COMMUNICATION_WORKER_STORE, type CommunicationWorkerStore } from './communication-worker-database.js';
import { staffAlertOrigin, staffAlertUrl } from './staff-alert-email.js';

export interface StaffAlertTextDispatchSummary { claimed: number; sent: number; retrying: number; failed: number; unknown: number; lateResults: number }

/** Owner switch for staff alert texts. Off unless exactly "true"; the SMS adapter also needs HON_SMS_SEND_APPROVED to be READY. */
export function staffAlertTextApproved(env: Record<string, string | undefined>): boolean { return env.HON_STAFF_ALERT_TEXT_APPROVED === 'true'; }

const SEND_TIMEOUT_MS = 20_000;
const LEASE_SECONDS = 60;

/**
 * 0820 staff alert texts: verification codes, "New lead" texts to staff on shift and "Nobody has answered" texts to owners.
 * The database runs the reply-check sweep and re-checks every text at claim time; this loop sends each through the READY SMS
 * adapter from the school's ACTIVE sender, with no status callback, outside any transaction, and records the result.
 * Nothing is claimed until HON_STAFF_ALERT_TEXT_APPROVED=true and an SMS adapter is READY.
 */
@Injectable()
export class StaffAlertTextDispatcher {
  constructor(
    @Inject(COMMUNICATION_WORKER_STORE) private readonly store: Pick<CommunicationWorkerStore, 'isConfigured' | 'claimStaffAlertTexts' | 'recordStaffAlertTextResult'>,
    @Inject(COMMUNICATION_PROVIDER_ADAPTERS) private readonly adapters: readonly CommunicationProviderAdapter[],
  ) {}

  async runOnce(limit = 20): Promise<StaffAlertTextDispatchSummary> {
    const summary: StaffAlertTextDispatchSummary = { claimed: 0, sent: 0, retrying: 0, failed: 0, unknown: 0, lateResults: 0 };
    if (!staffAlertTextApproved(process.env)) return summary;
    const adapter = this.adapters.find((candidate) => candidate.channel === 'SMS' && candidate.readiness() === 'READY');
    if (!adapter || !this.store.isConfigured() || !this.store.claimStaffAlertTexts || !this.store.recordStaffAlertTextResult) return summary;
    const origin = staffAlertOrigin(process.env.HON_PUBLIC_ORIGIN);
    // Batches of two keep every send (20 s timeout each) inside the 60 s lease.
    for (let batch = await this.store.claimStaffAlertTexts(Math.min(2, limit), LEASE_SECONDS); batch.length;
      batch = summary.claimed < limit ? await this.store.claimStaffAlertTexts(Math.min(2, limit - summary.claimed), LEASE_SECONDS) : []) {
      summary.claimed += batch.length;
      for (const text of batch) {
        const url = text.openPath ? staffAlertUrl(origin, text.openPath) : null;
        let outcome: 'ACCEPTED' | 'RETRYABLE' | 'FAILED' | 'UNKNOWN';
        let providerMessageId: string | null = null;
        try {
          const accepted = await withTimeout(adapter.send({
            deliveryId: text.textId, messageId: text.textId, organizationId: text.organizationId, schoolId: text.schoolId,
            channel: 'SMS', recipientAddress: text.recipientAddress, content: url ? `${text.body} ${url}` : text.body,
            schoolName: text.schoolName, attempt: text.attempt, senderServiceId: text.senderServiceId, statusCallback: false,
          }), SEND_TIMEOUT_MS);
          outcome = 'ACCEPTED';
          providerMessageId = accepted.providerMessageId;
        } catch (error) {
          outcome = error instanceof CommunicationProviderError ? error.outcome : 'UNKNOWN';
        }
        const recorded = await this.store.recordStaffAlertTextResult(text.textId, text.leaseToken, outcome, providerMessageId);
        if (!recorded.accepted) summary.lateResults += 1;
        if (recorded.status === 'SENT') summary.sent += 1;
        else if (recorded.status === 'QUEUED') summary.retrying += 1;
        else if (recorded.status === 'FAILED') summary.failed += 1;
        else summary.unknown += 1;
      }
    }
    return summary;
  }
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new CommunicationProviderError('UNKNOWN')), ms); })]);
  } finally { if (timer) clearTimeout(timer); }
}
