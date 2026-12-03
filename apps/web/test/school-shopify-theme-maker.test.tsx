import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ShopifyConnection, ShopifyOverview, ShopifyStorefront, ShopifyThemeFile } from '@hon/contracts';
import { ShopifyError, shopifyApi } from '../src/components/school-shopify/http';
import { prepareHeroPhoto, saveThemeFile } from '../src/components/school-shopify/theme-maker';
import { ThemePreview, themeAccentIsLight, themeMainColor } from '../src/components/school-shopify/theme-preview';
import { themeMakerText } from '../src/components/school-shopify/theme-maker-copy';
import { ShopifyView, type ShopifyViewProps } from '../src/components/school-shopify/view';
import { id } from './account-status-fixtures';

// TM1: the Theme Maker builds a theme zip in HON; the owner downloads it and uploads it in Shopify admin by hand.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('location', { origin: 'https://app.hon.test' }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const school = id(2), cid = id(40), at = '2026-12-01T05:00:00.000Z', SHOP = 'theme-maker-test.myshopify.com';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as ShopifyError; } throw new Error('expected a failure'); };
const connection = (): ShopifyConnection => ({ connectionId: cid, shopDomain: SHOP, shopName: 'Synthetic Dojo Store', currency: 'USD',
  status: 'CONNECTED', version: 2, connectedAt: at, endedAt: null, lastSyncAt: at, lastSyncOutcome: 'SUCCEEDED', syncRunning: false, ordersAllowed: false });
const overview = (over: Partial<ShopifyOverview> = {}): ShopifyOverview => ({ schoolId: school, canManage: true, connectEnabled: true, autoSync: false, newStoreUrl: null, connection: connection(),
  counts: { products: 0, variants: 0, lowStock: 0, provider: 0, orders: 0 },
  summary: { days: 30, orders: 0, sales: 0, averageOrder: 0, itemsSold: 0, lineSales: 0, coveredSales: 0, estimatedGrossProfit: 0, topProducts: [] }, ...over });
const storefront = (over: Partial<ShopifyStorefront> = {}): ShopifyStorefront => ({ schoolId: school, connected: true, shopDomain: SHOP,
  settings: { primaryColor: '#C8102E', accentColor: null, sizeGuideTitle: null, sizeGuideText: null, pickupNote: null }, settingsVersion: 1,
  savedAt: at, publishedVersion: null, publishedAt: null, publishStatus: 'NEVER', failureCode: null, busy: false, links: null, ...over });
const props = (over: Partial<ShopifyViewProps> = {}): ShopifyViewProps => ({ language: 'en', locale: 'en-US', waiting: false, concealed: false, hasSchool: true,
  overview: { state: 'READY', read: overview() }, section: 'theme', catalog: { state: 'LOADING' }, orders: { state: 'LOADING' }, shop: SHOP, confirming: false, outcome: null,
  locked: false, storefront: { state: 'READY', value: storefront() }, ...over });
const render = (over: Partial<ShopifyViewProps> = {}) => renderToStaticMarkup(<ShopifyView {...props(over)} />);
// A real zip holding one stored one-byte file.
const ZIP = 'UEsDBBQAAAgAAAAAIVxDvrfoAQAAAAEAAAABAAAAYWFQSwECFAAUAAAIAAAAACFcQ7636AEAAAABAAAAAQAAAAAAAAAAAAAAAAAAAAAAYVBLBQYAAAAAAQABAC8AAAAgAAAAAAA=';
const HOME = { heroHeading: null, heroText: null, heroLabel: null, heroButton: null, heroShipNote: null, heroListTitle: null, heroPhoto: null, sections: ['shipping', 'tiles', 'featured', 'band'] as const };
const file = (over: Partial<ShopifyThemeFile> = {}): ShopifyThemeFile => ({ schoolId: school, style: 'proshop', primaryColor: '#C8102E', accentColor: '#0F8A2A', hero3d: false,
  fileName: 'hon-pro-shop-theme.zip', bytes: atob(ZIP).length, zipBase64: ZIP, ...over });

it('asks for the theme once with the command header and distrusts answers that are not the theme asked for', async () => {
  const f = stub(json({ data: file() }));
  const out = await shopifyApi.themeDownload(school, { primaryColor: '#C8102E', accentColor: null, hero3d: false, ...HOME, heroHeading: 'Tiger Dojo Shop', sections: ['band', 'shipping'] }, signal(), () => true);
  expect(out.fileName).toBe('hon-pro-shop-theme.zip');
  expect(f).toHaveBeenCalledTimes(1);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe('/api/v1/school/shopify/theme/download');
  expect(init.method).toBe('POST');
  expect((init.headers as Record<string, string>)['X-HON-Human-Command']).toBeTruthy();
  expect(JSON.parse(init.body as string)).toEqual({ schoolId: school, style: 'proshop', primaryColor: '#C8102E', accentColor: null, hero3d: false, heroHeading: 'Tiger Dojo Shop', heroText: null, heroLabel: null, heroButton: null, heroShipNote: null, heroListTitle: null, heroPhoto: null, sections: ['shipping', 'band'] });

  const ask = (hero3d = false) => shopifyApi.themeDownload(school, { primaryColor: null, accentColor: null, hero3d, ...HOME }, signal(), () => true);
  stub(json({ data: file({ schoolId: id(3) }) })); expect((await fails(ask())).kind).toBe('UNKNOWN');
  stub(json({ data: file({ hero3d: true }) })); expect((await fails(ask())).kind).toBe('UNKNOWN');
  stub(json({ data: file({ fileName: '../evil.zip' }) })); expect((await fails(ask())).kind).toBe('UNKNOWN');
  stub(json({ data: file({ zipBase64: btoa('<html>not a zip</html>!!'), bytes: 24 }) })); expect((await fails(ask())).kind).toBe('UNKNOWN');
  stub(json({ code: 'SHOPIFY_NOT_CONNECTED' }, 409)); expect((await fails(ask())).kind).toBe('NOT_CONNECTED');
  stub(json({ code: 'SHOPIFY_FORBIDDEN' }, 403)); expect((await fails(ask())).kind).toBe('DENIED');
  // A color that is not #RRGGBB never leaves the browser.
  const g = stub(json({ data: file() }));
  expect((await fails(shopifyApi.themeDownload(school, { primaryColor: 'red', accentColor: null, hero3d: false, ...HOME }, signal(), () => true))).kind).toBe('INVALID');
  expect(g).not.toHaveBeenCalled();
});

it('shows the maker to managers of a connected store, starting from the saved colors, with the upload steps', () => {
  const html = render();
  expect(html).toContain('data-section="theme-maker"');
  expect(html.indexOf('data-section="theme-maker"')).toBeLessThan(html.indexOf('data-section="theme"'));
  expect(html).toContain('value="#C8102E"');
  expect(html).toContain('value="#0F8A2A"');
  expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)[^>]*data-theme-maker-input="hero3d"/);
  expect(html).toContain(`href="https://${SHOP}/admin/themes"`);
  expect(html).toContain('Upload zip file');
  expect(html).toContain('HON never changes the theme in your store');
  expect(html).toMatch(/data-theme-maker-action="download"[^>]*>Download theme</);
  // Not for people who cannot manage Shopify, not before the storefront is read, not without a store.
  expect(render({ overview: { state: 'READY', read: overview({ canManage: false }) } })).not.toContain('data-section="theme-maker"');
  expect(render({ storefront: { state: 'LOADING' } })).not.toContain('data-section="theme-maker"');
  expect(render({ storefront: { state: 'READY', value: storefront({ connected: false, shopDomain: null, settings: null, settingsVersion: null, savedAt: null }) } })).not.toContain('data-section="theme-maker"');
});

it('says what happened: building, downloaded (and a darkened color), or why not', () => {
  expect(render({ themeMaker: { kind: 'SENDING' } })).toMatch(/data-theme-maker-action="download"[^>]*disabled[^>]*>Building your theme…<|disabled=""[^>]*data-theme-maker-action="download"[^>]*>Building your theme…</);
  const done = render({ themeMaker: { kind: 'DONE', fileName: 'hon-pro-shop-theme.zip', bytes: 1_012_000, asked: '#C8102E', primaryColor: '#C8102E' } });
  expect(done).toContain('data-theme-maker-outcome="DONE"');
  expect(done).toContain('Downloaded hon-pro-shop-theme.zip (1.0 MB)');
  expect(done).not.toContain('was darkened');
  expect(render({ themeMaker: { kind: 'DONE', fileName: 'hon-pro-shop-theme.zip', bytes: 1_012_000, asked: '#FFD100', primaryColor: '#8F7500' } })).toContain('darkened to #8F7500');
  expect(render({ themeMaker: { kind: 'ERROR', error: 'NOT_CONNECTED' } })).toContain('Connect your Shopify store first.');
  expect(render({ themeMaker: { kind: 'ERROR', error: 'UNKNOWN' } })).toContain('HON could not build the theme. Try again.');
  expect(render({ language: 'ko', themeMaker: null })).toContain(themeMakerText('ko', 'tm_download'));
  expect(render({ language: 'es', themeMaker: null })).toContain(themeMakerText('es', 'tm_title'));
});

it('saves the zip through a temporary link and reports a browser that cannot', () => {
  const clicked: { href: string; download: string }[] = [];
  const a = { href: '', download: '', rel: '', style: {} as Record<string, string>, click() { clicked.push({ href: this.href, download: this.download }); }, remove: vi.fn() };
  vi.stubGlobal('document', { createElement: () => a, body: { appendChild: vi.fn() } });
  const made: Blob[] = [];
  vi.stubGlobal('URL', { createObjectURL: (b: Blob) => { made.push(b); return 'blob:theme'; }, revokeObjectURL: vi.fn() });
  expect(saveThemeFile(file())).toBe(true);
  expect(clicked).toEqual([{ href: 'blob:theme', download: 'hon-pro-shop-theme.zip' }]);
  expect(made[0]!.type).toBe('application/zip');
  expect(made[0]!.size).toBe(atob(ZIP).length);
  vi.stubGlobal('document', { createElement: () => { throw new Error('no dom'); } });
  expect(saveThemeFile(file())).toBe(false);
});

it('previews the home page with the chosen colors, text and sections, and says it is a picture with sample products', () => {
  const html = render();
  expect(html).toContain('data-theme-preview=""');
  expect(html).toContain('Your own products, photos and menu appear after you upload the theme to Shopify.');
  expect(html).toContain('Synthetic Dojo Store');
  for (const k of ['hero', 'shipping', 'tiles', 'featured', 'band']) expect(html).toContain(`data-theme-preview-section="${k}"`);
  for (const k of ['shipping', 'tiles', 'featured', 'band']) expect(html).toMatch(new RegExp(`<input type="checkbox"[^>]*checked=""[^>]*data-theme-maker-section="${k}"|data-theme-maker-section="${k}"[^>]*checked=""`));

  const draw = (over: Partial<React.ComponentProps<typeof ThemePreview>> = {}) => renderToStaticMarkup(<ThemePreview language="en" shopName="Tiger Dojo" shopDomain={SHOP}
    primaryColor="#C8102E" accentColor="#FFD100" hero3d={false} heroHeading={null} heroText={null} sections={['shipping', 'tiles', 'featured', 'band']} {...over} />);
  const plain = draw();
  expect(plain).toContain('--tp-primary:#C8102E');
  expect(plain).toContain('--tp-accent:#FFD100');
  expect(plain).not.toContain('--tp-on-accent:#FFFFFF'); // a light button color gets dark text
  expect(plain).toContain('>Pro Shop</h3>');
  const custom = draw({ heroHeading: '<b>Tiger</b> Shop', heroText: 'Gear for our students', sections: ['featured'], primaryColor: '#FFD100' });
  expect(custom).toContain('&lt;b&gt;Tiger&lt;/b&gt; Shop');
  expect(custom).toContain('Gear for our students');
  expect(custom).not.toContain('data-theme-preview-section="tiles"');
  expect(custom).toContain('data-theme-preview-section="featured"');
  expect(custom).toContain(`data-theme-preview-primary="${themeMainColor('#FFD100')}"`);
  expect(themeMainColor('#FFD100')).not.toBe('#FFD100'); // too light for white text: darkened, like the built theme
  expect(themeMainColor('#0A2D6E')).toBe('#0A2D6E');
  expect(themeAccentIsLight('#FFD100')).toBe(true); expect(themeAccentIsLight('#0F8A2A')).toBe(false);
  const three = draw({ hero3d: true });
  expect(three).toContain('data-theme-preview-section="hero3d"');
  expect(three).not.toContain('data-theme-preview-section="hero"');
  expect(three).toContain('Ships to your home');
  // More of the hero: label and button text on the plain banner; shipping note and list title on the 3D hero.
  const more = draw({ heroLabel: 'Fall 2026', heroButton: 'See the gear' });
  expect(more).toContain('Fall 2026'); expect(more).toContain('>See the gear</span>');
  const more3d = draw({ hero3d: true, heroLabel: 'Fall drop', heroShipNote: 'Ships in 2 weeks', heroListTitle: 'Pick one', heroButton: 'See all' });
  for (const text of ['Fall drop', 'Ships in 2 weeks', 'Pick one', 'See all']) expect(more3d).toContain(text);
  // The plain banner offers label, headline, line and button; the 3D-only fields appear only with the 3D hero.
  for (const name of ['label', 'heading', 'text', 'button']) expect(html).toContain(`data-theme-maker-input="${name}"`);
  expect(html).not.toContain('data-theme-maker-input="shipNote"');
  expect(html).toContain('data-theme-maker-input="photo"');
  expect(html).toContain('shows as soon as the theme is installed');
  // A picked photo fills the preview hero; only a JPEG data URL made by the page is ever used as a background.
  const url = 'data:image/jpeg;base64,/9j/AAAA';
  expect(draw({ heroPhotoUrl: url })).toContain('data-theme-preview-photo="yes"');
  expect(draw({ heroPhotoUrl: url })).toContain('url(&quot;data:image/jpeg;base64,/9j/AAAA&quot;)');
  for (const bad of ['https://evil.test/x.jpg', 'data:image/svg+xml;base64,AAAA', 'data:image/jpeg;base64,AA"); x: url(//evil.test'])
    expect(draw({ heroPhotoUrl: bad })).toContain('data-theme-preview-photo="no"');
  expect(draw({ hero3d: true, heroPhotoUrl: url })).not.toContain('data-theme-preview-photo="yes"');
  expect(draw({ language: 'ko' })).toContain('추천 상품');
});

it('makes a picked photo ready in the browser, stepping the quality down until it fits, and refuses what it cannot read', async () => {
  const drawn: unknown[][] = [], asked: number[] = [];
  const big = 'A'.repeat(1_300_000), small = 'B'.repeat(400_000);
  const canvas = { width: 0, height: 0, getContext: () => ({ fillStyle: '', fillRect: vi.fn(), drawImage: (...a: unknown[]) => { drawn.push(a); } }),
    toDataURL: (_type: string, q: number) => { asked.push(q); return 'data:image/jpeg;base64,' + (q > 0.6 ? big : small); } };
  vi.stubGlobal('document', { createElement: () => canvas });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000 }));
  const file = (type: string, size = 5_000_000) => ({ type, size, name: 'front desk.png' }) as unknown as File;
  const ready = await prepareHeroPhoto(file('image/png'));
  expect([canvas.width, canvas.height]).toEqual([2000, 1500]); // never wider than 2000 px
  expect(asked).toEqual([0.82, 0.7, 0.58]); // too big twice, then it fits
  expect(ready).toEqual({ base64: small, dataUrl: 'data:image/jpeg;base64,' + small, name: 'front desk.png' });
  expect(drawn).toHaveLength(1);
  expect(await prepareHeroPhoto(file('image/svg+xml'))).toBeNull();
  expect(await prepareHeroPhoto(file('image/jpeg', 40_000_000))).toBeNull();
  vi.stubGlobal('createImageBitmap', async () => ({ width: 120, height: 90 }));
  expect(await prepareHeroPhoto(file('image/jpeg'))).toBeNull();
  vi.stubGlobal('createImageBitmap', async () => { throw new Error('not a picture'); });
  expect(await prepareHeroPhoto(file('image/jpeg'))).toBeNull();
});
