/**
 * 0788: a card-update link the school sends a family. The family opens it on a phone or computer, with no HON account,
 * and adds or replaces the card the school keeps on file on the processor's own page. The link works once and for 14 days;
 * the browser makes the 256-bit token and the database keeps only its SHA-256. Nothing here charges anyone.
 */
export const SCHOOL_PAY_CARD_LINK_TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const SCHOOL_PAY_CARD_LINK_CONFIRMATION = 'I_CONFIRM_SEND_CARD_LINK' as const;
export const SCHOOL_PAY_CARD_LINK_CHANNELS = ['EMAIL', 'SMS'] as const;
export type SchoolPayCardLinkChannel = (typeof SCHOOL_PAY_CARD_LINK_CHANNELS)[number];
export const SCHOOL_PAY_CARD_LINK_STATES = ['OPEN', 'USED', 'REPLACED', 'EXPIRED'] as const;
export type SchoolPayCardLinkState = (typeof SCHOOL_PAY_CARD_LINK_STATES)[number];
export const SCHOOL_PAY_CARD_LINK_OUTCOMES = ['QUEUED', 'NO_CONSENT', 'NO_ADDRESS'] as const;
export type SchoolPayCardLinkOutcome = (typeof SCHOOL_PAY_CARD_LINK_OUTCOMES)[number];
/** The consent text the family page shows before the processor page (the web copy carries the same id). */
export const SCHOOL_PAY_CARD_LINK_CONSENT_VERSION = 'card-link-v1';
export const SCHOOL_PAY_CARD_LINK_START_RESULTS = ['STARTED', 'GONE', 'LIMIT', 'CHANGED', 'INVALID', 'UNAVAILABLE'] as const;
export type SchoolPayCardLinkStartResult = (typeof SCHOOL_PAY_CARD_LINK_START_RESULTS)[number];
/** INCOMPLETE: the processor page was left before the card was saved; the family can start again. */
export const SCHOOL_PAY_CARD_LINK_FINISH_RESULTS = ['SAVED', 'ALREADY_SAVED', 'GONE', 'EXPIRED', 'CHANGED', 'INVALID', 'INCOMPLETE', 'UNAVAILABLE'] as const;
export type SchoolPayCardLinkFinishResult = (typeof SCHOOL_PAY_CARD_LINK_FINISH_RESULTS)[number];

export interface SchoolPayCardLink {
  linkId: string; billingAccountId: string; recipientPersonId: string; state: SchoolPayCardLinkState; opened: boolean;
  createdAt: string; expiresAt: string; closedAt: string | null; version: number;
}
export interface SchoolPayCardLinks { billingAccountId: string; available: boolean; links: SchoolPayCardLink[] }
export interface SchoolPayCardLinkDelivery { channel: SchoolPayCardLinkChannel; outcome: SchoolPayCardLinkOutcome; messageId: string | null }
export interface SchoolPayCardLinkSendReceipt { link: SchoolPayCardLink; replacedLinkId: string | null; deliveries: SchoolPayCardLinkDelivery[] }
export interface SendSchoolPayCardLinkInput { channels: SchoolPayCardLinkChannel[]; token: string; confirmation: typeof SCHOOL_PAY_CARD_LINK_CONFIRMATION }

export interface SchoolPayCardLinkCurrentMethod { kind: 'CARD' | 'US_BANK_ACCOUNT'; brand: string; last4: string; expMonth: number | null; expYear: number | null }
export type SchoolPayCardLinkView =
  | { state: 'OPEN'; schoolName: string; payerGivenName: string; expiresAt: string; available: boolean; currentMethod: SchoolPayCardLinkCurrentMethod | null }
  | { state: Exclude<SchoolPayCardLinkState, 'OPEN'>; schoolName: string };
/** API only: where to open the processor's card page. Never sent to a browser. */
export type SchoolPayCardLinkTarget =
  | { available: false; limit?: true }
  | { available: true; billingAccountId: string; connectionId: string; providerCode: string; mode: 'TEST' | 'LIVE'; accountRef: string; customerRef: string | null };
/** API only: the processor references of one setup of an open link. */
export type SchoolPayCardLinkSetup =
  | { state: 'USED' }
  | { state: 'PENDING' | 'COMPLETED' | 'SUPERSEDED'; setupId: string; version: number; setupRef: string; providerCode: string; mode: 'TEST' | 'LIVE'; accountRef: string; customerRef: string };
export interface FinishSchoolPayCardLinkInput { setupId: string; setupState: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PROVIDER_REF = /^[A-Za-z0-9_:-]{3,100}$/;
const ACCOUNT_REF = /^[A-Za-z0-9_-]{3,100}$/;
const PROVIDER_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;
const SETUP_STATE = /^[A-Za-z0-9_-]{32,128}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

function invalid(): never { throw new Error('Invalid card link data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.prototype.hasOwnProperty.call(row, key))) invalid();
  return row;
}
function uuid(value: unknown): string { if (typeof value !== 'string' || !UUID.test(value)) invalid(); return value.toLowerCase(); }
function count(value: unknown, minimum: number, maximum = 999_999_999): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum || value > maximum) invalid();
  return value;
}
function instant(value: unknown): string {
  if (typeof value !== 'string' || !INSTANT.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) invalid();
  return value;
}
function text(value: unknown, maximum: number, minimum = 1): string {
  if (typeof value !== 'string' || value.length < minimum || value.length > maximum || CONTROL.test(value)) invalid();
  return value;
}
function matching(value: unknown, pattern: RegExp): string { if (typeof value !== 'string' || !pattern.test(value)) invalid(); return value; }
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T { if (typeof value !== 'string' || !allowed.includes(value as T)) invalid(); return value as T; }
function bool(value: unknown): boolean { if (typeof value !== 'boolean') invalid(); return value; }
function nullable<T>(value: unknown, read: (value: unknown) => T): T | null { return value === null ? null : read(value); }
function channels(value: unknown): SchoolPayCardLinkChannel[] {
  if (!Array.isArray(value) || value.length > 2) invalid();
  const list = value.map(v => oneOf(v, SCHOOL_PAY_CARD_LINK_CHANNELS));
  if (new Set(list).size !== list.length) invalid();
  return [...list].sort();
}

/** Staff send: channels may be empty (copy the link only). */
export function validateSendSchoolPayCardLinkInput(value: unknown): SendSchoolPayCardLinkInput {
  const row = record(value, ['channels', 'token', 'confirmation']);
  if (row.confirmation !== SCHOOL_PAY_CARD_LINK_CONFIRMATION) invalid();
  return { channels: channels(row.channels), token: matching(row.token, SCHOOL_PAY_CARD_LINK_TOKEN), confirmation: SCHOOL_PAY_CARD_LINK_CONFIRMATION };
}
export function validateFinishSchoolPayCardLinkInput(value: unknown): FinishSchoolPayCardLinkInput {
  const row = record(value, ['setupId', 'setupState']);
  return { setupId: uuid(row.setupId), setupState: matching(row.setupState, SETUP_STATE) };
}
/** The family's setup start carries only the consent version it showed. */
export function validateStartSchoolPayCardLinkInput(value: unknown): { consentTextVersion: typeof SCHOOL_PAY_CARD_LINK_CONSENT_VERSION } {
  const row = record(value, ['consentTextVersion']);
  if (row.consentTextVersion !== SCHOOL_PAY_CARD_LINK_CONSENT_VERSION) invalid();
  return { consentTextVersion: SCHOOL_PAY_CARD_LINK_CONSENT_VERSION };
}

export function verifySchoolPayCardLink(value: unknown, billingAccountId?: string): SchoolPayCardLink {
  const row = record(value, ['linkId', 'billingAccountId', 'recipientPersonId', 'state', 'opened', 'createdAt', 'expiresAt', 'closedAt', 'version']);
  const link: SchoolPayCardLink = {
    linkId: uuid(row.linkId), billingAccountId: uuid(row.billingAccountId), recipientPersonId: uuid(row.recipientPersonId),
    state: oneOf(row.state, SCHOOL_PAY_CARD_LINK_STATES), opened: bool(row.opened), createdAt: instant(row.createdAt), expiresAt: instant(row.expiresAt),
    closedAt: nullable(row.closedAt, instant), version: count(row.version, 1),
  };
  const closed = link.state === 'USED' || link.state === 'REPLACED';
  if (closed !== (link.closedAt !== null) || Math.abs(Date.parse(link.expiresAt) - Date.parse(link.createdAt) - 14 * 86_400_000) > 3_600_000) invalid();
  if (billingAccountId !== undefined && link.billingAccountId !== billingAccountId.toLowerCase()) invalid();
  return link;
}
export function verifySchoolPayCardLinks(value: unknown, billingAccountId?: string): SchoolPayCardLinks {
  const row = record(value, ['billingAccountId', 'available', 'links']);
  const payer = uuid(row.billingAccountId);
  if ((billingAccountId !== undefined && payer !== billingAccountId.toLowerCase()) || !Array.isArray(row.links) || row.links.length > 5) invalid();
  const links = row.links.map(l => verifySchoolPayCardLink(l, payer));
  if (new Set(links.map(l => l.linkId)).size !== links.length || links.filter(l => l.state === 'OPEN').length > 1) invalid();
  return { billingAccountId: payer, available: bool(row.available), links };
}
export function verifySchoolPayCardLinkSendReceipt(value: unknown, expect: { billingAccountId: string; channels: readonly SchoolPayCardLinkChannel[] }): SchoolPayCardLinkSendReceipt {
  const row = record(value, ['link', 'replacedLinkId', 'deliveries']);
  const link = verifySchoolPayCardLink(row.link, expect.billingAccountId);
  if (!Array.isArray(row.deliveries)) invalid();
  const deliveries = row.deliveries.map(entry => {
    const d = record(entry, ['channel', 'outcome', 'messageId']);
    const outcome = oneOf(d.outcome, SCHOOL_PAY_CARD_LINK_OUTCOMES);
    const messageId = nullable(d.messageId, uuid);
    if ((outcome === 'QUEUED') !== (messageId !== null)) invalid();
    return { channel: oneOf(d.channel, SCHOOL_PAY_CARD_LINK_CHANNELS), outcome, messageId };
  });
  if (deliveries.map(d => d.channel).sort().join() !== [...expect.channels].sort().join()) invalid();
  const replacedLinkId = nullable(row.replacedLinkId, uuid);
  if (replacedLinkId === link.linkId) invalid();
  return { link, replacedLinkId, deliveries };
}
export function verifySchoolPayCardLinkView(value: unknown): SchoolPayCardLinkView {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const state = oneOf((value as Record<string, unknown>).state, SCHOOL_PAY_CARD_LINK_STATES);
  if (state !== 'OPEN') {
    const row = record(value, ['state', 'schoolName']);
    return { state, schoolName: text(row.schoolName, 200) };
  }
  const row = record(value, ['state', 'schoolName', 'payerGivenName', 'expiresAt', 'available', 'currentMethod']);
  let currentMethod: SchoolPayCardLinkCurrentMethod | null = null;
  if (row.currentMethod !== null) {
    const m = record(row.currentMethod, ['kind', 'brand', 'last4', 'expMonth', 'expYear']);
    const kind = oneOf(m.kind, ['CARD', 'US_BANK_ACCOUNT'] as const);
    currentMethod = { kind, brand: matching(m.brand, /^[A-Z]{2,20}$/), last4: matching(m.last4, /^[0-9]{4}$/),
      expMonth: kind === 'CARD' ? count(m.expMonth, 1, 12) : (m.expMonth === null ? null : invalid()),
      expYear: kind === 'CARD' ? count(m.expYear, 2000, 2100) : (m.expYear === null ? null : invalid()) };
  }
  return { state: 'OPEN', schoolName: text(row.schoolName, 200), payerGivenName: text(row.payerGivenName, 200, 0), expiresAt: instant(row.expiresAt),
    available: bool(row.available), currentMethod };
}
export function verifySchoolPayCardLinkTarget(value: unknown): SchoolPayCardLinkTarget {
  if (value && typeof value === 'object' && (value as Record<string, unknown>).available === false) {
    if ('limit' in (value as Record<string, unknown>)) { const row = record(value, ['available', 'limit']); if (row.limit !== true) invalid(); return { available: false, limit: true }; }
    record(value, ['available']); return { available: false };
  }
  const row = record(value, ['available', 'billingAccountId', 'connectionId', 'providerCode', 'mode', 'accountRef', 'customerRef']);
  if (row.available !== true) invalid();
  return { available: true, billingAccountId: uuid(row.billingAccountId), connectionId: uuid(row.connectionId), providerCode: matching(row.providerCode, PROVIDER_CODE),
    mode: oneOf(row.mode, ['TEST', 'LIVE'] as const), accountRef: matching(row.accountRef, ACCOUNT_REF), customerRef: nullable(row.customerRef, v => matching(v, PROVIDER_REF)) };
}
export function verifySchoolPayCardLinkSetup(value: unknown): SchoolPayCardLinkSetup {
  if (value && typeof value === 'object' && (value as Record<string, unknown>).state === 'USED') { record(value, ['state']); return { state: 'USED' }; }
  const row = record(value, ['state', 'setupId', 'version', 'setupRef', 'providerCode', 'mode', 'accountRef', 'customerRef']);
  return { state: oneOf(row.state, ['PENDING', 'COMPLETED', 'SUPERSEDED'] as const), setupId: uuid(row.setupId), version: count(row.version, 1),
    setupRef: matching(row.setupRef, PROVIDER_REF), providerCode: matching(row.providerCode, PROVIDER_CODE), mode: oneOf(row.mode, ['TEST', 'LIVE'] as const),
    accountRef: matching(row.accountRef, ACCOUNT_REF), customerRef: matching(row.customerRef, PROVIDER_REF) };
}
