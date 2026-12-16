import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

type Env = Record<string, string | undefined>;
const ID = /^[0-9A-Za-z_-]{1,64}$/;
const EVENT_ID = /^[0-9A-Za-z_:.-]{1,128}$/;
const KEY = /^[0-9A-Za-z_.-]{1,64}$/;
export const ZERNIO_LEAD_PATH = '/v1/communications/webhooks/zernio';

export class ZernioWebhookError extends Error {
  constructor(readonly reason: 'NOT_CONFIGURED' | 'SIGNATURE_INVALID' | 'MALFORMED') { super(reason); }
}

export interface ZernioLeadEvent {
  eventId: string;
  leadgenId: string;
  accountId: string;
  formId: string;
  /** Answer key -> answer text. Only string answers (multiple choice joined), bounded; nothing else from the payload. */
  fields: Record<string, string>;
  ad: { adId?: string; adsetId?: string; campaignId?: string; isOrganic?: boolean };
}

/** The v1 webhook secret (X-Zernio-Signature): at least 32 characters. */
function v1Secret(env: Env): string | null {
  const secret = env.ZERNIO_WEBHOOK_SECRET?.trim() ?? '';
  return secret.length >= 32 ? secret : null;
}
/**
 * ZERNIO_API_V2.md P4: the v2 webhook secret (Standard Webhooks), `whsec_` and 24 to 64 base64 bytes, set in
 * ZERNIO_WEBHOOK_V2_SECRET. Returns the signing key, or null when it is unset or not in that form.
 */
export function zernioV2WebhookKey(env: Env): Buffer | null {
  const match = /^whsec_([A-Za-z0-9+/]{32,88}={0,2})$/.exec(env.ZERNIO_WEBHOOK_V2_SECRET?.trim() ?? '');
  if (!match) return null;
  const key = Buffer.from(match[1]!, 'base64');
  return key.length >= 24 && key.length <= 64 ? key : null;
}
/** A Zernio webhook can be verified: the v1 secret, the v2 secret, or both while moving from one to the other. */
function webhookSecretSet(env: Env): boolean {
  return v1Secret(env) !== null || zernioV2WebhookKey(env) !== null;
}

/** INACTIVE unless a Zernio webhook secret (v1 or v2) is set AND HON_ZERNIO_LEAD_INTAKE_APPROVED is exactly 'true'. */
export function zernioLeadIntakeReady(env: Env): boolean {
  return webhookSecretSet(env) && env.HON_ZERNIO_LEAD_INTAKE_APPROVED === 'true';
}

const POST_ID = /^[0-9A-Za-z_:.-]{1,128}$/;
const API_KEY = /^(?:sk_|zrk_)[a-fA-F0-9]{64}$/;

/** 0348 post and account receipts. */
export interface ZernioSocialEvent {
  eventId: string;
  eventType: 'post.published' | 'post.failed' | 'account.disconnected';
  platform: 'FACEBOOK' | 'INSTAGRAM' | 'GOOGLE_BUSINESS';
  providerAccountId: string;
  /** The Zernio post id HON recorded when it published; null for account.disconnected. */
  providerPostId: string | null;
}
/** 0435 inbound messages and comments. Text only; attachments, Meta user ids and other payload fields are dropped. */
export interface ZernioInboxEvent {
  eventId: string;
  eventType: 'message.received' | 'comment.received';
  platform: 'FACEBOOK' | 'INSTAGRAM';
  providerAccountId: string;
  /** The DM conversation id, or the top-level comment id for a comment. */
  providerConversationId: string;
  providerMessageId: string;
  /** The post commented on; null for a DM. */
  providerPostId: string | null;
  participantName: string;
  text: string;
  occurredAt: string;
}
export type ZernioWebhookDelivery = { kind: 'LEAD'; lead: ZernioLeadEvent } | { kind: 'SOCIAL'; event: ZernioSocialEvent } | { kind: 'INBOX'; event: ZernioInboxEvent } | null;

/**
 * 0348: post and account receipts are taken only when a Zernio webhook secret (v1 or v2) is set AND
 * publishing is approved (HON_ZERNIO_PUBLISH_APPROVED=true with a Zernio key), or the fake provider runs outside
 * production and staging.
 */
export function zernioSocialEventsReady(env: Env): boolean {
  if (!webhookSecretSet(env)) return false;
  if (API_KEY.test(env.ZERNIO_API_KEY ?? '') && env.HON_ZERNIO_PUBLISH_APPROVED === 'true') return true;
  const deployment = env.HON_DEPLOYMENT_ENVIRONMENT;
  return env.HON_ZERNIO_FAKE_PROVIDER === '1' && deployment !== 'production' && deployment !== 'staging'
    && !(deployment === undefined && env.NODE_ENV === 'production');
}

/**
 * 0435: inbound messages and comments are taken only when a Zernio webhook secret (v1 or v2) is set AND the
 * inbox is approved (HON_ZERNIO_INBOX_APPROVED=true with a Zernio key), or the fake provider runs outside production.
 */
export function zernioInboxEventsReady(env: Env): boolean {
  if (!webhookSecretSet(env)) return false;
  if (API_KEY.test(env.ZERNIO_API_KEY ?? '') && env.HON_ZERNIO_INBOX_APPROVED === 'true') return true;
  const deployment = env.HON_DEPLOYMENT_ENVIRONMENT;
  return env.HON_ZERNIO_FAKE_PROVIDER === '1' && deployment !== 'production' && deployment !== 'staging'
    && !(deployment === undefined && env.NODE_ENV === 'production');
}

/**
 * Zernio webhook signature: X-Zernio-Signature is the lowercase hex HMAC-SHA256 of the raw body with the secret HON
 * set on the webhook endpoint. Only `lead.received` for a Facebook account is a lead; every other event, and Zernio's
 * own test deliveries, are acknowledged and ignored. Redeliveries carry the same event id and are deduplicated in the
 * database by event id and Meta lead id.
 */
export class ZernioLeadWebhookVerifier {
  constructor(private readonly environment: () => Env = () => process.env, private readonly now: () => number = () => Date.now()) {}

  verify(rawBody: Buffer, signature: string | undefined): ZernioLeadEvent | null {
    const env = this.environment();
    if (!zernioLeadIntakeReady(env) || !v1Secret(env)) throw new ZernioWebhookError('NOT_CONFIGURED');
    return this.lead(this.envelope(env, rawBody, signature));
  }

  /**
   * One signed delivery to the shared endpoint. Refused as NOT_CONFIGURED when neither lead intake nor post receipts
   * are turned on, and a lead while lead intake is off (as before 0348). A post or account event while post receipts
   * are off, and every other event or test delivery, is acknowledged and ignored.
   */
  receive(rawBody: Buffer, signature: string | undefined, standard?: StandardWebhookHeaders): ZernioWebhookDelivery {
    const env = this.environment();
    const leads = zernioLeadIntakeReady(env), social = zernioSocialEventsReady(env), inbox = zernioInboxEventsReady(env);
    if (!leads && !social && !inbox) throw new ZernioWebhookError('NOT_CONFIGURED');
    // P4: a delivery with Standard Webhooks headers is a v2 webhook, checked only with the v2 secret.
    if (standard && (standard.id !== undefined || standard.timestamp !== undefined || standard.signature !== undefined)) {
      const key = zernioV2WebhookKey(env);
      if (!key) throw new ZernioWebhookError('NOT_CONFIGURED');
      return receiveV2(standardEnvelope(key, rawBody, standard, this.now()), leads, social, inbox);
    }
    if (!v1Secret(env)) throw new ZernioWebhookError('NOT_CONFIGURED');
    const body = this.envelope(env, rawBody, signature);
    if (body.event === 'lead.received') {
      if (!leads) throw new ZernioWebhookError('NOT_CONFIGURED');
      const lead = this.lead(body);
      return lead ? { kind: 'LEAD', lead } : null;
    }
    if (body.test === true) return null;
    if (body.event === 'message.received' || body.event === 'comment.received') {
      if (!inbox) return null;
      const event = inboxEvent(body);
      return event ? { kind: 'INBOX', event } : null;
    }
    if (!social || !['post.published', 'post.failed', 'account.disconnected'].includes(body.event as string)) return null;
    return { kind: 'SOCIAL', event: socialEvent(body) };
  }

  private envelope(env: Env, rawBody: Buffer, signature: string | undefined): Record<string, unknown> {
    const secret = env.ZERNIO_WEBHOOK_SECRET!.trim();
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    const given = /^[0-9a-f]{64}$/.test(signature ?? '') ? Buffer.from(signature!, 'hex') : Buffer.alloc(0);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new ZernioWebhookError('SIGNATURE_INVALID');
    return jsonObject(rawBody);
  }

  private lead(body: Record<string, unknown>): ZernioLeadEvent | null {
    return leadEvent(body);
  }
}

function leadEvent(body: Record<string, unknown>): ZernioLeadEvent | null {
  if (body.event !== 'lead.received' || body.test === true) return null;
  const lead = body.lead as Record<string, unknown> | undefined;
  const account = body.account as Record<string, unknown> | undefined;
  if (typeof body.id !== 'string' || !EVENT_ID.test(body.id) || !lead || typeof lead !== 'object' || !account || typeof account !== 'object'
    || account.platform !== 'facebook' || typeof account.id !== 'string' || !ID.test(account.id)
    || typeof lead.leadgenId !== 'string' || !ID.test(lead.leadgenId) || typeof lead.formId !== 'string' || !ID.test(lead.formId)
    || !lead.fields || typeof lead.fields !== 'object' || Array.isArray(lead.fields)) {
    throw new ZernioWebhookError('MALFORMED');
  }
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(lead.fields as Record<string, unknown>).slice(0, 60)) {
    if (!KEY.test(key)) continue;
    const text = typeof value === 'string' ? value : Array.isArray(value) && value.every((v) => typeof v === 'string') ? value.join(', ') : undefined;
    if (text !== undefined) fields[key] = text.slice(0, 320);
  }
  const id = (value: unknown) => (typeof value === 'string' && ID.test(value) ? value : undefined);
  const ad: ZernioLeadEvent['ad'] = {};
  const adId = id(lead.adId); const adsetId = id(lead.adsetId); const campaignId = id(lead.campaignId);
  if (adId) ad.adId = adId;
  if (adsetId) ad.adsetId = adsetId;
  if (campaignId) ad.campaignId = campaignId;
  if (typeof lead.isOrganic === 'boolean') ad.isOrganic = lead.isOrganic;
  return { eventId: body.id, leadgenId: lead.leadgenId, accountId: account.id, formId: lead.formId, fields, ad };
}

/**
 * Assumed Zernio shapes (SOCIAL_POSTING_INBOX_ADS.md §5, to confirm before activation): `{ id, event, account: { id|_id,
 * platform }, post: { id|_id } }`. Only these identifiers are read; text, errors and URLs in the payload are ignored.
 */
function socialEvent(body: Record<string, unknown>): ZernioSocialEvent {
  const account = body.account as Record<string, unknown> | undefined;
  const post = body.post as Record<string, unknown> | undefined;
  const accountId = account && typeof account === 'object' ? (account.id ?? account._id) : undefined;
  const platform = account?.platform === 'facebook' ? 'FACEBOOK' : account?.platform === 'instagram' ? 'INSTAGRAM'
    : account?.platform === 'googlebusiness' ? 'GOOGLE_BUSINESS' : null;
  const eventType = body.event as ZernioSocialEvent['eventType'];
  const postId = post && typeof post === 'object' ? (post.id ?? post._id) : undefined;
  if (typeof body.id !== 'string' || !EVENT_ID.test(body.id) || typeof accountId !== 'string' || !ID.test(accountId) || !platform
    || (eventType !== 'account.disconnected' && (typeof postId !== 'string' || !POST_ID.test(postId)))) throw new ZernioWebhookError('MALFORMED');
  return { eventId: body.id, eventType, platform, providerAccountId: accountId, providerPostId: eventType === 'account.disconnected' ? null : postId as string };
}

// eslint-disable-next-line no-control-regex
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
// eslint-disable-next-line no-control-regex
const NAME_CONTROL = /[\u0000-\u001f\u007f]/g;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Assumed Zernio shapes (SOCIAL_POSTING_INBOX_ADS.md §5, to confirm before activation):
 * message.received `{ id, event, account: { id|_id, platform }, conversation: { id|_id }, message: { id|_id, text, createdAt,
 * isEcho?, from: { name } } }`; comment.received `{ id, event, account, comment: { id|_id, text, createdAt, parentId?,
 * postId, from: { id?, name } } }`. Echoes of the school's own messages, and messages with no text (stickers, photos),
 * are acknowledged and not stored. Only these fields are read.
 */
function inboxEvent(body: Record<string, unknown>): ZernioInboxEvent | null {
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined);
  const idOf = (v: Record<string, unknown> | undefined) => (v ? (v.id ?? v._id) : undefined);
  const account = obj(body.account), comment = body.event === 'comment.received';
  const item = obj(comment ? body.comment : body.message), from = obj(item?.from);
  const accountId = idOf(account), platform = account?.platform === 'facebook' ? 'FACEBOOK' : account?.platform === 'instagram' ? 'INSTAGRAM' : null;
  const messageId = idOf(item);
  const conversationId = comment ? (typeof item?.parentId === 'string' ? item.parentId : messageId) : idOf(obj(body.conversation));
  const postId = comment ? item?.postId : null;
  if (typeof body.id !== 'string' || !EVENT_ID.test(body.id) || typeof accountId !== 'string' || !ID.test(accountId) || !platform || !item
    || typeof messageId !== 'string' || !POST_ID.test(messageId) || typeof conversationId !== 'string' || !POST_ID.test(conversationId)
    || (comment && (typeof postId !== 'string' || !POST_ID.test(postId)))) throw new ZernioWebhookError('MALFORMED');
  // The school's own messages and comments come back as echoes; they are already in HON (or were sent elsewhere).
  if (item.isEcho === true || item.direction === 'outgoing' || (comment && from && (from.id === accountId))) return null;
  const text = typeof item.text === 'string' ? item.text.replace(TEXT_CONTROL, '').trim().slice(0, 2000) : '';
  if (!text) return null;
  const rawName = typeof from?.name === 'string' ? from.name.replace(NAME_CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  const createdAt = typeof item.createdAt === 'string' && ISO_TIME.test(item.createdAt) && !Number.isNaN(Date.parse(item.createdAt))
    ? new Date(item.createdAt).toISOString() : new Date().toISOString();
  return { eventId: body.id, eventType: comment ? 'comment.received' : 'message.received', platform, providerAccountId: accountId,
    providerConversationId: conversationId, providerMessageId: messageId, providerPostId: comment ? postId as string : null,
    participantName: rawName || (platform === 'FACEBOOK' ? 'Facebook user' : 'Instagram user'), text, occurredAt: createdAt };
}

/** The Standard Webhooks headers of a v2 delivery. */
export interface StandardWebhookHeaders { id?: string | undefined; timestamp?: string | undefined; signature?: string | undefined }
const STANDARD_TOLERANCE_SECONDS = 300;

function jsonObject(rawBody: Buffer): Record<string, unknown> {
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody)) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('shape');
    return parsed as Record<string, unknown>;
  } catch { throw new ZernioWebhookError('MALFORMED'); }
}

/**
 * Standard Webhooks: `webhook-signature` holds one or more `v1,<base64 HMAC-SHA256>` of `{webhook-id}.{webhook-timestamp}.{body}`
 * under the decoded `whsec_` key. The timestamp must be within 5 minutes of now, and the body's id must equal webhook-id.
 */
function standardEnvelope(key: Buffer, rawBody: Buffer, h: StandardWebhookHeaders, nowMs: number): Record<string, unknown> {
  if (typeof h.id !== 'string' || !EVENT_ID.test(h.id) || typeof h.timestamp !== 'string' || !/^\d{1,12}$/.test(h.timestamp)
    || typeof h.signature !== 'string' || h.signature.length > 2048 || Math.abs(nowMs / 1000 - Number(h.timestamp)) > STANDARD_TOLERANCE_SECONDS) {
    throw new ZernioWebhookError('SIGNATURE_INVALID');
  }
  const expected = createHmac('sha256', key).update(`${h.id}.${h.timestamp}.`).update(rawBody).digest();
  const signed = h.signature.split(' ').some((part) => {
    const match = /^v1,([A-Za-z0-9+/]{43}=)$/.exec(part);
    if (!match) return false;
    const given = Buffer.from(match[1]!, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!signed) throw new ZernioWebhookError('SIGNATURE_INVALID');
  const body = jsonObject(rawBody);
  if (body.id !== h.id || body.apiVersion !== 2 || typeof body.type !== 'string') throw new ZernioWebhookError('MALFORMED');
  return body;
}

const objectOf = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined);

/**
 * A provider id HON can store (0435: up to 128 of [0-9A-Za-z_:.-]). A longer platform id, such as an Instagram message
 * id, is kept as `h_` and its SHA-256, which still deduplicates redeliveries. Never used to call Zernio.
 */
export function zernioStoredId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024) return null;
  return POST_ID.test(raw) ? raw : 'h_' + createHash('sha256').update(raw).digest('hex');
}

/**
 * P4: one verified v2 delivery (`{ id, type, apiVersion: 2, createdAt, data: { object, ... } }`), mapped to the same HON
 * events as v1 so leads, receipts and the inbox keep their ids. Switches act as in v1: a lead while lead intake is off is
 * NOT_CONFIGURED; other events while their switch is off, other platforms, test deliveries and unknown types are
 * acknowledged and ignored.
 */
function receiveV2(body: Record<string, unknown>, leads: boolean, social: boolean, inbox: boolean): ZernioWebhookDelivery {
  const type = body.type as string;
  if (type === 'lead.received') {
    if (!leads) throw new ZernioWebhookError('NOT_CONFIGURED');
    const lead = leadEventV2(body);
    return lead ? { kind: 'LEAD', lead } : null;
  }
  if (type === 'message.received' || type === 'comment.received') {
    if (!inbox) return null;
    const event = type === 'message.received' ? messageEventV2(body) : commentEventV2(body);
    return event ? { kind: 'INBOX', event } : null;
  }
  if (type === 'post.published' || type === 'post.failed' || type === 'account.disconnected') {
    if (!social) return null;
    const event = socialEventV2(body, type);
    return event ? { kind: 'SOCIAL', event } : null;
  }
  return null;
}

/** v2 LeadReceivedWebhook: data.object is a Lead. Only a Meta lead is one; fields are read exactly as in v1. */
function leadEventV2(body: Record<string, unknown>): ZernioLeadEvent | null {
  const lead = objectOf(objectOf(body.data)?.object);
  if (!lead || body.dataTruncated === true) throw new ZernioWebhookError('MALFORMED');
  if (lead.platform !== 'meta') return null;
  return leadEvent({ id: body.id, event: 'lead.received', account: { platform: 'facebook', id: lead.accountId },
    lead: { leadgenId: lead.leadgenId, formId: lead.formId, fields: lead.fields, adId: lead.adId, adsetId: lead.adsetId, campaignId: lead.campaignId, isOrganic: lead.isOrganic } });
}

const PLATFORMS: Record<string, ZernioSocialEvent['platform']> = { facebook: 'FACEBOOK', instagram: 'INSTAGRAM', googlebusiness: 'GOOGLE_BUSINESS' };

/** v2 post.published / post.failed (data.object is the Post; its leg names account and platform) and account.disconnected. */
function socialEventV2(body: Record<string, unknown>, type: ZernioSocialEvent['eventType']): ZernioSocialEvent | null {
  const data = objectOf(body.data), object = objectOf(data?.object);
  if (!object || body.dataTruncated === true || typeof body.id !== 'string') throw new ZernioWebhookError('MALFORMED');
  let accountId: unknown, platformName: unknown, postId: string | null = null;
  if (type === 'account.disconnected') {
    accountId = object.id; platformName = object.platform;
  } else {
    const legs = Array.isArray(object.platforms) ? object.platforms.map(objectOf) : [];
    const leg = typeof data?.legId === 'string' ? legs.find(l => l?.id === data.legId) : legs.length === 1 ? legs[0] : undefined;
    if (!leg || typeof object.id !== 'string' || !POST_ID.test(object.id)) throw new ZernioWebhookError('MALFORMED');
    accountId = leg.accountId; platformName = leg.platform; postId = object.id;
  }
  const platform = typeof platformName === 'string' ? PLATFORMS[platformName] : undefined;
  if (!platform) return null;
  if (typeof accountId !== 'string' || !ID.test(accountId)) throw new ZernioWebhookError('MALFORMED');
  return { eventId: body.id, eventType: type, platform, providerAccountId: accountId, providerPostId: postId };
}

const INBOX_PLATFORMS: Record<string, ZernioInboxEvent['platform']> = { facebook: 'FACEBOOK', instagram: 'INSTAGRAM' };
const cleanText = (v: unknown) => (typeof v === 'string' ? v.replace(TEXT_CONTROL, '').trim().slice(0, 2000) : '');
const cleanName = (v: unknown, platform: ZernioInboxEvent['platform']) =>
  (typeof v === 'string' ? v.replace(NAME_CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) : '') || (platform === 'FACEBOOK' ? 'Facebook user' : 'Instagram user');
const isoTime = (v: unknown) => (typeof v === 'string' && ISO_TIME.test(v) && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : new Date().toISOString());

/** v2 MessageReceivedWebhook: data.object is a Message (id = the platform message id, conversationId = Zernio's, as v1). */
function messageEventV2(body: Record<string, unknown>): ZernioInboxEvent | null {
  const m = objectOf(objectOf(body.data)?.object);
  if (!m || typeof body.id !== 'string') throw new ZernioWebhookError('MALFORMED');
  const platform = typeof m.platform === 'string' ? INBOX_PLATFORMS[m.platform] : undefined;
  if (!platform || body.dataTruncated === true) return null;
  const messageId = zernioStoredId(m.id);
  if (typeof m.accountId !== 'string' || !ID.test(m.accountId) || typeof m.conversationId !== 'string' || !POST_ID.test(m.conversationId) || !messageId) {
    throw new ZernioWebhookError('MALFORMED');
  }
  if (m.direction !== 'incoming') return null;
  const text = cleanText(m.message);
  if (!text) return null;
  return { eventId: body.id, eventType: 'message.received', platform, providerAccountId: m.accountId, providerConversationId: m.conversationId,
    providerMessageId: messageId, providerPostId: null, participantName: cleanName(m.senderName, platform), text, occurredAt: isoTime(m.createdAt) };
}

/** The last part of a v2 composite comment id `{accountId}:{platformPostId}:{platformCommentId}`, decoded. */
function compositeParts(id: unknown): string[] | null {
  if (typeof id !== 'string' || id.length > 600) return null;
  const parts = id.split(':');
  if (parts.length !== 3) return null;
  try { return parts.map(decodeURIComponent); } catch { return null; }
}

/**
 * v2 CommentReceivedWebhook: data.object is a Comment, data.post its post. As in v1 the conversation is the top-level
 * comment's platform id and the message is the comment's platform id; the post is the platform post id. The school's own
 * comments (from.isOwner) are not stored.
 */
function commentEventV2(body: Record<string, unknown>): ZernioInboxEvent | null {
  const data = objectOf(body.data), c = objectOf(data?.object), post = objectOf(data?.post);
  if (!c || typeof body.id !== 'string') throw new ZernioWebhookError('MALFORMED');
  const platform = typeof c.platform === 'string' ? INBOX_PLATFORMS[c.platform] : undefined;
  if (!platform || body.dataTruncated === true) return null;
  const parts = compositeParts(c.id), parent = c.parentId == null ? null : compositeParts(c.parentId);
  // A Meta ad comment with no Page or Instagram account to act as keeps its platform id: HON cannot reply to it, so it is skipped.
  if (!parts) return null;
  const commentId = typeof c.platformCommentId === 'string' ? c.platformCommentId : parts?.[2];
  const conversationId = c.parentId == null ? commentId : parent?.[2];
  const postId = post?.platformPostId;
  const accountId = parts?.[0];
  if (!parts || typeof accountId !== 'string' || !ID.test(accountId) || typeof commentId !== 'string' || !POST_ID.test(commentId) || typeof conversationId !== 'string' || !POST_ID.test(conversationId)
    || typeof postId !== 'string' || !POST_ID.test(postId)) throw new ZernioWebhookError('MALFORMED');
  if (objectOf(c.from)?.isOwner === true) return null;
  const text = cleanText(c.message);
  if (!text) return null;
  return { eventId: body.id, eventType: 'comment.received', platform, providerAccountId: accountId, providerConversationId: conversationId,
    providerMessageId: commentId, providerPostId: postId, participantName: cleanName(objectOf(c.from)?.name, platform), text, occurredAt: isoTime(c.createdTime) };
}

export interface ZernioLeadFormInput {
  accountId: string; formId: string; pipelineId: string; pipelineStageId: string; status: 'ACTIVE' | 'DISABLED';
  fieldMap?: Partial<Record<'fullName' | 'givenName' | 'familyName' | 'email' | 'phone', string>>; expectedVersion?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAP_KEYS = ['fullName', 'givenName', 'familyName', 'email', 'phone'];

/** Strict HQ input; returns null for an invalid body. */
export function parseZernioLeadFormInput(body: unknown): ZernioLeadFormInput | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((key) => !['accountId', 'formId', 'pipelineId', 'pipelineStageId', 'status', 'fieldMap', 'expectedVersion'].includes(key))) return null;
  if (typeof input.accountId !== 'string' || !ID.test(input.accountId) || typeof input.formId !== 'string' || !ID.test(input.formId)
    || typeof input.pipelineId !== 'string' || !UUID.test(input.pipelineId) || typeof input.pipelineStageId !== 'string' || !UUID.test(input.pipelineStageId)
    || (input.status !== 'ACTIVE' && input.status !== 'DISABLED')
    || (input.expectedVersion !== undefined && (!Number.isSafeInteger(input.expectedVersion) || (input.expectedVersion as number) < 1))) return null;
  let fieldMap: ZernioLeadFormInput['fieldMap'];
  if (input.fieldMap !== undefined) {
    const map = input.fieldMap as Record<string, unknown>;
    if (!map || typeof map !== 'object' || Array.isArray(map) || Object.entries(map).some(([k, v]) => !MAP_KEYS.includes(k) || typeof v !== 'string' || !KEY.test(v))
      || (!('fullName' in map) && !('givenName' in map)) || (!('email' in map) && !('phone' in map))) return null;
    fieldMap = map as ZernioLeadFormInput['fieldMap'];
  }
  return { accountId: input.accountId, formId: input.formId, pipelineId: input.pipelineId, pipelineStageId: input.pipelineStageId, status: input.status,
    ...(fieldMap ? { fieldMap } : {}), ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion as number }) };
}
