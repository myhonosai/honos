import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HonCancelInput, HonCancelRequest, HonCancelState } from '@hon/contracts';
import { cancelText } from '../src/components/school-support/cancel-copy';
import { EMPTY_CANCEL, HonCancelView, cancelInputFrom, type CancelViewProps } from '../src/components/school-support/cancel';
import { SupportError, supportApi } from '../src/components/school-support/http';
import { accountText } from '../src/components/account-status/copy';
import { id } from './account-status-fixtures';

beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), key = id(77), scope = { organizationId: org, schoolId: school };
const meta = { requestId: id(5), correlationId: id(5) };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as SupportError; } throw new Error('expected a failure'); };
const req = (over: Partial<HonCancelRequest> = {}): HonCancelRequest => ({ cancelRequestId: id(60), supportRequestId: id(61), kind: 'PAUSE', reason: 'SEASONAL',
  pauseMonths: 2, pauseMonthlyUsd: 29, status: 'OPEN', createdAt: '2026-12-09T22:00:00.000Z', ...over });
const state = (over: Partial<HonCancelState> = {}): HonCancelState => ({ canRequest: true, open: null, requests: [], pauseMonthlyUsd: 29, asOf: '2026-12-09T22:00:00.000Z', ...over });
const pause: HonCancelInput = { kind: 'PAUSE', reason: 'SEASONAL', note: null, pauseMonths: 2 };

it('reads with a plain same-origin GET and sends the request with its own command and key', async () => {
  const f = stub(json({ data: state(), meta }));
  expect((await supportApi.cancelState(scope, signal(), () => true)).pauseMonthlyUsd).toBe(29);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/support-requests/hon-cancel`);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error' });
  const g = stub(json({ data: req(), meta: { ...meta, replayed: false } }));
  expect((await supportApi.requestCancel(scope, pause, key, signal(), () => true)).kind).toBe('PAUSE');
  const [, sent] = g.mock.calls[0] as unknown as [string, RequestInit];
  expect(sent.headers).toMatchObject({ 'X-HON-Human-Command': 'hon.cancel.request', 'Idempotency-Key': key });
  expect(JSON.parse(sent.body as string)).toEqual(pause);
});

it('refuses a receipt that does not match, a bad state, and maps an open request to CLOSED', async () => {
  stub(json({ data: req({ pauseMonths: 3 }), meta }));
  expect((await fails(supportApi.requestCancel(scope, pause, key, signal(), () => true))).kind).toBe('UNKNOWN');
  stub(json({ data: { ...state(), extra: 1 }, meta }));
  expect((await fails(supportApi.cancelState(scope, signal(), () => true))).kind).toBe('UNKNOWN');
  stub(json({ data: state({ open: null, requests: [req()] }), meta }));
  expect((await fails(supportApi.cancelState(scope, signal(), () => true))).kind).toBe('UNKNOWN');
  stub(json({ code: 'HON_CANCEL_ALREADY_OPEN' }, 409));
  expect((await fails(supportApi.requestCancel(scope, pause, key, signal(), () => true))).kind).toBe('CLOSED');
  const none = stub(json({}));
  expect((await fails(supportApi.requestCancel(scope, { ...pause, pauseMonths: 4 } as unknown as HonCancelInput, key, signal(), () => true))).kind).toBe('INVALID');
  expect((await fails(supportApi.requestCancel(scope, { ...pause, kind: 'CANCEL' }, key, signal(), () => true))).kind).toBe('INVALID');
  expect(none).not.toHaveBeenCalled();
});

it('builds the exact request only once every choice is made', () => {
  expect(cancelInputFrom(EMPTY_CANCEL)).toBeNull();
  expect(cancelInputFrom({ ...EMPTY_CANCEL, reason: 'SEASONAL' })).toBeNull();
  expect(cancelInputFrom({ reason: 'SEASONAL', kind: 'PAUSE', months: 2, note: '  ' })).toEqual(pause);
  expect(cancelInputFrom({ reason: 'CLOSING', kind: 'CANCEL', months: 3, note: ' Retiring ' })).toEqual({ kind: 'CANCEL', reason: 'CLOSING', note: 'Retiring', pauseMonths: null });
  expect(cancelInputFrom({ reason: 'OTHER', kind: 'TALK', months: 1, note: 'x'.repeat(501) })).toBeNull();
});

const view = (over: Partial<CancelViewProps> = {}) => renderToStaticMarkup(<HonCancelView language="en" formattingLocale="en-US"
  read={{ state: 'READY', read: state() }} step="WHY" draft={EMPTY_CANCEL} outcome={null} locked={false} {...over}/>);

it('walks why, offer and confirm, and says plainly that nothing is charged', () => {
  const why = view();
  expect(why).toContain('Why are you thinking of leaving?'); expect(why).toContain('Seasonal slow-down'); expect(why).toMatch(/<button type="submit" disabled="">Next/);
  const offer = view({ step: 'OFFER', draft: { ...EMPTY_CANCEL, reason: 'SEASONAL', kind: 'PAUSE' } });
  expect(offer).toContain('Pause for 1 to 3 months at $29 a month'); expect(offer).toContain('3 months'); expect(offer).toContain('Cancel anyway');
  const confirm = view({ step: 'CONFIRM', draft: { reason: 'SEASONAL', kind: 'PAUSE', months: 2, note: '' } });
  expect(confirm).toContain('Ask HQ to pause HON OS for 2 months at $29 a month.'); expect(confirm).toContain('Nothing is charged, paused or cancelled');
  expect(confirm).toContain('Request pause');
  expect(view({ step: 'CONFIRM', draft: { reason: 'CLOSING', kind: 'CANCEL', months: 1, note: '' }, outcome: { kind: 'ERROR', error: 'UNKNOWN' } })).toContain('Try again');
});

it('shows the open request, the owner-only notice, and read failures instead of the form', () => {
  const open = view({ read: { state: 'READY', read: state({ open: req(), requests: [req()] }) } });
  expect(open).toContain('Your request is with HQ'); expect(open).toContain('Pause · sent Dec 9, 2026 · open'); expect(open).not.toContain('data-cancel-step');
  expect(view({ read: { state: 'READY', read: state({ canRequest: false }) } })).toContain('Only the school owner');
  expect(view({ read: { state: 'DENIED' } })).toContain('does not include this page');
  expect(view({ read: { state: 'UNAVAILABLE' } })).toContain('Nothing was sent');
  expect(view({ outcome: { kind: 'DONE', request: req() } })).toContain('HQ has your request');
});

it('has every word in Korean and Spanish, and the account page links here', () => {
  for (const k of ['title', 'pauseBody', 'notYet', 'errorUnknown'] as const) {
    expect(cancelText('ko', k)).not.toBe(cancelText('en', k)); expect(cancelText('es', k)).not.toBe(cancelText('en', k));
  }
  expect(cancelText('es', 'pauseBody', { price: '29' })).toContain('$29');
  expect(accountText('ko', 'cancelOrPause')).toBe('HON OS 해지 또는 일시 정지');
  expect(readFileSync('src/components/account-status/workbench.tsx', 'utf8')).toContain('href="/staff/account-status/cancel"');
  const routes = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  expect(routes.routes.some(r => r.path === '/staff/account-status/cancel')).toBe(true);
  expect(readFileSync('src/app/staff/account-status/cancel/page.tsx', 'utf8')).toContain('requireVerifiedWebSession');
});
