/**
 * Google Ads lead forms into the CRM (0764, /mnt/project-files/website-soon/GOOGLE_LEAD_FORMS_SPEC.md). A school connects its
 * Google lead forms itself: it picks the pipeline stage new leads land in and gets a webhook address and a key to paste into
 * its Google Ads lead form. The key is made by the API, shown once and stored only as its SHA-256. Google then posts each
 * lead to HON, which records it like a Meta lead (0250). Nothing calls Google and nothing is paid.
 */
export const GOOGLE_LEADS_SET_COMMAND = 'marketing.google_leads.set';
export const GOOGLE_LEAD_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type GoogleLeadStatus = typeof GOOGLE_LEAD_STATUSES[number];
/** The webhook path after the public API base (/v1 is part of it). */
export const GOOGLE_LEAD_WEBHOOK_PATH_PREFIX = '/v1/communications/webhooks/google-leads/';

export interface GoogleLeadHook {
  hookId: string; pipelineId: string; pipelineStageId: string; status: GoogleLeadStatus; version: number; keySetAt: string; updatedAt: string;
  leads30Days: number; skipped30Days: number; lastLeadAt: string | null; lastTestAt: string | null;
}
export interface GoogleLeadView {
  hook: GoogleLeadHook | null;
  /** The full address to paste into Google Ads, or null while this server has no public API address configured. */
  webhookUrl: string | null;
}
export interface GoogleLeadSetInput { expectedVersion: number | null; pipelineStageId: string; status: GoogleLeadStatus; newKey: boolean }
export interface GoogleLeadSetResult extends GoogleLeadView {
  /** The new key, only in the answer that made it (never on a replay or a later read). */
  key: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
/** 32 random bytes, base64url, no padding. */
export const GOOGLE_LEAD_KEY = /^[A-Za-z0-9_-]{43}$/;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: unknown, keys: string[]): Obj => {
  if (!isObj(v) || Object.keys(v).sort().join(',') !== [...keys].sort().join(',')) throw new Error('Invalid Google lead form record.');
  return v;
};
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const time = (v: unknown, nullable: boolean) => (nullable && v === null) || (typeof v === 'string' && ISO.test(v));

export function verifyGoogleLeadHook(v: unknown): GoogleLeadHook {
  const o = exact(v, ['hookId', 'pipelineId', 'pipelineStageId', 'status', 'version', 'keySetAt', 'updatedAt', 'leads30Days', 'skipped30Days', 'lastLeadAt', 'lastTestAt']);
  if (![o.hookId, o.pipelineId, o.pipelineStageId].every(x => typeof x === 'string' && UUID.test(x))
    || !(GOOGLE_LEAD_STATUSES as readonly unknown[]).includes(o.status) || !Number.isSafeInteger(o.version) || (o.version as number) < 1
    || !time(o.keySetAt, false) || !time(o.updatedAt, false) || !count(o.leads30Days) || !count(o.skipped30Days)
    || !time(o.lastLeadAt, true) || !time(o.lastTestAt, true)) throw new Error('Invalid Google lead form record.');
  return o as unknown as GoogleLeadHook;
}

export function googleLeadWebhookUrl(base: string | null, hookId: string): string | null {
  return base ? `${base}${GOOGLE_LEAD_WEBHOOK_PATH_PREFIX}${hookId}` : null;
}

export function verifyGoogleLeadView(v: unknown): GoogleLeadView {
  const o = exact(v, ['hook', 'webhookUrl']);
  const hook = o.hook === null ? null : verifyGoogleLeadHook(o.hook);
  if (!(o.webhookUrl === null || (typeof o.webhookUrl === 'string' && hook !== null && o.webhookUrl.startsWith('https://')
    && o.webhookUrl.endsWith(GOOGLE_LEAD_WEBHOOK_PATH_PREFIX + hook.hookId)))) throw new Error('Invalid Google lead form record.');
  return { hook, webhookUrl: o.webhookUrl as string | null };
}

export function verifyGoogleLeadSetResult(v: unknown): GoogleLeadSetResult {
  const o = exact(v, ['hook', 'webhookUrl', 'key']);
  const view = verifyGoogleLeadView({ hook: o.hook, webhookUrl: o.webhookUrl });
  if (view.hook === null || !(o.key === null || (typeof o.key === 'string' && GOOGLE_LEAD_KEY.test(o.key)))) throw new Error('Invalid Google lead form record.');
  return { ...view, key: o.key as string | null };
}

export function validateGoogleLeadSetInput(v: unknown): GoogleLeadSetInput {
  const o = exact(v, ['expectedVersion', 'pipelineStageId', 'status', 'newKey']);
  if (!(o.expectedVersion === null || (Number.isSafeInteger(o.expectedVersion) && (o.expectedVersion as number) >= 1 && (o.expectedVersion as number) <= 999_999_999))
    || typeof o.pipelineStageId !== 'string' || !UUID.test(o.pipelineStageId) || !(GOOGLE_LEAD_STATUSES as readonly unknown[]).includes(o.status)
    || typeof o.newKey !== 'boolean' || (o.expectedVersion === null && !o.newKey)) throw new Error('Invalid Google lead form settings.');
  return { expectedVersion: o.expectedVersion as number | null, pipelineStageId: o.pipelineStageId, status: o.status as GoogleLeadStatus, newKey: o.newKey };
}

/** What HON keeps from one Google lead form delivery: ad ids and name, email and phone only. */
export interface GoogleLeadDelivery {
  leadId: string; formId: string | null; campaignId: string | null; adgroupId: string | null; creativeId: string | null; gclid: string | null;
  isTest: boolean; fullName: string | null; firstName: string | null; lastName: string | null; email: string | null; phone: string | null;
}
const COLUMNS: Record<string, keyof GoogleLeadDelivery> = { FULL_NAME: 'fullName', FIRST_NAME: 'firstName', LAST_NAME: 'lastName', EMAIL: 'email', PHONE_NUMBER: 'phone' };
const ID = /^[0-9A-Za-z_-]{1,64}$/;
const idOf = (v: unknown): string | null => {
  const s = typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? String(v) : typeof v === 'string' ? v : null;
  return s !== null && ID.test(s) ? s : null;
};

/**
 * Reads Google's lead form webhook body. Returns the key Google sent and the lead, or throws when the body is not a lead.
 * Fields HON does not use are ignored (Google may add more). Answers beyond the five contact columns are dropped here.
 */
export function parseGoogleLeadWebhook(v: unknown): { key: string; lead: GoogleLeadDelivery } {
  if (!isObj(v) || typeof v.google_key !== 'string' || v.google_key.length < 1 || v.google_key.length > 200) throw new Error('Not a Google lead.');
  const leadId = v.lead_id;
  if (typeof leadId !== 'string' || !/^[0-9A-Za-z_:.-]{1,128}$/.test(leadId)) throw new Error('Not a Google lead.');
  if (v.is_test !== undefined && typeof v.is_test !== 'boolean') throw new Error('Not a Google lead.');
  if (v.user_column_data !== undefined && (!Array.isArray(v.user_column_data) || v.user_column_data.length > 100)) throw new Error('Not a Google lead.');
  const lead: GoogleLeadDelivery = { leadId, formId: idOf(v.form_id), campaignId: idOf(v.campaign_id), adgroupId: idOf(v.adgroup_id), creativeId: idOf(v.creative_id),
    gclid: typeof v.gcl_id === 'string' && /^[0-9A-Za-z_-]{1,200}$/.test(v.gcl_id) ? v.gcl_id : null, isTest: v.is_test === true,
    fullName: null, firstName: null, lastName: null, email: null, phone: null };
  for (const column of (v.user_column_data ?? []) as unknown[]) {
    if (!isObj(column) || typeof column.column_id !== 'string') continue;
    const field = Object.hasOwn(COLUMNS, column.column_id) ? COLUMNS[column.column_id] : undefined;
    if (field && typeof column.string_value === 'string' && (lead as unknown as Obj)[field] === null) (lead as unknown as Obj)[field] = column.string_value.slice(0, 320);
  }
  return { key: v.google_key, lead };
}
