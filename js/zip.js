// Minimal dependency-free ZIP (store + read/deflate) for the self-contained
// management export (docs/FEATURES_V14.md §15).
//
// Export writes a "stored" (uncompressed) archive; import additionally accepts
// ordinary deflated ZIPs produced by Finder/Explorer (`DecompressionStream`
// with `deflate-raw`). Numbers are little-endian; names are UTF-8 with the
// language-encoding flag set so non-ASCII attachment names survive.

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

/** Refuse pathological archives before allocating them in memory. */
export const ZIP_LIMITS = Object.freeze({
  maxEntries: 500,
  maxEntryBytes: 24 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
});

function crc32Table() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
}
const CRC_TABLE = crc32Table();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const time = ((date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)) & 0xffff;
  const day = (((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff;
  return { time, day };
}

function utf8(text) {
  return new TextEncoder().encode(String(text));
}

/**
 * Build a ZIP archive from `entries: [{ name, data: Uint8Array }]`.
 * @returns {Uint8Array}
 */
export function createZip(entries, { now = new Date() } = {}) {
  if (!Array.isArray(entries) || !entries.length) throw new Error('Nothing to archive');
  if (entries.length > ZIP_LIMITS.maxEntries) throw new Error('Too many files for one archive');
  const { time, day } = dosDateTime(now);
  const chunks = [];
  const central = [];
  let offset = 0;
  let total = 0;
  for (const entry of entries) {
    const name = String(entry?.name || '').trim();
    const data = entry?.data instanceof Uint8Array ? entry.data : new Uint8Array(entry?.data || []);
    if (!name) throw new Error('Archive entry without a name');
    if (data.length > ZIP_LIMITS.maxEntryBytes) throw new Error(`“${name}” is too large for the export`);
    total += data.length;
    if (total > ZIP_LIMITS.maxTotalBytes) throw new Error('The export exceeds the size limit');
    const nameBytes = utf8(name);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, LOCAL_SIG, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, FLAG_UTF8, true);
    lv.setUint16(8, METHOD_STORE, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, day, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    chunks.push(local, data);
    central.push({ nameBytes, crc, size: data.length, offset });
    offset += local.length + data.length;
  }
  const centralStart = offset;
  for (const item of central) {
    const header = new Uint8Array(46 + item.nameBytes.length);
    const dv = new DataView(header.buffer);
    dv.setUint32(0, CENTRAL_SIG, true);
    dv.setUint16(4, 20, true); // made by: MS-DOS, version 2.0
    dv.setUint16(6, 20, true); // version needed
    dv.setUint16(8, FLAG_UTF8, true);
    dv.setUint16(10, METHOD_STORE, true);
    dv.setUint16(12, time, true);
    dv.setUint16(14, day, true);
    dv.setUint32(16, item.crc, true);
    dv.setUint32(20, item.size, true);
    dv.setUint32(24, item.size, true);
    dv.setUint16(28, item.nameBytes.length, true);
    dv.setUint16(30, 0, true); // extra
    dv.setUint16(32, 0, true); // comment
    dv.setUint16(34, 0, true); // disk
    dv.setUint16(36, 0, true); // internal attrs
    dv.setUint32(38, 0, true); // external attrs
    dv.setUint32(42, item.offset, true);
    header.set(item.nameBytes, 46);
    chunks.push(header);
    offset += header.length;
  }
  const centralSize = offset - centralStart;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIG, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralStart, true);
  ev.setUint16(20, 0, true);
  chunks.push(eocd);
  const out = new Uint8Array(offset + eocd.length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** True when the buffer starts like a ZIP archive (local header or empty-archive EOCD). */
export function isZipBytes(bytes) {
  if (!bytes || bytes.length < 4) return false;
  const sig = bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24);
  return sig === LOCAL_SIG || sig === EOCD_SIG;
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('This browser cannot read compressed ZIP files — re-export as “stored” or update the browser.');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Parse a ZIP archive into `[{ name, data: Uint8Array }]`.
 * Supports stored and deflated entries; refuses encrypted archives and limits.
 */
export async function readZip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 22) throw new Error('Not a ZIP file');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a ZIP file (missing central directory)');
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (count > ZIP_LIMITS.maxEntries) throw new Error('Too many files in the archive');
  if (centralOffset + centralSize > bytes.length) throw new Error('Corrupt ZIP (central directory out of range)');
  const entries = [];
  let at = centralOffset;
  let total = 0;
  const decoder = new TextDecoder();
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== CENTRAL_SIG) throw new Error('Corrupt ZIP (bad entry)');
    const method = view.getUint16(at + 10, true);
    const flags = view.getUint16(at + 8, true);
    const crc = view.getUint32(at + 16, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (flags & 0x1) throw new Error('Encrypted ZIP entries are not supported');
    if (size > ZIP_LIMITS.maxEntryBytes) throw new Error(`“${name}” is too large to import`);
    total += size;
    if (total > ZIP_LIMITS.maxTotalBytes) throw new Error('The archive exceeds the import size limit');
    if (localOffset + 30 > bytes.length) throw new Error('Corrupt ZIP (entry out of range)');
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compressedSize > bytes.length) throw new Error('Corrupt ZIP (truncated entry)');
    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === METHOD_STORE) data = raw.slice();
    else if (method === METHOD_DEFLATE) data = await inflateRaw(raw);
    else throw new Error(`Unsupported ZIP compression method ${method}`);
    if (data.length !== size) throw new Error(`Corrupt ZIP entry “${name}”`);
    /* eslint-disable no-bitwise */
    if ((crc >>> 0) !== crc32(data)) throw new Error(`Corrupt ZIP entry “${name}” (checksum)`);
    entries.push({ name, data });
  }
  return entries;
}
