import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SHOPIFY_THEME_SECTIONS, type ShopifyThemeSection, type ShopifyThemeStyle } from '@hon/contracts';
import { buildZip, type ZipEntry } from './shopify-theme-zip.js';

/**
 * TM1 theme maker. HON keeps a finished Shopify theme in the repository (apps/api/theme-templates/<style>): Dawn by Shopify
 * plus HON's own hon-* sections. A download is that theme with the school's colors written into its settings, zipped.
 * The school uploads the zip in Shopify admin itself. HON never reads or writes a theme in a store, so this needs no
 * Shopify permission and makes no Shopify call.
 */
export interface ThemeOptions {
  style: ShopifyThemeStyle; primaryColor: string; accentColor: string; hero3d: boolean;
  /** Plain one-line text for the home page hero; null or absent keeps the template's. */
  heroHeading?: string | null; heroText?: string | null;
  /** The small label above the headline, the button text and, for the 3D hero only, its shipping note and list title. */
  heroLabel?: string | null; heroButton?: string | null; heroShipNote?: string | null; heroListTitle?: string | null;
  /** A JPEG (base64) to ship inside the theme as the banner photo; shown until the owner picks one in Shopify. Ignored with the 3D hero. */
  heroPhoto?: string | null;
  /** The home page sections to keep; absent keeps them all. */
  sections?: readonly ShopifyThemeSection[];
}
export interface BuiltTheme { fileName: string; zip: Buffer; primaryColor: string; accentColor: string }

/** The colors the template itself is written in. Each is replaced, in the theme's color schemes, by the school's. */
export const THEME_TEMPLATE_COLORS = { primary: '#0A2D6E', primaryDeep: '#071C47', ink: '#0B1A3F', accent: '#0F8A2A' } as const;
const FILE_NAMES: Record<ShopifyThemeStyle, string> = { proshop: 'hon-pro-shop-theme.zip' };
/** Dawn's licence asks that the notice travels with every copy. */
const REQUIRED = ['LICENSE.md', 'layout/theme.liquid', 'config/settings_data.json', 'config/settings_schema.json', 'templates/index.json',
  'snippets/hon-brand.liquid', 'sections/hon-hero.liquid', 'sections/hon-hero-3d.liquid'];
const HEX = /^#[0-9A-F]{6}$/;

const templates = new Map<string, ReadonlyMap<string, Buffer>>();
/** The directory that holds the theme templates: apps/api/theme-templates, next to src and dist. */
export function themeTemplateRoot(): string { return resolve(__dirname, '..', '..', '..', 'theme-templates'); }

function load(style: ShopifyThemeStyle, root: string): ReadonlyMap<string, Buffer> {
  const key = `${root}\n${style}`, known = templates.get(key);
  if (known) return known;
  const files = new Map<string, Buffer>(), base = join(root, style);
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      else if (entry.isFile()) files.set(`${prefix}${entry.name}`, readFileSync(join(dir, entry.name)));
    }
  };
  walk(base, '');
  for (const name of REQUIRED) if (!files.has(name)) throw new Error('THEME_TEMPLATE_INCOMPLETE');
  templates.set(key, files);
  return files;
}

// ---- colors ----
function rgb(hex: string): [number, number, number] { return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]; }
function toHex(c: readonly number[]): string { return '#' + c.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('').toUpperCase(); }
function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast of white text on this color. */
export function contrastWithWhite(hex: string): number { return 1.05 / (luminance(hex) + 0.05); }
function mixWithBlack(hex: string, keep: number): string { return toHex(rgb(hex).map(v => v * keep)); }
/**
 * The theme puts white text on the main color (hero, banners, moving band). A main color too light for that
 * (below 4.5:1) is darkened, keeping its hue, just until white text is readable. Dark colors come back unchanged.
 */
export function readableUnderWhite(hex: string): string {
  let out = hex;
  for (let keep = 0.96; contrastWithWhite(out) < 4.5 && keep > 0; keep -= 0.04) out = mixWithBlack(hex, keep);
  return out;
}
/** Perceived brightness 0-255, the same formula as Liquid's color_brightness (snippets/hon-brand.liquid uses the same 140 cut). */
export function isLightAccent(hex: string): boolean { const [r, g, b] = rgb(hex); return (r * 299 + g * 587 + b * 114) / 1000 > 140; }

function json(files: ReadonlyMap<string, Buffer>, name: string): Record<string, unknown> {
  const v: unknown = JSON.parse(files.get(name)!.toString('utf8'));
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('THEME_TEMPLATE_INVALID');
  return v as Record<string, unknown>;
}
/** Text a person typed: one line, bounded. Null or absent means "keep the template's". */
function typed(v: string | null | undefined, max: number): string | null {
  if (v === null || v === undefined) return null;
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!t.length || t.length > max) throw new Error('THEME_OPTIONS_INVALID');
  return t;
}
/** The hero photo: a baseline or progressive JPEG as the browser re-encoded it, bounded in bytes and pixels. */
export const THEME_HERO_PHOTO = { name: 'assets/hon-hero-photo.jpg', maxBytes: 900_000, minSide: 200, maxSide: 4000 } as const;
export function heroPhotoBytes(base64: string | null | undefined): Buffer | null {
  if (base64 === null || base64 === undefined) return null;
  const b = Buffer.from(base64, 'base64');
  const bad = (): never => { throw new Error('THEME_OPTIONS_INVALID'); };
  if (b.length < 200 || b.length > THEME_HERO_PHOTO.maxBytes || b.toString('base64') !== base64 || b[0] !== 0xff || b[1] !== 0xd8 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) bad();
  // Walk the segments to the frame header; that proves it is a JPEG and gives its size.
  for (let at = 2; at + 9 < b.length;) {
    if (b[at] !== 0xff) bad();
    const marker = b[at + 1]!, length = b.readUInt16BE(at + 2);
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = b.readUInt16BE(at + 5), width = b.readUInt16BE(at + 7);
      if (width < THEME_HERO_PHOTO.minSide || height < THEME_HERO_PHOTO.minSide || width > THEME_HERO_PHOTO.maxSide || height > THEME_HERO_PHOTO.maxSide) bad();
      return b;
    }
    if (marker === 0xda || length < 2) bad();
    at += 2 + length;
  }
  return bad();
}
const pretty = (v: unknown) => Buffer.from(JSON.stringify(v, null, 2) + '\n', 'utf8');

/** Builds the theme zip. Pure apart from reading the template from disk once; the same options give the same bytes. */
export function buildTheme(o: ThemeOptions, root = themeTemplateRoot()): BuiltTheme {
  if (!HEX.test(o.primaryColor) || !HEX.test(o.accentColor) || !(o.style in FILE_NAMES)) throw new Error('THEME_OPTIONS_INVALID');
  const files = load(o.style, root), out = new Map(files);
  // The accent keeps the school's exact color: a light one (gold, yellow) gets dark button text instead of being darkened.
  const primary = readableUnderWhite(o.primaryColor), accent = o.accentColor, ink = mixWithBlack(primary, 0.45);

  // Theme settings: the school colors (read by snippets/hon-brand.liquid) and the color schemes Dawn's own sections use.
  const data = json(files, 'config/settings_data.json'), current = data.current;
  if (!current || typeof current !== 'object' || Array.isArray(current)) throw new Error('THEME_TEMPLATE_INVALID');
  const swap: Record<string, string> = { [THEME_TEMPLATE_COLORS.primary]: primary, [THEME_TEMPLATE_COLORS.primaryDeep]: mixWithBlack(primary, 0.72),
    [THEME_TEMPLATE_COLORS.ink]: ink, [THEME_TEMPLATE_COLORS.accent]: accent };
  const recolor = (v: unknown): unknown => typeof v === 'string' ? swap[v.toUpperCase()] ?? v
    : Array.isArray(v) ? v.map(recolor)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, recolor(x)])) : v;
  const settings = current as Record<string, unknown>;
  const schemes = settings.color_schemes;
  if (!schemes || typeof schemes !== 'object' || Array.isArray(schemes)) throw new Error('THEME_TEMPLATE_INVALID');
  if (isLightAccent(accent)) for (const scheme of Object.values(schemes as Record<string, { settings?: Record<string, unknown> }>)) {
    if (typeof scheme.settings?.button === 'string' && scheme.settings.button.toUpperCase() === THEME_TEMPLATE_COLORS.accent) scheme.settings.button_label = ink;
  }
  settings.color_schemes = recolor(schemes);
  settings.hon_primary = primary; settings.hon_accent = accent;
  out.set('config/settings_data.json', pretty(data));

  // The home page. Every setting written here is plain text that the hon-* sections escape when they print it, so the
  // text goes in exactly as typed and reads the same in Shopify's theme editor.
  type Section = { type?: string; settings?: Record<string, unknown> };
  const index = json(files, 'templates/index.json'), sections = index.sections as Record<string, Section> | undefined;
  const order = index.order;
  if (!sections || typeof sections !== 'object' || !Array.isArray(order) || sections.hero?.type !== 'hon-hero' || !sections.hero.settings
    || !files.has('sections/hon-hero.liquid') || files.has(THEME_HERO_PHOTO.name) || SHOPIFY_THEME_SECTIONS.some(k => !(k in sections))) throw new Error('THEME_TEMPLATE_INVALID');
  const heading = typed(o.heroHeading, 40), text = typed(o.heroText, 160), label = typed(o.heroLabel, 30), button = typed(o.heroButton, 24);
  const shipNote = typed(o.heroShipNote, 60), listTitle = typed(o.heroListTitle, 24), photo = heroPhotoBytes(o.heroPhoto);
  if (o.hero3d) {
    // The 3D hero replaces the banner. It shows the products of the collection the school picks in the theme editor;
    // products without a 3D model show their photo. It has no place for a banner photo, so none is shipped.
    sections.hero = { type: 'hon-hero-3d', settings: { kids_first: true, kicker: label ?? 'New drop', heading: heading ?? 'Fresh\ngear',
      ship_note: shipNote ?? 'Ships to your home', list_title: listTitle ?? 'The drop', button_label: button ?? 'Shop all', button_link: 'shopify://collections/all', show_snow: false } };
  } else {
    const hero = sections.hero.settings;
    if (heading !== null) hero.heading = heading;
    if (text !== null) hero.text = text;
    if (label !== null) hero.kicker = label;
    if (button !== null) hero.button_label = button;
    if (photo) { out.set(THEME_HERO_PHOTO.name, photo); hero.shipped_photo = true; }
  }
  const keep = o.sections ?? SHOPIFY_THEME_SECTIONS;
  if (keep.some(k => !SHOPIFY_THEME_SECTIONS.includes(k))) throw new Error('THEME_OPTIONS_INVALID');
  for (const k of SHOPIFY_THEME_SECTIONS) if (!keep.includes(k)) delete sections[k];
  index.order = (order as unknown[]).filter(k => typeof k === 'string' && k in sections);
  out.set('templates/index.json', pretty(index));

  const entries: ZipEntry[] = [...out].map(([name, data]) => ({ name, data }));
  return { fileName: FILE_NAMES[o.style], zip: buildZip(entries), primaryColor: primary, accentColor: accent };
}
