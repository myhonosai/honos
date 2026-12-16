import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CardLinkError, cardLinkApi, cardLinkErrorFor, cardLinkUrl, cardReturnFrom, keepCardLinkForRetry, newCardLinkToken, publicCardLinkApi } from '../src/components/card-link/http';
import { CardLinkPanelView, type CardLinkPanelViewProps } from '../src/components/card-link/send-panel';
import { CardPageView, type CardPageViewProps } from '../src/components/card-link/family-page';
import { id } from './account-status-fixtures';

// 0788: staff send a card-update link from a payer's saved payment methods; the family saves a card at /card/<token>.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const org = id(1), school = id(2), payer = id(10), person = id(11), link = id(50), msg = id(60), key = id(77), setup = id(80);
const scope = { organizationId: org, schoolId: school };
const TOKEN = 'A'.repeat(42) + 'B';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as CardLinkError; } throw new Error('expected a failure'); };
const AT = '2026-12-15T08:00:00.000Z', LATER = '2026-12-29T08:00:00.000Z';
const summary = { linkId: link, billingAccountId: payer, recipientPersonId: person, state: 'OPEN', opened: false, createdAt: AT, expiresAt: LATER, closedAt: null, version: 1 };
const links = { billingAccountId: payer, available: true, links: [summary] };
const base = `/api/v1/organizations/${org}/schools/${school}/payments/payers/${payer}/card-links`;

it('reads with a plain same-origin GET and refuses an answer that is not exactly the read', async () => {
  const f = stub(json({ data: links, meta: {} }));
  expect((await cardLinkApi.read(scope, payer, signal(), () => true)).links).toHaveLength(1);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(base);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
  expect(Object.keys(init.headers as object).some(k => /^x-hon|idempotency/i.test(k))).toBe(false);
  stub(json({ data: { ...links, extra: 1 }, meta: {} }));
  expect((await fails(cardLinkApi.read(scope, payer, signal(), () => true))).kind).toBe('UNKNOWN');
  stub(json({ data: { ...links, links: [summary, { ...summary, linkId: id(51) }] }, meta: {} }));
  expect((await fails(cardLinkApi.read(scope, payer, signal(), () => true))).kind).toBe('UNKNOWN');
  stub(json({ code: 'SCHOOL_PAY_READ_FORBIDDEN' }, 403));
  expect((await fails(cardLinkApi.read(scope, payer, signal(), () => true))).kind).toBe('DENIED');
});

it('sends one closed body with the send command and key, and checks the receipt answers the channels asked', async () => {
  const request = cardLinkApi.prepare(scope, payer, ['SMS'], TOKEN, key);
  expect(request.input).toEqual({ channels: ['SMS'], token: TOKEN, confirmation: 'I_CONFIRM_SEND_CARD_LINK' });
  const receipt = { link: summary, replacedLinkId: null, deliveries: [{ channel: 'SMS', outcome: 'QUEUED', messageId: msg }] };
  const f = stub(json({ data: receipt, meta: { replayed: false } }));
  expect((await cardLinkApi.send(request, signal(), () => true)).deliveries[0]!.outcome).toBe('QUEUED');
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(base); expect(init.method).toBe('POST');
  expect(init.headers).toMatchObject({ 'X-HON-Human-Command': 'school_pay.card_link.send', 'Idempotency-Key': key });
  expect(JSON.parse(init.body as string)).toEqual(request.input);
  stub(json({ data: { ...receipt, deliveries: [] }, meta: {} }));
  expect((await fails(cardLinkApi.send(request, signal(), () => true))).kind).toBe('UNKNOWN');
  stub(json({ data: { ...receipt, deliveries: [{ channel: 'SMS', outcome: 'QUEUED', messageId: null }] }, meta: {} }));
  expect((await fails(cardLinkApi.send(request, signal(), () => true))).kind).toBe('UNKNOWN');
  // Copy only: no channel at all is a valid send.
  expect(cardLinkApi.prepare(scope, payer, [], TOKEN, key).input.channels).toEqual([]);
  expect(() => cardLinkApi.prepare(scope, payer, ['SMS', 'SMS'], TOKEN, key)).toThrow(CardLinkError);
  expect(() => cardLinkApi.prepare(scope, payer, ['SMS'], 'short', key)).toThrow(CardLinkError);
});

it('maps refusals to fixed kinds; only an unknown outcome is kept for Try again', () => {
  expect(cardLinkErrorFor(422, 'SCHOOL_PAY_METHODS_UNAVAILABLE').kind).toBe('NO_PROCESSOR');
  expect(cardLinkErrorFor(429, 'SCHOOL_PAY_CARD_LINK_RATE_LIMITED').kind).toBe('RATE');
  expect(cardLinkErrorFor(503, 'HUMAN_UI_ORIGIN_NOT_CONFIGURED').kind).toBe('ORIGIN');
  expect(cardLinkErrorFor(500, null).kind).toBe('UNKNOWN');
  expect(keepCardLinkForRetry(new CardLinkError('UNKNOWN'))).toBe(true);
  expect(keepCardLinkForRetry(new CardLinkError('DENIED'))).toBe(false);
  expect(newCardLinkToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(cardLinkUrl('https://app.example.test/', TOKEN)).toBe(`https://app.example.test/card/${TOKEN}`);
});

it('the public calls carry no cookie or command header, and anything but the server\'s closed words is unavailable', async () => {
  const open = { state: 'OPEN', schoolName: 'Ideal Martial Arts', payerGivenName: 'Hana', expiresAt: LATER, available: true,
    currentMethod: { kind: 'CARD', brand: 'VISA', last4: '4242', expMonth: 1, expYear: 2027 } };
  const f = stub(json({ data: open }));
  expect(await publicCardLinkApi.read(TOKEN, signal())).toMatchObject({ state: 'OPEN', payerGivenName: 'Hana' });
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/public/card-links/${TOKEN}`); expect(init.credentials).toBe('omit');
  expect(Object.keys(init.headers as object).some(k => /^x-hon|idempotency/i.test(k))).toBe(false);
  stub(json({ result: 'GONE' }, 404)); expect(await publicCardLinkApi.read(TOKEN, signal())).toBe('GONE');
  expect(await publicCardLinkApi.read('bad', signal())).toBe('GONE');
  const s = stub(json({ result: 'STARTED', setupUrl: 'https://checkout.stripe.com/c/pay/x' }));
  expect(await publicCardLinkApi.start(TOKEN, signal())).toEqual({ result: 'STARTED', setupUrl: 'https://checkout.stripe.com/c/pay/x' });
  expect(JSON.parse((s.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ consentTextVersion: 'card-link-v1' });
  stub(json({ result: 'STARTED', setupUrl: 'javascript:alert(1)' })); expect(await publicCardLinkApi.start(TOKEN, signal())).toEqual({ result: 'UNAVAILABLE' });
  stub(json({ result: 'LIMIT' }, 429)); expect(await publicCardLinkApi.start(TOKEN, signal())).toEqual({ result: 'LIMIT' });
  const fin = stub(json({ result: 'SAVED' }, 201));
  expect(await publicCardLinkApi.finish(TOKEN, setup, 's'.repeat(43), signal())).toBe('SAVED');
  expect((fin.mock.calls[0] as unknown as [string, RequestInit])[0]).toBe(`/api/v1/public/card-links/${TOKEN}/finish`);
  stub(json({ result: 'SOMETHING' }, 500)); expect(await publicCardLinkApi.finish(TOKEN, setup, 's'.repeat(43), signal())).toBe('UNAVAILABLE');
  expect(await publicCardLinkApi.finish(TOKEN, 'x', 's'.repeat(43), signal())).toBe('INVALID');
  expect(cardReturnFrom(`?setup=${setup}&state=${'s'.repeat(43)}`)).toEqual({ setupId: setup, setupState: 's'.repeat(43) });
  expect(cardReturnFrom('?setup=x&state=y')).toBeNull();
});

const panel = (patch: Partial<CardLinkPanelViewProps> = {}) => renderToStaticMarkup(<CardLinkPanelView payerName="Park Family"
  read={{ state: 'READY', read: links as never }} channels={['SMS', 'EMAIL']} outcome={null} canRetry={false} copied={false} {...patch}/>);

it('the staff panel says nothing is charged, shows the waiting link, and shows the made link once to copy', () => {
  const html = panel();
  expect(html).toContain('Nothing is charged'); expect(html).toContain('data-kind="LATEST_OPEN"'); expect(html).toContain('Make link and send');
  expect(panel({ channels: [] })).toContain('Make link to copy');
  expect(panel({ read: { state: 'READY', read: { ...links, available: false } as never } })).toContain('data-kind="NO_PROCESSOR"');
  const sent = panel({ outcome: { kind: 'SENT', url: `https://app.example.test/card/${TOKEN}`,
    result: { link: summary as never, replacedLinkId: null, deliveries: [{ channel: 'EMAIL', outcome: 'NO_CONSENT', messageId: null }] } } });
  expect(sent).toContain(`/card/${TOKEN}`); expect(sent).toContain('not sent (they have not agreed to this)');
  const unknown = panel({ outcome: { kind: 'UNKNOWN' }, canRetry: true });
  expect(unknown).toContain('Try again'); expect(unknown).toContain('never made twice');
});

const page = (patch: Partial<CardPageViewProps>) => renderToStaticMarkup(<CardPageView state={{ kind: 'LOADING' }} agreed={false} busy={false} notice={null} {...patch}/>);

it('the family page shows the card on file, needs agreement before the processor page, and handles closed links', () => {
  const open = { state: 'OPEN' as const, schoolName: 'Ideal Martial Arts', payerGivenName: 'Hana', expiresAt: LATER, available: true,
    currentMethod: { kind: 'CARD' as const, brand: 'VISA', last4: '4242', expMonth: 1, expYear: 2027 } };
  const html = page({ state: { kind: 'READ', read: open } });
  expect(html).toContain('Visa ending 4242'); expect(html).toContain('Nothing is charged now');
  expect(html).toMatch(/data-testid="card-link-start"[^>]*disabled|disabled[^>]*data-testid="card-link-start"/);
  expect(page({ state: { kind: 'READ', read: open }, agreed: true })).not.toMatch(/data-testid="card-link-start"[^>]*disabled|disabled[^>]*data-testid="card-link-start"/);
  expect(page({ state: { kind: 'READ', read: { state: 'USED', schoolName: 'Ideal Martial Arts' } } })).toContain('data-kind="USED"');
  expect(page({ state: { kind: 'READ', read: { state: 'EXPIRED', schoolName: 'Ideal Martial Arts' } } })).toContain('no longer active');
  expect(page({ state: { kind: 'READ', read: { ...open, available: false } } })).toContain('data-kind="NOT_AVAILABLE"');
  expect(page({ state: { kind: 'READ', read: 'GONE' } })).toContain('not valid');
  expect(page({ state: { kind: 'SAVED' } })).toContain('Your card is saved');
  expect(page({ state: { kind: 'READ', read: open }, notice: 'INCOMPLETE' })).toContain('not saved yet');
});

it('the card page is listed in the route manifest, never cached or indexed, and the saved methods page offers the panel', () => {
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  expect(manifest.routes.filter(r => r.path === '/card/:token')).toHaveLength(1);
  const source = readFileSync('src/app/card/[token]/page.tsx', 'utf8');
  expect(source).toContain("robots: { index: false, follow: false }"); expect(source).toContain("referrer: 'no-referrer'");
  expect(readFileSync('src/components/saved-methods/saved-methods.tsx', 'utf8')).toContain('<CardLinkPanel');
});
