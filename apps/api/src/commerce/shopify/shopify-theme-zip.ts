import { crc32, deflateRawSync } from 'node:zlib';

/** One file of a zip: a forward-slash path relative to the zip root and its bytes. */
export interface ZipEntry { name: string; data: Buffer }

// A fixed timestamp (2026-01-01 00:00:00) so the same input always gives the same bytes.
const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const SAFE_NAME = /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._\-/]{1,200}$/;

/**
 * A plain zip archive (deflate, UTF-8 names, no zip64). Enough for a Shopify theme: a few hundred small files.
 * Names must be simple relative paths; anything else (absolute, "..", odd characters, duplicates) is refused.
 */
export function buildZip(entries: readonly ZipEntry[]): Buffer {
  if (entries.length === 0 || entries.length > 5000) throw new Error('ZIP_ENTRIES_INVALID');
  const seen = new Set<string>(), parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const e of [...entries].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!SAFE_NAME.test(e.name) || seen.has(e.name.toLowerCase())) throw new Error('ZIP_NAME_INVALID');
    seen.add(e.name.toLowerCase());
    const name = Buffer.from(e.name, 'utf8'), crc = crc32(e.data);
    const deflated = deflateRawSync(e.data, { level: 9 });
    const stored = deflated.length >= e.data.length, body = stored ? e.data : deflated;
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);                 // version needed: 2.0
    common.writeUInt16LE(0x0800, 2);             // names are UTF-8
    common.writeUInt16LE(stored ? 0 : 8, 4);     // stored or deflate
    common.writeUInt16LE(DOS_TIME, 6);
    common.writeUInt16LE(DOS_DATE, 8);
    common.writeUInt32LE(crc, 10);
    common.writeUInt32LE(body.length, 14);
    common.writeUInt32LE(e.data.length, 18);
    common.writeUInt16LE(name.length, 22);
    common.writeUInt16LE(0, 24);                 // no extra field
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), common, name, body]);
    const tail = Buffer.alloc(14);               // comment length, disk, internal attrs, external attrs
    tail.writeUInt32LE(offset, 10);              // where the local header starts
    central.push(Buffer.concat([Buffer.from([0x50, 0x4b, 0x01, 0x02, 20, 0]), common, tail, name]));
    parts.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  if (offset + directory.length > 0xfffffff0) throw new Error('ZIP_TOO_LARGE');
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}
