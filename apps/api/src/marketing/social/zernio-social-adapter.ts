import { createHash, randomUUID } from 'node:crypto';
import { zernioStoredId } from '../../communication/delivery/zernio-lead-webhook';
import { GOOGLE_BUSINESS_POST_MAX_LENGTH, SOCIAL_AD_RADIUS_MILES, type GoogleAdContent, type SocialAccountPlatform, type SocialAdLocation, type SocialPlatform, type SocialPostPlatform } from '@hon/contracts';

type Env = Record<string, string | undefined>;
export const ZERNIO_SOCIAL_ADAPTER = Symbol('ZERNIO_SOCIAL_ADAPTER');
const API = 'https://zernio.com/api/v1';
/** ZERNIO_API_V2.md: same key, same data. */
const API_V2 = 'https://api.zernio.com/v2';
const KEY = /^(?:sk_|zrk_)[a-fA-F0-9]{64}$/;
const ID = /^[0-9A-Za-z_-]{1,64}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;
/** Hosts a connect URL may point at: Zernio's own consent pages, Meta's login pages and (0453) Google's sign-in page. */
const CONNECT_HOSTS = [/^(?:[a-z0-9-]+\.)*zernio\.com$/, /^(?:www\.|m\.|web\.)?facebook\.com$/, /^(?:www\.)?instagram\.com$/, /^accounts\.google\.com$/];

export type SocialProviderFailure = 'NOT_ENABLED' | 'REJECTED' | 'RATE_LIMITED' | 'UNAVAILABLE' | 'UNKNOWN';
export class SocialProviderError extends Error {
  constructor(readonly failure: SocialProviderFailure) { super(failure); }
}
export interface ProviderSocialAccount { providerAccountId: string; platform: SocialAccountPlatform; displayName: string }

/**
 * The only Zernio operations S1 to S4 use. Callers pass HON's own values; nothing a browser sent reaches these methods.
 * Every method throws SocialProviderError, never a raw provider body, header or key.
 */
export interface ZernioSocialAdapter {
  readonly kind: 'ZERNIO' | 'FAKE' | 'NONE';
  /** READY only when connecting is approved (or the fake runs outside production). */
  ready(): boolean;
  /** The profile named `name`, created only if none exists, so a retry after an unknown answer makes no second one. */
  findOrCreateProfile(name: string): Promise<string>;
  /** The consent URL for one platform on one profile. Checked: https on an allowed host. */
  connectUrl(input: { profileId: string; platform: SocialAccountPlatform; redirectUrl: string; state: string }): Promise<string>;
  /** Accounts connected on one profile. Provider order and extra fields are dropped. */
  listAccounts(profileId: string): Promise<ProviderSocialAccount[]>;
  removeAccount(providerAccountId: string): Promise<void>;
  /** S2: READY only when publishing is approved (or the fake runs outside production). */
  publishReady(): boolean;
  /**
   * S2: publish one text post now to one connected account. `idempotencyKey` is HON's target id. Resolves with the
   * provider post id; a lost or unclear answer throws UNKNOWN (the caller never sends it again).
   */
  publishPost(input: PublishPostInput): Promise<{ providerPostId: string }>;
  /** S3: READY only when the inbox is approved (or the fake runs outside production). */
  inboxReady(): boolean;
  /**
   * S3: send one reply once. A DM reply goes into the conversation; a comment reply answers that comment. `idempotencyKey`
   * is HON's message id. A lost or unclear answer throws UNKNOWN (never resent).
   */
  sendReply(input: SendReplyInput): Promise<{ providerMessageId: string }>;
  /** S3: hide or unhide one comment on the school's own post. */
  setCommentHidden(input: CommentHiddenInput): Promise<void>;
  /** S4: READY only when ads are approved (or the fake runs outside production). */
  adsReady(): boolean;
  /** Pausing only lowers spend, so it needs a well-formed key but never the ads approval (spec §6). */
  adsPauseReady(): boolean;
  /**
   * S4: create one boost of a published post, PAUSED, with a lifetime budget and dates. `idempotencyKey` is HON's ad
   * id. Resolves with the provider ad id; a lost or unclear answer throws UNKNOWN (never resent). Spends nothing.
   */
  createBoost(input: CreateBoostInput): Promise<{ providerAdId: string }>;
  /**
   * 0453: create one Google Search campaign + ad group + responsive search ad + keywords, PAUSED, with a daily budget
   * and dates. `idempotencyKey` is HON's ad id. Resolves with the provider ad id; a lost or unclear answer throws
   * UNKNOWN (never resent). Spends nothing.
   */
  createGoogleSearchAd(input: CreateGoogleSearchAdInput): Promise<{ providerAdId: string }>;
  /** S4: turn one ad on (spends the school's money) or pause it. */
  setAdActive(input: { providerAdId: string; active: boolean; idempotencyKey: string }): Promise<void>;
  /** 0734: reading Google reviews. Read-only, so it rides on the connect switch (or the fake outside production). */
  reviewsReady(): boolean;
  /** 0734: replying to a Google review needs its own switch, HON_ZERNIO_REVIEW_REPLY_APPROVED. */
  reviewReplyReady(): boolean;
  /**
   * 0734: one account's Google reviews, newest first, at most 200 (4 pages of 50). A review without an id, rating or date
   * is skipped; an answer with no list throws UNKNOWN, never "no reviews".
   */
  listReviews(providerAccountId: string): Promise<ProviderGoogleReview[]>;
  /** 0734: post (or replace) the owner reply on one review, once. `idempotencyKey` is HON's reply id. */
  replyToReview(input: ReplyToReviewInput): Promise<void>;
}
/** A Google review as HON records it (the record_school_google_reviews element shape). */
export interface ProviderGoogleReview {
  providerReviewId: string; rating: number; reviewerName: string; body: string | null; reviewedAt: string; replyText: string | null; replyAt: string | null;
}
export interface ReplyToReviewInput { providerAccountId: string; providerReviewId: string; text: string; idempotencyKey: string }
/** A provider review id; "." and ".." never pass, so an id can never step out of its URL path segment. */
export const REVIEW_ID = /^(?!\.{1,2}$)(?!.*\.\.)[0-9A-Za-z_:./-]{1,200}$/;
const REVIEW_PAGES = 4, REVIEW_PAGE_SIZE = 50;
const STAR_WORDS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
// eslint-disable-next-line no-control-regex
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
function reviewText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = [...value.replace(TEXT_CONTROL, ' ').trim()].slice(0, 4096).join('').trim();
  return clean.length ? clean : null;
}
function reviewTime(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? at.toISOString() : null;
}
function reviewRating(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? (STAR_WORDS[value.toUpperCase()] ?? (/^[1-5]$/.test(value) ? Number(value) : NaN)) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}
/**
 * Reads one Zernio review into HON's shape (GOOGLE_REVIEWS.md §4.4, assumed field names). Null when the review has no
 * usable id, rating or date. A reply needs text; a reply without its own time takes the review's time.
 */
export function parseZernioReview(item: unknown): ProviderGoogleReview | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as Record<string, unknown>;
  const id = r.id ?? r._id ?? r.reviewId, rating = reviewRating(r.rating ?? r.starRating), reviewedAt = reviewTime(r.createdAt ?? r.createTime);
  if (typeof id !== 'string' || !REVIEW_ID.test(id) || rating === null || reviewedAt === null) return null;
  const who = (r.reviewer ?? r.author) as Record<string, unknown> | null | undefined;
  const reviewerName = displayName(who && typeof who === 'object' ? (who.name ?? who.displayName) : undefined) ?? 'Google user';
  const reply = (r.reply ?? r.reviewReply) as Record<string, unknown> | null | undefined;
  const replyText = reply && typeof reply === 'object' ? reviewText(reply.text ?? reply.comment) : null;
  const replyAt = replyText === null ? null : (reviewTime(reply?.createdAt ?? reply?.updateTime) ?? reviewedAt);
  return { providerReviewId: id, rating, reviewerName, body: reviewText(r.text ?? r.comment), reviewedAt, replyText, replyAt };
}
/** A v2 review id, {accountId}:{reviewId}: never "." or "..", so it cannot step out of its URL path segment. */
const V2_REVIEW_ID = /^(?!\.{1,2}$)(?!.*\.\.)[0-9A-Za-z_:./-]{1,300}$/;
/**
 * Reads one v2 review (ZERNIO_API_V2.md P2) into HON's shape. The id HON records is v2 `name`, the id v1 answered, so a
 * review stored before the move keeps its identity. A review of another account, or with no rating (Facebook
 * recommendations), is skipped like any review without an id, rating or date.
 */
export function parseZernioV2Review(item: unknown, providerAccountId: string): ProviderGoogleReview | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as Record<string, unknown>;
  if (r.accountId !== providerAccountId || (r.platform !== undefined && r.platform !== 'googlebusiness')) return null;
  const reviewer = r.reviewer && typeof r.reviewer === 'object' ? r.reviewer as Record<string, unknown> : null;
  const reply = r.reply && typeof r.reply === 'object' ? r.reply as Record<string, unknown> : null;
  return parseZernioReview({ id: r.name, rating: r.rating, createdAt: r.createdAt, text: r.text,
    reviewer: { name: reviewer?.name }, reply: reply ? { text: reply.text, createdAt: reply.updatedAt } : null });
}
export interface CreateBoostInput {
  providerAccountId: string; providerPostId: string; budgetCents: number; currency: string; startsOn: string; endsOn: string; timezone: string;
  location: SocialAdLocation; idempotencyKey: string;
}
export interface CreateGoogleSearchAdInput extends GoogleAdContent {
  providerAccountId: string; dailyBudgetCents: number; currency: string; startsOn: string; endsOn: string; timezone: string;
  location: SocialAdLocation; idempotencyKey: string;
}
/**
 * Owner decision 2026-11-17: a radius around the school's street address. Assumed Zernio shape (spec 8.2 item 5, to
 * confirm before real use): targeting.locations[{ type: radius, address, radius, unit: MILES }].
 */
function radiusTargeting(l: SocialAdLocation): Record<string, unknown> {
  if (l.radiusMiles !== SOCIAL_AD_RADIUS_MILES || typeof l.addressLine1 !== 'string' || !l.addressLine1.trim() || typeof l.city !== 'string' || !l.city.trim()
    || !/^[A-Z]{2}$/.test(l.country)) throw new SocialProviderError('REJECTED');
  return { locations: [{ type: 'radius', radius: l.radiusMiles, unit: 'MILES',
    address: { line1: l.addressLine1, line2: l.addressLine2, city: l.city, region: l.region, postalCode: l.postalCode, country: l.country } }] };
}
export interface SendReplyInput {
  providerAccountId: string; platform: SocialPlatform; kind: 'DM' | 'COMMENT'; providerConversationId: string; text: string; idempotencyKey: string;
  /** 0786: the comment conversation's post id as stored (Zernio's or the platform's). v2 comment calls need it; absent means v1. */
  providerPostId?: string | null;
}
export interface CommentHiddenInput { providerAccountId: string; providerCommentId: string; hidden: boolean; idempotencyKey: string; providerPostId?: string | null }
export interface PublishPostInput { profileId: string | null; providerAccountId: string; platform: SocialPostPlatform; text: string; linkUrl: string | null; idempotencyKey: string }
const POST_ID = /^[0-9A-Za-z_:.-]{1,128}$/;
type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export function zernioConnectApproved(env: Env): boolean {
  return KEY.test(env.ZERNIO_API_KEY ?? '') && env.HON_ZERNIO_CONNECT_APPROVED === 'true';
}
export function zernioPublishApproved(env: Env): boolean {
  return KEY.test(env.ZERNIO_API_KEY ?? '') && env.HON_ZERNIO_PUBLISH_APPROVED === 'true';
}
export function zernioInboxApproved(env: Env): boolean {
  return KEY.test(env.ZERNIO_API_KEY ?? '') && env.HON_ZERNIO_INBOX_APPROVED === 'true';
}
/** S4: creating ads (always PAUSED) and turning them on. Turning on spends the school's own money at Meta. */
/** 0734: posting a reply on a Google review. */
export function zernioReviewReplyApproved(env: Env): boolean {
  return KEY.test(env.ZERNIO_API_KEY ?? '') && env.HON_ZERNIO_REVIEW_REPLY_APPROVED === 'true';
}
export function zernioAdsApproved(env: Env): boolean {
  return KEY.test(env.ZERNIO_API_KEY ?? '') && env.HON_ZERNIO_ADS_APPROVED === 'true';
}
/** S4: pausing an ad HON already created. It only lowers spend, so a well-formed key is enough, even with every switch off. */
export function zernioAdsPauseReady(env: Env): boolean {
  return KEY.test(env.ZERNIO_API_KEY ?? '');
}
/** The deterministic fake runs only with HON_ZERNIO_FAKE_PROVIDER=1 outside production and staging. */
export function zernioFakeEnabled(env: Env): boolean {
  if (env.HON_ZERNIO_FAKE_PROVIDER !== '1') return false;
  const deployment = env.HON_DEPLOYMENT_ENVIRONMENT;
  if (deployment === 'production' || deployment === 'staging') return false;
  return !(deployment === undefined && env.NODE_ENV === 'production');
}

/** True when the URL is https on an allowed consent host (or, for the fake, exactly HON's own return page). */
export function allowedConnectUrl(value: string, fakeReturn?: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.username || url.password || value.length > 4096) return false;
  if (fakeReturn !== undefined) {
    const expected = new URL(fakeReturn);
    return url.origin === expected.origin && url.pathname === expected.pathname;
  }
  return url.protocol === 'https:' && !url.port && CONNECT_HOSTS.some(host => host.test(url.hostname));
}

function displayName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return clean.length ? clean : null;
}
function platformOf(value: unknown): SocialAccountPlatform | null {
  return value === 'facebook' ? 'FACEBOOK' : value === 'instagram' ? 'INSTAGRAM' : value === 'googleads' ? 'GOOGLE_ADS'
    : value === 'googlebusiness' ? 'GOOGLE_BUSINESS' : null;
}
/** Zernio's platform names (assumptions to confirm: Google Ads is `googleads` (0453), Google Business Profile `googlebusiness` (0455)). */
const ZERNIO_PLATFORM: Record<SocialAccountPlatform, string> = { FACEBOOK: 'facebook', INSTAGRAM: 'instagram', GOOGLE_ADS: 'googleads', GOOGLE_BUSINESS: 'googlebusiness' };

/**
 * The accounts of one Zernio answer that belong to this profile (v1 and v2 share the shape that matters here).
 * Provider order and extra fields are dropped; the first 100 only.
 */
function ownedAccounts(list: unknown[], profileId: string): ProviderSocialAccount[] {
  const out: ProviderSocialAccount[] = [];
  let owned = 0;
  for (const item of list.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const owner = typeof a.profileId === 'string' ? a.profileId : (a.profileId as { _id?: unknown } | null | undefined)?._id;
    if (typeof owner === 'string') owned += 1;
    // Fail closed: only an account that names exactly this profile is the school's. A missing owner could be an
    // account another school connected at Zernio and has not recorded yet, so it is never taken.
    const platform = platformOf(a.platform), rawId = a._id ?? a.id, name = displayName(a.displayName ?? a.name ?? a.username);
    if (owner !== profileId || !platform || typeof rawId !== 'string' || !ID.test(rawId) || !name) continue;
    out.push({ providerAccountId: rawId, platform, displayName: name });
  }
  // An answer whose accounts carry no owner at all means the shape is wrong: unknown, never "no accounts".
  if (list.length > 0 && owned === 0) throw new SocialProviderError('UNKNOWN');
  return out;
}
const TZ = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

type ZernioPurpose = 'connect' | 'publish' | 'inbox' | 'ads' | 'ads-pause' | 'reviews' | 'review-reply';
/**
 * Zernio v1 over HTTPS. The endpoint paths and field names are the build-time assumptions listed in
 * SOCIAL_POSTING_INBOX_ADS.md §5. ZernioV2HttpSocialAdapter below moves calls to v2 piece by piece (ZERNIO_API_V2.md).
 */
export class ZernioHttpSocialAdapter implements ZernioSocialAdapter {
  readonly kind = 'ZERNIO' as const;
  constructor(protected readonly environment: () => Env = () => process.env,
    protected readonly send: typeof fetch = (...args) => fetch(...args)) {}

  ready(): boolean { return zernioConnectApproved(this.environment()); }
  publishReady(): boolean { return zernioPublishApproved(this.environment()); }
  inboxReady(): boolean { return zernioInboxApproved(this.environment()); }
  adsReady(): boolean { return zernioAdsApproved(this.environment()); }
  adsPauseReady(): boolean { return zernioAdsPauseReady(this.environment()); }
  reviewsReady(): boolean { return zernioConnectApproved(this.environment()); }
  reviewReplyReady(): boolean { return zernioReviewReplyApproved(this.environment()); }

  /** Assumed shape (GOOGLE_REVIEWS.md §4.4, to confirm): GET /inbox/reviews?accountId&limit&cursor, newest first. */
  async listReviews(providerAccountId: string): Promise<ProviderGoogleReview[]> {
    if (!this.reviewsReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(providerAccountId)) throw new SocialProviderError('REJECTED');
    const out: ProviderGoogleReview[] = [], seen = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < REVIEW_PAGES; page += 1) {
      const query = new URLSearchParams({ accountId: providerAccountId, limit: String(REVIEW_PAGE_SIZE), ...(cursor ? { cursor } : {}) });
      const answer = await this.call('GET', `/inbox/reviews?${query}`, undefined, 'reviews') as Record<string, unknown> | null;
      const list = Array.isArray(answer) ? answer : answer?.reviews ?? answer?.data;
      if (!Array.isArray(list)) throw new SocialProviderError('UNKNOWN');
      for (const item of list.slice(0, REVIEW_PAGE_SIZE)) {
        const review = parseZernioReview(item);
        if (review && !seen.has(review.providerReviewId)) { seen.add(review.providerReviewId); out.push(review); }
      }
      const next = Array.isArray(answer) ? undefined : answer?.nextCursor ?? (answer?.pagination as Record<string, unknown> | undefined)?.nextCursor;
      if (typeof next !== 'string' || !next || next.length > 512 || next === cursor || list.length === 0) break;
      cursor = next;
    }
    return out.slice(0, REVIEW_PAGES * REVIEW_PAGE_SIZE);
  }

  /** Assumed shape (GOOGLE_REVIEWS.md §4.4, to confirm): POST /inbox/reviews/{reviewId}/reply { accountId, message }; any 2xx is sent. */
  async replyToReview(input: ReplyToReviewInput): Promise<void> {
    if (!this.reviewReplyReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || !REVIEW_ID.test(input.providerReviewId) || !input.text.trim() || [...input.text].length > 4000) throw new SocialProviderError('REJECTED');
    await this.call('POST', `/inbox/reviews/${encodeURIComponent(input.providerReviewId)}/reply`,
      { accountId: input.providerAccountId, message: input.text }, 'review-reply', input.idempotencyKey);
  }

  /** Assumed shape (spec §5, to confirm): POST /ads/boost; answer { ad: { id|_id } }. Created PAUSED. */
  async createBoost(input: CreateBoostInput): Promise<{ providerAdId: string }> {
    if (!this.adsReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || !POST_ID.test(input.providerPostId) || !Number.isSafeInteger(input.budgetCents) || input.budgetCents < 100
      || !/^[A-Z]{3}$/.test(input.currency) || !/^\d{4}-\d{2}-\d{2}$/.test(input.startsOn) || !/^\d{4}-\d{2}-\d{2}$/.test(input.endsOn)
      || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(input.timezone)) throw new SocialProviderError('REJECTED');
    const answer = await this.call('POST', '/ads/boost', {
      accountId: input.providerAccountId, postId: input.providerPostId, status: 'PAUSED',
      budget: { type: 'lifetime', amount: input.budgetCents, currency: input.currency },
      schedule: { startDate: input.startsOn, endDate: input.endsOn, timezone: input.timezone },
      targeting: radiusTargeting(input.location),
    }, 'ads', input.idempotencyKey);
    const ad = ((answer as { ad?: unknown })?.ad ?? answer) as Record<string, unknown> | null;
    const id = ad && typeof ad === 'object' ? (ad.id ?? ad._id) : undefined;
    if (typeof id !== 'string' || !POST_ID.test(id)) throw new SocialProviderError('UNKNOWN');
    return { providerAdId: id };
  }

  /**
   * Assumed shape (SCHOOL_ADS_MARKETING.md §8.2, to confirm): POST /ads/create with platform googleads creates a Search
   * campaign, ad group, responsive search ad and keywords in one call; answer { ad: { id|_id } }. Created PAUSED, shown
   * within 5 miles of the school's street address.
   */
  async createGoogleSearchAd(input: CreateGoogleSearchAdInput): Promise<{ providerAdId: string }> {
    if (!this.adsReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || !Number.isSafeInteger(input.dailyBudgetCents) || input.dailyBudgetCents < 100
      || !/^[A-Z]{3}$/.test(input.currency) || !DAY.test(input.startsOn) || !DAY.test(input.endsOn) || !TZ.test(input.timezone)) throw new SocialProviderError('REJECTED');
    const answer = await this.call('POST', '/ads/create', {
      platform: 'googleads', accountId: input.providerAccountId, campaignType: 'SEARCH', status: 'PAUSED',
      budget: { type: 'daily', amount: input.dailyBudgetCents, currency: input.currency },
      schedule: { startDate: input.startsOn, endDate: input.endsOn, timezone: input.timezone },
      ad: { headlines: input.headlines, descriptions: input.descriptions, finalUrl: input.finalUrl }, keywords: input.keywords,
      targeting: radiusTargeting(input.location),
    }, 'ads', input.idempotencyKey);
    const ad = ((answer as { ad?: unknown })?.ad ?? answer) as Record<string, unknown> | null;
    const id = ad && typeof ad === 'object' ? (ad.id ?? ad._id) : undefined;
    if (typeof id !== 'string' || !POST_ID.test(id)) throw new SocialProviderError('UNKNOWN');
    return { providerAdId: id };
  }

  /** Assumed shape (spec §5, to confirm): POST /ads/{id}/status { status: ACTIVE | PAUSED }. */
  async setAdActive(input: { providerAdId: string; active: boolean; idempotencyKey: string }): Promise<void> {
    if (!(input.active ? this.adsReady() : this.adsPauseReady())) throw new SocialProviderError('NOT_ENABLED');
    if (!POST_ID.test(input.providerAdId)) throw new SocialProviderError('REJECTED');
    await this.call('POST', `/ads/${encodeURIComponent(input.providerAdId)}/status`, { status: input.active ? 'ACTIVE' : 'PAUSED' }, input.active ? 'ads' : 'ads-pause', input.idempotencyKey);
  }

  async sendReply(input: SendReplyInput): Promise<{ providerMessageId: string }> {
    if (!this.inboxReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || !POST_ID.test(input.providerConversationId)) throw new SocialProviderError('REJECTED');
    const path = input.kind === 'DM'
      ? `/inbox/conversations/${encodeURIComponent(input.providerConversationId)}/messages`
      : `/inbox/comments/${encodeURIComponent(input.providerConversationId)}/reply`;
    const answer = await this.call('POST', path, { accountId: input.providerAccountId, message: input.text }, 'inbox', input.idempotencyKey);
    const message = ((answer as { message?: unknown; comment?: unknown })?.message ?? (answer as { comment?: unknown })?.comment ?? answer) as Record<string, unknown> | null;
    const id = message && typeof message === 'object' ? (message.id ?? message._id ?? message.messageId) : undefined;
    if (typeof id !== 'string' || !POST_ID.test(id)) throw new SocialProviderError('UNKNOWN');
    return { providerMessageId: id };
  }

  async setCommentHidden(input: CommentHiddenInput): Promise<void> {
    if (!this.inboxReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || !POST_ID.test(input.providerCommentId)) throw new SocialProviderError('REJECTED');
    await this.call('POST', `/inbox/comments/${encodeURIComponent(input.providerCommentId)}/${input.hidden ? 'hide' : 'unhide'}`,
      { accountId: input.providerAccountId }, 'inbox', input.idempotencyKey);
  }

  async publishPost(input: PublishPostInput): Promise<{ providerPostId: string }> {
    if (!this.publishReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || (input.platform !== 'FACEBOOK' && input.platform !== 'GOOGLE_BUSINESS')) throw new SocialProviderError('REJECTED');
    let body: Record<string, unknown>;
    if (input.platform === 'GOOGLE_BUSINESS') {
      // 0455 assumed shape (spec §9, to confirm): a standard Google Business Profile update; the link is its "Learn more" button.
      if ([...input.text].length > GOOGLE_BUSINESS_POST_MAX_LENGTH) throw new SocialProviderError('REJECTED');
      body = { content: input.text, publishNow: true, platforms: [{ platform: 'googlebusiness', accountId: input.providerAccountId,
        ...(input.linkUrl ? { platformSpecificData: { callToAction: { type: 'LEARN_MORE', url: input.linkUrl } } } : {}) }] };
    } else {
      body = { content: input.linkUrl ? `${input.text}\n\n${input.linkUrl}` : input.text, publishNow: true,
        platforms: [{ platform: 'facebook', accountId: input.providerAccountId }] };
    }
    const answer = await this.call('POST', '/posts', body, 'publish', input.idempotencyKey);
    const post = ((answer as { post?: unknown })?.post ?? answer) as Record<string, unknown> | null;
    const id = post && typeof post === 'object' ? (post._id ?? post.id) : undefined;
    if (typeof id !== 'string' || !POST_ID.test(id)) throw new SocialProviderError('UNKNOWN');
    return { providerPostId: id };
  }

  async findOrCreateProfile(name: string): Promise<string> {
    const listed = await this.call('GET', '/profiles');
    const profiles = Array.isArray(listed) ? listed : Array.isArray((listed as { profiles?: unknown })?.profiles) ? (listed as { profiles: unknown[] }).profiles : null;
    if (!profiles) throw new SocialProviderError('UNKNOWN');
    const matches = profiles.filter(p => p && typeof p === 'object' && (p as Record<string, unknown>).name === name);
    if (matches.length > 1) throw new SocialProviderError('UNKNOWN');
    const existing = matches[0] as Record<string, unknown> | undefined;
    const id = (value: unknown) => {
      const raw = value && typeof value === 'object' ? ((value as Record<string, unknown>)._id ?? (value as Record<string, unknown>).id) : undefined;
      if (typeof raw !== 'string' || !ID.test(raw)) throw new SocialProviderError('UNKNOWN');
      return raw;
    };
    if (existing) return id(existing);
    const created = await this.call('POST', '/profiles', { name, description: 'HON OS school profile' });
    return id((created as { profile?: unknown })?.profile ?? created);
  }

  async connectUrl(input: { profileId: string; platform: SocialAccountPlatform; redirectUrl: string; state: string }): Promise<string> {
    const query = new URLSearchParams({ profileId: input.profileId, redirect_url: input.redirectUrl, state: input.state });
    const answer = await this.call('GET', `/connect/${ZERNIO_PLATFORM[input.platform]}?${query}`);
    const url = (answer as { authUrl?: unknown })?.authUrl;
    if (typeof url !== 'string' || !allowedConnectUrl(url)) throw new SocialProviderError('UNKNOWN');
    return url;
  }

  async listAccounts(profileId: string): Promise<ProviderSocialAccount[]> {
    const answer = await this.call('GET', `/accounts?${new URLSearchParams({ profileId })}`);
    const list = Array.isArray(answer) ? answer : (answer as { accounts?: unknown })?.accounts;
    if (!Array.isArray(list)) throw new SocialProviderError('UNKNOWN');
    return ownedAccounts(list, profileId);
  }


  async removeAccount(providerAccountId: string): Promise<void> {
    if (!ID.test(providerAccountId)) throw new SocialProviderError('UNKNOWN');
    await this.call('DELETE', `/accounts/${providerAccountId}`);
  }

  protected call(method: HttpMethod, path: string, body?: unknown, purpose: ZernioPurpose = 'connect', idempotencyKey?: string): Promise<unknown> {
    return this.request(API, method, path, body, purpose, idempotencyKey);
  }

  /** One HTTPS call to `base` + `path`. Every failure is a SocialProviderError; provider bodies, headers and the key never leave. */
  protected async request(base: string, method: HttpMethod, path: string, body?: unknown, purpose: ZernioPurpose = 'connect', idempotencyKey?: string): Promise<unknown> {
    const env = this.environment(), key = env.ZERNIO_API_KEY;
    const ready = { connect: () => this.ready(), publish: () => this.publishReady(), inbox: () => this.inboxReady(), ads: () => this.adsReady(),
      'ads-pause': () => this.adsPauseReady(), reviews: () => this.reviewsReady(), 'review-reply': () => this.reviewReplyReady() }[purpose];
    if (!ready() || !key) throw new SocialProviderError('NOT_ENABLED');
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 8000);
    try {
      const response = await this.send(base + path, { method, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: abort.signal,
        headers: { Accept: 'application/json', Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (response.status < 200 || response.status > 299) {
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403) throw new SocialProviderError('REJECTED');
        if (response.status === 429) throw new SocialProviderError('RATE_LIMITED');
        if (purpose !== 'connect' && purpose !== 'reviews' && response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 409) throw new SocialProviderError('REJECTED');
        // A 5xx on a write may still have happened: the caller treats it as unknown, never as "nothing happened".
        throw new SocialProviderError(method === 'GET' ? 'UNAVAILABLE' : 'UNKNOWN');
      }
      if (response.status === 204) return null;
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel(); throw new SocialProviderError('UNKNOWN'); }
      const reader = response.body?.getReader();
      if (!reader) throw new SocialProviderError('UNKNOWN');
      const chunks: Uint8Array[] = []; let length = 0;
      try {
        while (true) {
          const { value, done } = await reader.read(); if (done) break;
          length += value.byteLength;
          if (length > 262_144) { await reader.cancel(); throw new SocialProviderError('UNKNOWN'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch (error) {
      if (error instanceof SocialProviderError) throw error;
      throw new SocialProviderError('UNKNOWN'); // Never pass on provider bodies, headers, the key or raw errors.
    } finally { clearTimeout(timer); }
  }
}

/** True only when HON_ZERNIO_API_V1 is exactly 'true': the rollback that puts every Zernio call back on v1 without a deploy. */
export function zernioUsesApiV1(env: Env): boolean {
  return env.HON_ZERNIO_API_V1 === 'true';
}

/**
 * ZERNIO_API_V2.md P1 + P2: profiles, Facebook / Instagram / Google Business connect, account list and removal,
 * publishing and Google reviews on https://api.zernio.com/v2. Every other call still goes to v1 until its piece moves. Same switches, same failure
 * mapping and the same transport rules as v1.
 */
export class ZernioV2HttpSocialAdapter extends ZernioHttpSocialAdapter {
  private v2(method: HttpMethod, path: string, body?: unknown, purpose: ZernioPurpose = 'connect', idempotencyKey?: string): Promise<unknown> {
    return this.request(API_V2, method, path, body, purpose, idempotencyKey);
  }

  override async findOrCreateProfile(name: string): Promise<string> {
    const listed = await this.v2('GET', `/profiles?${new URLSearchParams({ name, limit: '100', includeOverLimit: 'true' })}`) as { data?: unknown } | null;
    const profiles = listed?.data;
    if (!Array.isArray(profiles)) throw new SocialProviderError('UNKNOWN');
    // The name filter is Zernio's; HON still takes only an exact match, and two of them are never guessed between.
    const matches = profiles.filter(p => p && typeof p === 'object' && (p as Record<string, unknown>).name === name);
    if (matches.length > 1) throw new SocialProviderError('UNKNOWN');
    const id = (value: unknown) => {
      const raw = value && typeof value === 'object' ? (value as Record<string, unknown>).id : undefined;
      if (typeof raw !== 'string' || !ID.test(raw)) throw new SocialProviderError('UNKNOWN');
      return raw;
    };
    if (matches[0]) return id(matches[0]);
    // The key comes from the name, so a retry after an unknown answer finds the same create instead of making a second profile.
    const key = 'hon-profile-' + createHash('sha256').update(name, 'utf8').digest('hex');
    return id(await this.v2('POST', '/profiles', { name, description: 'HON OS school profile' }, 'connect', key));
  }

  override async connectUrl(input: { profileId: string; platform: SocialAccountPlatform; redirectUrl: string; state: string }): Promise<string> {
    // Google Ads connects with a different v2 shape (ads access, ad account ids); it moves with the ads piece (P5).
    if (input.platform === 'GOOGLE_ADS') return super.connectUrl(input);
    // v2 has no state field: HON's single-use state rides on the return address, which Zernio keeps and adds its own values to.
    const back = new URL(input.redirectUrl);
    back.searchParams.set('state', input.state);
    const answer = await this.v2('POST', '/connections', { platform: ZERNIO_PLATFORM[input.platform], profileId: input.profileId,
      redirectUrl: back.toString(), hostedSelection: true });
    const url = (answer as { authUrl?: unknown } | null)?.authUrl;
    if (typeof url !== 'string' || !allowedConnectUrl(url)) throw new SocialProviderError('UNKNOWN');
    return url;
  }

  override async listAccounts(profileId: string): Promise<ProviderSocialAccount[]> {
    // v2 lists disconnected and parked accounts too unless asked; HON records only accounts Zernio can still post with.
    const answer = await this.v2('GET', `/accounts?${new URLSearchParams({ profileId, status: 'connected', limit: '100' })}`) as { data?: unknown } | null;
    if (!Array.isArray(answer?.data)) throw new SocialProviderError('UNKNOWN');
    const owned = ownedAccounts(answer.data, profileId);
    const usable = new Set(answer.data.filter(a => a && typeof a === 'object' && (a as Record<string, unknown>).status === 'connected')
      .map(a => (a as Record<string, unknown>).id));
    return owned.filter(a => usable.has(a.providerAccountId));
  }

  override async removeAccount(providerAccountId: string): Promise<void> {
    if (!ID.test(providerAccountId)) throw new SocialProviderError('UNKNOWN');
    // v2 answers 202 with a disconnect job; like v1's 2xx it counts as removed, and the job finishes at Zernio. A fresh key
    // per attempt: a fixed one would replay an old 202 after a reconnect and disconnect nothing. HON attempts removal once.
    await this.v2('DELETE', `/accounts/${providerAccountId}`, undefined, 'connect', `hon-account-remove-${randomUUID()}`);
  }

  /**
   * P2: one Google Business account's reviews from GET /v2/reviews, newest first, at most 200 (4 pages of 50). HON keeps
   * recording v2 `name`, "the id v1 answers", so reviews already stored from v1 are matched, never duplicated.
   */
  override async listReviews(providerAccountId: string): Promise<ProviderGoogleReview[]> {
    if (!this.reviewsReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(providerAccountId)) throw new SocialProviderError('REJECTED');
    const out: ProviderGoogleReview[] = [], seen = new Set<string>();
    for (const item of await this.reviewPages(providerAccountId, 'reviews')) {
      const review = parseZernioV2Review(item, providerAccountId);
      if (review && !seen.has(review.providerReviewId)) { seen.add(review.providerReviewId); out.push(review); }
    }
    return out.slice(0, REVIEW_PAGES * REVIEW_PAGE_SIZE);
  }

  /**
   * P2: v2 replies address the review by its v2 id ({accountId}:{reviewId}), while HON stores the v1 id (v2 `name`). The
   * reply first finds that review among the account's newest 200; until the POST is made nothing is sent, so a failed or
   * empty lookup is REJECTED (the reply reads FAILED and can be tried again). The POST then goes once.
   */
  override async replyToReview(input: ReplyToReviewInput): Promise<void> {
    if (!this.reviewReplyReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || !REVIEW_ID.test(input.providerReviewId) || !input.text.trim() || [...input.text].length > 4000) throw new SocialProviderError('REJECTED');
    let target: string | undefined;
    try {
      for (const item of await this.reviewPages(input.providerAccountId, 'review-reply')) {
        const r = item && typeof item === 'object' ? item as Record<string, unknown> : null;
        if (r && r.name === input.providerReviewId && r.accountId === input.providerAccountId && typeof r.id === 'string' && V2_REVIEW_ID.test(r.id)) { target = r.id; break; }
      }
    } catch (error) {
      if (error instanceof SocialProviderError && (error.failure === 'RATE_LIMITED' || error.failure === 'NOT_ENABLED')) throw error;
      throw new SocialProviderError('REJECTED');
    }
    if (!target) throw new SocialProviderError('REJECTED');
    await this.v2('POST', `/reviews/${encodeURIComponent(target)}/replies`, { text: input.text }, 'review-reply', input.idempotencyKey);
  }

  /** Up to 4 pages of 50 raw v2 reviews for one Google Business account, by cursor. An answer with no list is UNKNOWN. */
  private async reviewPages(providerAccountId: string, purpose: 'reviews' | 'review-reply'): Promise<unknown[]> {
    const items: unknown[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < REVIEW_PAGES; page += 1) {
      const query = new URLSearchParams({ accountId: providerAccountId, platform: 'googlebusiness', limit: String(REVIEW_PAGE_SIZE), ...(cursor ? { cursor } : {}) });
      const answer = await this.v2('GET', `/reviews?${query}`, undefined, purpose) as { data?: unknown; pagination?: { nextCursor?: unknown } } | null;
      const list = answer?.data;
      if (!Array.isArray(list)) throw new SocialProviderError('UNKNOWN');
      items.push(...list.slice(0, REVIEW_PAGE_SIZE));
      const next = answer?.pagination?.nextCursor;
      if (typeof next !== 'string' || !next || next.length > 512 || next === cursor || list.length === 0) break;
      cursor = next;
    }
    return items;
  }

  override async publishPost(input: PublishPostInput): Promise<{ providerPostId: string }> {
    if (!this.publishReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || (input.platform !== 'FACEBOOK' && input.platform !== 'GOOGLE_BUSINESS')) throw new SocialProviderError('REJECTED');
    let body: Record<string, unknown>;
    if (input.platform === 'GOOGLE_BUSINESS') {
      if ([...input.text].length > GOOGLE_BUSINESS_POST_MAX_LENGTH) throw new SocialProviderError('REJECTED');
      body = { content: input.text, publishNow: true, platforms: [{ platform: 'googlebusiness', accountId: input.providerAccountId,
        ...(input.linkUrl ? { platformOptions: { callToAction: { type: 'LEARN_MORE', url: input.linkUrl } } } : {}) }] };
    } else {
      body = { content: input.linkUrl ? `${input.text}\n\n${input.linkUrl}` : input.text, publishNow: true,
        platforms: [{ platform: 'facebook', accountId: input.providerAccountId }] };
    }
    const answer = await this.v2('POST', '/posts', body, 'publish', input.idempotencyKey) as Record<string, unknown> | null;
    const id = answer && typeof answer === 'object' ? answer.id : undefined;
    if (typeof id !== 'string' || !POST_ID.test(id)) throw new SocialProviderError('UNKNOWN');
    return { providerPostId: id };
  }

  /**
   * P3. A DM reply is POST /messages on the conversation id HON stored (v2 takes Zernio's id or the platform's).
   * A comment reply needs the v2 comment id, built from the platform post id; a comment with no stored post id
   * (sent before 0786) stays on v1. Zernio answers the platform message id, which HON keeps as the provider id.
   */
  override async sendReply(input: SendReplyInput): Promise<{ providerMessageId: string }> {
    if (!this.inboxReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || !POST_ID.test(input.providerConversationId)) throw new SocialProviderError('REJECTED');
    let answer: Record<string, unknown> | null;
    if (input.kind === 'DM') {
      answer = await this.v2('POST', '/messages', { conversationId: input.providerConversationId, message: input.text }, 'inbox', input.idempotencyKey) as Record<string, unknown> | null;
    } else {
      if (!input.providerPostId) return super.sendReply(input);
      const comment = await this.commentId(input.providerAccountId, input.providerPostId, input.providerConversationId);
      answer = await this.v2('POST', `/comments/${encodeURIComponent(comment)}/replies`, { text: input.text }, 'inbox', input.idempotencyKey) as Record<string, unknown> | null;
    }
    const ids = answer && typeof answer === 'object' ? answer.messageIds : undefined;
    const raw = answer && typeof answer === 'object'
      ? (input.kind === 'DM' ? (answer.messageId ?? (Array.isArray(ids) ? ids[0] : undefined)) : (answer.platformCommentId ?? answer.id))
      : undefined;
    // A platform id longer than HON stores (an Instagram message id) is kept as its hash, as the v2 webhook keeps it.
    const id = zernioStoredId(raw);
    if (!id) throw new SocialProviderError('UNKNOWN');
    return { providerMessageId: id };
  }

  override async setCommentHidden(input: CommentHiddenInput): Promise<void> {
    if (!this.inboxReady()) throw new SocialProviderError('NOT_ENABLED');
    if (!ID.test(input.providerAccountId) || !POST_ID.test(input.providerCommentId)) throw new SocialProviderError('REJECTED');
    if (!input.providerPostId) return super.setCommentHidden(input);
    const comment = await this.commentId(input.providerAccountId, input.providerPostId, input.providerCommentId);
    await this.v2('PATCH', `/comments/${encodeURIComponent(comment)}`, { hidden: input.hidden }, 'inbox');
  }

  /**
   * The v2 comment id `{accountId}:{platformPostId}:{platformCommentId}`, each part URL-encoded. HON may hold Zernio's
   * post id (v1 webhooks) or the platform's; one comment listing answers the platform's in meta.postId. Nothing has
   * been sent yet, so a failed lookup is REJECTED (FAILED, safe to try again), except a rate limit or a switched-off inbox.
   */
  private async commentId(accountId: string, postId: string, commentId: string): Promise<string> {
    if (!POST_ID.test(postId)) throw new SocialProviderError('REJECTED');
    let platformPostId: unknown;
    try {
      const listed = await this.v2('GET', `/comments?${new URLSearchParams({ accountId, postId, limit: '1' })}`, undefined, 'inbox') as { meta?: { postId?: unknown } } | null;
      platformPostId = listed?.meta?.postId;
    } catch (error) {
      if (error instanceof SocialProviderError && (error.failure === 'RATE_LIMITED' || error.failure === 'NOT_ENABLED')) throw error;
      throw new SocialProviderError('REJECTED');
    }
    if (typeof platformPostId !== 'string' || !POST_ID.test(platformPostId)) throw new SocialProviderError('REJECTED');
    return [accountId, platformPostId, commentId].map(encodeURIComponent).join(':');
  }
}

/**
 * Deterministic stand-in for tests and local fixtures. Connecting a platform on a profile "connects" one synthetic
 * account whose id is derived from the profile, so the same school always gets the same account back. The consent URL
 * goes straight to HON's own return page with the state.
 */
export class FakeZernioSocialAdapter implements ZernioSocialAdapter {
  readonly kind = 'FAKE' as const;
  readonly profiles = new Map<string, string>();
  readonly connected = new Map<string, ProviderSocialAccount[]>();
  readonly removed: string[] = [];
  /** Test hooks: make the next call of a method fail. */
  failNext: Partial<Record<'findOrCreateProfile' | 'connectUrl' | 'listAccounts' | 'removeAccount' | 'publishPost' | 'sendReply' | 'setCommentHidden' | 'createBoost' | 'createGoogleSearchAd' | 'setAdActive' | 'listReviews' | 'replyToReview', SocialProviderFailure>> = {};
  /** 0734: reviews a test puts on an account, newest first, and every review reply the fake accepted. */
  readonly reviews = new Map<string, ProviderGoogleReview[]>();
  readonly reviewReplies: ReplyToReviewInput[] = [];
  /** Every reply and comment action the fake accepted, in order. */
  readonly replies: (SendReplyInput & { providerMessageId: string })[] = [];
  readonly commentActions: { providerCommentId: string; hidden: boolean; idempotencyKey: string; providerPostId: string | null }[] = [];
  /** Every boost the fake created (always paused) and every turn-on or pause it carried out. */
  readonly boosts: (CreateBoostInput & { providerAdId: string })[] = [];
  readonly adStatusChanges: { providerAdId: string; active: boolean; idempotencyKey: string }[] = [];
  /** Every Google Search ad the fake created (always paused). */
  readonly googleAds: (CreateGoogleSearchAdInput & { providerAdId: string })[] = [];
  /** Every publish the fake accepted, in order (HON's target id -> the fake post id). */
  readonly published: { idempotencyKey: string; providerAccountId: string; text: string; linkUrl: string | null; providerPostId: string }[] = [];
  /** Extra accounts a test wants a profile to report (for example an account another school holds). */
  extra = new Map<string, ProviderSocialAccount[]>();
  constructor(private readonly environment: () => Env = () => process.env) {}

  ready(): boolean { return zernioFakeEnabled(this.environment()); }

  private check(method: keyof FakeZernioSocialAdapter['failNext']): void {
    if (!this.ready()) throw new SocialProviderError('NOT_ENABLED');
    const failure = this.failNext[method];
    if (failure) { delete this.failNext[method]; throw new SocialProviderError(failure); }
  }
  async findOrCreateProfile(name: string): Promise<string> {
    this.check('findOrCreateProfile');
    let id = this.profiles.get(name);
    if (!id) { id = 'fakeprofile_' + createHash('sha256').update(name).digest('hex').slice(0, 24); this.profiles.set(name, id); }
    return id;
  }
  async connectUrl(input: { profileId: string; platform: SocialAccountPlatform; redirectUrl: string; state: string }): Promise<string> {
    this.check('connectUrl');
    const suffix = createHash('sha256').update(input.profileId + ':' + input.platform).digest('hex').slice(0, 20);
    const account: ProviderSocialAccount = { providerAccountId: ({ FACEBOOK: 'fbpage_', INSTAGRAM: 'igbiz_', GOOGLE_ADS: 'gads_', GOOGLE_BUSINESS: 'gbp_' })[input.platform] + suffix, platform: input.platform,
      displayName: ({ FACEBOOK: 'Synthetic Dojo Page', INSTAGRAM: 'synthetic.dojo', GOOGLE_ADS: 'Synthetic Dojo Google Ads', GOOGLE_BUSINESS: 'Synthetic Dojo (Google)' })[input.platform] };
    const list = (this.connected.get(input.profileId) ?? []).filter(a => a.providerAccountId !== account.providerAccountId);
    this.connected.set(input.profileId, [...list, account]);
    return `${input.redirectUrl}?${new URLSearchParams({ state: input.state, connected: input.platform.toLowerCase() })}`;
  }
  async listAccounts(profileId: string): Promise<ProviderSocialAccount[]> {
    this.check('listAccounts');
    return [...(this.connected.get(profileId) ?? []), ...(this.extra.get(profileId) ?? [])];
  }
  publishReady(): boolean { return this.ready(); }
  inboxReady(): boolean { return this.ready(); }
  adsReady(): boolean { return this.ready(); }
  adsPauseReady(): boolean { return this.ready(); }
  reviewsReady(): boolean { return this.ready(); }
  reviewReplyReady(): boolean { return this.ready(); }
  async listReviews(providerAccountId: string): Promise<ProviderGoogleReview[]> {
    this.check('listReviews');
    return (this.reviews.get(providerAccountId) ?? []).slice(0, REVIEW_PAGES * REVIEW_PAGE_SIZE).map(r => ({ ...r }));
  }
  async replyToReview(input: ReplyToReviewInput): Promise<void> {
    this.check('replyToReview');
    if (this.reviewReplies.some(r => r.idempotencyKey === input.idempotencyKey)) return;
    this.reviewReplies.push({ ...input });
    const list = this.reviews.get(input.providerAccountId) ?? [];
    this.reviews.set(input.providerAccountId, list.map(r => r.providerReviewId === input.providerReviewId
      ? { ...r, replyText: input.text, replyAt: new Date().toISOString() } : r));
  }
  async createBoost(input: CreateBoostInput): Promise<{ providerAdId: string }> {
    this.check('createBoost');
    const prior = this.boosts.find(b => b.idempotencyKey === input.idempotencyKey);
    if (prior) return { providerAdId: prior.providerAdId };
    const providerAdId = 'fakead_' + createHash('sha256').update(input.idempotencyKey).digest('hex').slice(0, 24);
    this.boosts.push({ ...input, providerAdId });
    return { providerAdId };
  }
  async createGoogleSearchAd(input: CreateGoogleSearchAdInput): Promise<{ providerAdId: string }> {
    this.check('createGoogleSearchAd');
    const prior = this.googleAds.find(g => g.idempotencyKey === input.idempotencyKey);
    if (prior) return { providerAdId: prior.providerAdId };
    const providerAdId = 'fakegad_' + createHash('sha256').update(input.idempotencyKey).digest('hex').slice(0, 24);
    this.googleAds.push({ ...input, providerAdId });
    return { providerAdId };
  }
  async setAdActive(input: { providerAdId: string; active: boolean; idempotencyKey: string }): Promise<void> {
    this.check('setAdActive');
    this.adStatusChanges.push({ ...input });
  }
  async sendReply(input: SendReplyInput): Promise<{ providerMessageId: string }> {
    this.check('sendReply');
    const prior = this.replies.find(r => r.idempotencyKey === input.idempotencyKey);
    if (prior) return { providerMessageId: prior.providerMessageId };
    const providerMessageId = 'fakemsg_' + createHash('sha256').update(input.idempotencyKey).digest('hex').slice(0, 24);
    this.replies.push({ ...input, providerMessageId });
    return { providerMessageId };
  }
  async setCommentHidden(input: CommentHiddenInput): Promise<void> {
    this.check('setCommentHidden');
    this.commentActions.push({ providerCommentId: input.providerCommentId, hidden: input.hidden, idempotencyKey: input.idempotencyKey, providerPostId: input.providerPostId ?? null });
  }
  async publishPost(input: PublishPostInput): Promise<{ providerPostId: string }> {
    this.check('publishPost');
    if ((input.platform !== 'FACEBOOK' && input.platform !== 'GOOGLE_BUSINESS')
      || (input.platform === 'GOOGLE_BUSINESS' && [...input.text].length > GOOGLE_BUSINESS_POST_MAX_LENGTH)) throw new SocialProviderError('REJECTED');
    // Same key, same post: a fake retry never makes a second post (HON itself never retries).
    const prior = this.published.find(p => p.idempotencyKey === input.idempotencyKey);
    if (prior) return { providerPostId: prior.providerPostId };
    const providerPostId = 'fakepost_' + createHash('sha256').update(input.idempotencyKey).digest('hex').slice(0, 24);
    this.published.push({ idempotencyKey: input.idempotencyKey, providerAccountId: input.providerAccountId, text: input.text, linkUrl: input.linkUrl, providerPostId });
    return { providerPostId };
  }
  async removeAccount(providerAccountId: string): Promise<void> {
    this.check('removeAccount');
    this.removed.push(providerAccountId);
    for (const [profile, list] of this.connected) this.connected.set(profile, list.filter(a => a.providerAccountId !== providerAccountId));
  }
}

/** Chooses the real adapter when any piece is approved, else the fake when allowed, else the real adapter for pausing only when a key is set, else none. */
export function zernioSocialAdapterFactory(env: Env = process.env): ZernioSocialAdapter {
  const Real = zernioUsesApiV1(env) ? ZernioHttpSocialAdapter : ZernioV2HttpSocialAdapter;
  if (zernioConnectApproved(env) || zernioPublishApproved(env) || zernioInboxApproved(env) || zernioAdsApproved(env) || zernioReviewReplyApproved(env)) return new Real();
  if (zernioFakeEnabled(env)) return new FakeZernioSocialAdapter();
  // A key with every switch off still lets a person pause an ad already running at Meta; nothing else is ready.
  if (zernioAdsPauseReady(env)) return new Real(() => env);
  return { kind: 'NONE', ready: () => false, publishReady: () => false, inboxReady: () => false, adsReady: () => false, adsPauseReady: () => false,
    reviewsReady: () => false, reviewReplyReady: () => false,
    listReviews: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    replyToReview: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    createBoost: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    createGoogleSearchAd: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    setAdActive: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    sendReply: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    setCommentHidden: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    publishPost: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    findOrCreateProfile: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    connectUrl: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    listAccounts: () => Promise.reject(new SocialProviderError('NOT_ENABLED')),
    removeAccount: () => Promise.reject(new SocialProviderError('NOT_ENABLED')) };
}

/** 0677: the Zernio adapter HQ uses to connect HON's own ad accounts. */
export const HQ_ZERNIO_ADAPTER = Symbol('HQ_ZERNIO_ADAPTER');
/** HQ connecting needs a well-formed key and its own switch; the school switch never turns HQ on, nor HQ the schools. */
export function hqZernioConnectApproved(env: Env): boolean {
  return KEY.test(env.ZERNIO_API_KEY ?? '') && env.HON_HQ_ZERNIO_CONNECT_APPROVED === 'true';
}
/**
 * The environment the HQ adapter sees: the key, the fake and deployment markers, and HQ's own switch in the connect slot.
 * The publish, inbox and ads switches are never passed, so the HQ adapter cannot publish, reply or spend.
 */
export function hqZernioEnvironment(env: Env): Env {
  return { ZERNIO_API_KEY: env.ZERNIO_API_KEY, HON_ZERNIO_CONNECT_APPROVED: hqZernioConnectApproved(env) ? 'true' : undefined,
    HON_ZERNIO_FAKE_PROVIDER: env.HON_ZERNIO_FAKE_PROVIDER, HON_DEPLOYMENT_ENVIRONMENT: env.HON_DEPLOYMENT_ENVIRONMENT, NODE_ENV: env.NODE_ENV };
}
/** The only Zernio operations HQ can reach: profile, consent URL, account list and removal. No publish, reply or ad call. */
export type HqZernioConnector = Pick<ZernioSocialAdapter, 'kind' | 'ready' | 'findOrCreateProfile' | 'connectUrl' | 'listAccounts' | 'removeAccount'>;
export function hqZernioConnector(adapter: ZernioSocialAdapter): HqZernioConnector {
  return { kind: adapter.kind, ready: () => adapter.ready(), findOrCreateProfile: name => adapter.findOrCreateProfile(name),
    connectUrl: input => adapter.connectUrl(input), listAccounts: id => adapter.listAccounts(id), removeAccount: id => adapter.removeAccount(id) };
}
export function hqZernioAdapterFactory(env: Env = process.env): HqZernioConnector {
  const view = () => hqZernioEnvironment(env);
  if (hqZernioConnectApproved(env)) return hqZernioConnector(zernioUsesApiV1(env) ? new ZernioHttpSocialAdapter(view) : new ZernioV2HttpSocialAdapter(view));
  if (zernioFakeEnabled(env)) return hqZernioConnector(new FakeZernioSocialAdapter(view));
  const off = () => Promise.reject(new SocialProviderError('NOT_ENABLED'));
  return { kind: 'NONE', ready: () => false, findOrCreateProfile: off, connectUrl: off, listAccounts: off, removeAccount: off };
}
