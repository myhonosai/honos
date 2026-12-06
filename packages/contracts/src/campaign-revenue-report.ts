/**
 * CR1 (0765): the campaign-to-revenue report. For each HON campaign or lead source over the last 30/90/180/365 days:
 * leads, won, new memberships and money collected. Counts and money totals only; no names, people or payment rows.
 * Each person's first lead in the period owns their memberships and payments; each counts once. Gross, before refunds.
 */
export const CAMPAIGN_REVENUE_DAYS = [30, 90, 180, 365] as const;
export type CampaignRevenueDays = typeof CAMPAIGN_REVENUE_DAYS[number];
export const CAMPAIGN_REVENUE_DAYS_DEFAULT: CampaignRevenueDays = 90;
export const CAMPAIGN_REVENUE_MAX_ROWS = 200;

export interface CampaignRevenueQuery { days?: CampaignRevenueDays }
export interface CampaignRevenueMoney { currency: string; amountMinor: number }
export interface CampaignRevenueRow {
  kind: 'CAMPAIGN' | 'SOURCE';
  campaignId: string | null; campaignName: string | null; campaignStatus: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | null;
  plannedBudgetMinor: number | null; budgetCurrency: string | null;
  sourceCode: string | null; adCampaignId: string | null;
  leads: number; won: number; newMemberships: number; collected: CampaignRevenueMoney[];
}
export interface CampaignRevenueReport {
  schoolId: string; schoolName: string; days: CampaignRevenueDays; from: string; generatedAt: string; truncated: boolean;
  rows: CampaignRevenueRow[];
  totals: { leads: number; won: number; newMemberships: number; collected: CampaignRevenueMoney[] };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CURRENCY = /^[A-Z]{3}$/;
const SOURCE = /^[A-Za-z0-9_.:-]{1,80}$/;
const AD_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const UNSAFE = /[\x00-\x1f\x7f-\x9f​-‏‪-‮⁠-⁯﻿]/;
const STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED'] as const;

function fail(): never { throw new Error('Unverified campaign revenue report.'); }
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const source = value as Record<string, unknown>;
  if (Object.keys(source).length !== keys.length || keys.some(key => !Object.hasOwn(source, key))) fail();
  return source;
}
const count = (v: unknown): number => { if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) fail(); return v; };
const uuid = (v: unknown): string => { if (typeof v !== 'string' || !UUID.test(v)) fail(); return v.toLowerCase(); };
const instant = (v: unknown): string => { if (typeof v !== 'string' || !UTC.test(v) || Number.isNaN(Date.parse(v))) fail(); return v; };
function text(v: unknown, max: number): string { if (typeof v !== 'string' || !v.length || v.length > max || UNSAFE.test(v)) fail(); return v; }
function money(value: unknown): CampaignRevenueMoney[] {
  if (!Array.isArray(value)) fail();
  let last = '';
  return value.map(item => {
    const x = exact(item, ['currency', 'amountMinor']);
    if (typeof x.currency !== 'string' || !CURRENCY.test(x.currency) || x.currency <= last) fail();
    last = x.currency;
    return { currency: x.currency, amountMinor: count(x.amountMinor) };
  });
}

/** Query string to input: only ?days=30|90|180|365. */
export function validateCampaignRevenueQuery(value: unknown): CampaignRevenueQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('VALIDATION_FAILED');
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some(key => key !== 'days')) throw new Error('VALIDATION_FAILED');
  if (source.days === undefined) return {};
  const days = typeof source.days === 'string' && /^\d{2,3}$/.test(source.days) ? Number(source.days) : source.days;
  if (!(CAMPAIGN_REVENUE_DAYS as readonly unknown[]).includes(days)) throw new Error('VALIDATION_FAILED');
  return { days: days as CampaignRevenueDays };
}

export function verifyCampaignRevenue(value: unknown, expectedSchoolId: string, query: CampaignRevenueQuery): CampaignRevenueReport {
  const source = exact(value, ['schoolId', 'schoolName', 'days', 'from', 'generatedAt', 'truncated', 'rows', 'totals']);
  const schoolId = uuid(source.schoolId);
  if (schoolId !== expectedSchoolId.toLowerCase() || source.days !== (query.days ?? CAMPAIGN_REVENUE_DAYS_DEFAULT) || typeof source.truncated !== 'boolean'
    || !Array.isArray(source.rows) || source.rows.length > CAMPAIGN_REVENUE_MAX_ROWS || (source.truncated && source.rows.length !== CAMPAIGN_REVENUE_MAX_ROWS)) fail();
  const from = instant(source.from), generatedAt = instant(source.generatedAt);
  if (from >= generatedAt) fail();
  const seen = new Set<string>();
  const rows = source.rows.map((item): CampaignRevenueRow => {
    const x = exact(item, ['kind', 'campaignId', 'campaignName', 'campaignStatus', 'plannedBudgetMinor', 'budgetCurrency', 'sourceCode', 'adCampaignId',
      'leads', 'won', 'newMemberships', 'collected']);
    const leads = count(x.leads), won = count(x.won), newMemberships = count(x.newMemberships);
    if (leads < 1 || won > leads) fail();
    let row: CampaignRevenueRow;
    if (x.kind === 'CAMPAIGN') {
      if (x.sourceCode !== null || x.adCampaignId !== null || !(STATUSES as readonly unknown[]).includes(x.campaignStatus)
        || typeof x.budgetCurrency !== 'string' || !CURRENCY.test(x.budgetCurrency)) fail();
      row = { kind: 'CAMPAIGN', campaignId: uuid(x.campaignId), campaignName: text(x.campaignName, 200), campaignStatus: x.campaignStatus as CampaignRevenueRow['campaignStatus'],
        plannedBudgetMinor: count(x.plannedBudgetMinor), budgetCurrency: x.budgetCurrency, sourceCode: null, adCampaignId: null, leads, won, newMemberships, collected: money(x.collected) };
    } else if (x.kind === 'SOURCE') {
      if (x.campaignId !== null || x.campaignName !== null || x.campaignStatus !== null || x.plannedBudgetMinor !== null || x.budgetCurrency !== null
        || typeof x.sourceCode !== 'string' || !SOURCE.test(x.sourceCode) || !(x.adCampaignId === null || (typeof x.adCampaignId === 'string' && AD_ID.test(x.adCampaignId)))) fail();
      row = { kind: 'SOURCE', campaignId: null, campaignName: null, campaignStatus: null, plannedBudgetMinor: null, budgetCurrency: null,
        sourceCode: x.sourceCode, adCampaignId: x.adCampaignId as string | null, leads, won, newMemberships, collected: money(x.collected) };
    } else fail();
    const key = `${row.campaignId}|${row.sourceCode}|${row.adCampaignId}`;
    if (seen.has(key)) fail();
    seen.add(key);
    return row;
  });
  const t = exact(source.totals, ['leads', 'won', 'newMemberships', 'collected']);
  const totals = { leads: count(t.leads), won: count(t.won), newMemberships: count(t.newMemberships), collected: money(t.collected) };
  const sum = (k: 'leads' | 'won' | 'newMemberships') => rows.reduce((n, r) => n + r[k], 0);
  if (totals.won > totals.leads || (!source.truncated && (sum('leads') !== totals.leads || sum('won') !== totals.won || sum('newMemberships') !== totals.newMemberships))
    || (source.truncated && sum('leads') > totals.leads)) fail();
  return { schoolId, schoolName: text(source.schoolName, 200), days: source.days as CampaignRevenueDays, from, generatedAt, truncated: source.truncated, rows, totals };
}

/** Collected minus planned budget for a campaign row in the budget's currency; null when it has no money in that currency. */
export function campaignRevenueReturn(row: CampaignRevenueRow): number | null {
  if (row.kind !== 'CAMPAIGN' || row.plannedBudgetMinor === null || row.plannedBudgetMinor === 0) return null;
  const amount = row.collected.find(m => m.currency === row.budgetCurrency)?.amountMinor ?? 0;
  return amount - row.plannedBudgetMinor;
}
