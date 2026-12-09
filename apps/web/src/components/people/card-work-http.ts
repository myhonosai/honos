import { accountClosed, accountUuid, validateContactNoteChangeInput, validateContactNoteChangeResult, validateContactTaskAssignInput,
  validateContactTaskChangeInput, validateContactTaskChangeResult, validateContactWork, type ContactNoteChangeInput, type ContactTaskAssignInput,
  type ContactTaskChangeInput, type ContactWork } from '@hon/contracts';
import { PersonRecordError, codeOf, exchange, personErrorFor } from './http';

/**
 * 0730 notes and follow-up tasks on one contact of the selected school. The server decides authority from the verified
 * session (people read, plus people update to change); the browser names the school and person, and each change is one
 * closed body with the person-record human-command marker and its own idempotency key. Nothing is sent to anyone.
 */
export type Owned = () => boolean;
const errorFor = (status: number, code: string | null) =>
  status === 404 && (code === 'CONTACT_NOTE_UNAVAILABLE' || code === 'CONTACT_TASK_UNAVAILABLE') ? new PersonRecordError('CONFLICT', code) : personErrorFor(status, code);

async function command<T>(path: string, body: unknown, key: string, signal: AbortSignal, owned: Owned, verify: (v: unknown) => T): Promise<T> {
  let r: { status: number; value: unknown };
  try { r = await exchange(path, signal, { path, body: JSON.stringify(body), key, owned }); }
  catch (error) { if (error instanceof PersonRecordError) throw error; throw new PersonRecordError('UNKNOWN'); }
  if (r.status !== 200) throw errorFor(r.status, codeOf(r.value));
  try { return verify(accountClosed(r.value, ['data']).data); } catch { throw new PersonRecordError('UNKNOWN'); }
}

export const workApi = {
  async read(schoolId: string, personId: string, signal: AbortSignal): Promise<ContactWork> {
    let path: string;
    try { path = `/api/v1/school/schools/${accountUuid(schoolId).toLowerCase()}/people/${accountUuid(personId).toLowerCase()}/work`; } catch { throw new PersonRecordError('INVALID'); }
    const { status, value } = await exchange(path, signal);
    if (status !== 200) throw errorFor(status, codeOf(value));
    try { return validateContactWork(accountClosed(value, ['data']).data, personId); } catch { throw new PersonRecordError('UNKNOWN'); }
  },
  /** One note change. The same key and body replay the saved answer; nothing is applied twice. */
  async note(input: ContactNoteChangeInput, key: string, signal: AbortSignal, owned: Owned): Promise<ContactWork> {
    let body: ContactNoteChangeInput;
    try { body = validateContactNoteChangeInput(input); accountUuid(key); } catch { throw new PersonRecordError('INVALID'); }
    return command('/api/v1/school/people/notes', body, key, signal, owned, v => validateContactNoteChangeResult(v, body.personId).work);
  },
  async task(input: ContactTaskChangeInput, key: string, signal: AbortSignal, owned: Owned): Promise<ContactWork> {
    let body: ContactTaskChangeInput;
    try { body = validateContactTaskChangeInput(input); accountUuid(key); } catch { throw new PersonRecordError('INVALID'); }
    return command('/api/v1/school/people/tasks', body, key, signal, owned, v => validateContactTaskChangeResult(v, body.personId).work);
  },
  /** 0769: give an open task to a staff member (or to nobody). The server checks the assignee can see contacts here. */
  async assign(input: ContactTaskAssignInput, key: string, signal: AbortSignal, owned: Owned): Promise<ContactWork> {
    let body: ContactTaskAssignInput;
    try { body = validateContactTaskAssignInput(input); accountUuid(key); } catch { throw new PersonRecordError('INVALID'); }
    return command('/api/v1/school/people/tasks/assign', body, key, signal, owned, v => validateContactTaskChangeResult(v, body.personId).work);
  },
};
export type WorkApi = typeof workApi;

/** A date-and-time box value (the viewer's own clock) as the exact UTC instant the server takes; empty is no due time. */
export function dueFromLocal(value: string): string | null | 'INVALID' {
  if (!value.trim()) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'INVALID';
  const iso = d.toISOString();
  return iso < '2000-01-01' || iso >= '2100-01-01' ? 'INVALID' : iso;
}
