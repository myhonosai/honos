import { Inject, Injectable } from '@nestjs/common';
import {
  COMMUNICATION_PROVIDER_ADAPTERS,
  CommunicationProviderError,
  type CommunicationProviderAdapter,
} from './communication-provider.js';
import { COMMUNICATION_WORKER_STORE, type CommunicationWorkerStore } from './communication-worker-database.js';
import { staffAlertHtml, staffAlertOrigin } from './staff-alert-email.js';

export interface StaffAlertEmailDispatchSummary { claimed: number; sent: number; retrying: number; failed: number; unknown: number; lateResults: number }

/** Owner switch for staff alert emails (HON level). Off unless exactly "true", like the other send approvals. */
export function staffAlertEmailApproved(env: Record<string, string | undefined>): boolean { return env.HON_STAFF_ALERT_EMAIL_APPROVED === 'true'; }

const SEND_TIMEOUT_MS = 20_000;
const LEASE_SECONDS = 60;

/**
 * 0780 staff alert sender. The database queues one email per staff member when a lead arrives from outside the school or a
 * text / website chat message comes in, and re-checks at claim time that the person still wants it, can still see it, that a
 * message is still unread and theirs, that the alert is under two hours old and that they have one account address. This loop
 * leases them a few at a time, sends each through the READY email adapter as an INTERNAL email (no status callback, outside
 * any transaction) and records the result. Nothing is claimed while no email adapter is READY, and nothing runs until
 * HON_STAFF_ALERT_EMAIL_APPROVED=true.
 */
@Injectable()
export class StaffAlertEmailDispatcher {
  constructor(
    @Inject(COMMUNICATION_WORKER_STORE) private readonly store: Pick<CommunicationWorkerStore, 'isConfigured' | 'claimStaffAlertEmails' | 'recordStaffAlertEmailResult'>,
    @Inject(COMMUNICATION_PROVIDER_ADAPTERS) private readonly adapters: readonly CommunicationProviderAdapter[],
  ) {}

  async runOnce(limit = 25): Promise<StaffAlertEmailDispatchSummary> {
    const summary: StaffAlertEmailDispatchSummary = { claimed: 0, sent: 0, retrying: 0, failed: 0, unknown: 0, lateResults: 0 };
    if (!staffAlertEmailApproved(process.env)) return summary;
    const adapter = this.adapters.find((candidate) => candidate.channel === 'EMAIL' && candidate.readiness() === 'READY');
    if (!adapter || !this.store.isConfigured() || !this.store.claimStaffAlertEmails || !this.store.recordStaffAlertEmailResult) return summary;
    const origin = staffAlertOrigin(process.env.HON_PUBLIC_ORIGIN);
    for (let batch = await this.store.claimStaffAlertEmails(Math.min(5, limit), LEASE_SECONDS); batch.length;
      batch = summary.claimed < limit ? await this.store.claimStaffAlertEmails(Math.min(5, limit - summary.claimed), LEASE_SECONDS) : []) {
      summary.claimed += batch.length;
      for (const email of batch) {
        let outcome: 'ACCEPTED' | 'RETRYABLE' | 'FAILED' | 'UNKNOWN';
        let providerMessageId: string | null = null;
        try {
          const accepted = await withTimeout(adapter.send({
            deliveryId: email.emailId, messageId: email.emailId, organizationId: email.organizationId, schoolId: email.schoolId,
            channel: 'EMAIL', recipientAddress: email.recipientAddress, content: email.body, subject: email.subject, schoolName: email.schoolName,
            attempt: email.attempt, purpose: 'INTERNAL', statusCallback: false,
            html: staffAlertHtml({ kind: email.kind, schoolName: email.schoolName, contactName: email.contactName, sourceLabel: email.sourceLabel,
              preview: email.preview, openPath: email.openPath }, origin),
          }), SEND_TIMEOUT_MS);
          outcome = 'ACCEPTED';
          providerMessageId = accepted.providerMessageId;
        } catch (error) {
          outcome = error instanceof CommunicationProviderError ? error.outcome : 'UNKNOWN';
        }
        const recorded = await this.store.recordStaffAlertEmailResult(email.emailId, email.leaseToken, outcome, providerMessageId);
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
