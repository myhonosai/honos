/**
 * Family referrals (0604, docs/architecture/FAMILY_REFERRALS.md). The school's own family referral program: a family
 * shares a personal link, a friend who signs up through it becomes a CRM lead recorded as that family's referral, and the
 * school records its reward decision. The reward is the school's own words: recording it moves no money or credit.
 * A family never sees a friend's name or contact.
 */
export type FamilyReferralStatus = 'INTERESTED' | 'JOINED' | 'NOT_JOINED';
export type FamilyReferralReward = 'PENDING' | 'GIVEN' | 'NOT_ELIGIBLE';
export const FAMILY_REFERRAL_STATUSES: readonly FamilyReferralStatus[] = ['INTERESTED', 'JOINED', 'NOT_JOINED'];
export const FAMILY_REFERRAL_REWARDS: readonly FamilyReferralReward[] = ['PENDING', 'GIVEN', 'NOT_ELIGIBLE'];
export const PARENT_REFERRALS_LIMIT = 100;
export const SCHOOL_REFERRALS_LIMIT = 200;
export const FAMILY_REFERRAL_CODE = /^[0-9a-f]{16}$/;

export interface ParentReferralItem { referredAt: string; status: FamilyReferralStatus; reward: FamilyReferralReward }
export interface ParentReferralCounts { referred: number; joined: number; rewarded: number }
/** The family's view. `shareUrl` is built by the API from the code; the code itself never reaches the app. */
export interface ParentReferrals {
  schoolName: string;
  on: boolean;
  referrerReward: string | null;
  friendOffer: string | null;
  rules: string | null;
  shareMessage: string | null;
  canShare: boolean;
  shareUrl: string | null;
  counts: ParentReferralCounts;
  referrals: ParentReferralItem[];
}
export interface ParentReferralLink { shareUrl: string }

export interface PublicReferral {
  schoolName: string;
  friendOffer: string;
  form: { title: string; description: string; optionalFields: ('ageBand' | 'experience' | 'preferredTime')[] };
}

export type SchoolReferralProgramStatus = 'ON' | 'OFF';
export interface SchoolReferralProgram {
  version: number;
  status: SchoolReferralProgramStatus;
  formId: string | null;
  referrerReward: string;
  friendOffer: string;
  rules: string;
  shareMessage: string;
  updatedAt: string | null;
}
export interface SchoolReferralForm { formId: string; title: string; status: 'DRAFT' | 'PUBLISHED' | 'DISABLED' }
export interface SchoolReferral {
  referralId: string;
  version: number;
  familyName: string;
  friendName: string;
  leadId: string;
  leadStatus: 'OPEN' | 'WON' | 'LOST' | 'ARCHIVED';
  selfReferral: boolean;
  existingContact: boolean;
  rewardStatus: FamilyReferralReward;
  rewardNote: string;
  rewardDecidedAt: string | null;
  createdAt: string;
}
export interface SchoolReferrals {
  program: SchoolReferralProgram;
  forms: SchoolReferralForm[];
  counts: { referred: number; joined: number; rewarded: number; awaitingDecision: number };
  referrals: SchoolReferral[];
  canManage: boolean;
}
export interface SchoolReferralProgramInput {
  expectedVersion: number;
  status: SchoolReferralProgramStatus;
  formId: string | null;
  referrerReward: string;
  friendOffer: string;
  rules: string;
  shareMessage: string;
}
export interface FamilyReferralRewardInput { expectedVersion: number; decision: FamilyReferralReward; note: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;

function invalid(): never { throw new Error('Invalid referral data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) invalid();
  return row;
}
function str(value: unknown, max: number, { required = false, multiline = false } = {}): string {
  if (typeof value !== 'string' || value.length > max || CONTROL.test(value) || (!multiline && /[\n\r]/.test(value))) invalid();
  if (required && !value.trim()) invalid();
  return value;
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}
function instant(value: unknown): string {
  if (typeof value !== 'string' || !INSTANT.test(value) || Number.isNaN(Date.parse(value))) invalid();
  return value;
}
function oneOf<T extends string>(value: unknown, options: readonly T[]): T {
  if (typeof value !== 'string' || !options.includes(value as T)) invalid();
  return value as T;
}
function nullableStr(value: unknown, max: number, multiline = false): string | null {
  return value === null ? null : str(value, max, { multiline });
}

/** The database answer for the family read (with `code`), before the API turns the code into a share link. */
export interface ParentReferralsRecord extends Omit<ParentReferrals, 'shareUrl'> { code: string | null }
export function verifyParentReferralsRecord(value: unknown): ParentReferralsRecord {
  const row = record(value, ['schoolName', 'on', 'referrerReward', 'friendOffer', 'rules', 'shareMessage', 'code', 'canShare', 'counts', 'referrals']);
  if (typeof row.on !== 'boolean' || typeof row.canShare !== 'boolean' || (row.canShare && !row.on)) invalid();
  if (row.code !== null && (typeof row.code !== 'string' || !FAMILY_REFERRAL_CODE.test(row.code) || !row.canShare)) invalid();
  const texts = { referrerReward: nullableStr(row.referrerReward, 200), friendOffer: nullableStr(row.friendOffer, 200),
    rules: nullableStr(row.rules, 500, true), shareMessage: nullableStr(row.shareMessage, 280, true) };
  if (row.on ? Object.values(texts).some(t => t === null) || !texts.referrerReward!.trim() : Object.values(texts).some(t => t !== null)) invalid();
  const c = record(row.counts, ['referred', 'joined', 'rewarded']);
  const counts = { referred: count(c.referred), joined: count(c.joined), rewarded: count(c.rewarded) };
  if (counts.joined > counts.referred || counts.rewarded > counts.referred) invalid();
  if (!Array.isArray(row.referrals) || row.referrals.length > PARENT_REFERRALS_LIMIT || row.referrals.length > counts.referred) invalid();
  const referrals = row.referrals.map(item => {
    const r = record(item, ['referredAt', 'status', 'reward']);
    return { referredAt: instant(r.referredAt), status: oneOf(r.status, FAMILY_REFERRAL_STATUSES), reward: oneOf(r.reward, FAMILY_REFERRAL_REWARDS) };
  });
  return Object.assign({ schoolName: str(row.schoolName, 200, { required: true }), on: row.on }, texts, { code: row.code as string | null, canShare: row.canShare, counts, referrals });
}

/** The share link: the HON site origin plus /refer/<code>, nothing else. */
export function familyReferralShareUrl(origin: string, code: string): string {
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) invalid();
  if (!FAMILY_REFERRAL_CODE.test(code)) invalid();
  return `${origin}/refer/${code}`;
}
const SHARE_URL = /^(https:\/\/[a-z0-9.-]+(:\d+)?|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)\/refer\/[0-9a-f]{16}$/i;
export function verifyParentReferrals(value: unknown): ParentReferrals {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const rest: Record<string, unknown> = Object.assign({}, value as Record<string, unknown>);
  const shareUrl = rest.shareUrl; delete rest.shareUrl;
  const base = verifyParentReferralsRecord(Object.assign(rest, { code: null }));
  if (shareUrl !== null && (typeof shareUrl !== 'string' || !SHARE_URL.test(shareUrl) || !base.canShare)) invalid();
  const shown: Omit<ParentReferralsRecord, 'code'> & { code?: unknown } = Object.assign({}, base); delete shown.code;
  return Object.assign(shown, { shareUrl: shareUrl as string | null }) as ParentReferrals;
}
export function verifyParentReferralLink(value: unknown): ParentReferralLink {
  const row = record(value, ['shareUrl']);
  if (typeof row.shareUrl !== 'string' || !SHARE_URL.test(row.shareUrl)) invalid();
  return { shareUrl: row.shareUrl };
}

const OPTIONAL_FIELDS = ['ageBand', 'experience', 'preferredTime'] as const;
export function verifyPublicReferral(value: unknown): PublicReferral {
  const row = record(value, ['schoolName', 'friendOffer', 'form']);
  const form = record(row.form, ['title', 'description', 'optionalFields']);
  if (!Array.isArray(form.optionalFields) || form.optionalFields.length > 3) invalid();
  const optionalFields = form.optionalFields.map(f => oneOf(f, OPTIONAL_FIELDS));
  if (new Set(optionalFields).size !== optionalFields.length) invalid();
  return { schoolName: str(row.schoolName, 200, { required: true }), friendOffer: str(row.friendOffer, 200),
    form: { title: str(form.title, 120, { required: true }), description: str(form.description, 500, { multiline: true }), optionalFields } };
}

function program(value: unknown): SchoolReferralProgram {
  const row = record(value, ['version', 'status', 'formId', 'referrerReward', 'friendOffer', 'rules', 'shareMessage', 'updatedAt']);
  const version = count(row.version);
  const status = oneOf(row.status, ['ON', 'OFF'] as const);
  if (row.formId !== null && (typeof row.formId !== 'string' || !UUID.test(row.formId))) invalid();
  if (status === 'ON' && (row.formId === null || version === 0)) invalid();
  if ((version === 0) !== (row.updatedAt === null)) invalid();
  return { version, status, formId: row.formId as string | null, referrerReward: str(row.referrerReward, 200, { required: status === 'ON' }),
    friendOffer: str(row.friendOffer, 200), rules: str(row.rules, 500, { multiline: true }), shareMessage: str(row.shareMessage, 280, { multiline: true }),
    updatedAt: row.updatedAt === null ? null : instant(row.updatedAt) };
}
function schoolReferral(value: unknown): SchoolReferral {
  const row = record(value, ['referralId', 'version', 'familyName', 'friendName', 'leadId', 'leadStatus', 'selfReferral', 'existingContact', 'rewardStatus', 'rewardNote', 'rewardDecidedAt', 'createdAt']);
  if (typeof row.referralId !== 'string' || !UUID.test(row.referralId) || typeof row.leadId !== 'string' || !UUID.test(row.leadId)) invalid();
  if (typeof row.selfReferral !== 'boolean' || typeof row.existingContact !== 'boolean') invalid();
  const version = count(row.version); if (version < 1) invalid();
  const rewardStatus = oneOf(row.rewardStatus, FAMILY_REFERRAL_REWARDS);
  if ((rewardStatus === 'PENDING') !== (row.rewardDecidedAt === null)) invalid();
  return { referralId: row.referralId, version, familyName: str(row.familyName, 200), friendName: str(row.friendName, 300), leadId: row.leadId,
    leadStatus: oneOf(row.leadStatus, ['OPEN', 'WON', 'LOST', 'ARCHIVED'] as const), selfReferral: row.selfReferral, existingContact: row.existingContact,
    rewardStatus, rewardNote: str(row.rewardNote, 300), rewardDecidedAt: row.rewardDecidedAt === null ? null : instant(row.rewardDecidedAt), createdAt: instant(row.createdAt) };
}
export function verifySchoolReferrals(value: unknown): SchoolReferrals {
  const row = record(value, ['program', 'forms', 'counts', 'referrals', 'canManage']);
  if (typeof row.canManage !== 'boolean' || !Array.isArray(row.forms) || row.forms.length > 100) invalid();
  if (!Array.isArray(row.referrals) || row.referrals.length > SCHOOL_REFERRALS_LIMIT) invalid();
  const forms = row.forms.map(item => {
    const f = record(item, ['formId', 'title', 'status']);
    if (typeof f.formId !== 'string' || !UUID.test(f.formId)) invalid();
    return { formId: f.formId, title: str(f.title, 120, { required: true }), status: oneOf(f.status, ['DRAFT', 'PUBLISHED', 'DISABLED'] as const) };
  });
  const c = record(row.counts, ['referred', 'joined', 'rewarded', 'awaitingDecision']);
  const counts = { referred: count(c.referred), joined: count(c.joined), rewarded: count(c.rewarded), awaitingDecision: count(c.awaitingDecision) };
  if (counts.joined > counts.referred || counts.rewarded > counts.referred || counts.awaitingDecision > counts.joined) invalid();
  return { program: program(row.program), forms, counts,
    referrals: row.referrals.map(schoolReferral), canManage: row.canManage };
}
export function verifySchoolReferralProgramReceipt(value: unknown): { program: SchoolReferralProgram; replayed: boolean } {
  const row = record(value, ['program', 'replayed']);
  if (typeof row.replayed !== 'boolean') invalid();
  return { program: program(row.program), replayed: row.replayed };
}
export function verifyFamilyReferralRewardReceipt(value: unknown): { referral: SchoolReferral; replayed: boolean } {
  const row = record(value, ['referral', 'replayed']);
  if (typeof row.replayed !== 'boolean') invalid();
  return { referral: schoolReferral(row.referral), replayed: row.replayed };
}

/** Closed staff inputs; the database checks them again. */
export function validateSchoolReferralProgramInput(value: unknown): SchoolReferralProgramInput {
  const row = record(value, ['expectedVersion', 'status', 'formId', 'referrerReward', 'friendOffer', 'rules', 'shareMessage']);
  if (typeof row.expectedVersion !== 'number' || !Number.isInteger(row.expectedVersion) || row.expectedVersion < 0 || row.expectedVersion > 999999998) invalid();
  const status = oneOf(row.status, ['ON', 'OFF'] as const);
  if (row.formId !== null && (typeof row.formId !== 'string' || !UUID.test(row.formId))) invalid();
  if (status === 'ON' && row.formId === null) invalid();
  const trimmed = (v: unknown, max: number, required: boolean, multiline: boolean) => { const t = str(v, max, { required, multiline }); if (t.trim() !== t) invalid(); return t; };
  return { expectedVersion: row.expectedVersion, status, formId: row.formId as string | null,
    referrerReward: trimmed(row.referrerReward, 200, status === 'ON', false), friendOffer: trimmed(row.friendOffer, 200, false, false),
    rules: trimmed(row.rules, 500, false, true), shareMessage: trimmed(row.shareMessage, 280, false, true) };
}
export function validateFamilyReferralRewardInput(value: unknown): FamilyReferralRewardInput {
  const row = record(value, ['expectedVersion', 'decision', 'note']);
  if (typeof row.expectedVersion !== 'number' || !Number.isInteger(row.expectedVersion) || row.expectedVersion < 1 || row.expectedVersion > 999999998) invalid();
  const note = str(row.note, 300); if (note.trim() !== note) invalid();
  const decision = oneOf(row.decision, FAMILY_REFERRAL_REWARDS);
  if (decision === 'PENDING' && note !== '') invalid();
  return { expectedVersion: row.expectedVersion, decision, note };
}

/**
 * 0798 referral progress (docs/architecture/REFERRALS_ANNOUNCEMENTS_V2.md). One step per referral, worked out from the
 * lead and its trial appointments: the friend showed interest, booked a trial, did the trial, joined, or did not join.
 * Families see the step only; staff also see the trial time and a leaderboard of referring families.
 */
export type FamilyReferralStep = 'INTERESTED' | 'TRIAL_BOOKED' | 'TRIAL_DONE' | 'JOINED' | 'NOT_JOINED';
export const FAMILY_REFERRAL_STEPS: readonly FamilyReferralStep[] = ['INTERESTED', 'TRIAL_BOOKED', 'TRIAL_DONE', 'JOINED', 'NOT_JOINED'];
export const REFERRAL_LEADERBOARD_LIMIT = 10;
/** The 0604 status a step must agree with. */
export function referralStatusOfStep(step: FamilyReferralStep): FamilyReferralStatus {
  return step === 'JOINED' ? 'JOINED' : step === 'NOT_JOINED' ? 'NOT_JOINED' : 'INTERESTED';
}

export interface SchoolReferralStep { referralId: string; step: FamilyReferralStep; trialAt: string | null; trialMissed: boolean }
export interface ReferralLeader { rank: number; familyName: string; referred: number; trials: number; joined: number }
export interface SchoolReferralProgress { trials: number; referrals: SchoolReferralStep[]; leaderboard: ReferralLeader[] }
export function verifySchoolReferralProgress(value: unknown): SchoolReferralProgress {
  const row = record(value, ['trials', 'referrals', 'leaderboard']);
  if (!Array.isArray(row.referrals) || row.referrals.length > SCHOOL_REFERRALS_LIMIT) invalid();
  if (!Array.isArray(row.leaderboard) || row.leaderboard.length > REFERRAL_LEADERBOARD_LIMIT) invalid();
  const referrals = row.referrals.map(item => {
    const r = record(item, ['referralId', 'step', 'trialAt', 'trialMissed']);
    if (typeof r.referralId !== 'string' || !UUID.test(r.referralId) || typeof r.trialMissed !== 'boolean') invalid();
    const step = oneOf(r.step, FAMILY_REFERRAL_STEPS);
    const trialAt = r.trialAt === null ? null : instant(r.trialAt);
    if ((step === 'TRIAL_BOOKED' || step === 'TRIAL_DONE') && trialAt === null) invalid();
    if (r.trialMissed && (trialAt === null || step !== 'INTERESTED')) invalid();
    return { referralId: r.referralId, step, trialAt, trialMissed: r.trialMissed };
  });
  if (new Set(referrals.map(r => r.referralId)).size !== referrals.length) invalid();
  const leaderboard = row.leaderboard.map((item, index) => {
    const l = record(item, ['rank', 'familyName', 'referred', 'trials', 'joined']);
    const entry = { rank: count(l.rank), familyName: str(l.familyName, 200), referred: count(l.referred), trials: count(l.trials), joined: count(l.joined) };
    if (entry.rank !== index + 1 || entry.referred < 1 || entry.trials > entry.referred || entry.joined > entry.trials) invalid();
    return entry;
  });
  return { trials: count(row.trials), referrals, leaderboard };
}

export interface ParentReferralProgressItem extends ParentReferralItem { step: FamilyReferralStep }
export interface ParentReferralProgress extends Omit<ParentReferrals, 'counts' | 'referrals'> {
  counts: ParentReferralCounts & { trials: number };
  referrals: ParentReferralProgressItem[];
}
export interface ParentReferralProgressRecord extends Omit<ParentReferralProgress, 'shareUrl'> { code: string | null }
/** Checks the 0604 shape with the step and trials taken out, then the step against its status. */
function progressParts(value: unknown): { base: Record<string, unknown>; steps: FamilyReferralStep[]; trials: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const base: Record<string, unknown> = Object.assign({}, value as Record<string, unknown>);
  const c = record(base.counts, ['referred', 'joined', 'rewarded', 'trials']);
  const trials = count(c.trials);
  base.counts = { referred: c.referred, joined: c.joined, rewarded: c.rewarded };
  if (!Array.isArray(base.referrals)) invalid();
  const steps: FamilyReferralStep[] = [];
  base.referrals = (base.referrals as unknown[]).map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) invalid();
    const r: Record<string, unknown> = Object.assign({}, item as Record<string, unknown>);
    steps.push(oneOf(r.step, FAMILY_REFERRAL_STEPS)); delete r.step;
    return r;
  });
  return { base, steps, trials };
}
function withSteps<T extends { counts: ParentReferralCounts; referrals: ParentReferralItem[] }>(checked: T, steps: FamilyReferralStep[], trials: number) {
  const referrals = checked.referrals.map((r, i) => {
    const step = steps[i]!;
    if (referralStatusOfStep(step) !== r.status) invalid();
    return { ...r, step };
  });
  if (trials > checked.counts.referred || checked.counts.joined > trials) invalid();
  return { ...checked, counts: { ...checked.counts, trials }, referrals };
}
export function verifyParentReferralProgressRecord(value: unknown): ParentReferralProgressRecord {
  const { base, steps, trials } = progressParts(value);
  return withSteps(verifyParentReferralsRecord(base), steps, trials);
}
export function verifyParentReferralProgress(value: unknown): ParentReferralProgress {
  const { base, steps, trials } = progressParts(value);
  return withSteps(verifyParentReferrals(base), steps, trials);
}
