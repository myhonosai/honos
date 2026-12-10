import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DESIGN_TV_COMMAND, DESIGN_TV_REFRESH_SECONDS } from '@hon/contracts';
import { TvError, designTvApi, readTvPhoto, readTvShow, tvLinkUrl } from '../src/components/design-editor/tv-http';
import { TV_COPY, TV_SECONDS, tvErrorKey, tvText } from '../src/components/design-editor/tv';
import { TvShowPage, fitSlide, nextSlide } from '../src/components/design-editor/tv-show';
import { DESIGNS_API } from '../src/components/design-editor/designs';
import { HQ_DESIGNS_API } from '../src/components/hq-creative/hq-designs';

const scope = { organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222' };
const design = '33333333-3333-4333-8333-333333333333', linkId = '44444444-4444-4444-8444-444444444444', photo = '55555555-5555-4555-8555-555555555555';
const TOKEN = 'Ab_-'.repeat(10) + 'xyz';
const base = `/api/v1/organizations/${scope.organizationId}/schools/${scope.schoolId}/creative-studio/designs/${design}/tv`;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const link = (o = {}) => ({ linkId, token: TOKEN, secondsPerSlide: 10, createdAt: '2026-12-10T05:00:00.000Z', ...o });
const slide = { background: '#0B1F3A', elements: [] };
const show = (o = {}) => ({ schoolName: 'Ideal Martial Arts', name: 'Lobby loop', version: 2, secondsPerSlide: 8, document: { v: 1, pages: [slide, slide] }, ...o });
afterEach(() => vi.unstubAllGlobals());

describe('0779 lobby TV link', () => {
  it('reads the link and sends each command same-origin with the TV command name and a key', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (init.method === 'POST') return reply({ data: { designId: design, link: link({ secondsPerSlide: 15 }) }, meta: { replayed: false } });
      return reply({ data: { designId: design, link: null } });
    }));
    expect(await designTvApi.read(scope, design)).toEqual({ designId: design, link: null });
    expect(calls[0]!.url).toBe(base);
    expect(calls[0]!.init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
    const made = await designTvApi.set(scope, { designId: design, action: 'NEW', secondsPerSlide: 15 }, 'key-1');
    expect(made).toEqual({ state: { designId: design, link: link({ secondsPerSlide: 15 }) }, replayed: false });
    const headers = calls[1]!.init.headers as Record<string, string>;
    expect([headers['X-HON-Human-Command'], headers['Idempotency-Key']]).toEqual([DESIGN_TV_COMMAND, 'key-1']);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ action: 'NEW', secondsPerSlide: 15 });
  });

  it('never treats a mismatched answer or a refusal as success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({ data: { designId: design, link: link() }, meta: { replayed: false } })));
    await expect(designTvApi.set(scope, { designId: design, action: 'OFF', secondsPerSlide: null }, 'k')).rejects.toMatchObject({ code: 'UNKNOWN' });
    vi.stubGlobal('fetch', vi.fn(async () => reply({ code: 'DESIGN_TV_NOT_A_DECK' }, 409)));
    const error = await designTvApi.set(scope, { designId: design, action: 'NEW', secondsPerSlide: 10 }, 'k').catch(e => e);
    expect(error).toBeInstanceOf(TvError);
    expect([tvErrorKey(error), tvErrorKey(new TvError('X', 403)), tvErrorKey(new TvError('VALIDATION_FAILED', 400)), tvErrorKey(new TvError('NETWORK', 0))])
      .toEqual(['archived', 'denied', 'failed', 'unknown']);
    await expect(designTvApi.set(scope, { designId: design, action: 'NEW', secondsPerSlide: 3 }, 'k')).rejects.toMatchObject({ code: 'UNKNOWN' });
  });

  it('the public read sends only the token, with no cookie, and tells a gone link from a failed one', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    let answer: Response = reply({ data: show() });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return answer; }));
    expect(await readTvShow(TOKEN)).toEqual({ state: 'READY', show: show() });
    expect(calls[0]!.url).toBe(`/api/v1/public/design-tv/${TOKEN}`);
    expect(calls[0]!.init).toMatchObject({ credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
    answer = reply({ result: 'INVALID' }, 404); expect(await readTvShow(TOKEN)).toEqual({ state: 'GONE' });
    answer = reply({ result: 'UNAVAILABLE' }, 503); expect(await readTvShow(TOKEN)).toEqual({ state: 'UNAVAILABLE' });
    answer = reply({ data: show({ secondsPerSlide: 2 }) }); expect(await readTvShow(TOKEN)).toEqual({ state: 'UNAVAILABLE' });
    answer = reply({ data: show(), extra: 1 }); expect(await readTvShow(TOKEN)).toEqual({ state: 'UNAVAILABLE' });
    expect(await readTvShow('short')).toEqual({ state: 'GONE' });
    answer = reply({ data: { mediaType: 'image/png', data: 'iVBORw0KGgo=' } });
    expect(await readTvPhoto(TOKEN, photo)).toEqual({ mediaType: 'image/png', data: 'iVBORw0KGgo=' });
    expect(calls[calls.length - 1]!.url).toBe(`/api/v1/public/design-tv/${TOKEN}/photos/${photo}`);
    expect(calls.length).toBe(6); // the malformed token never left the browser
  });

  it('the TV loops, fits the slide without cropping and asks again every two minutes', () => {
    expect([nextSlide(0, 3), nextSlide(2, 3), nextSlide(0, 1), nextSlide(0, 0)]).toEqual([1, 0, 0, 0]);
    expect(fitSlide(1920, 1080)).toBe(1);
    expect(fitSlide(1280, 1024)).toBeCloseTo(1280 / 1920);
    expect(fitSlide(3840, 1080)).toBe(1);
    expect(DESIGN_TV_REFRESH_SECONDS).toBe(120);
    expect(TV_SECONDS[0]).toBe(5); expect(TV_SECONDS[TV_SECONDS.length - 1]).toBe(60);
    expect(tvLinkUrl('https://app.myhonos.com/', TOKEN)).toBe(`https://app.myhonos.com/tv/${TOKEN}`);
    expect(() => tvLinkUrl('https://app.myhonos.com', 'nope')).toThrow(TvError);
    expect(renderToStaticMarkup(<TvShowPage token={TOKEN} />)).toContain('Loading');
  });

  it('is offered to schools only, has words in every language, and its page is public, no-referrer and not indexed', () => {
    expect(DESIGNS_API.tv).toBe(designTvApi);
    expect((HQ_DESIGNS_API as { tv?: unknown }).tv).toBeUndefined();
    for (const table of [TV_COPY.ko, TV_COPY.es]) expect(Object.keys(table).sort()).toEqual(Object.keys(TV_COPY.en).sort());
    expect(tvText('ko-KR', 'make')).toBe(TV_COPY.ko.make);
    expect(tvText('en', 'private')).toMatch(/private details/);
    const page = readFileSync('src/app/tv/[token]/page.tsx', 'utf8');
    expect(page).toContain("referrer: 'no-referrer'"); expect(page).toContain('index: false');
    const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
    expect(manifest.routes.some(r => r.path === '/tv/:token')).toBe(true);
  });
});
