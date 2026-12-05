// HQ-COMM PR A (migration 0281): HQ texting and email to the current owners of one school. A human HQ person drafts,
// queues or cancels a message with the HQ permission of its purpose; only the HQ owner sets or retires the HQ sender.
// HQ reads never carry a recipient address, provider message id or cost. Nothing here sends a message by itself.
import { championsDrift as drift, championsExactKeys as exactKeys, championsInvalid as invalid, championsIsInt as isInt,
  championsIsTimestamp as isTimestamp, championsIsUuid as isUuid, championsNullable as nullable, championsRecord as record } from './champions-club.js';

/** Every purpose an HQ message may carry. ANNOUNCEMENT (0712) is the HQ owner's, for blasts only. */
export const HQ_MESSAGE_PURPOSES = ['SUPPORT', 'BILLING', 'ONBOARDING', 'ACCOUNT', 'ANNOUNCEMENT'] as const;
/** The purposes a one-off HQ message (create_hq_message) may use. */
export const HQ_ONE_OFF_PURPOSES = ['SUPPORT', 'BILLING', 'ONBOARDING', 'ACCOUNT'] as const;
export const HQ_MESSAGE_CHANNELS = ['EMAIL', 'SMS'] as const;
export const HQ_MESSAGE_STATUSES = ['DRAFT', 'QUEUED', 'CANCELLED'] as const;
export const HQ_SENDER_A2P_STATES = ['NOT_REGISTERED', 'PENDING', 'REGISTERED_SERVICE', 'REGISTERED_MARKETING'] as const;
export const HQ_MESSAGE_DELIVERY_STATUSES = ['PENDING', 'SENDING', 'ACCEPTED', 'DELIVERED', 'BOUNCED', 'FAILED', 'SUPPRESSED', 'UNKNOWN'] as const;
export const HQ_MESSAGE_HOLD_REASONS = ['QUIET_HOURS', 'NO_SENDER', 'RETRY_WAIT'] as const;
export const HQ_MESSAGE_FAILURE_CODES = ['CONSENT_MISSING', 'ADDRESS_MISSING', 'RECIPIENT_REMOVED', 'CANCELLED', 'LEASE_EXPIRED', 'PROVIDER_UNKNOWN',
  'PROVIDER_REJECTED', 'INVALID_ADDRESS', 'RETRIES_EXHAUSTED', 'BOUNCED', 'DROPPED', 'UNDELIVERED', 'PROVIDER_FAILED'] as const;
/** Twilio sends a long text whole, as one MMS, when the Messaging Service has MMS Converter on; it allows up to 1,600. */
export const HQ_MESSAGE_SMS_MAX = 1600;
export const HQ_MESSAGE_EMAIL_MAX = 4000;
/** Human-command header values, one per HQ communication command route. */
export const HQ_COMMUNICATION_COMMANDS = {
  setSender: 'hq-communication-sender-set', retireSender: 'hq-communication-sender-retire', createMessage: 'hq-message-create',
  queueMessage: 'hq-message-queue', cancelMessage: 'hq-message-cancel',
} as const;
export type HqMessagePurpose = typeof HQ_MESSAGE_PURPOSES[number];
export type HqOneOffPurpose = typeof HQ_ONE_OFF_PURPOSES[number];
export type HqMessageChannel = typeof HQ_MESSAGE_CHANNELS[number];
export type HqMessageStatus = typeof HQ_MESSAGE_STATUSES[number];
export type HqSenderA2pState = typeof HQ_SENDER_A2P_STATES[number];

const has = (list: readonly unknown[], value: unknown) => list.includes(value);
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const text = (v: unknown, min: number, max: number): v is string =>
  typeof v === 'string' && v === v.trim() && v.length >= min && v.length <= max && !CONTROL.test(v);
const label = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max;
const uuid = (v: unknown): string => (isUuid(v) ? (v as string).toLowerCase() : invalid());
const version = (v: unknown): number => (isInt(v, 1, 999_999_999) ? v as number : invalid());
const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,180}\.[a-z]{2,24}$/;
const SERVICE_SID = /^MG[0-9a-f]{32}$/;
const PHONE = /^\+[1-9][0-9]{7,14}$/;
/** An HQ email address as the database stores it: lower case. */
export const isHqEmail = (v: unknown): v is string => typeof v === 'string' && EMAIL.test(v);
/** A phone number in E.164 form. */
export const isHqPhone = (v: unknown): v is string => typeof v === 'string' && PHONE.test(v);

/** The longest content allowed for a channel. */
export function hqMessageMaxLength(channel: HqMessageChannel): number { return channel === 'SMS' ? HQ_MESSAGE_SMS_MAX : HQ_MESSAGE_EMAIL_MAX; }

// ---------- inputs ----------
export interface HqSenderSetInput {
  channel: HqMessageChannel; emailFrom: string | null; emailDisplayName: string | null; smsServiceSid: string | null; smsReplyNumber: string | null;
  a2pState: HqSenderA2pState | null; mmsConverterConfirmed: true | null;
}
export interface HqMessageCreateInput {
  organizationId: string; schoolId: string; purpose: HqOneOffPurpose; channel: HqMessageChannel; content: string; supportCaseId: string | null;
}
export interface HqMessageVersionInput { expectedVersion: number }

export function validateHqSenderSetInput(value: unknown): HqSenderSetInput {
  const r = record(value, invalid); exactKeys(r, ['channel', 'emailFrom', 'emailDisplayName', 'smsServiceSid', 'smsReplyNumber', 'a2pState', 'mmsConverterConfirmed'], invalid);
  if (r.channel === 'EMAIL') {
    if (typeof r.emailFrom !== 'string' || !EMAIL.test(r.emailFrom) || !text(r.emailDisplayName, 1, 80) || /[<>]/.test(r.emailDisplayName)
      || r.smsServiceSid !== null || r.smsReplyNumber !== null || r.a2pState !== null || r.mmsConverterConfirmed !== null) invalid();
  } else if (r.channel === 'SMS') {
    // A bare phone number is never a sender: texts go through a Messaging Service with MMS Converter on.
    if (typeof r.smsServiceSid !== 'string' || !SERVICE_SID.test(r.smsServiceSid) || typeof r.smsReplyNumber !== 'string' || !PHONE.test(r.smsReplyNumber) || !has(HQ_SENDER_A2P_STATES, r.a2pState)
      || r.mmsConverterConfirmed !== true || r.emailFrom !== null || r.emailDisplayName !== null) invalid();
  } else invalid();
  return r as unknown as HqSenderSetInput;
}
export function validateHqMessageCreateInput(value: unknown): HqMessageCreateInput {
  const r = record(value, invalid); exactKeys(r, ['organizationId', 'schoolId', 'purpose', 'channel', 'content', 'supportCaseId'], invalid);
  if (!has(HQ_ONE_OFF_PURPOSES, r.purpose) || !has(HQ_MESSAGE_CHANNELS, r.channel)
    || !text(r.content, 1, hqMessageMaxLength(r.channel as HqMessageChannel))) invalid();
  return { organizationId: uuid(r.organizationId), schoolId: uuid(r.schoolId), purpose: r.purpose as HqOneOffPurpose,
    channel: r.channel as HqMessageChannel, content: r.content as string, supportCaseId: r.supportCaseId === null ? null : uuid(r.supportCaseId) };
}
export function validateHqMessageVersionInput(value: unknown): HqMessageVersionInput {
  const r = record(value, invalid); exactKeys(r, ['expectedVersion'], invalid);
  return { expectedVersion: version(r.expectedVersion) };
}

// ---------- list query ----------
export interface HqMessageCursor { createdAt: string; messageId: string }
export interface HqCommunicationsQuery { schoolId: string | null; cursor: HqMessageCursor | null; limit: number }
export function encodeHqMessageCursor(c: HqMessageCursor): string { return `${c.createdAt}~${c.messageId}`; }
export function validateHqCommunicationsQuery(value: unknown): HqCommunicationsQuery {
  const q = record(value ?? {}, invalid);
  if (Object.keys(q).some((k) => !['schoolId', 'cursor', 'limit'].includes(k))) invalid();
  const one = (v: unknown): string | null => (v === undefined ? null : typeof v === 'string' ? v : invalid());
  const school = one(q.schoolId), cursor = one(q.cursor), limit = one(q.limit);
  if (limit !== null && !/^(?:[1-9]\d?|100)$/.test(limit)) invalid();
  let decoded: HqMessageCursor | null = null;
  if (cursor !== null) {
    if (cursor.length > 80) invalid();
    const [createdAt, messageId, ...rest] = cursor.split('~');
    if (rest.length || !isTimestamp(createdAt) || !isUuid(messageId)) invalid();
    decoded = { createdAt: createdAt as string, messageId: (messageId as string).toLowerCase() };
  }
  return { schoolId: school === null ? null : uuid(school), cursor: decoded, limit: limit === null ? 50 : Number(limit) };
}

// ---------- responses ----------
export interface HqCommunicationPerson { principalId: string; displayName: string }
export interface HqCommunicationSender {
  senderId: string; channel: HqMessageChannel; status: 'ACTIVE' | 'RETIRED'; emailFrom: string | null; emailDisplayName: string | null;
  smsServiceSid: string | null; smsReplyNumber: string | null; a2pState: HqSenderA2pState | null; mmsConverterConfirmed: boolean | null; createdBy: HqCommunicationPerson;
  createdAt: string; version: number;
}
export interface HqMessageDeliverySummary { pending: number; accepted: number; delivered: number; suppressed: number; failed: number; unknown: number }
export interface HqMessage {
  messageId: string; organizationId: string; organizationDisplayName: string; schoolId: string; schoolDisplayName: string;
  purpose: HqMessagePurpose; channel: HqMessageChannel; content: string; supportCaseId: string | null; status: HqMessageStatus;
  recipientCount: number; createdBy: HqCommunicationPerson; createdAt: string; queuedAt: string | null; cancelledAt: string | null;
  updatedAt: string; version: number; deliverySummary: HqMessageDeliverySummary;
  /** 0712: the email subject of a blast message (null for one-off messages and texts) and the blast it came from. */
  subject: string | null; blastId: string | null;
  /** 0744: the trial email step (DAY0..DAY13) of an automatic trial email, null for every other message. */
  trialEmailStep: 'DAY0' | 'DAY2' | 'DAY5' | 'DAY10' | 'DAY13' | null;
}
export interface HqMessageDelivery {
  deliveryId: string; recipient: HqCommunicationPerson; status: typeof HQ_MESSAGE_DELIVERY_STATUSES[number];
  holdReason: typeof HQ_MESSAGE_HOLD_REASONS[number] | null; attempt: number; provider: 'FAKE' | 'SENDGRID' | 'TWILIO' | null;
  sentAs: 'EMAIL' | 'SMS' | 'MMS' | null; segments: number | null; failureCode: typeof HQ_MESSAGE_FAILURE_CODES[number] | null;
  acceptedAt: string | null; finalAt: string | null; updatedAt: string;
}
export interface HqCommunicationsViewer extends HqCommunicationPerson { purposes: HqMessagePurpose[]; canManageSenders: boolean }
export interface HqCommunicationsView {
  senders: { EMAIL: HqCommunicationSender | null; SMS: HqCommunicationSender | null }; messages: HqMessage[]; limit: number;
  nextCursor: HqMessageCursor | null; viewer: HqCommunicationsViewer; asOf: string;
}
export interface HqMessageDetail { message: HqMessage; deliveries: HqMessageDelivery[]; viewer: HqCommunicationPerson; asOf: string }
export interface HqSenderReceipt { operation: 'SENDER_SET' | 'SENDER_RETIRE'; sender: HqCommunicationSender; replayed: boolean }
export interface HqMessageReceipt { operation: 'CREATE' | 'QUEUE' | 'CANCEL'; message: HqMessage; replayed: boolean }

const COUNT_MAX = 100;
function person(value: unknown): HqCommunicationPerson {
  const p = record(value, drift); exactKeys(p, ['principalId', 'displayName'], drift);
  if (!isUuid(p.principalId) || !label(p.displayName, 120)) drift();
  return p as unknown as HqCommunicationPerson;
}
function sender(value: unknown): HqCommunicationSender {
  const s = record(value, drift);
  exactKeys(s, ['senderId', 'channel', 'status', 'emailFrom', 'emailDisplayName', 'smsServiceSid', 'smsReplyNumber', 'a2pState', 'mmsConverterConfirmed', 'createdBy', 'createdAt', 'version'], drift);
  if (!isUuid(s.senderId) || !has(['ACTIVE', 'RETIRED'], s.status) || !isTimestamp(s.createdAt) || !isInt(s.version, 1, 999_999_999)) drift();
  if (s.channel === 'EMAIL') {
    if (typeof s.emailFrom !== 'string' || !EMAIL.test(s.emailFrom) || !label(s.emailDisplayName, 80) || s.smsServiceSid !== null || s.smsReplyNumber !== null
      || s.a2pState !== null || s.mmsConverterConfirmed !== null) drift();
  } else if (s.channel === 'SMS') {
    if (typeof s.smsServiceSid !== 'string' || !SERVICE_SID.test(s.smsServiceSid) || typeof s.smsReplyNumber !== 'string' || !PHONE.test(s.smsReplyNumber) || !has(HQ_SENDER_A2P_STATES, s.a2pState)
      || s.mmsConverterConfirmed !== true || s.emailFrom !== null || s.emailDisplayName !== null) drift();
  } else drift();
  person(s.createdBy);
  return s as unknown as HqCommunicationSender;
}
function message(value: unknown): HqMessage {
  const m = record(value, drift);
  exactKeys(m, ['messageId', 'organizationId', 'organizationDisplayName', 'schoolId', 'schoolDisplayName', 'purpose', 'channel', 'content',
    'supportCaseId', 'status', 'recipientCount', 'createdBy', 'createdAt', 'queuedAt', 'cancelledAt', 'updatedAt', 'version', 'deliverySummary',
    'subject', 'blastId', 'trialEmailStep'], drift);
  if (!isUuid(m.messageId) || !isUuid(m.organizationId) || !label(m.organizationDisplayName, 300) || !isUuid(m.schoolId) || !label(m.schoolDisplayName, 300)
    || !has(HQ_MESSAGE_PURPOSES, m.purpose) || !has(HQ_MESSAGE_CHANNELS, m.channel)
    || !text(m.content, 1, hqMessageMaxLength(m.channel as HqMessageChannel)) || !nullable(m.supportCaseId, isUuid)
    || !has(HQ_MESSAGE_STATUSES, m.status) || !isInt(m.recipientCount, 0, COUNT_MAX) || !isTimestamp(m.createdAt)
    || !nullable(m.queuedAt, isTimestamp) || !nullable(m.cancelledAt, isTimestamp) || !isTimestamp(m.updatedAt)
    || (m.status === 'CANCELLED') !== (m.cancelledAt !== null) || (m.status === 'QUEUED' && (m.queuedAt === null || (m.recipientCount as number) < 1))
    || (m.status === 'DRAFT' && (m.queuedAt !== null || m.recipientCount !== 0)) || !isInt(m.version, 1, 999_999_999)
    || !nullable(m.blastId, isUuid) || (m.subject !== null && (!text(m.subject, 1, 300) || /[\t\n\r]/.test(m.subject as string)))
    || !(m.trialEmailStep === null || has(['DAY0', 'DAY2', 'DAY5', 'DAY10', 'DAY13'], m.trialEmailStep))
    || (m.blastId === null && m.trialEmailStep === null && (m.subject !== null || m.purpose === 'ANNOUNCEMENT'))
    || (m.blastId !== null && (m.trialEmailStep !== null || (m.channel === 'EMAIL') !== (m.subject !== null) || !has(['ANNOUNCEMENT', 'SUPPORT', 'ONBOARDING'], m.purpose)))
    || (m.trialEmailStep !== null && (m.blastId !== null || m.channel !== 'EMAIL' || m.subject === null || m.purpose !== 'ONBOARDING'))) drift();
  person(m.createdBy);
  const s = record(m.deliverySummary, drift); exactKeys(s, ['pending', 'accepted', 'delivered', 'suppressed', 'failed', 'unknown'], drift);
  if (Object.values(s).some((n) => !isInt(n, 0, COUNT_MAX))) drift();
  return m as unknown as HqMessage;
}
function delivery(value: unknown): HqMessageDelivery {
  const d = record(value, drift);
  exactKeys(d, ['deliveryId', 'recipient', 'status', 'holdReason', 'attempt', 'provider', 'sentAs', 'segments', 'failureCode', 'acceptedAt', 'finalAt', 'updatedAt'], drift);
  if (!isUuid(d.deliveryId) || !has(HQ_MESSAGE_DELIVERY_STATUSES, d.status) || (d.holdReason !== null && !has(HQ_MESSAGE_HOLD_REASONS, d.holdReason))
    || (d.holdReason !== null && d.status !== 'PENDING') || !isInt(d.attempt, 0, 5) || (d.provider !== null && !has(['FAKE', 'SENDGRID', 'TWILIO'], d.provider))
    || (d.sentAs !== null && !has(['EMAIL', 'SMS', 'MMS'], d.sentAs)) || !nullable(d.segments, (n: unknown) => isInt(n, 1, 100))
    || (d.failureCode !== null && !has(HQ_MESSAGE_FAILURE_CODES, d.failureCode)) || !nullable(d.acceptedAt, isTimestamp)
    || !nullable(d.finalAt, isTimestamp) || !isTimestamp(d.updatedAt)) drift();
  person(d.recipient);
  return d as unknown as HqMessageDelivery;
}
export function validateHqCommunicationsView(value: unknown): HqCommunicationsView {
  const r = record(value, drift); exactKeys(r, ['senders', 'messages', 'limit', 'nextCursor', 'viewer', 'asOf'], drift);
  const s = record(r.senders, drift); exactKeys(s, ['EMAIL', 'SMS'], drift);
  if (s.EMAIL !== null && sender(s.EMAIL).channel !== 'EMAIL') drift();
  if (s.SMS !== null && sender(s.SMS).channel !== 'SMS') drift();
  if (!Array.isArray(r.messages) || !isInt(r.limit, 1, 100) || r.messages.length > (r.limit as number) || !isTimestamp(r.asOf)) drift();
  const messages = (r.messages as unknown[]).map(message);
  for (let i = 1; i < messages.length; i++) {
    const a = messages[i - 1]!, b = messages[i]!;
    if (a.createdAt < b.createdAt || (a.createdAt === b.createdAt && a.messageId <= b.messageId)) drift();
  }
  const v = record(r.viewer, drift); exactKeys(v, ['principalId', 'displayName', 'purposes', 'canManageSenders'], drift);
  person({ principalId: v.principalId, displayName: v.displayName });
  if (!Array.isArray(v.purposes) || v.purposes.length < 1 || v.purposes.some((p) => !has(HQ_MESSAGE_PURPOSES, p)) || typeof v.canManageSenders !== 'boolean') drift();
  if (messages.some((m) => !(v.purposes as unknown[]).includes(m.purpose))) drift();
  if (r.nextCursor !== null) {
    const c = record(r.nextCursor, drift); exactKeys(c, ['createdAt', 'messageId'], drift);
    const last = messages.at(-1);
    if (!last || messages.length !== r.limit || c.createdAt !== last.createdAt || c.messageId !== last.messageId) drift();
  }
  return r as unknown as HqCommunicationsView;
}
export function validateHqMessageDetail(value: unknown): HqMessageDetail {
  const r = record(value, drift); exactKeys(r, ['message', 'deliveries', 'viewer', 'asOf'], drift);
  const m = message(r.message);
  if (!Array.isArray(r.deliveries) || r.deliveries.length > COUNT_MAX || !isTimestamp(r.asOf)) drift();
  (r.deliveries as unknown[]).forEach(delivery);
  if (m.status !== 'DRAFT' && m.status !== 'CANCELLED' && r.deliveries.length !== m.recipientCount) drift();
  person(r.viewer);
  return r as unknown as HqMessageDetail;
}
export function validateHqSenderReceipt(value: unknown): HqSenderReceipt {
  const r = record(value, drift); exactKeys(r, ['operation', 'sender', 'replayed'], drift);
  if (!has(['SENDER_SET', 'SENDER_RETIRE'], r.operation) || typeof r.replayed !== 'boolean') drift();
  const s = sender(r.sender);
  if ((r.operation === 'SENDER_SET') !== (s.status === 'ACTIVE')) drift();
  return r as unknown as HqSenderReceipt;
}
export function validateHqMessageReceipt(value: unknown): HqMessageReceipt {
  const r = record(value, drift); exactKeys(r, ['operation', 'message', 'replayed'], drift);
  if (!has(['CREATE', 'QUEUE', 'CANCEL'], r.operation) || typeof r.replayed !== 'boolean') drift();
  const m = message(r.message);
  const expected = { CREATE: 'DRAFT', QUEUE: 'QUEUED', CANCEL: 'CANCELLED' }[r.operation as 'CREATE' | 'QUEUE' | 'CANCEL'];
  if (m.status !== expected) drift();
  return r as unknown as HqMessageReceipt;
}

// ---------- text pieces (display only) ----------
const GSM_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXTENDED = '^{}\\[~]|€\f';
/** How a text will be counted: characters (extended GSM characters count twice), the encoding, and the SMS pieces it
 * would take. Twilio's MMS Converter sends a text of three or more pieces as one MMS, so `asMms` tells the writer the message
 * still arrives whole. This only guides the counter on screen; the database enforces the 1,600-character limit. */
export interface HqTextPieces { characters: number; encoding: 'GSM-7' | 'UCS-2'; pieces: number; asMms: boolean }
/** A US/Canada 10-digit number or any E.164 number, as E.164; null when it is not one. */
export function normalizeHqPhone(value: string): string | null {
  const digits = value.replace(/[\s().-]/g, '');
  const e164 = /^[0-9]{10}$/.test(digits) ? `+1${digits}` : /^1[0-9]{10}$/.test(digits) ? `+${digits}` : digits;
  return PHONE.test(e164) ? e164 : null;
}
export function hqTextPieces(content: string): HqTextPieces {
  const chars = [...content];
  const gsm = chars.every((c) => GSM_BASIC.includes(c) || GSM_EXTENDED.includes(c));
  const units = gsm ? chars.reduce((n, c) => n + (GSM_EXTENDED.includes(c) ? 2 : 1), 0) : content.length;
  const [single, multi] = gsm ? [160, 153] : [70, 67];
  const pieces = units === 0 ? 0 : units <= single ? 1 : Math.ceil(units / multi);
  return { characters: chars.length, encoding: gsm ? 'GSM-7' : 'UCS-2', pieces, asMms: pieces >= 3 };
}

// ---------- the person's own phone for texts from HON HQ (0282) ----------
export const HQ_CONTACT_COMMANDS = { startPhone: 'hq-contact-phone-start', setTexting: 'hq-contact-texting', removePhone: 'hq-contact-phone-remove' } as const;
export const HQ_CONTACT_PHONE_STATUSES = ['REMOVED', 'PENDING', 'CONFIRMED'] as const;
export type HqContactPhoneStatus = typeof HQ_CONTACT_PHONE_STATUSES[number];
export interface HqContact {
  status: HqContactPhoneStatus; phone: string | null; codeExpiresAt: string | null; codeExpired: boolean; wrongCodes: number; codesLeftToday: number;
  confirmedAt: string | null; textingOn: boolean; stoppedByReply: boolean; version: number; hqNumber: { ready: true; a2pState: HqSenderA2pState | null; number: string } | null;
}
export interface HqContactView { contact: HqContact; asOf: string }
export interface HqContactReceipt { operation: 'PHONE_START' | 'TEXTING' | 'PHONE_REMOVE'; contact: HqContact; replayed: boolean; code?: string | null }
export interface HqContactPhoneStartInput { phone: string; expectedVersion: number }
export interface HqContactTextingInput { enabled: boolean; expectedVersion: number }

/** The person's own number as E.164 (same rules as the HQ texting number). */
export const normalizeHqContactPhone = normalizeHqPhone;
export function validateHqContactPhoneStartInput(value: unknown): HqContactPhoneStartInput {
  const r = record(value, invalid); exactKeys(r, ['phone', 'expectedVersion'], invalid);
  if (typeof r.phone !== 'string' || !PHONE.test(r.phone) || !isInt(r.expectedVersion, 0, 999_999_999)) invalid();
  return { phone: r.phone as string, expectedVersion: r.expectedVersion as number };
}
export function validateHqContactTextingInput(value: unknown): HqContactTextingInput {
  const r = record(value, invalid); exactKeys(r, ['enabled', 'expectedVersion'], invalid);
  if (typeof r.enabled !== 'boolean') invalid();
  return { enabled: r.enabled as boolean, expectedVersion: version(r.expectedVersion) };
}
function contact(value: unknown): HqContact {
  const c = record(value, drift);
  exactKeys(c, ['status', 'phone', 'codeExpiresAt', 'codeExpired', 'wrongCodes', 'codesLeftToday', 'confirmedAt', 'textingOn', 'stoppedByReply', 'version', 'hqNumber'], drift);
  if (!has(HQ_CONTACT_PHONE_STATUSES, c.status) || !nullable(c.phone, (p: unknown): p is string => typeof p === 'string' && PHONE.test(p))
    || (c.status === 'REMOVED') !== (c.phone === null) || !nullable(c.codeExpiresAt, isTimestamp) || (c.status === 'PENDING') !== (c.codeExpiresAt !== null)
    || typeof c.codeExpired !== 'boolean' || (c.codeExpired && c.status !== 'PENDING') || !isInt(c.wrongCodes, 0, 5) || !isInt(c.codesLeftToday, 0, 5)
    || !nullable(c.confirmedAt, isTimestamp) || (c.status === 'CONFIRMED') !== (c.confirmedAt !== null) || typeof c.textingOn !== 'boolean'
    || (c.textingOn && c.status !== 'CONFIRMED') || typeof c.stoppedByReply !== 'boolean' || (c.stoppedByReply && (c.textingOn || c.status !== 'CONFIRMED')) || !isInt(c.version, 0, 999_999_999)) drift();
  if (c.hqNumber !== null) {
    const n = record(c.hqNumber, drift); exactKeys(n, ['ready', 'a2pState', 'number'], drift);
    if (n.ready !== true || typeof n.number !== 'string' || !PHONE.test(n.number) || !nullable(n.a2pState, (s: unknown): s is string => has(HQ_SENDER_A2P_STATES, s))) drift();
  }
  return c as unknown as HqContact;
}
export function validateHqContactView(value: unknown): HqContactView {
  const r = record(value, drift); exactKeys(r, ['contact', 'asOf'], drift);
  contact(r.contact); if (!isTimestamp(r.asOf)) drift();
  return r as unknown as HqContactView;
}
export function validateHqContactReceipt(value: unknown): HqContactReceipt {
  const r = record(value, drift);
  if (r.operation === 'PHONE_START') exactKeys(r, ['operation', 'contact', 'code', 'replayed'], drift);
  else exactKeys(r, ['operation', 'contact', 'replayed'], drift);
  if (!has(['PHONE_START', 'TEXTING', 'PHONE_REMOVE'], r.operation) || typeof r.replayed !== 'boolean') drift();
  const c = contact(r.contact);
  if (r.operation === 'PHONE_START' && (c.status !== 'PENDING' || (r.replayed ? r.code !== null : !(typeof r.code === 'string' && /^[0-9]{6}$/.test(r.code))))) drift();
  if (r.operation === 'PHONE_REMOVE' && c.status !== 'REMOVED') drift();
  if (r.operation === 'TEXTING' && c.status !== 'CONFIRMED') drift();
  return r as unknown as HqContactReceipt;
}

/** What the HQ number answers an inbound text with (0282 `reply`). Fixed wording; the webhook sends it as the reply. */
export const HQ_INBOUND_REPLY_KINDS = ['STOPPED', 'STARTED', 'HELP', 'CONFIRMED', 'CODE_WRONG'] as const;
export type HqInboundReplyKind = typeof HQ_INBOUND_REPLY_KINDS[number];
export const HQ_INBOUND_REPLIES: Readonly<Record<HqInboundReplyKind, string>> = {
  STOPPED: 'HON OS: You will no longer get texts from HON HQ. Reply START to turn them back on.',
  STARTED: 'HON OS: Texts from HON HQ are back on. Msg & data rates may apply. Reply STOP to stop, HELP for help.',
  HELP: 'HON OS: account and support texts from HON HQ. Msg frequency varies. Msg & data rates may apply. Reply STOP to stop. Help: myhonosai@gmail.com',
  CONFIRMED: 'HON OS: Your number is confirmed for texts from HON HQ. Msg & data rates may apply. Reply STOP to stop, HELP for help.',
  CODE_WRONG: 'HON OS: That code did not match. Check the code on your HON OS account page, or start again there.',
};

// ---------- 0698 owners' text replies ----------
/** One owner's text reply to an HQ text, in that message's conversation. Never an address: the sender is a display name. */
export interface HqInboundReply {
  replyId: string; messageId: string; organizationId: string; organizationDisplayName: string; schoolId: string; schoolDisplayName: string;
  purpose: HqMessagePurpose; channel: 'SMS'; from: HqCommunicationPerson; body: string; receivedAt: string;
}
export interface HqRepliesView { replies: HqInboundReply[]; limit: number; asOf: string }
export interface HqRepliesQuery { schoolId: string | null; limit: number }
export function validateHqRepliesQuery(value: unknown): HqRepliesQuery {
  const q = record(value ?? {}, invalid);
  if (Object.keys(q).some((k) => !['schoolId', 'limit'].includes(k))) invalid();
  const one = (v: unknown): string | null => (v === undefined ? null : typeof v === 'string' ? v : invalid());
  const school = one(q.schoolId), limit = one(q.limit);
  if (limit !== null && !/^(?:[1-9]\d?|100)$/.test(limit)) invalid();
  return { schoolId: school === null ? null : uuid(school), limit: limit === null ? 50 : Number(limit) };
}
function inboundReply(value: unknown): HqInboundReply {
  const r = record(value, drift);
  exactKeys(r, ['replyId', 'messageId', 'organizationId', 'organizationDisplayName', 'schoolId', 'schoolDisplayName', 'purpose', 'channel', 'from', 'body', 'receivedAt'], drift);
  // The body is the owner's own text: any characters, 1 to 1,600, shown as plain text.
  if (!isUuid(r.replyId) || !isUuid(r.messageId) || !isUuid(r.organizationId) || !label(r.organizationDisplayName, 300) || !isUuid(r.schoolId)
    || !label(r.schoolDisplayName, 300) || !has(HQ_MESSAGE_PURPOSES, r.purpose) || r.channel !== 'SMS' || typeof r.body !== 'string'
    || r.body.length < 1 || r.body.length > HQ_MESSAGE_SMS_MAX || !isTimestamp(r.receivedAt)) drift();
  person(r.from);
  return r as unknown as HqInboundReply;
}
export function validateHqRepliesView(value: unknown): HqRepliesView {
  const r = record(value, drift); exactKeys(r, ['replies', 'limit', 'asOf'], drift);
  if (!Array.isArray(r.replies) || !isInt(r.limit, 1, 100) || r.replies.length > (r.limit as number) || !isTimestamp(r.asOf)) drift();
  const replies = (r.replies as unknown[]).map(inboundReply);
  for (let i = 1; i < replies.length; i++) {
    const a = replies[i - 1]!, b = replies[i]!;
    if (a.receivedAt < b.receivedAt || (a.receivedAt === b.receivedAt && a.replyId <= b.replyId)) drift();
  }
  return r as unknown as HqRepliesView;
}

// ---------- 0704 HQ "Buy a number" (docs/architecture/HQ_TEXTING_NUMBER.md) ----------
export const HQ_NUMBER_ORDER_STATUSES = ['BUYING', 'READY', 'FAILED'] as const;
export type HqNumberOrderStatus = typeof HQ_NUMBER_ORDER_STATUSES[number];
/** Human-command header values for the HQ number routes. */
export const HQ_NUMBER_COMMANDS = { buy: 'hq-number-order-buy', finish: 'hq-number-order-finish' } as const;
export interface HqAvailableNumber { phoneE164: string; locality: string | null; region: string | null; monthlyPriceMicrounits: number }
export interface HqNumberSearchResult { status: 'READY' | 'SWITCHED_OFF'; numbers: HqAvailableNumber[] }
export interface HqNumberOrder {
  orderId: string; phoneE164: string; locality: string | null; region: string | null; monthlyPriceMicrounits: number; status: HqNumberOrderStatus;
  numberSid: string | null; serviceSid: string | null; failureCode: string | null; senderId: string | null; requestedBy: HqCommunicationPerson;
  requestedAt: string; finishedAt: string | null;
  /** True while a run holds the order's lease (another Buy or Finish setup is refused until it ends). */
  inProgress: boolean; version: number;
}
export interface HqNumberOrdersView { orders: HqNumberOrder[]; hasActiveSmsSender: boolean; provisioning: 'READY' | 'SWITCHED_OFF'; asOf: string }
export interface HqNumberOrderReceipt { order: HqNumberOrder; replayed: boolean; sender: HqCommunicationSender | null }
/** 0704 claim: the lease token for this run, or null when the order is already finished. */
export interface HqNumberOrderClaim { order: HqNumberOrder; leaseToken: string | null }
/** The buy body: the number and the monthly price the owner saw and confirmed (the API re-quotes it from Twilio). */
export interface HqNumberBuyInput { phoneE164: string; monthlyPriceMicrounits: number }

const NANP = /^\+1[2-9][0-9]{9}$/;
const NUMBER_SID = /^PN[0-9a-f]{32}$/;
const FAILURE = /^[A-Z_]{3,60}$/;
const PRICE_MAX = 100_000_000;
function availableNumber(value: unknown): HqAvailableNumber {
  const n = record(value, drift); exactKeys(n, ['phoneE164', 'locality', 'region', 'monthlyPriceMicrounits'], drift);
  if (typeof n.phoneE164 !== 'string' || !NANP.test(n.phoneE164) || !(n.locality === null || label(n.locality, 80))
    || !(n.region === null || (typeof n.region === 'string' && /^[A-Z]{2}$/.test(n.region))) || !isInt(n.monthlyPriceMicrounits, 0, PRICE_MAX)) drift();
  return n as unknown as HqAvailableNumber;
}
function numberOrder(value: unknown): HqNumberOrder {
  const o = record(value, drift);
  exactKeys(o, ['orderId', 'phoneE164', 'locality', 'region', 'monthlyPriceMicrounits', 'status', 'numberSid', 'serviceSid', 'failureCode', 'senderId',
    'requestedBy', 'requestedAt', 'finishedAt', 'inProgress', 'version'], drift);
  availableNumber({ phoneE164: o.phoneE164, locality: o.locality, region: o.region, monthlyPriceMicrounits: o.monthlyPriceMicrounits });
  if (!isUuid(o.orderId) || !has(HQ_NUMBER_ORDER_STATUSES, o.status) || !isTimestamp(o.requestedAt) || !isInt(o.version, 1, 999_999_999)
    || typeof o.inProgress !== 'boolean' || (o.inProgress && o.status !== 'BUYING')) drift();
  const ready = o.status === 'READY', failed = o.status === 'FAILED', buying = o.status === 'BUYING';
  if (ready && !(typeof o.numberSid === 'string' && NUMBER_SID.test(o.numberSid) && typeof o.serviceSid === 'string' && SERVICE_SID.test(o.serviceSid)
    && o.failureCode === null && isUuid(o.senderId) && isTimestamp(o.finishedAt))) drift();
  if (failed && !(o.numberSid === null && o.serviceSid === null && typeof o.failureCode === 'string' && FAILURE.test(o.failureCode)
    && o.senderId === null && isTimestamp(o.finishedAt))) drift();
  if (buying && !(o.numberSid === null && o.serviceSid === null && o.failureCode === null && o.senderId === null && o.finishedAt === null)) drift();
  person(o.requestedBy);
  return o as unknown as HqNumberOrder;
}
export function validateHqNumberSearchResult(value: unknown): HqNumberSearchResult {
  const r = record(value, drift); exactKeys(r, ['status', 'numbers'], drift);
  if (!has(['READY', 'SWITCHED_OFF'], r.status) || !Array.isArray(r.numbers) || r.numbers.length > 20 || (r.status === 'SWITCHED_OFF' && r.numbers.length)) drift();
  (r.numbers as unknown[]).forEach(availableNumber);
  return r as unknown as HqNumberSearchResult;
}
/** The database part of the orders view; the API adds `provisioning`. */
export function validateHqNumberOrdersRead(value: unknown): Omit<HqNumberOrdersView, 'provisioning'> {
  const r = record(value, drift); exactKeys(r, ['orders', 'hasActiveSmsSender', 'asOf'], drift);
  if (!Array.isArray(r.orders) || r.orders.length > 10 || typeof r.hasActiveSmsSender !== 'boolean' || !isTimestamp(r.asOf)) drift();
  const orders = (r.orders as unknown[]).map(numberOrder);
  if (orders.filter((o) => o.status === 'BUYING').length > 1) drift();
  return r as unknown as Omit<HqNumberOrdersView, 'provisioning'>;
}
export function validateHqNumberOrdersView(value: unknown): HqNumberOrdersView {
  const r = record(value, drift);
  if (!has(['READY', 'SWITCHED_OFF'], r.provisioning)) drift();
  const { provisioning, ...rest } = r;
  return { ...validateHqNumberOrdersRead(rest), provisioning } as HqNumberOrdersView;
}
export function validateHqNumberOrderReceipt(value: unknown): HqNumberOrderReceipt {
  // start returns {order, replayed}; finish adds sender (null unless READY).
  const r: Record<string, unknown> = { sender: null, ...record(value, drift) };
  exactKeys(r, ['order', 'replayed', 'sender'], drift);
  const order = numberOrder(r.order);
  if (typeof r.replayed !== 'boolean') drift();
  if (r.sender !== null) {
    const s = sender(r.sender);
    if (order.status !== 'READY' || s.channel !== 'SMS' || s.senderId !== order.senderId || s.smsServiceSid !== order.serviceSid || s.smsReplyNumber !== order.phoneE164) drift();
  }
  return r as unknown as HqNumberOrderReceipt;
}
export function validateHqNumberBuyInput(value: unknown): HqNumberBuyInput {
  const r = record(value, invalid); exactKeys(r, ['phoneE164', 'monthlyPriceMicrounits'], invalid);
  if (typeof r.phoneE164 !== 'string' || !NANP.test(r.phoneE164) || !isInt(r.monthlyPriceMicrounits, 0, PRICE_MAX)) invalid();
  return r as unknown as HqNumberBuyInput;
}
export function validateHqNumberOrderClaim(value: unknown): HqNumberOrderClaim {
  const r = record(value, drift); exactKeys(r, ['order', 'leaseToken'], drift);
  const order = numberOrder(r.order);
  if (order.status === 'BUYING' ? !(isUuid(r.leaseToken) && order.inProgress) : r.leaseToken !== null) drift();
  return r as unknown as HqNumberOrderClaim;
}
