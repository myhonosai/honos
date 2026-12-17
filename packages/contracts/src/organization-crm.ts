/**
 * Organization CRM (0746). HON has three levels: School CRM runs one location, Organization CRM sits over a group's
 * locations, and HON HQ is HON's own. A live group owner (0745) keeps a group library and sends each item to the
 * organization's locations as LOCKED (the location uses it as is) or STARTING_POINT (the location gets a copy it may change).
 * The first item kind is PROGRAM. The database checks every rule again; these validators keep the web and the API on one shape.
 */
import { SOP_TITLE_MAX, validateSopContent, type SopContent } from './school-sops.js';
import { schoolBrandingColorOk, schoolBrandingImageUrlOk } from './school-branding.js';
import { SCHOOL_TEMPLATE_CHANNELS, SCHOOL_TEMPLATE_LIMITS, schoolTemplateBodyOk, schoolTemplateLineOk, type SchoolTemplateChannel } from './school-message-templates.js';
import { isSchoolAnnouncementBody, isSchoolAnnouncementTitle } from './school-announcements.js';
import { PROGRAM_AGE_MONTHS_MAX, PROGRAM_DESCRIPTION_MAX_LENGTH, PROGRAM_NAME_MAX_LENGTH } from './program-management.js';
import { MEMBERSHIP_PLAN_CHANGE_CONFIRMATION } from './school-membership-plans.js';
import { validateCreateMembershipPlanWithOptionsInput, type MembershipPaymentOption, type MembershipPaymentOptionInput } from './school-membership-plan-setup.js';

export const ORGANIZATION_CRM_COMMAND = 'organization-crm.item';
export const ORGANIZATION_PROGRAM_TAKE_UPDATE_COMMAND = 'organization-crm.program.take-update';
export const ORGANIZATION_PLAN_TAKE_UPDATE_COMMAND = 'organization-crm.membership-plan.take-update';
export const ORGANIZATION_AGREEMENT_TAKE_UPDATE_COMMAND = 'organization-crm.agreement.take-update';
export const ORGANIZATION_RANK_CHART_TAKE_UPDATE_COMMAND = 'organization-crm.rank-chart.take-update';
export const ORGANIZATION_TEMPLATE_TAKE_UPDATE_COMMAND = 'organization-crm.message-template.take-update';
export const ORGANIZATION_DESIGN_TAKE_UPDATE_COMMAND = 'organization-crm.creative-design.take-update';
export const ORGANIZATION_AI_TAKE_UPDATE_COMMAND = 'organization-crm.ai.take-update';
export const ORGANIZATION_CRM_MAX_LOCATIONS = 200;
export const ORGANIZATION_CRM_MODES = ['LOCKED', 'STARTING_POINT'] as const;
export type OrganizationCrmMode = (typeof ORGANIZATION_CRM_MODES)[number];
export const ORGANIZATION_CRM_KINDS = ['PROGRAM', 'MEMBERSHIP_PLAN', 'MEMBERSHIP_AGREEMENT', 'RANK_CHART', 'SOP', 'BRAND_KIT', 'MESSAGE_TEMPLATE', 'ANNOUNCEMENT', 'SOCIAL_POST', 'CREATIVE_DESIGN', 'AI_TRAINING', 'AI_REPLY_SETTINGS', 'LEAD_FORM', 'MONTHLY_GOALS'] as const;
export type OrganizationCrmKind = (typeof ORGANIZATION_CRM_KINDS)[number];
export type OrganizationDeliveryState = 'CURRENT' | 'NEWER_VERSION_WAITING' | 'CHANGED_LOCALLY' | 'DETACHED';
export type OrganizationDeliveryResult = 'CREATED' | 'LINKED' | 'UPDATED' | 'CURRENT' | 'NEWER_VERSION_WAITING' | 'SKIPPED';

export interface OrganizationProgramContent {
  name: string; description: string | null; minimumAgeMonths: number | null; maximumAgeMonths: number | null;
}
/** 0747: a membership plan (0175 terms + 0642 payment options) sent to locations. programItemId names a group PROGRAM item. */
export interface OrganizationMembershipPlanContentInput {
  planCode: string; displayName: string; description?: string | null; programItemId?: string | null; availability: 'AVAILABLE' | 'UNAVAILABLE';
  currency: string; classesPerWeek?: number | null; features?: string[]; paymentOptions: MembershipPaymentOptionInput[];
}
export interface OrganizationMembershipPlanContent {
  planCode: string; displayName: string; description: string | null; programItemId: string | null; availability: 'AVAILABLE' | 'UNAVAILABLE';
  currency: string; classesPerWeek: number | null; features: string[]; paymentOptions: MembershipPaymentOption[];
}
/** 0748: the membership agreement (waiver, 0463) every location's families sign. English required; Korean and Spanish optional. */
export const ORGANIZATION_AGREEMENT_LANGUAGES = ['en', 'ko', 'es'] as const;
export type OrganizationAgreementLanguage = (typeof ORGANIZATION_AGREEMENT_LANGUAGES)[number];
export const ORGANIZATION_AGREEMENT_TITLE_MAX = 200;
export const ORGANIZATION_AGREEMENT_BODY_MAX = 50000;
export interface OrganizationAgreementText { title: string; body: string }
export interface OrganizationAgreementContent { texts: { en: OrganizationAgreementText; ko?: OrganizationAgreementText; es?: OrganizationAgreementText } }
/** A group belt chart (0749): a rank setup program with belts in order. A belt's key is a stable uuid the editor makes. */
export const ORGANIZATION_RANK_CHART_NAME_MAX = 120;
export const ORGANIZATION_RANK_CHART_MAX_BELTS = 60;
export const ORGANIZATION_RANK_CHART_CLASSES_MAX = 2000;
export const ORGANIZATION_RANK_CHART_DAYS_MAX = 3650;
export interface OrganizationRankChartBelt { key: string; name: string; color: string | null; classes: number; days: number }
export interface OrganizationRankChartContent { name: string; ranks: OrganizationRankChartBelt[] }
/** 0752: the group look of every location's pages (the 0285 rules); each location keeps its own contact line. */
export interface OrganizationBrandKitContent { logoUrl: string | null; coverUrl: string | null; accentColor: string | null }
/** 0752: a group text or email template (the 0586 rules); the channel never changes. */
export interface OrganizationTemplateContent { channel: SchoolTemplateChannel; name: string; emailSubject: string | null; body: string }
/** 0752: a one-time group announcement (the 0576 rules), with an optional phone alert (0658). */
export interface OrganizationAnnouncementContent { title: string; body: string; phoneAlert: boolean }
/** 0753: a group social post: publish now everywhere, or a draft each location approves; an optional suggested boost (data only). */
export const ORGANIZATION_SOCIAL_POST_PUBLISH = ['NOW', 'LOCATION_APPROVES'] as const;
export type OrganizationSocialPostPublish = (typeof ORGANIZATION_SOCIAL_POST_PUBLISH)[number];
export const ORGANIZATION_SOCIAL_POST_LIMITS = { text: 2200, googleBusinessText: 1500, linkUrl: 2000, boostCentsMin: 100, boostCentsMax: 1_000_000, boostDaysMax: 31 } as const;
export interface OrganizationSuggestedBoost { budgetCents: number; days: number }
export interface OrganizationSocialPostContent { text: string; linkUrl: string | null; publish: OrganizationSocialPostPublish; suggestedBoost: OrganizationSuggestedBoost | null }
/** 0753: a design at one of the group's locations to copy into others (the server snapshots it). */
export interface OrganizationDesignInput { sourceSchoolId: string; sourceDesignId: string }
/** 0753: what Organization CRM shows of a design item (the document and photos stay in the design editor). */
export interface OrganizationDesignContent extends OrganizationDesignInput { name: string; sizeCode: string; photoCount: number }
/** 0754: a group AI training card (the 0420 rules): a question for FAQ and COACHING, a staff note for COACHING only. */
export const ORGANIZATION_AI_TRAINING_KINDS = ['FAQ', 'INSTRUCTION', 'COACHING'] as const;
export type OrganizationAiTrainingKind = (typeof ORGANIZATION_AI_TRAINING_KINDS)[number];
export const ORGANIZATION_AI_LIMITS = { title: 120, question: 500, body: 8000, staffNote: 500, afterHoursText: 320, handoffWords: 20, minChars: 160, maxChars: 1600 } as const;
export const ORGANIZATION_AI_LANGUAGES = ['en', 'ko', 'es'] as const;
export interface OrganizationAiTrainingContent { kind: OrganizationAiTrainingKind; title: string; question: string | null; body: string; staffNote: string | null }
/** 0754: the group's AI reply rules; never the on switch or the modes, which stay each location's. */
export interface OrganizationAiSettingsContent { handoffWords: string[]; afterHoursText: string | null; smsMaxChars: number; chatMaxChars: number; languages: string[] }
/** 0754: a group lead form (the 0075 rules), created as a draft at each location. */
export const ORGANIZATION_LEAD_FORM_FIELDS = ['ageBand', 'experience', 'preferredTime'] as const;
export interface OrganizationLeadFormContent { title: string; description: string; optionalFields: string[] }
/** 0767: a named month of goals sent to locations; any of revenue (cents, with its currency), appointments, renewals, upgrades. */
export interface OrganizationMonthlyGoalsContent {
  name: string; month: string; currency: string | null; revenueMinor: number | null; appointments: number | null; renewals: number | null; upgrades: number | null;
}
export interface OrganizationCrmLocation { schoolId: string; name: string; timezone: string }
export interface OrganizationCrmDelivery {
  schoolId: string; programId: string | null; membershipPlanId: string | null; agreementVersionId: string | null; curriculumId: string | null; sopId: string | null;
  brandingSchoolId: string | null; messageTemplateId: string | null; announcementId: string | null; socialPostId: string | null; creativeDesignId: string | null;
  aiTrainingItemId: string | null; aiSettingsSchoolId: string | null; leadFormId: string | null; monthlyGoalSchoolId: string | null;
  deliveredVersion: number; localChanged: boolean; status: 'ACTIVE' | 'DETACHED';
  state: OrganizationDeliveryState;
}
interface OrganizationCrmItemBase {
  itemId: string; mode: OrganizationCrmMode; status: 'ACTIVE' | 'STOPPED'; name: string;
  contentVersion: number; revision: number; sendToNewLocations: boolean; deliveries: OrganizationCrmDelivery[];
}
export interface OrganizationCrmProgramItem extends OrganizationCrmItemBase { kind: 'PROGRAM'; content: OrganizationProgramContent }
export interface OrganizationCrmPlanItem extends OrganizationCrmItemBase { kind: 'MEMBERSHIP_PLAN'; content: OrganizationMembershipPlanContent }
export interface OrganizationCrmAgreementItem extends OrganizationCrmItemBase { kind: 'MEMBERSHIP_AGREEMENT'; content: OrganizationAgreementContent }
export interface OrganizationCrmRankChartItem extends OrganizationCrmItemBase { kind: 'RANK_CHART'; content: OrganizationRankChartContent }
export interface OrganizationCrmSopItem extends OrganizationCrmItemBase { kind: 'SOP'; content: SopContent }
export interface OrganizationCrmBrandKitItem extends OrganizationCrmItemBase { kind: 'BRAND_KIT'; content: OrganizationBrandKitContent }
export interface OrganizationCrmTemplateItem extends OrganizationCrmItemBase { kind: 'MESSAGE_TEMPLATE'; content: OrganizationTemplateContent }
export interface OrganizationCrmAnnouncementItem extends OrganizationCrmItemBase { kind: 'ANNOUNCEMENT'; content: OrganizationAnnouncementContent }
export interface OrganizationCrmSocialPostItem extends OrganizationCrmItemBase { kind: 'SOCIAL_POST'; content: OrganizationSocialPostContent }
export interface OrganizationCrmDesignItem extends OrganizationCrmItemBase { kind: 'CREATIVE_DESIGN'; content: OrganizationDesignContent }
export interface OrganizationCrmAiTrainingItem extends OrganizationCrmItemBase { kind: 'AI_TRAINING'; content: OrganizationAiTrainingContent }
export interface OrganizationCrmAiSettingsItem extends OrganizationCrmItemBase { kind: 'AI_REPLY_SETTINGS'; content: OrganizationAiSettingsContent }
export interface OrganizationCrmLeadFormItem extends OrganizationCrmItemBase { kind: 'LEAD_FORM'; content: OrganizationLeadFormContent }
export interface OrganizationCrmMonthlyGoalsItem extends OrganizationCrmItemBase { kind: 'MONTHLY_GOALS'; content: OrganizationMonthlyGoalsContent }
export type OrganizationCrmItem = OrganizationCrmProgramItem | OrganizationCrmPlanItem | OrganizationCrmAgreementItem | OrganizationCrmRankChartItem | OrganizationCrmSopItem
  | OrganizationCrmBrandKitItem | OrganizationCrmTemplateItem | OrganizationCrmAnnouncementItem | OrganizationCrmSocialPostItem | OrganizationCrmDesignItem
  | OrganizationCrmAiTrainingItem | OrganizationCrmAiSettingsItem | OrganizationCrmLeadFormItem | OrganizationCrmMonthlyGoalsItem;
export interface OrganizationCrm {
  organizationId: string; organizationName: string; locations: OrganizationCrmLocation[]; items: OrganizationCrmItem[];
}
export interface OrganizationLocationResult {
  schoolId: string; result: OrganizationDeliveryResult; programId?: string; membershipPlanId?: string; agreementVersionId?: string; curriculumId?: string; sopId?: string;
  brandingSchoolId?: string; messageTemplateId?: string; announcementId?: string; socialPostId?: string; creativeDesignId?: string;
  aiTrainingItemId?: string; aiSettingsSchoolId?: string; leadFormId?: string; monthlyGoalSchoolId?: string; reason?: string;
}
export interface OrganizationCrmCommandResult {
  operation: OrganizationCrmCommand['operation']; item: OrganizationCrmItem; locations: OrganizationLocationResult[]; replayed: boolean;
}
export type OrganizationSchoolTargets = 'ALL' | string[];
export type OrganizationCrmCommand =
  | { operation: 'CREATE'; kind: 'PROGRAM'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationProgramContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'MEMBERSHIP_PLAN'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationMembershipPlanContentInput; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'MEMBERSHIP_AGREEMENT'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationAgreementContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'RANK_CHART'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationRankChartContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'SOP'; mode: 'LOCKED'; sendToNewLocations: boolean; content: SopContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'BRAND_KIT'; mode: 'LOCKED'; sendToNewLocations: boolean; content: OrganizationBrandKitContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'MESSAGE_TEMPLATE'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationTemplateContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'ANNOUNCEMENT'; mode: 'LOCKED'; sendToNewLocations: false; content: OrganizationAnnouncementContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'SOCIAL_POST'; mode: 'STARTING_POINT'; sendToNewLocations: false; content: OrganizationSocialPostContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'CREATIVE_DESIGN'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationDesignInput; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'AI_TRAINING'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationAiTrainingContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'AI_REPLY_SETTINGS'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationAiSettingsContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'LEAD_FORM'; mode: 'STARTING_POINT'; sendToNewLocations: boolean; content: OrganizationLeadFormContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'CREATE'; kind: 'MONTHLY_GOALS'; mode: OrganizationCrmMode; sendToNewLocations: boolean; content: OrganizationMonthlyGoalsContent; schoolIds: OrganizationSchoolTargets }
  | { operation: 'UPDATE'; itemId: string; expectedRevision: number; content: OrganizationProgramContent | OrganizationMembershipPlanContentInput | OrganizationAgreementContent | OrganizationRankChartContent | SopContent
      | OrganizationBrandKitContent | OrganizationTemplateContent | OrganizationDesignInput | OrganizationAiTrainingContent | OrganizationAiSettingsContent
      | OrganizationMonthlyGoalsContent }
  | { operation: 'SEND'; itemId: string; expectedRevision: number; schoolIds: OrganizationSchoolTargets }
  | { operation: 'STOP'; itemId: string; expectedRevision: number };
/** School CRM: a program at this location that came from the organization. */
export interface SchoolOrganizationProgram {
  programId: string; itemId: string; mode: OrganizationCrmMode; deliveredVersion: number; latestVersion: number;
  localChanged: boolean; newerVersion: boolean;
}
export interface SchoolOrganizationPrograms { programs: SchoolOrganizationProgram[] }
/** School CRM: a membership plan at this location that came from the organization. */
export interface SchoolOrganizationMembershipPlan {
  planId: string; itemId: string; mode: OrganizationCrmMode; deliveredVersion: number; latestVersion: number;
  localChanged: boolean; newerVersion: boolean;
}
export interface SchoolOrganizationMembershipPlans { plans: SchoolOrganizationMembershipPlan[] }
/** School CRM: the agreement at this location when it came from the organization. */
export interface SchoolOrganizationAgreement {
  itemId: string; mode: OrganizationCrmMode; agreementVersionId: string; deliveredVersion: number; latestVersion: number;
  localChanged: boolean; newerVersion: boolean;
}
export interface SchoolOrganizationAgreementRead { agreement: SchoolOrganizationAgreement | null }
/** School CRM: a rank setup program (belt chart) at this location that came from the organization. */
export interface SchoolOrganizationRankChart {
  curriculumId: string; itemId: string; mode: OrganizationCrmMode; deliveredVersion: number; latestVersion: number;
  localChanged: boolean; newerVersion: boolean;
}
export interface SchoolOrganizationRankCharts { rankCharts: SchoolOrganizationRankChart[] }
/** School CRM (0752): what the organization sends to this location: its brand kit, templates and announcements. */
export interface SchoolOrganizationTemplate {
  templateId: string; itemId: string; mode: OrganizationCrmMode; deliveredVersion: number; latestVersion: number;
  localChanged: boolean; newerVersion: boolean;
}
export interface SchoolOrganizationMarketing {
  branding: { itemId: string; mode: OrganizationCrmMode } | null;
  templates: SchoolOrganizationTemplate[];
  announcements: { announcementId: string; itemId: string }[];
  /** 0753: social posts the organization sent here, with any suggested boost. */
  posts: { postId: string; itemId: string; publish: OrganizationSocialPostPublish; suggestedBoost: OrganizationSuggestedBoost | null }[];
  /** 0753: designs the organization sent here. */
  designs: SchoolOrganizationDesign[];
}
/** School CRM (0754): what the organization sends to this location's AI team and lead forms. */
export interface SchoolOrganizationAiCard {
  trainingItemId: string; itemId: string; mode: OrganizationCrmMode; deliveredVersion: number; latestVersion: number;
  localChanged: boolean; newerVersion: boolean;
}
export interface SchoolOrganizationAi {
  settings: { itemId: string; mode: OrganizationCrmMode; localChanged: boolean; newerVersion: boolean } | null;
  trainingItems: SchoolOrganizationAiCard[];
  leadForms: { formId: string; itemId: string }[];
}
export interface SchoolOrganizationDesign {
  designId: string; itemId: string; mode: OrganizationCrmMode; deliveredVersion: number; latestVersion: number;
  localChanged: boolean; newerVersion: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
function invalid(): never { throw new Error('INVALID_ORGANIZATION_CRM_INPUT'); }
function unverified(): never { throw new Error('UNVERIFIED_ORGANIZATION_CRM'); }
function exact(value: unknown, keys: readonly string[], fail: () => never = invalid): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some((k) => !Object.hasOwn(row, k))) fail();
  return row;
}
function uuid(value: unknown, fail: () => never = invalid): string {
  if (typeof value !== 'string' || !UUID.test(value)) fail();
  return value.toLowerCase();
}
function positive(value: unknown, fail: () => never = invalid): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) fail();
  return value;
}
function months(value: unknown, fail: () => never = invalid): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > PROGRAM_AGE_MONTHS_MAX) fail();
  return value;
}

export function validateOrganizationProgramContent(value: unknown): OrganizationProgramContent {
  const row = exact(value, ['name', 'description', 'minimumAgeMonths', 'maximumAgeMonths']);
  if (typeof row.name !== 'string') invalid();
  const name = row.name.trim();
  if (!name || name.length > PROGRAM_NAME_MAX_LENGTH || /[\r\n]/.test(name) || CONTROL.test(name)) invalid();
  let description: string | null = null;
  if (row.description !== null) {
    if (typeof row.description !== 'string') invalid();
    const d = row.description.trim();
    if (d.length > PROGRAM_DESCRIPTION_MAX_LENGTH || CONTROL.test(d)) invalid();
    description = d || null;
  }
  const minimumAgeMonths = months(row.minimumAgeMonths), maximumAgeMonths = months(row.maximumAgeMonths);
  if (minimumAgeMonths !== null && maximumAgeMonths !== null && maximumAgeMonths < minimumAgeMonths) invalid();
  return { name, description, minimumAgeMonths, maximumAgeMonths };
}
/** Same rules as a School CRM plan with payment options (0642); programItemId instead of programId. */
export function validateOrganizationMembershipPlanContent(value: unknown): OrganizationMembershipPlanContentInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const { programItemId, ...rest } = value as Record<string, unknown>;
  if (Object.hasOwn(rest, 'programId') || Object.hasOwn(rest, 'confirmation')) invalid();
  const program = programItemId === undefined || programItemId === null ? null : uuid(programItemId);
  const v = validateCreateMembershipPlanWithOptionsInput({ ...rest, confirmation: MEMBERSHIP_PLAN_CHANGE_CONFIRMATION });
  const out: OrganizationMembershipPlanContentInput = { planCode: v.planCode, displayName: v.displayName, availability: v.availability, currency: v.currency,
    paymentOptions: v.paymentOptions, programItemId: program };
  if (v.description !== undefined) out.description = v.description;
  if (v.classesPerWeek !== undefined) out.classesPerWeek = v.classesPerWeek;
  if (v.features !== undefined) out.features = v.features;
  return out;
}
/** The 0463 limits: plain one-line title (no angle brackets), body without control characters other than tab and newlines. */
export function validateOrganizationAgreementContent(value: unknown): OrganizationAgreementContent {
  const r = exact(value, ['texts']);
  if (!r.texts || typeof r.texts !== 'object' || Array.isArray(r.texts)) invalid();
  const t = r.texts as Record<string, unknown>;
  const langs = Object.keys(t);
  if (!langs.includes('en') || langs.some((l) => !ORGANIZATION_AGREEMENT_LANGUAGES.includes(l as OrganizationAgreementLanguage))) invalid();
  const texts: Record<string, OrganizationAgreementText> = {};
  for (const l of [...langs].sort()) {
    const x = exact(t[l], ['title', 'body']);
    if (typeof x.title !== 'string' || typeof x.body !== 'string') invalid();
    const title = x.title, body = x.body;
    // eslint-disable-next-line no-control-regex
    if (!title || title.length > ORGANIZATION_AGREEMENT_TITLE_MAX || title.trim() !== title || /[<>]/.test(title) || /[\u0000-\u001f\u007f]/.test(title)) invalid();
    if (!body || body.length > ORGANIZATION_AGREEMENT_BODY_MAX || CONTROL.test(body)) invalid();
    texts[l] = { title, body };
  }
  return { texts: texts as OrganizationAgreementContent['texts'] };
}
/** The 0622 rank setup rules: plain names 1..120, 1..60 belts with unique names (any letter case) and keys, #RRGGBB or null. */
const chartName = (value: unknown): string => {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || !value || value.length > ORGANIZATION_RANK_CHART_NAME_MAX || value.trim() !== value || /[<>\u0000-\u001f\u007f]/.test(value)) invalid();
  return value;
};
const count = (value: unknown, max: number): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) invalid();
  return value;
};
export function validateOrganizationRankChartContent(value: unknown): OrganizationRankChartContent {
  const r = exact(value, ['name', 'ranks']);
  if (!Array.isArray(r.ranks) || r.ranks.length < 1 || r.ranks.length > ORGANIZATION_RANK_CHART_MAX_BELTS) invalid();
  const ranks = r.ranks.map((b: unknown) => {
    const x = exact(b, ['key', 'name', 'color', 'classes', 'days']);
    if (x.color !== null && (typeof x.color !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(x.color))) invalid();
    return { key: uuid(x.key), name: chartName(x.name), color: x.color === null ? null : (x.color as string).toUpperCase(),
      classes: count(x.classes, ORGANIZATION_RANK_CHART_CLASSES_MAX), days: count(x.days, ORGANIZATION_RANK_CHART_DAYS_MAX) };
  });
  if (new Set(ranks.map((b) => b.name.toLowerCase())).size !== ranks.length || new Set(ranks.map((b) => b.key)).size !== ranks.length) invalid();
  return { name: chartName(r.name), ranks };
}
/** 0752 brand kit: exactly the three fields, the 0285 rules, at least one set. */
export function validateOrganizationBrandKitContent(value: unknown): OrganizationBrandKitContent {
  const r = exact(value, ['logoUrl', 'coverUrl', 'accentColor']);
  for (const k of ['logoUrl', 'coverUrl'] as const) if (r[k] !== null && !schoolBrandingImageUrlOk(r[k])) invalid();
  if (r.accentColor !== null && !schoolBrandingColorOk(r.accentColor)) invalid();
  if (r.logoUrl === null && r.coverUrl === null && r.accentColor === null) invalid();
  return { logoUrl: r.logoUrl as string | null, coverUrl: r.coverUrl as string | null, accentColor: r.accentColor as string | null };
}
/** 0752 template: the 0586 rules (name 1..80, subject 1..150 for email only, body by channel, closed merge tags). */
export function validateOrganizationTemplateContent(value: unknown): OrganizationTemplateContent {
  const r = exact(value, ['channel', 'name', 'emailSubject', 'body']);
  if (!SCHOOL_TEMPLATE_CHANNELS.includes(r.channel as SchoolTemplateChannel)) invalid();
  const channel = r.channel as SchoolTemplateChannel;
  if (!schoolTemplateLineOk(r.name, SCHOOL_TEMPLATE_LIMITS.name) || !schoolTemplateBodyOk(r.body, channel)) invalid();
  if (channel === 'SMS' ? r.emailSubject !== null : !schoolTemplateLineOk(r.emailSubject, SCHOOL_TEMPLATE_LIMITS.subject)) invalid();
  return { channel, name: r.name, emailSubject: r.emailSubject as string | null, body: r.body };
}
/** 0752 announcement: the 0576 title and body rules and an explicit phone alert choice. */
export function validateOrganizationAnnouncementContent(value: unknown): OrganizationAnnouncementContent {
  const r = exact(value, ['title', 'body', 'phoneAlert']);
  if (!isSchoolAnnouncementTitle(r.title) || !isSchoolAnnouncementBody(r.body) || typeof r.phoneAlert !== 'boolean') invalid();
  return { title: r.title, body: r.body, phoneAlert: r.phoneAlert };
}
const SOCIAL_LINK = /^https:\/\/[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(\/[!-~]*)?$/;
// eslint-disable-next-line no-control-regex
const SOCIAL_CONTROL = /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/;
/** 0753 social post: the 0348 text and link rules, NOW or LOCATION_APPROVES, and an optional suggested boost. */
export function validateOrganizationSocialPostContent(value: unknown): OrganizationSocialPostContent {
  const r = exact(value, ['text', 'linkUrl', 'publish', 'suggestedBoost']);
  const L = ORGANIZATION_SOCIAL_POST_LIMITS;
  if (typeof r.text !== 'string' || r.text.length < 1 || r.text.length > L.text || r.text.trim() === '' || SOCIAL_CONTROL.test(r.text)) invalid();
  if (r.linkUrl !== null && (typeof r.linkUrl !== 'string' || r.linkUrl.length > L.linkUrl || !SOCIAL_LINK.test(r.linkUrl))) invalid();
  if (!ORGANIZATION_SOCIAL_POST_PUBLISH.includes(r.publish as OrganizationSocialPostPublish)) invalid();
  let suggestedBoost: OrganizationSuggestedBoost | null = null;
  if (r.suggestedBoost !== null) {
    const b = exact(r.suggestedBoost, ['budgetCents', 'days']);
    if (!Number.isInteger(b.budgetCents) || (b.budgetCents as number) < L.boostCentsMin || (b.budgetCents as number) > L.boostCentsMax
      || !Number.isInteger(b.days) || (b.days as number) < 1 || (b.days as number) > L.boostDaysMax) invalid();
    suggestedBoost = { budgetCents: b.budgetCents as number, days: b.days as number };
  }
  return { text: r.text, linkUrl: r.linkUrl as string | null, publish: r.publish as OrganizationSocialPostPublish, suggestedBoost };
}
/** 0753 design: which location design to snapshot. */
export function validateOrganizationDesignInput(value: unknown): OrganizationDesignInput {
  const r = exact(value, ['sourceSchoolId', 'sourceDesignId']);
  return { sourceSchoolId: uuid(r.sourceSchoolId), sourceDesignId: uuid(r.sourceDesignId) };
}
// eslint-disable-next-line no-control-regex
const AI_CONTROL = /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const aiText = (v: unknown, max: number) => typeof v === 'string' && v.length >= 1 && v.length <= max && v.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '') !== '' && !AI_CONTROL.test(v);
/** 0754 AI training card: the 0420 rules. */
export function validateOrganizationAiTrainingContent(value: unknown): OrganizationAiTrainingContent {
  const r = exact(value, ['kind', 'title', 'question', 'body', 'staffNote']);
  const L = ORGANIZATION_AI_LIMITS;
  if (!ORGANIZATION_AI_TRAINING_KINDS.includes(r.kind as OrganizationAiTrainingKind)) invalid();
  // eslint-disable-next-line no-control-regex
  if (typeof r.title !== 'string' || r.title.length < 1 || r.title.length > L.title || r.title.trim() !== r.title || /[\x00-\x1f\x7f]/.test(r.title)) invalid();
  if (!aiText(r.body, L.body)) invalid();
  const asks = r.kind === 'FAQ' || r.kind === 'COACHING';
  if (asks ? !aiText(r.question, L.question) : r.question !== null) invalid();
  if (r.staffNote !== null && (r.kind !== 'COACHING' || !aiText(r.staffNote, L.staffNote))) invalid();
  return { kind: r.kind as OrganizationAiTrainingKind, title: r.title, question: r.question as string | null, body: r.body as string, staffNote: r.staffNote as string | null };
}
const HANDOFF_WORD = /^[\p{L}\p{N}][\p{L}\p{N} -]{0,28}[\p{L}\p{N}]$|^[\p{L}\p{N}]$/u;
/** 0754 AI reply rules: the 0420 rules (never the on switch or the modes). */
export function validateOrganizationAiSettingsContent(value: unknown): OrganizationAiSettingsContent {
  const r = exact(value, ['handoffWords', 'afterHoursText', 'smsMaxChars', 'chatMaxChars', 'languages']);
  const L = ORGANIZATION_AI_LIMITS;
  if (!Array.isArray(r.handoffWords) || r.handoffWords.length > L.handoffWords
    || r.handoffWords.some((w) => typeof w !== 'string' || !HANDOFF_WORD.test(w) || w !== w.toLowerCase()) || new Set(r.handoffWords).size !== r.handoffWords.length) invalid();
  if (!Array.isArray(r.languages) || r.languages.length < 1 || r.languages.length > 3 || r.languages.some((x) => !ORGANIZATION_AI_LANGUAGES.includes(x as 'en'))
    || new Set(r.languages).size !== r.languages.length) invalid();
  if (r.afterHoursText !== null && !aiText(r.afterHoursText, L.afterHoursText)) invalid();
  for (const k of ['smsMaxChars', 'chatMaxChars'] as const) if (!Number.isInteger(r[k]) || (r[k] as number) < L.minChars || (r[k] as number) > L.maxChars) invalid();
  return { handoffWords: r.handoffWords as string[], afterHoursText: r.afterHoursText as string | null, smsMaxChars: r.smsMaxChars as number,
    chatMaxChars: r.chatMaxChars as number, languages: r.languages as string[] };
}
// eslint-disable-next-line no-control-regex
const FORM_BAD = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;
const formText = (v: unknown, min: number, max: number) => typeof v === 'string' && v.length >= min && v.length <= max && v.trim() === v && !FORM_BAD.test(v) && !/^[=+@-]/.test(v);
/** 0754 lead form: the 0075 rules (title 1-120, description up to 500, up to three distinct optional fields). */
export function validateOrganizationLeadFormContent(value: unknown): OrganizationLeadFormContent {
  const r = exact(value, ['title', 'description', 'optionalFields']);
  if (!formText(r.title, 1, 120) || !formText(r.description, 0, 500)) invalid();
  if (!Array.isArray(r.optionalFields) || r.optionalFields.length > 3 || r.optionalFields.some((f) => !ORGANIZATION_LEAD_FORM_FIELDS.includes(f as 'ageBand'))
    || new Set(r.optionalFields).size !== r.optionalFields.length) invalid();
  return { title: r.title as string, description: r.description as string, optionalFields: r.optionalFields as string[] };
}
const GOAL_MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const goalCount = (v: unknown, max: number) => v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= max);
/** 0767 goal month: a name (1-80, plain), YYYY-MM, at least one goal; currency (3 capitals) exactly when revenue is set. */
export function validateOrganizationMonthlyGoalsContent(value: unknown): OrganizationMonthlyGoalsContent {
  const r = exact(value, ['name', 'month', 'currency', 'revenueMinor', 'appointments', 'renewals', 'upgrades']);
  if (typeof r.name !== 'string' || r.name.length < 1 || r.name.length > 80 || r.name.trim() !== r.name || CONTROL.test(r.name) || /[\r\n]/.test(r.name)
    || /^[=+@-]/.test(r.name) || typeof r.month !== 'string' || !GOAL_MONTH.test(r.month)) invalid();
  if (!goalCount(r.revenueMinor, 10_000_000_000) || !goalCount(r.appointments, 100_000) || !goalCount(r.renewals, 100_000) || !goalCount(r.upgrades, 100_000)) invalid();
  if ((r.revenueMinor === null) !== (r.currency === null) || (r.currency !== null && (typeof r.currency !== 'string' || !/^[A-Z]{3}$/.test(r.currency)))) invalid();
  if (r.revenueMinor === null && r.appointments === null && r.renewals === null && r.upgrades === null) invalid();
  return { name: r.name, month: r.month, currency: r.currency as string | null, revenueMinor: r.revenueMinor as number | null,
    appointments: r.appointments as number | null, renewals: r.renewals as number | null, upgrades: r.upgrades as number | null };
}
const has = (value: unknown, key: string) => !!value && typeof value === 'object' && Object.hasOwn(value as object, key);
const isSopContent = (value: unknown) => !!value && typeof value === 'object' && Object.hasOwn(value as object, 'category');
const isRankChartContent = (value: unknown) => !!value && typeof value === 'object' && Object.hasOwn(value as object, 'ranks');
const isPlanContent = (value: unknown) => !!value && typeof value === 'object' && Object.hasOwn(value as object, 'planCode');
const isAgreementContent = (value: unknown) => !!value && typeof value === 'object' && Object.hasOwn(value as object, 'texts');
function anyContent(value: unknown) {
  if (has(value, 'accentColor')) return validateOrganizationBrandKitContent(value);
  if (has(value, 'channel')) return validateOrganizationTemplateContent(value);
  if (has(value, 'phoneAlert') || has(value, 'publish')) return invalid(); // announcements and social posts never change
  if (has(value, 'sourceDesignId')) return validateOrganizationDesignInput(value);
  if (has(value, 'optionalFields')) return invalid(); // lead forms never change
  if (has(value, 'handoffWords')) return validateOrganizationAiSettingsContent(value);
  if (has(value, 'revenueMinor')) return validateOrganizationMonthlyGoalsContent(value);
  if (has(value, 'staffNote')) return validateOrganizationAiTrainingContent(value);
  if (isSopContent(value)) return validateSopContent(value);
  return isRankChartContent(value) ? validateOrganizationRankChartContent(value) : isAgreementContent(value) ? validateOrganizationAgreementContent(value)
    : isPlanContent(value) ? validateOrganizationMembershipPlanContent(value) : validateOrganizationProgramContent(value);
}
function targets(value: unknown): OrganizationSchoolTargets {
  if (value === 'ALL') return 'ALL';
  if (!Array.isArray(value) || value.length > ORGANIZATION_CRM_MAX_LOCATIONS) invalid();
  const ids = value.map((v) => uuid(v));
  if (new Set(ids).size !== ids.length) invalid();
  return ids;
}
export function validateOrganizationCrmCommand(value: unknown): OrganizationCrmCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const op = (value as Record<string, unknown>).operation;
  if (op === 'CREATE') {
    const r = exact(value, ['operation', 'kind', 'mode', 'sendToNewLocations', 'content', 'schoolIds']);
    if (!ORGANIZATION_CRM_KINDS.includes(r.kind as OrganizationCrmKind) || !ORGANIZATION_CRM_MODES.includes(r.mode as OrganizationCrmMode)
      || typeof r.sendToNewLocations !== 'boolean') invalid();
    const common = { operation: 'CREATE' as const, mode: r.mode as OrganizationCrmMode, sendToNewLocations: r.sendToNewLocations, schoolIds: targets(r.schoolIds) };
    if (r.kind === 'MEMBERSHIP_AGREEMENT') return { ...common, kind: 'MEMBERSHIP_AGREEMENT', content: validateOrganizationAgreementContent(r.content) };
    if (r.kind === 'RANK_CHART') return { ...common, kind: 'RANK_CHART', content: validateOrganizationRankChartContent(r.content) };
    if (r.kind === 'SOP') {
      if (common.mode !== 'LOCKED') invalid();
      return { ...common, mode: 'LOCKED', kind: 'SOP', content: validateSopContent(r.content) };
    }
    if (r.kind === 'BRAND_KIT') {
      if (common.mode !== 'LOCKED') invalid();
      return { ...common, mode: 'LOCKED', kind: 'BRAND_KIT', content: validateOrganizationBrandKitContent(r.content) };
    }
    if (r.kind === 'MESSAGE_TEMPLATE') return { ...common, kind: 'MESSAGE_TEMPLATE', content: validateOrganizationTemplateContent(r.content) };
    if (r.kind === 'ANNOUNCEMENT') {
      if (common.mode !== 'LOCKED' || common.sendToNewLocations) invalid();
      return { ...common, mode: 'LOCKED', sendToNewLocations: false, kind: 'ANNOUNCEMENT', content: validateOrganizationAnnouncementContent(r.content) };
    }
    if (r.kind === 'SOCIAL_POST') {
      if (common.mode !== 'STARTING_POINT' || common.sendToNewLocations) invalid();
      return { ...common, mode: 'STARTING_POINT', sendToNewLocations: false, kind: 'SOCIAL_POST', content: validateOrganizationSocialPostContent(r.content) };
    }
    if (r.kind === 'CREATIVE_DESIGN') return { ...common, kind: 'CREATIVE_DESIGN', content: validateOrganizationDesignInput(r.content) };
    if (r.kind === 'AI_TRAINING') return { ...common, kind: 'AI_TRAINING', content: validateOrganizationAiTrainingContent(r.content) };
    if (r.kind === 'AI_REPLY_SETTINGS') return { ...common, kind: 'AI_REPLY_SETTINGS', content: validateOrganizationAiSettingsContent(r.content) };
    if (r.kind === 'MONTHLY_GOALS') return { ...common, kind: 'MONTHLY_GOALS', content: validateOrganizationMonthlyGoalsContent(r.content) };
    if (r.kind === 'LEAD_FORM') {
      if (common.mode !== 'STARTING_POINT') invalid();
      return { ...common, mode: 'STARTING_POINT', kind: 'LEAD_FORM', content: validateOrganizationLeadFormContent(r.content) };
    }
    return r.kind === 'MEMBERSHIP_PLAN' ? { ...common, kind: 'MEMBERSHIP_PLAN', content: validateOrganizationMembershipPlanContent(r.content) }
      : { ...common, kind: 'PROGRAM', content: validateOrganizationProgramContent(r.content) };
  }
  if (op === 'UPDATE') {
    const r = exact(value, ['operation', 'itemId', 'expectedRevision', 'content']);
    return { operation: 'UPDATE', itemId: uuid(r.itemId), expectedRevision: positive(r.expectedRevision),
      content: anyContent(r.content) };
  }
  if (op === 'SEND') {
    const r = exact(value, ['operation', 'itemId', 'expectedRevision', 'schoolIds']);
    return { operation: 'SEND', itemId: uuid(r.itemId), expectedRevision: positive(r.expectedRevision), schoolIds: targets(r.schoolIds) };
  }
  if (op === 'STOP') {
    const r = exact(value, ['operation', 'itemId', 'expectedRevision']);
    return { operation: 'STOP', itemId: uuid(r.itemId), expectedRevision: positive(r.expectedRevision) };
  }
  return invalid();
}
export function validateOrganizationProgramId(value: unknown): string { return uuid(value); }

// ---------- answers from the database ----------
function text(value: unknown, max = 500): string {
  if (typeof value !== 'string' || value.length > max) unverified();
  return value;
}
function content(value: unknown): OrganizationProgramContent {
  try { return validateOrganizationProgramContent(value); } catch { return unverified(); }
}
const PLAN_CONTENT_KEYS = ['planCode', 'displayName', 'description', 'programItemId', 'availability', 'currency', 'classesPerWeek', 'features', 'paymentOptions'];
const OPTION_KEYS = ['optionNo', 'label', 'priceMinor', 'billingFrequency', 'payments', 'termMonths', 'downPaymentMinor', 'checkoutEnabled'];
function planContent(value: unknown): OrganizationMembershipPlanContent {
  const r = exact(value, PLAN_CONTENT_KEYS, unverified);
  if (!Array.isArray(r.paymentOptions) || !Array.isArray(r.features)) unverified();
  const options = r.paymentOptions.map((o: unknown, i: number) => {
    const x = exact(o, OPTION_KEYS, unverified);
    if (x.optionNo !== i + 1) unverified();
    return x;
  });
  try {
    const input = { ...r, paymentOptions: options.map(({ optionNo: _o, ...rest }) => { void _o; return rest; }) };
    const v = validateOrganizationMembershipPlanContent(input);
    return { planCode: v.planCode, displayName: v.displayName, description: (r.description as string | null), programItemId: v.programItemId ?? null,
      availability: v.availability, currency: v.currency, classesPerWeek: (r.classesPerWeek as number | null), features: v.features ?? [],
      paymentOptions: options.map((x) => ({ optionNo: x.optionNo as number, label: x.label as string, priceMinor: x.priceMinor as number,
        billingFrequency: x.billingFrequency as MembershipPaymentOption['billingFrequency'], payments: x.payments as number | null,
        termMonths: x.termMonths as number | null, downPaymentMinor: x.downPaymentMinor as number | null, checkoutEnabled: x.checkoutEnabled as boolean })) };
  } catch { return unverified(); }
}
const STATES: readonly OrganizationDeliveryState[] = ['CURRENT', 'NEWER_VERSION_WAITING', 'CHANGED_LOCALLY', 'DETACHED'];
function delivery(value: unknown): OrganizationCrmDelivery {
  const r = exact(value, ['schoolId', 'programId', 'membershipPlanId', 'agreementVersionId', 'curriculumId', 'sopId', 'brandingSchoolId', 'messageTemplateId', 'announcementId',
    'socialPostId', 'creativeDesignId', 'aiTrainingItemId', 'aiSettingsSchoolId', 'leadFormId', 'monthlyGoalSchoolId', 'deliveredVersion', 'localChanged', 'status', 'state'], unverified);
  if ([r.programId, r.membershipPlanId, r.agreementVersionId, r.curriculumId, r.sopId, r.brandingSchoolId, r.messageTemplateId, r.announcementId,
    r.socialPostId, r.creativeDesignId, r.aiTrainingItemId, r.aiSettingsSchoolId, r.leadFormId, r.monthlyGoalSchoolId].filter((x) => x !== null).length !== 1) unverified();
  const opt = (x: unknown) => (x === null ? null : uuid(x, unverified));
  if (typeof r.localChanged !== 'boolean' || (r.status !== 'ACTIVE' && r.status !== 'DETACHED') || !STATES.includes(r.state as OrganizationDeliveryState)) unverified();
  return { schoolId: uuid(r.schoolId, unverified), programId: r.programId === null ? null : uuid(r.programId, unverified),
    membershipPlanId: r.membershipPlanId === null ? null : uuid(r.membershipPlanId, unverified),
    agreementVersionId: r.agreementVersionId === null ? null : uuid(r.agreementVersionId, unverified),
    curriculumId: r.curriculumId === null ? null : uuid(r.curriculumId, unverified), sopId: r.sopId === null ? null : uuid(r.sopId, unverified),
    brandingSchoolId: opt(r.brandingSchoolId), messageTemplateId: opt(r.messageTemplateId), announcementId: opt(r.announcementId),
    socialPostId: opt(r.socialPostId), creativeDesignId: opt(r.creativeDesignId), aiTrainingItemId: opt(r.aiTrainingItemId),
    aiSettingsSchoolId: opt(r.aiSettingsSchoolId), leadFormId: opt(r.leadFormId), monthlyGoalSchoolId: opt(r.monthlyGoalSchoolId), deliveredVersion: positive(r.deliveredVersion, unverified),
    localChanged: r.localChanged, status: r.status, state: r.state as OrganizationDeliveryState };
}
function item(value: unknown): OrganizationCrmItem {
  const r = exact(value, ['itemId', 'kind', 'mode', 'status', 'name', 'contentVersion', 'revision', 'sendToNewLocations', 'content', 'deliveries'], unverified);
  if (!ORGANIZATION_CRM_KINDS.includes(r.kind as OrganizationCrmKind) || !ORGANIZATION_CRM_MODES.includes(r.mode as OrganizationCrmMode) || (r.status !== 'ACTIVE' && r.status !== 'STOPPED')
    || typeof r.sendToNewLocations !== 'boolean' || !Array.isArray(r.deliveries)) unverified();
  const base = { itemId: uuid(r.itemId, unverified), mode: r.mode as OrganizationCrmMode, status: r.status as 'ACTIVE' | 'STOPPED', name: text(r.name, Math.max(PROGRAM_NAME_MAX_LENGTH, ORGANIZATION_AGREEMENT_TITLE_MAX)),
    contentVersion: positive(r.contentVersion, unverified), revision: positive(r.revision, unverified), sendToNewLocations: r.sendToNewLocations,
    deliveries: r.deliveries.map(delivery) };
  if (r.kind === 'MEMBERSHIP_AGREEMENT') {
    try { return { ...base, kind: 'MEMBERSHIP_AGREEMENT', content: validateOrganizationAgreementContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'RANK_CHART') {
    try { return { ...base, kind: 'RANK_CHART', content: validateOrganizationRankChartContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'SOP') {
    if (base.mode !== 'LOCKED') unverified();
    try { return { ...base, kind: 'SOP', content: validateSopContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'BRAND_KIT') {
    if (base.mode !== 'LOCKED') unverified();
    try { return { ...base, kind: 'BRAND_KIT', content: validateOrganizationBrandKitContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'MESSAGE_TEMPLATE') {
    try { return { ...base, kind: 'MESSAGE_TEMPLATE', content: validateOrganizationTemplateContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'ANNOUNCEMENT') {
    if (base.mode !== 'LOCKED' || base.sendToNewLocations) unverified();
    try { return { ...base, kind: 'ANNOUNCEMENT', content: validateOrganizationAnnouncementContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'SOCIAL_POST') {
    if (base.mode !== 'STARTING_POINT' || base.sendToNewLocations) unverified();
    try { return { ...base, kind: 'SOCIAL_POST', content: validateOrganizationSocialPostContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'CREATIVE_DESIGN') {
    const c = exact(r.content, ['sourceSchoolId', 'sourceDesignId', 'name', 'sizeCode', 'photoCount'], unverified);
    if (typeof c.sizeCode !== 'string' || !/^[A-Z0-9_]{1,40}$/.test(c.sizeCode) || !Number.isInteger(c.photoCount) || (c.photoCount as number) < 0) unverified();
    return { ...base, kind: 'CREATIVE_DESIGN', content: { sourceSchoolId: uuid(c.sourceSchoolId, unverified), sourceDesignId: uuid(c.sourceDesignId, unverified),
      name: text(c.name, 80), sizeCode: c.sizeCode, photoCount: c.photoCount as number } };
  }
  if (r.kind === 'AI_TRAINING') {
    try { return { ...base, kind: 'AI_TRAINING', content: validateOrganizationAiTrainingContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'AI_REPLY_SETTINGS') {
    try { return { ...base, kind: 'AI_REPLY_SETTINGS', content: validateOrganizationAiSettingsContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'LEAD_FORM') {
    if (base.mode !== 'STARTING_POINT') unverified();
    try { return { ...base, kind: 'LEAD_FORM', content: validateOrganizationLeadFormContent(r.content) }; } catch { return unverified(); }
  }
  if (r.kind === 'MONTHLY_GOALS') {
    try { return { ...base, kind: 'MONTHLY_GOALS', content: validateOrganizationMonthlyGoalsContent(r.content) }; } catch { return unverified(); }
  }
  return r.kind === 'MEMBERSHIP_PLAN' ? { ...base, kind: 'MEMBERSHIP_PLAN', content: planContent(r.content) } : { ...base, kind: 'PROGRAM', content: content(r.content) };
}
export function verifyOrganizationCrm(value: unknown, organizationId: string): OrganizationCrm {
  const r = exact(value, ['organizationId', 'organizationName', 'locations', 'items'], unverified);
  if (uuid(r.organizationId, unverified) !== organizationId.toLowerCase() || !Array.isArray(r.locations) || !Array.isArray(r.items)) unverified();
  const locations = r.locations.map((l: unknown) => {
    const x = exact(l, ['schoolId', 'name', 'timezone'], unverified);
    return { schoolId: uuid(x.schoolId, unverified), name: text(x.name), timezone: text(x.timezone, 100) };
  });
  return { organizationId: organizationId.toLowerCase(), organizationName: text(r.organizationName), locations, items: r.items.map(item) };
}
const RESULTS: readonly OrganizationDeliveryResult[] = ['CREATED', 'LINKED', 'UPDATED', 'CURRENT', 'NEWER_VERSION_WAITING', 'SKIPPED'];
function locationResult(value: unknown): OrganizationLocationResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) unverified();
  const r = value as Record<string, unknown>;
  if (!RESULTS.includes(r.result as OrganizationDeliveryResult) || Object.keys(r).some((k) => !['schoolId', 'result', 'programId', 'membershipPlanId', 'agreementVersionId', 'curriculumId', 'sopId', 'brandingSchoolId', 'messageTemplateId', 'announcementId', 'socialPostId', 'creativeDesignId', 'aiTrainingItemId', 'aiSettingsSchoolId', 'leadFormId', 'monthlyGoalSchoolId', 'reason'].includes(k))) unverified();
  const out: OrganizationLocationResult = { schoolId: uuid(r.schoolId, unverified), result: r.result as OrganizationDeliveryResult };
  if (r.programId !== undefined) out.programId = uuid(r.programId, unverified);
  if (r.membershipPlanId !== undefined) out.membershipPlanId = uuid(r.membershipPlanId, unverified);
  if (r.agreementVersionId !== undefined) out.agreementVersionId = uuid(r.agreementVersionId, unverified);
  if (r.curriculumId !== undefined) out.curriculumId = uuid(r.curriculumId, unverified);
  if (r.sopId !== undefined) out.sopId = uuid(r.sopId, unverified);
  if (r.brandingSchoolId !== undefined) out.brandingSchoolId = uuid(r.brandingSchoolId, unverified);
  if (r.messageTemplateId !== undefined) out.messageTemplateId = uuid(r.messageTemplateId, unverified);
  if (r.announcementId !== undefined) out.announcementId = uuid(r.announcementId, unverified);
  if (r.socialPostId !== undefined) out.socialPostId = uuid(r.socialPostId, unverified);
  if (r.creativeDesignId !== undefined) out.creativeDesignId = uuid(r.creativeDesignId, unverified);
  if (r.aiTrainingItemId !== undefined) out.aiTrainingItemId = uuid(r.aiTrainingItemId, unverified);
  if (r.aiSettingsSchoolId !== undefined) out.aiSettingsSchoolId = uuid(r.aiSettingsSchoolId, unverified);
  if (r.leadFormId !== undefined) out.leadFormId = uuid(r.leadFormId, unverified);
  if (r.monthlyGoalSchoolId !== undefined) out.monthlyGoalSchoolId = uuid(r.monthlyGoalSchoolId, unverified);
  if (r.reason !== undefined) out.reason = text(r.reason, 80);
  return out;
}
export function verifyOrganizationCrmCommandResult(value: unknown, operation: OrganizationCrmCommand['operation']): OrganizationCrmCommandResult {
  const r = exact(value, ['operation', 'item', 'locations', 'replayed'], unverified);
  if (r.operation !== operation || typeof r.replayed !== 'boolean' || !Array.isArray(r.locations)) unverified();
  return { operation, item: item(r.item), locations: r.locations.map(locationResult), replayed: r.replayed };
}
export function verifySchoolOrganizationPrograms(value: unknown): SchoolOrganizationPrograms {
  const r = exact(value, ['programs'], unverified);
  if (!Array.isArray(r.programs)) unverified();
  return { programs: r.programs.map((p: unknown) => {
    const x = exact(p, ['programId', 'itemId', 'mode', 'deliveredVersion', 'latestVersion', 'localChanged', 'newerVersion'], unverified);
    if (!ORGANIZATION_CRM_MODES.includes(x.mode as OrganizationCrmMode) || typeof x.localChanged !== 'boolean' || typeof x.newerVersion !== 'boolean') unverified();
    return { programId: uuid(x.programId, unverified), itemId: uuid(x.itemId, unverified), mode: x.mode as OrganizationCrmMode,
      deliveredVersion: positive(x.deliveredVersion, unverified), latestVersion: positive(x.latestVersion, unverified),
      localChanged: x.localChanged, newerVersion: x.newerVersion };
  }) };
}
export function verifySchoolOrganizationMembershipPlans(value: unknown): SchoolOrganizationMembershipPlans {
  const r = exact(value, ['plans'], unverified);
  if (!Array.isArray(r.plans)) unverified();
  return { plans: r.plans.map((p: unknown) => {
    const x = exact(p, ['planId', 'itemId', 'mode', 'deliveredVersion', 'latestVersion', 'localChanged', 'newerVersion'], unverified);
    if (!ORGANIZATION_CRM_MODES.includes(x.mode as OrganizationCrmMode) || typeof x.localChanged !== 'boolean' || typeof x.newerVersion !== 'boolean') unverified();
    return { planId: uuid(x.planId, unverified), itemId: uuid(x.itemId, unverified), mode: x.mode as OrganizationCrmMode,
      deliveredVersion: positive(x.deliveredVersion, unverified), latestVersion: positive(x.latestVersion, unverified),
      localChanged: x.localChanged, newerVersion: x.newerVersion };
  }) };
}
export function verifyOrganizationLocationResult(value: unknown): OrganizationLocationResult { return locationResult(value); }
export function verifySchoolOrganizationAgreement(value: unknown): SchoolOrganizationAgreementRead {
  const r = exact(value, ['agreement'], unverified);
  if (r.agreement === null) return { agreement: null };
  const x = exact(r.agreement, ['itemId', 'mode', 'agreementVersionId', 'deliveredVersion', 'latestVersion', 'localChanged', 'newerVersion'], unverified);
  if (!ORGANIZATION_CRM_MODES.includes(x.mode as OrganizationCrmMode) || typeof x.localChanged !== 'boolean' || typeof x.newerVersion !== 'boolean') unverified();
  return { agreement: { itemId: uuid(x.itemId, unverified), mode: x.mode as OrganizationCrmMode, agreementVersionId: uuid(x.agreementVersionId, unverified),
    deliveredVersion: positive(x.deliveredVersion, unverified), latestVersion: positive(x.latestVersion, unverified),
    localChanged: x.localChanged, newerVersion: x.newerVersion } };
}
export function verifySchoolOrganizationRankCharts(value: unknown): SchoolOrganizationRankCharts {
  const r = exact(value, ['rankCharts'], unverified);
  if (!Array.isArray(r.rankCharts)) unverified();
  return { rankCharts: r.rankCharts.map((p: unknown) => {
    const x = exact(p, ['curriculumId', 'itemId', 'mode', 'deliveredVersion', 'latestVersion', 'localChanged', 'newerVersion'], unverified);
    if (!ORGANIZATION_CRM_MODES.includes(x.mode as OrganizationCrmMode) || typeof x.localChanged !== 'boolean' || typeof x.newerVersion !== 'boolean') unverified();
    return { curriculumId: uuid(x.curriculumId, unverified), itemId: uuid(x.itemId, unverified), mode: x.mode as OrganizationCrmMode,
      deliveredVersion: positive(x.deliveredVersion, unverified), latestVersion: positive(x.latestVersion, unverified),
      localChanged: x.localChanged, newerVersion: x.newerVersion };
  }) };
}
export function verifySchoolOrganizationMarketing(value: unknown): SchoolOrganizationMarketing {
  const r = exact(value, ['branding', 'templates', 'announcements', 'posts', 'designs'], unverified);
  if (!Array.isArray(r.templates) || !Array.isArray(r.announcements) || !Array.isArray(r.posts) || !Array.isArray(r.designs)) unverified();
  let branding: SchoolOrganizationMarketing['branding'] = null;
  if (r.branding !== null) {
    const b = exact(r.branding, ['itemId', 'mode'], unverified);
    if (b.mode !== 'LOCKED') unverified();
    branding = { itemId: uuid(b.itemId, unverified), mode: 'LOCKED' };
  }
  return { branding,
    templates: r.templates.map((p: unknown) => {
      const x = exact(p, ['templateId', 'itemId', 'mode', 'deliveredVersion', 'latestVersion', 'localChanged', 'newerVersion'], unverified);
      if (!ORGANIZATION_CRM_MODES.includes(x.mode as OrganizationCrmMode) || typeof x.localChanged !== 'boolean' || typeof x.newerVersion !== 'boolean') unverified();
      return { templateId: uuid(x.templateId, unverified), itemId: uuid(x.itemId, unverified), mode: x.mode as OrganizationCrmMode,
        deliveredVersion: positive(x.deliveredVersion, unverified), latestVersion: positive(x.latestVersion, unverified),
        localChanged: x.localChanged, newerVersion: x.newerVersion };
    }),
    announcements: r.announcements.map((a: unknown) => { const x = exact(a, ['announcementId', 'itemId'], unverified);
      return { announcementId: uuid(x.announcementId, unverified), itemId: uuid(x.itemId, unverified) }; }),
    posts: r.posts.map((a: unknown) => { const x = exact(a, ['postId', 'itemId', 'publish', 'suggestedBoost'], unverified);
      let boost: OrganizationSuggestedBoost | null = null;
      if (!ORGANIZATION_SOCIAL_POST_PUBLISH.includes(x.publish as OrganizationSocialPostPublish)) unverified();
      if (x.suggestedBoost !== null) {
        const b = exact(x.suggestedBoost, ['budgetCents', 'days'], unverified);
        if (!Number.isInteger(b.budgetCents) || !Number.isInteger(b.days)) unverified();
        boost = { budgetCents: b.budgetCents as number, days: b.days as number };
      }
      return { postId: uuid(x.postId, unverified), itemId: uuid(x.itemId, unverified), publish: x.publish as OrganizationSocialPostPublish, suggestedBoost: boost }; }),
    designs: r.designs.map((p: unknown) => {
      const x = exact(p, ['designId', 'itemId', 'mode', 'deliveredVersion', 'latestVersion', 'localChanged', 'newerVersion'], unverified);
      if (!ORGANIZATION_CRM_MODES.includes(x.mode as OrganizationCrmMode) || typeof x.localChanged !== 'boolean' || typeof x.newerVersion !== 'boolean') unverified();
      return { designId: uuid(x.designId, unverified), itemId: uuid(x.itemId, unverified), mode: x.mode as OrganizationCrmMode,
        deliveredVersion: positive(x.deliveredVersion, unverified), latestVersion: positive(x.latestVersion, unverified),
        localChanged: x.localChanged, newerVersion: x.newerVersion };
    }) };
}

// ---------- 0750 group staff and regions ----------
export const ORGANIZATION_CRM_STAFF_COMMAND = 'organization-crm.staff';
export const ORGANIZATION_REGION_NAME_MAX = 120;
export interface OrganizationStaffGrant { grantId: string; schoolId: string; roleId: string; roleName: string; owner: boolean; regional: boolean }
export interface OrganizationStaffPerson { principalId: string; name: string; email: string; grants: OrganizationStaffGrant[] }
export interface OrganizationStaffRole { schoolId: string; roleId: string; roleName: string }
export interface OrganizationRegionManager { managerId: string; principalId: string }
export interface OrganizationRegion { regionId: string; name: string; version: number; schoolIds: string[]; managers: OrganizationRegionManager[] }
export interface OrganizationCrmStaff {
  locations: { schoolId: string; name: string }[]; people: OrganizationStaffPerson[]; roles: OrganizationStaffRole[]; regions: OrganizationRegion[];
}
export type OrganizationCrmStaffCommand =
  | { operation: 'ASSIGN'; principalId: string; schoolId: string; roleId: string }
  | { operation: 'END_GRANT'; grantId: string }
  | { operation: 'REGION_CREATE'; name: string; schoolIds: string[] }
  | { operation: 'REGION_UPDATE'; regionId: string; expectedVersion: number; name: string; schoolIds: string[] }
  | { operation: 'REGION_END'; regionId: string; expectedVersion: number }
  | { operation: 'MANAGER_ADD'; regionId: string; principalId: string }
  | { operation: 'MANAGER_END'; managerId: string };
export interface OrganizationCrmStaffResult { operation: OrganizationCrmStaffCommand['operation']; entityId: string; staff: OrganizationCrmStaff; replayed: boolean }

/** A region name: 1..120 characters, trimmed, no control characters or angle brackets (the 0622 name rule). */
export function validateOrganizationRegionName(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > ORGANIZATION_REGION_NAME_MAX || value.trim() !== value || CONTROL.test(value) || /[<>]/.test(value)) invalid();
  return value;
}
function schoolList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > ORGANIZATION_CRM_MAX_LOCATIONS) invalid();
  const ids = [...new Set(value.map((x) => uuid(x)))].sort();
  return ids;
}
export function validateOrganizationCrmStaffCommand(value: unknown): OrganizationCrmStaffCommand {
  const op = value && typeof value === 'object' && !Array.isArray(value) ? (value as { operation?: unknown }).operation : undefined;
  switch (op) {
    case 'ASSIGN': { const v = exact(value, ['operation', 'principalId', 'schoolId', 'roleId']);
      return { operation: op, principalId: uuid(v.principalId), schoolId: uuid(v.schoolId), roleId: uuid(v.roleId) }; }
    case 'END_GRANT': { const v = exact(value, ['operation', 'grantId']); return { operation: op, grantId: uuid(v.grantId) }; }
    case 'REGION_CREATE': { const v = exact(value, ['operation', 'name', 'schoolIds']);
      return { operation: op, name: validateOrganizationRegionName(v.name), schoolIds: schoolList(v.schoolIds) }; }
    case 'REGION_UPDATE': { const v = exact(value, ['operation', 'regionId', 'expectedVersion', 'name', 'schoolIds']);
      return { operation: op, regionId: uuid(v.regionId), expectedVersion: positive(v.expectedVersion), name: validateOrganizationRegionName(v.name), schoolIds: schoolList(v.schoolIds) }; }
    case 'REGION_END': { const v = exact(value, ['operation', 'regionId', 'expectedVersion']);
      return { operation: op, regionId: uuid(v.regionId), expectedVersion: positive(v.expectedVersion) }; }
    case 'MANAGER_ADD': { const v = exact(value, ['operation', 'regionId', 'principalId']); return { operation: op, regionId: uuid(v.regionId), principalId: uuid(v.principalId) }; }
    case 'MANAGER_END': { const v = exact(value, ['operation', 'managerId']); return { operation: op, managerId: uuid(v.managerId) }; }
    default: return invalid();
  }
}
const vid = (value: unknown) => uuid(value, unverified);
const flag = (value: unknown) => { if (typeof value !== 'boolean') unverified(); return value; };
const list = (value: unknown, max = 5000) => { if (!Array.isArray(value) || value.length > max) unverified(); return value as unknown[]; };
export function verifyOrganizationCrmStaff(value: unknown): OrganizationCrmStaff {
  const v = exact(value, ['locations', 'people', 'roles', 'regions'], unverified);
  return {
    locations: list(v.locations, ORGANIZATION_CRM_MAX_LOCATIONS).map((x) => { const l = exact(x, ['schoolId', 'name'], unverified); return { schoolId: vid(l.schoolId), name: text(l.name, 200) }; }),
    people: list(v.people).map((x) => {
      const p = exact(x, ['principalId', 'name', 'email', 'grants'], unverified);
      return { principalId: vid(p.principalId), name: text(p.name, 200), email: text(p.email, 254),
        grants: (p.grants === null ? [] : list(p.grants, 2000)).map((y) => { const g = exact(y, ['grantId', 'schoolId', 'roleId', 'roleName', 'owner', 'regional'], unverified);
          return { grantId: vid(g.grantId), schoolId: vid(g.schoolId), roleId: vid(g.roleId), roleName: text(g.roleName, 200), owner: flag(g.owner), regional: flag(g.regional) }; }) };
    }),
    roles: list(v.roles, 20000).map((x) => { const r = exact(x, ['schoolId', 'roleId', 'roleName'], unverified); return { schoolId: vid(r.schoolId), roleId: vid(r.roleId), roleName: text(r.roleName, 200) }; }),
    regions: list(v.regions, 500).map((x) => {
      const r = exact(x, ['regionId', 'name', 'version', 'schoolIds', 'managers'], unverified);
      return { regionId: vid(r.regionId), name: text(r.name, ORGANIZATION_REGION_NAME_MAX), version: positive(r.version, unverified),
        schoolIds: list(r.schoolIds, ORGANIZATION_CRM_MAX_LOCATIONS).map(vid),
        managers: list(r.managers, 500).map((y) => { const m = exact(y, ['managerId', 'principalId'], unverified); return { managerId: vid(m.managerId), principalId: vid(m.principalId) }; }) };
    }),
  };
}
export function verifyOrganizationCrmStaffResult(value: unknown, operation: OrganizationCrmStaffCommand['operation']): OrganizationCrmStaffResult {
  const v = exact(value, ['operation', 'entityId', 'staff', 'replayed'], unverified);
  if (v.operation !== operation) unverified();
  return { operation, entityId: vid(v.entityId), staff: verifyOrganizationCrmStaff(v.staff), replayed: flag(v.replayed) };
}

// ---------- group SOP acknowledgements (0751) ----------
export interface OrganizationSopLocation {
  schoolId: string; schoolName: string; sopId: string; version: number; deliveredVersion: number; staffCount: number; acknowledgedCount: number;
  notAcknowledged: { principalId: string; name: string }[];
}
export interface OrganizationSopProgress { sops: { itemId: string; name: string; contentVersion: number; locations: OrganizationSopLocation[] }[] }

const count0 = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) unverified();
  return value;
};
export function verifyOrganizationSopProgress(value: unknown): OrganizationSopProgress {
  const r = exact(value, ['sops'], unverified);
  if (!Array.isArray(r.sops)) unverified();
  return { sops: r.sops.map((x: unknown) => {
    const y = exact(x, ['itemId', 'name', 'contentVersion', 'locations'], unverified);
    if (!Array.isArray(y.locations)) unverified();
    return { itemId: uuid(y.itemId, unverified), name: text(y.name, SOP_TITLE_MAX), contentVersion: positive(y.contentVersion, unverified),
      locations: y.locations.map((l: unknown) => {
        const z = exact(l, ['schoolId', 'schoolName', 'sopId', 'version', 'deliveredVersion', 'staffCount', 'acknowledgedCount', 'notAcknowledged'], unverified);
        if (!Array.isArray(z.notAcknowledged)) unverified();
        return { schoolId: uuid(z.schoolId, unverified), schoolName: text(z.schoolName), sopId: uuid(z.sopId, unverified), version: positive(z.version, unverified),
          deliveredVersion: positive(z.deliveredVersion, unverified), staffCount: count0(z.staffCount), acknowledgedCount: count0(z.acknowledgedCount),
          notAcknowledged: z.notAcknowledged.map((n: unknown) => { const m = exact(n, ['principalId', 'name'], unverified);
            return { principalId: uuid(m.principalId, unverified), name: text(m.name, 300) }; }) };
      }) };
  }) };
}
/** School CRM (0754): verify what the organization sends to this location's AI team and lead forms. */
export function verifySchoolOrganizationAi(value: unknown): SchoolOrganizationAi {
  const r = exact(value, ['settings', 'trainingItems', 'leadForms'], unverified);
  if (!Array.isArray(r.trainingItems) || !Array.isArray(r.leadForms)) unverified();
  const mode = (m: unknown) => { if (!ORGANIZATION_CRM_MODES.includes(m as OrganizationCrmMode)) unverified(); return m as OrganizationCrmMode; };
  const bool = (b: unknown) => { if (typeof b !== 'boolean') unverified(); return b as boolean; };
  let settings: SchoolOrganizationAi['settings'] = null;
  if (r.settings !== null) {
    const x = exact(r.settings, ['itemId', 'mode', 'localChanged', 'newerVersion'], unverified);
    settings = { itemId: uuid(x.itemId, unverified), mode: mode(x.mode), localChanged: bool(x.localChanged), newerVersion: bool(x.newerVersion) };
  }
  return {
    settings,
    trainingItems: r.trainingItems.map((a: unknown) => {
      const x = exact(a, ['trainingItemId', 'itemId', 'mode', 'deliveredVersion', 'latestVersion', 'localChanged', 'newerVersion'], unverified);
      return { trainingItemId: uuid(x.trainingItemId, unverified), itemId: uuid(x.itemId, unverified), mode: mode(x.mode),
        deliveredVersion: positive(x.deliveredVersion, unverified), latestVersion: positive(x.latestVersion, unverified),
        localChanged: bool(x.localChanged), newerVersion: bool(x.newerVersion) };
    }),
    leadForms: r.leadForms.map((a: unknown) => { const x = exact(a, ['formId', 'itemId'], unverified); return { formId: uuid(x.formId, unverified), itemId: uuid(x.itemId, unverified) }; }),
  };
}

/** 0755: the group owner moves a student to another location of the group (staff choose to keep the membership or start a new one). */
export const ORGANIZATION_CRM_TRANSFER_COMMAND = 'organization-crm.student.transfer';
export const ORGANIZATION_CRM_STUDENT_SEARCH_COMMAND = 'organization-crm.student.search';
export const SCHOOL_STUDENT_TRANSFERS_READ_COMMAND = 'school.student-transfers.read';
export const ORGANIZATION_TRANSFER_MEMBERSHIP = ['KEEP', 'START_NEW'] as const;
export type OrganizationTransferMembership = (typeof ORGANIZATION_TRANSFER_MEMBERSHIP)[number];
export interface OrganizationStudentTransferInput { fromSchoolId: string; studentProfileId: string; toSchoolId: string; membership: OrganizationTransferMembership }
export interface OrganizationStudentSearchInput { schoolId: string; text: string }
export interface OrganizationStudentSearch { schoolId: string; students: { studentProfileId: string; name: string }[] }
export type OrganizationTransferBeltResult = 'MOVED' | 'ALREADY_THERE' | 'NOT_MATCHED';
export interface OrganizationTransferSummary {
  attendance: { classes: number; first: string | null; last: string | null };
  belts: { program: string; belt: string; on: string }[];
  achievements: { name: string; on: string }[];
  memberships: { planCode: string; state: string; endsOn: string | null }[];
  beltsMoved: { program: string; belt: string; result: OrganizationTransferBeltResult }[];
}
export interface OrganizationStudentTransfer {
  transferId: string; fromSchoolId: string; toSchoolId: string; fromStudentProfileId: string; toStudentProfileId: string;
  studentName: string; membership: OrganizationTransferMembership; summary: OrganizationTransferSummary; createdAt: string;
}
export interface OrganizationStudentTransferResult { transfer: OrganizationStudentTransfer; replayed: boolean }
export interface OrganizationStudentTransfers { transfers: OrganizationStudentTransfer[] }
export interface SchoolStudentTransfers { transfers: OrganizationStudentTransfer[]; locations: { schoolId: string; name: string }[] }

export function validateOrganizationStudentTransfer(value: unknown): OrganizationStudentTransferInput {
  const r = exact(value, ['fromSchoolId', 'studentProfileId', 'toSchoolId', 'membership']);
  const fromSchoolId = uuid(r.fromSchoolId); const toSchoolId = uuid(r.toSchoolId);
  if (fromSchoolId === toSchoolId || !ORGANIZATION_TRANSFER_MEMBERSHIP.includes(r.membership as OrganizationTransferMembership)) invalid();
  return { fromSchoolId, studentProfileId: uuid(r.studentProfileId), toSchoolId, membership: r.membership as OrganizationTransferMembership };
}
export function validateOrganizationStudentSearch(value: unknown): OrganizationStudentSearchInput {
  const r = exact(value, ['schoolId', 'text']);
  if (typeof r.text !== 'string' || r.text.length > 80 || CONTROL.test(r.text)) invalid();
  return { schoolId: uuid(r.schoolId), text: r.text };
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const vtext = (value: unknown, max = 300): string => { if (typeof value !== 'string' || value.length > max) unverified(); return value as string; };
const vday = (value: unknown): string => { if (typeof value !== 'string' || !DAY.test(value)) unverified(); return value as string; };
const vdayOrNull = (value: unknown): string | null => value === null ? null : vday(value);
function transferSummary(value: unknown): OrganizationTransferSummary {
  const r = exact(value, ['attendance', 'belts', 'achievements', 'memberships', 'beltsMoved'], unverified);
  const a = exact(r.attendance, ['classes', 'first', 'last'], unverified);
  if (!Number.isInteger(a.classes) || (a.classes as number) < 0) unverified();
  return {
    attendance: { classes: a.classes as number, first: vdayOrNull(a.first), last: vdayOrNull(a.last) },
    belts: list(r.belts, 100).map((b) => { const x = exact(b, ['program', 'belt', 'on'], unverified); return { program: vtext(x.program), belt: vtext(x.belt), on: vday(x.on) }; }),
    achievements: list(r.achievements, 100).map((b) => { const x = exact(b, ['name', 'on'], unverified); return { name: vtext(x.name), on: vday(x.on) }; }),
    memberships: list(r.memberships, 100).map((b) => { const x = exact(b, ['planCode', 'state', 'endsOn'], unverified); return { planCode: vtext(x.planCode), state: vtext(x.state, 40), endsOn: vdayOrNull(x.endsOn) }; }),
    beltsMoved: list(r.beltsMoved, 100).map((b) => {
      const x = exact(b, ['program', 'belt', 'result'], unverified);
      if (!['MOVED', 'ALREADY_THERE', 'NOT_MATCHED'].includes(x.result as string)) unverified();
      return { program: vtext(x.program), belt: vtext(x.belt), result: x.result as OrganizationTransferBeltResult };
    }),
  };
}
function transfer(value: unknown): OrganizationStudentTransfer {
  const r = exact(value, ['transferId', 'fromSchoolId', 'toSchoolId', 'fromStudentProfileId', 'toStudentProfileId', 'studentName', 'membership', 'summary', 'createdAt'], unverified);
  if (!ORGANIZATION_TRANSFER_MEMBERSHIP.includes(r.membership as OrganizationTransferMembership)) unverified();
  if (typeof r.createdAt !== 'string' || Number.isNaN(Date.parse(r.createdAt))) unverified();
  return { transferId: vid(r.transferId), fromSchoolId: vid(r.fromSchoolId), toSchoolId: vid(r.toSchoolId), fromStudentProfileId: vid(r.fromStudentProfileId),
    toStudentProfileId: vid(r.toStudentProfileId), studentName: vtext(r.studentName), membership: r.membership as OrganizationTransferMembership,
    summary: transferSummary(r.summary), createdAt: r.createdAt as string };
}
export function verifyOrganizationStudentTransferResult(value: unknown, input: OrganizationStudentTransferInput): OrganizationStudentTransferResult {
  const r = exact(value, ['transfer', 'replayed'], unverified);
  const t = transfer(r.transfer);
  if (t.fromSchoolId !== input.fromSchoolId || t.toSchoolId !== input.toSchoolId || t.fromStudentProfileId !== input.studentProfileId || t.membership !== input.membership) unverified();
  return { transfer: t, replayed: flag(r.replayed) };
}
export function verifyOrganizationStudentTransfers(value: unknown): OrganizationStudentTransfers {
  const r = exact(value, ['transfers'], unverified);
  return { transfers: list(r.transfers, 100).map(transfer) };
}
export function verifyOrganizationStudentSearch(value: unknown, schoolId: string): OrganizationStudentSearch {
  const r = exact(value, ['schoolId', 'students'], unverified);
  if (vid(r.schoolId) !== schoolId) unverified();
  return { schoolId, students: list(r.students, 50).map((s) => { const x = exact(s, ['studentProfileId', 'name'], unverified); return { studentProfileId: vid(x.studentProfileId), name: vtext(x.name) }; }) };
}
export function verifySchoolStudentTransfers(value: unknown): SchoolStudentTransfers {
  const r = exact(value, ['transfers', 'locations'], unverified);
  return { transfers: list(r.transfers, 100).map(transfer),
    locations: list(r.locations, 300).map((s) => { const x = exact(s, ['schoolId', 'name'], unverified); return { schoolId: vid(x.schoolId), name: vtext(x.name) }; }) };
}

/** 0772: a live group owner finds people and open leads at every active location of the group (read only). */
export const ORGANIZATION_CRM_PEOPLE_SEARCH_COMMAND = 'organization-crm.people.search';
export const ORGANIZATION_PEOPLE_SEARCH_MAX = 80;
export interface OrganizationPeopleSearchInput { text: string }
export interface OrganizationPersonHit {
  personId: string; schoolId: string; schoolName: string; givenName: string; familyName: string; email: string | null; phoneE164: string | null;
  student: boolean; guardian: boolean; lead: boolean;
}
export interface OrganizationLeadHit {
  leadId: string; schoolId: string; schoolName: string; givenName: string; familyName: string; email: string | null; phoneE164: string | null;
  nextFollowUpAt: string | null; createdAt: string;
}
export interface OrganizationPeopleSearch { people: OrganizationPersonHit[]; leads: OrganizationLeadHit[]; leadCounts: { schoolId: string; schoolName: string; open: number }[] }
export function validateOrganizationPeopleSearch(value: unknown): OrganizationPeopleSearchInput {
  const r = exact(value, ['text']);
  if (typeof r.text !== 'string' || r.text.trim().length > ORGANIZATION_PEOPLE_SEARCH_MAX || CONTROL.test(r.text)) invalid();
  return { text: r.text.trim() };
}
const vinstant = (value: unknown): string => { if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) unverified(); return value as string; };
const vnullText = (value: unknown, max: number): string | null => value === null ? null : vtext(value, max);
export function verifyOrganizationPeopleSearch(value: unknown): OrganizationPeopleSearch {
  const r = exact(value, ['people', 'leads', 'leadCounts'], unverified);
  const people = list(r.people, 50).map((p) => {
    const x = exact(p, ['personId', 'schoolId', 'schoolName', 'givenName', 'familyName', 'email', 'phoneE164', 'student', 'guardian', 'lead'], unverified);
    return { personId: vid(x.personId), schoolId: vid(x.schoolId), schoolName: vtext(x.schoolName), givenName: vtext(x.givenName), familyName: vtext(x.familyName),
      email: vnullText(x.email, 320), phoneE164: vnullText(x.phoneE164, 32), student: flag(x.student), guardian: flag(x.guardian), lead: flag(x.lead) };
  });
  const leads = list(r.leads, 50).map((p) => {
    const x = exact(p, ['leadId', 'schoolId', 'schoolName', 'givenName', 'familyName', 'email', 'phoneE164', 'nextFollowUpAt', 'createdAt'], unverified);
    return { leadId: vid(x.leadId), schoolId: vid(x.schoolId), schoolName: vtext(x.schoolName), givenName: vtext(x.givenName), familyName: vtext(x.familyName),
      email: vnullText(x.email, 320), phoneE164: vnullText(x.phoneE164, 32), nextFollowUpAt: x.nextFollowUpAt === null ? null : vinstant(x.nextFollowUpAt), createdAt: vinstant(x.createdAt) };
  });
  const leadCounts = list(r.leadCounts, 300).map((p) => {
    const x = exact(p, ['schoolId', 'schoolName', 'open'], unverified);
    if (!Number.isSafeInteger(x.open) || (x.open as number) < 0) unverified();
    return { schoolId: vid(x.schoolId), schoolName: vtext(x.schoolName), open: x.open as number };
  });
  if (new Set(people.map((p) => p.personId)).size !== people.length || new Set(leads.map((l) => l.leadId)).size !== leads.length) unverified();
  return { people, leads, leadCounts };
}

/** 0773: every active location's sessions for up to 14 days, each in its own time zone (read only, group owner). */
export const ORGANIZATION_CRM_CALENDAR_COMMAND = 'organization-crm.calendar.read';
export const ORGANIZATION_CALENDAR_MAX_DAYS = 14;
export interface OrganizationCalendarInput { from: string; to: string }
export interface OrganizationCalendarSession {
  sessionId: string; kind: 'CLASS' | 'PRIVATE_LESSON' | 'TRIAL' | 'EVENT'; status: 'DRAFT' | 'SCHEDULED' | 'CANCELLED' | 'COMPLETED'; name: string; programName: string | null; room: string | null;
  startsAt: string; endsAt: string; instructor: string | null; booked: number; attended: number;
}
export interface OrganizationCalendarLocation { schoolId: string; schoolName: string; timezone: string; localToday: string; truncated: boolean; sessions: OrganizationCalendarSession[] }
export interface OrganizationCalendar { from: string; to: string; locations: OrganizationCalendarLocation[] }
const CAL_DAY = /^\d{4}-\d{2}-\d{2}$/;
const calDay = (value: unknown, fail: () => never): string => {
  if (typeof value !== 'string' || !CAL_DAY.test(value) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) fail();
  return value as string;
};
export function validateOrganizationCalendar(value: unknown): OrganizationCalendarInput {
  const r = exact(value, ['from', 'to']);
  const from = calDay(r.from, invalid), to = calDay(r.to, invalid);
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
  if (days < 0 || days > ORGANIZATION_CALENDAR_MAX_DAYS - 1) invalid();
  return { from, to };
}
const SESSION_KINDS = ['CLASS', 'PRIVATE_LESSON', 'TRIAL', 'EVENT'] as const, SESSION_STATUSES = ['DRAFT', 'SCHEDULED', 'CANCELLED', 'COMPLETED'] as const;
const count0v = (value: unknown): number => { if (!Number.isSafeInteger(value) || (value as number) < 0) unverified(); return value as number; };
export function verifyOrganizationCalendar(value: unknown, input: OrganizationCalendarInput): OrganizationCalendar {
  const r = exact(value, ['from', 'to', 'locations'], unverified);
  if (r.from !== input.from || r.to !== input.to) unverified();
  const locations = list(r.locations, 20).map((l) => {
    const x = exact(l, ['schoolId', 'schoolName', 'timezone', 'localToday', 'truncated', 'sessions'], unverified);
    const sessions = list(x.sessions, 300).map((s) => {
      const y = exact(s, ['sessionId', 'kind', 'status', 'name', 'programName', 'room', 'startsAt', 'endsAt', 'instructor', 'booked', 'attended'], unverified);
      if (!SESSION_KINDS.includes(y.kind as never) || !SESSION_STATUSES.includes(y.status as never)) unverified();
      return { sessionId: vid(y.sessionId), kind: y.kind as OrganizationCalendarSession['kind'], status: y.status as OrganizationCalendarSession['status'], name: vtext(y.name, 120),
        programName: vnullText(y.programName, 120), room: vnullText(y.room, 120), startsAt: vinstant(y.startsAt), endsAt: vinstant(y.endsAt),
        instructor: vnullText(y.instructor, 200), booked: count0v(y.booked), attended: count0v(y.attended) };
    });
    return { schoolId: vid(x.schoolId), schoolName: vtext(x.schoolName), timezone: vtext(x.timezone, 64), localToday: calDay(x.localToday, unverified), truncated: flag(x.truncated), sessions };
  });
  if (new Set(locations.map((l) => l.schoolId)).size !== locations.length) unverified();
  return { from: input.from, to: input.to, locations };
}

/** 0785 Organization CRM as its own layer: the organizations a person runs as a live group owner, with their active locations. */
export const MY_ORGANIZATIONS_READ_COMMAND = 'organization-crm.my-organizations.read';
export interface MyOrganizationLocation { schoolId: string; name: string }
export interface MyOrganization { organizationId: string; name: string; locations: MyOrganizationLocation[] }
export interface MyOrganizations { organizations: MyOrganization[] }
export function verifyMyOrganizations(value: unknown): MyOrganizations {
  const r = exact(value, ['organizations'], unverified);
  const organizations = list(r.organizations, 50).map((o) => {
    const x = exact(o, ['organizationId', 'name', 'locations'], unverified);
    const locations = list(x.locations, 300).map((l) => {
      const y = exact(l, ['schoolId', 'name'], unverified);
      return { schoolId: vid(y.schoolId), name: vtext(y.name) };
    });
    if (new Set(locations.map((l) => l.schoolId)).size !== locations.length) unverified();
    return { organizationId: vid(x.organizationId), name: vtext(x.name), locations };
  });
  if (new Set(organizations.map((o) => o.organizationId)).size !== organizations.length) unverified();
  return { organizations };
}
