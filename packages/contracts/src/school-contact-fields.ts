/**
 * Contact custom fields (0793; docs/architecture/SCHOOL_CONTACT_CUSTOM_FIELDS.md). A school's own fields (up to 30 active)
 * and each contact's values. Reads need people.read; writes need people.update too. Every shape here is exact.
 */
export const SCHOOL_CONTACT_FIELD_KINDS = ['TEXT', 'NUMBER', 'DATE', 'CHOICE', 'YES_NO'] as const;
export type SchoolContactFieldKind = typeof SCHOOL_CONTACT_FIELD_KINDS[number];
export const SCHOOL_CONTACT_FIELD_LIMITS = { active: 30, label: 60, choice: 40, choices: 30, value: 200, list: 100 } as const;
export const SCHOOL_CONTACT_FIELD_KEY = /^[a-z][a-z0-9_]{0,29}$/;
export interface SchoolContactField { fieldId: string; key: string; label: string; kind: SchoolContactFieldKind; choices: string[]; position: number; archived: boolean; version: number }
export interface SchoolContactFieldList { fields: SchoolContactField[]; canEdit: boolean }
export interface SchoolContactFieldValues { personId: string; version: number; values: Array<{ fieldId: string; key: string; value: string }> }
export interface SaveSchoolContactFieldInput { fieldId: string | null; expectedVersion: number; key: string; label: string; kind: SchoolContactFieldKind; choices: string[]; position: number; archived: boolean }
export interface SetSchoolContactFieldValuesInput { personId: string; version: number; values: Record<string, string | null> }
export interface SchoolContactFieldValuesReceipt { personId: string; version: number; changed: string[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFUSED = /[\x00-\x1F\x7F{}]/;
const invalid = (): never => { throw new Error('Invalid school contact custom field data'); };
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  const own = Object.keys(row);
  if (own.length !== keys.length || own.some(k => !keys.includes(k))) invalid();
  return row;
}
const uuid = (v: unknown): string => { if (typeof v !== 'string' || !UUID.test(v)) invalid(); return (v as string).toLowerCase(); };
const int = (v: unknown, min: number, max: number): number => { if (!Number.isSafeInteger(v) || (v as number) < min || (v as number) > max) invalid(); return v as number; };
/** A label, choice or value: trimmed, one line, no braces, 1..max characters. */
export function schoolContactFieldLineOk(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length >= 1 && [...v].length <= max && v.trim() === v && !REFUSED.test(v);
}
/** A value that fits the field (the database checks the same). */
export function schoolContactFieldValueOk(field: Pick<SchoolContactField, 'kind' | 'choices'>, v: unknown): v is string {
  if (!schoolContactFieldLineOk(v, SCHOOL_CONTACT_FIELD_LIMITS.value)) return false;
  switch (field.kind) {
    case 'NUMBER': return /^-?[0-9]{1,12}(\.[0-9]{1,4})?$/.test(v);
    case 'DATE': { if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false; const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; }
    case 'CHOICE': return field.choices.includes(v);
    case 'YES_NO': return v === 'YES' || v === 'NO';
    default: return true;
  }
}
function choicesOk(kind: SchoolContactFieldKind, choices: unknown): choices is string[] {
  if (!Array.isArray(choices) || choices.length > SCHOOL_CONTACT_FIELD_LIMITS.choices || (kind === 'CHOICE') !== (choices.length > 0)) return false;
  if (!choices.every(c => schoolContactFieldLineOk(c, SCHOOL_CONTACT_FIELD_LIMITS.choice))) return false;
  return new Set(choices.map(c => (c as string).toLowerCase())).size === choices.length;
}

export function verifySchoolContactField(value: unknown): SchoolContactField {
  const r = exact(value, ['fieldId', 'key', 'label', 'kind', 'choices', 'position', 'archived', 'version']);
  if (typeof r.key !== 'string' || !SCHOOL_CONTACT_FIELD_KEY.test(r.key) || !schoolContactFieldLineOk(r.label, SCHOOL_CONTACT_FIELD_LIMITS.label)) invalid();
  if (!SCHOOL_CONTACT_FIELD_KINDS.includes(r.kind as SchoolContactFieldKind)) invalid();
  const kind = r.kind as SchoolContactFieldKind;
  if (!choicesOk(kind, r.choices) || typeof r.archived !== 'boolean') invalid();
  return Object.freeze({ fieldId: uuid(r.fieldId), key: r.key as string, label: r.label as string, kind, choices: Object.freeze([...(r.choices as string[])]) as string[],
    position: int(r.position, 1, 30), archived: r.archived as boolean, version: int(r.version, 1, 999_999_999) });
}
export function verifySchoolContactFieldList(value: unknown): SchoolContactFieldList {
  const r = exact(value, ['fields', 'canEdit']);
  if (!Array.isArray(r.fields) || r.fields.length > SCHOOL_CONTACT_FIELD_LIMITS.list || typeof r.canEdit !== 'boolean') invalid();
  const fields = (r.fields as unknown[]).map(verifySchoolContactField);
  if (new Set(fields.map(f => f.fieldId)).size !== fields.length || new Set(fields.map(f => f.key)).size !== fields.length
    || fields.filter(f => !f.archived).length > SCHOOL_CONTACT_FIELD_LIMITS.active) invalid();
  return Object.freeze({ fields: Object.freeze(fields) as SchoolContactField[], canEdit: r.canEdit as boolean });
}
export function verifySchoolContactFieldValues(value: unknown, personId: string): SchoolContactFieldValues {
  const r = exact(value, ['personId', 'version', 'values']);
  if (uuid(r.personId) !== personId.toLowerCase() || !Array.isArray(r.values) || r.values.length > SCHOOL_CONTACT_FIELD_LIMITS.active) invalid();
  const values = (r.values as unknown[]).map(item => {
    const v = exact(item, ['fieldId', 'key', 'value']);
    if (typeof v.key !== 'string' || !SCHOOL_CONTACT_FIELD_KEY.test(v.key) || !schoolContactFieldLineOk(v.value, SCHOOL_CONTACT_FIELD_LIMITS.value)) invalid();
    return Object.freeze({ fieldId: uuid(v.fieldId), key: v.key as string, value: v.value as string });
  });
  if (new Set(values.map(v => v.key)).size !== values.length) invalid();
  return Object.freeze({ personId: personId.toLowerCase(), version: int(r.version, 1, 999_999_999), values: Object.freeze(values) as SchoolContactFieldValues['values'] });
}
export function verifySchoolContactFieldValuesReceipt(value: unknown, input: SetSchoolContactFieldValuesInput): SchoolContactFieldValuesReceipt {
  const r = exact(value, ['personId', 'version', 'changed']);
  if (uuid(r.personId) !== input.personId.toLowerCase() || int(r.version, 2, 999_999_999) !== input.version + 1 || !Array.isArray(r.changed)) invalid();
  const changed = [...(r.changed as unknown[])].map(k => { if (typeof k !== 'string' || !Object.prototype.hasOwnProperty.call(input.values, k)) invalid(); return k as string; });
  if (changed.length !== Object.keys(input.values).length) invalid();
  return Object.freeze({ personId: input.personId.toLowerCase(), version: input.version + 1, changed: Object.freeze(changed) as string[] });
}

export function validateSaveSchoolContactField(value: unknown): SaveSchoolContactFieldInput {
  const r = exact(value, ['fieldId', 'expectedVersion', 'key', 'label', 'kind', 'choices', 'position', 'archived']);
  const fieldId = r.fieldId === null ? null : uuid(r.fieldId);
  const expectedVersion = int(r.expectedVersion, 0, 999_999_999);
  if ((fieldId === null) !== (expectedVersion === 0)) invalid();
  if (typeof r.key !== 'string' || !SCHOOL_CONTACT_FIELD_KEY.test(r.key) || !schoolContactFieldLineOk(r.label, SCHOOL_CONTACT_FIELD_LIMITS.label)) invalid();
  if (!SCHOOL_CONTACT_FIELD_KINDS.includes(r.kind as SchoolContactFieldKind)) invalid();
  const kind = r.kind as SchoolContactFieldKind;
  if (!choicesOk(kind, r.choices) || typeof r.archived !== 'boolean' || (fieldId === null && r.archived)) invalid();
  return { fieldId, expectedVersion, key: r.key as string, label: r.label as string, kind, choices: [...(r.choices as string[])], position: int(r.position, 1, 30), archived: r.archived as boolean };
}
export function validateSetSchoolContactFieldValues(value: unknown): SetSchoolContactFieldValuesInput {
  const r = exact(value, ['personId', 'version', 'values']);
  if (!r.values || typeof r.values !== 'object' || Array.isArray(r.values)) invalid();
  const entries = Object.entries(r.values as Record<string, unknown>);
  if (entries.length < 1 || entries.length > SCHOOL_CONTACT_FIELD_LIMITS.active) invalid();
  const values: Record<string, string | null> = {};
  for (const [k, v] of entries) {
    if (!SCHOOL_CONTACT_FIELD_KEY.test(k) || !(v === null || schoolContactFieldLineOk(v, SCHOOL_CONTACT_FIELD_LIMITS.value))) invalid();
    values[k] = v as string | null;
  }
  return { personId: uuid(r.personId), version: int(r.version, 1, 999_999_999), values };
}
/** A field key made from a label: lower case letters, digits and _; starts with a letter; at most 30. */
export function schoolContactFieldKeyFrom(label: string): string {
  const base = label.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[0-9_]+/, '').slice(0, 30).replace(/_+$/, '');
  return SCHOOL_CONTACT_FIELD_KEY.test(base) ? base : 'field';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/**
 * 0804: a value as {{field.<key>}} writes it in a message, the same as hon.school_contact_field_display: YES_NO as Yes/No,
 * DATE as "Jan 10, 2025", anything else as saved (braces and control characters removed, at most 200 characters).
 */
export function schoolContactFieldDisplay(kind: SchoolContactFieldKind, value: string | null | undefined): string {
  if (!value) return '';
  if (kind === 'YES_NO') return value === 'YES' ? 'Yes' : value === 'NO' ? 'No' : '';
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (kind === 'DATE' && day) return `${MONTHS[Number(day[2]) - 1] ?? ''} ${Number(day[3])}, ${day[1]}`;
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\x00-\x1f\x7f{}]+/g, ' ').trim().slice(0, 200);
}
