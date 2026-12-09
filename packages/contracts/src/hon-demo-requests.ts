/**
 * 0775 book-a-demo form (myhonos.com -> app /demo) and the live founder spots number. The database re-checks every field
 * (hon.submit_hon_demo_request); these checks exist so the browser and API refuse the same things first.
 */
export const HON_DEMO_STUDENT_BANDS = ['UNDER_50', 'FROM_50_TO_150', 'FROM_150_TO_300', 'OVER_300'] as const;
export const HON_DEMO_LANGUAGES = ['en', 'ko', 'es'] as const;
/** The disclosure text version the form shows next to its two boxes; bump it whenever that wording changes. */
export const HON_DEMO_DISCLOSURE_VERSION = 'demo-2026-12';
export const HON_DEMO_LIMITS = { fullName: 120, schoolName: 160, currentSoftware: 60, note: 500 } as const;
export type HonDemoStudentBand = typeof HON_DEMO_STUDENT_BANDS[number];
export type HonDemoLanguage = typeof HON_DEMO_LANGUAGES[number];
export interface HonDemoRequestInput {
  fullName: string; schoolName: string; email: string; phone: string | null; studentsBand: HonDemoStudentBand | null;
  currentSoftware: string | null; note: string | null; language: HonDemoLanguage; emailOptIn: boolean; textOptIn: boolean; disclosureVersion: string;
}
export interface HonFounderSpots { capacity: number; remaining: number }
export interface HqProspectDemoRequest {
  fullName: string; schoolName: string; email: string; phone: string | null; studentsBand: HonDemoStudentBand | null; currentSoftware: string | null;
  note: string | null; language: HonDemoLanguage; emailOptIn: boolean; textOptIn: boolean; createdAt: string;
}
export interface HqProspectDemoRequests { requests: HqProspectDemoRequest[]; asOf: string }

const UNSAFE = /[\u0000-\u001F\u007F-\u009F<>]/;
const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,180}\.[a-z]{2,24}$/;
const PHONE = /^\+[1-9][0-9]{7,14}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const KEYS = ['fullName', 'schoolName', 'email', 'phone', 'studentsBand', 'currentSoftware', 'note', 'language', 'emailOptIn', 'textOptIn', 'disclosureVersion'];
const has = (list: readonly unknown[], v: unknown) => list.includes(v);
const fail = (): never => { throw new Error('HON_DEMO_REQUEST_INVALID'); };
const drift = (): never => { throw new Error('HON_DEMO_CONTRACT_DRIFT'); };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A text answer as the database keeps it: trimmed, 1..max characters, no control characters or angle brackets. */
export function isHonDemoText(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.trim() === v && v.length >= 1 && v.length <= max && !UNSAFE.test(v);
}
/** A US or Canadian 10-digit number (or one already in +E.164) as +E.164; null when it can't be one. */
export function honDemoPhone(raw: string): string | null {
  const t = raw.trim();
  if (PHONE.test(t)) return t;
  const digits = t.replace(/[\s().-]/g, '');
  if (/^1?[2-9][0-9]{9}$/.test(digits)) return '+1' + digits.slice(-10);
  return null;
}
export function validateHonDemoRequestInput(value: unknown): HonDemoRequestInput {
  if (!isObject(value) || Object.keys(value).some((k) => !KEYS.includes(k)) || KEYS.some((k) => !(k in value))) fail();
  const v = value as Record<string, unknown>;
  const optional = (x: unknown, max: number) => x === null || isHonDemoText(x, max);
  if (!isHonDemoText(v.fullName, HON_DEMO_LIMITS.fullName) || !isHonDemoText(v.schoolName, HON_DEMO_LIMITS.schoolName)
    || typeof v.email !== 'string' || !EMAIL.test(v.email) || !(v.phone === null || (typeof v.phone === 'string' && PHONE.test(v.phone)))
    || !(v.studentsBand === null || has(HON_DEMO_STUDENT_BANDS, v.studentsBand)) || !optional(v.currentSoftware, HON_DEMO_LIMITS.currentSoftware)
    || !optional(v.note, HON_DEMO_LIMITS.note) || !has(HON_DEMO_LANGUAGES, v.language) || typeof v.emailOptIn !== 'boolean'
    || typeof v.textOptIn !== 'boolean' || (v.textOptIn && v.phone === null) || v.disclosureVersion !== HON_DEMO_DISCLOSURE_VERSION) fail();
  return v as unknown as HonDemoRequestInput;
}
export function validateHonFounderSpots(value: unknown): HonFounderSpots {
  if (!isObject(value) || Object.keys(value).sort().join() !== 'capacity,remaining') drift();
  const v = value as Record<string, unknown>;
  if (!Number.isInteger(v.capacity) || !Number.isInteger(v.remaining) || (v.capacity as number) < 1 || (v.remaining as number) < 0
    || (v.remaining as number) > (v.capacity as number)) drift();
  return { capacity: v.capacity as number, remaining: v.remaining as number };
}
export function validateHqProspectDemoRequests(value: unknown): HqProspectDemoRequests {
  if (!isObject(value)) return drift();
  if (Object.keys(value).sort().join() !== 'asOf,requests' || !Array.isArray(value.requests) || value.requests.length > 20
    || typeof value.asOf !== 'string' || !TIMESTAMP.test(value.asOf)) drift();
  const keys = 'createdAt,currentSoftware,email,emailOptIn,fullName,language,note,phone,schoolName,studentsBand,textOptIn';
  for (const r of value.requests as unknown[]) {
    if (!isObject(r) || Object.keys(r).sort().join() !== keys) drift();
    const x = r as Record<string, unknown>;
    if (!isHonDemoText(x.fullName, HON_DEMO_LIMITS.fullName) || !isHonDemoText(x.schoolName, HON_DEMO_LIMITS.schoolName)
      || typeof x.email !== 'string' || !EMAIL.test(x.email) || !(x.phone === null || (typeof x.phone === 'string' && PHONE.test(x.phone)))
      || !(x.studentsBand === null || has(HON_DEMO_STUDENT_BANDS, x.studentsBand))
      || !(x.currentSoftware === null || isHonDemoText(x.currentSoftware, HON_DEMO_LIMITS.currentSoftware))
      || !(x.note === null || isHonDemoText(x.note, HON_DEMO_LIMITS.note)) || !has(HON_DEMO_LANGUAGES, x.language)
      || typeof x.emailOptIn !== 'boolean' || typeof x.textOptIn !== 'boolean' || typeof x.createdAt !== 'string' || !TIMESTAMP.test(x.createdAt)) drift();
  }
  return value as unknown as HqProspectDemoRequests;
}
