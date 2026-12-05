// Trial emails TE1 (0744): the HQ switch, previews in EN/KO/ES and the recent send records.
// Five automatic emails per trial school (DAY0 welcome, DAY2 bring your students, DAY5 first follow-up, DAY10 what HON did,
// DAY13 choose a plan), each with the school's own counts. HQ people holding ONBOARDING read; only the HQ owner switches.
import { championsDrift as drift, championsExactKeys as exactKeys, championsInvalid as invalid, championsIsInt as isInt,
  championsIsTimestamp as isTimestamp, championsIsUuid as isUuid, championsRecord as record } from './champions-club.js';

export const HQ_TRIAL_EMAIL_STEPS = ['DAY0', 'DAY2', 'DAY5', 'DAY10', 'DAY13'] as const;
export const HQ_TRIAL_EMAIL_LANGUAGES = ['en', 'ko', 'es'] as const;
export const HQ_TRIAL_EMAIL_SKIP_REASONS = ['LATE', 'PAID', 'ENDED', 'INACTIVE', 'NO_RECIPIENT'] as const;
export const HQ_TRIAL_EMAIL_RECENT_LIMIT = 100;
export type HqTrialEmailStep = typeof HQ_TRIAL_EMAIL_STEPS[number];
export type HqTrialEmailLanguage = typeof HQ_TRIAL_EMAIL_LANGUAGES[number];
export type HqTrialEmailSkipReason = typeof HQ_TRIAL_EMAIL_SKIP_REASONS[number];

export interface HqTrialEmailSettings { enabled: boolean; version: number; updatedAt: string; updatedBy: string | null }
export interface HqTrialEmailPreview { step: HqTrialEmailStep; language: HqTrialEmailLanguage; subject: string; body: string }
export interface HqTrialEmailRecord {
  schoolId: string; schoolName: string; step: HqTrialEmailStep; status: 'QUEUED' | 'SKIPPED'; skipReason: HqTrialEmailSkipReason | null;
  language: HqTrialEmailLanguage; recipientCount: number; dueAt: string; createdAt: string;
}
export interface HqTrialEmailsView { settings: HqTrialEmailSettings; canChange: boolean; previews: HqTrialEmailPreview[]; recent: HqTrialEmailRecord[] }
export interface HqTrialEmailsSetInput { enabled: boolean; expectedVersion: number }
export interface HqTrialEmailsReceipt { settings: HqTrialEmailSettings; replayed: boolean }

const has = (list: readonly unknown[], value: unknown) => list.includes(value);
const line = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max && v === v.trim()
  && !/[\u0000-\u001f\u007f]/.test(v);
const body = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 4000 && !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(v);

function settings(value: unknown): HqTrialEmailSettings {
  const s = record(value, drift); exactKeys(s, ['enabled', 'version', 'updatedAt', 'updatedBy'], drift);
  if (typeof s.enabled !== 'boolean' || !isInt(s.version, 1, 999_999_999) || !isTimestamp(s.updatedAt)
    || !(s.updatedBy === null || line(s.updatedBy, 80)) || (s.enabled && s.updatedBy === null)) drift();
  return s as unknown as HqTrialEmailSettings;
}
function preview(value: unknown): HqTrialEmailPreview {
  const p = record(value, drift); exactKeys(p, ['step', 'language', 'subject', 'body'], drift);
  if (!has(HQ_TRIAL_EMAIL_STEPS, p.step) || !has(HQ_TRIAL_EMAIL_LANGUAGES, p.language) || !line(p.subject, 300) || !body(p.body)) drift();
  return p as unknown as HqTrialEmailPreview;
}
function recent(value: unknown): HqTrialEmailRecord {
  const r = record(value, drift);
  exactKeys(r, ['schoolId', 'schoolName', 'step', 'status', 'skipReason', 'language', 'recipientCount', 'dueAt', 'createdAt'], drift);
  if (!isUuid(r.schoolId) || typeof r.schoolName !== 'string' || r.schoolName.length < 1 || r.schoolName.length > 300
    || !has(HQ_TRIAL_EMAIL_STEPS, r.step) || !has(['QUEUED', 'SKIPPED'], r.status) || !has(HQ_TRIAL_EMAIL_LANGUAGES, r.language)
    || (r.status === 'SKIPPED') !== (r.skipReason !== null) || !(r.skipReason === null || has(HQ_TRIAL_EMAIL_SKIP_REASONS, r.skipReason))
    || !isInt(r.recipientCount, 0, 100) || (r.status === 'QUEUED' && (r.recipientCount as number) < 1)
    || (r.status === 'SKIPPED' && r.recipientCount !== 0) || !isTimestamp(r.dueAt) || !isTimestamp(r.createdAt)) drift();
  return r as unknown as HqTrialEmailRecord;
}

export function verifyHqTrialEmailsView(value: unknown): HqTrialEmailsView {
  const v = record(value, drift); exactKeys(v, ['settings', 'canChange', 'previews', 'recent'], drift);
  if (typeof v.canChange !== 'boolean' || !Array.isArray(v.previews) || v.previews.length !== HQ_TRIAL_EMAIL_STEPS.length * HQ_TRIAL_EMAIL_LANGUAGES.length
    || !Array.isArray(v.recent) || v.recent.length > HQ_TRIAL_EMAIL_RECENT_LIMIT) drift();
  const previews = (v.previews as unknown[]).map(preview);
  if (new Set(previews.map((p) => `${p.language}:${p.step}`)).size !== previews.length) drift();
  return { settings: settings(v.settings), canChange: v.canChange as boolean, previews, recent: (v.recent as unknown[]).map(recent) };
}
export function validateHqTrialEmailsSetInput(value: unknown): HqTrialEmailsSetInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const o = value as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== 'enabled' && k !== 'expectedVersion') || typeof o.enabled !== 'boolean'
    || !isInt(o.expectedVersion, 1, 999_999_999)) invalid();
  return { enabled: o.enabled as boolean, expectedVersion: o.expectedVersion as number };
}
export function verifyHqTrialEmailsReceipt(value: unknown, expected: { enabled: boolean }): HqTrialEmailsReceipt {
  const r = record(value, drift); exactKeys(r, ['settings', 'replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  const s = settings(r.settings);
  if (s.enabled !== expected.enabled) drift();
  return { settings: s, replayed: r.replayed as boolean };
}
