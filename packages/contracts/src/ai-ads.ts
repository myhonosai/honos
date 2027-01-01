import { MERCH_AI_STATUSES, type MerchAiStatus } from './shopify-merch-ai.js';
import { DESIGN_DRAFT_LANGUAGES, DESIGN_DRAFT_REASONS, type DesignDraftLanguage, type DesignDraftReason } from './design-draft.js';

/**
 * Marcus runs ads within an owner's monthly cap (0829, owner decision 2027-01-01). The owner switches it on with a monthly AI
 * cap (never above the school's ad cap). A person with ads access asks Marcus with a goal and a channel; Marcus answers with a
 * budget, a length in days, a reason and (Google) the ad text. The plan becomes an ordinary school ad: launched automatically
 * only while the switch is on and it fits both caps (at most 3 automatic launches a school a day), otherwise a normal draft.
 */
/** Each call is its own browser command, so none can be replayed as another. */
export const AI_ADS_READ_COMMAND = 'marketing.ads.ai.read';
export const AI_ADS_SWITCH_COMMAND = 'marketing.ads.ai.switch';
export const AI_ADS_ASK_COMMAND = 'marketing.ads.ai.ask';
export const AI_ADS_LAUNCH_COMMAND = 'marketing.ads.ai.launch';
export const AI_ADS_DISMISS_COMMAND = 'marketing.ads.ai.dismiss';
export const AI_AD_LIMITS = { inputTokens: 6000, outputTokens: 3000, maxProviderCostMicrounits: 40000, maxResultBytes: 8192, goal: 600, reason: 300,
  maxDays: 14, minBudgetCents: 100, maxBudgetCents: 1_000_000, autoLaunchesPerDay: 3 } as const;
export const AI_AD_CHANNELS = ['META_BOOST', 'GOOGLE_SEARCH'] as const;
export const AI_AD_HELD_REASONS = ['SWITCH_OFF', 'CURRENCY_CHANGED', 'DAILY_LIMIT', 'OVER_AI_CAP', 'OVER_SCHOOL_CAP'] as const;
export type AiAdChannel = (typeof AI_AD_CHANNELS)[number];
export type AiAdHeldReason = (typeof AI_AD_HELD_REASONS)[number];
export interface AiAdAsk { goal: string; language: DesignDraftLanguage; channel: AiAdChannel; targetId: string | null; accountId: string | null; finalUrl: string | null }
export interface AiAdGoogleText { headlines: string[]; descriptions: string[]; keywords: string[] }
export interface AiAdPlan { budgetCents: number; days: number; reason: string; google: AiAdGoogleText | null }
export interface AiAdLaunch { adId: string; auto: boolean; heldReason: AiAdHeldReason | null }
export interface AiAdPlanView {
  id: string; status: MerchAiStatus; reason: DesignDraftReason | null; ask: AiAdAsk; mine: boolean; plan: AiAdPlan | null;
  problems: string[]; launch: AiAdLaunch | null; createdAt: string; updatedAt: string;
}
export interface AiAdsSwitch {
  enabled: boolean; monthlyCapCents: number; currency: string | null; version: number; schoolMonthlyCapCents: number | null;
  committedThisMonthCents: number; changedAt: string | null; changedBy: string | null; canChange: boolean;
}
export interface AiAdsSwitchInput { enabled: boolean; monthlyCapCents: number; expectedVersion: number; pauseRunning: boolean }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactKeys = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).sort().join(',') === [...keys].sort().join(',');
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTROL = /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SECRETISH = /(-----BEGIN|Bearer\s+|\bsk[-_][A-Za-z0-9_-]+|\beyJ[A-Za-z0-9_-]+\.eyJ|(?:api[ _-]?key|password|secret|authorization)\s*[:=])/i;
const HTTPS = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(\/[!-~]*)?$/;
const int = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const fail = (what: string): never => { throw new Error(`Invalid AI ad ${what}.`); };
const safeText = (v: unknown, max: number): v is string => typeof v === 'string' && v === v.trim() && [...v].length >= 1 && [...v].length <= max && !CONTROL.test(v) && !SECRETISH.test(v);

/** A list of one-line texts, exactly as 0453 hon.school_social_google_texts_ok takes it. */
function textsOk(v: unknown, min: number, max: number, len: number, keyword: boolean): v is string[] {
  return Array.isArray(v) && v.length >= min && v.length <= max && new Set(v.map(x => typeof x === 'string' ? x.toLowerCase() : x)).size === v.length
    && v.every(x => typeof x === 'string' && x.length >= 1 && x.length <= len && x.trim() === x && !/[\u0000-\u001f\u007f-\u009f]/.test(x)
      && !(keyword && /[\][!@%^*()={};~<>?|"]/.test(x)));
}

/** The ask, exactly as the database takes it (0829 hon.ai_ad_request_ok). */
export function validateAiAdAsk(value: unknown): AiAdAsk {
  if (!isObject(value) || !exactKeys(value, ['goal', 'language', 'channel', 'targetId', 'accountId', 'finalUrl'])) return fail('ask');
  const { goal, language, channel, targetId, accountId, finalUrl } = value;
  if (!safeText(goal, AI_AD_LIMITS.goal) || typeof language !== 'string' || !(DESIGN_DRAFT_LANGUAGES as readonly string[]).includes(language)) return fail('ask');
  if (channel === 'META_BOOST') {
    if (typeof targetId !== 'string' || !UUID.test(targetId) || accountId !== null || finalUrl !== null) return fail('ask');
  } else if (channel === 'GOOGLE_SEARCH') {
    if (typeof accountId !== 'string' || !UUID.test(accountId) || targetId !== null || typeof finalUrl !== 'string' || finalUrl.length > 2000 || !HTTPS.test(finalUrl)) return fail('ask');
  } else return fail('ask');
  return { goal, language: language as DesignDraftLanguage, channel, targetId: targetId as string | null, accountId: accountId as string | null, finalUrl: finalUrl as string | null };
}

/** Marcus's answer for the asked channel (0829 hon.ai_ad_plan_ok). */
export function validateAiAdPlan(value: unknown, channel: AiAdChannel): AiAdPlan {
  if (!isObject(value) || !exactKeys(value, ['budgetCents', 'days', 'reason', 'google'])) return fail('plan');
  const { budgetCents, days, reason, google } = value;
  if (!int(budgetCents, AI_AD_LIMITS.minBudgetCents, AI_AD_LIMITS.maxBudgetCents) || !int(days, 1, AI_AD_LIMITS.maxDays)
    || !safeText(reason, AI_AD_LIMITS.reason) || /[<>]/.test(reason)) return fail('plan');
  if (channel === 'META_BOOST') {
    if (google !== null) return fail('plan');
    return { budgetCents, days, reason, google: null };
  }
  if (!isObject(google) || !exactKeys(google, ['headlines', 'descriptions', 'keywords']) || !textsOk(google.headlines, 3, 15, 30, false)
    || !textsOk(google.descriptions, 2, 4, 90, false) || !textsOk(google.keywords, 1, 20, 80, true) || budgetCents < 100 * days) return fail('plan');
  const plan = { budgetCents, days, reason, google: { headlines: [...google.headlines], descriptions: [...google.descriptions], keywords: [...google.keywords] } };
  if (JSON.stringify(plan).length > 7000) return fail('plan');
  return plan;
}

/** Tidies what a model commonly gets slightly wrong: padded text, a numeric string, a missing google for Meta. Nothing else. */
export function normalizeAiAdAnswer(value: unknown, channel: AiAdChannel): unknown {
  if (!isObject(value)) return value;
  const num = (v: unknown) => typeof v === 'string' && /^\d{1,7}$/.test(v.trim()) ? Number(v.trim()) : v;
  const trim = (v: unknown) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v;
  const list = (v: unknown) => Array.isArray(v) ? v.map(trim) : v;
  const g = value.google;
  return { budgetCents: num(value.budgetCents), days: num(value.days), reason: trim(value.reason),
    google: channel === 'META_BOOST' ? (g === undefined ? null : g) : isObject(g) ? { headlines: list(g.headlines), descriptions: list(g.descriptions), keywords: list(g.keywords) } : g };
}

export function validateAiAdsSwitchInput(value: unknown): AiAdsSwitchInput {
  if (!isObject(value) || !exactKeys(value, ['enabled', 'monthlyCapCents', 'expectedVersion', 'pauseRunning'])) return fail('switch');
  const { enabled, monthlyCapCents, expectedVersion, pauseRunning } = value;
  if (typeof enabled !== 'boolean' || typeof pauseRunning !== 'boolean' || !int(monthlyCapCents, 0, AI_AD_LIMITS.maxBudgetCents) || !int(expectedVersion, 0, 9_999_999)
    || (enabled && monthlyCapCents === 0)) return fail('switch');
  return { enabled, monthlyCapCents, expectedVersion, pauseRunning };
}

export function verifyAiAdsSwitch(value: unknown): AiAdsSwitch {
  if (!isObject(value) || !exactKeys(value, ['enabled', 'monthlyCapCents', 'currency', 'version', 'schoolMonthlyCapCents', 'committedThisMonthCents', 'changedAt', 'changedBy', 'canChange'])) return fail('switch view');
  const v = value;
  if (typeof v.enabled !== 'boolean' || !int(v.monthlyCapCents, 0, AI_AD_LIMITS.maxBudgetCents) || !(v.currency === null || (typeof v.currency === 'string' && /^[A-Z]{3}$/.test(v.currency)))
    || !int(v.version, 0, 1_000_000) || !(v.schoolMonthlyCapCents === null || int(v.schoolMonthlyCapCents, 0, AI_AD_LIMITS.maxBudgetCents))
    || !int(v.committedThisMonthCents, 0, Number.MAX_SAFE_INTEGER) || !(v.changedAt === null || (typeof v.changedAt === 'string' && ISO.test(v.changedAt)))
    || !(v.changedBy === null || (typeof v.changedBy === 'string' && v.changedBy.length <= 120)) || typeof v.canChange !== 'boolean') return fail('switch view');
  return v as unknown as AiAdsSwitch;
}

export function verifyAiAdPlanView(value: unknown): AiAdPlanView {
  if (!isObject(value) || !exactKeys(value, ['id', 'status', 'reason', 'ask', 'mine', 'plan', 'problems', 'launch', 'createdAt', 'updatedAt'])) return fail('view');
  const v = value;
  if (typeof v.id !== 'string' || !UUID.test(v.id) || typeof v.status !== 'string' || !(MERCH_AI_STATUSES as readonly string[]).includes(v.status)
    || !(v.reason === null || (typeof v.reason === 'string' && (DESIGN_DRAFT_REASONS as readonly string[]).includes(v.reason))) || typeof v.mine !== 'boolean'
    || typeof v.createdAt !== 'string' || !ISO.test(v.createdAt) || typeof v.updatedAt !== 'string' || !ISO.test(v.updatedAt)
    || !Array.isArray(v.problems) || v.problems.some(x => typeof x !== 'string' || x.length < 1 || x.length > 160)) return fail('view');
  const ask = validateAiAdAsk(v.ask);
  const open = v.status === 'RESULT_RECORDED' || v.status === 'APPLIED';
  if (!open && v.plan !== null) return fail('view');
  const plan = open ? validateAiAdPlan(v.plan, ask.channel) : null;
  let launch: AiAdLaunch | null = null;
  if (v.launch !== null) {
    const l = v.launch;
    if (!isObject(l) || !exactKeys(l, ['adId', 'auto', 'heldReason']) || typeof l.adId !== 'string' || !UUID.test(l.adId) || typeof l.auto !== 'boolean'
      || (l.auto ? l.heldReason !== null : !(AI_AD_HELD_REASONS as readonly unknown[]).includes(l.heldReason)) || v.status !== 'APPLIED') return fail('view');
    launch = { adId: l.adId, auto: l.auto, heldReason: l.heldReason as AiAdHeldReason | null };
  }
  return { id: v.id, status: v.status as MerchAiStatus, reason: v.reason as DesignDraftReason | null, ask, mine: v.mine, plan,
    problems: v.problems as string[], launch, createdAt: v.createdAt, updatedAt: v.updatedAt };
}
export function verifyAiAdPlanList(value: unknown): AiAdPlanView[] {
  if (!Array.isArray(value) || value.length > 10) return fail('list');
  return value.map(verifyAiAdPlanView);
}
