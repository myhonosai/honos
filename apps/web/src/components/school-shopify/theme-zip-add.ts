// Theme Maker: adds the owner's own pictures (3D color textures) to the theme zip in the browser, after HON's server built it.
// The pictures never leave the device: they are large, and only the store that receives the theme needs them.

/** A picture to add: a zip path such as "assets/tex-jacket-navy.jpg" and its bytes. */
export type ThemeExtraFile = Readonly<{ name: string; bytes: Uint8Array }>;

export const THEME_EXTRA_MAX_FILES = 40;
export const THEME_EXTRA_MAX_BYTES = 2_500_000;
/** Only 3D color textures, in the theme's assets folder. */
export const THEME_EXTRA_NAME = /^assets\/tex-[a-z0-9]+(?:-[a-z0-9]+){1,30}\.jpg$/;

let table: Uint32Array | null = null;
/** The standard zip checksum. */
export function crc32(bytes: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = (table[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Shopify's handle form, near enough: lower case, anything that is not a letter or digit becomes one hyphen. */
export function themeHandle(v: string): string {
  return v.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
/** The product handle from what the owner typed or pasted: a product page link, or the handle itself. */
export function themeProductHandle(v: string): string {
  const link = /\/products\/([^/?#\s]+)/.exec(v);
  let raw = link ? link[1] as string : v;
  try { raw = decodeURIComponent(raw); } catch { /* keep as typed */ }
  return themeHandle(raw);
}
/** The file name the 3D hero looks for, or null when a part is missing or too long. */
export function themeTextureName(product: string, color: string): string | null {
  const p = themeProductHandle(product), c = themeHandle(color), name = `assets/tex-${p}-${c}.jpg`;
  return p && c && name.length <= 160 && THEME_EXTRA_NAME.test(name) ? name : null;
}

/**
 * Returns the same zip with the extra files added (stored, not compressed: they are JPEGs). Works on the plain zips HON
 * builds: no comment, no zip64. Returns null when the zip is not one of those, or a name is unsafe or already there.
 */
export function addFilesToZip(zip: Uint8Array, extras: readonly ThemeExtraFile[]): Uint8Array | null {
  if (extras.length === 0) return zip;
  if (extras.length > THEME_EXTRA_MAX_FILES || zip.length < 22) return null;
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength), end = zip.length - 22;
  if (view.getUint32(end, true) !== 0x06054b50 || view.getUint16(end + 20, true) !== 0) return null;
  const count = view.getUint16(end + 10, true), dirSize = view.getUint32(end + 12, true), dirStart = view.getUint32(end + 16, true);
  if (dirStart + dirSize !== end || count + extras.length > 0xffff) return null;
  const seen = new Set<string>(), decoder = new TextDecoder();
  for (let at = dirStart, i = 0; i < count; i++) {
    if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) return null;
    const n = view.getUint16(at + 28, true), x = view.getUint16(at + 30, true), c = view.getUint16(at + 32, true);
    seen.add(decoder.decode(zip.subarray(at + 46, at + 46 + n)).toLowerCase());
    at += 46 + n + x + c;
  }
  const locals: Uint8Array[] = [], central: Uint8Array[] = [], encoder = new TextEncoder();
  let offset = dirStart;
  for (const e of extras) {
    if (!THEME_EXTRA_NAME.test(e.name) || seen.has(e.name) || e.bytes.length === 0 || e.bytes.length > THEME_EXTRA_MAX_BYTES) return null;
    seen.add(e.name);
    const name = encoder.encode(e.name), common = new DataView(new ArrayBuffer(26));
    common.setUint16(0, 20, true); common.setUint16(2, 0x0800, true); common.setUint16(4, 0, true);   // version 2.0, UTF-8 names, stored
    common.setUint16(6, 0, true); common.setUint16(8, ((2026 - 1980) << 9) | (1 << 5) | 1, true);     // the same fixed date as the server's files
    common.setUint32(10, crc32(e.bytes), true); common.setUint32(14, e.bytes.length, true); common.setUint32(18, e.bytes.length, true);
    common.setUint16(22, name.length, true); common.setUint16(24, 0, true);
    const head = new Uint8Array(common.buffer), local = new Uint8Array(30 + name.length + e.bytes.length);
    local.set([0x50, 0x4b, 0x03, 0x04]); local.set(head, 4); local.set(name, 30); local.set(e.bytes, 30 + name.length);
    const entry = new Uint8Array(46 + name.length);
    entry.set([0x50, 0x4b, 0x01, 0x02, 20, 0]); entry.set(head, 6); entry.set(name, 46);
    new DataView(entry.buffer).setUint32(42, offset, true);
    locals.push(local); central.push(entry);
    offset += local.length;
  }
  const added = central.reduce((n, c) => n + c.length, 0), out = new Uint8Array(offset + dirSize + added + 22);
  if (out.length > 0x7fffffff) return null;
  out.set(zip.subarray(0, dirStart));
  let at = dirStart;
  for (const l of locals) { out.set(l, at); at += l.length; }
  out.set(zip.subarray(dirStart, end), at); at += dirSize;
  for (const c of central) { out.set(c, at); at += c.length; }
  const tail = new DataView(out.buffer, at, 22);
  tail.setUint32(0, 0x06054b50, true); tail.setUint16(8, count + extras.length, true); tail.setUint16(10, count + extras.length, true);
  tail.setUint32(12, dirSize + added, true); tail.setUint32(16, offset, true);
  return out;
}
