import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CANVA_COMMANDS } from '@hon/contracts';
import { CANVA_RETURN_KEY, CanvaError, PPTX_TYPE, canvaApi, readCanvaReturn } from '../src/components/design-editor/canva-http';
import { CANVA_COPY, canvaErrorKey, canvaText, openBlankTab } from '../src/components/design-editor/canva';
import { DESIGNS_API } from '../src/components/design-editor/designs';

const scope = { organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222' };
const design = '33333333-3333-4333-8333-333333333333', link = '44444444-4444-4444-8444-444444444444';
const base = `/api/v1/organizations/${scope.organizationId}/schools/${scope.schoolId}/creative-studio/canva`;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const linkView = { linkId: link, canvaDesignId: 'DAF123', editUrl: 'https://www.canva.com/design/DAF123/edit', designVersion: 4, sentAt: '2030-01-01T00:00:00.000Z', lastExportAt: null };
afterEach(() => vi.unstubAllGlobals());

describe('Open in Canva in the school design editor (C1b)', () => {
  it('reads the status and sends commands same-origin with their own command names', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/connect/start')) return reply({ data: { authorizeUrl: 'https://www.canva.com/api/oauth/authorize?client_id=x', expiresAt: '2030-01-01T00:00:00.000Z' } });
      if (url.endsWith('/send')) return reply({ data: linkView });
      if (url.endsWith('/export')) return reply({ data: { linkId: link, format: 'pdf', urls: ['https://export-download.canva.com/a/1.pdf'] } });
      if (url.includes('?designId=')) return reply({ data: { available: true, connection: null, links: [] } });
      return reply({ data: { status: 'DISCONNECTED' } });
    }));
    expect(await canvaApi.status(scope, design)).toEqual({ available: true, connection: null, links: [] });
    expect(calls[0]!.url).toBe(`${base}?designId=${design}`); expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.init).toMatchObject({ credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
    await canvaApi.start(scope);
    expect((calls[1]!.init.headers as Record<string, string>)['X-HON-Human-Command']).toBe(CANVA_COMMANDS.start);
    const file = new Uint8Array([1, 2, 3]);
    expect(await canvaApi.send(scope, { designId: design, version: 4, title: 'Summer camp 🥋', file })).toEqual(linkView);
    const sent = calls[2]!;
    expect(sent.url).toBe(`${base}/designs/${design}/send`);
    expect(sent.init.headers).toMatchObject({ 'X-HON-Human-Command': CANVA_COMMANDS.send, 'Content-Type': PPTX_TYPE, 'X-HON-Design-Version': '4', 'X-HON-Design-Title': encodeURIComponent('Summer camp 🥋') });
    expect(new Uint8Array(await (sent.init.body as Blob).arrayBuffer())).toEqual(file);
    expect((await canvaApi.exportLink(scope, link, 'pdf')).urls).toHaveLength(1);
    expect(JSON.parse(String(calls[3]!.init.body))).toEqual({ format: 'pdf' });
    await canvaApi.disconnect(scope);
    expect(calls[4]!.url).toBe(`${base}/disconnect`);
  });

  it('refuses unchecked answers and passes on server codes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({ data: { ...linkView, editUrl: 'https://evil.example/design/x/edit' } })));
    await expect(canvaApi.send(scope, { designId: design, version: 1, title: 't', file: new Uint8Array(1) })).rejects.toMatchObject({ code: 'UNKNOWN' });
    vi.stubGlobal('fetch', vi.fn(async () => reply({ code: 'CANVA_RECONNECT_NEEDED' }, 409)));
    const error = await canvaApi.exportLink(scope, link, 'png').catch(e => e);
    expect(error).toBeInstanceOf(CanvaError); expect(canvaErrorKey(error)).toBe('reconnectNote');
    await expect(canvaApi.status({ ...scope, schoolId: 'not-a-school' }, null)).rejects.toMatchObject({ code: 'INVALID_SCOPE' });
  });

  it('every message is in English, Korean and Spanish, and each refusal has plain words', () => {
    for (const table of [CANVA_COPY.ko, CANVA_COPY.es]) expect(Object.keys(table).sort()).toEqual(Object.keys(CANVA_COPY.en).sort());
    expect(canvaText('ko', 'send')).toBe('Canva에서 열기'); expect(canvaText('es-MX', 'connect')).toBe('Conectar Canva');
    expect(canvaText('en', 'connected', { name: 'Kim' })).toBe('Connected to Canva as Kim.');
    for (const [code, key] of [['CANVA_RATE_LIMITED', 'busy'], ['CANVA_FILE_TOO_LARGE', 'tooLarge'], ['CREATIVE_DESIGN_VERSION_CONFLICT', 'version'], ['CANVA_CONNECT_EXPIRED', 'expired'], ['X', 'failed']] as const) {
      expect(canvaErrorKey(new CanvaError(code, 400))).toBe(key);
    }
  });

  it('the sign-in return note is this school and design only, and lasts 15 minutes', () => {
    const now = Date.parse('2030-01-01T00:00:00.000Z');
    const store = (v: unknown) => ({ getItem: (k: string) => k === CANVA_RETURN_KEY ? JSON.stringify(v) : null });
    const note = { ...scope, designId: design, at: now - 60_000 };
    expect(readCanvaReturn(store(note), now)).toEqual(note);
    for (const bad of [{ ...note, at: now - 16 * 60_000 }, { ...note, designId: 'x' }, { ...note, schoolId: undefined }, null]) expect(readCanvaReturn(store(bad), now)).toBeNull();
    expect(readCanvaReturn({ getItem: () => '{not json' }, now)).toBeNull();
  });

  it('only the school editor offers Canva, and the callback page leaves no code in the address', () => {
    expect(DESIGNS_API.canva).toBe(canvaApi);
    const hq = readFileSync(resolve('src/components/hq-creative/hq-designs.tsx'), 'utf8');
    expect(hq).not.toMatch(/canva/i);
    const callback = readFileSync(resolve('src/components/design-editor/canva-callback.tsx'), 'utf8');
    expect(callback).toContain("window.history.replaceState(null, '', '/canva-callback')");
    expect(callback).not.toMatch(/localStorage|console\./);
    const page = readFileSync(resolve('src/app/canva-callback/page.tsx'), 'utf8');
    expect(page).toContain("referrer: 'no-referrer'"); expect(page).toContain('requireVerifiedWebSession');
  });

  it('opens the Canva tab during the click, cut off from this page, and copes with a blocked popup', () => {
    const fake = { opener: {} as unknown, closed: false } as unknown as Window;
    const seen: string[] = [];
    expect(openBlankTab((u, t) => { seen.push(`${u} ${t}`); return fake; })).toBe(fake);
    expect(seen).toEqual(['about:blank _blank']); expect(fake.opener).toBeNull();
    expect(openBlankTab(() => null)).toBeNull();
    expect(openBlankTab(() => { throw new Error('blocked'); })).toBeNull();
  });
});
