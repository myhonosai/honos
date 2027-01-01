import React from 'react';
import { randomUUID as K } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAAS_COMMANDS } from '@hon/contracts';
import { PLAN_CHANGES_COPY, planChangesCopy } from '../src/components/plan-changes/copy';
import { planChangesApi } from '../src/components/plan-changes/http';
import { PlanChangesView } from '../src/components/plan-changes/plan-changes';

// 0828 (owner, David 2027-01-01): Done With You back to HON OS any time, from the next bill, no partial refund.
const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } });
const fail = (status: number, code: string) => new Response(JSON.stringify({ code }), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.restoreAllMocks());

const school = K(), org = K(), dwy = K(), hon = K();
const option = { offerId: hon, planName: 'HON OS', basePriceMinor: 24900, recurringTotalMinor: 24900, monthlyPremiumCredits: 12000 };
const view = (over = {}) => ({ schoolId: school, organizationId: org,
  plan: { offerId: dwy, planName: 'HON OS Done With You', offerKind: 'REGULAR_MONTHLY', billingInterval: 'MONTHLY', basePriceMinor: 49700, recurringTotalMinor: 49700, nextBillAt: '2031-02-01T00:00:00.000Z' },
  options: [option], canChange: true, changes: [], asOf: '2031-01-01T00:00:00.000Z', ...over });
const change = (status: string, over = {}) => ({ changeId: K(), organizationId: org, status, fromOfferId: dwy, fromPlanName: 'HON OS Done With You', toOfferId: hon, toPlanName: 'HON OS',
  fromBasePriceMinor: 49700, toBasePriceMinor: 24900, recurringTotalMinor: 24900, failureReason: status === 'FAILED' ? 'PROVIDER_REJECTED' : null, proratedAmountMinor: null,
  requestedAt: '2031-01-01T00:00:00.000Z', completedAt: status === 'PENDING_PROVIDER' ? null : '2031-01-01T00:00:01.000Z', ...over });
const c = planChangesCopy('en');
const render = (p: Partial<React.ComponentProps<typeof PlanChangesView>>) => renderToStaticMarkup(<PlanChangesView c={c} language="en"
  view={view() as never} chosen={null} busy={false} message={null} onChoose={() => {}} onCancel={() => {}} onConfirm={() => {}} onResume={() => {}} {...p}/>);

describe('0828 plan changes: http', () => {
  it('reads only its own school and sends the confirmed total with the plan command marker and one key', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok(view())).mockResolvedValueOnce(ok({ change: change('APPLIED'), replayed: false }));
    expect((await planChangesApi.read(school)).options).toHaveLength(1);
    expect(String(f.mock.calls[0]![0])).toBe(`/api/v1/schools/${school}/hon-os-subscription-schedule-bindings/plan`);
    const key = K();
    expect((await planChangesApi.change(school, { toOfferId: hon, expectedRecurringTotalMinor: 24900 }, key)).change.status).toBe('APPLIED');
    const init = f.mock.calls[1]![1] as RequestInit & { headers: Record<string, string> };
    expect([init.method, init.headers['X-HON-Human-Command'], init.headers['Idempotency-Key'], JSON.parse(String(init.body))])
      .toEqual(['POST', SAAS_COMMANDS.changePlan, key, { toOfferId: hon, expectedRecurringTotalMinor: 24900 }]);
  });
  it('refuses another school, keeps a changed total as its own code and marks a lost answer uncertain', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok(view({ schoolId: K() })))
      .mockResolvedValueOnce(fail(422, 'SAAS_PLAN_PRICE_CONFIRMATION_REQUIRED')).mockResolvedValueOnce(fail(503, 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE'));
    await expect(planChangesApi.read(school)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(planChangesApi.change(school, { toOfferId: hon, expectedRecurringTotalMinor: 24900 }, K())).rejects.toMatchObject({ code: 'SAAS_PLAN_PRICE_CONFIRMATION_REQUIRED', uncertain: false });
    await expect(planChangesApi.change(school, { toOfferId: hon, expectedRecurringTotalMinor: 24900 }, K())).rejects.toMatchObject({ uncertain: true });
  });
  it('Check again resumes by change id and refuses an answer about another change', async () => {
    const x = change('APPLIED');
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok({ change: x, replayed: true })).mockResolvedValueOnce(ok({ change: change('APPLIED'), replayed: true }));
    expect((await planChangesApi.resume(school, x.changeId)).change.changeId).toBe(x.changeId);
    expect(String(f.mock.calls[0]![0])).toBe(`/api/v1/schools/${school}/hon-os-subscription-schedule-bindings/plan/${x.changeId}/resume`);
    await expect(planChangesApi.resume(school, x.changeId)).rejects.toMatchObject({ uncertain: true });
  });
});

describe('0828 plan changes: view', () => {
  it('shows the plan, the next bill and the smaller plan with its total and credits', () => {
    const html = render({});
    expect(html).toContain('HON OS Done With You: $497.00 a month');
    expect(html).toContain('Next bill: February 1, 2031');
    expect(html).toContain('HON OS at $249.00 a month');
    expect(html).toContain('12,000 Creative Studio credits a month');
    expect(html).toContain('no refund for time already paid');
  });
  it('asks to confirm the new total and says the extra credits stop and never carry over', () => {
    const html = render({ chosen: option });
    expect(html).toContain('Switch to HON OS at your next bill?');
    expect(html).toContain('From your next bill you pay $249.00 a month. Until then you keep HON OS Done With You.');
    expect(html).toContain('do not carry over');
    expect(html).not.toContain('data-testid="plan-choose"');
  });
  it('a yearly plan is worded per year; a waiting change offers Check again and disables switching', () => {
    const y = view({ plan: { ...view().plan, billingInterval: 'ANNUAL', recurringTotalMinor: 298200 }, options: [{ ...option, recurringTotalMinor: 149400 }],
      canChange: false, changes: [change('PENDING_PROVIDER')] });
    const html = render({ view: y as never });
    expect(html).toContain('$2,982.00 a year');expect(html).toContain('HON OS at $1,494.00 a year');
    expect(html).toContain('data-testid="plan-check-again"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="plan-choose"/);
  });
  it('a HON OS school is offered Done With You now, paying only the difference today', () => {
    const upOption = { offerId: dwy, planName: 'HON OS Done With You', basePriceMinor: 49700, recurringTotalMinor: 49700, monthlyPremiumCredits: 24000 };
    const h = view({ plan: { ...view().plan, offerId: hon, planName: 'HON OS', basePriceMinor: 24900, recurringTotalMinor: 24900 }, options: [upOption] });
    const html = render({ view: h as never, chosen: upOption });
    expect(html).toContain('Move up to HON OS Done With You now?');
    expect(html).toContain('Today you pay the difference for the rest of this billing period, then $497.00 a month from your next bill.');
    expect(html).toContain('Yes, move up now');
  });
  it('a school with no paying plan sees nothing', () => {
    expect(render({ view: view({ plan: null, options: [], canChange: false }) as never })).toBe('');
  });
  it('every language has every line', () => {
    const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => typeof v === 'object' ? keys(v).map((x) => k + '.' + x) : [k]).sort();
    for (const language of ['ko', 'es'] as const) expect(keys(PLAN_CHANGES_COPY[language])).toEqual(keys(PLAN_CHANGES_COPY.en));
  });
});
