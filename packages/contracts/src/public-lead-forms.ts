import type { CampaignContext } from './marketing-campaigns.js';
export const PUBLIC_FORM_OPTIONAL_FIELDS = ['ageBand', 'experience', 'preferredTime'] as const;
export const PUBLIC_FORM_CHOICES = {
  ageBand: ['CHILD', 'TEEN', 'ADULT'],
  experience: ['NEW', 'SOME', 'EXPERIENCED'],
  preferredTime: ['MORNING', 'AFTERNOON', 'EVENING', 'WEEKEND'],
} as const;
export type PublicFormOptionalField = typeof PUBLIC_FORM_OPTIONAL_FIELDS[number];
export type PublicFormPermission = 'marketing.form.read' | 'marketing.form.configure' | 'marketing.form.publish' | 'marketing.form.disable';
export type PublicFormContext = CampaignContext;
export interface PublicFormConfigInput {
  expectedVersion: number; title: string; description: string; optionalFields: PublicFormOptionalField[];
  pipelineId: string; pipelineStageId: string; campaignId: string | null;
}
export interface LeadFormBase { publicId: string; title: string; description: string; optionalFields: PublicFormOptionalField[] }
/**
 * TX1 (0727): the two A2P text boxes. The database renders the exact wording (versioned); the form shows it verbatim and
 * sends the version back with any tick, so the consent proof stores exactly what the person saw.
 */
export interface LeadFormTextConsent { version: string; service: string; marketing: string; privacyUrl: string; termsUrl: string }
export const LEAD_FORM_TEXT_CONSENT_VERSION = 'TX1-2026-12-03';
/** IC1 (0634): the public read also names the school, for the consent wording next to submit. TX1 (0727) adds textConsent. */
export interface PublishedLeadForm extends LeadFormBase { schoolName: string; textConsent: LeadFormTextConsent }
export interface StaffLeadForm extends LeadFormBase {
  id: string; version: number; status: 'DRAFT' | 'PUBLISHED' | 'DISABLED';
  pipelineId: string; pipelineStageId: string; campaignId: string | null; acceptedCount: number; updatedAt: string;
}

/**
 * Read-only school intake monitor projection. It intentionally excludes every
 * form/public/pipeline/campaign identifier, description, optional-field set,
 * version, timestamp, and raw submission fact from the browser response.
 */
export interface LeadIntakeMonitorForm {
  title: string;
  status: StaffLeadForm['status'];
  acceptedCount: number;
  hasCampaignAssociation: boolean;
}
export type PublicFormResult = 'accepted' | 'invalid' | 'rate-limited' | 'unavailable';
export function validatePublicFormConfig(input: unknown): asserts input is PublicFormConfigInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('FORM_INVALID');
  const p = input as Record<string, unknown>;
  const keys = ['expectedVersion', 'title', 'description', 'optionalFields', 'pipelineId', 'pipelineStageId', 'campaignId'];
  if (Object.keys(p).length !== keys.length || Object.keys(p).some(k => !keys.includes(k)) || !Number.isInteger(p.expectedVersion) || (p.expectedVersion as number) < 0 || (p.expectedVersion as number) > 999999998) throw new Error('FORM_INVALID');
  for (const [k, cap] of [['title', 120], ['description', 500]] as const) {
    const v = p[k];
    if (typeof v !== 'string' || v.length > cap || (k === 'title' && !v) || v.trim() !== v || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(v) || /^[=+@-]/.test(v)) throw new Error('FORM_INVALID');
  }
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  if (typeof p.pipelineId !== 'string' || typeof p.pipelineStageId !== 'string' || !uuid.test(p.pipelineId) || !uuid.test(p.pipelineStageId) || (p.campaignId !== null && (typeof p.campaignId !== 'string' || !uuid.test(p.campaignId)))) throw new Error('FORM_INVALID');
  if (!Array.isArray(p.optionalFields) || p.optionalFields.length > 3 || new Set(p.optionalFields).size !== p.optionalFields.length || p.optionalFields.some(k => !PUBLIC_FORM_OPTIONAL_FIELDS.includes(k))) throw new Error('FORM_INVALID');
}

/** Transport-independent closure. SQL additionally checks the live configured optional fields. */
export function validatePublicFormSubmission(input: unknown, fields: readonly PublicFormOptionalField[] = PUBLIC_FORM_OPTIONAL_FIELDS): asserts input is Record<string, string | boolean> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('FORM_INVALID');
  const p = input as Record<string, unknown>;
  const caps = { name: 120, email: 254, mobile: 16, interest: 80, source: 80, website: 0, ageBand: 30, experience: 30, preferredTime: 30 };
  const consentKeys = ['acknowledged', 'textOptIn', 'textServiceOptIn', 'textMarketingOptIn', 'textConsentVersion'];
  if (Object.keys(p).some(k => !consentKeys.includes(k) && !Object.hasOwn(caps, k)) || typeof p.acknowledged !== 'boolean' || p.website !== '') throw new Error('FORM_INVALID');
  // IC1 (0634): the lead's own optional "Text me" tick. TX1 (0727): two separate ticks and the wording version shown.
  for (const k of ['textOptIn', 'textServiceOptIn', 'textMarketingOptIn']) if (Object.hasOwn(p, k) && typeof p[k] !== 'boolean') throw new Error('FORM_INVALID');
  if (Object.hasOwn(p, 'textConsentVersion') && (typeof p.textConsentVersion !== 'string' || p.textConsentVersion.length < 1 || p.textConsentVersion.length > 40)) throw new Error('FORM_INVALID');
  for (const [key, value] of Object.entries(p)) {
    if (consentKeys.includes(key)) continue;
    if (typeof value !== 'string' || value.length > caps[key as keyof typeof caps] || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(value)) throw new Error('FORM_INVALID');
    const v = value.trim();
    if (key !== 'mobile' && /^[=+@-]/.test(v)) throw new Error('FORM_INVALID');
    if (key === 'mobile' && v && !/^\+[1-9][0-9]{6,14}$/.test(v)) throw new Error('FORM_INVALID');
    if (key === 'email' && v && !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(v)) throw new Error('FORM_INVALID');
    if (PUBLIC_FORM_OPTIONAL_FIELDS.includes(key as PublicFormOptionalField) && (!fields.includes(key as PublicFormOptionalField) || !(PUBLIC_FORM_CHOICES[key as PublicFormOptionalField] as readonly string[]).includes(v))) throw new Error('FORM_INVALID');
  }
  if (typeof p.name !== 'string' || !p.name.trim() || !(typeof p.email === 'string' && p.email.trim()) && !(typeof p.mobile === 'string' && p.mobile.trim())) throw new Error('FORM_INVALID');
}

function validateLeadFormBase(input: unknown): asserts input is LeadFormBase {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('FORM_INVALID');
  const p = input as Record<string, unknown>;
  if (Object.keys(p).length !== 4 || Object.keys(p).some(k => !['publicId','title','description','optionalFields'].includes(k)) || typeof p.publicId !== 'string' || !/^[a-f0-9]{48}$/.test(p.publicId)) throw new Error('FORM_INVALID');
  const uuid = '00000000-0000-4000-8000-000000000075';
  validatePublicFormConfig({ expectedVersion: 0, title: p.title, description: p.description, optionalFields: p.optionalFields, pipelineId: uuid, pipelineStageId: uuid, campaignId: null });
}
export function validatePublishedLeadForm(input: unknown): asserts input is PublishedLeadForm {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('FORM_INVALID');
  const { schoolName, textConsent, ...base } = input as Record<string, unknown>;
  if (typeof schoolName !== 'string' || !schoolName.trim() || schoolName.length > 200 || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(schoolName)) throw new Error('FORM_INVALID');
  validateLeadFormTextConsent(textConsent, schoolName, (base as { publicId?: unknown }).publicId);
  validateLeadFormBase(base);
}

/** Exact closure: the known version, wording that names the school, and same-site policy links only. */
export function validateLeadFormTextConsent(input: unknown, schoolName: string, publicId: unknown): asserts input is LeadFormTextConsent {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('FORM_INVALID');
  const t = input as Record<string, unknown>, keys = ['version', 'service', 'marketing', 'privacyUrl', 'termsUrl'];
  if (Object.keys(t).length !== keys.length || Object.keys(t).some(k => !keys.includes(k)) || t.version !== LEAD_FORM_TEXT_CONSENT_VERSION) throw new Error('FORM_INVALID');
  for (const k of ['service', 'marketing'] as const) {
    const v = t[k];
    if (typeof v !== 'string' || v.length > 700 || !v.includes(schoolName) || !v.includes('STOP') || !v.includes('HELP') || /[\u0000-\u001f\u007f-\u009f]/.test(v)) throw new Error('FORM_INVALID');
  }
  const base = typeof t.privacyUrl === 'string' ? t.privacyUrl.replace(/\/privacy$/, '') : '';
  const allowed = base === `/forms/${String(publicId)}` || /^\/sites\/[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/.test(base);
  if (!allowed || t.privacyUrl !== `${base}/privacy` || t.termsUrl !== `${base}/terms`) throw new Error('FORM_INVALID');
}

export function validateStaffLeadForm(input: unknown): asserts input is StaffLeadForm {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('FORM_INVALID');
  const p = input as Record<string, unknown>;
  const keys = ['id','publicId','version','status','title','description','optionalFields','pipelineId','pipelineStageId','campaignId','acceptedCount','updatedAt'];
  if (Object.keys(p).length !== keys.length || Object.keys(p).some(k => !keys.includes(k)) || typeof p.id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(p.id) || !Number.isInteger(p.version) || (p.version as number) < 1 || (p.version as number) > 999999999 || !['DRAFT','PUBLISHED','DISABLED'].includes(p.status as string) || !Number.isSafeInteger(p.acceptedCount) || (p.acceptedCount as number) < 0 || typeof p.updatedAt !== 'string' || p.updatedAt.length > 35 || !Number.isFinite(Date.parse(p.updatedAt))) throw new Error('FORM_INVALID');
  validateLeadFormBase({ publicId: p.publicId, title: p.title, description: p.description, optionalFields: p.optionalFields });
  validatePublicFormConfig({ expectedVersion: (p.version as number)-1, title: p.title, description: p.description, optionalFields: p.optionalFields, pipelineId: p.pipelineId, pipelineStageId: p.pipelineStageId, campaignId: p.campaignId });
}

/** Exact response closure for the browser-safe intake monitor projection. */
export function validateLeadIntakeMonitorForm(input: unknown): asserts input is LeadIntakeMonitorForm {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('FORM_INVALID');
  const p = input as Record<string, unknown>;
  const keys = ['title', 'status', 'acceptedCount', 'hasCampaignAssociation'];
  if (Object.keys(p).length !== keys.length || Object.keys(p).some(key => !keys.includes(key))) throw new Error('FORM_INVALID');
  if (typeof p.title !== 'string' || p.title.length < 1 || p.title.length > 120 || p.title.trim() !== p.title || /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/.test(p.title) || /^[=+@-]/.test(p.title)) throw new Error('FORM_INVALID');
  if (!['DRAFT', 'PUBLISHED', 'DISABLED'].includes(p.status as string) || !Number.isSafeInteger(p.acceptedCount) || (p.acceptedCount as number) < 0 || typeof p.hasCampaignAssociation !== 'boolean') throw new Error('FORM_INVALID');
}
