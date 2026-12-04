/**
 * Contact merge tags (MT2, 0732; docs/architecture/SCHOOL_MERGE_TAGS.md). Filled per recipient from the school's own
 * records: blasts and automations in the database when the message is written, one-person sends in the browser from
 * GET .../people/:personId/merge-values. Each value is one line, at most 80 characters, or '' when there is nothing.
 */
export const SCHOOL_CONTACT_MERGE_FIELDS = ['child_name', 'belt', 'next_class', 'plan_name'] as const;
export type SchoolContactMergeField = typeof SCHOOL_CONTACT_MERGE_FIELDS[number];
export type SchoolContactMergeValues = Readonly<Record<SchoolContactMergeField, string>>;
export interface SchoolContactMergeRead { personId: string; values: SchoolContactMergeValues }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALUE_REFUSED = /[\x00-\x1F\x7F{}]/;
const invalid = (): never => { throw new Error('Invalid school contact merge values'); };
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  const own = Object.keys(row);
  if (own.length !== keys.length || own.some(k => !keys.includes(k))) invalid();
  return row;
}

/** The read's answer, checked exactly: the four values, each trimmed, one line, at most 80 characters. */
export function verifySchoolContactMergeRead(value: unknown): SchoolContactMergeRead {
  const row = exact(value, ['personId', 'values']);
  if (typeof row.personId !== 'string' || !UUID.test(row.personId)) invalid();
  const raw = exact(row.values, SCHOOL_CONTACT_MERGE_FIELDS);
  const values = {} as Record<SchoolContactMergeField, string>;
  for (const field of SCHOOL_CONTACT_MERGE_FIELDS) {
    const v = raw[field];
    if (typeof v !== 'string' || [...v].length > 80 || v.trim() !== v || VALUE_REFUSED.test(v)) invalid();
    values[field] = v as string;
  }
  return Object.freeze({ personId: (row.personId as string).toLowerCase(), values: Object.freeze(values) });
}
