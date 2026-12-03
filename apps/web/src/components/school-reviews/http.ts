import {
  REVIEW_DRAFT_COMMAND, REVIEW_REPLY_COMMAND, REVIEW_RESOLVE_COMMAND, REVIEW_SYNC_COMMAND,
  validateReviewDraftInput, validateReviewReplyInput, validateReviewReplyResolveInput,
  verifyReviewDraftView, verifyReviewList, verifyReviewReplyResult, verifyReviewSyncResult,
  type ReviewDraftInput, type ReviewDraftView, type ReviewFilter, type ReviewList, type ReviewReplyResolveInput, type ReviewReplyResult, type ReviewSyncResult,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Google reviews (0734). The list and a draft read are plain same-origin GETs; every write sends its own
 * X-HON-Human-Command and an Idempotency-Key, so a retried request with the same key is replayed, never sent twice.
 * The server decides the permission and whether reading, replying or Marcus is turned on. Nothing here is authority.
 */
export type ReviewsErrorKind =
  /** Session ended. */ 'SESSION'
  /** Not allowed for this person at this school. Nothing changed. */ | 'DENIED'
  /** Marcus is not available to this person or school (permission, Marcus, plan). Nothing was sent. */ | 'AI_DENIED'
  /** AI help is paused for this school. Nothing was sent. */ | 'AI_PAUSED'
  /** Reviews are off for that profile. Nothing was sent. */ | 'OFF'
  /** Reading or replying is not turned on on the server. Nothing was recorded. */ | 'NOT_ENABLED'
  /** The same request, or another reply to this review, is still running. Only the identical request may be sent again. */ | 'BUSY'
  /** It moved on. Nothing changed. */ | 'STATE'
  /** Someone changed it first. Nothing changed. */ | 'STALE'
  /** It is gone. */ | 'GONE'
  /** Too many attempts. Nothing changed. */ | 'LIMIT'
  /** Not accepted as written. Nothing changed. */ | 'INVALID'
  /** The outcome is not known. Only the identical request (same key) may be sent again. */ | 'UNKNOWN';
export class ReviewsError extends Error { constructor(readonly kind: ReviewsErrorKind, readonly code: string | null = null) { super(kind); } }
export type ReviewsScope = Readonly<{ organizationId: string; schoolId: string }>;
export type Owned = () => boolean;

const RESPONSE_MAX = 4_000_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;
function base(scope: ReviewsScope): string {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) throw new ReviewsError('INVALID');
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/marketing/reviews`;
}
function data(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data') || !Object.hasOwn(value, 'meta')) throw new Error('shape');
  return (value as { data: unknown }).data;
}
async function exchange(path: string, signal: AbortSignal, owned: Owned, command?: Readonly<{ name: string; body: string; key: string }>): Promise<{ status: number; value: unknown }> {
  const r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name, 'Idempotency-Key': command.key } : {}) },
    ...(command ? { body: command.body } : {}) });
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new ReviewsError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  if (text.length > RESPONSE_MAX) throw new ReviewsError('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}
const CONFLICTS: Readonly<Record<string, ReviewsErrorKind>> = {
  REVIEW_REPLIES_OFF: 'OFF', REVIEW_BUSY: 'BUSY', REVIEW_REPLY_STATE: 'STATE', REVIEW_DRAFT_NOT_OPEN: 'STATE', REVIEW_VERSION_CONFLICT: 'STALE',
  IDEMPOTENCY_KEY_REUSED: 'INVALID', IDEMPOTENCY_KEY_REQUIRED: 'INVALID',
};
/** Only these exact answers are definitive; anything else (5xx, drift, a draft conflict) is UNKNOWN. */
export function reviewsErrorFor(status: number, code: string | null): ReviewsError {
  if (status === 403 && code === 'REVIEW_DRAFT_SPEND_STOPPED') return new ReviewsError('AI_PAUSED', code);
  if (status === 403 && code === 'REVIEW_DRAFT_FORBIDDEN') return new ReviewsError('AI_DENIED', code);
  if (status === 403) return new ReviewsError('DENIED', code);
  if (status === 404) return new ReviewsError('GONE', code);
  if (status === 429) return new ReviewsError('LIMIT', code);
  if (status === 400) return new ReviewsError('INVALID', code);
  if (status === 409 && code && CONFLICTS[code]) return new ReviewsError(CONFLICTS[code]!, code);
  if (status === 503 && (code === 'REVIEW_REPLY_NOT_ENABLED' || code === 'REVIEW_SYNC_NOT_ENABLED')) return new ReviewsError('NOT_ENABLED', code);
  return new ReviewsError('UNKNOWN', code);
}
/** Only an unknown or still-running outcome may be retried, and only with the same key. */
export const keepReviewsForRetry = (error: unknown) => !(error instanceof ReviewsError) || error.kind === 'UNKNOWN' || error.kind === 'BUSY';

async function command<T>(path: string, name: string, body: unknown, key: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned): Promise<T> {
  if (typeof key !== 'string' || !UUID.test(key)) throw new ReviewsError('INVALID');
  let answer: { status: number; value: unknown };
  try { answer = await exchange(path, signal, owned, { name, body: JSON.stringify(body), key }); }
  catch (error) { if (error instanceof ReviewsError) throw error; throw new ReviewsError('UNKNOWN'); }
  if (answer.status !== 200) throw reviewsErrorFor(answer.status, codeOf(answer.value));
  try { return verify(data(answer.value)); } catch { throw new ReviewsError('UNKNOWN'); }
}
async function read<T>(path: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned): Promise<T> {
  let answer: { status: number; value: unknown };
  try { answer = await exchange(path, signal, owned); }
  catch (error) { if (error instanceof ReviewsError || signal.aborted) throw error; throw new ReviewsError('UNKNOWN'); }
  if (answer.status !== 200) throw reviewsErrorFor(answer.status, codeOf(answer.value));
  try { return verify(data(answer.value)); } catch { throw new ReviewsError('UNKNOWN'); }
}
function checked<T>(validate: () => T): T { try { return validate(); } catch { throw new ReviewsError('INVALID'); } }
function id(value: string): string { if (!UUID.test(value)) throw new ReviewsError('INVALID'); return value.toLowerCase(); }
/** A reply answer must be about the review (or reply) the request named. */
const forReview = (reviewId: string) => (v: unknown): ReviewReplyResult => { const r = verifyReviewReplyResult(v); if (r.review.reviewId !== reviewId.toLowerCase()) throw new Error('review'); return r; };
const forReply = (replyId: string) => (v: unknown): ReviewReplyResult => { const r = verifyReviewReplyResult(v); if (r.reply.replyId !== replyId.toLowerCase()) throw new Error('reply'); return r; };
const draftFor = (reviewId: string | null, draftId: string | null) => (v: unknown): ReviewDraftView => {
  const d = verifyReviewDraftView(v);
  if ((reviewId && d.reviewId !== reviewId.toLowerCase()) || (draftId && d.id.toLowerCase() !== draftId.toLowerCase())) throw new Error('draft');
  return d;
};

export const reviewsApi = {
  /** Up to 50 reviews, newest first; `before` (a review's time) reads the next older page. */
  async list(scope: ReviewsScope, filter: ReviewFilter, before: string | null, signal: AbortSignal, owned: Owned): Promise<ReviewList> {
    if (before !== null && !ISO.test(before)) throw new ReviewsError('INVALID');
    const query = new URLSearchParams({ filter, ...(before ? { before } : {}) });
    return read(`${base(scope)}?${query}`, verifyReviewList, signal, owned);
  },
  async sync(scope: ReviewsScope, key: string, signal: AbortSignal, owned: Owned): Promise<ReviewSyncResult> {
    return command(`${base(scope)}/sync`, REVIEW_SYNC_COMMAND, {}, key, verifyReviewSyncResult, signal, owned);
  },
  async reply(scope: ReviewsScope, reviewId: string, text: string, key: string, signal: AbortSignal, owned: Owned): Promise<ReviewReplyResult> {
    return command(`${base(scope)}/${id(reviewId)}/reply`, REVIEW_REPLY_COMMAND, checked(() => validateReviewReplyInput({ text })), key, forReview(reviewId), signal, owned);
  },
  async resolve(scope: ReviewsScope, replyId: string, input: ReviewReplyResolveInput, key: string, signal: AbortSignal, owned: Owned): Promise<ReviewReplyResult> {
    return command(`${base(scope)}/replies/${id(replyId)}/resolve`, REVIEW_RESOLVE_COMMAND, checked(() => validateReviewReplyResolveInput(input)), key, forReply(replyId), signal, owned);
  },
  /** Write with Marcus: one paid request per key; the answer is a reply draft for a person to check, never sent by itself. */
  async draft(scope: ReviewsScope, reviewId: string, input: ReviewDraftInput, key: string, signal: AbortSignal, owned: Owned): Promise<ReviewDraftView> {
    return command(`${base(scope)}/${id(reviewId)}/draft`, REVIEW_DRAFT_COMMAND, checked(() => validateReviewDraftInput(input)), key, draftFor(reviewId, null), signal, owned);
  },
  async closeDraft(scope: ReviewsScope, draftId: string, status: 'APPLIED' | 'DISMISSED', key: string, signal: AbortSignal, owned: Owned): Promise<ReviewDraftView> {
    return command(`${base(scope)}/drafts/${id(draftId)}/close`, REVIEW_DRAFT_COMMAND, { status }, key, draftFor(null, draftId), signal, owned);
  },
};
export type ReviewsApi = typeof reviewsApi;
