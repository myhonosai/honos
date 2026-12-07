/**
 * Reads an import file chosen by staff: a CSV as text, or the first sheet of an Excel workbook (.xlsx) turned into CSV
 * text, so every import screen keeps one path (CSV text -> mapping -> staged import). Everything happens in the
 * browser; the workbook is never uploaded. Old binary .xls files and anything else that is not a CSV or an .xlsx are
 * refused as unreadable.
 *
 * The .xlsx reader is deliberately small: it reads the zip directory, inflates the few parts it needs with the
 * platform's DecompressionStream, and pulls cell values out of the sheet XML. Formulas give their saved value. Cells
 * formatted as dates become YYYY-MM-DD (YYYY-MM-DD HH:MM when there is a time), which is what the imports expect.
 */

export type ImportFileProblem = 'UNREADABLE';
export class ImportFileError extends Error { constructor(readonly problem: ImportFileProblem) { super(problem); } }

/** Inflated size cap per workbook part, so a hostile zip cannot exhaust the tab. */
const MAX_PART_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 20000, MAX_COLUMNS = 200;

export const IMPORT_FILE_ACCEPT = '.csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function isXlsxName(name: string): boolean { return /\.xlsx$/i.test(name.trim()); }

/** CSV text from a chosen file. Throws ImportFileError('UNREADABLE') when the file cannot be read. */
export async function readImportFile(file: Blob & { name?: string }): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isZip(bytes)) return xlsxToCsv(bytes);
  if (file.name && isXlsxName(file.name)) throw new ImportFileError('UNREADABLE');
  if (isOleCompound(bytes)) throw new ImportFileError('UNREADABLE'); // old binary .xls
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes); }
  catch { throw new ImportFileError('UNREADABLE'); }
}

function isZip(b: Uint8Array): boolean { return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04; }
function isOleCompound(b: Uint8Array): boolean { return b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0; }

/* ---------------------------------------------------------------- zip */

type ZipEntry = { name: string; method: number; compressedSize: number; size: number; localOffset: number };

function readZipDirectory(b: Uint8Array): Map<string, ZipEntry> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) { if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) throw new ImportFileError('UNREADABLE');
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const entries = new Map<string, ZipEntry>(), dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || v.getUint32(p, true) !== 0x02014b50) throw new ImportFileError('UNREADABLE');
    const method = v.getUint16(p + 10, true), compressedSize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
    const localOffset = v.getUint32(p + 42, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { name, method, compressedSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipText(b: Uint8Array, e: ZipEntry): Promise<string> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (e.size > MAX_PART_BYTES || e.localOffset + 30 > b.length || v.getUint32(e.localOffset, true) !== 0x04034b50) throw new ImportFileError('UNREADABLE');
  const start = e.localOffset + 30 + v.getUint16(e.localOffset + 26, true) + v.getUint16(e.localOffset + 28, true);
  const data = b.subarray(start, start + e.compressedSize);
  if (data.length !== e.compressedSize) throw new ImportFileError('UNREADABLE');
  let out: Uint8Array;
  if (e.method === 0) out = data;
  else if (e.method === 8) out = await inflateRaw(data);
  else throw new ImportFileError('UNREADABLE');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(out); } catch { throw new ImportFileError('UNREADABLE'); }
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new ImportFileError('UNREADABLE');
  const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_PART_BYTES) { await reader.cancel(); throw new ImportFileError('UNREADABLE'); }
      chunks.push(value);
    }
  } catch (e) { if (e instanceof ImportFileError) throw e; throw new ImportFileError('UNREADABLE'); }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/* ---------------------------------------------------------------- xml */

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e[0] !== '#') return ENTITY[e]!;
    const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
  });
}
function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]!) : null;
}
/**
 * Every <name ...>inner</name> or <name .../> element, found with indexOf in one forward pass (no backtracking regex,
 * so a crafted part with unclosed tags cannot make the scan quadratic). Elements of this name must not nest; a start
 * tag that never ends or an element that never closes makes the file unreadable.
 */
function* elements(xml: string, name: string): Generator<{ attrs: string; inner: string | null }> {
  const open = `<${name}`, close = `</${name}>`;
  let at = 0;
  for (;;) {
    const start = xml.indexOf(open, at);
    if (start < 0) return;
    const after = xml.charCodeAt(start + open.length);
    // Only this exact name: the next character ends the name (space, tab, newline, '>' or '/').
    if (!(after === 32 || after === 9 || after === 10 || after === 13 || after === 62 || after === 47)) { at = start + open.length; continue; }
    const end = xml.indexOf('>', start + open.length);
    if (end < 0) throw new ImportFileError('UNREADABLE');
    if (xml.charCodeAt(end - 1) === 47) { yield { attrs: xml.slice(start + open.length, end - 1), inner: null }; at = end + 1; continue; }
    const stop = xml.indexOf(close, end + 1);
    if (stop < 0) throw new ImportFileError('UNREADABLE');
    yield { attrs: xml.slice(start + open.length, end), inner: xml.slice(end + 1, stop) };
    at = stop + close.length;
  }
}
/** Every start tag <name ...> (or <name .../>) as its text, found with indexOf; inner content is not read. */
function* startTags(xml: string, name: string): Generator<string> {
  const open = `<${name}`;
  let at = 0;
  for (;;) {
    const start = xml.indexOf(open, at);
    if (start < 0) return;
    const after = xml.charCodeAt(start + open.length);
    if (!(after === 32 || after === 9 || after === 10 || after === 13 || after === 62 || after === 47)) { at = start + open.length; continue; }
    const end = xml.indexOf('>', start + open.length);
    if (end < 0) throw new ImportFileError('UNREADABLE');
    yield xml.slice(start, end + 1);
    at = end + 1;
  }
}
/** The first element's inner text, or undefined. */
function firstInner(xml: string, name: string): string | undefined {
  for (const e of elements(xml, name)) return e.inner ?? '';
  return undefined;
}
/** Text of every <t> run inside a string item, ignoring phonetic (<rPh>) runs. */
function runText(xml: string): string {
  let body = '', at = 0;
  for (;;) {
    const start = xml.indexOf('<rPh', at);
    if (start < 0) { body += xml.slice(at); break; }
    const stop = xml.indexOf('</rPh>', start);
    if (stop < 0) throw new ImportFileError('UNREADABLE');
    body += xml.slice(at, start); at = stop + 6;
  }
  let s = '';
  for (const t of elements(body, 't')) s += t.inner ? unescapeXml(t.inner) : '';
  return s;
}
function strip(xml: string): string { return xml.replace(/<(\w+:)?/g, '<').replace(/<\/(\w+:)?/g, '</'); }

/* ---------------------------------------------------------------- workbook */

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
function isDateFormatCode(code: string): boolean {
  const plain = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  return /[dmyhs]/i.test(plain) && !/^[#0.,%\s]*$/.test(plain);
}

export async function xlsxToCsv(bytes: Uint8Array): Promise<string> {
  const zip = readZipDirectory(bytes);
  const part = async (name: string) => { const e = zip.get(name); return e ? strip(await readZipText(bytes, e)) : null; };

  const workbook = await part('xl/workbook.xml');
  if (!workbook) throw new ImportFileError('UNREADABLE');
  const workbookPr = startTags(workbook, 'workbookPr').next().value;
  const date1904 = workbookPr ? ['1', 'true'].includes(attr(workbookPr, 'date1904') ?? '') : false;
  const firstSheet = startTags(workbook, 'sheet').next().value;
  const relId = firstSheet ? (attr(firstSheet, 'r:id') ?? attr(firstSheet.replace(/\s\w+:id=/, ' rid='), 'rid')) : null;
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const rels = await part('xl/_rels/workbook.xml.rels');
  if (rels && relId) {
    for (const m of startTags(rels, 'Relationship')) {
      if (attr(m, 'Id') === relId) {
        const target = attr(m, 'Target') ?? '';
        sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
        break;
      }
    }
  }
  const sheet = await part(sheetPath);
  if (!sheet) throw new ImportFileError('UNREADABLE');

  const shared: string[] = [];
  const sst = await part('xl/sharedStrings.xml');
  if (sst) for (const si of elements(sst, 'si')) shared.push(si.inner ? runText(si.inner) : '');

  const dateStyles = new Set<number>();
  const styles = await part('xl/styles.xml');
  if (styles) {
    const custom = new Map<number, string>();
    for (const m of startTags(styles, 'numFmt')) { const id = Number(attr(m, 'numFmtId')); custom.set(id, attr(m, 'formatCode') ?? ''); }
    const xfs = firstInner(styles, 'cellXfs') ?? '';
    let i = 0;
    for (const m of startTags(xfs, 'xf')) {
      const id = Number(attr(m, 'numFmtId') ?? '0');
      if (BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormatCode(custom.get(id)!))) dateStyles.add(i);
      i++;
    }
  }

  const rows: string[][] = [];
  const data = firstInner(sheet, 'sheetData') ?? '';
  for (const rm of elements(data, 'row')) {
    const rowAttrs = rm.attrs;
    const r = Number(attr(` ${rowAttrs}`, 'r') ?? rows.length + 1);
    if (!Number.isInteger(r) || r < 1 || r > MAX_ROWS) throw new ImportFileError('UNREADABLE');
    const row: string[] = [];
    let next = 0;
    for (const cm of elements(rm.inner ?? '', 'c')) {
      const tag = ` ${cm.attrs}`, inner = cm.inner ?? '';
      const ref = attr(tag, 'r'), col = ref ? columnIndex(ref) : next;
      if (col < 0 || col >= MAX_COLUMNS) throw new ImportFileError('UNREADABLE');
      next = col + 1;
      row[col] = cellText(attr(tag, 't'), Number(attr(tag, 's') ?? '0'), inner, shared, dateStyles, date1904);
    }
    while (rows.length < r - 1) rows.push([]);
    rows[r - 1] = Array.from(row, (x) => x ?? '');
  }
  while (rows.length && rows[rows.length - 1]!.every((c) => c.trim() === '')) rows.pop();
  if (!rows.length) throw new ImportFileError('UNREADABLE');
  const width = Math.max(...rows.map((r) => r.length));
  return rows.map((r) => Array.from({ length: width }, (_, i) => csvField(r[i] ?? '')).join(',')).join('\r\n') + '\r\n';
}

function columnIndex(ref: string): number {
  const letters = /^([A-Z]{1,3})\d*$/i.exec(ref)?.[1]?.toUpperCase();
  if (!letters) return -1;
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function cellText(type: string | null, style: number, inner: string, shared: readonly string[], dateStyles: ReadonlySet<number>, date1904: boolean): string {
  const v = firstInner(inner, 'v');
  switch (type) {
    case 's': { const i = Number(v); return Number.isInteger(i) && i >= 0 && i < shared.length ? shared[i]! : ''; }
    case 'inlineStr': { const is = firstInner(inner, 'is'); return is ? runText(is) : ''; }
    case 'str': return v !== undefined ? unescapeXml(v) : '';
    case 'b': return v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
    case 'e': return '';
    case 'd': return v !== undefined ? unescapeXml(v).replace(/T00:00:00(\.0+)?Z?$/, '') : '';
    default: {
      if (v === undefined) return '';
      const n = Number(v);
      if (!Number.isFinite(n)) return unescapeXml(v);
      return dateStyles.has(style) ? serialToDate(n, date1904) : numberText(n);
    }
  }
}

function numberText(n: number): string {
  if (Number.isInteger(n)) return Math.abs(n) < 1e21 ? BigInt(n).toString() : String(n);
  return String(Number(n.toPrecision(15)));
}

function serialToDate(serial: number, date1904: boolean): string {
  // Excel's 1900 system counts a fictitious 1900-02-29, so day 60 and later are one day ahead of the real calendar.
  const days = date1904 ? serial + 1462 : serial;
  const epoch = Date.UTC(1899, 11, 30);
  const adjusted = !date1904 && days < 60 ? days + 1 : days;
  const ms = Math.round(adjusted * 86400000);
  const d = new Date(epoch + ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const date = d.toISOString().slice(0, 10);
  const secs = Math.round((adjusted % 1) * 86400);
  if (secs === 0 || secs === 86400) return date;
  return `${date} ${d.toISOString().slice(11, 16)}`;
}

function csvField(s: string): string {
  const clean = s.replace(/\r\n?/g, '\n');
  return /[",\n]/.test(clean) || /^\s|\s$/.test(clean) ? `"${clean.replace(/"/g, '""')}"` : clean;
}
