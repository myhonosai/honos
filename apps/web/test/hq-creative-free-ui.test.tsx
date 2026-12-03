import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SAAS_COMMANDS, validateCreativeFreeSchoolList, type CreativeFreeSchoolList } from '@hon/contracts';
import { CreativeFreeError, creativeFreeApi, creativeFreeErrorFor, creativeFreeInput } from '../src/components/hq-access/creative-free-http';
import { CreativeFreeView, type CreativeFreeViewProps } from '../src/components/hq-access/creative-free';
import { creativeFreeText } from '../src/components/hq-access/creative-free-copy';
import { studioWallet } from '../src/components/creative-studio/model';
import { HON_SESSION_INVALIDATED_EVENT } from '../src/components/session-invalidation';

const yes = () => true;
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = '2026-11-01T00:00:00.000Z', END = '2026-12-01T00:00:00.000Z';
const off = (n = 1, patch = {}) => ({ organizationId: id(n), schoolId: id(n + 100), exceptionId: id(n + 200), schoolName: `Synthetic Academy ${n}`, exceptionStartsAt: T,
  exceptionExpiresAt: END, mode: 'OFF', modeLive: false, programActive: true, grantedCreditsAvailable: 0, version: 0, reason: null, updatedAt: null, ...patch });
const on = (n = 2, patch = {}) => off(n, { mode: 'HQ_CREDITS', modeLive: true, version: 1, reason: 'Pilot school creative credits', updatedAt: T, grantedCreditsAvailable: 1500, ...patch });
const list = (schools: unknown[] = [off(), on(), on(3, { mode: 'HON_OWN' })]): CreativeFreeSchoolList => validateCreativeFreeSchoolList({ schools, asOf: T });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (...answers: Response[]) => { const fetch = vi.fn(async () => answers.shift()!); vi.stubGlobal('fetch', fetch); return fetch; };
const props = (patch: Partial<CreativeFreeViewProps> = {}): CreativeFreeViewProps => ({ language: 'en', state: { state: 'READY', list: list() }, owner: true,
  outcome: null, locked: false, canRetry: false, form: null, ...patch });

it('builds a mode body with a trimmed reason; a short reason or unknown mode cannot be sent', () => {
  expect(creativeFreeInput(id(1), 0, 'HON_OWN', '  HON own school, no limit  ')).toEqual({ schoolId: id(1), mode: 'HON_OWN', reason: 'HON own school, no limit', expectedVersion: 0 });
  expect(creativeFreeInput(id(1), 0, 'HQ_CREDITS', 'short')).toBeNull();
  expect(creativeFreeInput(id(1), 0, 'UNLIMITED' as never, 'HON own school, no limit')).toBeNull();
});

it('maps only exact command answers; anything else is unknown', () => {
  const rows: [number, string | null, string][] = [[403, 'SAAS_FORBIDDEN', 'DENIED'], [400, 'INVALID_SAAS_INPUT', 'INVALID'], [409, 'SAAS_VERSION_CONFLICT', 'CHANGED'],
    [422, 'AI_EXCEPTION_NOT_LIVE', 'CHANGED'], [422, 'CREATIVE_FREE_SCHOOL_NOT_SET', 'CHANGED'], [404, 'SAAS_UNAVAILABLE', 'CHANGED'],
    [409, 'IDEMPOTENCY_KEY_REUSED', 'UNKNOWN'], [422, 'SOMETHING_NEW', 'UNKNOWN'], [503, 'SAAS_UNAVAILABLE', 'UNKNOWN'], [500, null, 'UNKNOWN']];
  for (const [status, code, kind] of rows) expect(creativeFreeErrorFor(status, code).kind, `${status} ${code}`).toBe(kind);
});

it('reads the HQ list and sends one exact human command with its key; a receipt for another mode is unknown', async () => {
  let fetch = stub(json({ data: list() }));
  expect((await creativeFreeApi.list(new AbortController().signal, yes)).schools).toHaveLength(3);
  const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe('/api/v1/hq/creative/free-schools');
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store' });
  stub(json({ data: { schools: [off(1, { modeLive: true })], asOf: T } }));
  await expect(creativeFreeApi.list(new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  const input = creativeFreeInput(id(101), 0, 'HON_OWN', 'HON own school, no limit')!, key = id(900);
  const receipt = { schoolId: id(101), organizationId: id(1), mode: 'HON_OWN', version: 1, replayed: false };
  fetch = stub(json({ data: receipt }));
  expect((await creativeFreeApi.command(input, key, new AbortController().signal, yes)).mode).toBe('HON_OWN');
  const [, post] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(post).toMatchObject({ method: 'POST', body: JSON.stringify(input) });
  expect(post.headers).toMatchObject({ 'X-HON-Human-Command': SAAS_COMMANDS.creativeFreeSchool, 'Idempotency-Key': key });
  stub(json({ data: { ...receipt, mode: 'OFF' } }));
  await expect(creativeFreeApi.command(input, key, new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  const ended = vi.fn(); window.addEventListener(HON_SESSION_INVALIDATED_EVENT, ended);
  stub(new Response(null, { status: 401 }));
  await expect(creativeFreeApi.command(input, key, new AbortController().signal, yes)).rejects.toBeInstanceOf(CreativeFreeError);
  expect(ended).toHaveBeenCalledTimes(1);
});

it('shows each school with its mode; owner buttons offer the other modes; HON_OWN reads as no limit; readers see no buttons', () => {
  const html = renderToStaticMarkup(<CreativeFreeView {...props()}/>);
  expect(html).toContain('data-creative-free="OFF"'); expect(html).toContain('data-creative-free="HQ_CREDITS"'); expect(html).toContain('data-creative-free="HON_OWN"');
  expect(html).toContain('1,500'); expect(html).toContain(creativeFreeText('en', 'unlimited'));
  expect(html.match(/Turn off/g)?.length).toBe(2);
  expect(html).toContain('href="/hq/creative-credits"');
  const form = renderToStaticMarkup(<CreativeFreeView {...props({ form: { mode: 'HON_OWN', exceptionId: id(201) } })}/>);
  expect(form).toContain('data-creative-free-form="HON_OWN"'); expect(form).toContain(creativeFreeText('en', 'note_HON_OWN').replace(/'/g, '&#x27;'));
  const reader = renderToStaticMarkup(<CreativeFreeView {...props({ owner: false })}/>);
  expect(reader).toContain('hq-creative-free-owner-only'); expect(reader).not.toContain('Use HQ credits');
  const off2 = renderToStaticMarkup(<CreativeFreeView {...props({ state: { state: 'READY', list: list([off(1, { programActive: false })]) } })}/>);
  expect(off2).toContain('hq-creative-free-program-off');
});

it('the school studio shows "No limit" only while an HON_OWN lot is spendable', () => {
  const kind = (k: string, n = 0) => ({ kind: k, grantedCredits: n, availableCredits: n, heldCredits: 0, consumedCredits: 0, expiredCredits: 0, debitedCredits: 0 });
  const base = { program: { status: 'ACTIVE', monthlyIncludedCredits: 12000 }, eligibility: { eligible: true, reason: null, window: null }, rates: null, history: [], packages: [] };
  const balance = (own: number) => ({ availableCredits: own, heldCredits: 0, byKind: [kind('INCLUDED_MONTHLY'), kind('ADJUSTMENT'), kind('PROMOTIONAL'), kind('PURCHASED_TOPUP'), kind('HON_OWN', own)] });
  expect(studioWallet({ ...base, balance: balance(999_999_000) } as never).unlimited).toBe(true);
  expect(studioWallet({ ...base, balance: balance(0) } as never).unlimited).toBe(false);
});
