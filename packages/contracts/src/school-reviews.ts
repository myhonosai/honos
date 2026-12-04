import { MERCH_AI_REASONS, MERCH_AI_STATUSES, type MerchAiReason, type MerchAiStatus } from './shopify-merch-ai.js';

/**
 * Google reviews through Zernio, R1 (0734, docs/architecture/GOOGLE_REVIEWS.md §4). A school's connected Google Business
 * Profile with its Reviews switch on (the account's inbox switch) shows its Google reviews in HON. Staff with
 * marketing.social.inbox check for new reviews, ask Marcus for a reply draft and send a reply. Reading needs only the
 * connect switch already on; posting a reply needs HON_ZERNIO_REVIEW_REPLY_APPROVED on the API server.
 */
export const REVIEW_SYNC_COMMAND = 'marketing.reviews.sync';
export const REVIEW_REPLY_COMMAND = 'marketing.reviews.reply';
export const REVIEW_RESOLVE_COMMAND = 'marketing.reviews.resolve';
export const REVIEW_DRAFT_COMMAND = 'marketing.reviews.draft';
export const REVIEW_FILTERS = ['ALL', 'NEEDS_REPLY', 'LOW'] as const;
export const REVIEW_REPLY_STATUSES = ['SENDING', 'SENT', 'FAILED', 'UNKNOWN'] as const;
export const REVIEW_LIMITS = { reviewText: 4096, replyText: 4000, draftReply: 1000, note: 300, pageSize: 50, perAccount: 200 } as const;
/** The REVIEW_REPLY kind row (0734): Marcus, DRAFT_MARKETING. */
export const REVIEW_REPLY_AI_LIMITS = { inputTokens: 6000, outputTokens: 1500, maxProviderCostMicrounits: 30000, maxResultBytes: 4096 } as const;

export type ReviewFilter = typeof REVIEW_FILTERS[number];
export type ReviewReplyStatus = typeof REVIEW_REPLY_STATUSES[number];
export interface ReviewReply { replyId: string; text: string; status: ReviewReplyStatus; resolvedByPerson: boolean; createdAt: string; version: number }
export interface GoogleReview {
  reviewId: string; accountId: string; accountName: string; rating: 1 | 2 | 3 | 4 | 5; reviewerName: string; text: string | null; reviewedAt: string;
  googleReply: string | null; googleReplyAt: string | null; replyOn: boolean; lastReply: ReviewReply | null; version: number;
}
export interface ReviewSummary { count: number; average: number | null; needsReply: number; stars: [number, number, number, number, number] }
export interface ReviewList {
  reviews: GoogleReview[]; summary: ReviewSummary; profiles: number; profilesWithReviewsOn: number; lastCheckedAt: string | null; checkedAt: string;
  /** The API server can post replies (HON_ZERNIO_REVIEW_REPLY_APPROVED with a key, or the fake outside production). */
  replyEnabled: boolean;
  /** The API server can read reviews from Zernio (the connect switch with a key, or the fake). */
  syncEnabled: boolean;
  /** The paid text route is configured for Write with Marcus (the database still decides who may ask). */
  aiAvailable: boolean;
}
export type ReviewSyncAccountOutcome = 'RECORDED' | 'FAILED' | 'SKIPPED';
export interface ReviewSyncResult { recent: boolean; accounts: number; added: number; changed: number; failed: number }
export interface ReviewReplyInput { text: string }
export interface ReviewReplyResolveInput { outcome: 'SENT' | 'NOT_SENT'; expectedVersion: number }
export interface ReviewReplyResult { review: GoogleReview; reply: ReviewReply }
export interface ReviewDraftInput { note?: string }
export interface ReviewDraftView {
  id: string; status: MerchAiStatus; reason: MerchAiReason | null; reviewId: string; mine: boolean; draft: { reply: string } | null;
  problems: string[]; createdAt: string; updatedAt: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const MS_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const NAME_CONTROL = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SECRETISH = /(-----BEGIN|Bearer\s+|\bsk[-_][A-Za-z0-9_-]+|\beyJ[A-Za-z0-9_-]+\.eyJ|(?:api[ _-]?key|password|secret|authorization)\s*[:=])/i;
const CONTACTISH = /(https?:\/\/|www\.|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]|[0-9][0-9 ().-]{7,}[0-9])/i;
const chars = (v: string) => [...v].length;

function fail(what: string): never { throw new Error(`Unverified school review ${what}.`); }
function record(v: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(what);
  const o = v as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== [...keys].sort().join(',')) fail(what);
  return o;
}
function time(v: unknown, what: string, nullable = false): string | null {
  if (v === null && nullable) return null;
  if (typeof v !== 'string' || !ISO.test(v) || Number.isNaN(Date.parse(v))) fail(what);
  return v;
}
function text(v: unknown, max: number, what: string, nullable = false): string | null {
  if (v === null && nullable) return null;
  if (typeof v !== 'string' || chars(v) < 1 || chars(v) > max || !v.trim() || TEXT_CONTROL.test(v)) fail(what);
  return v;
}
function whole(v: unknown, what: string, min = 0, max = 1_000_000_000): number {
  if (!Number.isSafeInteger(v) || (v as number) < min || (v as number) > max) fail(what);
  return v as number;
}

export function verifyReviewReply(v: unknown): ReviewReply {
  const o = record(v, ['replyId', 'text', 'status', 'resolvedByPerson', 'createdAt', 'version'], 'reply');
  if (typeof o.replyId !== 'string' || !UUID.test(o.replyId) || !REVIEW_REPLY_STATUSES.includes(o.status as ReviewReplyStatus)
    || typeof o.resolvedByPerson !== 'boolean' || (o.resolvedByPerson && o.status !== 'SENT' && o.status !== 'FAILED')) fail('reply');
  return { replyId: o.replyId.toLowerCase(), text: text(o.text, REVIEW_LIMITS.replyText, 'reply')!, status: o.status as ReviewReplyStatus,
    resolvedByPerson: o.resolvedByPerson, createdAt: time(o.createdAt, 'reply')!, version: whole(o.version, 'reply', 1) };
}

export function verifyGoogleReview(v: unknown): GoogleReview {
  const o = record(v, ['reviewId', 'accountId', 'accountName', 'rating', 'reviewerName', 'text', 'reviewedAt', 'googleReply', 'googleReplyAt', 'replyOn', 'lastReply', 'version'], 'review');
  if (typeof o.reviewId !== 'string' || !UUID.test(o.reviewId) || typeof o.accountId !== 'string' || !UUID.test(o.accountId)
    || typeof o.accountName !== 'string' || chars(o.accountName) < 1 || chars(o.accountName) > 120 || NAME_CONTROL.test(o.accountName)
    || !Number.isSafeInteger(o.rating) || (o.rating as number) < 1 || (o.rating as number) > 5
    || typeof o.reviewerName !== 'string' || chars(o.reviewerName) < 1 || chars(o.reviewerName) > 120 || NAME_CONTROL.test(o.reviewerName)
    || typeof o.replyOn !== 'boolean' || (o.googleReply === null) !== (o.googleReplyAt === null)) fail('review');
  return {
    reviewId: o.reviewId.toLowerCase(), accountId: o.accountId.toLowerCase(), accountName: o.accountName, rating: o.rating as GoogleReview['rating'],
    reviewerName: o.reviewerName, text: text(o.text, REVIEW_LIMITS.reviewText, 'review', true), reviewedAt: time(o.reviewedAt, 'review')!,
    googleReply: text(o.googleReply, REVIEW_LIMITS.reviewText, 'review', true), googleReplyAt: time(o.googleReplyAt, 'review', true),
    replyOn: o.replyOn, lastReply: o.lastReply === null ? null : verifyReviewReply(o.lastReply), version: whole(o.version, 'review', 1),
  };
}

export function verifyReviewList(v: unknown): ReviewList {
  const o = record(v, ['reviews', 'summary', 'profiles', 'profilesWithReviewsOn', 'lastCheckedAt', 'checkedAt', 'replyEnabled', 'syncEnabled', 'aiAvailable'], 'list');
  if (!Array.isArray(o.reviews) || o.reviews.length > REVIEW_LIMITS.pageSize || typeof o.replyEnabled !== 'boolean' || typeof o.syncEnabled !== 'boolean'
    || typeof o.aiAvailable !== 'boolean') fail('list');
  const s = record(o.summary, ['count', 'average', 'needsReply', 'stars'], 'summary');
  const count = whole(s.count, 'summary'), needsReply = whole(s.needsReply, 'summary');
  if (!Array.isArray(s.stars) || s.stars.length !== 5 || needsReply > count) fail('summary');
  const stars = s.stars.map(n => whole(n, 'summary')) as ReviewSummary['stars'];
  if (stars.reduce((a, b) => a + b, 0) !== count) fail('summary');
  let average: number | null = null;
  if (count === 0) { if (s.average !== null) fail('summary'); }
  else if (typeof s.average !== 'number' || !Number.isFinite(s.average) || s.average < 1 || s.average > 5 || Math.round(s.average * 10) !== s.average * 10) fail('summary');
  else average = s.average;
  const profiles = whole(o.profiles, 'list', 0, 100), on = whole(o.profilesWithReviewsOn, 'list', 0, 100);
  if (on > profiles) fail('list');
  return { reviews: o.reviews.map(verifyGoogleReview), summary: { count, average, needsReply, stars }, profiles, profilesWithReviewsOn: on,
    lastCheckedAt: time(o.lastCheckedAt, 'list', true), checkedAt: time(o.checkedAt, 'list')!, replyEnabled: o.replyEnabled, syncEnabled: o.syncEnabled,
    aiAvailable: o.aiAvailable };
}

export function verifyReviewSyncResult(v: unknown): ReviewSyncResult {
  const o = record(v, ['recent', 'accounts', 'added', 'changed', 'failed'], 'sync');
  if (typeof o.recent !== 'boolean') fail('sync');
  const accounts = whole(o.accounts, 'sync', 0, 10), failed = whole(o.failed, 'sync', 0, 10);
  if (failed > accounts || (o.recent && accounts !== 0)) fail('sync');
  return { recent: o.recent, accounts, added: whole(o.added, 'sync', 0, 2000), changed: whole(o.changed, 'sync', 0, 2000), failed };
}

export function verifyReviewReplyResult(v: unknown): ReviewReplyResult {
  const o = record(v, ['review', 'reply'], 'reply result');
  return { review: verifyGoogleReview(o.review), reply: verifyReviewReply(o.reply) };
}

export function validateReviewReplyInput(v: unknown): ReviewReplyInput {
  const o = record(v, ['text'], 'reply input');
  return { text: text(o.text, REVIEW_LIMITS.replyText, 'reply input')! };
}
export function validateReviewReplyResolveInput(v: unknown): ReviewReplyResolveInput {
  const o = record(v, ['outcome', 'expectedVersion'], 'resolve input');
  if (o.outcome !== 'SENT' && o.outcome !== 'NOT_SENT') fail('resolve input');
  return { outcome: o.outcome, expectedVersion: whole(o.expectedVersion, 'resolve input', 1, 999_999_999) };
}
/** A staff note for Marcus, exactly as 0734 hon.review_reply_brief_ok takes it (safe text, trimmed, up to 300). */
export function validateReviewDraftInput(v: unknown): ReviewDraftInput {
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) return {};
  const o = record(v, ['note'], 'draft input');
  if (typeof o.note !== 'string' || o.note !== o.note.trim() || chars(o.note) < 1 || chars(o.note) > REVIEW_LIMITS.note || TEXT_CONTROL.test(o.note) || SECRETISH.test(o.note)) fail('draft input');
  return { note: o.note };
}
/** Marcus's answer, exactly as 0734 hon.review_reply_draft_ok stores it. */
export function validateReviewDraftReply(v: unknown): { reply: string } {
  const o = record(v, ['reply'], 'draft');
  if (typeof o.reply !== 'string' || o.reply !== o.reply.trim() || chars(o.reply) < 1 || chars(o.reply) > REVIEW_LIMITS.draftReply
    || TEXT_CONTROL.test(o.reply) || SECRETISH.test(o.reply) || /[<>]/.test(o.reply) || CONTACTISH.test(o.reply)) fail('draft');
  return { reply: o.reply };
}
/** Tidies what a model commonly gets slightly wrong: padding and "\r\n". Nothing else is repaired. */
export function normalizeReviewDraftAnswer(v: unknown): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  const o = v as Record<string, unknown>;
  return typeof o.reply === 'string' ? { ...o, reply: o.reply.replace(/\r\n?/g, '\n').trim() } : v;
}
export function verifyReviewDraftView(v: unknown): ReviewDraftView {
  const o = record(v, ['id', 'status', 'reason', 'reviewId', 'mine', 'draft', 'problems', 'createdAt', 'updatedAt'], 'draft view');
  if (typeof o.id !== 'string' || !UUID.test(o.id) || typeof o.status !== 'string' || !(MERCH_AI_STATUSES as readonly string[]).includes(o.status)
    || !(o.reason === null || (typeof o.reason === 'string' && (MERCH_AI_REASONS as readonly string[]).includes(o.reason)))
    || typeof o.reviewId !== 'string' || !UUID.test(o.reviewId) || typeof o.mine !== 'boolean'
    || typeof o.createdAt !== 'string' || !MS_ISO.test(o.createdAt) || typeof o.updatedAt !== 'string' || !MS_ISO.test(o.updatedAt)
    || !Array.isArray(o.problems) || o.problems.some(x => typeof x !== 'string' || x.length < 1 || x.length > 160)) fail('draft view');
  const open = o.status === 'RESULT_RECORDED' || o.status === 'APPLIED';
  if (!open && o.draft !== null) fail('draft view');
  return { id: o.id, status: o.status as MerchAiStatus, reason: o.reason as MerchAiReason | null, reviewId: o.reviewId.toLowerCase(), mine: o.mine,
    draft: open ? validateReviewDraftReply(o.draft) : null, problems: o.problems as string[], createdAt: o.createdAt, updatedAt: o.updatedAt };
}
