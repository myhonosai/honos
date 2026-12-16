import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FormEmbedCodeView, formEmbedSnippet } from '../src/components/embed/form-embed-code';
import { embedHeight } from '../src/components/embed/embedded-lead-form';
import { shareCalendarLinks } from '@hon/contracts';

// Backlog #4 part A: a published lead form on a school's own website through one line of code.

type Api = {
  run: (doc: unknown, win: unknown) => void; originOf: (src: string) => string | null;
  frameFor: (doc: unknown, script: unknown, origin: string) => FakeEl | null;
  heightFrom: (event: unknown, origin: string, frames: FakeEl[]) => { frame: FakeEl; height: number } | null;
};
function loadEmbed(): Api {
  const module = { exports: {} as Api };
  new Function('module', readFileSync('public/embed.js', 'utf8'))(module);
  return module.exports;
}
class FakeEl {
  attrs: Record<string, string> = {}; style: Record<string, string> = {}; contentWindow = {}; parentNode: { inserted: [FakeEl, unknown][]; insertBefore: (a: FakeEl, b: unknown) => void } | null = null;
  nextSibling = null; src = '';
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string) { this.attrs[k] = v; } getAttribute(k: string) { return this.attrs[k] ?? null; }
}
const FORM = 'a'.repeat(48);
function page(scripts: FakeEl[]) {
  const parent = { inserted: [] as [FakeEl, unknown][], insertBefore(a: FakeEl, b: unknown) { this.inserted.push([a, b]); } };
  for (const s of scripts) s.parentNode = parent;
  const listeners: ((e: unknown) => void)[] = [];
  const doc = { createElement: (t: string) => new FakeEl(t), querySelectorAll: () => scripts };
  const win: Record<string, unknown> = { addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'message') listeners.push(fn); } };
  return { parent, listeners, doc, win };
}
const script = (src: string, form: string | null) => { const s = new FakeEl('script'); s.src = src; if (form !== null) s.setAttribute('data-hon-form', form); return s; };

describe('embed.js', () => {
  const api = loadEmbed();
  it('takes HON\'s address from its own src: https, or http only on localhost', () => {
    expect(api.originOf('https://app.myhonos.com/embed.js')).toBe('https://app.myhonos.com');
    expect(api.originOf('http://localhost:3000/embed.js')).toBe('http://localhost:3000');
    expect(api.originOf('http://evil.test/embed.js')).toBeNull();
    expect(api.originOf('javascript:alert(1)')).toBeNull();
    expect(api.originOf('not a url')).toBeNull();
  });
  it('puts one frame right after each valid script tag, once', () => {
    const good = script('https://app.myhonos.com/embed.js', FORM), bad = script('https://app.myhonos.com/embed.js', 'x"><script>'), none = script('https://app.myhonos.com/embed.js', null);
    const p = page([good, bad, none]);
    api.run(p.doc, p.win); api.run(p.doc, p.win);
    expect(p.parent.inserted).toHaveLength(1);
    const frame = p.parent.inserted[0]![0];
    expect(frame.tag).toBe('iframe');
    expect(frame.attrs.src).toBe(`https://app.myhonos.com/embed/form/${FORM}`);
    expect(frame.attrs.referrerpolicy).toBe('no-referrer');
    expect(frame.style.width).toBe('100%');
    expect(p.listeners).toHaveLength(1);
  });
  it('resizes only its own frame, only from HON\'s address, only within range', () => {
    const s = script('https://app.myhonos.com/embed.js', FORM), p = page([s]);
    api.run(p.doc, p.win);
    const frame = p.parent.inserted[0]![0], listen = p.listeners[0]!;
    const msg = (over: Record<string, unknown>) => ({ origin: 'https://app.myhonos.com', source: frame.contentWindow, data: { type: 'hon-embed-height', height: 900 }, ...over });
    listen(msg({})); expect(frame.style.height).toBe('900px');
    listen(msg({ origin: 'https://evil.test', data: { type: 'hon-embed-height', height: 300 } })); expect(frame.style.height).toBe('900px');
    listen(msg({ source: {}, data: { type: 'hon-embed-height', height: 300 } })); expect(frame.style.height).toBe('900px');
    for (const height of [10, 99999, 500.5, '500', null]) { listen(msg({ data: { type: 'hon-embed-height', height } })); expect(frame.style.height).toBe('900px'); }
    listen(msg({ data: { type: 'other', height: 300 } })); expect(frame.style.height).toBe('900px');
  });
});

describe('embedded form and the staff code box', () => {
  it('reports a whole height inside what embed.js accepts', () => {
    expect(embedHeight(812.2)).toBe(813);
    expect(embedHeight(5)).toBe(200);
    expect(embedHeight(1e9)).toBe(4000);
    expect(embedHeight(Number.NaN)).toBe(200);
  });
  it('gives one line to paste and a plain link, and nothing for a bad id or address', () => {
    expect(formEmbedSnippet('https://app.myhonos.com', FORM)).toBe(`<script src="https://app.myhonos.com/embed.js" data-hon-form="${FORM}" async></script>`);
    expect(formEmbedSnippet('https://app.myhonos.com', 'nope')).toBeNull();
    expect(formEmbedSnippet('javascript:x', FORM)).toBeNull();
    const html = renderToStaticMarkup(<FormEmbedCodeView origin="https://app.myhonos.com" publicId={FORM} copied="code" onCopy={() => {}}/>);
    expect(html).toContain('Put this form on your website');
    expect(html).toContain('&lt;script src=&quot;https://app.myhonos.com/embed.js&quot;');
    expect(html).toContain(`https://app.myhonos.com/forms/${FORM}`);
    expect(html).toContain('Copied.');
    expect(renderToStaticMarkup(<FormEmbedCodeView origin="https://app.myhonos.com" publicId="bad" copied={null} onCopy={() => {}}/>)).toBe('');
  });
  it('only /embed/* and the class calendar embed (/calendars/*) may be framed by other sites; everything else only by HON', async () => {
    const { nextConfig, EMBED_FRAME_HEADERS, SAME_ORIGIN_FRAME_HEADERS, NOT_EMBED_SOURCE } = await import('../next.config');
    const rules = await nextConfig.headers!();
    expect(rules[0]).toEqual({ source: NOT_EMBED_SOURCE, headers: SAME_ORIGIN_FRAME_HEADERS });
    expect(rules[1]).toEqual({ source: '/embed/:path*', headers: EMBED_FRAME_HEADERS });
    expect(rules[2]).toEqual({ source: '/calendars/:path*', headers: EMBED_FRAME_HEADERS });
    // Exactly these may be framed by other sites; pinned so a new page is never frameable by accident.
    expect(rules.filter(r => r.headers === EMBED_FRAME_HEADERS).map(r => r.source)).toEqual(['/embed/:path*', '/calendars/:path*']);
    const notEmbed = new RegExp(`^${NOT_EMBED_SOURCE}$`);
    for (const path of ['/staff/texts', '/forms/abc', '/', '/embedded', '/calendarsx', '/sites/x', '/book/t/abc', '/staff/calendar']) expect(notEmbed.test(path)).toBe(true);
    for (const path of ['/embed/form/abc', '/embed/chat/abc', '/calendars/abc']) expect(notEmbed.test(path)).toBe(false);
    expect(SAME_ORIGIN_FRAME_HEADERS).toContainEqual({ key: 'X-Frame-Options', value: 'SAMEORIGIN' });
  });
  it('the class calendar embed code Calendar settings hands out points at a frameable path', async () => {
    const { NOT_EMBED_SOURCE } = await import('../next.config');
    const { embed } = shareCalendarLinks('https://app.myhonos.com', 'a'.repeat(48));
    const src = /src="https:\/\/app\.myhonos\.com([^"]+)"/.exec(embed)?.[1] ?? '';
    expect(src.startsWith('/calendars/')).toBe(true);
    expect(new RegExp(`^${NOT_EMBED_SOURCE}$`).test(src)).toBe(false);
  });
  it('the embed page is in the route manifest', () => {
    const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
    expect(manifest.routes.some((r) => r.path === '/embed/form/:publicId')).toBe(true);
  });
});
