import type { CreativeDesignDocument, CreativeDesignElement, CreativeDesignFont, CreativeDesignSize } from '@hon/contracts';

/**
 * C1b: the design as a PowerPoint file for "Open in Canva". Canva makes a new design from it with the words as real,
 * editable text boxes and the shapes as shapes; photos and QR codes go in as pictures. Units: print designs are in points,
 * screen designs in pixels (96 per inch). Nothing here touches the network: the editor sends the bytes to HON's API.
 */
export type PptxPicture = { png: Uint8Array; width: number; height: number };
/** Draws one photo or QR element (cropped and rotated as on the canvas is not needed: PowerPoint rotates it) as a PNG. */
export type PptxRasterize = (element: Extract<CreativeDesignElement, { kind: 'image' | 'qr' }>) => Promise<PptxPicture | null>;

/** PowerPoint font names for the designer fonts (the shipped open-licence fonts by their own names). */
export const PPTX_FONTS: Readonly<Record<CreativeDesignFont, string>> = {
  SANS: 'Arial', SERIF: 'Georgia', DISPLAY: 'Impact', ROUNDED: 'Trebuchet MS', HANDWRITING: 'Comic Sans MS', MONO: 'Courier New',
  MONTSERRAT: 'Montserrat', POPPINS: 'Poppins', OSWALD: 'Oswald', BEBAS: 'Bebas Neue', ANTON: 'Anton', ARCHIVO_BLACK: 'Archivo Black',
  PLAYFAIR: 'Playfair Display', MERRIWEATHER: 'Merriweather', RALEWAY: 'Raleway', NUNITO: 'Nunito', ROBOTO_SLAB: 'Roboto Slab',
  MARKER: 'Permanent Marker', PACIFICO: 'Pacifico', DANCING: 'Dancing Script', LOBSTER: 'Lobster', BANGERS: 'Bangers',
};

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');
const hex = (c: string) => /^#[0-9A-Fa-f]{6}$/.test(c) ? c.slice(1).toUpperCase() : '000000';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** Builds the .pptx bytes for every page of the design. */
export async function buildDesignPptx(doc: CreativeDesignDocument, size: CreativeDesignSize, name: string, rasterize: PptxRasterize): Promise<Uint8Array> {
  const emu = size.medium === 'PRINT' ? 12700 : 9525, pt = size.medium === 'PRINT' ? 1 : 0.75;
  const E = (v: number) => Math.round(v * emu);
  const files: [string, Uint8Array | string][] = [];
  const media: string[] = [];
  const slideXml: string[] = [];
  for (const [index, page] of doc.pages.entries()) {
    const rels: string[] = [`<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`];
    const shapes: string[] = [];
    let nextId = 2;
    for (const e of page.elements) {
      const id = nextId++, nm = xml(`${e.kind} ${id}`);
      const rot = e.rotation ? ` rot="${Math.round((((e.rotation % 360) + 360) % 360) * 60000)}"` : '';
      const alpha = e.opacity < 1 ? `<a:alpha val="${Math.round(Math.max(0, e.opacity) * 100000)}"/>` : '';
      const color = (c: string) => `<a:srgbClr val="${hex(c)}">${alpha}</a:srgbClr>`;
      const fill = (c: string | null) => c ? `<a:solidFill>${color(c)}</a:solidFill>` : '<a:noFill/>';
      const stroke = (c: string | null, w: number) => c && w > 0 ? `<a:ln w="${E(w)}"><a:solidFill>${color(c)}</a:solidFill></a:ln>` : '<a:ln><a:noFill/></a:ln>';
      const box = `<a:off x="${E(e.x)}" y="${E(e.y)}"/><a:ext cx="${E(Math.max(e.w, 0.01))}" cy="${E(Math.max(e.h, 0.01))}"/>`;
      if (e.kind === 'text') {
        const run = `<a:rPr lang="en-US" sz="${Math.max(100, Math.min(400000, Math.round(e.size * pt * 100)))}" b="${e.bold ? 1 : 0}" i="${e.italic ? 1 : 0}" dirty="0">`
          + `<a:solidFill>${color(e.color)}</a:solidFill><a:latin typeface="${xml(PPTX_FONTS[e.font] ?? 'Arial')}"/><a:ea typeface="${xml(PPTX_FONTS[e.font] ?? 'Arial')}"/></a:rPr>`;
        const algn = e.align === 'center' ? 'ctr' : e.align === 'right' ? 'r' : 'l';
        const paras = e.text.split('\n').map(line => `<a:p><a:pPr algn="${algn}"><a:lnSpc><a:spcPct val="${Math.round(e.lineHeight * 100000)}"/></a:lnSpc></a:pPr>`
          + (line ? `<a:r>${run}<a:t>${xml(line)}</a:t></a:r>` : '') + `<a:endParaRPr lang="en-US" sz="${Math.max(100, Math.round(e.size * pt * 100))}"/></a:p>`).join('');
        shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${nm}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm${rot}>${box}</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
          + `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`);
      } else if (e.kind === 'rect' || e.kind === 'ellipse') {
        const r = e.kind === 'rect' ? Math.min(e.radius, e.w / 2, e.h / 2) : 0;
        const geom = e.kind === 'ellipse' ? '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>'
          : r > 0 ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${Math.round(Math.min(50000, (r / Math.max(0.01, Math.min(e.w, e.h))) * 100000))}"/></a:avLst></a:prstGeom>`
          : '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
        shapes.push(`<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${nm}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm${rot}>${box}</a:xfrm>${geom}${fill(e.fill)}${stroke(e.stroke, e.strokeWidth)}</p:spPr></p:sp>`);
      } else if (e.kind === 'line') {
        const flips = `${e.w < 0 ? ' flipH="1"' : ''}${e.h < 0 ? ' flipV="1"' : ''}`;
        shapes.push(`<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="${nm}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm${rot}${flips}>`
          + `<a:off x="${E(Math.min(e.x, e.x + e.w))}" y="${E(Math.min(e.y, e.y + e.h))}"/><a:ext cx="${E(Math.abs(e.w))}" cy="${E(Math.abs(e.h))}"/></a:xfrm>`
          + `<a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="${E(e.strokeWidth)}" cap="rnd"><a:solidFill>${color(e.stroke)}</a:solidFill></a:ln></p:spPr></p:cxnSp>`);
      } else {
        const picture = await rasterize(e);
        if (!picture) continue;
        const file = `image${media.length + 1}.png`, rid = `rId${rels.length + 1}`;
        media.push(file); files.push([`ppt/media/${file}`, picture.png]);
        rels.push(`<Relationship Id="${rid}" Type="${REL}/image" Target="../media/${file}"/>`);
        const fade = e.opacity < 1 ? `<a:alphaModFix amt="${Math.round(Math.max(0, e.opacity) * 100000)}"/>` : '';
        shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${nm}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>`
          + `<p:blipFill><a:blip r:embed="${rid}">${fade}</a:blip><a:stretch><a:fillRect/></a:stretch></p:blipFill>`
          + `<p:spPr><a:xfrm${rot}>${box}</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
      }
    }
    const n = index + 1;
    slideXml.push(`ppt/slides/slide${n}.xml`);
    files.push([`ppt/slides/slide${n}.xml`, `${HEAD}<p:sld ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${hex(page.background)}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`
      + `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`]);
    files.push([`ppt/slides/_rels/slide${n}.xml.rels`, `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`]);
  }
  const W = E(size.width), H = E(size.height);
  const slides = doc.pages.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('');
  const presRels = [`<Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    ...doc.pages.map((_, i) => `<Relationship Id="rId${i + 2}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`),
    `<Relationship Id="rId${doc.pages.length + 2}" Type="${REL}/theme" Target="theme/theme1.xml"/>`].join('');
  const ct = ['<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>', '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="png" ContentType="image/png"/>',
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    ...slideXml.map(p => `<Override PartName="/${p}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`)].join('');
  const emptyTree = '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree>';
  const all: [string, Uint8Array | string][] = [
    ['[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${ct}</Types>`],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>`
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'],
    ['docProps/core.xml', `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml([...name].slice(0, 100).join(''))}</dc:title><dc:creator>HON OS</dc:creator></cp:coreProperties>`],
    ['ppt/presentation.xml', `${HEAD}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides}</p:sldIdLst>`
      + `<p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="${H}" cy="${W}"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`],
    ['ppt/slideMasters/slideMaster1.xml', `${HEAD}<p:sldMaster ${NS}><p:cSld>${emptyTree}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`
      + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>'],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`
      + `<Relationship Id="rId2" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`],
    ['ppt/slideLayouts/slideLayout1.xml', `${HEAD}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank">${emptyTree}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`],
    ['ppt/theme/theme1.xml', THEME],
    ...files,
  ];
  return zipStore(all.map(([path, data]) => [path, typeof data === 'string' ? new TextEncoder().encode(data) : data]));
}

const clr = (n: string, v: string) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
const font = (face: string) => `<a:latin typeface="${face}"/><a:ea typeface=""/><a:cs typeface=""/>`;
const THEME = `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="HON"><a:themeElements><a:clrScheme name="HON">`
  + `<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>${clr('dk2', '1F2937')}${clr('lt2', 'F3F4F6')}`
  + `${clr('accent1', 'C8102E')}${clr('accent2', '1D4ED8')}${clr('accent3', '059669')}${clr('accent4', 'D97706')}${clr('accent5', '7C3AED')}${clr('accent6', '0891B2')}${clr('hlink', '1D4ED8')}${clr('folHlink', '7C3AED')}</a:clrScheme>`
  + `<a:fontScheme name="HON"><a:majorFont>${font('Arial')}</a:majorFont><a:minorFont>${font('Arial')}</a:minorFont></a:fontScheme>`
  + '<a:fmtScheme name="HON"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>'
  + '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>'
  + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
  + '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>'
  + '</a:themeElements></a:theme>';

// ---------------------------------------------------------------------------------------------------------------------
// A stored (uncompressed) zip: PowerPoint and Canva read it; the photos inside are already compressed PNGs.

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(data: Uint8Array): number { let c = 0xffffffff; for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]!) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
export function zipStore(entries: [string, Uint8Array][]): Uint8Array {
  const enc = new TextEncoder(), parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const [path, data] of entries) {
    const name = enc.encode(path), crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
    local.setUint16(10, 0, true); local.setUint16(12, 0x21, true); local.setUint32(14, crc, true); local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true); local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true); dir.setUint16(4, 20, true); dir.setUint16(6, 20, true); dir.setUint16(8, 0x0800, true); dir.setUint16(10, 0, true);
    dir.setUint16(12, 0, true); dir.setUint16(14, 0x21, true); dir.setUint32(16, crc, true); dir.setUint32(20, data.length, true); dir.setUint32(24, data.length, true);
    dir.setUint16(28, name.length, true); dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)], out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of all) { out.set(p, at); at += p.length; }
  return out;
}
