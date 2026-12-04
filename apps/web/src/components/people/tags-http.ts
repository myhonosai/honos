import { CONTACT_TAG_ADD_COMMAND, CONTACT_TAG_LIMITS, CONTACT_TAG_LOOKUP_COMMAND, CONTACT_TAG_REMOVE_COMMAND, accountUuid, contactTagOk,
  validateContactTagInput, validateContactTagLookupInput, verifyContactTagChange, verifyContactTagLookup, verifyPersonContactTags,
  type ContactTagChange, type PersonContactTags } from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';
import type { PeopleScope } from './http';

/**
 * Contact tags (0416) on the Contacts page: the existing same-origin reads and human commands, nothing new. The server
 * re-proves the school, the person and contact.tag.read / contact.tag.manage on every call; ids here are selectors only.
 */
export type TagFailure = 'DENIED' | 'SESSION' | 'LIMIT' | 'INVALID' | 'UNKNOWN';
export class TagError extends Error { constructor(readonly kind: TagFailure) { super(kind); } }
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const base = (scope: PeopleScope) => `/api/v1/organizations/${accountUuid(scope.organizationId)}/schools/${accountUuid(scope.schoolId)}`;

async function call(path: string, signal: AbortSignal | undefined, command?: { name: string; body: string; key?: string }): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', ...(signal ? { signal } : {}),
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name,
        ...(command.key ? { 'Idempotency-Key': command.key } : {}) } : {}) },
      ...(command ? { body: command.body } : {}) });
  } catch (error) { if (signal?.aborted) throw error; throw new TagError('UNKNOWN'); }
  signal?.throwIfAborted();
  if (response.status === 401) { reportConfirmedSessionInvalidation(); throw new TagError('SESSION'); }
  if (response.status === 403) throw new TagError('DENIED');
  if (response.status === 422) throw new TagError('LIMIT');
  if (response.status === 400) throw new TagError('INVALID');
  if (response.status !== 200 || response.redirected || !JSON_TYPE.test(response.headers.get('content-type') ?? '')) throw new TagError('UNKNOWN');
  let body: unknown;
  try { body = await response.json(); } catch { throw new TagError('UNKNOWN'); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(body, 'data')) throw new TagError('UNKNOWN');
  return (body as { data: unknown }).data;
}
const verified = <T>(read: () => T): T => { try { return read(); } catch { throw new TagError('UNKNOWN'); } };
const newKey = () => globalThis.crypto.randomUUID();

/** True when the text is a tag the server accepts (letters, numbers, spaces, - and _; up to 40). */
export const tagOk = (tag: string): boolean => contactTagOk(tag.trim());

export const tagsApi = {
  /** The tags of up to 200 shown contacts, in one read. */
  async lookup(scope: PeopleScope, personIds: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, readonly string[]>> {
    const ids = [...new Set(personIds.map(id => accountUuid(id)))].slice(0, CONTACT_TAG_LIMITS.lookupMax);
    if (!ids.length) return new Map();
    const input = validateContactTagLookupInput({ personIds: ids });
    const data = await call(`${base(scope)}/contact-tags/lookup`, signal, { name: CONTACT_TAG_LOOKUP_COMMAND, body: JSON.stringify(input) });
    const asked = new Set(ids);
    return verified(() => {
      const out = new Map<string, readonly string[]>();
      for (const p of verifyContactTagLookup(data).people) { const id = p.personId.toLowerCase(); if (!asked.has(id)) throw new Error('drift'); out.set(id, p.tags); }
      return out;
    });
  },
  /** One contact's tags, with who added each (staff or an automation). */
  async person(scope: PeopleScope, personId: string, signal: AbortSignal): Promise<PersonContactTags> {
    const id = accountUuid(personId);
    const data = await call(`${base(scope)}/people/${id}/tags`, signal);
    return verified(() => { const tags = verifyPersonContactTags(data); if (tags.personId.toLowerCase() !== id) throw new Error('drift'); return tags; });
  },
  /** Adds or removes one tag on one contact; a fresh key per press. */
  async change(scope: PeopleScope, personId: string, tag: string, add: boolean): Promise<ContactTagChange> {
    const id = accountUuid(personId);
    let input; try { input = validateContactTagInput({ tag: tag.trim() }); } catch { throw new TagError('INVALID'); }
    const data = await call(`${base(scope)}/people/${id}/tags${add ? '' : '/remove'}`, undefined,
      { name: add ? CONTACT_TAG_ADD_COMMAND : CONTACT_TAG_REMOVE_COMMAND, body: JSON.stringify(input), key: newKey() });
    return verified(() => { const change = verifyContactTagChange(data); if (change.personId.toLowerCase() !== id) throw new Error('drift'); return change; });
  },
};
export type TagsApi = typeof tagsApi;

/** Runs one tag change per contact, one after another, and counts what changed, was already so, or failed. */
export async function bulkTag(api: Pick<TagsApi, 'change'>, scope: PeopleScope, personIds: readonly string[], tag: string, add: boolean,
  onProgress?: (done: number) => void): Promise<Readonly<{ changed: number; same: number; failed: number; denied: boolean; tags: ReadonlyMap<string, readonly string[]> }>> {
  let changed = 0, same = 0, failed = 0, denied = false, done = 0;
  const tags = new Map<string, readonly string[]>();
  for (const personId of personIds) {
    try {
      const result = await api.change(scope, personId, tag, add);
      if (result.changed) changed++; else same++;
      tags.set(personId.toLowerCase(), result.tags.map(t => t.tag));
    } catch (error) {
      failed++;
      if (error instanceof TagError && (error.kind === 'DENIED' || error.kind === 'SESSION')) { denied = true; failed += personIds.length - done - 1; break; }
    }
    done++; onProgress?.(done);
  }
  return { changed, same, failed, denied, tags };
}
