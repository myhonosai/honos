import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyCampaignRevenue, validateCampaignRevenueQuery, type CampaignRevenueReport } from '@hon/contracts';
import { CampaignRevenueView, moneyLabel, type CampaignRevenueViewProps } from '../src/components/campaign-revenue/view';
import { CAMPAIGN_REVENUE_COPY, sourceLabel } from '../src/components/campaign-revenue/copy';
import { schoolReportsApi } from '../src/components/school-reports/http';

const org = '11111111-1111-4111-8111-111111111111', school = '22222222-2222-4222-8222-222222222222', campaign = '33333333-3333-4333-8333-333333333333';
const source = (o: object) => ({ kind: 'SOURCE', campaignId: null, campaignName: null, campaignStatus: null, plannedBudgetMinor: null, budgetCurrency: null,
  sourceCode: 'UNKNOWN', adCampaignId: null, leads: 1, won: 0, newMemberships: 0, collected: [], ...o });
const raw = { schoolId: school, schoolName: 'Dojo', days: 90, from: '2026-09-07T00:00:00.000Z', generatedAt: '2026-12-06T00:00:00.000Z', truncated: false,
  rows: [
    { kind: 'CAMPAIGN', campaignId: campaign, campaignName: 'Spring trial', campaignStatus: 'PAUSED', plannedBudgetMinor: 50000, budgetCurrency: 'USD', sourceCode: null, adCampaignId: null,
      leads: 3, won: 2, newMemberships: 2, collected: [{ currency: 'USD', amountMinor: 20000 }] },
    source({ sourceCode: 'GOOGLE_ADS', adCampaignId: 'g-123', newMemberships: 1, collected: [{ currency: 'USD', amountMinor: 15000 }] }),
    source({ sourceCode: 'GOOGLE_MY_BUSINESS' }),
  ],
  totals: { leads: 5, won: 2, newMemberships: 3, collected: [{ currency: 'USD', amountMinor: 35000 }] } };
const read: CampaignRevenueReport = verifyCampaignRevenue(raw, school, {});
const base: CampaignRevenueViewProps = { language: 'en', waiting: false, concealed: false, hasSchool: true, report: { state: 'READY', read }, days: 90 };
const html = (p: Partial<CampaignRevenueViewProps>) => renderToStaticMarkup(<CampaignRevenueView {...base} {...p} />);
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.restoreAllMocks());

describe('campaign revenue contract', () => {
  it('accepts only 30, 90, 180 or 365 days', () => {
    expect(validateCampaignRevenueQuery({})).toEqual({});
    expect(validateCampaignRevenueQuery({ days: '365' })).toEqual({ days: 365 });
    for (const days of ['60', 'ALL', '', 90.5]) expect(() => validateCampaignRevenueQuery({ days })).toThrow();
    expect(() => validateCampaignRevenueQuery({ days: '30', months: '3' })).toThrow();
  });
  it('refuses a mismatched period, school, totals or a mixed-up row', () => {
    expect(() => verifyCampaignRevenue(raw, school, { days: 30 })).toThrow();
    expect(() => verifyCampaignRevenue(raw, org, {})).toThrow();
    expect(() => verifyCampaignRevenue({ ...raw, totals: { ...raw.totals, leads: 6 } }, school, {})).toThrow();
    expect(() => verifyCampaignRevenue({ ...raw, rows: [{ ...raw.rows[0], sourceCode: 'GOOGLE_ADS' }, ...raw.rows.slice(1)] }, school, {})).toThrow();
    expect(() => verifyCampaignRevenue({ ...raw, rows: [raw.rows[0], source({ sourceCode: 'X', adCampaignId: 'bad id!' }), raw.rows[2]] }, school, {})).toThrow();
    expect(() => verifyCampaignRevenue({ ...raw, rows: [...raw.rows, raw.rows[2]] }, school, {})).toThrow();
    expect(() => verifyCampaignRevenue({ ...raw, extra: 1 }, school, {})).toThrow();
  });
});

describe('campaign revenue page', () => {
  it('shows totals, each channel, budget and the ad campaign id', () => {
    const out = html({});
    expect(out).toContain('Spring trial'); expect(out).toContain('paused'); expect(out).toContain('$500.00');
    expect(out).toContain('Google lead forms'); expect(out).toContain('Ad campaign g-123'); expect(out).toContain('Google my business');
    expect(out).toContain('$350.00'); expect(out).toContain('40% won');
  });
  it('explains empty, denied and unavailable states', () => {
    expect(html({ report: { state: 'READY', read: { ...read, rows: [], totals: { leads: 0, won: 0, newMemberships: 0, collected: [] } } } })).toContain('No leads came in');
    expect(html({ report: { state: 'DENIED' } })).toContain('reporting permission');
    expect(html({ report: { state: 'UNAVAILABLE' } })).toContain('not available');
    expect(html({ concealed: true })).not.toContain('Spring trial');
  });
  it('formats money without minor units where a currency has none', () => {
    expect(moneyLabel('en', { currency: 'JPY', amountMinor: 1500 })).toBe('¥1,500');
    expect(sourceLabel('ko', 'GOOGLE_ADS')).toBe('Google 리드 양식');
  });
  it('has the same wording keys in every language', () => {
    const keys = Object.keys(CAMPAIGN_REVENUE_COPY.en).sort();
    expect(Object.keys(CAMPAIGN_REVENUE_COPY.ko).sort()).toEqual(keys);
    expect(Object.keys(CAMPAIGN_REVENUE_COPY.es).sort()).toEqual(keys);
  });
  it('is on the school menu under reports', () => {
    expect(readFileSync(new URL('../src/components/school-shell/catalog.ts', import.meta.url), 'utf8')).toContain("r('/staff/reports/campaigns', 'routeCampaignRevenue')");
  });
});

describe('campaign revenue transport', () => {
  it('reads same-origin with the period and verifies the answer', async () => {
    const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ data: { ...raw, days: 30 }, meta: {} }));
    const out = await schoolReportsApi.campaignRevenue({ organizationId: org, schoolId: school }, 30, new AbortController().signal, () => true);
    expect(out.days).toBe(30);
    expect(mock.mock.calls[0]![0]).toBe(`/api/v1/organizations/${org}/schools/${school}/reports/campaign-revenue?days=30`);
    expect(mock.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
    mock.mockResolvedValue(response({ data: raw, meta: {} }));
    await expect(schoolReportsApi.campaignRevenue({ organizationId: org, schoolId: school }, 30, new AbortController().signal, () => true)).rejects.toMatchObject({ kind: 'UNAVAILABLE' });
  });
});
