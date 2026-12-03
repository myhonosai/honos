import React, { useEffect, useState } from 'react';
import type { ShopifyStorefront, ShopifyThemeFile } from '@hon/contracts';
import type { ShopifyErrorKind } from './http';
import { storefrontColor } from './storefront';
import { themeMakerText, type ThemeMakerKey } from './theme-maker-copy';
import styles from './shopify.module.css';

// ---- Theme Maker TM1. A theme zip built by HON; the owner downloads it and uploads it in Shopify admin. HON never touches a store's theme. ----

/** The style's own colors, used until the school has saved storefront colors. */
export const THEME_MAKER_DEFAULTS = { primary: '#0A2D6E', accent: '#0F8A2A' } as const;
export type ThemeMakerOptions = Readonly<{ primaryColor: string; accentColor: string; hero3d: boolean }>;
/** The last download: in flight, what was saved to the device, or why it was refused. */
export type ThemeMakerState = null | Readonly<{ kind: 'SENDING' }
  | { kind: 'DONE'; fileName: string; bytes: number; asked: string; primaryColor: string }
  | { kind: 'ERROR'; error: ShopifyErrorKind }>;

const HEX = /^#[0-9A-F]{6}$/;

/** Hands the verified zip to the browser as a file download. Returns false when the browser cannot do it. */
export function saveThemeFile(file: Pick<ShopifyThemeFile, 'fileName' | 'zipBase64'>): boolean {
  try {
    const raw = atob(file.zipBase64), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
    const a = document.createElement('a');
    a.href = url; a.download = file.fileName; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return true;
  } catch { return false; }
}

export type ThemeMakerProps = Readonly<{
  language: string; storefront: ShopifyStorefront; state: ThemeMakerState; locked: boolean; onDownload: (o: ThemeMakerOptions) => void;
}>;

/** Pure view. Shown to managers of a connected store; the server decides both again on every download. */
export function ThemeMaker(p: ThemeMakerProps): React.ReactElement | null {
  const t = (k: ThemeMakerKey, v?: Record<string, string>) => themeMakerText(p.language, k, v);
  const saved = p.storefront.settings, version = p.storefront.settingsVersion;
  const [primary, setPrimary] = useState(() => saved?.primaryColor ?? THEME_MAKER_DEFAULTS.primary);
  const [accent, setAccent] = useState(() => saved?.accentColor ?? THEME_MAKER_DEFAULTS.accent);
  const [hero3d, setHero3d] = useState(false);
  // Newly saved storefront colors become the starting colors here.
  useEffect(() => { if (saved) { setPrimary(saved.primaryColor); if (saved.accentColor) setAccent(saved.accentColor); } }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p.storefront.connected || !p.storefront.shopDomain) return null;

  const s = p.state, sending = s?.kind === 'SENDING', valid = HEX.test(primary) && HEX.test(accent), off = p.locked || sending;
  let message: React.ReactNode = null;
  if (s?.kind === 'DONE') message = <div className={styles.notice} role="status" data-theme-maker-outcome="DONE">
    <p>{t('tm_done', { file: s.fileName, size: (s.bytes / 1_000_000).toFixed(1) })}</p>
    {s.primaryColor !== s.asked && <p className={styles.meta}>{t('tm_darkened', { color: s.primaryColor })}</p>}</div>;
  else if (s?.kind === 'ERROR') message = <div className={`${styles.notice} ${styles.warn}`} role="alert" data-theme-maker-outcome="ERROR">
    <p>{t(s.error === 'NOT_CONNECTED' ? 'tm_e_NOT_CONNECTED' : s.error === 'DENIED' ? 'tm_e_DENIED' : 'tm_e_other')}</p></div>;

  const colorField = (label: string, value: string, set: (v: string) => void, name: string) => <div className={styles.field}>{label}
    <span className={styles.colorRow}><input type="color" value={HEX.test(value) ? value.toLowerCase() : '#000000'} onChange={(e) => set(storefrontColor(e.target.value))} disabled={off} className={styles.swatch} aria-label={label} />
      <input value={value} onChange={(e) => set(e.target.value.toUpperCase())} disabled={off} maxLength={7} spellCheck={false} className={styles.hex} aria-label={label} data-theme-maker-input={name} /></span></div>;

  return <div className={styles.section} data-section="theme-maker">
    <div className={styles.card}>
      <h2>{t('tm_title')}</h2>
      <p className={styles.meta}>{t('tm_intro')}</p>
      <form className={styles.form} onSubmit={(e) => { e.preventDefault(); if (valid && !off) p.onDownload({ primaryColor: primary, accentColor: accent, hero3d }); }}>
        <div className={styles.row}>
          {colorField(t('tm_primary'), primary, setPrimary, 'primary')}
          {colorField(t('tm_accent'), accent, setAccent, 'accent')}
        </div>
        <p className={styles.meta}>{t('tm_colorsHint')}</p>
        <label className={styles.check}><input type="checkbox" checked={hero3d} onChange={(e) => setHero3d(e.target.checked)} disabled={off} data-theme-maker-input="hero3d" />{t('tm_hero3d')}</label>
        <p className={styles.meta}>{t('tm_hero3dHint')}</p>
        <div className={styles.row}>
          <button type="submit" className={styles.primary} disabled={off || !valid} data-theme-maker-action="download">{sending ? t('tm_building') : t('tm_download')}</button>
        </div>
      </form>
      {message}
    </div>
    <div className={styles.card} data-theme-maker-step="upload">
      <h2>{t('tm_stepsTitle')}</h2>
      <ol className={styles.steps}><li>{t('tm_s1')}</li><li>{t('tm_s2')}</li><li>{t('tm_s3')}</li></ol>
      <div className={styles.row}>
        <a className={styles.secondary} href={`https://${p.storefront.shopDomain}/admin/themes`} target="_blank" rel="noopener noreferrer" data-theme-maker-link="themes">{t('tm_openThemes')}</a>
      </div>
      <p className={styles.meta}>{t('tm_note')}</p>
      <p className={styles.meta}>{t('tm_credit')}</p>
    </div>
  </div>;
}
