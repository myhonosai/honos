/**
 * School email and text blasts (BL1, migration 0621). Owner request (David, 2026-11-18): blasts with merge tags, a checkout
 * link and pictures or video. Piece 1: staff write one email or text, pick groups and tags, see the deduplicated count, and
 * send now or schedule. The database resolves the audience, fills the merge tags and queues one 0243 message per reachable
 * recipient (origin CAMPAIGN). Spec: docs/architecture/SCHOOL_BLASTS.md. validateSaveSchoolBlast mirrors the 0621 checks.
 */

import { stripCheckoutContactMarkers } from './public-checkout.js';
export const SCHOOL_BLAST_CHANNELS = ['EMAIL', 'SMS'] as const;
export type SchoolBlastChannel = typeof SCHOOL_BLAST_CHANNELS[number];
export const SCHOOL_BLAST_AUDIENCE_GROUPS = ['ACTIVE_STUDENTS', 'PROSPECTS', 'TRIAL', 'FORMER_STUDENTS', 'ALL_CONTACTS'] as const;
export type SchoolBlastAudienceGroup = typeof SCHOOL_BLAST_AUDIENCE_GROUPS[number];
/** 0732 added the contact tags (child_name, belt, next_class, plan_name), filled per recipient by the database. */
export const SCHOOL_BLAST_MERGE_FIELDS = ['first_name', 'last_name', 'school_name', 'staff_name', 'child_name', 'belt', 'next_class', 'plan_name'] as const;
export type SchoolBlastMergeField = typeof SCHOOL_BLAST_MERGE_FIELDS[number];
/** 0804: a tag a blast may hold: a merge field, or a contact custom field {{field.<key>}}. */
export type SchoolBlastTag = SchoolBlastMergeField | `field.${string}`;
export const SCHOOL_BLAST_STATUSES = ['DRAFT', 'QUEUED', 'CANCELLED'] as const;
export type SchoolBlastStatus = typeof SCHOOL_BLAST_STATUSES[number];
export const SCHOOL_BLAST_OUTCOMES = ['QUEUED', 'NO_CONSENT', 'NO_ADDRESS', 'DUPLICATE_ADDRESS'] as const;
export type SchoolBlastOutcome = typeof SCHOOL_BLAST_OUTCOMES[number];
/** WAITING: queued, no delivery attempt created yet (scheduled, or the worker has not picked it up). */
export const SCHOOL_BLAST_DELIVERY_STATES = ['WAITING', 'PENDING', 'SENDING', 'ACCEPTED', 'DELIVERED', 'BOUNCED', 'FAILED', 'SUPPRESSED', 'UNKNOWN', 'CANCELLED'] as const;
export type SchoolBlastDeliveryState = typeof SCHOOL_BLAST_DELIVERY_STATES[number];
export const SCHOOL_BLAST_LIMITS = {
  name: 100, subject: 150, emailBody: 3500, smsBody: 1000, groups: 5, tags: 10, people: 200, maxAge: 120, recipients: 2000, perDay: 10, scheduleDays: 60, list: 100, pictures: 10,
} as const;
export const SCHOOL_BLAST_COMMANDS = { save: 'marketing_blast.save', send: 'marketing_blast.send', cancel: 'marketing_blast.cancel' } as const;
export const SCHOOL_BLAST_READ_COMMAND = 'marketing_blast.read';

/** 0695: the Contacts list filters (0623) a blast audience may add; at least one when present. */
export const SCHOOL_BLAST_MEMBERSHIP_FILTERS = ['HAS', 'NONE', 'ACTIVE', 'PAUSED', 'CANCELLING'] as const;
export type SchoolBlastMembershipFilter = typeof SCHOOL_BLAST_MEMBERSHIP_FILTERS[number];
export const SCHOOL_BLAST_ENDS_WITHIN_DAYS = [7, 30, 60, 90] as const;
/** 0790: who on a belt test a blast reaches: on the test, everyone who may test (the 0757 roster), or on it and not marked paid. */
export const SCHOOL_BLAST_BELT_TEST_GROUPS = ['TESTING', 'ELIGIBLE', 'UNPAID'] as const;
export type SchoolBlastBeltTestGroup = typeof SCHOOL_BLAST_BELT_TEST_GROUPS[number];
export interface SchoolBlastAudienceFilters {
  rankId?: string; noBelt?: true; programId?: string; planId?: string; membership?: SchoolBlastMembershipFilter;
  endsWithinDays?: typeof SCHOOL_BLAST_ENDS_WITHIN_DAYS[number]; endsFrom?: string; endsTo?: string; ageMin?: number; ageMax?: number;
  /** 0790: contacts whose lead sits in this pipeline stage (open, won or lost). */
  stageId?: string;
  /** 0790: a belt test of the school and which of its students; the two come together. */
  beltTestId?: string; beltTestGroup?: SchoolBlastBeltTestGroup;
}
/**
 * groups and tags as in 0621. 0695: filters narrow who the groups match; people (1-200 hand-picked contacts) are reached as
 * well. groups may be empty only when people are picked.
 */
export interface SchoolBlastAudience {
  groups: SchoolBlastAudienceGroup[]; tags: string[];
  /** 0762: 1-10 tags to leave out; anyone carrying one is never reached (hand-picked or guardian included). Never also in tags. */
  excludeTags?: string[];
  filters?: SchoolBlastAudienceFilters; people?: string[];
}
export interface SaveSchoolBlastInput {
  blastId: string | null; expectedVersion: number; name: string; channel: SchoolBlastChannel; subject: string | null; body: string; audience: SchoolBlastAudience;
}
/** sendAt null sends now; otherwise a future instant (ISO, milliseconds, Z) within 60 days. */
export interface SendSchoolBlastInput { blastId: string; expectedVersion: number; sendAt: string | null }
export interface CancelSchoolBlastInput { blastId: string; expectedVersion: number }
export type SchoolBlastOutcomeCounts = Record<SchoolBlastOutcome, number>;
export type SchoolBlastDeliveryCounts = Record<SchoolBlastDeliveryState, number>;
export interface SchoolBlast {
  blastId: string; name: string; channel: SchoolBlastChannel; subject: string | null; body: string; audience: SchoolBlastAudience;
  status: SchoolBlastStatus; version: number; sendAt: string | null; queuedAt: string | null; cancelledAt: string | null;
  recipientCount: number | null; outcomes: SchoolBlastOutcomeCounts | null; deliveries: SchoolBlastDeliveryCounts | null;
  createdAt: string; updatedAt: string;
}
export interface SchoolBlastSummary {
  blastId: string; name: string; channel: SchoolBlastChannel; status: SchoolBlastStatus; version: number; sendAt: string | null;
  queuedAt: string | null; recipientCount: number | null; updatedAt: string;
}
export interface SchoolBlastAudiencePreview {
  blastId: string; version: number; channel: SchoolBlastChannel; matched: number; outcomes: SchoolBlastOutcomeCounts;
  /** The first reachable recipient's rendered message (first name only), or null when nobody is reachable. */
  sample: { firstName: string; subject: string | null; body: string } | null;
}
export interface SchoolBlastReceipt { blast: SchoolBlast; replayed: boolean }
/**
 * 0716: who a sent blast went to. A queued person has the message id (opened in full through contact history, 0424) and its
 * delivery state; everyone else shows why they were skipped. No addresses. A draft has no rows.
 */
export interface SchoolBlastRecipient {
  personId: string; name: string; outcome: SchoolBlastOutcome; messageId: string | null; delivery: SchoolBlastDeliveryState | null; failureCode: string | null;
}
export interface SchoolBlastRecipients { blastId: string; channel: SchoolBlastChannel; status: SchoolBlastStatus; items: SchoolBlastRecipient[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const TAG = /^[A-Za-z0-9](?:[A-Za-z0-9 _-]{0,38}[A-Za-z0-9])?$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** The tags renderSchoolBlast fills; the 0732 contact tags are filled later, per recipient, when the message row is written. */
const MERGE = /\{\{(first_name|last_name|school_name|staff_name)\}\}/g;
const ALLOWED = /\{\{(first_name|last_name|school_name|staff_name|child_name|belt|next_class|plan_name|field\.[a-z][a-z0-9_]{0,29})\}\}/g;

function invalid(): never { throw new Error('Invalid school blast data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) invalid();
  return row;
}
const uuid = (v: unknown): string => { if (typeof v !== 'string' || !UUID.test(v)) invalid(); return v.toLowerCase(); };
const instant = (v: unknown): string => { if (typeof v !== 'string' || !INSTANT.test(v) || Number.isNaN(Date.parse(v))) invalid(); return v; };
const nullableInstant = (v: unknown): string | null => v === null ? null : instant(v);
const count = (v: unknown, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) invalid();
  return v;
};
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T => { if (!(allowed as readonly unknown[]).includes(v)) invalid(); return v as T; };

/** Plain text: trimmed, min..max characters, no control characters except tab and line breaks, every {{...}} a merge tag. */
const EDGE_SPACE = /^[ \t\n\r]|[ \t\n\r]$/;
export function schoolBlastTextOk(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && !EDGE_SPACE.test(v) && v.length >= min && v.length <= max && !CONTROL.test(v) && !/(\{\{|\}\})/.test(stripCheckoutContactMarkers(v).replace(ALLOWED, ''));
}
/**
 * 0653: an email body may hold up to 10 picture lines, each a whole line {{picture:<assetId>}} (lower-case id). For the plain
 * text rules each picture line counts as one character. Texts never hold pictures. Mirrors hon.school_blast_body_ok.
 */
const PICTURE_LINE = /^\{\{picture:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}\}$/;
// Lines split on \n only, as the database does (a \r stays part of its line).
const pictureMatches = (body: string) => body.split('\n').map(line => PICTURE_LINE.exec(line)).filter((m): m is RegExpExecArray => m !== null);
export function schoolBlastPictureLine(assetId: string): string { return `{{picture:${assetId.toLowerCase()}}}`; }
/** The distinct picture ids of a body's picture lines, in order of first use. */
export function schoolBlastPictureIds(body: string): string[] { return [...new Set(pictureMatches(body).map(m => m[1]!))]; }
export function schoolBlastPictureCount(body: string): number { return pictureMatches(body).length; }
/**
 * 0654: an email body may also hold video lines {{video:<assetId>}} (shown as the video's poster linking to its page).
 * Pictures and videos together are at most 10. Mirrors hon.school_blast_body_ok as replaced by 0654.
 */
const VIDEO_LINE = /^\{\{video:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}\}$/;
const videoMatches = (body: string) => body.split('\n').map(line => VIDEO_LINE.exec(line)).filter((m): m is RegExpExecArray => m !== null);
export function schoolBlastVideoLine(assetId: string): string { return `{{video:${assetId.toLowerCase()}}}`; }
/** The distinct video ids of a body's video lines, in order of first use. */
export function schoolBlastVideoIds(body: string): string[] { return [...new Set(videoMatches(body).map(m => m[1]!))]; }
/** Picture and video lines together (the limit is SCHOOL_BLAST_LIMITS.pictures). */
export function schoolBlastMediaCount(body: string): number { return pictureMatches(body).length + videoMatches(body).length; }
export function schoolBlastBodyOk(v: unknown, channel: SchoolBlastChannel): v is string {
  if (channel === 'SMS') return schoolBlastTextOk(v, 1, SCHOOL_BLAST_LIMITS.smsBody);
  return typeof v === 'string' && v.length <= SCHOOL_BLAST_LIMITS.emailBody && schoolBlastMediaCount(v) <= SCHOOL_BLAST_LIMITS.pictures
    && schoolBlastTextOk(v.split('\n').map(line => PICTURE_LINE.test(line) || VIDEO_LINE.test(line) ? 'x' : line).join('\n'), 1, SCHOOL_BLAST_LIMITS.emailBody);
}
export function schoolBlastNameOk(v: unknown): v is string {
  return typeof v === 'string' && !EDGE_SPACE.test(v) && v.length >= 1 && v.length <= SCHOOL_BLAST_LIMITS.name && !CONTROL.test(v) && !/[\n\r\t]/.test(v);
}
export function schoolBlastBodyMax(channel: SchoolBlastChannel): number { return channel === 'EMAIL' ? SCHOOL_BLAST_LIMITS.emailBody : SCHOOL_BLAST_LIMITS.smsBody; }

const FILTER_KEYS = ['rankId', 'noBelt', 'programId', 'planId', 'membership', 'endsWithinDays', 'endsFrom', 'endsTo', 'ageMin', 'ageMax', 'stageId', 'beltTestId', 'beltTestGroup'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ANY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const day = (v: unknown): string => {
  if (typeof v !== 'string' || !DAY.test(v)) invalid();
  const [y, m, d] = v.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) invalid();
  return v;
};
const age = (v: unknown): number => { if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > SCHOOL_BLAST_LIMITS.maxAge) invalid(); return v; };
const id = (v: unknown): string => { if (typeof v !== 'string' || !ANY_UUID.test(v)) invalid(); return v; };
function filters(value: unknown): SchoolBlastAudienceFilters {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  const keys = Object.keys(row);
  if (keys.length < 1 || keys.some(k => !(FILTER_KEYS as readonly string[]).includes(k))) invalid();
  const out: SchoolBlastAudienceFilters = {};
  if ('rankId' in row) out.rankId = id(row.rankId);
  if ('noBelt' in row) { if (row.noBelt !== true || 'rankId' in row) invalid(); out.noBelt = true; }
  if ('programId' in row) out.programId = id(row.programId);
  if ('planId' in row) out.planId = id(row.planId);
  if ('membership' in row) out.membership = oneOf(row.membership, SCHOOL_BLAST_MEMBERSHIP_FILTERS);
  if ('endsWithinDays' in row) {
    if ('endsFrom' in row || 'endsTo' in row) invalid();
    if (!(SCHOOL_BLAST_ENDS_WITHIN_DAYS as readonly unknown[]).includes(row.endsWithinDays)) invalid();
    out.endsWithinDays = row.endsWithinDays as typeof SCHOOL_BLAST_ENDS_WITHIN_DAYS[number];
  }
  if ('endsFrom' in row) out.endsFrom = day(row.endsFrom);
  if ('endsTo' in row) out.endsTo = day(row.endsTo);
  if (out.endsFrom && out.endsTo && out.endsFrom > out.endsTo) invalid();
  if ('ageMin' in row) out.ageMin = age(row.ageMin);
  if ('ageMax' in row) out.ageMax = age(row.ageMax);
  if (out.ageMin !== undefined && out.ageMax !== undefined && out.ageMin > out.ageMax) invalid();
  if ('stageId' in row) out.stageId = id(row.stageId);
  if (('beltTestId' in row) !== ('beltTestGroup' in row)) invalid();
  if ('beltTestId' in row) { out.beltTestId = id(row.beltTestId); out.beltTestGroup = oneOf(row.beltTestGroup, SCHOOL_BLAST_BELT_TEST_GROUPS); }
  return Object.freeze(out);
}

function audience(value: unknown): SchoolBlastAudience {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const keys = Object.keys(value);
  if (!keys.includes('groups') || !keys.includes('tags') || keys.some(k => !['groups', 'tags', 'excludeTags', 'filters', 'people'].includes(k))) invalid();
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.groups) || row.groups.length > SCHOOL_BLAST_LIMITS.groups || (row.groups.length < 1 && !('people' in row))) invalid();
  const groups = row.groups.map(g => oneOf(g, SCHOOL_BLAST_AUDIENCE_GROUPS));
  if (new Set(groups).size !== groups.length) invalid();
  if (!Array.isArray(row.tags) || row.tags.length > SCHOOL_BLAST_LIMITS.tags) invalid();
  const tags = row.tags.map(t => { if (typeof t !== 'string' || !TAG.test(t)) invalid(); return t; });
  if (new Set(tags.map(t => t.toLowerCase())).size !== tags.length) invalid();
  const out: SchoolBlastAudience = { groups, tags };
  if ('excludeTags' in row) {
    if (!Array.isArray(row.excludeTags) || row.excludeTags.length < 1 || row.excludeTags.length > SCHOOL_BLAST_LIMITS.tags) invalid();
    const left = row.excludeTags.map(t => { if (typeof t !== 'string' || !TAG.test(t)) invalid(); return t; });
    const keys = new Set(left.map(t => t.toLowerCase()));
    if (keys.size !== left.length || tags.some(t => keys.has(t.toLowerCase()))) invalid();
    out.excludeTags = left;
  }
  if ('filters' in row) out.filters = filters(row.filters);
  if ('people' in row) {
    if (!Array.isArray(row.people) || row.people.length < 1 || row.people.length > SCHOOL_BLAST_LIMITS.people) invalid();
    const people = row.people.map(id);
    if (new Set(people).size !== people.length) invalid();
    out.people = people;
  }
  return Object.freeze(out);
}

export function validateSaveSchoolBlast(value: unknown): SaveSchoolBlastInput {
  const row = record(value, ['blastId', 'expectedVersion', 'name', 'channel', 'subject', 'body', 'audience']);
  const blastId = row.blastId === null ? null : uuid(row.blastId);
  const expectedVersion = count(row.expectedVersion, 0, 999_999_999);
  if ((blastId === null) !== (expectedVersion === 0)) invalid();
  if (!schoolBlastNameOk(row.name)) invalid();
  const channel = oneOf(row.channel, SCHOOL_BLAST_CHANNELS);
  if (channel === 'EMAIL' ? !schoolBlastTextOk(row.subject, 1, SCHOOL_BLAST_LIMITS.subject) || /[\n\r\t]/.test(row.subject as string) : row.subject !== null) invalid();
  if (!schoolBlastBodyOk(row.body, channel)) invalid();
  return Object.freeze({ blastId, expectedVersion, name: row.name, channel, subject: row.subject as string | null, body: row.body, audience: audience(row.audience) });
}
export function validateSendSchoolBlast(value: unknown, now: number = Date.now()): SendSchoolBlastInput {
  const row = record(value, ['blastId', 'expectedVersion', 'sendAt']);
  const sendAt = nullableInstant(row.sendAt);
  if (sendAt !== null) {
    const at = Date.parse(sendAt);
    if (at <= now + 60_000 || at > now + SCHOOL_BLAST_LIMITS.scheduleDays * 86_400_000) invalid();
  }
  return Object.freeze({ blastId: uuid(row.blastId), expectedVersion: count(row.expectedVersion, 1, 999_999_999), sendAt });
}
export function validateCancelSchoolBlast(value: unknown): CancelSchoolBlastInput {
  const row = record(value, ['blastId', 'expectedVersion']);
  return Object.freeze({ blastId: uuid(row.blastId), expectedVersion: count(row.expectedVersion, 1, 999_999_999) });
}

/** Fills the merge tags exactly as the database does: an empty first name is "there", an empty last name is nothing. */
export function renderSchoolBlast(text: string, values: Readonly<{ firstName: string; lastName: string; schoolName: string; staffName: string }>): string {
  const first = values.firstName.trim() || 'there';
  return text.replace(MERGE, (_m, field: 'first_name' | 'last_name' | 'school_name' | 'staff_name') =>
    field === 'first_name' ? first : field === 'last_name' ? values.lastName.trim() : field === 'school_name' ? values.schoolName : values.staffName);
}

function counts<K extends string>(value: unknown, keys: readonly K[]): Record<K, number> {
  const row = record(value, keys);
  return Object.freeze(Object.fromEntries(keys.map(k => [k, count(row[k], 0, 1_000_000)]))) as Record<K, number>;
}
const BLAST_KEYS = ['blastId', 'name', 'channel', 'subject', 'body', 'audience', 'status', 'version', 'sendAt', 'queuedAt', 'cancelledAt',
  'recipientCount', 'outcomes', 'deliveries', 'createdAt', 'updatedAt'] as const;

export function verifySchoolBlast(value: unknown): SchoolBlast {
  const row = record(value, BLAST_KEYS);
  const channel = oneOf(row.channel, SCHOOL_BLAST_CHANNELS);
  const status = oneOf(row.status, SCHOOL_BLAST_STATUSES);
  if (!schoolBlastNameOk(row.name) || !schoolBlastBodyOk(row.body, channel)) invalid();
  if (channel === 'EMAIL' ? !schoolBlastTextOk(row.subject, 1, SCHOOL_BLAST_LIMITS.subject) : row.subject !== null) invalid();
  const queuedAt = nullableInstant(row.queuedAt), cancelledAt = nullableInstant(row.cancelledAt), sendAt = nullableInstant(row.sendAt);
  const sent = status !== 'DRAFT' && queuedAt !== null;
  const recipientCount = row.recipientCount === null ? null : count(row.recipientCount, 0, SCHOOL_BLAST_LIMITS.recipients);
  const outcomes = row.outcomes === null ? null : counts(row.outcomes, SCHOOL_BLAST_OUTCOMES);
  const deliveries = row.deliveries === null ? null : counts(row.deliveries, SCHOOL_BLAST_DELIVERY_STATES);
  // A draft has nothing queued; a handed-over blast has its counts, and every queued recipient has exactly one delivery state.
  if (status === 'DRAFT' && (queuedAt !== null || cancelledAt !== null || sendAt !== null || recipientCount !== null || outcomes || deliveries)) invalid();
  if (status === 'CANCELLED' && cancelledAt === null) invalid();
  if (status === 'QUEUED' && cancelledAt !== null) invalid();
  if (status !== 'DRAFT') {
    if (!sent || recipientCount === null || !outcomes || !deliveries || outcomes.QUEUED !== recipientCount) invalid();
    if (Object.values(deliveries).reduce((a, b) => a + b, 0) !== recipientCount) invalid();
  }
  return Object.freeze({
    blastId: uuid(row.blastId), name: row.name, channel, subject: row.subject as string | null, body: row.body, audience: audience(row.audience), status,
    version: count(row.version, 1, 999_999_999), sendAt, queuedAt, cancelledAt, recipientCount, outcomes, deliveries,
    createdAt: instant(row.createdAt), updatedAt: instant(row.updatedAt),
  });
}
export function verifySchoolBlastList(value: unknown): SchoolBlastSummary[] {
  if (!Array.isArray(value) || value.length > SCHOOL_BLAST_LIMITS.list) invalid();
  const list = value.map(item => {
    const row = record(item, ['blastId', 'name', 'channel', 'status', 'version', 'sendAt', 'queuedAt', 'recipientCount', 'updatedAt']);
    const status = oneOf(row.status, SCHOOL_BLAST_STATUSES);
    const recipientCount = row.recipientCount === null ? null : count(row.recipientCount, 0, SCHOOL_BLAST_LIMITS.recipients);
    if ((status === 'DRAFT') !== (recipientCount === null) || !schoolBlastNameOk(row.name)) invalid();
    return Object.freeze({ blastId: uuid(row.blastId), name: row.name, channel: oneOf(row.channel, SCHOOL_BLAST_CHANNELS), status,
      version: count(row.version, 1, 999_999_999), sendAt: nullableInstant(row.sendAt), queuedAt: nullableInstant(row.queuedAt), recipientCount,
      updatedAt: instant(row.updatedAt) });
  });
  if (new Set(list.map(b => b.blastId)).size !== list.length) invalid();
  return list;
}
export function verifySchoolBlastAudience(value: unknown, expected: Readonly<{ blastId: string }>): SchoolBlastAudiencePreview {
  const row = record(value, ['blastId', 'version', 'channel', 'matched', 'outcomes', 'sample']);
  const channel = oneOf(row.channel, SCHOOL_BLAST_CHANNELS);
  const outcomes = counts(row.outcomes, SCHOOL_BLAST_OUTCOMES);
  let sample: SchoolBlastAudiencePreview['sample'] = null;
  if (row.sample !== null) {
    const s = record(row.sample, ['firstName', 'subject', 'body']);
    if (typeof s.firstName !== 'string' || s.firstName.length > 200 || typeof s.body !== 'string' || s.body.length < 1 || s.body.length > 4000) invalid();
    if (channel === 'EMAIL' ? typeof s.subject !== 'string' || s.subject.length < 1 || s.subject.length > 150 : s.subject !== null) invalid();
    sample = Object.freeze({ firstName: s.firstName, subject: s.subject as string | null, body: s.body });
  }
  if ((sample === null) !== (outcomes.QUEUED === 0) || Object.values(outcomes).reduce((a, b) => a + b, 0) !== row.matched) invalid();
  const blastId = uuid(row.blastId);
  if (blastId !== expected.blastId.toLowerCase()) invalid();
  return Object.freeze({ blastId, version: count(row.version, 1, 999_999_999), channel, matched: count(row.matched, 0, 1_000_000), outcomes, sample });
}
export function verifySchoolBlastRecipients(value: unknown, expected: Readonly<{ blastId: string }>): SchoolBlastRecipients {
  const row = record(value, ['blastId', 'channel', 'status', 'items']);
  const blastId = uuid(row.blastId);
  if (blastId !== expected.blastId.toLowerCase()) invalid();
  const status = oneOf(row.status, SCHOOL_BLAST_STATUSES);
  if (!Array.isArray(row.items) || row.items.length > SCHOOL_BLAST_LIMITS.recipients || (status === 'DRAFT' && row.items.length > 0)) invalid();
  const items = row.items.map(item => {
    const r = record(item, ['personId', 'name', 'outcome', 'messageId', 'delivery', 'failureCode']);
    const outcome = oneOf(r.outcome, SCHOOL_BLAST_OUTCOMES);
    if (typeof r.name !== 'string' || r.name.length > 200 || CONTROL.test(r.name)) invalid();
    const queued = outcome === 'QUEUED';
    if (queued !== (r.messageId !== null) || queued !== (r.delivery !== null)) invalid();
    if (r.failureCode !== null && (!queued || typeof r.failureCode !== 'string' || r.failureCode.length < 1 || r.failureCode.length > 80 || CONTROL.test(r.failureCode))) invalid();
    return Object.freeze({ personId: uuid(r.personId), name: r.name, outcome, messageId: queued ? uuid(r.messageId) : null,
      delivery: queued ? oneOf(r.delivery, SCHOOL_BLAST_DELIVERY_STATES) : null, failureCode: r.failureCode as string | null });
  });
  if (new Set(items.map(i => i.personId)).size !== items.length) invalid();
  const messages = items.flatMap(i => i.messageId ? [i.messageId] : []);
  if (new Set(messages).size !== messages.length) invalid();
  return Object.freeze({ blastId, channel: oneOf(row.channel, SCHOOL_BLAST_CHANNELS), status, items: Object.freeze(items) as SchoolBlastRecipient[] });
}
/** 0792: a sent blast's email opens: how many recipients opened, and who first opened when (at most 2000, earliest first). */
export interface SchoolBlastOpens { blastId: string; channel: SchoolBlastChannel; opened: number; items: Array<{ personId: string; openedAt: string }> }
const OPEN_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export function verifySchoolBlastOpens(value: unknown, expected: Readonly<{ blastId: string }>): SchoolBlastOpens {
  const row = record(value, ['blastId', 'channel', 'opened', 'items']);
  const blastId = uuid(row.blastId);
  if (blastId !== expected.blastId.toLowerCase()) invalid();
  const channel = oneOf(row.channel, SCHOOL_BLAST_CHANNELS);
  const opened = count(row.opened, 0, 1_000_000);
  if (!Array.isArray(row.items) || row.items.length > SCHOOL_BLAST_LIMITS.recipients || row.items.length > opened
    || (row.items.length < opened && row.items.length !== SCHOOL_BLAST_LIMITS.recipients) || (channel !== 'EMAIL' && opened > 0)) invalid();
  const items = row.items.map(item => {
    const r = record(item, ['personId', 'openedAt']);
    if (typeof r.openedAt !== 'string' || !OPEN_TIME.test(r.openedAt) || Number.isNaN(Date.parse(r.openedAt))) invalid();
    return Object.freeze({ personId: uuid(r.personId), openedAt: r.openedAt as string });
  });
  if (new Set(items.map(i => i.personId)).size !== items.length) invalid();
  return Object.freeze({ blastId, channel, opened, items: Object.freeze(items) as SchoolBlastOpens['items'] });
}
export function verifySchoolBlastReceipt(value: unknown, expected: Readonly<{ blastId?: string | null; version: number; status: SchoolBlastStatus }>): SchoolBlastReceipt {
  const row = record(value, ['blast', 'replayed']);
  if (typeof row.replayed !== 'boolean') invalid();
  const blast = verifySchoolBlast(row.blast);
  if (blast.version !== expected.version || blast.status !== expected.status) invalid();
  if (expected.blastId && blast.blastId !== expected.blastId.toLowerCase()) invalid();
  return Object.freeze({ blast, replayed: row.replayed });
}
