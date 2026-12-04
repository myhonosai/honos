import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReadyStudent, ReviewRequestRecord, ReviewRequestSettings, ReviewRequestView } from '@hon/contracts';
import { REQUESTS_LANGUAGES, requestsText } from '../src/components/school-review-requests/copy';
import { RequestsError, keepRequestsForRetry, requestsApi, requestsErrorFor } from '../src/components/school-review-requests/http';
import { RequestsView, settingsInput, settingsValid, type RequestsViewProps, type SettingsDraft } from '../src/components/school-review-requests/view';
import { id } from './account-status-fixtures';

beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), key = id(77), scope = { organizationId: org, schoolId: school };
const meta = { requestId: id(5), correlationId: id(5) };
const at = '2026-12-04T05:00:00.000Z';
const LINK = 'https://g.page/r/SyntheticDojo/review';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const settings = (over: Partial<ReviewRequestSettings> = {}): ReviewRequestSettings => ({ reviewLink: LINK, smsText: 'Hi [First name], a review helps: [Review link]',
  emailSubject: 'A favor, [First name]?', emailBody: 'Hi [First name],\n[Review link]', afterPromotion: true, afterClasses: null, channel: 'SMS_THEN_EMAIL', version: 1, ...over });
const ready = (over: Partial<ReadyStudent> = {}): ReadyStudent => ({ studentId: id(60), studentName: 'Kid Synth', reason: 'PROMOTION', reasonAt: at, recipientName: 'Pat Synth',
  recipientIsStudent: false, channel: 'SMS', ...over });
const recent = (over: Partial<ReviewRequestRecord> = {}): ReviewRequestRecord => ({ requestId: id(70), studentId: id(61), studentName: 'Adult Synth', outcome: 'QUEUED',
  reason: 'CLASSES', channel: 'EMAIL', createdAt: at, delivery: 'DELIVERED', ...over });
const view = (over: Partial<ReviewRequestView> = {}): ReviewRequestView => ({ settings: settings(), ready: [ready()], recent: [recent()], sendEnabled: true, ...over });
const draftOf = (s: ReviewRequestSettings): SettingsDraft => ({ reviewLink: s.reviewLink ?? '', smsText: s.smsText, emailSubject: s.emailSubject, emailBody: s.emailBody,
  afterPromotion: s.afterPromotion, afterClasses: s.afterClasses, channel: s.channel });
const props = (over: Partial<RequestsViewProps> = {}): RequestsViewProps => ({ language: 'en', locale: 'en-US', read: { state: 'READY', view: view() }, draft: draftOf(settings()),
  selected: [], outcome: null, locked: false, canRetry: false, ...over });
const render = (over: Partial<RequestsViewProps> = {}) => renderToStaticMarkup(<RequestsView {...props(over)} />);
const base = `/api/v1/organizations/${org}/schools/${school}/marketing/review-requests`;

it('reads with a plain GET and no command headers', async () => {
  const f = stub(json({ data: view({ sendEnabled: false }), meta }));
  expect((await requestsApi.read(scope, signal(), () => true)).sendEnabled).toBe(false);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(base);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
  expect(Object.keys(init.headers as object).some(k => /^x-hon|idempotency/i.test(k))).toBe(false);
});

it('sends each write with its own command, key and exact body', async () => {
  const input = { ...draftOf(settings()), reviewLink: LINK, expectedVersion: 1 };
  const cases: [() => Promise<unknown>, string, string, unknown, unknown][] = [
    [() => requestsApi.saveSettings(scope, input, key, signal(), () => true), 'settings', 'marketing.reviews.requests.settings', input, settings({ version: 2 })],
    [() => requestsApi.send(scope, [id(60).toUpperCase(), id(61)], key, signal(), () => true), 'send', 'marketing.reviews.requests.send', { studentIds: [id(60), id(61)] },
      { results: [{ studentId: id(60), outcome: 'QUEUED', channel: 'SMS', requestId: id(80) }, { studentId: id(61), outcome: 'NOT_REACHABLE' }] }],
    [() => requestsApi.skip(scope, id(60), key, signal(), () => true), 'skip', 'marketing.reviews.requests.skip', { studentId: id(60) },
      { studentId: id(60), requestId: id(81), outcome: 'SKIPPED' }],
  ];
  for (const [call, suffix, command, body, answer] of cases) {
    const g = stub(json({ data: answer, meta }));
    await call();
    const [gp, gi] = g.mock.calls[0] as unknown as [string, RequestInit];
    expect(gp).toBe(`${base}/${suffix}`);
    expect(gi).toMatchObject({ method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
    expect(gi.headers).toMatchObject({ 'X-HON-Human-Command': command, 'Idempotency-Key': key });
    expect(JSON.parse(gi.body as string)).toEqual(body);
  }
});

it('refuses bad input before sending and treats an answer about someone else as unknown', async () => {
  const f = stub(json({ data: { studentId: id(61), requestId: id(81), outcome: 'SKIPPED' }, meta }));
  expect(await requestsApi.send(scope, [], key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'INVALID' });
  expect(await requestsApi.send(scope, [id(60), id(60)], key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'INVALID' });
  expect(await requestsApi.saveSettings(scope, { ...draftOf(settings()), reviewLink: 'https://evil.example/x', expectedVersion: 1 }, key, signal(), () => true)
    .catch((e: unknown) => e)).toMatchObject({ kind: 'INVALID' });
  expect(await requestsApi.skip(scope, id(60), 'not-a-key', signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'INVALID' });
  expect(f).not.toHaveBeenCalled();
  expect(await requestsApi.skip(scope, id(60), key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'UNKNOWN' });
  stub(json({ data: { results: [{ studentId: id(61), outcome: 'NOT_READY' }] }, meta }));
  expect(await requestsApi.send(scope, [id(60)], key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'UNKNOWN' });
});

it('maps only exact answers to definite outcomes; unknown and busy keep the same key', () => {
  expect(requestsErrorFor(503, 'REVIEW_REQUEST_SEND_NOT_ENABLED').kind).toBe('NOT_ENABLED');
  expect(requestsErrorFor(503, 'SOCIAL_UNAVAILABLE').kind).toBe('UNKNOWN');
  expect(requestsErrorFor(409, 'REVIEW_REQUEST_NO_LINK').kind).toBe('NO_LINK');
  expect(requestsErrorFor(409, 'REVIEW_REQUEST_VERSION_CONFLICT').kind).toBe('STALE');
  expect(requestsErrorFor(409, 'REVIEW_REQUEST_BUSY').kind).toBe('BUSY');
  expect(requestsErrorFor(409, 'SOMETHING').kind).toBe('UNKNOWN');
  expect(requestsErrorFor(403, null).kind).toBe('DENIED');
  expect(requestsErrorFor(404, 'REVIEW_REQUEST_NOT_FOUND').kind).toBe('GONE');
  expect(keepRequestsForRetry(new RequestsError('UNKNOWN'))).toBe(true);
  expect(keepRequestsForRetry(new RequestsError('BUSY'))).toBe(true);
  expect(keepRequestsForRetry(new RequestsError('NOT_ENABLED'))).toBe(false);
  expect(keepRequestsForRetry(new Error('x'))).toBe(true);
});

it('shows who would get it, how, and the filled-in message; nothing can be sent while sending is off or there is no link', () => {
  const html = render();
  expect(html).toContain('Kid Synth');
  expect(html).toContain('To Pat Synth (billing contact)');
  expect(html).toContain('by text');
  expect(html).toContain(`Hi Pat, a review helps: ${LINK}`);
  expect(html).not.toContain('data-requests-send-off');
  const off = render({ read: { state: 'READY', view: view({ sendEnabled: false }) }, selected: [id(60)] });
  expect(off).toContain('data-requests-send-off');
  expect(off).toMatch(/<button[^>]*disabled=""[^>]*data-requests-send/);
  const noLink = render({ read: { state: 'READY', view: view({ settings: settings({ reviewLink: null }) }) }, selected: [id(60)] });
  expect(noLink).toContain('data-requests-no-link');
  expect(noLink).toMatch(/<button[^>]*disabled=""[^>]*data-requests-send/);
  expect(render({ selected: [id(60)] })).toContain('Ask 1 selected');
  expect(render({ selected: [id(60)] })).not.toMatch(/<button[^>]*disabled=""[^>]*data-requests-send/);
});

it('a student no channel reaches cannot be selected and says why', () => {
  const html = render({ read: { state: 'READY', view: view({ ready: [ready({ channel: null, recipientIsStudent: true, recipientName: 'Kid Synth' })] }) } });
  expect(html).toContain('data-requests-unreachable');
  expect(html).toMatch(/<input[^>]*disabled=""[^>]*data-requests-select/);
  expect(html).not.toContain('data-requests-preview');
});

it('the settings form follows the same rules as the server', () => {
  const good = draftOf(settings());
  expect(settingsValid(good)).toBe(true);
  expect(settingsValid({ ...good, reviewLink: '' })).toBe(true);
  expect(settingsInput({ ...good, reviewLink: '  ' }, 3)).toMatchObject({ reviewLink: null, expectedVersion: 3 });
  expect(settingsValid({ ...good, smsText: 'No link here' })).toBe(false);
  expect(settingsValid({ ...good, emailBody: 'Hi [Name] [Review link]' })).toBe(false);
  expect(settingsValid({ ...good, reviewLink: 'http://g.page/x' })).toBe(false);
  // 0740: only Google review or Maps links, and at most three of each placeholder.
  expect(settingsValid({ ...good, reviewLink: 'https://www.google.com/url?q=https://evil.example/' })).toBe(false);
  expect(settingsValid({ ...good, smsText: '[Review link] '.repeat(4).trim() })).toBe(false);
  expect(settingsValid({ ...good, reviewLink: 'https://www.google.com/maps/place/Dojo' })).toBe(true);
  expect(settingsValid({ ...good, emailSubject: 'See [Review link]' })).toBe(false);
  const bad = render({ draft: { ...good, smsText: 'No link here' } });
  expect(bad).toContain('data-requests-invalid');
  expect(bad).toMatch(/<button[^>]*disabled=""[^>]*data-requests-save/);
});

it('shows recent requests with delivery, outcomes, and read states', () => {
  const html = render({ read: { state: 'READY', view: view({ recent: [recent(), recent({ requestId: id(71), outcome: 'SKIPPED', reason: null, channel: null, delivery: null })] }) } });
  expect(html).toContain('Delivered');
  expect(html).toContain('Not asked (skipped');
  expect(render({ read: { state: 'DENIED' } })).toContain('It needs the social inbox permission');
  expect(render({ read: { state: 'LOADING' } })).toContain('Reading who is ready');
  const done = render({ outcome: { kind: 'DONE', action: 'send', message: 'done_sentSkipped', vars: { queued: '1', asked: '2', count: '1' }, warn: true } });
  expect(done).toContain('Queued 1 of 2. 1 could not be asked');
  expect(render({ outcome: { kind: 'UNKNOWN', action: 'send' }, canRetry: true })).toContain('Try again');
  expect(render({ outcome: { kind: 'NOT_ENABLED', action: 'send' } })).toContain('Nothing was sent');
});

it('has the same wording keys and placeholders in English, Korean and Spanish', () => {
  const keys = Object.keys(REQUESTS_LANGUAGES.en).sort();
  expect(Object.keys(REQUESTS_LANGUAGES.ko).sort()).toEqual(keys);
  expect(Object.keys(REQUESTS_LANGUAGES.es).sort()).toEqual(keys);
  const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const k of keys as (keyof typeof REQUESTS_LANGUAGES.en)[]) {
    expect(holes(REQUESTS_LANGUAGES.ko[k])).toEqual(holes(REQUESTS_LANGUAGES.en[k]));
    expect(holes(REQUESTS_LANGUAGES.es[k])).toEqual(holes(REQUESTS_LANGUAGES.en[k]));
  }
  expect(requestsText('ko', 'ask', { count: '2' })).toContain('2');
  expect(renderToStaticMarkup(<RequestsView {...props({ language: 'es' })} />)).toContain('Pedir reseñas');
});
