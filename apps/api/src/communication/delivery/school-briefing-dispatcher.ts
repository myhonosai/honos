import { Inject, Injectable } from '@nestjs/common';
import {
  COMMUNICATION_PROVIDER_ADAPTERS,
  CommunicationProviderError,
  type CommunicationProviderAdapter,
} from './communication-provider.js';
import { COMMUNICATION_WORKER_STORE, type CommunicationWorkerStore } from './communication-worker-database.js';
import { schoolBriefingDashboardUrl, schoolBriefingHtml } from './school-briefing-email.js';

export interface SchoolBriefingDispatchSummary { queued: number; skipped: number; claimed: number; sent: number; retrying: number; failed: number; unknown: number; lateResults: number }

/** Owner switch for the whole sender (HON level). Off unless exactly "true", like the other send approvals. */
export function schoolBriefingSendApproved(env: Record<string, string | undefined>): boolean { return env.HON_SCHOOL_BRIEFING_SEND_APPROVED === 'true'; }

const SEND_TIMEOUT_MS = 20_000;
const LEASE_SECONDS = 60;
const QUEUE_LIMIT = 100;

/**
 * 0756 weekly and daily briefing sender. Each run first asks the database to queue this Monday's due briefings (the database decides
 * the window, the switch, the subscribers and their access), then leases them and sends each through the READY email
 * adapter as an INTERNAL email (the school receipt webhooks acknowledge and ignore it) to the staff member's own account
 * address, without a status callback and outside any transaction. Nothing is queued or claimed while no email adapter is
 * READY, so a briefing never waits behind a missing provider and then goes out stale (the database skips it as LATE).
 * Nothing runs at all until HON_SCHOOL_BRIEFING_SEND_APPROVED=true (owner approval at deploy). Each email also carries an
 * HTML card drawn from the stored figures (school-briefing-email.ts) with a "View your dashboard" button.
 */
@Injectable()
export class SchoolBriefingDispatcher {
  constructor(
    @Inject(COMMUNICATION_WORKER_STORE) private readonly store: Pick<CommunicationWorkerStore, 'isConfigured' | 'queueSchoolBriefings' | 'claimSchoolBriefings' | 'recordSchoolBriefingResult'>,
    @Inject(COMMUNICATION_PROVIDER_ADAPTERS) private readonly adapters: readonly CommunicationProviderAdapter[],
  ) {}

  async runOnce(limit = 25): Promise<SchoolBriefingDispatchSummary> {
    const summary: SchoolBriefingDispatchSummary = { queued: 0, skipped: 0, claimed: 0, sent: 0, retrying: 0, failed: 0, unknown: 0, lateResults: 0 };
    const adapter = this.adapters.find((candidate) => candidate.channel === 'EMAIL' && candidate.readiness() === 'READY');
    if (!schoolBriefingSendApproved(process.env)) return summary;
    if (!adapter || !this.store.isConfigured() || !this.store.queueSchoolBriefings || !this.store.claimSchoolBriefings || !this.store.recordSchoolBriefingResult) return summary;
    const dashboardUrl = schoolBriefingDashboardUrl(process.env.HON_PUBLIC_ORIGIN);
    const queued = await this.store.queueSchoolBriefings(QUEUE_LIMIT);
    summary.queued = queued.queued; summary.skipped = queued.skipped;
    // Batches of two keep every send (20 s timeout each) inside the 60 s lease.
    for (let batch = await this.store.claimSchoolBriefings(Math.min(2, limit), LEASE_SECONDS); batch.length;
      batch = summary.claimed < limit ? await this.store.claimSchoolBriefings(Math.min(2, limit - summary.claimed), LEASE_SECONDS) : []) {
      summary.claimed += batch.length;
      for (const issue of batch) {
        let outcome: 'ACCEPTED' | 'RETRYABLE' | 'FAILED' | 'UNKNOWN';
        let providerMessageId: string | null = null;
        try {
          const accepted = await withTimeout(adapter.send({
            deliveryId: issue.issueId, messageId: issue.issueId, organizationId: issue.organizationId, schoolId: issue.schoolId,
            channel: 'EMAIL', recipientAddress: issue.recipientAddress, content: issue.body, subject: issue.subject, schoolName: issue.schoolName,
            attempt: issue.attempt, purpose: 'INTERNAL', statusCallback: false,
            html: schoolBriefingHtml({ kind: issue.kind, sendDate: issue.sendDate, schoolName: issue.schoolName, figures: issue.figures }, dashboardUrl),
          }), SEND_TIMEOUT_MS);
          outcome = 'ACCEPTED';
          providerMessageId = accepted.providerMessageId;
        } catch (error) {
          outcome = error instanceof CommunicationProviderError ? error.outcome : 'UNKNOWN';
        }
        const recorded = await this.store.recordSchoolBriefingResult(issue.issueId, issue.leaseToken, outcome, providerMessageId);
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
