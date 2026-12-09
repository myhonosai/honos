import { Inject, Injectable } from '@nestjs/common';
import {
  COMMUNICATION_PROVIDER_ADAPTERS,
  CommunicationProviderError,
  type CommunicationProviderAdapter,
} from './communication-provider.js';
import { COMMUNICATION_WORKER_STORE, type CommunicationWorkerStore } from './communication-worker-database.js';
import { contactTaskHtml, contactTaskOrigin } from './contact-task-email.js';

export interface ContactTaskEmailDispatchSummary { claimed: number; sent: number; retrying: number; failed: number; unknown: number; lateResults: number }

/** Owner switch for task emails (HON level). Off unless exactly "true", like the other send approvals. */
export function contactTaskEmailApproved(env: Record<string, string | undefined>): boolean { return env.HON_CONTACT_TASK_EMAIL_APPROVED === 'true'; }

const SEND_TIMEOUT_MS = 20_000;
const LEASE_SECONDS = 60;

/**
 * 0769 task email sender. The database queues one email when a contact task is assigned to someone other than the person
 * (or assistant) assigning it, and re-checks at claim time that the task is still open, still theirs, that they still have
 * access and an account address, and that the email is under a day old. This loop leases them two at a time, sends each
 * through the READY email adapter as an INTERNAL email (no status callback, outside any transaction) and records the result.
 * Nothing is claimed while no email adapter is READY, and nothing runs until HON_CONTACT_TASK_EMAIL_APPROVED=true.
 */
@Injectable()
export class ContactTaskEmailDispatcher {
  constructor(
    @Inject(COMMUNICATION_WORKER_STORE) private readonly store: Pick<CommunicationWorkerStore, 'isConfigured' | 'claimContactTaskEmails' | 'recordContactTaskEmailResult'>,
    @Inject(COMMUNICATION_PROVIDER_ADAPTERS) private readonly adapters: readonly CommunicationProviderAdapter[],
  ) {}

  async runOnce(limit = 25): Promise<ContactTaskEmailDispatchSummary> {
    const summary: ContactTaskEmailDispatchSummary = { claimed: 0, sent: 0, retrying: 0, failed: 0, unknown: 0, lateResults: 0 };
    if (!contactTaskEmailApproved(process.env)) return summary;
    const adapter = this.adapters.find((candidate) => candidate.channel === 'EMAIL' && candidate.readiness() === 'READY');
    if (!adapter || !this.store.isConfigured() || !this.store.claimContactTaskEmails || !this.store.recordContactTaskEmailResult) return summary;
    const origin = contactTaskOrigin(process.env.HON_PUBLIC_ORIGIN);
    for (let batch = await this.store.claimContactTaskEmails(Math.min(2, limit), LEASE_SECONDS); batch.length;
      batch = summary.claimed < limit ? await this.store.claimContactTaskEmails(Math.min(2, limit - summary.claimed), LEASE_SECONDS) : []) {
      summary.claimed += batch.length;
      for (const email of batch) {
        let outcome: 'ACCEPTED' | 'RETRYABLE' | 'FAILED' | 'UNKNOWN';
        let providerMessageId: string | null = null;
        try {
          const accepted = await withTimeout(adapter.send({
            deliveryId: email.emailId, messageId: email.emailId, organizationId: email.organizationId, schoolId: email.schoolId,
            channel: 'EMAIL', recipientAddress: email.recipientAddress, content: email.body, subject: email.subject, schoolName: email.schoolName,
            attempt: email.attempt, purpose: 'INTERNAL', statusCallback: false,
            html: contactTaskHtml({ schoolName: email.schoolName, taskTitle: email.taskTitle, contactName: email.contactName, personId: email.personId,
              dueLocal: email.dueLocal, priority: email.priority, assignedByName: email.assignedByName, assistantLabel: email.assistantLabel }, origin),
          }), SEND_TIMEOUT_MS);
          outcome = 'ACCEPTED';
          providerMessageId = accepted.providerMessageId;
        } catch (error) {
          outcome = error instanceof CommunicationProviderError ? error.outcome : 'UNKNOWN';
        }
        const recorded = await this.store.recordContactTaskEmailResult(email.emailId, email.leaseToken, outcome, providerMessageId);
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
