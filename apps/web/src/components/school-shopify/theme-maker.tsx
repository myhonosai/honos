import React, { useEffect, useState } from 'react';
import { SHOPIFY_THEME_PHOTO_MAX_BYTES, SHOPIFY_THEME_BUTTON_MAX, SHOPIFY_THEME_HEADING_MAX, SHOPIFY_THEME_LABEL_MAX, SHOPIFY_THEME_NOTE_MAX, SHOPIFY_THEME_SECTIONS, SHOPIFY_THEME_TEXT_MAX, type ShopifyStorefront, type ShopifyThemeFile, type ShopifyThemeSection } from '@hon/contracts';
import type { ShopifyErrorKind } from './http';
import { storefrontColor } from './storefront';
import { themeMakerText, type ThemeMakerKey } from './theme-maker-copy';
import { ThemePreview } from './theme-preview';
import { addFilesToZip, themeHandle, themeTextureName, THEME_EXTRA_MAX_BYTES, THEME_EXTRA_MAX_FILES, THEME_EXTRA_NAME, type ThemeExtraFile } from './theme-zip-add';
import styles from './shopify.module.css';

// ---- Theme Maker TM1. A theme zip built by HON; the owner downloads it and uploads it in Shopify admin. HON never touches a store's theme. ----

/** The style's own colors, used until the school has saved storefront colors. */
export const THEME_MAKER_DEFAULTS = { primary: '#0A2D6E', accent: '#0F8A2A' } as const;
export type ThemeMakerOptions = Readonly<{ primaryColor: string; accentColor: string; hero3d: boolean; heroHeading: string | null; heroText: string | null;
  heroLabel: string | null; heroButton: string | null; heroShipNote: string | null; heroListTitle: string | null; heroPhoto: string | null; sections: readonly ShopifyThemeSection[] }>;
/** The last download: in flight, what was saved to the device, or why it was refused. */
export type ThemeMakerState = null | Readonly<{ kind: 'SENDING' }
  | { kind: 'DONE'; fileName: string; bytes: number; asked: string; primaryColor: string }
  | { kind: 'ERROR'; error: ShopifyErrorKind }>;

const HEX = /^#[0-9A-F]{6}$/;

/** A photo the owner picked, made ready to ship in the theme: base64 of a JPEG and the same picture as a data URL for the preview. */
export type ThemeHeroPhoto = Readonly<{ base64: string; dataUrl: string; name: string }>;
/**
 * Re-draws the picked picture in the browser as a JPEG no wider than 2000 px and small enough to send. Re-drawing also
 * drops everything else the file carried (location, camera details). Returns null when the browser cannot read the file
 * as a picture or it cannot be made small enough.
 */
async function drawJpeg(file: File, maxSide: number, widthOnly: boolean, maxBase64: number): Promise<string | null> {
  try {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 30_000_000) return null;
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / (widthOnly ? bitmap.width : Math.max(bitmap.width, bitmap.height))), width = Math.round(bitmap.width * scale), height = Math.round(bitmap.height * scale);
    if (width < 200 || height < 200) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, width, height); ctx.drawImage(bitmap, 0, 0, width, height);
    for (const quality of [0.82, 0.7, 0.58, 0.45]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.startsWith('data:image/jpeg;base64,') && dataUrl.length - 23 <= maxBase64) return dataUrl;
    }
    return null;
  } catch { return null; }
}
export async function prepareHeroPhoto(file: File): Promise<ThemeHeroPhoto | null> {
  const dataUrl = await drawJpeg(file, 2000, true, Math.floor(SHOPIFY_THEME_PHOTO_MAX_BYTES / 3) * 4);
  return dataUrl ? { base64: dataUrl.slice(23), dataUrl, name: file.name.slice(0, 80) } : null;
}

function fromBase64(base64: string): Uint8Array {
  const raw = atob(base64), bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
/**
 * A picture that re-colors a 3D model for one color of one product. `fixed` is set when the file was already named the way
 * the theme looks for it ("tex-product-color.jpg"); otherwise the owner says which product and color it is for.
 */
export type ThemeTexture = Readonly<{ key: string; label: string; bytes: Uint8Array; fixed: string | null; product: string; color: string }>;
/** The zip path a texture will be saved under, or null while the product or color is missing. */
export function themeTexturePath(x: Pick<ThemeTexture, 'fixed' | 'product' | 'color'>): string | null { return x.fixed ?? themeTextureName(x.product, x.color); }
let textureSeq = 0;
/** Re-draws the picked picture as a JPEG no larger than 2048 px on its long side. Null when it cannot be used. */
export async function prepareTexture(file: File): Promise<ThemeTexture | null> {
  const dataUrl = await drawJpeg(file, 2048, false, Math.floor(THEME_EXTRA_MAX_BYTES / 3) * 4);
  if (!dataUrl) return null;
  const named = /^(tex-.+)\.jpe?g$/i.exec(file.name), path = named ? `assets/${themeHandle(named[1] as string)}.jpg` : null;
  return { key: `t${++textureSeq}`, label: file.name.slice(0, 80), bytes: fromBase64(dataUrl.slice(23)), fixed: path && THEME_EXTRA_NAME.test(path) && path.length <= 160 ? path : null, product: '', color: '' };
}

/**
 * Hands the verified zip to the browser as a file download, with the owner's 3D color pictures added on this device.
 * Returns the saved size in bytes, or 0 when the browser cannot do it.
 */
export function saveThemeFile(file: Pick<ShopifyThemeFile, 'fileName' | 'zipBase64'>, extras: readonly ThemeExtraFile[] = []): number {
  try {
    const bytes = addFilesToZip(fromBase64(file.zipBase64), extras);
    if (!bytes) return 0;
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/zip' }));
    const a = document.createElement('a');
    a.href = url; a.download = file.fileName; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return bytes.length;
  } catch { return 0; }
}

export type ThemeMakerProps = Readonly<{
  /** Test hooks: a photo and 3D color pictures already picked. */
  initialPhoto?: ThemeHeroPhoto | undefined; initialTextures?: readonly ThemeTexture[] | undefined; initialHero3d?: boolean | undefined;
  language: string; storefront: ShopifyStorefront; shopName: string | null; state: ThemeMakerState; locked: boolean; onDownload: (o: ThemeMakerOptions, extras: readonly ThemeExtraFile[]) => void;
}>;

/** Pure view. Shown to managers of a connected store; the server decides both again on every download. */
export function ThemeMaker(p: ThemeMakerProps): React.ReactElement | null {
  const t = (k: ThemeMakerKey, v?: Record<string, string>) => themeMakerText(p.language, k, v);
  const saved = p.storefront.settings, version = p.storefront.settingsVersion;
  const [primary, setPrimary] = useState(() => saved?.primaryColor ?? THEME_MAKER_DEFAULTS.primary);
  const [accent, setAccent] = useState(() => saved?.accentColor ?? THEME_MAKER_DEFAULTS.accent);
  const [hero3d, setHero3d] = useState(p.initialHero3d === true);
  const [heading, setHeading] = useState('');
  const [text, setText] = useState('');
  const [label, setLabel] = useState('');
  const [button, setButton] = useState('');
  const [shipNote, setShipNote] = useState('');
  const [listTitle, setListTitle] = useState('');
  const [photo, setPhoto] = useState<ThemeHeroPhoto | null>(p.initialPhoto ?? null);
  const [photoError, setPhotoError] = useState(false);
  const [textures, setTextures] = useState<readonly ThemeTexture[]>(p.initialTextures ?? []);
  const [textureError, setTextureError] = useState(false);
  const [sections, setSections] = useState<readonly ShopifyThemeSection[]>(SHOPIFY_THEME_SECTIONS);
  // Newly saved storefront colors become the starting colors here.
  useEffect(() => { if (saved) { setPrimary(saved.primaryColor); if (saved.accentColor) setAccent(saved.accentColor); } }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p.storefront.connected || !p.storefront.shopDomain) return null;

  const s = p.state, sending = s?.kind === 'SENDING', off = p.locked || sending;
  // Every 3D color picture needs its own product and color before the file can be built.
  const paths = textures.map(themeTexturePath), texturesOk = !hero3d || paths.every((x, i) => x !== null && paths.indexOf(x) === i);
  const extras: ThemeExtraFile[] = hero3d && texturesOk ? textures.map((x, i) => ({ name: paths[i] as string, bytes: x.bytes })) : [];
  const valid = HEX.test(primary) && HEX.test(accent) && texturesOk;
  const setTexture = (key: string, change: Partial<Pick<ThemeTexture, 'product' | 'color'>>) => setTextures(textures.map(x => x.key === key ? { ...x, ...change } : x));
  // One line each: line breaks and tabs typed or pasted become spaces, as the server requires.
  const oneLine = (v: string) => { const c = v.replace(/\s+/g, ' ').trim(); return c.length ? c : null; };
  const options: ThemeMakerOptions = { primaryColor: primary, accentColor: accent, hero3d, heroHeading: oneLine(heading), heroText: hero3d ? null : oneLine(text),
    heroLabel: oneLine(label), heroButton: oneLine(button), heroShipNote: hero3d ? oneLine(shipNote) : null, heroListTitle: hero3d ? oneLine(listTitle) : null, heroPhoto: hero3d ? null : photo?.base64 ?? null,
    sections: SHOPIFY_THEME_SECTIONS.filter(k => sections.includes(k)) };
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
      <form className={styles.form} onSubmit={(e) => { e.preventDefault(); if (valid && !off) p.onDownload(options, extras); }}>
        <div className={styles.row}>
          {colorField(t('tm_primary'), primary, setPrimary, 'primary')}
          {colorField(t('tm_accent'), accent, setAccent, 'accent')}
        </div>
        <p className={styles.meta}>{t('tm_colorsHint')}</p>
        <label className={styles.check}><input type="checkbox" checked={hero3d} onChange={(e) => setHero3d(e.target.checked)} disabled={off} data-theme-maker-input="hero3d" />{t('tm_hero3d')}</label>
        <p className={styles.meta}>{t('tm_hero3dHint')}</p>
        <h3>{t('tm_customize')}</h3>
        <label className={styles.field}>{t('tm_label')}
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={SHOPIFY_THEME_LABEL_MAX} disabled={off} data-theme-maker-input="label" />
          <span className={styles.meta}>{t(hero3d ? 'tm_labelHint3d' : 'tm_labelHint')}</span></label>
        <label className={styles.field}>{t('tm_heading')}
          <input value={heading} onChange={(e) => setHeading(e.target.value)} maxLength={SHOPIFY_THEME_HEADING_MAX} disabled={off} data-theme-maker-input="heading" />
          <span className={styles.meta}>{t('tm_headingHint')}</span></label>
        {!hero3d && <label className={styles.field}>{t('tm_text')}
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={SHOPIFY_THEME_TEXT_MAX} disabled={off} data-theme-maker-input="text" />
          <span className={styles.meta}>{t('tm_textHint')}</span></label>}
        <label className={styles.field}>{t('tm_button')}
          <input value={button} onChange={(e) => setButton(e.target.value)} maxLength={SHOPIFY_THEME_BUTTON_MAX} disabled={off} data-theme-maker-input="button" />
          <span className={styles.meta}>{t('tm_buttonHint')}</span></label>
        {hero3d && <label className={styles.field}>{t('tm_shipNote')}
          <input value={shipNote} onChange={(e) => setShipNote(e.target.value)} maxLength={SHOPIFY_THEME_NOTE_MAX} disabled={off} data-theme-maker-input="shipNote" />
          <span className={styles.meta}>{t('tm_shipNoteHint')}</span></label>}
        {hero3d && <label className={styles.field}>{t('tm_listTitle')}
          <input value={listTitle} onChange={(e) => setListTitle(e.target.value)} maxLength={SHOPIFY_THEME_BUTTON_MAX} disabled={off} data-theme-maker-input="listTitle" />
          <span className={styles.meta}>{t('tm_listTitleHint')}</span></label>}
        {hero3d && <div className={styles.field} data-theme-maker-textures="">{t('tm_tex')}
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={off || textures.length >= THEME_EXTRA_MAX_FILES} aria-label={t('tm_tex')} data-theme-maker-input="textures"
            onChange={(e) => { const files = Array.from(e.target.files ?? []).slice(0, THEME_EXTRA_MAX_FILES - textures.length); e.target.value = ''; if (!files.length) return;
              void Promise.all(files.map(prepareTexture)).then((ready) => { const good = ready.filter((x): x is ThemeTexture => x !== null);
                setTextures((now) => [...now, ...good].slice(0, THEME_EXTRA_MAX_FILES)); setTextureError(good.length !== ready.length); }); }} />
          {textures.map((x, i) => <span key={x.key} className={styles.row} data-theme-maker-texture={paths[i] ?? ''}>
            <span className={styles.meta}>{x.label}</span>
            {x.fixed === null && <input value={x.product} onChange={(e) => setTexture(x.key, { product: e.target.value })} maxLength={300} disabled={off} placeholder={t('tm_texProduct')} aria-label={t('tm_texProduct')} />}
            {x.fixed === null && <input value={x.color} onChange={(e) => setTexture(x.key, { color: e.target.value })} maxLength={60} disabled={off} placeholder={t('tm_texColor')} aria-label={t('tm_texColor')} />}
            <button type="button" className={styles.secondary} disabled={off} onClick={() => setTextures(textures.filter(y => y.key !== x.key))}>{t('tm_texRemove')}</button></span>)}
          {textureError && <span className={`${styles.meta} ${styles.warn}`} role="alert">{t('tm_texError')}</span>}
          {!texturesOk && <span className={`${styles.meta} ${styles.warn}`} role="alert" data-theme-maker-textures-missing="">{t('tm_texMissing')}</span>}
          <span className={styles.meta}>{t('tm_texNote')}</span></div>}
        {!hero3d && <div className={styles.field}>{t('tm_photo')}
          <input type="file" accept="image/jpeg,image/png,image/webp" disabled={off} aria-label={t('tm_photo')} data-theme-maker-input="photo"
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
              void prepareHeroPhoto(file).then((ready) => { setPhoto(ready); setPhotoError(ready === null); }); }} />
          {photo && <span className={styles.row} data-theme-maker-photo=""><span className={styles.meta}>{t('tm_photoPicked', { name: photo.name })}</span>
            <button type="button" className={styles.secondary} disabled={off} onClick={() => { setPhoto(null); setPhotoError(false); }}>{t('tm_photoRemove')}</button></span>}
          {photoError && <span className={`${styles.meta} ${styles.warn}`} role="alert">{t('tm_photoError')}</span>}
          <span className={styles.meta}>{t('tm_photoNote')}</span></div>}
        <fieldset className={styles.form} style={{ border: 0, padding: 0, margin: 0 }}><legend className={styles.meta}>{t('tm_sections')}</legend>
          {SHOPIFY_THEME_SECTIONS.map(k => <label key={k} className={styles.check}><input type="checkbox" checked={sections.includes(k)} disabled={off} data-theme-maker-section={k}
            onChange={(e) => setSections(e.target.checked ? [...sections, k] : sections.filter(x => x !== k))} />{t(`tm_sec_${k}`)}</label>)}</fieldset>
        <div className={styles.row}>
          <button type="submit" className={styles.primary} disabled={off || !valid} data-theme-maker-action="download">{sending ? t('tm_building') : t('tm_download')}</button>
        </div>
      </form>
      {message}
    </div>
    <div className={styles.card} data-theme-maker-step="preview">
      <h2>{t('tm_previewTitle')}</h2>
      <ThemePreview language={p.language} shopName={p.shopName ?? p.storefront.shopDomain.replace(/\.myshopify\.com$/, '')} shopDomain={p.storefront.shopDomain}
        primaryColor={primary} accentColor={accent} hero3d={hero3d} heroHeading={options.heroHeading} heroText={options.heroText} heroLabel={options.heroLabel} heroButton={options.heroButton}
        heroShipNote={options.heroShipNote} heroListTitle={options.heroListTitle} heroPhotoUrl={hero3d ? null : photo?.dataUrl ?? null} sections={options.sections} />
      <p className={styles.meta}>{t('tm_previewNote')}</p>
    </div>
    <div className={styles.card} data-theme-maker-step="upload">
      <h2>{t('tm_stepsTitle')}</h2>
      <ol className={styles.themeSteps}><li>{t('tm_s1')}</li><li>{t('tm_s2')}</li><li>{t('tm_s3')}</li></ol>
      <div className={styles.row}>
        <a className={styles.secondary} href={`https://${p.storefront.shopDomain}/admin/themes`} target="_blank" rel="noopener noreferrer" data-theme-maker-link="themes">{t('tm_openThemes')}</a>
      </div>
      <p className={styles.meta}>{t('tm_note')}</p>
      <p className={styles.meta}>{t('tm_credit')}</p>
    </div>
  </div>;
}
