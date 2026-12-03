import { BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  REVIEW_FILTERS, REVIEW_REPLY_AI_LIMITS, normalizeReviewDraftAnswer, validateReviewDraftInput, validateReviewDraftReply, validateReviewReplyInput,
  validateReviewReplyResolveInput, verifyReviewDraftView, verifyReviewList, verifyReviewReplyResult, verifyReviewSyncResult,
  type ReviewDraftView, type ReviewList, type ReviewReplyResult, type ReviewSyncResult,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import { AiInvocationPlanService } from '../../ai/ai-invocation-plan.service.js';
import { REVIEW_REPLY_PROVIDER_RUNTIME, MerchProviderRuntimeError, type MerchProviderRuntime, type MerchTextInvocation, type MerchTextResult } from '../../commerce/shopify/merch-provider-runtime.js';
import { SOCIAL_HUMAN_SETTINGS, SOCIAL_LIMITS, translateSocialError, type SchoolSocialContext, type SocialErrorTable } from './school-social.service.js';
import { REVIEW_ID, SocialProviderError, ZERNIO_SOCIAL_ADAPTER, type ProviderGoogleReview, type ZernioSocialAdapter } from './zernio-social-adapter.js';

const REVIEW_ERRORS: SocialErrorTable = {
  SOCIAL_FORBIDDEN: [['42501'], code => new ForbiddenException({ code, detail: 'Answering reviews at this school needs the social inbox permission.' })],
  REVIEW_NOT_FOUND: [['P0002'], code => new NotFoundException({ code })],
  REVIEW_REPLY_NOT_FOUND: [['P0002'], code => new NotFoundException({ code })],
  REVIEW_INVALID: [['22023'], code => new BadRequestException({ code })],
  REVIEW_REPLIES_OFF: [['23514'], code => new ConflictException({ code, detail: 'Reviews are turned off for this Google Business Profile. Turn them on in Social accounts first.' })],
  REVIEW_BUSY: [['55P03'], code => new ConflictException({ code, detail: 'A reply to this review is already on its way. Wait a moment and reload.' })],
  REVIEW_REPLY_STATE: [['55000'], code => new ConflictException({ code, detail: 'This reply already moved on. Reload to see where it is.' })],
  REVIEW_VERSION_CONFLICT: [['40001'], code => new ConflictException({ code, detail: 'Someone changed this reply. Reload and try again.' })],
  IDEMPOTENCY_KEY_REUSED: [['23505'], code => new ConflictException({ code, detail: 'The idempotency key was already used for a different request.' })],
  SOCIAL_BUSY: [['55P03'], code => new ConflictException({ code: 'REVIEW_BUSY', detail: 'This request is still running. Reload in a moment.' })],
};
const DRAFT_ERRORS: Record<string, (code: string) => HttpException> = {
  REVIEW_REPLY_AI_FORBIDDEN: () => new ForbiddenException({ code: 'REVIEW_DRAFT_FORBIDDEN', detail: 'Asking Marcus needs the social inbox permission, Marcus at this school, and an active Complete plan.' }),
  REVIEW_REPLY_INVALID: () => new BadRequestException({ code: 'REVIEW_DRAFT_INVALID', detail: 'Add a note of up to 300 characters, or none.' }),
  REVIEW_NOT_FOUND: code => new NotFoundException({ code }),
  AI_TEXT_PROPOSAL_NOT_FOUND: () => new NotFoundException({ code: 'REVIEW_DRAFT_NOT_FOUND' }),
  AI_TEXT_PROPOSAL_NOT_OPEN: () => new ConflictException({ code: 'REVIEW_DRAFT_NOT_OPEN', detail: 'This draft was already closed.' }),
  AI_TEXT_PROPOSAL_REPLAY_SWAP: () => new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', detail: 'The idempotency key was already used for a different request.' }),
};
function translateDraftError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '', message = (error as { message?: string })?.message ?? '';
  const known = Object.hasOwn(DRAFT_ERRORS, message) ? DRAFT_ERRORS[message] : undefined;
  if (known && ['22023', '42501', 'P0002', '40001', '23505', '55P03'].includes(sqlState)) throw known(message);
  // An S4 spend decision refused the start (an HQ pause, ended access, the school's cost ceiling). Nothing was sent.
  if (sqlState === '42501' && /^AI_[A-Z_]{1,60}$/.test(message)) throw new ForbiddenException({ code: 'REVIEW_DRAFT_SPEND_STOPPED', reason: message, detail: 'AI help is paused or not available for this school right now. Nothing was sent.' });
  if (sqlState === '42501') throw new ForbiddenException({ code: 'REVIEW_DRAFT_FORBIDDEN' });
  if (sqlState === 'P0002') throw new NotFoundException({ code: 'REVIEW_DRAFT_NOT_FOUND' });
  if (['40001', '40P01', '55P03', '23505'].includes(sqlState)) throw new ConflictException({ code: 'REVIEW_DRAFT_CONFLICT', detail: 'Keep the same key. A sent request is never sent again.' });
  if (['22023', '22P02', '22003', '23514', '23503'].includes(sqlState)) throw new BadRequestException({ code: 'REVIEW_DRAFT_INVALID' });
  throw new ServiceUnavailableException({ code: 'REVIEW_DRAFT_UNAVAILABLE', detail: 'No success is assumed. Reload before trying again.' });
}

function receipt(): never { throw new Error('Unverified school review receipt.'); }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const PROVIDER_ACCOUNT = /^[0-9A-Za-z_-]{1,64}$/;
const validUsage = (r: MerchTextResult) => [r.inputTokens, r.outputTokens].every(n => Number.isSafeInteger(n) && n >= 1 && n <= 1_000_000)
  && Number.isSafeInteger(r.providerCostMicrounits) && r.providerCostMicrounits >= 0 && r.providerCostMicrounits <= 1_000_000_000;

type Data = Record<string, unknown>;
interface SyncAccount { accountId: string; providerAccountId: string }
interface ReplySend { replyId: string; leaseToken: string; providerAccountId: string; providerReviewId: string }

/**
 * Google reviews (0735, GOOGLE_REVIEWS.md). Every database call is one protected definer function that re-proves the
 * direct human with marketing.social.inbox at the session school. Zernio is called only between transactions:
 * reading reviews rides on the connect switch, and a reply needs HON_ZERNIO_REVIEW_REPLY_APPROVED. A reply is recorded
 * first (SENDING under a 60-second lease), sent once with HON's reply id as the idempotency key, and its answer recorded
 * under that lease; a lost answer is UNKNOWN and never resent. Marcus only drafts the text into the reply box.
 */
@Injectable()
export class SchoolReviewsService {
  constructor(private readonly database: RuntimeDatabaseService, @Inject(ZERNIO_SOCIAL_ADAPTER) private readonly adapter: ZernioSocialAdapter,
    private readonly plans: AiInvocationPlanService, @Inject(REVIEW_REPLY_PROVIDER_RUNTIME) private readonly provider: MerchProviderRuntime) {}

  /** Whether the paid text route is configured on this server (the database still decides who may ask). */
  aiAvailable(): boolean { return this.provider.readiness('OPENROUTER') === 'READY'; }

  async list(context: SchoolSocialContext, query: Record<string, unknown>): Promise<ReviewList> {
    this.assertHuman(context, false);
    if (Object.keys(query).some(k => k !== 'filter' && k !== 'before')) throw new BadRequestException({ code: 'REVIEW_INVALID' });
    const filter = query.filter ?? 'ALL';
    if (typeof filter !== 'string' || !(REVIEW_FILTERS as readonly string[]).includes(filter)) throw new BadRequestException({ code: 'REVIEW_INVALID' });
    const input: Data = { filter };
    if (query.before !== undefined) {
      if (typeof query.before !== 'string' || !ISO.test(query.before) || Number.isNaN(Date.parse(query.before))) throw new BadRequestException({ code: 'REVIEW_INVALID' });
      input.before = query.before;
    }
    const data = await this.run(context, true, client => client.query<{ data: Data }>('SELECT hon.read_school_google_reviews($1,$2::jsonb) AS data',
      [context.externalSubject, JSON.stringify(input)]));
    return verifyReviewList({ ...data, replyEnabled: this.adapter.reviewReplyReady(), syncEnabled: this.adapter.reviewsReady(), aiAvailable: this.aiAvailable() });
  }

  /**
   * Check now: the database starts a sync (at most once a minute per school) and names the accounts to read; each
   * account's reviews are read from Zernio and recorded in its own transaction. A Zernio failure is recorded as FAILED,
   * never as "no reviews".
   */
  async sync(context: SchoolSocialContext): Promise<ReviewSyncResult> {
    this.assertHuman(context, true);
    if (!this.adapter.reviewsReady()) {
      throw new ServiceUnavailableException({ code: 'REVIEW_SYNC_NOT_ENABLED', detail: 'Reading Google reviews is not turned on yet. Nothing was checked.' });
    }
    const started = await this.run(context, false, client => client.query<{ data: Data }>('SELECT hon.start_school_google_review_sync($1,$2::uuid,$3::uuid) AS data',
      [context.externalSubject, context.requestId, context.correlationId]));
    const { syncId, recent, accounts } = this.syncStart(started);
    let added = 0, changed = 0, failed = 0;
    for (const account of accounts) {
      let reviews: ProviderGoogleReview[] | null;
      try { reviews = await this.adapter.listReviews(account.providerAccountId); } catch { reviews = null; }
      if (reviews) reviews = reviews.filter(r => REVIEW_ID.test(r.providerReviewId)).slice(0, 200);
      try {
        const outcome = await this.run(context, false, client => client.query<{ data: Data }>(
          'SELECT hon.record_school_google_reviews($1,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS data',
          [context.externalSubject, syncId, account.accountId, reviews === null ? null : JSON.stringify(reviews), context.requestId, context.correlationId]));
        if (Object.keys(outcome).sort().join(',') !== 'added,changed,outcome' || !['RECORDED', 'FAILED', 'SKIPPED'].includes(outcome.outcome as string)
          || !Number.isSafeInteger(outcome.added) || !Number.isSafeInteger(outcome.changed)) receipt();
        added += outcome.added as number; changed += outcome.changed as number;
        if (outcome.outcome === 'FAILED') failed += 1;
      } catch { failed += 1; }
    }
    return verifyReviewSyncResult({ recent, accounts: accounts.length, added, changed, failed });
  }

  async reply(context: SchoolSocialContext, reviewId: string, value: unknown): Promise<{ result: ReviewReplyResult; replayed: boolean }> {
    this.assertHuman(context, true);
    const input = this.validate(validateReviewReplyInput, value);
    if (!this.adapter.reviewReplyReady()) {
      throw new ServiceUnavailableException({ code: 'REVIEW_REPLY_NOT_ENABLED', detail: 'Replying to Google reviews from HON is not turned on yet. Nothing was sent.' });
    }
    const started = await this.run(context, false, client => client.query<{ data: Data }>(
      'SELECT hon.start_school_google_review_reply($1,$2::uuid,$3::jsonb,$4,$5::uuid,$6::uuid) AS data', this.args(context, reviewId, input)));
    const { record, replayed } = this.command(started, true);
    const result = verifyReviewReplyResult(record);
    if (result.review.reviewId !== reviewId.toLowerCase()) receipt();
    if (replayed) return { result, replayed };
    const send = this.replySend(started.send, result);
    let outcome: 'SENT' | 'FAILED' | 'UNKNOWN';
    try {
      await this.adapter.replyToReview({ providerAccountId: send.providerAccountId, providerReviewId: send.providerReviewId, text: input.text, idempotencyKey: send.replyId });
      outcome = 'SENT';
    } catch (error) { outcome = this.failure(error); }
    let recorded: Data;
    try {
      recorded = await this.run(context, false, client => client.query<{ data: Data }>(
        'SELECT hon.record_school_google_review_reply_result($1,$2::uuid,$3::uuid,$4,$5::uuid,$6::uuid) AS data',
        [context.externalSubject, send.replyId, send.leaseToken, outcome, context.requestId, context.correlationId]));
    } catch {
      // Google may have the reply; HON does not know, so it reads as UNKNOWN and is never resent from here.
      return { result: { review: result.review, reply: { ...result.reply, status: 'UNKNOWN' } }, replayed: false };
    }
    if (Object.keys(recorded).sort().join(',') !== 'accepted,reply,review' || typeof recorded.accepted !== 'boolean') receipt();
    const final = verifyReviewReplyResult({ review: recorded.review, reply: recorded.reply });
    if (final.reply.replyId !== send.replyId.toLowerCase() || final.review.reviewId !== reviewId.toLowerCase()) receipt();
    return { result: final, replayed: false };
  }

  async resolve(context: SchoolSocialContext, replyId: string, value: unknown): Promise<{ result: ReviewReplyResult; replayed: boolean }> {
    this.assertHuman(context, true);
    const input = this.validate(validateReviewReplyResolveInput, value);
    const { record, replayed } = this.command(await this.run(context, false, client => client.query<{ data: Data }>(
      'SELECT hon.resolve_school_google_review_reply($1,$2::uuid,$3::jsonb,$4,$5::uuid,$6::uuid) AS data', this.args(context, replyId, input))));
    const result = verifyReviewReplyResult(record);
    if (result.reply.replyId !== replyId.toLowerCase()) receipt();
    return { result, replayed };
  }

  // Write with Marcus (the shared AI text proposals, 0550).

  async draft(context: SchoolSocialContext, reviewId: string, value: unknown): Promise<ReviewDraftView> {
    this.assertHuman(context, true);
    if (!UUID.test(reviewId)) throw new BadRequestException({ code: 'REVIEW_DRAFT_INVALID' });
    if (!UUID.test(context.idempotencyKey)) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'The Idempotency-Key must be a UUID for this request.' });
    let note;
    try { note = validateReviewDraftInput(value); } catch { throw new BadRequestException({ code: 'REVIEW_DRAFT_INVALID', detail: 'Add a note of up to 300 characters, or none.' }); }
    const brief = { reviewId: reviewId.toLowerCase(), ...note };
    const view = await this.ai(context, true, async c => verifyReviewDraftView((await c.query<{ data: unknown }>('SELECT hon.begin_review_reply_draft($1,$2::jsonb,$3::uuid) data',
      [context.externalSubject, JSON.stringify(brief), context.idempotencyKey])).rows[0]?.data));
    if (view.reviewId !== brief.reviewId) receipt();
    if (!['PENDING', 'CONFIGURATION_REQUIRED', 'BLOCKED'].includes(view.status)) return view;
    return this.generate(context, view.id);
  }

  async readDraft(context: SchoolSocialContext, id: string): Promise<ReviewDraftView> {
    if (!UUID.test(id)) throw new BadRequestException({ code: 'REVIEW_DRAFT_INVALID' });
    return this.draftView(context, id, false);
  }

  async closeDraft(context: SchoolSocialContext, id: string, status: unknown): Promise<ReviewDraftView> {
    if (!UUID.test(id) || (status !== 'APPLIED' && status !== 'DISMISSED')) throw new BadRequestException({ code: 'REVIEW_DRAFT_INVALID', detail: 'A draft can only be marked used or dismissed.' });
    return this.ai(context, true, async c => verifyReviewDraftView((await c.query<{ data: unknown }>('SELECT hon.close_review_reply_draft($1,$2::uuid,$3) data',
      [context.externalSubject, id, status])).rows[0]?.data));
  }

  private draftView(context: SchoolSocialContext, id: string, command: boolean): Promise<ReviewDraftView> {
    return this.ai(context, command, async c => verifyReviewDraftView((await c.query<{ data: unknown }>('SELECT hon.read_review_reply_draft($1,$2::uuid) data',
      [context.externalSubject, id])).rows[0]?.data));
  }

  private async generate(context: SchoolSocialContext, id: string): Promise<ReviewDraftView> {
    const ref = await this.ai(context, true, async c => (await c.query<{ data: { planId: string | null; workItemId: string; workVersion: number } | null }>(
      'SELECT hon.plan_review_reply_draft($1,$2::uuid) data', [context.externalSubject, id])).rows[0]!.data);
    if (!ref) return this.draftView(context, id, true);
    let planId = ref.planId;
    if (!planId) {
      try {
        const planned = await this.plans.plan({ ...context, idempotencyKey: id }, ref.workItemId, { expectedVersion: ref.workVersion, expectedState: 'READY', agentKey: 'marcus', modality: 'TEXT',
          taskClass: 'DRAFT_MARKETING', inputBudget: REVIEW_REPLY_AI_LIMITS.inputTokens, outputBudget: REVIEW_REPLY_AI_LIMITS.outputTokens,
          maxProviderCostMicrounits: REVIEW_REPLY_AI_LIMITS.maxProviderCostMicrounits });
        planId = planned.status === 'PLANNED' ? planned.plan.id : null;
      } catch (error) { return translateDraftError(error); }
    }
    const ready = this.aiAvailable();
    const invocation = await this.ai(context, true, async c => (await c.query<{ data: MerchTextInvocation | null }>('SELECT hon.prepare_review_reply_draft($1,$2::uuid,$3::uuid,$4) data',
      [context.externalSubject, id, planId, ready])).rows[0]!.data);
    if (!invocation) return this.draftView(context, id, true);
    let result: MerchTextResult;
    try {
      result = await this.provider.generate(invocation);
      if (!validUsage(result)) throw new MerchProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    } catch (error) {
      const failure = error instanceof MerchProviderRuntimeError ? error : new MerchProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
      await this.ai(context, true, async c => { await c.query('SELECT hon.fail_review_reply_draft($1,$2::uuid,$3,$4)', [context.externalSubject, id, failure.outcome, failure.reason]); });
      return this.draftView(context, id, true);
    }
    // A paid answer: check it and record it either way (accepted, or rejected with its problems).
    let proposal: unknown = null;
    try { proposal = validateReviewDraftReply(normalizeReviewDraftAnswer(result.proposal)); } catch { proposal = null; }
    const evidence = { usage: { inputTokens: result.inputTokens, outputTokens: result.outputTokens, providerCostMicrounits: result.providerCostMicrounits }, proposal, problems: [] };
    try {
      return await this.ai(context, true, async c => {
        const data = (await c.query<{ data: Record<string, unknown> }>('SELECT hon.record_review_reply_draft($1,$2::uuid,$3::jsonb) data', [context.externalSubject, id, JSON.stringify(evidence)])).rows[0]?.data;
        const { recorded: _recorded, ...view } = data ?? {};
        return verifyReviewDraftView(view);
      });
    } catch {
      try { await this.ai(context, true, async c => { await c.query('SELECT hon.fail_review_reply_draft($1,$2::uuid,$3,$4)', [context.externalSubject, id, 'UNKNOWN', 'PROVIDER_UNKNOWN']); }); }
      catch { /* The SENDING hold stays; it reads as UNKNOWN and the HQ owner resolves it. */ }
      throw new ServiceUnavailableException({ code: 'REVIEW_DRAFT_PERSISTENCE_UNKNOWN', detail: 'The answer could not be saved. It is held for review and is never sent again.' });
    }
  }

  private async ai<T>(context: SchoolSocialContext, command: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
    this.assertHuman(context, command);
    try {
      return await this.database.withTenantTransaction(context, async c => { await c.query(SOCIAL_LIMITS); await c.query(SOCIAL_HUMAN_SETTINGS, [context.externalSubject]); return work(c); });
    } catch (error) { return translateDraftError(error); }
  }

  /** A definite refusal (nothing sent) is FAILED; anything else that may have reached Google is UNKNOWN. */
  private failure(error: unknown): 'FAILED' | 'UNKNOWN' {
    if (error instanceof SocialProviderError && ['REJECTED', 'RATE_LIMITED', 'NOT_ENABLED'].includes(error.failure)) return 'FAILED';
    return 'UNKNOWN';
  }

  private syncStart(data: Data): { syncId: string | null; recent: boolean; accounts: SyncAccount[] } {
    if (Object.keys(data).sort().join(',') !== 'accounts,recent,syncId' || typeof data.recent !== 'boolean' || !Array.isArray(data.accounts) || data.accounts.length > 10) receipt();
    const accounts = (data.accounts as unknown[]).map(a => {
      const x = a as SyncAccount;
      if (!x || typeof x !== 'object' || Object.keys(x).sort().join(',') !== 'accountId,providerAccountId' || typeof x.accountId !== 'string' || !UUID.test(x.accountId)
        || typeof x.providerAccountId !== 'string' || !PROVIDER_ACCOUNT.test(x.providerAccountId)) receipt();
      return { accountId: x.accountId, providerAccountId: x.providerAccountId };
    });
    const syncId = data.syncId;
    if (accounts.length ? typeof syncId !== 'string' || !UUID.test(syncId) || data.recent : syncId !== null) receipt();
    return { syncId: syncId as string | null, recent: data.recent as boolean, accounts };
  }

  private replySend(value: unknown, result: ReviewReplyResult): ReplySend {
    const s = value as ReplySend | undefined;
    if (!s || typeof s !== 'object' || Object.keys(s).sort().join(',') !== 'leaseToken,providerAccountId,providerReviewId,replyId'
      || !UUID.test(s.replyId) || !UUID.test(s.leaseToken) || s.replyId.toLowerCase() !== result.reply.replyId || result.reply.status !== 'SENDING'
      || typeof s.providerAccountId !== 'string' || !PROVIDER_ACCOUNT.test(s.providerAccountId) || typeof s.providerReviewId !== 'string' || !REVIEW_ID.test(s.providerReviewId)) receipt();
    return s;
  }

  private validate<T>(validator: (value: unknown) => T, value: unknown): T {
    try { return validator(value); } catch { throw new BadRequestException({ code: 'REVIEW_INVALID' }); }
  }

  private args(context: SchoolSocialContext, id: string, input: object): unknown[] {
    return [context.externalSubject, id, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId];
  }

  /** A command receipt is {record, replayed} and, for a first reply, {send}. */
  private command(data: Data, sends = false): { record: unknown; replayed: boolean } {
    if (typeof data.replayed !== 'boolean') receipt();
    const want = sends && !data.replayed ? 'record,replayed,send' : 'record,replayed';
    if (Object.keys(data).sort().join(',') !== want) receipt();
    return { record: data.record, replayed: data.replayed };
  }

  private async run(context: SchoolSocialContext, readOnly: boolean, call: (client: PoolClient) => Promise<{ rows: { data: Data }[] }>): Promise<Data> {
    try {
      const body = async (client: PoolClient) => {
        await client.query(SOCIAL_LIMITS); await client.query(SOCIAL_HUMAN_SETTINGS, [context.externalSubject]);
        const r = await call(client);
        if (r.rows.length !== 1 || !r.rows[0]?.data || typeof r.rows[0].data !== 'object') receipt();
        return r.rows[0].data;
      };
      return readOnly ? await this.database.withTenantReadOnlyTransaction(context, body) : await this.database.withTenantTransaction(context, body);
    } catch (error) { return translateSocialError(error, REVIEW_ERRORS); }
  }

  private assertHuman(context: SchoolSocialContext, command: boolean): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || !context.externalSubject || context.actionRequestId || context.delegatedByPrincipalId
      || (command ? !context.idempotencyKey || context.idempotencyKey.length > 200 || context.idempotencyKey.trim() !== context.idempotencyKey
        : context.idempotencyKey !== '')) throw new ForbiddenException({ code: 'SOCIAL_FORBIDDEN' });
  }
}
