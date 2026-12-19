import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { commandErrorFor, keepForRetry, livePaymentsApi, LivePaymentsError } from '../src/components/hq-live-payments/http';
import { LivePaymentsScreen, LiveSwitchForm } from '../src/components/hq-live-payments/hq-live-payments';
import { HQ_REVENUE } from '../src/components/hq-modern/catalog';

const AT = '2026-12-11T08:00:00.000Z';
const KEY = '00000000-0000-4000-8000-000000000001';
const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const program = (over: Record<string, unknown> = {}) => ({ status: 'OFF', tuitionStatus: 'OFF', paidAccessStatus: 'OFF', provider: 'STRIPE', authorizationReference: null, version: 1, changedAt: AT,
  cardDataStored: false, paidAccessProgram: 'INACTIVE', openLiveBindings: 0, liveTuitionConnections: 0, paidAccessSchools: 0, accessReviewsOpen: 0, ...over });
const view = (over: Record<string, unknown> = {}, apiMode = 'TEST', tuitionApiMode = 'TEST') => ({ program: program(over), apiMode, tuitionApiMode });
const signal = () => new AbortController().signal;
afterEach(() => vi.restoreAllMocks());

it('reads only the live payment program with GET and refuses drift', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok(view()));
  expect((await livePaymentsApi.load(signal(), () => true)).program.status).toBe('OFF');
  expect(fetch.mock.calls[0]![0]).toBe('/api/v1/hq/saas/live-payments');
  expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { Accept: 'application/json' } });
  for (const bad of [{ ...view(), extra: 1 }, view({ cardDataStored: true }), view({ status: 'LIVE' }), { ...view(), apiMode: 'SANDBOX' }]) {
    fetch.mockImplementation(async () => ok(bad));
    await expect(livePaymentsApi.load(signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  }
  fetch.mockImplementation(async () => new Response('{}', { status: 403 }));
  await expect(livePaymentsApi.load(signal(), () => true)).rejects.toMatchObject({ kind: 'DENIED' });
});

it('sends the exact typed phrase with the command marker and checks the receipt', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok({ program: program({ status: 'LIVE', version: 2, authorizationReference: 'David OK' }), replayed: false }));
  const r = await livePaymentsApi.set('TURN_ON_LIVE', 1, ' David OK ', 'TAKE_REAL_PAYMENTS_LIVE', KEY, signal(), () => true);
  expect(r.program.status).toBe('LIVE');
  const init = fetch.mock.calls[0]![1]!;
  expect(init).toMatchObject({ method: 'POST', headers: { 'X-HON-Human-Command': 'saas-live-payment-program', 'Idempotency-Key': KEY } });
  expect(JSON.parse(String(init.body))).toEqual({ action: 'TURN_ON_LIVE', expectedVersion: 1, authorizationReference: 'David OK', confirmation: 'TAKE_REAL_PAYMENTS_LIVE' });
  // A wrong phrase never leaves the page; a receipt that does not show the switch flipped is not trusted.
  await expect(livePaymentsApi.set('TURN_ON_LIVE', 1, 'x', 'TAKE_REAL_TUITION_LIVE', KEY, signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  expect(fetch).toHaveBeenCalledTimes(1);
  await expect(livePaymentsApi.set('TURN_ON_LIVE_TUITION', 1, 'x', 'TAKE_REAL_TUITION_LIVE', KEY, signal(), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
});

it('checks a paid-access receipt shows paid access flipped at the next version', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok({ program: program({ status: 'LIVE', paidAccessStatus: 'ON', paidAccessProgram: 'ACTIVE',
    version: 3, authorizationReference: 'David OK' }), replayed: false }));
  expect((await livePaymentsApi.set('TURN_ON_PAID_ACCESS', 2, 'David OK', 'PAYMENTS_TURN_PLANS_ON', KEY, signal(), () => true)).program.paidAccessStatus).toBe('ON');
  expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toMatchObject({ action: 'TURN_ON_PAID_ACCESS', confirmation: 'PAYMENTS_TURN_PLANS_ON' });
  await expect(livePaymentsApi.set('TURN_OFF_PAID_ACCESS', 2, 'x', 'STOP_PAID_ACCESS', KEY, signal(), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  // ON while the reported program is INACTIVE is drift.
  fetch.mockImplementation(async () => ok(view({ status: 'LIVE', paidAccessStatus: 'ON', authorizationReference: 'x' })));
  await expect(livePaymentsApi.load(signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
});

it('maps refusals to nothing-changed answers and keeps the key only for an unknown outcome', () => {
  expect(commandErrorFor(503, 'SAAS_LIVE_PAYMENTS_NOT_CONFIGURED').kind).toBe('NOT_CONFIGURED');
  expect(commandErrorFor(503, 'SAAS_LIVE_TUITION_NOT_CONFIGURED').kind).toBe('NOT_CONFIGURED');
  expect(commandErrorFor(409, 'SAAS_VERSION_CONFLICT').kind).toBe('CHANGED');
  expect(commandErrorFor(403, null).kind).toBe('DENIED');
  expect(commandErrorFor(422, 'SAAS_PAID_ACCESS_NEEDS_LIVE').kind).toBe('NEEDS_LIVE');
  expect(commandErrorFor(422, 'OTHER').kind).toBe('UNKNOWN');
  expect(commandErrorFor(503, null).kind).toBe('UNKNOWN');
  expect(keepForRetry(new LivePaymentsError('UNKNOWN'))).toBe(true);
  expect(keepForRetry(new LivePaymentsError('NOT_CONFIGURED'))).toBe(false);
});

it('shows both switches off, and blocks turning on until the server has live keys', () => {
  const forms: string[] = [];
  const html = renderToStaticMarkup(<LivePaymentsScreen read={{ state: 'READY', view: view() as never }} onRefresh={() => {}}
    renderSwitch={(p) => { forms.push(`${p.action}:${p.blocked === null ? 'open' : 'blocked'}`); return null; }}/>);
  for (const s of ['Payments', 'HON OS plans', 'Tuition', 'Off', 'Stripe test keys', 'Paid access', 'does not turn a school’s plan on yet']) expect(html).toContain(s);
  expect(forms).toEqual(['TURN_ON_LIVE:blocked', 'TURN_ON_PAID_ACCESS:blocked', 'TURN_ON_LIVE_TUITION:blocked']);
  forms.length = 0;
  renderToStaticMarkup(<LivePaymentsScreen read={{ state: 'READY', view: view({ tuitionStatus: 'LIVE', authorizationReference: 'ok', version: 2, liveTuitionConnections: 3 }, 'LIVE', 'LIVE') as never }} onRefresh={() => {}}
    renderSwitch={(p) => { forms.push(`${p.action}:${p.blocked === null ? 'open' : 'blocked'}`); return null; }}/>);
  // Paid access stays blocked while plans are not live, even with live keys.
  expect(forms).toEqual(['TURN_ON_LIVE:open', 'TURN_ON_PAID_ACCESS:blocked', 'TURN_OFF_TUITION:open']);
  forms.length = 0;
  renderToStaticMarkup(<LivePaymentsScreen read={{ state: 'READY', view: view({ status: 'LIVE', authorizationReference: 'ok', version: 3 }, 'LIVE') as never }} onRefresh={() => {}}
    renderSwitch={(p) => { forms.push(`${p.action}:${p.blocked === null ? 'open' : 'blocked'}`); return null; }}/>);
  expect(forms).toEqual(['TURN_OFF:open', 'TURN_ON_PAID_ACCESS:open', 'TURN_ON_LIVE_TUITION:blocked']);
  forms.length = 0;
  const on = renderToStaticMarkup(<LivePaymentsScreen read={{ state: 'READY', view: view({ status: 'LIVE', paidAccessStatus: 'ON', paidAccessProgram: 'ACTIVE',
    authorizationReference: 'ok', version: 4, paidAccessSchools: 2, accessReviewsOpen: 1 }, 'LIVE') as never }} onRefresh={() => {}}
    renderSwitch={(p) => { forms.push(`${p.action}:${p.blocked === null ? 'open' : 'blocked'}`); return null; }}/>);
  expect(forms).toEqual(['TURN_OFF:open', 'TURN_OFF_PAID_ACCESS:open', 'TURN_ON_LIVE_TUITION:blocked']);
  expect(on).toContain('plus 7 days');
  expect(renderToStaticMarkup(<LivePaymentsScreen read={{ state: 'DENIED' }} onRefresh={() => {}}/>)).toContain('HQ owner and billing operators');
});

it('renders the switch form with the phrase to type and a disabled button until it matches', () => {
  const html = renderToStaticMarkup(<LiveSwitchForm action="TURN_ON_LIVE" version={1} title="Take real payments" explain="x" button="Take real payments" danger blocked={null}
    api={livePaymentsApi} onChanged={() => {}}/>);
  expect(html).toContain('TAKE_REAL_PAYMENTS_LIVE');
  expect(html).toMatch(/<button[^>]*disabled/);
});

it('is reachable from HQ Revenue and declared in the route manifest', () => {
  expect(HQ_REVENUE.some((e) => e.path === '/hq/revenue/payments' && e.title === 'Payments')).toBe(true);
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  expect(manifest.routes.filter((r) => r.path === '/hq/revenue/payments')).toHaveLength(1);
});
