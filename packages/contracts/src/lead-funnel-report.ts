/**
 * 0822: the lead funnel report. For the leads created in the last 30/90/180/365 days: how many reached an intro (a booked
 * appointment that was not cancelled), a trial (an attended appointment) and became members (won). Each step counts leads
 * that reached it or a later step, so the funnel never grows. By source, and by the staff member who booked the first
 * appointment (principalId null = booked online or by HON). Counts and staff display names only.
 */
export const LEAD_FUNNEL_DAYS = [30, 90, 180, 365] as const;
export type LeadFunnelDays = typeof LEAD_FUNNEL_DAYS[number];
export const LEAD_FUNNEL_DAYS_DEFAULT: LeadFunnelDays = 90;
export const LEAD_FUNNEL_MAX_ROWS = 50;

export interface LeadFunnelQuery { days?: LeadFunnelDays }
export interface LeadFunnelSteps { leads: number; intro: number; trial: number; member: number }
export interface LeadFunnelSourceRow extends LeadFunnelSteps { sourceCode: string }
export interface LeadFunnelStaffRow { principalId: string | null; name: string | null; intro: number; trial: number; member: number }
export interface LeadFunnelReport {
  schoolId: string; schoolName: string; days: LeadFunnelDays; from: string; generatedAt: string;
  totals: LeadFunnelSteps; sources: LeadFunnelSourceRow[]; sourcesTruncated: boolean; staff: LeadFunnelStaffRow[]; staffTruncated: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// Lead source codes are free text up to 80 characters without control characters (0073 trigger); imports keep the file's words.
// eslint-disable-next-line no-control-regex
const SOURCE = /^[^\x00-\x1f\x7f]{1,80}$/u;
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\x00-\x1f\x7f-\x9f​-‏‪-‮⁠-⁯﻿]/;

function fail(): never { throw new Error('Unverified lead funnel report.'); }
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const source = value as Record<string, unknown>;
  if (Object.keys(source).length !== keys.length || keys.some(key => !Object.hasOwn(source, key))) fail();
  return source;
}
const count = (v: unknown): number => { if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) fail(); return v; };
const instant = (v: unknown): string => { if (typeof v !== 'string' || !UTC.test(v) || Number.isNaN(Date.parse(v))) fail(); return v; };
// Length in code points, as SQL left() counts, so a 120-character name with emoji passes.
function text(v: unknown, max: number): string { if (typeof v !== 'string' || !v.length || [...v].length > max || UNSAFE.test(v)) fail(); return v; }
/** intro, trial and member never grow, and never pass the step before them. */
function ordered(intro: number, trial: number, member: number, leads?: number) {
  if ((leads !== undefined && intro > leads) || trial > intro || member > trial) fail();
}

/** Query string to input: only ?days=30|90|180|365. */
export function validateLeadFunnelQuery(value: unknown): LeadFunnelQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('VALIDATION_FAILED');
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some(key => key !== 'days')) throw new Error('VALIDATION_FAILED');
  if (source.days === undefined) return {};
  const days = typeof source.days === 'string' && /^\d{2,3}$/.test(source.days) ? Number(source.days) : source.days;
  if (!(LEAD_FUNNEL_DAYS as readonly unknown[]).includes(days)) throw new Error('VALIDATION_FAILED');
  return { days: days as LeadFunnelDays };
}

export function verifyLeadFunnelReport(value: unknown, expectedSchoolId: string, query: LeadFunnelQuery): LeadFunnelReport {
  const source = exact(value, ['schoolId', 'schoolName', 'days', 'from', 'generatedAt', 'totals', 'sources', 'sourcesTruncated', 'staff', 'staffTruncated']);
  if (typeof source.schoolId !== 'string' || !UUID.test(source.schoolId) || source.schoolId.toLowerCase() !== expectedSchoolId.toLowerCase()
    || source.days !== (query.days ?? LEAD_FUNNEL_DAYS_DEFAULT) || typeof source.sourcesTruncated !== 'boolean' || typeof source.staffTruncated !== 'boolean'
    || !Array.isArray(source.sources) || source.sources.length > LEAD_FUNNEL_MAX_ROWS || !Array.isArray(source.staff) || source.staff.length > LEAD_FUNNEL_MAX_ROWS
    || (source.sourcesTruncated && source.sources.length !== LEAD_FUNNEL_MAX_ROWS) || (source.staffTruncated && source.staff.length !== LEAD_FUNNEL_MAX_ROWS)) fail();
  const from = instant(source.from), generatedAt = instant(source.generatedAt);
  if (from >= generatedAt) fail();
  const t = exact(source.totals, ['leads', 'intro', 'trial', 'member']);
  const totals = { leads: count(t.leads), intro: count(t.intro), trial: count(t.trial), member: count(t.member) };
  ordered(totals.intro, totals.trial, totals.member, totals.leads);
  const seenSources = new Set<string>();
  const sources = source.sources.map((item): LeadFunnelSourceRow => {
    const x = exact(item, ['sourceCode', 'leads', 'intro', 'trial', 'member']);
    if (typeof x.sourceCode !== 'string' || !SOURCE.test(x.sourceCode) || seenSources.has(x.sourceCode)) fail();
    seenSources.add(x.sourceCode);
    const row = { sourceCode: x.sourceCode, leads: count(x.leads), intro: count(x.intro), trial: count(x.trial), member: count(x.member) };
    if (row.leads < 1) fail();
    ordered(row.intro, row.trial, row.member, row.leads);
    return row;
  });
  const seenStaff = new Set<string | null>();
  const staff = source.staff.map((item): LeadFunnelStaffRow => {
    const x = exact(item, ['principalId', 'name', 'intro', 'trial', 'member']);
    const principalId = x.principalId === null ? null : typeof x.principalId === 'string' && UUID.test(x.principalId) ? x.principalId.toLowerCase() : fail();
    const name = principalId === null ? (x.name === null ? null : fail()) : text(x.name, 120);
    if (seenStaff.has(principalId)) fail();
    seenStaff.add(principalId);
    const row = { principalId, name, intro: count(x.intro), trial: count(x.trial), member: count(x.member) };
    if (row.intro < 1) fail();
    ordered(row.intro, row.trial, row.member);
    return row;
  });
  const sum = (k: keyof LeadFunnelSteps) => sources.reduce((n, r) => n + r[k], 0);
  if (!source.sourcesTruncated && (['leads', 'intro', 'trial', 'member'] as const).some(k => sum(k) !== totals[k])) fail();
  if (staff.reduce((n, r) => n + r.intro, 0) > totals.intro) fail();
  return { schoolId: source.schoolId.toLowerCase(), schoolName: text(source.schoolName, 200), days: source.days as LeadFunnelDays, from, generatedAt,
    totals, sources, sourcesTruncated: source.sourcesTruncated, staff, staffTruncated: source.staffTruncated };
}

/** Whole percent of `part` in `whole`, or null when there is nothing to divide by. */
export const leadFunnelRate = (part: number, whole: number): number | null => (whole > 0 ? Math.round((100 * part) / whole) : null);
