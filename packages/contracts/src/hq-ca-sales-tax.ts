// HQ California sales tax report (migration 0725, docs/architecture/HQ_CA_SALES_TAX.md). From 2027-01-01 California taxes
// SaaS (SB 122). One HQ read of verified HON OS payments and provider refunds by Pacific month, with each school's address,
// the taxable share, the California rate in force and the tax both ways (added on top of the price, or included in it), and
// one HQ-owner command to add a rate row. Nothing is charged, invoiced or filed. Not tax advice.
import { championsDrift as drift, championsExactKeys as exactKeys, championsInvalid as invalid, championsIsInt as isInt,
  championsIsTimestamp as isTimestamp, championsRecord as record } from './champions-club.js';

export const HQ_CA_TAX_MONTHS_MAX = 12;
export const HQ_CA_TAX_LINES_MAX = 2000;
export const HQ_CA_TAX_RATE_PPM_MAX = 200_000;
export const HQ_CA_TAX_STATEWIDE_PPM = 72_500;
export const HQ_CA_TAX_START = '2027-01-01T08:00:00.000Z';

export type HqCaTaxLocationStatus = 'CA' | 'OTHER_US_STATE' | 'OUTSIDE_US' | 'MISSING';
export type HqCaTaxRateKind = 'STATEWIDE' | 'CITY' | 'POSTAL_CODE';
export type HqCaTaxFlag = 'STRADDLES_START' | 'LIFETIME_REVIEW' | 'LOCATION_ADDED_AFTER_SALE' | 'LOCATION_MISSING' | 'BASE_RATE_ONLY';
export const HQ_CA_TAX_FLAGS: readonly HqCaTaxFlag[] = ['STRADDLES_START', 'LIFETIME_REVIEW', 'LOCATION_ADDED_AFTER_SALE', 'LOCATION_MISSING', 'BASE_RATE_ONLY'];

export interface HqCaTaxRate {
  id: string; matchKind: HqCaTaxRateKind; matchValue: string; label: string; ratePpm: number; effectiveFrom: string;
  sourceNote: string; seeded: boolean; recordedAt: string;
}
export interface HqCaTaxLine {
  kind: 'PAYMENT' | 'REFUND'; at: string; month: string; schoolId: string; schoolName: string; locationStatus: HqCaTaxLocationStatus;
  country: string | null; state: string | null; city: string | null; postalCode: string | null;
  billingInterval: 'MONTHLY' | 'ANNUAL' | 'ONE_TIME' | null; coveredFrom: string | null; coveredTo: string | null;
  amountMinor: number; taxableMinor: number; ratePpm: number | null; rateSource: HqCaTaxRateKind | null; rateLabel: string | null;
  taxOnTopMinor: number; taxIncludedMinor: number; providerMode: 'TEST' | 'LIVE'; flags: HqCaTaxFlag[];
}
export interface HqCaTaxTotals {
  caGrossMinor: number; caRefundsMinor: number; caTaxableMinor: number; taxOnTopMinor: number; taxIncludedMinor: number; caLineCount: number;
}
export interface HqCaTaxMonth extends HqCaTaxTotals { month: string; locationMissingNetMinor: number; monthToDate: boolean }
export interface HqCaTaxQuarter extends HqCaTaxTotals { quarter: string; complete: boolean }
export interface HqCaTaxPlace { place: string; schools: number; grossMinor: number; refundsMinor: number }
export interface HqCaSalesTaxReport {
  range: { from: string; months: number; startsAt: string; endsAt: string; timeZone: 'America/Los_Angeles' };
  taxableFrom: string; currency: 'USD'; chargesEnabled: false;
  months: HqCaTaxMonth[]; quarters: HqCaTaxQuarter[]; byPlace: HqCaTaxPlace[];
  lines: HqCaTaxLine[]; lineCount: number; linesTruncated: boolean;
  missingLocations: { schoolId: string; schoolName: string }[]; rates: HqCaTaxRate[];
  legacyPaymentsNotIncluded: number; disputesInRange: number; asOf: string;
}
export interface HqCaTaxRateInput {
  matchKind: HqCaTaxRateKind; matchValue: string; label: string; ratePpm: number; effectiveFrom: string; sourceNote: string;
}
export interface HqCaTaxRateReceipt { rate: HqCaTaxRate; replayed: boolean }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^20[2-9][0-9]-(0[1-9]|1[0-2])$/;
const DAY = /^20[2-9][0-9]-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const SAFE = /[\u0000-\u001f\u007f<>]/;
const MINOR = 10_000_000_000_000;
const minor = (v: unknown, lo = -MINOR) => isInt(v, lo, MINOR);
const count = (v: unknown) => isInt(v, 0, 100_000_000);
const text = (v: unknown, max: number) => typeof v === 'string' && v.length >= 1 && v.length <= max;
const maybe = (v: unknown, max: number) => v === null || text(v, max);
const realDay = (s: string) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; };

export function validateHqCaTaxRate(value: unknown): HqCaTaxRate {
  const r = record(value, drift);
  exactKeys(r, ['id', 'matchKind', 'matchValue', 'label', 'ratePpm', 'effectiveFrom', 'sourceNote', 'seeded', 'recordedAt'], drift);
  if (typeof r.id !== 'string' || !UUID.test(r.id) || !['STATEWIDE', 'CITY', 'POSTAL_CODE'].includes(r.matchKind as string)
    || !text(r.matchValue, 100) || !text(r.label, 80) || !isInt(r.ratePpm, 1, HQ_CA_TAX_RATE_PPM_MAX)
    || typeof r.effectiveFrom !== 'string' || !DAY.test(r.effectiveFrom) || !text(r.sourceNote, 300)
    || typeof r.seeded !== 'boolean' || !isTimestamp(r.recordedAt)) drift();
  return r as unknown as HqCaTaxRate;
}

function totals(r: Record<string, unknown>) {
  if (!minor(r.caGrossMinor, 0) || !minor(r.caRefundsMinor) || (r.caRefundsMinor as number) > 0 || !minor(r.caTaxableMinor)
    || !minor(r.taxOnTopMinor) || !minor(r.taxIncludedMinor) || !count(r.caLineCount)
    || Math.abs(r.taxIncludedMinor as number) > Math.abs(r.taxOnTopMinor as number) + (r.caLineCount as number)) drift();
}

export function validateHqCaSalesTaxReport(value: unknown): HqCaSalesTaxReport {
  const r = record(value, drift);
  exactKeys(r, ['range', 'taxableFrom', 'currency', 'chargesEnabled', 'months', 'quarters', 'byPlace', 'lines', 'lineCount', 'linesTruncated',
    'missingLocations', 'rates', 'legacyPaymentsNotIncluded', 'disputesInRange', 'asOf'], drift);
  if (r.currency !== 'USD' || r.chargesEnabled !== false || r.taxableFrom !== HQ_CA_TAX_START || !isTimestamp(r.asOf)
    || !count(r.lineCount) || typeof r.linesTruncated !== 'boolean' || !count(r.legacyPaymentsNotIncluded) || !count(r.disputesInRange)) drift();
  const range = record(r.range, drift);
  exactKeys(range, ['from', 'months', 'startsAt', 'endsAt', 'timeZone'], drift);
  if (typeof range.from !== 'string' || !MONTH.test(range.from) || !isInt(range.months, 1, HQ_CA_TAX_MONTHS_MAX)
    || !isTimestamp(range.startsAt) || !isTimestamp(range.endsAt) || range.timeZone !== 'America/Los_Angeles') drift();
  if (!Array.isArray(r.months) || r.months.length !== range.months) drift();
  let prior = '';
  for (const value of r.months as unknown[]) {
    const m = record(value, drift);
    exactKeys(m, ['month', 'caGrossMinor', 'caRefundsMinor', 'caTaxableMinor', 'taxOnTopMinor', 'taxIncludedMinor', 'caLineCount',
      'locationMissingNetMinor', 'monthToDate'], drift);
    if (typeof m.month !== 'string' || !MONTH.test(m.month) || m.month <= prior || typeof m.monthToDate !== 'boolean'
      || !minor(m.locationMissingNetMinor)) drift();
    totals(m); prior = m.month as string;
  }
  if ((r.months as { month: string }[])[0]?.month !== range.from) drift();
  if (!Array.isArray(r.quarters) || r.quarters.length < 1 || r.quarters.length > 5) drift();
  prior = '';
  for (const value of r.quarters as unknown[]) {
    const q = record(value, drift);
    exactKeys(q, ['quarter', 'complete', 'caGrossMinor', 'caRefundsMinor', 'caTaxableMinor', 'taxOnTopMinor', 'taxIncludedMinor', 'caLineCount'], drift);
    if (typeof q.quarter !== 'string' || !/^20[2-9][0-9]-Q[1-4]$/.test(q.quarter) || q.quarter <= prior || typeof q.complete !== 'boolean') drift();
    totals(q); prior = q.quarter as string;
  }
  if (!Array.isArray(r.byPlace) || r.byPlace.length > 300) drift();
  for (const value of r.byPlace as unknown[]) {
    const p = record(value, drift);
    exactKeys(p, ['place', 'schools', 'grossMinor', 'refundsMinor'], drift);
    if (!text(p.place, 20) || !count(p.schools) || !minor(p.grossMinor, 0) || !minor(p.refundsMinor) || (p.refundsMinor as number) > 0) drift();
  }
  if (!Array.isArray(r.lines) || r.lines.length > HQ_CA_TAX_LINES_MAX || r.lines.length !== Math.min(r.lineCount as number, HQ_CA_TAX_LINES_MAX)
    || r.linesTruncated !== ((r.lineCount as number) > HQ_CA_TAX_LINES_MAX)) drift();
  for (const value of r.lines as unknown[]) {
    const l = record(value, drift);
    exactKeys(l, ['kind', 'at', 'month', 'schoolId', 'schoolName', 'locationStatus', 'country', 'state', 'city', 'postalCode', 'billingInterval',
      'coveredFrom', 'coveredTo', 'amountMinor', 'taxableMinor', 'ratePpm', 'rateSource', 'rateLabel', 'taxOnTopMinor', 'taxIncludedMinor',
      'providerMode', 'flags'], drift);
    const ca = l.locationStatus === 'CA';
    if (!['PAYMENT', 'REFUND'].includes(l.kind as string) || !isTimestamp(l.at) || typeof l.month !== 'string' || !MONTH.test(l.month)
      || typeof l.schoolId !== 'string' || !UUID.test(l.schoolId) || !text(l.schoolName, 200)
      || !['CA', 'OTHER_US_STATE', 'OUTSIDE_US', 'MISSING'].includes(l.locationStatus as string)
      || !maybe(l.country, 2) || !maybe(l.state, 3) || !maybe(l.city, 100) || !maybe(l.postalCode, 20)
      || (l.locationStatus === 'MISSING') !== (l.country === null)
      || !(l.billingInterval === null || ['MONTHLY', 'ANNUAL', 'ONE_TIME'].includes(l.billingInterval as string))
      || !(l.coveredFrom === null || isTimestamp(l.coveredFrom)) || !(l.coveredTo === null || isTimestamp(l.coveredTo))
      || !minor(l.amountMinor) || (l.kind === 'PAYMENT') !== ((l.amountMinor as number) >= 0) || !minor(l.taxableMinor)
      || Math.abs(l.taxableMinor as number) > Math.abs(l.amountMinor as number) || (!ca && l.taxableMinor !== 0)
      || (ca ? !isInt(l.ratePpm, 1, HQ_CA_TAX_RATE_PPM_MAX) : l.ratePpm !== null)
      || (ca ? !['STATEWIDE', 'CITY', 'POSTAL_CODE'].includes(l.rateSource as string) : l.rateSource !== null)
      || (ca ? !text(l.rateLabel, 80) : l.rateLabel !== null)
      || !minor(l.taxOnTopMinor) || !minor(l.taxIncludedMinor) || !['TEST', 'LIVE'].includes(l.providerMode as string)
      || !Array.isArray(l.flags) || l.flags.length > HQ_CA_TAX_FLAGS.length || new Set(l.flags).size !== l.flags.length
      || !l.flags.every(f => HQ_CA_TAX_FLAGS.includes(f as HqCaTaxFlag))) drift();
  }
  if (!Array.isArray(r.missingLocations) || r.missingLocations.length > 10_000) drift();
  for (const value of r.missingLocations as unknown[]) {
    const s = record(value, drift); exactKeys(s, ['schoolId', 'schoolName'], drift);
    if (typeof s.schoolId !== 'string' || !UUID.test(s.schoolId) || !text(s.schoolName, 200)) drift();
  }
  if (!Array.isArray(r.rates) || r.rates.length < 1 || r.rates.length > 20_000) drift();
  (r.rates as unknown[]).forEach(validateHqCaTaxRate);
  return r as unknown as HqCaSalesTaxReport;
}

/** First month of the current calendar quarter in California (YYYY-MM). */
export function hqCaTaxCurrentQuarterStart(now: Date = new Date()): string {
  const [y = 0, m = 1] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit' })
    .format(now).split('-').map(Number);
  return `${y}-${String(m - ((m - 1) % 3)).padStart(2, '0')}`;
}

/** `from` (YYYY-MM, default: this California quarter) and `months` (1..12, default 3). */
export function validateHqCaTaxQuery(value: unknown, now: Date = new Date()): { from: string; months: number } {
  const q = record(value ?? {}, invalid);
  if (Object.keys(q).some(k => k !== 'from' && k !== 'months')) invalid();
  let months = 3, from = hqCaTaxCurrentQuarterStart(now);
  if (q.months !== undefined) {
    if (typeof q.months !== 'string' || !/^[1-9][0-9]?$/.test(q.months) || Number(q.months) > HQ_CA_TAX_MONTHS_MAX) invalid();
    months = Number(q.months);
  }
  if (q.from !== undefined) { if (typeof q.from !== 'string' || !MONTH.test(q.from)) invalid(); from = q.from as string; }
  return { from, months };
}

export function validateHqCaTaxRateInput(value: unknown): HqCaTaxRateInput {
  const r = record(value, invalid);
  exactKeys(r, ['matchKind', 'matchValue', 'label', 'ratePpm', 'effectiveFrom', 'sourceNote'], invalid);
  const clean = (v: unknown, max: number) => typeof v === 'string' && v === v.trim() && v.length >= 1 && v.length <= max && !SAFE.test(v);
  if (!['STATEWIDE', 'CITY', 'POSTAL_CODE'].includes(r.matchKind as string) || !clean(r.label, 80) || !clean(r.sourceNote, 300)
    || !isInt(r.ratePpm, 1, HQ_CA_TAX_RATE_PPM_MAX) || typeof r.effectiveFrom !== 'string' || !DAY.test(r.effectiveFrom)
    || !realDay(r.effectiveFrom) || r.effectiveFrom < '2027-01-01' || !clean(r.matchValue, 100)
    || (r.matchKind === 'STATEWIDE' && r.matchValue !== 'CA')
    || (r.matchKind === 'POSTAL_CODE' && !/^9[0-6][0-9]{3}$/.test(r.matchValue as string))) invalid();
  return r as unknown as HqCaTaxRateInput;
}

export function validateHqCaTaxRateReceipt(value: unknown): HqCaTaxRateReceipt {
  const r = record(value, drift);
  exactKeys(r, ['rate', 'replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  return { rate: validateHqCaTaxRate(r.rate), replayed: r.replayed as boolean };
}

/** 72500 parts per million → "7.25%". */
export function formatHqCaTaxRate(ppm: number): string {
  return `${(ppm / 10_000).toFixed(4).replace(/0{1,2}$/, '')}%`;
}
