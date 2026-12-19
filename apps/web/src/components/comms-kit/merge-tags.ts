/**
 * Merge tags for the Texts and Email pages (docs/architecture/SCHOOL_TEXTS_AND_EMAIL_PAGES.md). The closed list is the one
 * blasts use (BL1, docs/architecture/SCHOOL_BLASTS.md). One-to-one sends fill them here, from the chosen contact, so the
 * preview is exactly the text that is stored and sent; group sends render on the server.
 */
import { stripCheckoutContactMarkers } from '@hon/contracts';

export type MergeTagKey = 'first_name' | 'last_name' | 'school_name' | 'staff_name' | 'child_name' | 'belt' | 'next_class' | 'plan_name';
/** MT2 (0732): filled from the contact's own records (GET .../contacts/:personId/merge-values). */
export const CONTACT_TAG_KEYS: readonly MergeTagKey[] = ['child_name', 'belt', 'next_class', 'plan_name'];
export type MergeTagValues = Readonly<Record<'first_name' | 'last_name' | 'school_name' | 'staff_name', string>> & Readonly<Partial<Record<MergeTagKey, string>>>;
export const MERGE_TAGS: readonly Readonly<{ key: MergeTagKey; tag: string; label: string }>[] = [
  { key: 'first_name', tag: '{{first_name}}', label: 'First name' },
  { key: 'last_name', tag: '{{last_name}}', label: 'Last name' },
  { key: 'school_name', tag: '{{school_name}}', label: 'School name' },
  { key: 'staff_name', tag: '{{staff_name}}', label: 'Your name' },
  { key: 'child_name', tag: '{{child_name}}', label: 'Child’s name' },
  { key: 'belt', tag: '{{belt}}', label: 'Belt' },
  { key: 'next_class', tag: '{{next_class}}', label: 'Next class' },
  { key: 'plan_name', tag: '{{plan_name}}', label: 'Plan' },
];
const ANY_TAG = /\{\{\s*([^{}]*?)\s*\}\}/g;
const KNOWN = new Set<string>(MERGE_TAGS.map(t => t.key));
/** 0804: a contact custom field tag, {{field.<key>}}; its value is the contact's own (display form, by key). */
const FIELD_TAG = /^field\.([a-z][a-z0-9_]{0,29})$/;
export type FieldTagValues = Readonly<Record<string, string>>;
export const fieldTag = (key: string): string => `{{field.${key}}}`;
/** The custom field keys the text uses, each once. */
export function fieldTagKeys(text: string): string[] {
  return [...new Set([...text.matchAll(ANY_TAG)].map(m => FIELD_TAG.exec(m[1]!)?.[1]).filter((k): k is string => Boolean(k)))];
}

/** Fills the known tags. An empty first name reads "there" and an empty last name nothing, as in blasts. */
export function fillMergeTags(text: string, values: MergeTagValues, fields?: FieldTagValues): string {
  return text.replace(ANY_TAG, (whole, name: string) => {
    const field = FIELD_TAG.exec(name)?.[1];
    // A field the contact has no value for (or that is not a field) fills as nothing, as on the server.
    if (field && fields) return (Object.hasOwn(fields, field) ? fields[field] ?? '' : '').trim();
    if (!KNOWN.has(name)) return whole;
    const value = (values[name as MergeTagKey] ?? '').trim();
    return value || (name === 'first_name' ? 'there' : '');
  });
}
/** Tags outside the closed list (including wrong case): the screen refuses to send while any are left. */
export function unknownMergeTags(text: string): string[] {
  // MT3: {{contact}} is not a tag in a personal checkout link (at most 3); the composer puts the person's token there.
  return [...stripCheckoutContactMarkers(text).matchAll(ANY_TAG)].filter(match => !KNOWN.has(match[1]!) && !FIELD_TAG.test(match[1]!)).map(match => match[0]);
}
/** Inserts a tag at the cursor (clamped to the text). */
export function insertAt(text: string, cursor: number, tag: string): { text: string; cursor: number } {
  const at = Math.max(0, Math.min(cursor, text.length));
  return { text: text.slice(0, at) + tag + text.slice(at), cursor: at + tag.length };
}
/** The written tags among the given keys, as written (for refusing tags a screen cannot fill). */
export function mergeTagsIn(text: string, keys: readonly MergeTagKey[]): string[] {
  return [...text.matchAll(ANY_TAG)].filter(match => (keys as readonly string[]).includes(match[1]!)).map(match => match[0]);
}
/** MT2: the contact tags in the text whose value is empty for this contact (the composer warns before sending). */
export function emptyContactTags(text: string, values: Readonly<Partial<Record<MergeTagKey, string>>>, fields?: FieldTagValues): string[] {
  return [...new Set([...text.matchAll(ANY_TAG)].map(m => m[1]!).filter(name => {
    const field = FIELD_TAG.exec(name)?.[1];
    if (field) return fields !== undefined && !(Object.hasOwn(fields, field) ? fields[field] ?? '' : '').trim();
    return (CONTACT_TAG_KEYS as readonly string[]).includes(name) && !(values[name as MergeTagKey] ?? '').trim();
  }))];
}
