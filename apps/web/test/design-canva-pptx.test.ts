import { writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { CREATIVE_DESIGN_FONTS, CREATIVE_DESIGN_SIZES, type CreativeDesignDocument } from '@hon/contracts';
import { PPTX_FONTS, buildDesignPptx, crc32, zipStore } from '../src/components/design-editor/pptx';
import { TEMPLATE_IDS, templateDocument } from '../src/components/design-editor/templates';

/** Reads a stored zip back: names, bytes, and the CRC each entry claims. */
function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Map<string, Uint8Array>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const method = view.getUint16(at + 8, true), crc = view.getUint32(at + 14, true), size = view.getUint32(at + 18, true), nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength));
    let data = bytes.subarray(at + 30 + nameLength, at + 30 + nameLength + size);
    if (method === 8) data = inflateRawSync(data);
    expect(crc32(data)).toBe(crc);
    out.set(name, data); at += 30 + nameLength + size;
  }
  expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50);
  expect(view.getUint16(bytes.length - 12, true)).toBe(out.size);
  return out;
}
/** Tags open and close in order, attributes are quoted, and no bare & or < is left in text. */
function wellFormed(body: string): boolean {
  const stack: string[] = [], rest = body.replace(/^<\?xml[^>]*\?>\n?/, '');
  const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g;
  let at = 0, m: RegExpExecArray | null;
  while ((m = tag.exec(rest))) {
    const between = rest.slice(at, m.index);
    if (/[<>]/.test(between) || /&(?!(amp|lt|gt|quot|apos);)/.test(between)) return false;
    if (m[1]) { if (stack.pop() !== m[2]) return false; } else if (!m[4]) stack.push(m[2]!);
    at = m.index + m[0].length;
  }
  return stack.length === 0 && rest.slice(at).trim() === '';
}
const text = (files: Map<string, Uint8Array>, name: string) => new TextDecoder().decode(files.get(name)!);
// A real 1x1 grey PNG, so the sample files open in PowerPoint-compatible readers.
const png = { png: new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVQI12NoAAAAggCB3UNq9AAAAABJRU5ErkJggg==', 'base64')), width: 1, height: 1 };
const base = { rotation: 0, opacity: 1, locked: false };
const doc: CreativeDesignDocument = { v: 1, pages: [
  { background: '#102030', elements: [
    { ...base, id: 't', kind: 'text', x: 36, y: 40, w: 300, h: 60, text: 'Summer <camp> & "fun"\nAges 6-12', font: 'MONTSERRAT', size: 48, bold: true, italic: false, color: '#C8102E', align: 'center', lineHeight: 1.1 },
    { ...base, id: 'r', kind: 'rect', x: 10, y: 10, w: 100, h: 50, fill: '#FFFFFF', stroke: '#000000', strokeWidth: 2, radius: 10, rotation: 15, opacity: 0.5 },
    { ...base, id: 'e', kind: 'ellipse', x: 10, y: 100, w: 80, h: 80, fill: null, stroke: '#00FF00', strokeWidth: 3 },
    { ...base, id: 'l', kind: 'line', x: 200, y: 300, w: -100, h: 0, stroke: '#111111', strokeWidth: 4 },
    { ...base, id: 'i', kind: 'image', x: 300, y: 300, w: 200, h: 150, imageId: '44444444-4444-4444-8444-444444444444', fit: 'cover' },
    { ...base, id: 'q', kind: 'qr', x: 450, y: 600, w: 100, h: 100, data: 'https://example.test', color: '#000000', background: '#FFFFFF' },
  ] },
  { background: '#FFFFFF', elements: [] },
] };

describe('Open in Canva: the design as an editable PowerPoint file (C1b)', () => {
  it('every designer font has a PowerPoint name', () => {
    for (const f of CREATIVE_DESIGN_FONTS) expect(PPTX_FONTS[f]).toMatch(/^[A-Za-z ]{3,40}$/);
  });

  it('builds a valid package: one slide a page at the design size, editable text, shapes and pictures', async () => {
    const asked: string[] = [];
    const bytes = await buildDesignPptx(doc, CREATIVE_DESIGN_SIZES.FLYER_LETTER, 'Summer camp flyer', async e => { asked.push(e.id); return png; });
    const files = unzip(bytes);
    expect([...files.keys()]).toEqual(expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide2.xml',
      'ppt/slideMasters/slideMaster1.xml', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/theme/theme1.xml', 'ppt/media/image1.png', 'ppt/media/image2.png']));
    expect(asked).toEqual(['i', 'q']);
    expect(text(files, 'ppt/presentation.xml')).toContain('<p:sldSz cx="7772400" cy="10058400"/>'); // 8.5 x 11 in
    const s1 = text(files, 'ppt/slides/slide1.xml');
    expect(s1).toContain('<a:t>Summer &lt;camp&gt; &amp; &quot;fun&quot;</a:t>');
    expect(s1).toContain('<a:t>Ages 6-12</a:t>');
    expect(s1).toContain('typeface="Montserrat"'); expect(s1).toContain('sz="4800" b="1"'); expect(s1).toContain('algn="ctr"');
    expect(s1).toContain('<a:srgbClr val="102030"/>');
    expect(s1).toContain('prst="roundRect"'); expect(s1).toContain('rot="900000"'); expect(s1).toContain('<a:alpha val="50000"/>');
    expect(s1).toContain('prst="ellipse"'); expect(s1).toContain('flipH="1"');
    expect(s1.match(/<p:pic>/g)).toHaveLength(2);
    expect(text(files, 'ppt/slides/_rels/slide1.xml.rels')).toContain('Target="../media/image2.png"');
    expect(text(files, '[Content_Types].xml')).toContain('/ppt/slides/slide2.xml');
    for (const [name, data] of files) if (name.endsWith('.xml') || name.endsWith('.rels')) {
      const body = new TextDecoder().decode(data);
      expect(wellFormed(body), name).toBe(true);
    }
    if (process.env.HON_PPTX_SAMPLE_DIR) writeFileSync(`${process.env.HON_PPTX_SAMPLE_DIR}/unit.pptx`, bytes);
  });

  it('screen designs use pixels and every template builds', async () => {
    const files = unzip(await buildDesignPptx(templateDocument(TEMPLATE_IDS[0]!, 'SOCIAL_SQUARE', 'en'), CREATIVE_DESIGN_SIZES.SOCIAL_SQUARE, 'Square', async () => null));
    expect(text(files, 'ppt/presentation.xml')).toContain('<p:sldSz cx="10287000" cy="10287000"/>'); // 1080 px at 96 dpi
    for (const id of TEMPLATE_IDS) {
      const bytes = await buildDesignPptx(templateDocument(id, 'FLYER_LETTER', 'ko'), CREATIVE_DESIGN_SIZES.FLYER_LETTER, id, async () => png);
      expect(unzip(bytes).has('ppt/slides/slide1.xml')).toBe(true);
      if (process.env.HON_PPTX_SAMPLE_DIR && id === TEMPLATE_IDS[2]) writeFileSync(`${process.env.HON_PPTX_SAMPLE_DIR}/${id}.pptx`, bytes);
    }
  });

  it('the zip writer stores names in UTF-8 with correct sizes', () => {
    const files = unzip(zipStore([['a.txt', new TextEncoder().encode('hello')], ['한.txt', new Uint8Array(0)]]));
    expect(new TextDecoder().decode(files.get('a.txt'))).toBe('hello'); expect(files.get('한.txt')!.length).toBe(0);
  });
});
