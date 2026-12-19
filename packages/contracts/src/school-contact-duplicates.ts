/**
 * Contact duplicates (0794; docs/architecture/SCHOOL_CONTACT_DUPLICATES.md). Groups of current contacts that share an email,
 * a mobile number or a full name, with a suggested person to keep (the one with the student record, then memberships, then
 * open leads, then the oldest). "Not a duplicate" hides a pair for good. Merging uses the 0523 merge. Shapes are exact.
 */
export const SCHOOL_CONTACT_DUPLICATE_REASONS = ['EMAIL', 'PHONE', 'NAME'] as const;
export type SchoolContactDuplicateReason = typeof SCHOOL_CONTACT_DUPLICATE_REASONS[number];
export const SCHOOL_CONTACT_DUPLICATE_LIMITS = { groups: 100, people: 10 } as const;
export interface SchoolContactDuplicatePerson {
  personId: string; version: number; givenName: string; familyName: string; email: string | null; phoneE164: string | null; createdAt: string;
  student: boolean; memberships: number; openLeads: number;
}
export interface SchoolContactDuplicateGroup { reason: SchoolContactDuplicateReason; people: SchoolContactDuplicatePerson[]; suggestedKeepPersonId: string }
export interface SchoolContactDuplicates { groups: SchoolContactDuplicateGroup[] }
export interface DismissSchoolContactDuplicateInput { personIds: [string, string] }
export interface DismissSchoolContactDuplicateReceipt { personIds: [string, string]; dismissed: true }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UNSAFE = /[\x00-\x1f\x7f-\x9f]/;
const fail = (): never => { throw new Error('Unverified contact duplicates.'); };
const bad = (): never => { throw new Error('VALIDATION_FAILED'); };
function exact(value: unknown, keys: readonly string[], onFail: () => never = fail): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) onFail();
  const source = value as Record<string, unknown>;
  if (Object.keys(source).length !== keys.length || keys.some(key => !Object.hasOwn(source, key))) onFail();
  return source;
}
const id = (v: unknown, onFail: () => never = fail) => { if (typeof v !== 'string' || !UUID.test(v)) onFail(); return v as string; };
const text = (v: unknown, max: number) => { if (typeof v !== 'string' || !v || v.length > max || UNSAFE.test(v)) fail(); return v as string; };
const maybe = (v: unknown, max: number) => (v === null ? null : text(v, max));
const count = (v: unknown) => { if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 1_000_000) fail(); return v as number; };

function person(v: unknown): SchoolContactDuplicatePerson {
  const p = exact(v, ['personId', 'version', 'givenName', 'familyName', 'email', 'phoneE164', 'createdAt', 'student', 'memberships', 'openLeads']);
  if (typeof p.version !== 'number' || !Number.isSafeInteger(p.version) || p.version < 1 || p.version > 999_999_999) fail();
  if (typeof p.createdAt !== 'string' || !INSTANT.test(p.createdAt) || Number.isNaN(Date.parse(p.createdAt)) || typeof p.student !== 'boolean') fail();
  return { personId: id(p.personId), version: p.version as number, givenName: text(p.givenName, 200), familyName: text(p.familyName, 200),
    email: maybe(p.email, 320), phoneE164: maybe(p.phoneE164, 20), createdAt: p.createdAt as string, student: p.student as boolean,
    memberships: count(p.memberships), openLeads: count(p.openLeads) };
}
export function verifySchoolContactDuplicates(value: unknown): SchoolContactDuplicates {
  const r = exact(value, ['groups']);
  if (!Array.isArray(r.groups) || r.groups.length > SCHOOL_CONTACT_DUPLICATE_LIMITS.groups) fail();
  const groups = (r.groups as unknown[]).map(g => {
    const x = exact(g, ['reason', 'people', 'suggestedKeepPersonId']);
    if (!SCHOOL_CONTACT_DUPLICATE_REASONS.includes(x.reason as SchoolContactDuplicateReason)) fail();
    if (!Array.isArray(x.people) || x.people.length < 2 || x.people.length > SCHOOL_CONTACT_DUPLICATE_LIMITS.people) fail();
    const people = (x.people as unknown[]).map(person);
    const ids = people.map(p => p.personId);
    if (new Set(ids).size !== ids.length || !ids.includes(id(x.suggestedKeepPersonId))) fail();
    return { reason: x.reason as SchoolContactDuplicateReason, people, suggestedKeepPersonId: x.suggestedKeepPersonId as string };
  });
  return { groups };
}
export function validateDismissSchoolContactDuplicate(value: unknown): DismissSchoolContactDuplicateInput {
  const v = exact(value, ['personIds'], bad);
  if (!Array.isArray(v.personIds) || v.personIds.length !== 2) bad();
  const [a, b] = (v.personIds as unknown[]).map(x => id(x, bad));
  if (a === b) bad();
  return { personIds: [a!, b!] };
}
export function verifyDismissSchoolContactDuplicateReceipt(value: unknown, input: DismissSchoolContactDuplicateInput): DismissSchoolContactDuplicateReceipt {
  const r = exact(value, ['personIds', 'dismissed']);
  const sorted = [...input.personIds].sort() as [string, string];
  if (r.dismissed !== true || !Array.isArray(r.personIds) || r.personIds.length !== 2 || r.personIds[0] !== sorted[0] || r.personIds[1] !== sorted[1]) fail();
  return { personIds: sorted, dismissed: true };
}
