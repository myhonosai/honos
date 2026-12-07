import { describe, expect, it } from 'vitest';
import { IMPORT_FILE_ACCEPT, ImportFileError, readImportFile, xlsxToCsv } from '../src/components/spreadsheet-file';
import { parseCsv } from '../src/components/import-columns';

/* A tiny zip writer (stored or deflated entries) so the tests build real .xlsx bytes. */
const enc = new TextEncoder();
function crc32(b: Uint8Array): number {
  let c = ~0;
  for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
async function deflate(b: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
}
async function zip(files: Record<string, string>, compress = true): Promise<Uint8Array> {
  const locals: Uint8Array[] = [], centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = enc.encode(text), data = compress ? await deflate(raw) : raw, nameB = enc.encode(name), crc = crc32(raw);
    const local = new Uint8Array(30 + nameB.length + data.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, compress ? 8 : 0, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, raw.length, true); lv.setUint16(26, nameB.length, true);
    local.set(nameB, 30); local.set(data, 30 + nameB.length);
    const central = new Uint8Array(46 + nameB.length), cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(10, compress ? 8 : 0, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, raw.length, true); cv.setUint16(28, nameB.length, true);
    cv.setUint32(42, offset, true); central.set(nameB, 46);
    locals.push(local); centrals.push(central); offset += local.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0), end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, centrals.length, true); ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  const all = [...locals, ...centrals, end], out = new Uint8Array(all.reduce((n, a) => n + a.length, 0));
  let o = 0; for (const a of all) { out.set(a, o); o += a.length; }
  return out;
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
function workbook(sheetXml: string, extra: Record<string, string> = {}, wbPr = ''): Record<string, string> {
  return {
    '[Content_Types].xml': '<?xml version="1.0"?><Types/>',
    'xl/workbook.xml': `<?xml version="1.0"?><workbook ${NS}>${wbPr}<sheets><sheet name="Roster" sheetId="1" r:id="rId7"/><sheet name="Other" sheetId="2" r:id="rId8"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId8" Type="ws" Target="worksheets/sheet1.xml"/><Relationship Id="rId7" Type="ws" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>WRONG SHEET</t></is></c></row></sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': `<?xml version="1.0"?><worksheet ${NS}><sheetData>${sheetXml}</sheetData></worksheet>`,
    ...extra,
  };
}
const STYLES = `<styleSheet ${NS}><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="2"/></cellXfs></styleSheet>`;

describe('Excel (.xlsx) import files', () => {
  it('reads the first sheet in workbook order with shared strings, numbers and dates', async () => {
    const files = workbook(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>'
      + '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="s"><v>5</v></c><c r="C2" s="1"><v>45292</v></c><c r="D2"><v>16265550100</v></c></row>'
      + '<row r="4"><c r="A4" t="inlineStr"><is><t>Lee, Ann</t></is></c><c r="C4" s="2"><v>40000</v></c><c r="D4" s="3"><v>12.5</v></c></row>',
      {
        'xl/sharedStrings.xml': `<sst ${NS} count="6"><si><t>First name</t></si><si><t>Last name</t></si><si><t>Birth date</t></si><si><t>Phone</t></si><si><r><t>Ji</t></r><r><t xml:space="preserve">-woo</t></r><rPh><t>ジウ</t></rPh></si><si><t>Kim &amp; "Park"</t></si></sst>`,
        'xl/styles.xml': STYLES,
      });
    const csv = await xlsxToCsv(await zip(files));
    expect(parseCsv(csv)).toEqual([
      ['First name', 'Last name', 'Birth date', 'Phone'],
      ['Ji-woo', 'Kim & "Park"', '2024-01-01', '16265550100'],
      ['', '', '', ''],
      ['Lee, Ann', '', '2009-07-06', '12.5'],
    ]);
  });

  it('reads stored (uncompressed) parts, formula results, booleans and the 1904 date system', async () => {
    const files = workbook(
      '<row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Paid</t></is></c><c r="C1" t="inlineStr"><is><t>Start</t></is></c></row>'
      + '<row r="2"><c r="A2" t="str"><f>A3&amp;"x"</f><v>Sam</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" s="1"><v>0</v></c></row>',
      { 'xl/styles.xml': STYLES }, '<workbookPr date1904="1"/>');
    const csv = await xlsxToCsv(await zip(files, false));
    expect(parseCsv(csv)).toEqual([['Name', 'Paid', 'Start'], ['Sam', 'TRUE', '1904-01-01']]);
  });

  it('readImportFile turns an .xlsx into CSV text and leaves a CSV as it is', async () => {
    const bytes = await zip(workbook('<row r="1"><c r="A1" t="inlineStr"><is><t>Email</t></is></c></row>'));
    const x = new File([bytes as BlobPart], 'roster.xlsx');
    expect(await readImportFile(x)).toBe('Email\r\n');
    const c = new File(['﻿First name,Email\nA,a@example.com\n'], 'roster.csv', { type: 'text/csv' });
    expect(parseCsv(await readImportFile(c))?.[0]).toEqual(['First name', 'Email']);
  });

  it('refuses old .xls files, broken workbooks and non-UTF-8 text', async () => {
    const xls = new Uint8Array(512); xls.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await expect(readImportFile(new File([xls], 'old.xls'))).rejects.toBeInstanceOf(ImportFileError);
    await expect(readImportFile(new File(['not a zip'], 'fake.xlsx'))).rejects.toBeInstanceOf(ImportFileError);
    await expect(readImportFile(new File([new Uint8Array([0x41, 0xff, 0xfe, 0x42])], 'bad.csv'))).rejects.toBeInstanceOf(ImportFileError);
    const noSheet = await zip({ 'xl/workbook.xml': `<workbook ${NS}><sheets/></workbook>` });
    await expect(xlsxToCsv(noSheet)).rejects.toBeInstanceOf(ImportFileError);
  });

  it('refuses a part that inflates past the size cap', async () => {
    const huge = `<row r="1"><c r="A1" t="inlineStr"><is><t>${'a'.repeat(9 * 1024 * 1024)}</t></is></c></row>`;
    await expect(xlsxToCsv(await zip(workbook(huge)))).rejects.toBeInstanceOf(ImportFileError);
  });

  it('stays linear on tags that never close and refuses them', async () => {
    const open = '<c r="A1">'.repeat(100000);
    const started = Date.now();
    await expect(xlsxToCsv(await zip(workbook(`<row r="1">${open}</row>`)))).rejects.toBeInstanceOf(ImportFileError);
    await expect(xlsxToCsv(await zip(workbook('<row r="1"><c r="A1"'.repeat(50000))))).rejects.toBeInstanceOf(ImportFileError);
    expect(Date.now() - started).toBeLessThan(2000);
  });
  it('does not mistake longer tag names for the one it reads', async () => {
    const csv = await xlsxToCsv(await zip(workbook('<row r="1"><c r="A1" t="inlineStr"><is><t>x</t></is></c><col/><c r="B1"><v>2</v></c></row><rowBreaks/>')));
    expect(csv).toBe('x,2\r\n');
  });
  it('offers .xlsx in the file picker', () => {
    expect(IMPORT_FILE_ACCEPT).toContain('.xlsx');
    expect(IMPORT_FILE_ACCEPT).toContain('.csv');
  });
});
