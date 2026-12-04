import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ShopifyConnection, ShopifyOverview, ShopifyStorefront, ShopifyThemeFile } from '@hon/contracts';
import { ShopifyError, shopifyApi } from '../src/components/school-shopify/http';
import { prepareHeroPhoto, prepareTexture, saveThemeFile, ThemeMaker, themeTexturePath, type ThemeTexture } from '../src/components/school-shopify/theme-maker';
import { addFilesToZip, crc32, themeProductHandle, themeTextureName } from '../src/components/school-shopify/theme-zip-add';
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
  expect(saveThemeFile(file())).toBe(atob(ZIP).length);
  expect(clicked).toEqual([{ href: 'blob:theme', download: 'hon-pro-shop-theme.zip' }]);
  expect(made[0]!.type).toBe('application/zip');
  expect(made[0]!.size).toBe(atob(ZIP).length);
  vi.stubGlobal('document', { createElement: () => { throw new Error('no dom'); } });
  expect(saveThemeFile(file())).toBe(0);
  // A picture that cannot be added safely stops the save instead of saving a theme without it.
  expect(saveThemeFile(file(), [{ name: 'assets/evil.liquid', bytes: new Uint8Array([1]) }])).toBe(0);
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

// TM4a: 3D color pictures are added to the zip in the browser; they are never sent to HON.
const unzipNames = (zip: Uint8Array): string[] => {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength), end = zip.length - 22, names: string[] = [];
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  expect(v.getUint32(end + 16, true) + v.getUint32(end + 12, true)).toBe(end);
  for (let at = v.getUint32(end + 16, true), i = 0; i < count; i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const n = v.getUint16(at + 28, true), local = v.getUint32(at + 42, true), name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + n));
    // The entry points at a local header that carries the same name, checksum and size.
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    expect(new TextDecoder().decode(zip.subarray(local + 30, local + 30 + n))).toBe(name);
    const size = v.getUint32(at + 20, true);
    if (v.getUint16(at + 10, true) === 0) expect(crc32(zip.subarray(local + 30 + n, local + 30 + n + size))).toBe(v.getUint32(at + 16, true));
    names.push(name); at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return names;
};
it('adds 3D color pictures to the zip on the device and refuses anything that is not one', () => {
  const zip = Uint8Array.from(atob(ZIP), c => c.charCodeAt(0)), jpg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  expect(addFilesToZip(zip, [])).toBe(zip);
  const out = addFilesToZip(zip, [{ name: 'assets/tex-team-jacket-navy-blue.jpg', bytes: jpg }, { name: 'assets/tex-team-jacket-red.jpg', bytes: jpg }])!;
  expect(unzipNames(out)).toEqual(['a', 'assets/tex-team-jacket-navy-blue.jpg', 'assets/tex-team-jacket-red.jpg']);
  expect(Array.from(out.subarray(0, 32))).toEqual(Array.from(zip.subarray(0, 32))); // the server's files are untouched
  expect(unzipNames(addFilesToZip(out, [{ name: 'assets/tex-bag-green.jpg', bytes: jpg }])!)).toHaveLength(4);
  for (const name of ['assets/evil.liquid', 'tex-a-b.jpg', 'assets/../tex-a-b.jpg', 'assets/tex-A-b.jpg', 'config/tex-a-b.jpg', 'assets/tex-a.jpg'])
    expect(addFilesToZip(zip, [{ name, bytes: jpg }])).toBeNull();
  expect(addFilesToZip(out, [{ name: 'assets/tex-team-jacket-red.jpg', bytes: jpg }])).toBeNull(); // already there
  expect(addFilesToZip(zip, [{ name: 'assets/tex-a-b.jpg', bytes: new Uint8Array(0) }])).toBeNull();
  expect(addFilesToZip(zip, [{ name: 'assets/tex-a-b.jpg', bytes: new Uint8Array(2_500_001) }])).toBeNull();
  expect(addFilesToZip(zip.subarray(0, 40), [{ name: 'assets/tex-a-b.jpg', bytes: jpg }])).toBeNull(); // not a whole zip
  // Names: a pasted product link or a handle, and the color as Shopify shows it.
  expect(themeProductHandle('https://shop.example/products/team-jacket?variant=1')).toBe('team-jacket');
  expect(themeTextureName('https://shop.example/collections/all/products/Team-Jacket', 'Navy Blue')).toBe('assets/tex-team-jacket-navy-blue.jpg');
  expect(themeTextureName('team jacket', 'Café / Crème')).toBe('assets/tex-team-jacket-cafe-creme.jpg');
  expect(themeTextureName('', 'Red')).toBeNull();
  expect(themeTextureName('jacket', '  ')).toBeNull();
  expect(themeTextureName('../../config/settings_data', 'x')).toBe('assets/tex-config-settings-data-x.jpg'); // only ever a file in assets
});

it('asks which product and color each 3D picture is for, and matches pictures that are already named', async () => {
  const canvas = { width: 0, height: 0, getContext: () => ({ fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() }), toDataURL: () => 'data:image/jpeg;base64,/9j/2Q==' };
  vi.stubGlobal('document', { createElement: () => canvas });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 4096, height: 2048 }));
  const named = await prepareTexture({ type: 'image/jpeg', size: 900_000, name: 'tex-Team-Jacket-navy-blue.JPG' } as unknown as File);
  expect([canvas.width, canvas.height]).toEqual([2048, 1024]);
  expect(named).toMatchObject({ fixed: 'assets/tex-team-jacket-navy-blue.jpg', label: 'tex-Team-Jacket-navy-blue.JPG' });
  expect(Array.from(named!.bytes)).toEqual([0xff, 0xd8, 0xff, 0xd9]);
  const loose = await prepareTexture({ type: 'image/png', size: 900_000, name: 'IMG_0042.png' } as unknown as File);
  expect(loose!.fixed).toBeNull();
  expect(themeTexturePath(loose!)).toBeNull();
  expect(themeTexturePath({ ...loose!, product: 'https://x.example/products/team-jacket', color: 'Red' })).toBe('assets/tex-team-jacket-red.jpg');
  expect(await prepareTexture({ type: 'image/gif', size: 10, name: 'tex-a-b.jpg' } as unknown as File)).toBeNull();

  const draw = (textures: readonly ThemeTexture[], hero3d = true) => renderToStaticMarkup(<ThemeMaker language="en" storefront={storefront()} shopName="Synthetic Dojo Store" state={null} locked={false}
    onDownload={() => undefined} initialHero3d={hero3d} initialTextures={textures} />);
  const ready = draw([named!, { ...loose!, product: 'team-jacket', color: 'Red' }]);
  expect(ready).toContain('data-theme-maker-texture="assets/tex-team-jacket-navy-blue.jpg"');
  expect(ready).toContain('data-theme-maker-texture="assets/tex-team-jacket-red.jpg"');
  expect(ready).not.toContain('data-theme-maker-textures-missing');
  expect(ready).toContain('not sent to HON');
  // A picture without a product and color, or two pictures for the same color, holds the download back.
  for (const html of [draw([loose!]), draw([named!, { ...loose!, product: 'Team Jacket', color: 'navy blue' }])]) {
    expect(html).toContain('data-theme-maker-textures-missing');
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""[^>]*data-theme-maker-action="download"/);
  }
  // Without the 3D hero the pictures are not asked for and do not hold anything back.
  const flat = draw([loose!], false);
  expect(flat).not.toContain('data-theme-maker-textures');
  expect(flat).not.toMatch(/<button type="submit"[^>]*disabled=""/);
  expect(themeMakerText('ko', 'tm_tex')).toContain('3D');
  expect(themeMakerText('es', 'tm_texNote')).toContain('HON');
});
