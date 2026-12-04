import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { validateWebsiteDocument, type WebsiteDocument } from '@hon/contracts';
vi.mock('server-only', () => ({}));
import { SiteView, siteChatSection } from '../src/components/school-site/site-view';
import { SiteChat } from '../src/components/school-site/site-chat';
import { chatTokenStore, readSiteChat, sendSiteChat, startSiteChat } from '../src/components/school-site/site-chat-client';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const palette = { primary: '#1f3a8a', accent: '#f59e0b', background: '#ffffff', surface: '#f3f4f6', text: '#111827' };
const doc = (chat: boolean): WebsiteDocument => validateWebsiteDocument({ schemaVersion: 1, theme: { template: 'FAMILY_FRIENDLY', font: 'FRIENDLY', logoUrl: '', palette }, pages: [
  { slug: 'home', kind: 'HOME', title: 'Home', inNav: true, seo: { title: 'Tiger Dojo', description: '' }, campaignId: null, sections: [
    { id: 'hero', type: 'HERO', props: { heading: 'Tiger Dojo', subheading: '', ctaLabel: '', ctaHref: '', imageUrl: '', layout: 'CENTER' } }] },
  { slug: 'contact', kind: 'CUSTOM', title: 'Contact', inNav: true, seo: { title: '', description: '' }, campaignId: null, sections: chat
    ? [{ id: 'chat', type: 'CHAT', props: { heading: 'Ask Sensei', body: 'Hi! How can we help?' } }]
    : [{ id: 'text', type: 'TEXT', props: { heading: 'Visit', body: 'Come by.' } }] }] });
const view = (d: WebsiteDocument, mode: 'public' | 'preview' | 'demo', page = 'home') =>
  renderToStaticMarkup(<SiteView schoolName="Tiger Dojo" document={d} pageSlug={page} base="/sites/tiger-dojo" mode={mode} />);
const T = 'A'.repeat(43);
const chatView = { visitorName: 'Sam', messages: [{ id: '00000000-0000-4000-8000-000000000001', from: 'SCHOOL', body: 'Yes, Saturdays at 10.', at: '2026-12-03T05:00:00.000Z' }] };
const reply = (status: number, body: unknown, type = 'application/json') => new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });

it('a Chat section anywhere on the published site puts the bubble on every public page, outside the site container', () => {
  for (const page of ['home', 'contact']) {
    const html = view(doc(true), 'public', page);
    expect(html).toContain('data-site-chat="true"');
    expect(html).toContain('aria-label="Ask Sensei"');
    expect(html).toContain('aria-expanded="false"');
    // The bubble is not inside the container-query element (which would trap position: fixed).
    expect(html.indexOf('data-site-chat')).toBeGreaterThan(html.lastIndexOf('</footer>'));
  }
  expect(siteChatSection(doc(true))?.props.body).toBe('Hi! How can we help?');
  expect(siteChatSection(doc(false))).toBeNull();
  expect(view(doc(false), 'public')).not.toContain('data-site-chat');
  expect(view(doc(true), 'preview', 'contact')).not.toContain('data-site-chat');
  expect(view(doc(true), 'preview', 'contact')).toContain('Website chat is on');
  expect(view(doc(true), 'demo')).not.toContain('data-site-chat');
});

it('the closed bubble says the heading, falls back to "Chat with us" and holds no form until opened', () => {
  const html = renderToStaticMarkup(<SiteChat slug="tiger-dojo" schoolName="Tiger Dojo" heading=" " greeting="" />);
  expect(html).toContain('aria-label="Chat with us"');
  expect(html).not.toContain('<form');
});

it('start posts the visitor details same-origin without cookies and returns the verified answer', async () => {
  const fetchMock = vi.fn(async () => reply(201, { result: 'started', token: T, chat: chatView }));
  vi.stubGlobal('fetch', fetchMock);
  const out = await startSiteChat('tiger-dojo', { name: 'Sam', email: 'sam@example.invalid', message: 'Hi', clientMessageId: '00000000-0000-4000-8000-000000000002', website: '' });
  expect(out).toEqual({ result: 'started', token: T, chat: chatView });
  const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe('/api/v1/public/site-chat/tiger-dojo/start');
  expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store' });
});

it('send and read carry the token header; wrong statuses, shapes and types are "unavailable"; bad tokens never leave the page', async () => {
  const fetchMock = vi.fn(async () => reply(200, { result: 'ok', chat: chatView }));
  vi.stubGlobal('fetch', fetchMock);
  expect((await readSiteChat('tiger-dojo', T)).result).toBe('ok');
  expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toEqual({ 'X-Hon-Chat-Token': T });
  expect((await sendSiteChat('tiger-dojo', T, { message: 'Hi', clientMessageId: '00000000-0000-4000-8000-000000000003' })).result).toBe('ok');
  fetchMock.mockImplementationOnce(async () => reply(201, { result: 'ok', chat: chatView }));
  expect(await readSiteChat('tiger-dojo', T)).toEqual({ result: 'unavailable' });
  fetchMock.mockImplementationOnce(async () => reply(200, { result: 'ok', chat: { ...chatView, staffName: 'Coach' } }));
  expect(await readSiteChat('tiger-dojo', T)).toEqual({ result: 'unavailable' });
  fetchMock.mockImplementationOnce(async () => reply(200, { result: 'ok', chat: chatView }, 'text/html'));
  expect(await readSiteChat('tiger-dojo', T)).toEqual({ result: 'unavailable' });
  fetchMock.mockImplementationOnce(async () => reply(410, { result: 'gone' }));
  expect(await readSiteChat('tiger-dojo', T)).toEqual({ result: 'gone' });
  fetchMock.mockImplementationOnce(async () => { throw new Error('offline'); });
  expect(await readSiteChat('tiger-dojo', T)).toEqual({ result: 'unavailable' });
  const calls = fetchMock.mock.calls.length;
  expect(await readSiteChat('tiger-dojo', 'short')).toEqual({ result: 'invalid' });
  expect(await sendSiteChat('Tiger Dojo', T, { message: 'x', clientMessageId: '00000000-0000-4000-8000-000000000004' })).toEqual({ result: 'invalid' });
  expect(fetchMock.mock.calls.length).toBe(calls);
});

it('the token store keeps one valid token per site and survives blocked storage', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('window', { localStorage: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) } });
  chatTokenStore.set('tiger-dojo', T);
  expect(chatTokenStore.get('tiger-dojo')).toBe(T);
  expect(chatTokenStore.get('other-dojo')).toBeNull();
  data.set('hon-site-chat:bad-dojo', 'not a token');
  expect(chatTokenStore.get('bad-dojo')).toBeNull();
  chatTokenStore.clear('tiger-dojo');
  expect(chatTokenStore.get('tiger-dojo')).toBeNull();
  vi.stubGlobal('window', { get localStorage(): Storage { throw new Error('blocked'); } });
  expect(chatTokenStore.get('tiger-dojo')).toBeNull();
  expect(() => chatTokenStore.set('tiger-dojo', T)).not.toThrow();
});
