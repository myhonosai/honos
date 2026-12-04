/**
 * New text or email (Texts & email page, docs/architecture/SCHOOL_APP_TARGET_LAYOUT.md L4). Two existing human commands
 * (0047): create one DRAFT, then queue it with the version the server returned. The server checks the school permission and
 * the contact's current consent for the channel at queue time. Nothing here delivers; HON's delivery worker sends queued
 * messages only where delivery is turned on.
 */
import { CHECKOUT_CONTACT_LINK, CHECKOUT_CONTACT_MARKER, CHECKOUT_CONTACT_MAX, verifySchoolCheckoutContactLink, verifySchoolContactMergeRead, type SchoolContactMergeValues } from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

export type ComposeScope = Readonly<{ organizationId: string; schoolId: string }>;
export type ComposeChannel = 'SMS' | 'EMAIL';
export type ComposeDraft = Readonly<{ messageId: string; version: number }>;
export const COMPOSE_MAX = 4000;
/** An email subject (TE1): trimmed, 1-150 characters, one line, checked again by the API and the 0423 column. */
export const COMPOSE_SUBJECT_MAX = 150;

/** The server refused for a definite reason: nothing more happened, and a retry is a new message. */
export class ComposeRefusal extends Error {
  constructor(readonly reason: 'CONSENT' | 'ACCESS' | 'INVALID' | 'CONFLICT' | 'NOT_DRAFT' | 'LINK') { super(reason); }
}
/** The outcome is unknown: only the same step with the same key may be retried. */
export class ComposeUncertain extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const base = (scope: ComposeScope) =>
  `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/communications/messages`;

const LINE_CONTROL = /[\u0000-\u001f\u007f]/;
export function composeSubjectOk(subject: string): boolean {
  return subject.length >= 1 && subject.length <= COMPOSE_SUBJECT_MAX && subject.trim() === subject && !LINE_CONTROL.test(subject);
}
/** Local syntax only; the server owns permission, consent and the recipient. An email needs a subject; a text never has one. */
export function composeOk(personId: string, channel: string, content: string, subject: string | null = null): boolean {
  return UUID.test(personId) && (channel === 'SMS' || channel === 'EMAIL') && content.trim().length > 0 && content.length <= COMPOSE_MAX && !CONTROL.test(content)
    && (channel === 'EMAIL' ? subject !== null && composeSubjectOk(subject) : subject === null);
}

async function post(path: string, key: string, body: unknown): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(path, { method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body) });
  } catch { throw new ComposeUncertain('No answer came back.'); }
  let value: unknown = null;
  if (/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) value = await response.json().catch(() => null);
  const code = value && typeof value === 'object' && !Array.isArray(value) ? (value as { code?: unknown }).code : undefined;
  if (response.status === 401) { reportConfirmedSessionInvalidation(); throw new ComposeRefusal('ACCESS'); }
  if (response.status === 403) throw new ComposeRefusal(code === 'COMMUNICATION_CONSENT_REQUIRED' ? 'CONSENT' : 'ACCESS');
  if (response.status === 400 || response.status === 404) throw new ComposeRefusal('INVALID');
  if (response.status === 409 && code === 'VERSION_CONFLICT') throw new ComposeRefusal('CONFLICT');
  // No longer a draft: after a retry this usually means the first attempt already queued it, so it must not read as "write it again".
  if (response.status === 409 && code === 'MESSAGE_NOT_DRAFT') throw new ComposeRefusal('NOT_DRAFT');
  if (!response.ok || !value || typeof value !== 'object' || Array.isArray(value)) throw new ComposeUncertain('The answer could not be checked.');
  return value as Record<string, unknown>;
}
function message(value: Record<string, unknown>, expect: Readonly<{ lifecycle: 'DRAFT' | 'QUEUED'; personId?: string; channel?: ComposeChannel; messageId?: string; subject?: string }>): ComposeDraft {
  const data = value.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object' || typeof data.id !== 'string' || !UUID.test(data.id) || !Number.isSafeInteger(data.version) || (data.version as number) < 1
    || data.lifecycle !== expect.lifecycle || (expect.personId && String(data.recipientPersonId).toLowerCase() !== expect.personId.toLowerCase())
    || (expect.channel && data.channel !== expect.channel) || (expect.messageId && data.id.toLowerCase() !== expect.messageId.toLowerCase())
    || (expect.subject !== undefined && data.emailSubject !== expect.subject)) {
    throw new ComposeUncertain('The answer did not match this message.');
  }
  return Object.freeze({ messageId: data.id, version: data.version as number });
}

/** Step 1: one DRAFT for one contact and channel; an email carries its subject, and the answer must carry the same one. */
export async function createDraft(scope: ComposeScope, personId: string, channel: ComposeChannel, content: string, key: string, subject: string | null = null): Promise<ComposeDraft> {
  if (!composeOk(personId, channel, content, subject)) throw new ComposeRefusal('INVALID');
  const body = { recipientPersonId: personId.toLowerCase(), channel, content, ...(subject === null ? {} : { emailSubject: subject }) };
  return message(await post(base(scope), key, body), { lifecycle: 'DRAFT', personId, channel, ...(subject === null ? {} : { subject }) });
}
/** Step 2: queue that exact DRAFT at the version the server returned. */
export async function queueDraft(scope: ComposeScope, draft: ComposeDraft, key: string): Promise<ComposeDraft> {
  if (!UUID.test(draft.messageId)) throw new ComposeRefusal('INVALID');
  return message(await post(`${base(scope)}/${draft.messageId.toLowerCase()}/queue`, key, { expectedVersion: draft.version }), { lifecycle: 'QUEUED', messageId: draft.messageId });
}

/**
 * MT2 (0732): the contact merge tag values for one contact (people.read, checked by the server). A plain same-origin GET
 * with no key; anything but a verified answer reads as null, and the composer then refuses to send those tags.
 */
export async function loadContactMergeValues(scope: ComposeScope, personId: string, signal?: AbortSignal): Promise<SchoolContactMergeValues | null> {
  if (!UUID.test(personId)) return null;
  try {
    const response = await fetch(`/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/contacts/${personId.toLowerCase()}/merge-values`,
      { method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
    if (response.status === 401) { reportConfirmedSessionInvalidation(); return null; }
    if (response.status !== 200) return null;
    const read = verifySchoolContactMergeRead(((await response.json()) as { data?: unknown })?.data);
    return read.personId === personId.toLowerCase() ? read.values : null;
  } catch { return null; }
}

/**
 * MT3 (0739): puts this person's own token into each personal checkout link (`/checkout/<publicId>?c={{contact}}`) of the
 * text, one new token per link (POST .../contacts/:personId/checkout-link; the token is shown once). A person the server
 * cannot make a link for (no email it accepts, or a page no longer Live) gets the plain link. Any other failure refuses
 * the send (ComposeRefusal LINK) before anything is written.
 */
export async function personalizeCheckoutLinks(scope: ComposeScope, personId: string, text: string): Promise<string> {
  const ids = [...text.matchAll(CHECKOUT_CONTACT_LINK)].map(m => m[1]!);
  if (ids.length === 0) return text;
  if (!UUID.test(personId) || ids.length > CHECKOUT_CONTACT_MAX) throw new ComposeRefusal('LINK');
  let out = text;
  for (const publicId of ids) {
    let token: string | null = null;
    try {
      const response = await fetch(`/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/contacts/${personId.toLowerCase()}/checkout-link`,
        { method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Hon-Human-Command': 'people.contact.checkout_link' }, body: JSON.stringify({ publicId }) });
      if (response.status === 401) { reportConfirmedSessionInvalidation(); throw new ComposeRefusal('ACCESS'); }
      if (response.status === 201) token = verifySchoolCheckoutContactLink(((await response.json()) as { data?: unknown })?.data).token;
      else {
        const code = ((await response.json().catch(() => null)) as { code?: unknown } | null)?.code;
        if (code !== 'CONTACT_NO_EMAIL' && code !== 'CHECKOUT_NOT_LIVE') throw new ComposeRefusal(response.status === 403 ? 'ACCESS' : 'LINK');
      }
    } catch (error) { if (error instanceof ComposeRefusal) throw error; throw new ComposeRefusal('LINK'); }
    const marker = `/checkout/${publicId}?c=${CHECKOUT_CONTACT_MARKER}`;
    out = out.replace(marker, token ? `/checkout/${publicId}?c=${token}` : `/checkout/${publicId}`);
  }
  return out;
}
