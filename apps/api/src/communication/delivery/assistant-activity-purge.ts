import { Inject, Injectable } from '@nestjs/common';
import { COMMUNICATION_WORKER_STORE, type CommunicationWorkerStore } from './communication-worker-database.js';

export interface AssistantActivityPurgeSummary { ran: boolean; activity: number; windows: number }

const EVERY_MS = 60 * 60 * 1000;
const LIMIT = 5000;

/**
 * 0776: about once an hour, removes outside-assistant activity older than 90 days and call windows older than 2 days across
 * every connection, including disconnected ones that will never call again. Up to 5,000 rows of each per run; a backlog
 * clears over the following hours. No switch: it only deletes rows past their keep period.
 */
@Injectable()
export class AssistantActivityPurge {
  private last = 0;
  constructor(@Inject(COMMUNICATION_WORKER_STORE) private readonly store: Pick<CommunicationWorkerStore, 'isConfigured' | 'purgeAssistantActivity'>) {}

  async runOnce(now = Date.now()): Promise<AssistantActivityPurgeSummary> {
    if (!this.store.isConfigured() || !this.store.purgeAssistantActivity || (this.last && now - this.last < EVERY_MS)) return { ran: false, activity: 0, windows: 0 };
    this.last = now;
    const result = await this.store.purgeAssistantActivity(LIMIT);
    return { ran: true, ...result };
  }
}
