/**
 * Google review requests, R2 (0739, docs/architecture/GOOGLE_REVIEWS.md §5). Right after a belt promotion (and, if the
 * school chooses, after a student's 10th, 20th or 50th class) HON lists the student as ready to ask. A person sends the
 * school's own review request, a text or an email with the school's Google review link, through the ordinary
 * communication queue. Sending needs HON_REVIEW_REQUEST_SEND_APPROVED on the API server; nothing is sent by AI.
 */
export const REVIEW_REQUEST_SETTINGS_COMMAND = 'marketing.reviews.requests.settings';
export const REVIEW_REQUEST_SEND_COMMAND = 'marketing.reviews.requests.send';
export const REVIEW_REQUEST_SKIP_COMMAND = 'marketing.reviews.requests.skip';
export const REVIEW_REQUEST_CHANNELS = ['SMS', 'EMAIL', 'SMS_THEN_EMAIL'] as const;
export const REVIEW_REQUEST_CLASS_COUNTS = [10, 20, 50] as const;
export const REVIEW_REQUEST_REASONS = ['PROMOTION', 'CLASSES'] as const;
export const REVIEW_REQUEST_SEND_OUTCOMES = ['QUEUED', 'NOT_READY', 'NOT_REACHABLE'] as const;
export const REVIEW_REQUEST_DELIVERY_STATUSES = ['PENDING', 'SENDING', 'ACCEPTED', 'DELIVERED', 'BOUNCED', 'FAILED', 'SUPPRESSED', 'UNKNOWN'] as const;
export const REVIEW_REQUEST_LIMITS = { smsText: 320, emailSubject: 120, emailBody: 2000, link: 300, perSend: 50, ready: 100, recent: 50 } as const;
export const REVIEW_REQUEST_PLACEHOLDERS = { firstName: '[First name]', reviewLink: '[Review link]' } as const;

export type ReviewRequestChannel = typeof REVIEW_REQUEST_CHANNELS[number];
export type ReviewRequestClassCount = typeof REVIEW_REQUEST_CLASS_COUNTS[number];
export type ReviewRequestReason = typeof REVIEW_REQUEST_REASONS[number];
export type ReviewRequestSendOutcome = typeof REVIEW_REQUEST_SEND_OUTCOMES[number];
export type ReviewRequestDelivery = typeof REVIEW_REQUEST_DELIVERY_STATUSES[number];

export interface ReviewRequestSettings {
  reviewLink: string | null; smsText: string; emailSubject: string; emailBody: string; afterPromotion: boolean;
  afterClasses: ReviewRequestClassCount | null; channel: ReviewRequestChannel;
  /** 0 until the school saves its own settings. */
  version: number;
}
export interface ReviewRequestSettingsInput extends Omit<ReviewRequestSettings, 'version'> { expectedVersion: number }
export interface ReadyStudent {
  studentId: string; studentName: string; reason: ReviewRequestReason; reasonAt: string; recipientName: string; recipientIsStudent: boolean;
  /** The channel a request would use now, or null when no allowed channel reaches the recipient. */
  channel: 'SMS' | 'EMAIL' | null;
}
export interface ReviewRequestRecord {
  requestId: string; studentId: string; studentName: string; outcome: 'QUEUED' | 'SKIPPED'; reason: ReviewRequestReason | null;
  channel: 'SMS' | 'EMAIL' | null; createdAt: string; delivery: ReviewRequestDelivery | null;
}
export interface ReviewRequestView {
  settings: ReviewRequestSettings; ready: ReadyStudent[]; recent: ReviewRequestRecord[];
  /** The API server may queue review requests (HON_REVIEW_REQUEST_SEND_APPROVED). */
  sendEnabled: boolean;
}
export interface ReviewRequestSendInput { studentIds: string[] }
export interface ReviewRequestSendLine { studentId: string; outcome: ReviewRequestSendOutcome; channel: 'SMS' | 'EMAIL' | null; requestId: string | null }
export interface ReviewRequestSendResult { results: ReviewRequestSendLine[] }
export interface ReviewRequestSkipInput { studentId: string }
export interface ReviewRequestSkipResult { studentId: string; requestId: string; outcome: 'SKIPPED' }

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_ANY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINK = /^https:\/\/(g\.page\/|maps\.app\.goo\.gl\/|(www\.)?google\.com\/maps[/?]|search\.google\.com\/local\/)[A-Za-z0-9/_?=&.%+~:-]+$/;
/** No dot segments, plain or encoded: google.com/maps/../url would reach the redirector once normalized (0740). */
const DOT_SEGMENT = /\/\.|%2e/i;
// eslint-disable-next-line no-control-regex
const TEMPLATE_CONTROL = /[\u0001-\u0009\u000b-\u001f\u007f\u0000]/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const chars = (v: string) => [...v].length;

function fail(what: string): never { throw new Error(`Unverified review request ${what}.`); }
function invalid(what: string): never { throw new Error(`Invalid review request ${what}.`); }
function record(v: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail(what);
  const o = v as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== [...keys].sort().join(',')) fail(what);
  return o;
}
function time(v: unknown, what: string): string {
  if (typeof v !== 'string' || !ISO.test(v) || Number.isNaN(Date.parse(v))) fail(what);
  return v;
}
function name(v: unknown, what: string): string {
  if (typeof v !== 'string' || chars(v) < 1 || chars(v) > 120 || CONTROL.test(v)) fail(what);
  return v;
}

/** Each placeholder at most this many times, so a filled message always fits the queue's 4000 characters (0740). */
export const REVIEW_REQUEST_MAX_PLACEHOLDERS = 3;
const count = (v: string, tag: string) => v.split(tag).length - 1;
/** The text and email body: [Review link] once to three times, [First name] up to three times, nothing else, lines allowed, trimmed. */
export function reviewRequestTemplateOk(v: unknown, max: number): v is string {
  if (typeof v !== 'string' || chars(v) < 1 || chars(v) > max || v !== v.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '') || TEMPLATE_CONTROL.test(v)) return false;
  if (!v.includes(REVIEW_REQUEST_PLACEHOLDERS.reviewLink)) return false;
  if (count(v, REVIEW_REQUEST_PLACEHOLDERS.reviewLink) > REVIEW_REQUEST_MAX_PLACEHOLDERS || count(v, REVIEW_REQUEST_PLACEHOLDERS.firstName) > REVIEW_REQUEST_MAX_PLACEHOLDERS) return false;
  return !v.replace(/\[(First name|Review link)\]/g, '').includes('[');
}
/** The email subject: one line, trimmed, only [First name]. */
export function reviewRequestSubjectOk(v: unknown): v is string {
  if (typeof v !== 'string' || chars(v) < 1 || chars(v) > REVIEW_REQUEST_LIMITS.emailSubject || v !== v.replace(/^ +| +$/g, '') || CONTROL.test(v)) return false;
  return !v.replace(/\[First name\]/g, '').includes('[');
}
/** The school's Google review link: https on g.page, maps.app.goo.gl, google.com/maps or search.google.com/local (0740). */
export function reviewRequestLinkOk(v: unknown): v is string {
  return typeof v === 'string' && v.length <= REVIEW_REQUEST_LIMITS.link && LINK.test(v) && !DOT_SEGMENT.test(v);
}
/** What the recipient would read, for the preview. */
export function fillReviewRequest(template: string, firstName: string, link: string): string {
  return template.split(REVIEW_REQUEST_PLACEHOLDERS.firstName).join(firstName).split(REVIEW_REQUEST_PLACEHOLDERS.reviewLink).join(link);
}

function settings(v: unknown, version: 'saved' | 'input'): Record<string, unknown> {
  const keys = ['reviewLink', 'smsText', 'emailSubject', 'emailBody', 'afterPromotion', 'afterClasses', 'channel', version === 'saved' ? 'version' : 'expectedVersion'];
  const o = record(v, keys, 'settings');
  if ((o.reviewLink !== null && !reviewRequestLinkOk(o.reviewLink)) || !reviewRequestTemplateOk(o.smsText, REVIEW_REQUEST_LIMITS.smsText)
    || !reviewRequestSubjectOk(o.emailSubject) || !reviewRequestTemplateOk(o.emailBody, REVIEW_REQUEST_LIMITS.emailBody) || typeof o.afterPromotion !== 'boolean'
    || !(o.afterClasses === null || (REVIEW_REQUEST_CLASS_COUNTS as readonly unknown[]).includes(o.afterClasses))
    || !(REVIEW_REQUEST_CHANNELS as readonly unknown[]).includes(o.channel)) fail('settings');
  const n = version === 'saved' ? o.version : o.expectedVersion;
  if (!Number.isSafeInteger(n) || (n as number) < 0 || (n as number) > 999_999_999) fail('settings');
  return o;
}

export function verifyReviewRequestSettings(v: unknown): ReviewRequestSettings {
  const o = settings(v, 'saved');
  return { reviewLink: o.reviewLink as string | null, smsText: o.smsText as string, emailSubject: o.emailSubject as string, emailBody: o.emailBody as string,
    afterPromotion: o.afterPromotion as boolean, afterClasses: o.afterClasses as ReviewRequestClassCount | null, channel: o.channel as ReviewRequestChannel,
    version: o.version as number };
}

export function validateReviewRequestSettingsInput(v: unknown): ReviewRequestSettingsInput {
  try {
    const o = settings(v, 'input');
    return { reviewLink: o.reviewLink as string | null, smsText: o.smsText as string, emailSubject: o.emailSubject as string, emailBody: o.emailBody as string,
      afterPromotion: o.afterPromotion as boolean, afterClasses: o.afterClasses as ReviewRequestClassCount | null, channel: o.channel as ReviewRequestChannel,
      expectedVersion: o.expectedVersion as number };
  } catch { invalid('settings'); }
}

function verifyReady(v: unknown): ReadyStudent {
  const o = record(v, ['studentId', 'studentName', 'reason', 'reasonAt', 'recipientName', 'recipientIsStudent', 'channel'], 'ready student');
  if (typeof o.studentId !== 'string' || !UUID.test(o.studentId) || !(REVIEW_REQUEST_REASONS as readonly unknown[]).includes(o.reason)
    || typeof o.recipientIsStudent !== 'boolean' || !(o.channel === null || o.channel === 'SMS' || o.channel === 'EMAIL')) fail('ready student');
  return { studentId: o.studentId, studentName: name(o.studentName, 'ready student'), reason: o.reason as ReviewRequestReason, reasonAt: time(o.reasonAt, 'ready student'),
    recipientName: name(o.recipientName, 'ready student'), recipientIsStudent: o.recipientIsStudent, channel: o.channel as 'SMS' | 'EMAIL' | null };
}

function verifyRecord(v: unknown): ReviewRequestRecord {
  const o = record(v, ['requestId', 'studentId', 'studentName', 'outcome', 'reason', 'channel', 'createdAt', 'delivery'], 'request');
  if (typeof o.requestId !== 'string' || !UUID.test(o.requestId) || typeof o.studentId !== 'string' || !UUID.test(o.studentId)) fail('request');
  const queued = o.outcome === 'QUEUED';
  if (!(queued || o.outcome === 'SKIPPED')
    || (queued ? !(REVIEW_REQUEST_REASONS as readonly unknown[]).includes(o.reason) || !(o.channel === 'SMS' || o.channel === 'EMAIL')
      : o.reason !== null || o.channel !== null || o.delivery !== null)
    || !(o.delivery === null || (REVIEW_REQUEST_DELIVERY_STATUSES as readonly unknown[]).includes(o.delivery))) fail('request');
  return { requestId: o.requestId, studentId: o.studentId, studentName: name(o.studentName, 'request'), outcome: o.outcome as 'QUEUED' | 'SKIPPED',
    reason: o.reason as ReviewRequestReason | null, channel: o.channel as 'SMS' | 'EMAIL' | null, createdAt: time(o.createdAt, 'request'),
    delivery: o.delivery as ReviewRequestDelivery | null };
}

export function verifyReviewRequestView(v: unknown): ReviewRequestView {
  const o = record(v, ['settings', 'ready', 'recent', 'sendEnabled'], 'view');
  if (!Array.isArray(o.ready) || o.ready.length > REVIEW_REQUEST_LIMITS.ready || !Array.isArray(o.recent) || o.recent.length > REVIEW_REQUEST_LIMITS.recent
    || typeof o.sendEnabled !== 'boolean') fail('view');
  const ready = o.ready.map(verifyReady);
  if (new Set(ready.map(r => r.studentId)).size !== ready.length) fail('view');
  return { settings: verifyReviewRequestSettings(o.settings), ready, recent: o.recent.map(verifyRecord), sendEnabled: o.sendEnabled };
}

export function validateReviewRequestSendInput(v: unknown): ReviewRequestSendInput {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).join(',') !== 'studentIds') invalid('send');
  const ids = (v as { studentIds: unknown }).studentIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > REVIEW_REQUEST_LIMITS.perSend || ids.some(id => typeof id !== 'string' || !UUID_ANY.test(id))) invalid('send');
  const lower = (ids as string[]).map(id => id.toLowerCase());
  if (new Set(lower).size !== lower.length) invalid('send');
  return { studentIds: lower };
}

export function verifyReviewRequestSendResult(v: unknown, asked: readonly string[]): ReviewRequestSendResult {
  const o = record(v, ['results'], 'send result');
  if (!Array.isArray(o.results) || o.results.length !== asked.length) fail('send result');
  const results = o.results.map((x, i) => {
    const line = x as Record<string, unknown>;
    const queued = line && typeof line === 'object' && line.outcome === 'QUEUED';
    const l = record(x, queued ? ['studentId', 'outcome', 'channel', 'requestId'] : ['studentId', 'outcome'], 'send result');
    if (l.studentId !== asked[i] || !(REVIEW_REQUEST_SEND_OUTCOMES as readonly unknown[]).includes(l.outcome)
      || (queued && (!(l.channel === 'SMS' || l.channel === 'EMAIL') || typeof l.requestId !== 'string' || !UUID.test(l.requestId)))) fail('send result');
    return { studentId: l.studentId as string, outcome: l.outcome as ReviewRequestSendOutcome, channel: queued ? l.channel as 'SMS' | 'EMAIL' : null,
      requestId: queued ? l.requestId as string : null };
  });
  return { results };
}

export function validateReviewRequestSkipInput(v: unknown): ReviewRequestSkipInput {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).join(',') !== 'studentId') invalid('skip');
  const id = (v as { studentId: unknown }).studentId;
  if (typeof id !== 'string' || !UUID_ANY.test(id)) invalid('skip');
  return { studentId: id.toLowerCase() };
}

export function verifyReviewRequestSkipResult(v: unknown, studentId: string): ReviewRequestSkipResult {
  const o = record(v, ['studentId', 'requestId', 'outcome'], 'skip result');
  if (o.studentId !== studentId || typeof o.requestId !== 'string' || !UUID.test(o.requestId) || o.outcome !== 'SKIPPED') fail('skip result');
  return { studentId, requestId: o.requestId, outcome: 'SKIPPED' };
}
