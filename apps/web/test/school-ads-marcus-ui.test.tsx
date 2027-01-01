// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AiAdPlanView, AiAdsSwitch } from '@hon/contracts';
import { MarcusAds } from '../src/components/school-ads/marcus-ads';
import { MARCUS_KEYS, marcusText } from '../src/components/school-ads/marcus-copy';
import { MarcusAdsError, keepMarcusForRetry, marcusAdsApi, marcusAdsErrorFor, type MarcusAdsApi } from '../src/components/school-ads/marcus-http';

const U = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const scope = { organizationId: U(1), schoolId: U(2) }, key = U(7), meta = { requestId: U(5) };
const at = '2027-01-01T05:00:00.000Z';
const sw = (over: Partial<AiAdsSwitch> = {}): AiAdsSwitch => ({ enabled: true, monthlyCapCents: 5000, currency: 'USD', version: 2, schoolMonthlyCapCents: 10000,
  committedThisMonthCents: 3000, changedAt: at, changedBy: 'Sample Owner', canChange: true, ...over });
const ask = { goal: 'Fill the Saturday kids class', language: 'en' as const, channel: 'META_BOOST' as const, targetId: U(3), accountId: null, finalUrl: null };
const plan = (over: Partial<AiAdPlanView> = {}): AiAdPlanView => ({ id: U(4), status: 'APPLIED', reason: null, ask, mine: true,
  plan: { budgetCents: 3000, days: 5, reason: 'Half full on Saturdays', google: null }, problems: [], launch: { adId: U(6), auto: true, heldReason: null }, createdAt: at, updatedAt: at, ...over });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let root: Root | null = null, host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); });
afterEach(() => { act(() => root?.unmount()); root = null; host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

it('reads with a plain GET and sends each write as its own command with its own key, verifying every answer', async () => {
  const f = vi.fn(async () => json({ data: { switch: sw(), plans: [plan()], askEnabled: true }, meta }));
  vi.stubGlobal('fetch', f);
  const read = await marcusAdsApi.read(scope, new AbortController().signal, () => true);
  expect(read.plans[0]!.launch?.auto).toBe(true);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${U(1)}/schools/${U(2)}/marketing/social/ads/ai`);
  expect(init.method).toBe('GET'); expect(Object.keys(init.headers as object).some(k => /^x-hon|idempotency/i.test(k))).toBe(false);
  const cases: [() => Promise<unknown>, string, string, unknown, unknown][] = [
    [() => marcusAdsApi.setSwitch(scope, { enabled: true, monthlyCapCents: 4000, expectedVersion: 2, pauseRunning: false }, key, new AbortController().signal, () => true),
      'switch', 'marketing.ads.ai.switch', { enabled: true, monthlyCapCents: 4000, expectedVersion: 2, pauseRunning: false }, { switch: sw(), replayed: false, paused: 1, pauseFailed: 0 }],
    [() => marcusAdsApi.ask(scope, ask, key, new AbortController().signal, () => true), 'plans', 'marketing.ads.ai.ask', ask, { plan: plan({ status: 'RESULT_RECORDED', launch: null }), ad: null, stopped: null }],
    [() => marcusAdsApi.dismiss(scope, U(4), key, new AbortController().signal, () => true), `plans/${U(4)}/dismiss`, 'marketing.ads.ai.dismiss', {}, plan({ status: 'DISMISSED', plan: null, launch: null })],
  ];
  for (const [call, suffix, command, body, answer] of cases) {
    const g = vi.fn(async () => json({ data: answer, meta })); vi.stubGlobal('fetch', g);
    await call();
    const [gp, gi] = g.mock.calls[0] as unknown as [string, RequestInit];
    expect(gp).toBe(`/api/v1/organizations/${U(1)}/schools/${U(2)}/marketing/social/ads/ai/${suffix}`);
    expect(gi.headers).toMatchObject({ 'X-HON-Human-Command': command, 'Idempotency-Key': key });
    expect(JSON.parse(gi.body as string)).toEqual(body);
  }
  // An answer about another plan, or a wrong shape, is never trusted.
  vi.stubGlobal('fetch', vi.fn(async () => json({ data: plan({ id: U(8), status: 'DISMISSED', plan: null, launch: null }), meta })));
  expect(((await marcusAdsApi.dismiss(scope, U(4), key, new AbortController().signal, () => true).catch(e => e)) as MarcusAdsError).kind).toBe('UNKNOWN');
  await expect(marcusAdsApi.setSwitch(scope, { enabled: true, monthlyCapCents: 0, expectedVersion: 2, pauseRunning: false }, key, new AbortController().signal, () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  await expect(marcusAdsApi.ask(scope, ask, 'not-a-key', new AbortController().signal, () => true)).rejects.toMatchObject({ kind: 'INVALID' });
});

it('maps refusals to closed kinds and keeps only unknown outcomes for a retry', () => {
  expect(marcusAdsErrorFor(403, 'AI_ADS_FORBIDDEN').kind).toBe('DENIED');
  expect(marcusAdsErrorFor(403, 'AI_ADS_SPEND_STOPPED').kind).toBe('STOPPED');
  expect(marcusAdsErrorFor(409, 'AI_ADS_BUSY').kind).toBe('BUSY');
  expect(marcusAdsErrorFor(409, 'AI_ADS_OVER_SCHOOL_CAP').kind).toBe('OVER_SCHOOL_CAP');
  expect(marcusAdsErrorFor(409, 'SOMETHING_ELSE').kind).toBe('UNKNOWN');
  expect(marcusAdsErrorFor(503, null).kind).toBe('UNKNOWN');
  expect(keepMarcusForRetry(new MarcusAdsError('UNKNOWN'))).toBe(true);
  expect(keepMarcusForRetry(new MarcusAdsError('BUSY'))).toBe(false);
});

it('every label exists in Korean and Spanish', () => {
  for (const k of MARCUS_KEYS) for (const lang of ['ko', 'es']) expect(marcusText(lang, k).length, `${lang}:${k}`).toBeGreaterThan(0);
  expect(marcusText('en', 'capLine', { cap: '$50.00', used: '$30.00', school: '$100.00' })).toContain('$50.00');
});

const fakeApi = (over: Partial<MarcusAdsApi> = {}) => ({
  read: vi.fn(async () => ({ switch: sw(), plans: [plan(), plan({ id: U(9), launch: { adId: U(8), auto: false, heldReason: 'OVER_AI_CAP' } }), plan({ id: U(3), status: 'RESULT_RECORDED', launch: null })], askEnabled: true })),
  setSwitch: vi.fn(async () => ({ switch: sw({ enabled: false, version: 3 }), replayed: false, paused: 2, pauseFailed: 0 })),
  ask: vi.fn(), launch: vi.fn(async () => ({ plan: plan({ id: U(3) }), ad: null, stopped: null })), dismiss: vi.fn(), ...over,
}) as unknown as Record<keyof MarcusAdsApi, ReturnType<typeof vi.fn>>;
const mount = async (fake: unknown, onChanged = vi.fn()) => {
  const api = fake as MarcusAdsApi;
  root = createRoot(host);
  await act(async () => root!.render(<MarcusAds scope={scope} language="en" locale="en-US" api={api} onChanged={onChanged}
    boostable={[{ targetId: U(3), pageName: 'Synthetic Dojo Page', excerpt: 'Free trial week' }]} googleAccounts={[]} />));
  await flush();
  return onChanged;
};
const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;

it('shows the switch, the cap, who launched each plan and why one waits for a person', async () => {
  await mount(fakeApi());
  expect(host.querySelector('[data-ads-marcus-switch]')?.getAttribute('data-ads-marcus-switch')).toBe('ON');
  expect(host.textContent).toContain('Marcus may commit up to $50.00 a month. Committed this month: $30.00. School limit: $100.00.');
  expect(host.querySelector('[data-ads-marcus-launch="AUTO"]')?.textContent).toBe('Launched by Marcus');
  expect(host.querySelector('[data-ads-marcus-launch="OVER_AI_CAP"]')?.textContent).toBe('Saved as a draft for a person');
  expect(host.textContent).toContain("It would go over Marcus's monthly cap.");
  expect(button('Make it an ad')).toBeTruthy();
});

it('the owner switches off and pauses Marcus\'s ads in one command; staff only see who may change it', async () => {
  const api = fakeApi(), changed = await mount(api);
  const boxes = host.querySelectorAll<HTMLInputElement>('[data-ads-marcus-owner] input[type=checkbox]');
  await act(async () => { boxes[0]!.click(); });
  const pause = host.querySelectorAll<HTMLInputElement>('[data-ads-marcus-owner] input[type=checkbox]')[1]!;
  await act(async () => { pause.click(); });
  await act(async () => { button('Save').click(); }); await flush();
  expect(api.setSwitch).toHaveBeenCalledTimes(1);
  const [, input, sentKey] = api.setSwitch.mock.calls[0]!;
  expect(input).toEqual({ enabled: false, monthlyCapCents: 5000, expectedVersion: 2, pauseRunning: true });
  expect(sentKey).toMatch(/^[0-9a-f-]{36}$/);
  expect(changed).toHaveBeenCalledWith('Saved. Paused 2 of Marcus\'s ads.');
  act(() => root!.unmount()); root = null;
  await mount(fakeApi({ read: vi.fn(async () => ({ switch: sw({ canChange: false }), plans: [], askEnabled: false })) }));
  expect(host.querySelector('[data-ads-marcus-owner]')).toBeNull();
  expect(host.textContent).toContain('Only the school owner can switch this on');
  expect(host.textContent).toContain('Asking Marcus for ads is not turned on for HON OS yet.');
});

it('an unknown outcome keeps the same key for Try again; a definite refusal does not', async () => {
  const launch = vi.fn().mockRejectedValueOnce(new MarcusAdsError('UNKNOWN')).mockResolvedValueOnce({ plan: plan({ id: U(3) }), ad: null, stopped: null });
  const api = fakeApi({ launch }); await mount(api);
  await act(async () => { button('Make it an ad').click(); }); await flush();
  expect(host.querySelector('[data-ads-marcus-outcome]')?.getAttribute('data-ads-marcus-outcome')).toBe('UNKNOWN');
  await act(async () => { button('Try again').click(); }); await flush();
  expect(launch).toHaveBeenCalledTimes(2);
  expect(launch.mock.calls[1]![2]).toBe(launch.mock.calls[0]![2]);
  const busy = fakeApi({ setSwitch: vi.fn().mockRejectedValue(new MarcusAdsError('BUSY')) });
  act(() => root!.unmount()); root = null; await mount(busy);
  await act(async () => { button('Save').click(); }); await flush();
  expect(host.textContent).toContain('Marcus is turning an ad on right now. Try again in a minute.');
  expect([...host.querySelectorAll('button')].some(b => b.textContent === 'Try again')).toBe(false);
});

it('a result handed back by the page after it reads the ads again is still shown', async () => {
  root = createRoot(host);
  await act(async () => root!.render(<MarcusAds scope={scope} language="en" locale="en-US" api={fakeApi() as unknown as MarcusAdsApi} notice="Launched by Marcus"
    boostable={[]} googleAccounts={[]} />));
  await flush();
  expect(host.querySelector('[data-ads-marcus-outcome="DONE"]')?.textContent).toBe('Launched by Marcus');
});
