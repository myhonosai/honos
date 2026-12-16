import {
  accountUuid, validateDismissSchoolContactDuplicate, verifyDismissSchoolContactDuplicateReceipt, verifySchoolContactDuplicates,
  type DismissSchoolContactDuplicateReceipt, type SchoolContactDuplicates,
} from '@hon/contracts';
import { PersonRecordError, codeOf, exchange, type PeopleScope } from './http';

/**
 * Contact duplicates (0794). The list is one same-origin GET with no key and no command header; "Not the same person" is a
 * POST with its own human command and a key the caller keeps, so an unknown outcome can be sent again unchanged. The server
 * resolves the school from the verified session and needs people.merge for both. Merging itself is the 0523 merge.
 */
export type ContactDuplicateErrorKind = 'SESSION' | 'DENIED' | 'MISSING' | 'INVALID' | 'BUSY' | 'UNKNOWN';
export class ContactDuplicateError extends Error {
  constructor(readonly kind: ContactDuplicateErrorKind) { super(kind); }
}
export const CONTACT_DUPLICATE_DISMISS_COMMAND = 'people.contact.duplicates.dismiss';
/** Only an answer that proves nothing was saved lets the caller drop the kept key. */
export const keepDuplicateDismissForRetry = (error: unknown): boolean =>
  !(error instanceof ContactDuplicateError) || error.kind === 'UNKNOWN' || error.kind === 'BUSY';

function failure(status: number, value: unknown): ContactDuplicateError {
  const code = codeOf(value);
  if (status === 403) return new ContactDuplicateError('DENIED');
  if (status === 404) return new ContactDuplicateError('MISSING');
  if (status === 409 && code === 'SCHOOL_CONTACT_CONFLICT') return new ContactDuplicateError('BUSY');
  if (status === 400) return new ContactDuplicateError('INVALID');
  return new ContactDuplicateError('UNKNOWN');
}
const path = (scope: PeopleScope, tail = '') =>
  `/api/v1/organizations/${accountUuid(scope.organizationId)}/schools/${accountUuid(scope.schoolId)}/contact-duplicates${tail}`;
const dataOf = (value: unknown): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data')) throw new Error('shape');
  return (value as { data: unknown }).data;
};
async function run<T>(to: string, signal: AbortSignal, verify: (data: unknown) => T, command?: { body: object; key: string; owned: () => boolean }): Promise<T> {
  let answer: { status: number; value: unknown };
  try {
    answer = await exchange(to, signal, command ? { path: to, body: JSON.stringify(command.body), key: command.key, owned: command.owned, command: CONTACT_DUPLICATE_DISMISS_COMMAND } : undefined);
  } catch (error) {
    if (error instanceof PersonRecordError && error.kind === 'SESSION') throw new ContactDuplicateError('SESSION');
    throw new ContactDuplicateError('UNKNOWN');
  }
  const ok = command ? answer.status === 200 || answer.status === 201 : answer.status === 200;
  if (!ok) throw failure(answer.status, answer.value);
  try { return verify(dataOf(answer.value)); } catch { throw new ContactDuplicateError('UNKNOWN'); }
}

export const contactDuplicatesApi = {
  list(scope: PeopleScope, signal: AbortSignal): Promise<SchoolContactDuplicates> {
    return run(path(scope), signal, verifySchoolContactDuplicates);
  },
  dismiss(scope: PeopleScope, personIds: readonly [string, string], key: string, signal: AbortSignal, owned: () => boolean): Promise<DismissSchoolContactDuplicateReceipt> {
    let body;
    try { body = validateDismissSchoolContactDuplicate({ personIds: personIds.map(x => x.toLowerCase()) }); } catch { return Promise.reject(new ContactDuplicateError('INVALID')); }
    return run(path(scope, '/dismiss'), signal, data => verifyDismissSchoolContactDuplicateReceipt(data, body), { body, key, owned });
  },
};
export type ContactDuplicatesApi = typeof contactDuplicatesApi;
