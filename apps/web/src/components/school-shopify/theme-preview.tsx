import React from 'react';
import type { ShopifyThemeSection } from '@hon/contracts';
import { themeMakerText, type ThemeMakerKey } from './theme-maker-copy';
import styles from './theme-preview.module.css';

// ---- Theme Maker preview (TM2). A picture of the theme's home page drawn by HON with sample content. It is not Shopify's
// renderer: real products, photos and menus appear once the theme is in the store. The color rules match the theme builder's. ----

const HEX = /^#[0-9A-F]{6}$/;
function rgb(hex: string): [number, number, number] { return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]; }
function toHex(c: readonly number[]): string { return '#' + c.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('').toUpperCase(); }
function contrastWithWhite(hex: string): number {
  const [r, g, b] = rgb(hex).map(v => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}
const shade = (hex: string, keep: number) => toHex(rgb(hex).map(v => v * keep));
const tint = (hex: string, add: number) => toHex(rgb(hex).map(v => v + (255 - v) * add));
/** The main color as the theme will use it: darkened, hue kept, until white text passes 4.5:1 (same rule as the builder). */
export function themeMainColor(hex: string): string {
  let out = hex;
  for (let keep = 0.96; contrastWithWhite(out) < 4.5 && keep > 0; keep -= 0.04) out = shade(hex, keep);
  return out;
}
/** A light button color keeps its color and gets dark text (same 140 brightness cut as the theme). */
export function themeAccentIsLight(hex: string): boolean { const [r, g, b] = rgb(hex); return (r * 299 + g * 587 + b * 114) / 1000 > 140; }

export type ThemePreviewProps = Readonly<{
  language: string; shopName: string; shopDomain: string; primaryColor: string; accentColor: string; hero3d: boolean;
  heroHeading: string | null; heroText: string | null; heroLabel?: string | null; heroButton?: string | null; heroShipNote?: string | null; heroListTitle?: string | null;
  /** The picked hero photo as a data: URL made in this browser, or null. */
  heroPhotoUrl?: string | null;
  sections: readonly ShopifyThemeSection[];
}>;

export function ThemePreview(p: ThemePreviewProps): React.ReactElement {
  const t = (k: ThemeMakerKey) => themeMakerText(p.language, k);
  const primary = themeMainColor(HEX.test(p.primaryColor) ? p.primaryColor : '#0A2D6E'), accent = HEX.test(p.accentColor) ? p.accentColor : '#0F8A2A';
  const light = themeAccentIsLight(accent), ink = shade(primary, 0.45);
  const vars = { '--tp-primary': primary, '--tp-primary-lit': tint(primary, 0.25), '--tp-primary-dark': shade(primary, 0.4), '--tp-ink': ink,
    '--tp-accent': accent, '--tp-on-accent': light ? ink : '#FFFFFF', '--tp-accent-text': light ? primary : accent, '--tp-accent-lit': tint(accent, 0.12) } as React.CSSProperties;
  const has = (k: ShopifyThemeSection) => p.sections.includes(k);
  // Only a JPEG data: URL made by this page is ever used as a background.
  const photo = p.heroPhotoUrl && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.heroPhotoUrl) ? p.heroPhotoUrl : null;
  const heading = p.heroHeading ?? (p.hero3d ? t('tp_hero3dHeading') : t('tp_heroHeading'));
  return <figure className={styles.frame} style={{ ...vars, margin: 0 }} data-theme-preview="" data-theme-preview-primary={primary} aria-label={t('tp_label')}>
    <div className={styles.bar} aria-hidden="true"><i /><i /><i /><span>{p.shopDomain}</span></div>
    <div className={styles.header}><strong>{p.shopName}</strong><span>{t('tp_menu')}</span></div>
    {p.hero3d
      ? <div className={`${styles.hero} ${styles.hero3d}`} data-theme-preview-section="hero3d"><div style={{ display: 'grid', gap: 10, justifyItems: 'start' }}><span className={styles.kicker}>{p.heroLabel ?? t('tp_kicker')}</span><h3>{heading}</h3>
        <span>$25.00 · {p.heroShipNote ?? t('tp_shipNote')}</span>
        <span><span className={styles.button}>{t('tp_chooseSize')}</span> <span className={styles.ghost}>{p.heroButton ?? t('tp_shopAll')}</span></span></div>
        <div style={{ display: 'grid', gap: 8, justifyItems: 'center' }}><div className={styles.model}>3D</div><b>{p.heroListTitle ?? t('tp_listTitle')}</b></div></div>
      : <div className={`${styles.hero} ${photo ? styles.heroPhoto : ''}`} data-theme-preview-section="hero" data-theme-preview-photo={photo ? 'yes' : 'no'}
          style={photo ? { backgroundImage: `linear-gradient(rgba(0,0,0,.4), rgba(0,0,0,.4)), url("${photo}")` } : undefined}>{p.heroLabel && <span className={styles.kicker}>{p.heroLabel}</span>}<h3>{heading}</h3><p>{p.heroText ?? t('tp_heroText')}</p><span className={styles.button}>{p.heroButton ?? t('tp_shopAll')}</span></div>}
    {has('shipping') && <div className={styles.ship} data-theme-preview-section="shipping">
      <div className={styles.card}><b>{t('tp_ship1')}</b><span>{t('tp_ship1d')}</span></div>
      <div className={styles.card}><b>{t('tp_ship2')}</b><span>{t('tp_ship2d')}</span></div></div>}
    {has('tiles') && <div className={styles.block} data-theme-preview-section="tiles"><h4>{t('tp_tiles')}</h4>
      <div className={styles.grid3}>{(['tp_tile1', 'tp_tile2', 'tp_tile3'] as const).map(k => <div key={k} className={styles.tile}><div className={styles.photo}>{t('tp_photo')}</div><div><b>{t(k)}</b><em>{t('tp_shopNow')} ›</em></div></div>)}</div></div>}
    {has('featured') && <div className={styles.block} data-theme-preview-section="featured"><h4>{t('tp_featured')}</h4>
      <div className={styles.grid4}>{[1, 2, 3, 4].map(n => <div key={n} className={styles.product}><div className={styles.photo}>{t('tp_photo')}</div><span>{t('tp_product')} {n}</span><b>$25.00</b></div>)}</div></div>}
    {has('band') && <div className={styles.band} data-theme-preview-section="band" aria-hidden="true">{(['tp_band1', 'tp_band2', 'tp_band3', 'tp_band1'] as const).map((k, i) => <span key={i}>{t(k)}</span>)}</div>}
  </figure>;
}
