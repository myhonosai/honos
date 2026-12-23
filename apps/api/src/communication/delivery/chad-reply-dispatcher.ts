import { Inject, Injectable } from '@nestjs/common';
import {
  CONVERSATION_TEST_PROVIDER_RUNTIME, ConversationTestProviderRuntimeError,
  type ConversationTestProviderRuntime, type ConversationTestResult,
} from '../../ai/conversation-test-provider-runtime.js';
import { COMMUNICATION_WORKER_STORE, type CommunicationWorkerStore } from './communication-worker-database.js';

export interface ChadReplySummary { claimed: number; recorded: number; failed: number; unknown: number }

const validUsage = (r: ConversationTestResult) => [r.inputTokens, r.outputTokens].every(n => Number.isSafeInteger(n) && n >= 1 && n <= 1_000_000)
  && Number.isSafeInteger(r.providerCostMicrounits) && r.providerCostMicrounits >= 0 && r.providerCostMicrounits <= 1_000_000_000;

/**
 * 0814: Chad answers incoming texts and web chats. The database claims each new message, decides whether Chad may answer
 * (school setting, staff take-over, limits, S4 spend) and prepares one planned call; this worker makes the call and hands
 * the answer back. The database then sends it (automatic + owner switch on) or keeps it as a suggested reply for staff.
 * Nothing is claimed while the provider is not READY. A turn whose answer could not be recorded stays WORKING and the
 * next claim marks it UNKNOWN; it is never called again.
 */
@Injectable()
export class ChadReplyDispatcher {
  constructor(
    @Inject(COMMUNICATION_WORKER_STORE) private readonly store: Pick<CommunicationWorkerStore, 'isConfigured' | 'claimChadReplies' | 'failChadReply' | 'recordChadReply'>,
    @Inject(CONVERSATION_TEST_PROVIDER_RUNTIME) private readonly provider: ConversationTestProviderRuntime,
  ) {}

  async runOnce(limit = 5): Promise<ChadReplySummary> {
    const summary: ChadReplySummary = { claimed: 0, recorded: 0, failed: 0, unknown: 0 };
    if (this.provider.readiness('OPENROUTER') !== 'READY' || !this.store.isConfigured() || !this.store.claimChadReplies || !this.store.failChadReply || !this.store.recordChadReply) return summary;
    const turns = await this.store.claimChadReplies(limit);
    summary.claimed = turns.length;
    for (const turn of turns) {
      let result: ConversationTestResult;
      try {
        result = await this.provider.generate({ ...turn, prompt: 'REPLY' });
        if (!validUsage(result)) throw new ConversationTestProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
      } catch (error) {
        const failure = error instanceof ConversationTestProviderRuntimeError ? error : new ConversationTestProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
        if (failure.outcome === 'UNKNOWN') summary.unknown += 1; else summary.failed += 1;
        try { await this.store.failChadReply(turn.turnId, failure.outcome, failure.reason); } catch { /* the next claim marks it UNKNOWN */ }
        continue;
      }
      // A paid answer is recorded either way; the database validates it and decides send, draft or skip.
      try {
        await this.store.recordChadReply(turn.turnId, {
          usage: { inputTokens: result.inputTokens, outputTokens: result.outputTokens, providerCostMicrounits: result.providerCostMicrounits }, answer: result.answer ?? null });
        summary.recorded += 1;
      } catch { summary.unknown += 1; }
    }
    return summary;
  }
}
