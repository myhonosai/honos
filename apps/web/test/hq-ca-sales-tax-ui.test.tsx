import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SAAS_COMMANDS } from '@hon/contracts';
import { taxApi, TaxError } from '../src/components/hq-ca-sales-tax/http';
import { taxText } from '../src/components/hq-ca-sales-tax/copy';
import { HqCaSalesTaxView, percentToPpm, taxCsv, taxPeriods, type TaxState } from '../src/components/hq-ca-sales-tax/hq-ca-sales-tax';
import { HQ_REVENUE } from '../src/components/hq-modern/catalog';

const yes = () => true;
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const T = '2027-02-10T18:00:00.000Z', ID = '11111111-2222-4333-8444-555555555555';
const rate = (patch: Record<string, unknown> = {}) => ({ id: ID, matchKind: 'STATEWIDE', matchValue: 'CA', label: 'California statewide base rate', ratePpm: 72500,
  effectiveFrom: '2027-01-01', sourceNote: 'Statewide base rate', seeded: true, recordedAt: T, ...patch });
const line = (patch: Record<string, unknown> = {}) => ({ kind: 'PAYMENT', at: T, month: '2027-02', schoolId: ID, schoolName: 'Tiger Dojo', locationStatus: 'CA', country: 'US', state: 'CA',
  city: 'San Jose', postalCode: '95112', billingInterval: 'MONTHLY', coveredFrom: T, coveredTo: T, amountMinor: 24900, taxableMinor: 24900,
  ratePpm: 93750, rateSource: 'CITY', rateLabel: 'San Jose', taxOnTopMinor: 2334, taxIncludedMinor: 2134, providerMode: 'TEST', flags: [], ...patch });
const totals = { caGrossMinor: 24900, caRefundsMinor: 0, caTaxableMinor: 24900, taxOnTopMinor: 2334, taxIncludedMinor: 2134, caLineCount: 1 };
const month = (m: string, patch: Record<string, unknown> = {}) => ({ month: m, ...totals, locationMissingNetMinor: 0, monthToDate: false, ...patch });
const report = (patch: Record<string, unknown> = {}) => ({
  range: { from: '2027-01', months: 3, startsAt: '2027-01-01T08:00:00.000Z', endsAt: '2027-04-01T07:00:00.000Z', timeZone: 'America/Los_Angeles' },
  taxableFrom: '2027-01-01T08:00:00.000Z', currency: 'USD', chargesEnabled: false,
  months: [month('2027-01'), month('2027-02'), month('2027-03')], quarters: [{ quarter: '2027-Q1', complete: true, ...totals }],
  byPlace: [{ place: 'CA', schools: 1, grossMinor: 24900, refundsMinor: 0 }, { place: 'MISSING', schools: 1, grossMinor: 24900, refundsMinor: 0 }],
  lines: [line(), line({ kind: 'REFUND', amountMinor: -24900, taxableMinor: -24900, taxOnTopMinor: -2334, taxIncludedMinor: -2134, flags: ['BASE_RATE_ONLY'] }),
    line({ schoolName: '=HYPERLINK("x")', locationStatus: 'MISSING', country: null, state: null, city: null, postalCode: null, taxableMinor: 0, ratePpm: null,
      rateSource: null, rateLabel: null, taxOnTopMinor: 0, taxIncludedMinor: 0, flags: ['LOCATION_MISSING'] })],
  lineCount: 3, linesTruncated: false, missingLocations: [{ schoolId: ID, schoolName: 'Dojo Without Address' }], rates: [rate(), rate({ id: ID.replace('1111', '2222'),
    matchKind: 'CITY', matchValue: 'san jose', label: 'San Jose', ratePpm: 93750, seeded: false, sourceNote: 'CDTFA list' })],
  legacyPaymentsNotIncluded: 2, disputesInRange: 1, asOf: T, ...patch });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (...answers: Response[]) => { const f = vi.fn(async () => answers.shift() ?? json({}, 500)); vi.stubGlobal('fetch', f); return f; };
const periods = taxPeriods(new Date('2027-05-20T12:00:00Z'));
const view = (state: TaxState, extra: Partial<{ concealed: boolean; language: string; add: never }> = {}) => renderToStaticMarkup(
  <HqCaSalesTaxView language={extra.language ?? 'en'} formattingLocale="en-US" concealed={extra.concealed ?? false} state={state} periods={periods}
    period={{ from: '2027-01', months: 3 }} add={extra.add ?? { state: 'IDLE' }} onPeriod={() => {}} onRefresh={() => {}} onReveal={() => {}} onAdd={() => {}} onDownload={() => {}}/>);
const input = { matchKind: 'CITY' as const, matchValue: 'San Jose', label: 'San Jose', ratePpm: 93750, effectiveFrom: '2027-01-01', sourceNote: 'CDTFA list' };

it('reads one period with a plain same-origin GET and refuses drifted or mismatched answers', async () => {
  const f = stub(json({ data: report() }));
  expect((await taxApi.report('2027-01', 3, new AbortController().signal, yes)).lines).toHaveLength(3);
  const [url, init] = (f.mock.calls as unknown as [string, RequestInit][])[0]!;
  expect(url).toBe('/api/v1/hq/saas/ca-sales-tax?from=2027-01&months=3');
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error' });
  const kind = async (r: Response, from = '2027-01') => { stub(r); try { await taxApi.report(from, 3, new AbortController().signal, yes); return 'OK'; } catch (e) { return (e as TaxError).kind; } };
  expect(await kind(json({ data: report() }), '2027-04')).toBe('UNKNOWN');
  expect(await kind(json({ data: report({ chargesEnabled: true }) }))).toBe('UNKNOWN');
  expect(await kind(json({ data: report({ lines: [line({ locationStatus: 'OTHER_US_STATE', state: 'TX' })], lineCount: 1 }) }))).toBe('UNKNOWN');
  expect(await kind(json({ code: 'SAAS_FORBIDDEN' }, 403))).toBe('DENIED');
  expect(await kind(json({}, 503))).toBe('UNKNOWN');
  const g = stub();
  await expect(taxApi.report('2027-13', 3, new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'INVALID' });
  expect(g).not.toHaveBeenCalled();
});

it('adds a rate as one human command with its key; a duplicate and the owner rule are definitive', async () => {
  const receipt = { rate: rate({ matchKind: 'CITY', matchValue: 'san jose', label: 'San Jose', ratePpm: 93750, seeded: false, sourceNote: 'CDTFA list' }), replayed: false };
  const key = '22222222-3333-4444-8555-666666666666';
  const f = stub(json({ data: receipt }));
  expect((await taxApi.addRate(input, key, new AbortController().signal, yes)).rate.ratePpm).toBe(93750);
  const [url, init] = (f.mock.calls as unknown as [string, RequestInit][])[0]!;
  expect(url).toBe('/api/v1/hq/saas/ca-sales-tax/rates');
  expect(init).toMatchObject({ method: 'POST', body: JSON.stringify(input), headers: { 'X-HON-Human-Command': SAAS_COMMANDS.addCaTaxRate, 'Idempotency-Key': key } });
  const kind = async (r: Response) => { stub(r); try { await taxApi.addRate(input, key, new AbortController().signal, yes); return 'OK'; } catch (e) { return (e as TaxError).kind; } };
  expect(await kind(json({ code: 'CA_TAX_RATE_EXISTS' }, 409))).toBe('EXISTS');
  expect(await kind(json({ code: 'SAAS_FORBIDDEN' }, 403))).toBe('DENIED');
  expect(await kind(json({ code: 'SAAS_OUTCOME_UNKNOWN' }, 409))).toBe('UNKNOWN');
  expect(await kind(json({ data: { ...receipt, rate: { ...receipt.rate, ratePpm: 1 } } }))).toBe('UNKNOWN');
  const g = stub();
  await expect(taxApi.addRate({ ...input, ratePpm: 0 }, key, new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'INVALID' });
  expect(g).not.toHaveBeenCalled();
});

it('shows California totals both ways, places, missing addresses, lines, rates and the honesty notes', () => {
  const html = view({ state: 'READY', view: report() as never });
  expect(html).toContain('data-hq-ca-tax="ready"');
  expect(html).toContain(taxText('en', 'testMode')); expect(html).toContain('This is not tax advice.');
  expect(html).toContain('$747.00'); // 3 months × $249 taxable
  expect(html).toContain('$70.02'); expect(html).toContain('$64.02'); // tax on top / included, sums of months
  expect(html).toContain('data-tax-quarter="2027-Q1"');
  expect(html).toContain('No address on file'); expect(html).toContain('Dojo Without Address');
  expect(html).toContain('9.375%'); expect(html).toContain('7.25%'); expect(html).toContain('Statewide rate only: add district rate');
  expect(html).toContain('2 older recorded payments'); expect(html).toContain('1 payment disputes');
  expect(html).toContain('data-tax-add=""');
  expect(view({ state: 'DENIED' })).toContain(taxText('en', 'denied'));
  expect(view({ state: 'UNAVAILABLE' })).not.toContain('$');
  expect(view({ state: 'READY', view: report() as never }, { concealed: true })).not.toContain('Tiger Dojo');
  expect(view({ state: 'READY', view: report() as never }, { language: 'ko' })).toContain('캘리포니아 판매세');
  expect(view({ state: 'READY', view: report() as never }, { add: { state: 'ERROR', kind: 'EXISTS' } as never })).toContain(taxText('en', 'addExists'));
});

it('writes CSV in dollars and California dates and never as a spreadsheet formula', () => {
  const csv = taxCsv(report().lines as never);
  const rows = csv.trim().split('\r\n');
  expect(rows).toHaveLength(4);
  expect(rows[1]).toContain('2027-02-10,2027-02,PAYMENT,Tiger Dojo,CA,US,CA,San Jose,95112,MONTHLY');
  expect(rows[1]).toContain(',249.00,249.00,9.375,CITY,San Jose,23.34,21.34,,TEST');
  expect(rows[2]).toContain(',-249.00,-249.00,9.375,CITY,San Jose,-23.34,-21.34,BASE_RATE_ONLY,TEST');
  expect(rows[3]).toContain(`"'=HYPERLINK(""x"")"`);
});

it('offers quarters from Q4 2026 to this quarter and whole years; parses percents exactly', () => {
  expect(periods.map(p => `${p.from}/${p.months}`)).toEqual(['2027-04/3', '2027-01/3', '2026-10/3', '2027-01/12']);
  expect(taxPeriods(new Date('2026-12-03T12:00:00Z')).map(p => `${p.from}/${p.months}`)).toEqual(['2027-01/3', '2026-10/3', '2027-01/12']);
  expect(['7.25', '9.375', '10.25', '0.0001', '20', '8.8750'].map(percentToPpm)).toEqual([72500, 93750, 102500, 1, 200000, 88750]);
  for (const bad of ['0', '20.0001', '', 'abc', '7,25', '-1', '1.23456']) expect(percentToPpm(bad)).toBeNull();
});

it('is listed in HQ revenue and the route table', () => {
  expect(HQ_REVENUE.some(i => i.path === '/hq/revenue/sales-tax')).toBe(true);
  expect(readFileSync('public/manus-routes.json', 'utf8')).toContain('"/hq/revenue/sales-tax"');
});
