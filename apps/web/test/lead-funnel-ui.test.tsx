import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyLeadFunnelReport, validateLeadFunnelQuery, type LeadFunnelReport } from '@hon/contracts';
import { LeadFunnelView, type LeadFunnelViewProps } from '../src/components/lead-funnel/view';
import { LEAD_FUNNEL_COPY } from '../src/components/lead-funnel/copy';
import { schoolReportsApi } from '../src/components/school-reports/http';

const org = '11111111-1111-4111-8111-111111111111', school = '22222222-2222-4222-8222-222222222222', staff = '33333333-3333-4333-8333-333333333333';
const raw = { schoolId: school, schoolName: 'Dojo', days: 90, from: '2026-09-07T00:00:00.000Z', generatedAt: '2026-12-06T00:00:00.000Z',
  totals: { leads: 10, intro: 6, trial: 4, member: 2 },
  sources: [{ sourceCode: 'GOOGLE_ADS', leads: 7, intro: 5, trial: 3, member: 2 }, { sourceCode: 'GOOGLE_MY_BUSINESS', leads: 3, intro: 1, trial: 1, member: 0 }], sourcesTruncated: false,
  staff: [{ principalId: staff, name: 'Sam Lee', intro: 4, trial: 3, member: 2 }, { principalId: null, name: null, intro: 2, trial: 1, member: 0 }], staffTruncated: false };
const read: LeadFunnelReport = verifyLeadFunnelReport(raw, school, {});
const base: LeadFunnelViewProps = { language: 'en', waiting: false, concealed: false, hasSchool: true, report: { state: 'READY', read }, days: 90 };
const html = (p: Partial<LeadFunnelViewProps>) => renderToStaticMarkup(<LeadFunnelView {...base} {...p} />);
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.restoreAllMocks());

describe('lead funnel contract (0822)', () => {
  it('accepts only 30, 90, 180 or 365 days', () => {
    expect(validateLeadFunnelQuery({})).toEqual({});
    expect(validateLeadFunnelQuery({ days: '180' })).toEqual({ days: 180 });
    for (const days of ['60', 'ALL', '', 90.5]) expect(() => validateLeadFunnelQuery({ days })).toThrow();
    expect(() => validateLeadFunnelQuery({ days: '30', school })).toThrow();
  });
  it('refuses a funnel that grows, sums that do not add up, a nameless staff row or a named online row', () => {
    expect(() => verifyLeadFunnelReport(raw, school, { days: 30 })).toThrow();
    expect(() => verifyLeadFunnelReport(raw, org, {})).toThrow();
    expect(() => verifyLeadFunnelReport({ ...raw, totals: { ...raw.totals, trial: 7 } }, school, {})).toThrow();
    expect(() => verifyLeadFunnelReport({ ...raw, totals: { ...raw.totals, leads: 11 } }, school, {})).toThrow();
    expect(() => verifyLeadFunnelReport({ ...raw, staff: [{ ...raw.staff[0], name: null }, raw.staff[1]] }, school, {})).toThrow();
    // A 120-character name with emoji is 120 code points (as SQL counts) and passes; a bidi override does not.
    expect(verifyLeadFunnelReport({ ...raw, staff: [{ ...raw.staff[0], name: '🥋'.repeat(120) }, raw.staff[1]] }, school, {}).staff[0]?.name).toBe('🥋'.repeat(120));
    expect(() => verifyLeadFunnelReport({ ...raw, staff: [{ ...raw.staff[0], name: 'Sam\u202e' }, raw.staff[1]] }, school, {})).toThrow();
    expect(() => verifyLeadFunnelReport({ ...raw, staff: [raw.staff[0], { ...raw.staff[1], name: 'Online' }] }, school, {})).toThrow();
    expect(() => verifyLeadFunnelReport({ ...raw, staff: [{ ...raw.staff[0], intro: 9 }] }, school, {})).toThrow();
    expect(() => verifyLeadFunnelReport({ ...raw, sources: [...raw.sources, raw.sources[1]] }, school, {})).toThrow();
    expect(() => verifyLeadFunnelReport({ ...raw, extra: 1 }, school, {})).toThrow();
  });
});

describe('lead funnel page', () => {
  it('shows each step with its rate, each source and each staff member', () => {
    const out = html({});
    expect(out).toContain('Intro booked'); expect(out).toContain('60% of the step before'); expect(out).toContain('67% of the step before'); expect(out).toContain('50% of the step before');
    expect(out).toContain('Google lead forms'); expect(out).toContain('Google my business'); expect(out).toContain('Sam Lee'); expect(out).toContain('Online or by HON');
  });
  it('explains empty, denied and unavailable states', () => {
    const empty = html({ report: { state: 'READY', read: { ...read, totals: { leads: 0, intro: 0, trial: 0, member: 0 }, sources: [], staff: [] } } });
    expect(empty).toContain('No leads came in'); expect(empty).toContain('No intros were booked'); expect(empty).not.toContain('of the step before');
    expect(html({ report: { state: 'DENIED' } })).toContain('reporting permission');
    expect(html({ report: { state: 'UNAVAILABLE' } })).toContain('not available');
    expect(html({ concealed: true })).not.toContain('Sam Lee');
    expect(html({ language: 'ko' })).toContain('리드 퍼널');
  });
  it('has the same wording keys in every language and is on the reports menu', () => {
    const keys = Object.keys(LEAD_FUNNEL_COPY.en).sort();
    expect(Object.keys(LEAD_FUNNEL_COPY.ko).sort()).toEqual(keys);
    expect(Object.keys(LEAD_FUNNEL_COPY.es).sort()).toEqual(keys);
    expect(readFileSync(new URL('../src/components/school-shell/catalog.ts', import.meta.url), 'utf8')).toContain("r('/staff/reports/funnel', 'routeLeadFunnel')");
  });
});

describe('lead funnel transport', () => {
  it('reads same-origin with the period and verifies the answer', async () => {
    const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ data: { ...raw, days: 30 }, meta: {} }));
    expect((await schoolReportsApi.leadFunnel({ organizationId: org, schoolId: school }, 30, new AbortController().signal, () => true)).days).toBe(30);
    expect(mock.mock.calls[0]![0]).toBe(`/api/v1/organizations/${org}/schools/${school}/reports/lead-funnel?days=30`);
    expect(mock.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
    mock.mockResolvedValue(response({ data: raw, meta: {} }));
    await expect(schoolReportsApi.leadFunnel({ organizationId: org, schoolId: school }, 30, new AbortController().signal, () => true)).rejects.toMatchObject({ kind: 'UNAVAILABLE' });
  });
});
