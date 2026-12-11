import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatEmbedSnippet } from '../src/components/chat-widget/chat-widget-settings';
import { chatWidgetCopy } from '../src/components/chat-widget/copy';
import { ChatWidgetError, loadChatWidget, saveChatWidget } from '../src/components/chat-widget/http';
import { EmbeddedChat, keepFace, reportChatState } from '../src/components/embed/embedded-chat';
import { SiteChat } from '../src/components/school-site/site-chat';
import { readChatWidgetFace, readPlaceChat, sendPlaceChat, startPlaceChat } from '../src/components/school-site/site-chat-client';

// 0781 / backlog #4 part B: a school's chat bubble on its own website through one line of code.

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const KEY = 'b'.repeat(48), T = 'A'.repeat(43);
const ORG = '00000000-0000-4000-8000-0000000000a1', SCHOOL = '00000000-0000-4000-8000-0000000000b2', IDEM = '00000000-0000-4000-8000-0000000000c3';
const reply = (status: number, body: unknown, type = 'application/json') => new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
const settings = (patch = {}) => ({ enabled: true, heading: 'Questions?', greeting: 'Hi!', publicKey: KEY, version: 2, live: true, canManage: true, ...patch });

type Api = {
  run: (doc: unknown, win: unknown) => void;
  chatFrameFor: (doc: unknown, script: unknown, origin: string) => FakeEl | null;
  chatStateFrom: (event: unknown, origin: string, frame: FakeEl) => string | null;
};
function loadEmbed(): Api { const module = { exports: {} as Api }; new Function('module', readFileSync('public/embed.js', 'utf8'))(module); return module.exports; }
class FakeEl {
  attrs: Record<string, string> = {}; style: Record<string, string> = {}; contentWindow = {}; src = ''; parentNode = null;
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string) { this.attrs[k] = v; } getAttribute(k: string) { return this.attrs[k] ?? null; }
}
function page(scripts: FakeEl[]) {
  const body = { added: [] as FakeEl[], appendChild(el: FakeEl) { this.added.push(el); } };
  const listeners: ((e: unknown) => void)[] = [];
  const doc = { body, createElement: (t: string) => new FakeEl(t), querySelectorAll: (sel: string) => scripts.filter(s => s.getAttribute(sel.includes('chat') ? 'data-hon-chat' : 'data-hon-form') !== null) };
  const win: Record<string, unknown> = { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listeners.push(fn); } };
  return { body, listeners, doc, win };
}
const chatScript = (key: string, src = 'https://app.myhonos.com/embed.js') => { const s = new FakeEl('script'); s.src = src; s.setAttribute('data-hon-chat', key); return s; };

describe('embed.js chat bubble', () => {
  const api = loadEmbed();
  it('adds one hidden corner frame for the first valid bubble tag, never two', () => {
    const p = page([chatScript('nope'), chatScript(KEY), chatScript(KEY)]);
    api.run(p.doc, p.win); api.run(p.doc, p.win);
    expect(p.body.added).toHaveLength(1);
    const frame = p.body.added[0]!;
    expect(frame.attrs.src).toBe(`https://app.myhonos.com/embed/chat/${KEY}`);
    expect(frame.attrs.referrerpolicy).toBe('no-referrer');
    expect(frame.style).toMatchObject({ position: 'fixed', right: '0', bottom: '0', display: 'none', width: '88px', height: '88px' });
    expect(p.listeners).toHaveLength(1);
  });
  it('a bubble tag on a non-https address does nothing', () => {
    const p = page([chatScript(KEY, 'http://evil.test/embed.js')]);
    api.run(p.doc, p.win);
    expect(p.body.added).toHaveLength(0);
  });
  it('the frame grows when open, shrinks when closed, hides when off, and listens only to its own frame from HON', () => {
    const p = page([chatScript(KEY)]);
    api.run(p.doc, p.win);
    const frame = p.body.added[0]!, listen = p.listeners[0]!;
    const msg = (over: Record<string, unknown>) => ({ origin: 'https://app.myhonos.com', source: frame.contentWindow, data: { type: 'hon-chat-size', state: 'closed' }, ...over });
    listen(msg({})); expect(frame.style).toMatchObject({ display: 'block', width: '88px', height: '88px' });
    listen(msg({ data: { type: 'hon-chat-size', state: 'open' } })); expect(frame.style).toMatchObject({ width: 'min(400px, 100vw)', height: 'min(700px, 100vh)' });
    listen(msg({ origin: 'https://evil.test', data: { type: 'hon-chat-size', state: 'off' } })); expect(frame.style.display).toBe('block');
    listen(msg({ source: {}, data: { type: 'hon-chat-size', state: 'off' } })); expect(frame.style.display).toBe('block');
    listen(msg({ data: { type: 'hon-chat-size', state: 'huge' } })); expect(frame.style.width).toBe('min(400px, 100vw)');
    listen(msg({ data: { type: 'hon-chat-size', state: 'off' } })); expect(frame.style.display).toBe('none');
  });
  it('a form tag and a bubble tag on one page each do their own thing', () => {
    const form = new FakeEl('script'); form.src = 'https://app.myhonos.com/embed.js'; form.setAttribute('data-hon-form', 'a'.repeat(48));
    const parent = { inserted: [] as FakeEl[], insertBefore(a: FakeEl) { this.inserted.push(a); } };
    (form as unknown as { parentNode: unknown }).parentNode = parent;
    const p = page([form, chatScript(KEY)]);
    api.run(p.doc, p.win);
    expect(parent.inserted).toHaveLength(1);
    expect(p.body.added).toHaveLength(1);
  });
});

describe('the bubble page inside the frame', () => {
  it('reports only a state word to the outside page', () => {
    const post = vi.fn();
    reportChatState('open', { postMessage: post });
    expect(post).toHaveBeenCalledWith({ type: 'hon-chat-size', state: 'open' }, '*');
    expect(() => reportChatState('off', null)).not.toThrow();
  });
  it('a re-read that says the bubble is off replaces the shown face; the same answer keeps it', () => {
    const on = { result: 'ok' as const, schoolName: 'Tiger Dojo', heading: 'Q?', greeting: 'Hi' };
    expect(keepFace(on, { ...on })).toBe(on);
    expect(keepFace(on, { result: 'unavailable' })).toEqual({ result: 'unavailable' });
    expect(keepFace(null, on)).toBe(on);
    expect(keepFace(on, null)).toBe(on);
    expect(keepFace(null, null)).toBeNull();
  });
  it('shows nothing until HON says the bubble is on', () => {
    expect(renderToStaticMarkup(<EmbeddedChat chatKey={KEY} />)).toBe('');
  });
  it('the bubble component speaks to the bubble address when given a code', () => {
    const html = renderToStaticMarkup(<SiteChat widget={KEY} schoolName="Tiger Dojo" heading="Questions?" greeting="Hi" />);
    expect(html).toContain('aria-label="Questions?"');
  });
  it('start, send and read go to /chat-widget/<code>; a bad code never leaves the page', async () => {
    const chat = { visitorName: 'Sam', messages: [] };
    const fetchMock = vi.fn(async (path: string) => (path.endsWith('/start') ? reply(201, { result: 'started', token: T, chat }) : reply(200, { result: 'ok', chat })));
    vi.stubGlobal('fetch', fetchMock);
    expect((await startPlaceChat({ widget: KEY }, { name: 'Sam', email: 'sam@example.invalid', message: 'Hi', clientMessageId: IDEM })).result).toBe('started');
    expect((await sendPlaceChat({ widget: KEY }, T, { message: 'Hi', clientMessageId: IDEM })).result).toBe('ok');
    expect((await readPlaceChat({ widget: KEY }, T)).result).toBe('ok');
    expect(fetchMock.mock.calls.map(c => c[0])).toEqual([`/api/v1/public/chat-widget/${KEY}/start`, `/api/v1/public/chat-widget/${KEY}/messages`, `/api/v1/public/chat-widget/${KEY}/messages`]);
    expect(await readPlaceChat({ widget: 'x' }, T)).toEqual({ result: 'invalid' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it('the face is read without cookies and checked; only a verified 404 says unavailable, anything else is no answer', async () => {
    const fetchMock = vi.fn(async () => reply(200, { result: 'ok', schoolName: 'Tiger Dojo', heading: 'Q?', greeting: 'Hi' }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await readChatWidgetFace(KEY)).toEqual({ result: 'ok', schoolName: 'Tiger Dojo', heading: 'Q?', greeting: 'Hi' });
    expect(fetchMock.mock.calls[0]).toEqual([`/api/v1/public/chat-widget/${KEY}/face`, expect.objectContaining({ credentials: 'omit', redirect: 'error' })]);
    fetchMock.mockImplementationOnce(async () => reply(404, { result: 'unavailable' }));
    expect(await readChatWidgetFace(KEY)).toEqual({ result: 'unavailable' });
    fetchMock.mockImplementationOnce(async () => reply(200, { result: 'ok', schoolName: 'Tiger Dojo', heading: 'Q?', greeting: 'Hi', extra: 1 }));
    expect(await readChatWidgetFace(KEY)).toBeNull();
    fetchMock.mockImplementationOnce(async () => reply(200, { result: 'unavailable' }));
    expect(await readChatWidgetFace(KEY)).toBeNull();
    fetchMock.mockImplementationOnce(async () => reply(502, { result: 'ok' }, 'text/html'));
    expect(await readChatWidgetFace(KEY)).toBeNull();
    fetchMock.mockImplementationOnce(async () => { throw new TypeError('offline'); });
    expect(await readChatWidgetFace(KEY)).toBeNull();
    expect(await readChatWidgetFace('nope')).toEqual({ result: 'invalid' });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});

describe('staff chat bubble settings', () => {
  it('gives one line to paste, and nothing without a code or for a bad address', () => {
    expect(chatEmbedSnippet('https://app.myhonos.com', KEY)).toBe(`<script src="https://app.myhonos.com/embed.js" data-hon-chat="${KEY}" async></script>`);
    expect(chatEmbedSnippet('https://app.myhonos.com', null)).toBeNull();
    expect(chatEmbedSnippet('javascript:x', KEY)).toBeNull();
  });
  it('reads same-origin with no key and saves with the human command and an idempotency key', async () => {
    const fetchMock = vi.fn(async (_: string, init?: RequestInit) => reply(200, { data: init?.method === 'POST' ? { record: settings({ version: 3 }), replayed: false } : settings() }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await loadChatWidget({ organizationId: ORG, schoolId: SCHOOL })).toEqual(settings());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/organizations/${ORG}/schools/${SCHOOL}/chat-widget`);
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin' });
    expect(init.headers).not.toHaveProperty('Idempotency-Key');
    const out = await saveChatWidget({ organizationId: ORG, schoolId: SCHOOL }, { enabled: true, heading: ' Questions? ', greeting: 'Hi!', newCode: false, expectedVersion: 2 }, IDEM);
    expect(out.record.version).toBe(3);
    const [, post] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(post.headers).toMatchObject({ 'X-HON-Human-Command': 'chat-widget', 'Idempotency-Key': IDEM });
    expect(JSON.parse(post.body as string)).toEqual({ enabled: true, heading: 'Questions?', greeting: 'Hi!', newCode: false, expectedVersion: 2 });
  });
  it('maps stale, invalid, denied and session answers; never sends a bad key or bad words', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const scope = { organizationId: ORG, schoolId: SCHOOL }, input = { enabled: true, heading: 'Q', greeting: 'Hi', newCode: false, expectedVersion: 1 };
    const kind = async (p: Promise<unknown>) => { try { await p; return 'none'; } catch (e) { return e instanceof ChatWidgetError ? e.kind : 'other'; } };
    fetchMock.mockResolvedValueOnce(reply(409, { code: 'CHAT_WIDGET_STALE' })); expect(await kind(saveChatWidget(scope, input, IDEM))).toBe('STALE');
    fetchMock.mockResolvedValueOnce(reply(400, { code: 'INVALID_CHAT_WIDGET' })); expect(await kind(saveChatWidget(scope, input, IDEM))).toBe('INVALID');
    fetchMock.mockResolvedValueOnce(reply(403, { code: 'CHAT_WIDGET_FORBIDDEN' })); expect(await kind(loadChatWidget(scope))).toBe('DENIED');
    fetchMock.mockResolvedValueOnce(reply(401, {})); expect(await kind(loadChatWidget(scope))).toBe('SESSION');
    fetchMock.mockResolvedValueOnce(reply(200, { data: { ...settings(), extra: true } })); expect(await kind(loadChatWidget(scope))).toBe('UNKNOWN');
    const calls = fetchMock.mock.calls.length;
    expect(await kind(saveChatWidget(scope, input, 'not-a-uuid'))).toBe('UNKNOWN');
    expect(await kind(saveChatWidget(scope, { ...input, heading: 'x'.repeat(81) }, IDEM))).toBe('INVALID');
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
  it('the Texts page carries the bubble settings, in three languages', () => {
    expect(readFileSync('src/components/conversations/staff-conversations.tsx', 'utf8')).toContain('<ChatWidgetSettingsPanel');
    for (const lang of ['en', 'ko', 'es'] as const) expect(chatWidgetCopy(lang).title.length).toBeGreaterThan(5);
    expect(chatWidgetCopy('ko').title).not.toBe(chatWidgetCopy('en').title);
  });
  it('the bubble page is in the route manifest and may be framed (it is under /embed/)', () => {
    const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
    expect(manifest.routes.some((r) => r.path === '/embed/chat/:key')).toBe(true);
  });
});
