import {
  accountUuid, validateSaveSchoolContactField, validateSetSchoolContactFieldValues, verifySchoolContactField, verifySchoolContactFieldList,
  verifySchoolContactFieldValues, verifySchoolContactFieldValuesReceipt,
  type SaveSchoolContactFieldInput, type SchoolContactField, type SchoolContactFieldList, type SchoolContactFieldValues, type SchoolContactFieldValuesReceipt,
} from '@hon/contracts';
import { PersonRecordError, codeOf, exchange, type PeopleScope } from '../people/http';

/**
 * Contact custom fields (0793). The server resolves the school and authority from the verified session; reads need
 * people.read and changes people.update. Each change is a POST with its own human-command header and a key the caller keeps,
 * so an unknown outcome can be sent again unchanged.
 */
export type ContactFieldErrorKind =
  /** Session ended. */ 'SESSION'
  /** Not allowed at this school. */ | 'DENIED'
  /** The field or contact is gone. */ | 'MISSING'
  /** The same key (name) is already used. */ | 'KEY_TAKEN'
  /** The same label is already used. */ | 'LABEL_TAKEN'
  /** Someone changed it first: read again. */ | 'STALE'
  /** A choice still used by a contact cannot be removed. */ | 'CHOICE_IN_USE'
  /** 30 fields are already in use. */ | 'FULL'
  /** A value does not fit its field. */ | 'VALUE'
  /** The request was not accepted as sent. */ | 'INVALID'
  /** Busy: nothing saved; the same request may be sent again. */ | 'BUSY'
  /** The outcome is not known. */ | 'UNKNOWN';
export class ContactFieldError extends Error {
  constructor(readonly kind: ContactFieldErrorKind, readonly fieldKey: string | null = null) { super(kind); }
}
/** Only an answer that proves nothing was saved lets the caller drop the kept key. */
export const keepContactFieldForRetry = (error: unknown): boolean => !(error instanceof ContactFieldError) || error.kind === 'UNKNOWN' || error.kind === 'BUSY';
export const CONTACT_FIELD_COMMANDS = { save: 'people.contact_field.save', values: 'people.contact_field.values' } as const;

function failure(status: number, value: unknown): ContactFieldError {
  const code = codeOf(value);
  const key = value && typeof value === 'object' && typeof (value as { key?: unknown }).key === 'string' && /^[a-z][a-z0-9_]{0,29}$/.test((value as { key: string }).key)
    ? (value as { key: string }).key : null;
  if (status === 403) return new ContactFieldError('DENIED');
  if (status === 404) return new ContactFieldError('MISSING');
  if (status === 409 && code === 'CONTACT_FIELD_KEY_TAKEN') return new ContactFieldError('KEY_TAKEN');
  if (status === 409 && code === 'CONTACT_FIELD_LABEL_TAKEN') return new ContactFieldError('LABEL_TAKEN');
  if (status === 409 && (code === 'CONTACT_FIELD_VERSION_CONFLICT' || code === 'SCHOOL_CONTACT_VERSION_CONFLICT')) return new ContactFieldError('STALE');
  if (status === 409 && code === 'CONTACT_FIELD_CHOICE_IN_USE') return new ContactFieldError('CHOICE_IN_USE');
  if (status === 409 && code === 'CONTACT_FIELDS_FULL') return new ContactFieldError('FULL');
  if (status === 409 && code === 'SCHOOL_CONTACT_CONFLICT') return new ContactFieldError('BUSY');
  if (status === 400 && code === 'CONTACT_FIELD_VALUE_INVALID') return new ContactFieldError('VALUE', key);
  if (status === 400) return new ContactFieldError('INVALID');
  return new ContactFieldError('UNKNOWN');
}
const base = (scope: PeopleScope) => `/api/v1/organizations/${accountUuid(scope.organizationId)}/schools/${accountUuid(scope.schoolId)}`;
const dataOf = (value: unknown): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data')) throw new Error('shape');
  return (value as { data: unknown }).data;
};
async function run<T>(path: string, signal: AbortSignal, verify: (data: unknown) => T, command?: { name: string; body: object; key: string; owned: () => boolean }): Promise<T> {
  let answer: { status: number; value: unknown };
  try {
    answer = await exchange(path, signal, command ? { path, body: JSON.stringify(command.body), key: command.key, owned: command.owned, command: command.name } : undefined);
  } catch (error) {
    if (error instanceof PersonRecordError && error.kind === 'SESSION') throw new ContactFieldError('SESSION');
    throw new ContactFieldError('UNKNOWN');
  }
  const ok = command ? answer.status === 200 || answer.status === 201 : answer.status === 200;
  if (!ok) throw failure(answer.status, answer.value);
  try { return verify(dataOf(answer.value)); } catch { throw new ContactFieldError('UNKNOWN'); }
}

export const contactFieldsApi = {
  list(scope: PeopleScope, signal: AbortSignal): Promise<SchoolContactFieldList> {
    return run(`${base(scope)}/contact-fields`, signal, verifySchoolContactFieldList);
  },
  save(scope: PeopleScope, input: SaveSchoolContactFieldInput, key: string, signal: AbortSignal, owned: () => boolean): Promise<SchoolContactField> {
    let body: SaveSchoolContactFieldInput;
    try { body = validateSaveSchoolContactField(input); } catch { return Promise.reject(new ContactFieldError('INVALID')); }
    return run(`${base(scope)}/contact-fields`, signal, data => {
      const field = verifySchoolContactField(data);
      if (field.key !== body.key || field.kind !== body.kind || (body.fieldId !== null && field.fieldId !== body.fieldId)) throw new Error('other field');
      return field;
    }, { name: CONTACT_FIELD_COMMANDS.save, body, key, owned });
  },
  values(scope: PeopleScope, personId: string, signal: AbortSignal): Promise<SchoolContactFieldValues> {
    const id = accountUuid(personId);
    return run(`${base(scope)}/contacts/${id}/field-values`, signal, data => verifySchoolContactFieldValues(data, id));
  },
  setValues(scope: PeopleScope, personId: string, version: number, values: Record<string, string | null>, key: string, signal: AbortSignal,
    owned: () => boolean): Promise<SchoolContactFieldValuesReceipt> {
    let input;
    try { input = validateSetSchoolContactFieldValues({ personId: accountUuid(personId), version, values }); } catch { return Promise.reject(new ContactFieldError('INVALID')); }
    const { personId: id, ...body } = input;
    return run(`${base(scope)}/contacts/${id}/field-values`, signal, data => verifySchoolContactFieldValuesReceipt(data, input), { name: CONTACT_FIELD_COMMANDS.values, body, key, owned });
  },
};
export type ContactFieldsApi = typeof contactFieldsApi;
