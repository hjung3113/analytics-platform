import {
  LOG_ARCHIVE_ENTRY_MAX_BYTES, LOG_ARCHIVE_MAX_BYTES, LOG_ARCHIVE_MAX_ENTRIES, LOG_ARCHIVE_MAX_RATIO,
  LOG_ARCHIVE_TOTAL_MAX_BYTES, type LogArchiveEntry, type LogArchiveInspection, type LogArchiveRefusal,
  logArchiveExtension, validLogArchiveEntryName,
} from './log-archive.js';

export { ROUND_LOG_MAX_FILES, ROUND_LOG_MAX_COMPRESSED_BYTES, LOG_ARCHIVE_TOTAL_MAX_BYTES,
  roundLogBudgetCutoff, roundLogFileRef, roundLogFileResult, roundLogFiles, roundLogRefusal, roundLogSampleSet, roundLogUpload,
  type RoundLogFile, type RoundLogFileDeleteInput, type RoundLogFileDeleteReceipt, type RoundLogFileList,
  type RoundLogInspectRow, type RoundLogUpload } from './log-archive.js';
export { LOG_ARCHIVE_ENTRY_MAX_BYTES, LOG_ARCHIVE_MAX_BYTES, LOG_ARCHIVE_MIME_TYPES, logArchiveExtension, validLogArchiveEntryName } from './log-archive.js';
export type { LogArchiveEntry, LogArchiveInspection, LogArchiveRefusal } from './log-archive.js';

export { parseRoundLogFileRef, readRoundLogWindow } from '../round-log-entry-preview.js';

const ZIP_END = 0x06054b50;
const ZIP64_END = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_LOCATOR_BYTES = 20;
const ZIP64_END_MIN_BYTES = 56;
const ZIP64_EXTRA = 1;
const ZIP_PKWARE_UNIX_EXTRA = 0x000d;
const ZIP_ASI_UNIX_EXTRA = 0x756e;
const ZIP_UNICODE_PATH_EXTRA = 0x7075;
const ZIP_DESCRIPTOR = 0x08074b50;
const ZIP_DESCRIPTOR_FLAG = 0x0008;
const U32_MAX = 0xffffffff;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_LOCAL = 0x04034b50;
const END_BYTES = 22;
const CENTRAL_BYTES = 46;
const LOCAL_BYTES = 30;
const U16_MAX = 0xffff;
const ZIP_ENCRYPTION_FLAGS = 0x2041;
const ZIP_DIRECTORY_BIT = 0x10;
const UNIX_FILE_TYPE = 0xf000;
const UNIX_DIRECTORY = 0x4000;
const UNIX_SYMLINK = 0xa000;
const STORED = 0;
const DEFLATE = 8;
const CHUNK_BYTES = 16 * 1024;
const BOM_UTF8 = [0xef, 0xbb, 0xbf];
const BOM_UTF16 = [[0xff, 0xfe], [0xfe, 0xff]];
const NESTED_SIGNATURES = [
  [0x1f, 0x8b], [0x50, 0x4b, 3, 4], [0x50, 0x4b, 5, 6], [0x50, 0x4b, 7, 8],
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c], [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0], [0x42, 0x5a, 0x68],
  [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07], [0x28, 0xb5, 0x2f, 0xfd], [0x04, 0x22, 0x4d, 0x18], [0x1f, 0x9d],
];
const NESTED_EXTENSIONS = /\.(?:gz|zip|tgz|7z|rar|xz|bz2|tar|zst)$/i;
// POSIX tar identifies the header at offset 257. Retain only this small prefix for content sniffing.
const TAR_MAGIC_OFFSET = 257;
const TAR_MAGIC = [0x75, 0x73, 0x74, 0x61, 0x72];
const HEAD_BYTES = TAR_MAGIC_OFFSET + TAR_MAGIC.length;

type Digest = { update(bytes: Uint8Array): void; digest(): string };
type InspectionIO = {
  inflate(bytes: Uint8Array, format: 'deflate-raw'): AsyncIterable<Uint8Array>;
  decodeName(bytes: Uint8Array): string;
  hash(): Digest;
  checkAbort(): void;
};
export type LogArchiveInspectionLimits = { entryBytes: number; totalBytes: number };

class Refusal extends Error {
  constructor(readonly reason: LogArchiveRefusal) { super(reason); }
}

const refuse = (reason: LogArchiveRefusal): never => { throw new Refusal(reason); };
const startsWith = (bytes: Uint8Array, signature: readonly number[] | Uint8Array, offset = 0) =>
  signature.every((byte, i) => bytes[offset + i] === byte);

type ZipEntry = {
  name: string;
  rawName: Uint8Array;
  offset: number;
  flags: number;
  compressedBytes: number;
  inflatedBytes: number;
  method: number;
  crc: number;
  directory: boolean;
};

function zipUint64(view: DataView, offset: number): number {
  const value = Number(view.getBigUint64(offset, true));
  return Number.isSafeInteger(value) ? value : refuse('invalid_archive');
}

function zipDirectory(view: DataView) {
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  let end = view.byteLength - END_BYTES;
  const earliest = Math.max(0, end - U16_MAX);
  while (end >= earliest && (u32(end) !== ZIP_END || end + END_BYTES + u16(end + 20) !== view.byteLength)) end--;
  if (end < earliest || u32(end + 4) !== 0) refuse('invalid_archive');

  const diskCount = u16(end + 8);
  const count = u16(end + 10);
  const size = u32(end + 12);
  const start = u32(end + 16);
  const locator = end - ZIP64_LOCATOR_BYTES;
  if (locator < 0 || u32(locator) !== ZIP64_LOCATOR) {
    if (diskCount !== count || count === U16_MAX || size === U32_MAX || start === U32_MAX) refuse('invalid_archive');
    return { count, size, start, end };
  }

  if (locator < ZIP64_END_MIN_BYTES || u32(locator + 4) !== 0 || u32(locator + 16) !== 1) refuse('invalid_archive');
  const wide = zipUint64(view, locator + 8);
  if (wide > locator - ZIP64_END_MIN_BYTES || u32(wide) !== ZIP64_END ||
      zipUint64(view, wide + 4) !== locator - wide - 12 || u32(wide + 16) !== 0 || u32(wide + 20) !== 0 ||
      view.getBigUint64(wide + 24, true) !== view.getBigUint64(wide + 32, true)) refuse('invalid_archive');

  const resolved = {
    count: zipUint64(view, wide + 32), size: zipUint64(view, wide + 40), start: zipUint64(view, wide + 48), end: wide,
  };
  if ((diskCount !== U16_MAX && diskCount !== resolved.count) ||
      (count !== U16_MAX && count !== resolved.count) ||
      (size !== U32_MAX && size !== resolved.size) ||
      (start !== U32_MAX && start !== resolved.start)) refuse('invalid_archive');
  return resolved;
}

function zipExtra(bytes: Uint8Array, view: DataView, name: Uint8Array, start: number, end: number) {
  let wide: DataView | undefined;
  let hasUnicodePath = false;
  for (let offset = start; offset < end;) {
    const payload = offset + 4;
    if (payload > end) refuse('invalid_archive');
    const next = payload + view.getUint16(offset + 2, true);
    if (next > end) refuse('invalid_archive');
    switch (view.getUint16(offset, true)) {
      case ZIP64_EXTRA:
        if (wide) refuse('invalid_archive');
        wide = new DataView(view.buffer, view.byteOffset + payload, next - payload);
        break;
      case ZIP_PKWARE_UNIX_EXTRA:
        // Its fixed fields end before any link target or device data.
        if (next - payload < 12) refuse('invalid_archive');
        if (next - payload > 12) refuse('symlink_entry');
        break;
      case ZIP_ASI_UNIX_EXTRA:
        // ASi can supply its own Unix mode (after the CRC) and append a link target.
        if (next - payload < 14) refuse('invalid_archive');
        if ((view.getUint16(payload + 4, true) & UNIX_FILE_TYPE) === UNIX_SYMLINK || next - payload > 14) refuse('symlink_entry');
        break;
      case ZIP_UNICODE_PATH_EXTRA: {
        // Other readers may prefer the Unicode path over the raw filename. Both must identify the same entry.
        const pathStart = payload + 5; // Version and CRC-32 of the raw name.
        if (hasUnicodePath || pathStart > next || bytes[payload] !== 1 ||
            view.getUint32(payload + 1, true) !== crc32(name) ||
            next - pathStart !== name.length || !startsWith(bytes, name, pathStart)) refuse('invalid_archive');
        hasUnicodePath = true;
        break;
      }
    }
    offset = next;
  }
  return wide;
}

function zipCentralValues(extra: DataView | undefined, fields: readonly number[]) {
  let at = 0;
  const values = fields.map(value => {
    if (value !== U32_MAX) return value;
    if (!extra || at + 8 > extra.byteLength) return refuse('invalid_archive');
    const wide = zipUint64(extra, at);
    at += 8;
    return wide;
  });
  if (extra && at !== extra.byteLength) refuse('invalid_archive');
  return values;
}

function checkZipLocalValues(view: DataView, entry: ZipEntry, local: DataView | undefined, dataEnd: number, bound: number) {
  const { offset, flags, crc, compressedBytes, inflatedBytes } = entry;
  const descriptor = (flags & ZIP_DESCRIPTOR_FLAG) !== 0;
  const localCrc = view.getUint32(offset + 14, true);
  if (localCrc !== crc && !(descriptor && localCrc === 0)) refuse('invalid_archive');

  const localSizes = [view.getUint32(offset + 22, true), view.getUint32(offset + 18, true)];
  if (local && local.byteLength !== 16) refuse('invalid_archive');
  for (const [index, expected] of [inflatedBytes, compressedBytes].entries()) {
    const classic = localSizes[index];
    if (classic !== U32_MAX && classic !== expected && !(descriptor && classic === 0)) refuse('invalid_archive');
    if (local) {
      const value = zipUint64(local, index * 8);
      if (value !== expected && !(descriptor && value === 0 && (classic === 0 || classic === U32_MAX))) refuse('invalid_archive');
    } else if (classic === U32_MAX) {
      refuse('invalid_archive');
    }
  }

  const length = bound - dataEnd;
  if (!descriptor) {
    if (length !== 0) refuse('invalid_archive');
    return;
  }

  // A ZIP data descriptor may omit its signature and use either 32-bit or 64-bit sizes.
  const signed = length === 16 || length === 24;
  const wide = length === 20 || length === 24;
  if ((length !== 12 && !signed && !wide) || (local && !wide) ||
      (signed && view.getUint32(dataEnd, true) !== ZIP_DESCRIPTOR)) refuse('invalid_archive');
  const at = dataEnd + (signed ? 4 : 0);
  const sizeAt = (position: number) => wide ? zipUint64(view, position) : view.getUint32(position, true);
  if (view.getUint32(at, true) !== crc || sizeAt(at + 4) !== compressedBytes ||
      sizeAt(at + (wide ? 12 : 8)) !== inflatedBytes) refuse('invalid_archive');
}

function zipBodies(bytes: Uint8Array, decode: InspectionIO['decodeName']) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const { count, size, start, end } = zipDirectory(view);
  if (count > LOG_ARCHIVE_MAX_ENTRIES) refuse('too_many_entries');
  if (start > end || size !== end - start) refuse('invalid_archive');

  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  let offset = start;
  for (let i = 0; i < count; i++) {
    if (offset + CENTRAL_BYTES > end || u32(offset) !== ZIP_CENTRAL || u16(offset + 34) !== 0) refuse('invalid_archive');
    const flags = u16(offset + 8);
    if (flags & ZIP_ENCRYPTION_FLAGS) refuse('encrypted_entry');
    const method = u16(offset + 10);
    if (method !== STORED && method !== DEFLATE) refuse('invalid_archive');
    const attributes = u32(offset + 38);
    const fileType = (attributes >>> 16) & UNIX_FILE_TYPE;
    if (fileType === UNIX_SYMLINK) refuse('symlink_entry');
    const nameStart = offset + CENTRAL_BYTES;
    const nameEnd = nameStart + u16(offset + 28);
    const extraEnd = nameEnd + u16(offset + 30);
    const next = extraEnd + u16(offset + 32);
    if (next > end) refuse('invalid_archive');
    const rawName = bytes.subarray(nameStart, nameEnd);
    const name = decode(rawName);
    if (!validLogArchiveEntryName(name) || names.has(name)) refuse('entry_name_invalid');
    names.add(name);
    const extra = zipExtra(bytes, view, rawName, nameEnd, extraEnd);
    const [inflatedBytes, compressedBytes, localOffset] = zipCentralValues(extra, [
      u32(offset + 24), u32(offset + 20), u32(offset + 42),
    ]);
    if (inflatedBytes === undefined || compressedBytes === undefined || localOffset === undefined) return refuse('invalid_archive');
    entries.push({
      name, rawName, offset: localOffset, flags, method, crc: u32(offset + 16), compressedBytes, inflatedBytes,
      directory: name.endsWith('/') || fileType === UNIX_DIRECTORY || (attributes & ZIP_DIRECTORY_BIT) !== 0,
    });
    offset = next;
  }
  if (offset !== end) refuse('invalid_archive');

  // Every byte before the directory belongs to one indexed local record.
  const byOffset = [...entries].sort((a, b) => a.offset - b.offset);
  const bodies = new Map<number, Uint8Array>();
  if ((byOffset[0]?.offset ?? start) !== 0) refuse('invalid_archive');
  for (const [i, entry] of byOffset.entries()) {
    const { offset } = entry;
    const bound = byOffset[i + 1]?.offset ?? start;
    if (bound > start || offset > bound - LOCAL_BYTES || u32(offset) !== ZIP_LOCAL) refuse('invalid_archive');
    const flags = u16(offset + 6);
    if (flags & ZIP_ENCRYPTION_FLAGS) refuse('encrypted_entry');
    const nameStart = offset + LOCAL_BYTES;
    const nameEnd = nameStart + u16(offset + 26);
    const dataStart = nameEnd + u16(offset + 28);
    if (flags !== entry.flags || u16(offset + 8) !== entry.method || entry.compressedBytes > bound - dataStart ||
        nameEnd - nameStart !== entry.rawName.length || !startsWith(bytes, entry.rawName, nameStart)) refuse('invalid_archive');
    const extra = zipExtra(bytes, view, entry.rawName, nameEnd, dataStart);
    const dataEnd = dataStart + entry.compressedBytes;
    checkZipLocalValues(view, entry, extra, dataEnd, bound);
    bodies.set(offset, bytes.subarray(dataStart, dataEnd));
  }
  return entries.map(entry => {
    const body = bodies.get(entry.offset);
    if (!body) return refuse('invalid_archive');
    return { ...entry, body };
  });
}

// CRC-32 over the actual output, independent of the compressor's declared length.
const CRC_START = 0xffffffff;
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});
const crcByte = (crc: number, byte: number) => (crc >>> 8) ^ (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0);
const finishCrc = (crc: number) => (crc ^ CRC_START) >>> 0;

function crc32(bytes: Uint8Array) {
  let crc = CRC_START;
  for (const byte of bytes) crc = crcByte(crc, byte);
  return finishCrc(crc);
}

// RFC 1952 framing. Both hosts inflate only the DEFLATE span and require it to be consumed in full,
// which makes the policy exactly one gzip member, with no padding or concatenated member.
function gzipBody(bytes: Uint8Array, view: DataView) {
  const HEADER_BYTES = 10;
  const TRAILER_BYTES = 8;
  const HEADER_CRC = 0x02;
  const EXTRA = 0x04;
  const FILENAME = 0x08;
  const COMMENT = 0x10;
  const RESERVED_FLAGS = 0xe0;
  const end = bytes.length - TRAILER_BYTES;
  const flags = bytes[3] ?? 0;
  if (end <= HEADER_BYTES || flags & RESERVED_FLAGS) refuse('invalid_archive');
  let start = HEADER_BYTES;
  if (flags & EXTRA) {
    if (start + 2 > end) refuse('invalid_archive');
    start += 2 + view.getUint16(start, true);
  }
  for (const flag of [FILENAME, COMMENT]) {
    if ((flags & flag) === 0) continue;
    while (start < end && bytes[start] !== 0) start++;
    if (start >= end) refuse('invalid_archive');
    start++;
  }
  if (flags & HEADER_CRC) {
    if (start + 2 > end || (crc32(bytes.subarray(0, start)) & 0xffff) !== view.getUint16(start, true)) refuse('invalid_archive');
    start += 2;
  }
  if (start >= end) refuse('invalid_archive');
  return { body: bytes.subarray(start, end), crc: view.getUint32(end, true), inflatedBytes: view.getUint32(end + 4, true) };
}

function* chunks(bytes: Uint8Array) {
  for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) yield bytes.subarray(offset, offset + CHUNK_BYTES);
}

/** Open one known entry from already inspected, immutable compressed bytes (the in-memory mock store). */
export function openInspectedArchiveEntry(
  filename: string, bytes: Uint8Array, entryName: string, io: Pick<InspectionIO, 'inflate' | 'decodeName'>,
): AsyncIterable<Uint8Array> | Iterable<Uint8Array> | null {
  switch (logArchiveExtension(filename)) {
    case '.gz': {
      if (filename !== entryName) return null;
      const gzip = gzipBody(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      return io.inflate(gzip.body, 'deflate-raw');
    }
    case '.zip': {
      const entry = zipBodies(bytes, io.decodeName).find(item => !item.directory && item.name === entryName);
      if (!entry) return null;
      return entry.method === STORED ? chunks(entry.body) : io.inflate(entry.body, 'deflate-raw');
    }
    case undefined:
    default: return null;
  }
}

function checkHead(head: Uint8Array) {
  if (NESTED_SIGNATURES.some(signature => startsWith(head, signature)) || startsWith(head, TAR_MAGIC, TAR_MAGIC_OFFSET)) {
    refuse('nested_archive');
  }
  if (BOM_UTF16.some(signature => startsWith(head, signature))) refuse('unsupported_text');
}

/** The shared streaming scanner. Host adapters supply bounded inflation and the digest implementation. */
export async function inspectArchiveBytes(
  name: string,
  bytes: Uint8Array,
  io: InspectionIO,
  limits?: LogArchiveInspectionLimits,
): Promise<LogArchiveInspection> {
  try {
    io.checkAbort();
    if (bytes.length > LOG_ARCHIVE_MAX_BYTES) refuse('too_large');
    const extension = logArchiveExtension(name);
    if (!extension) refuse('unsupported_type');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (extension === '.gz') {
      if (!startsWith(bytes, [0x1f, 0x8b, 8])) refuse('type_mismatch');
      if (!validLogArchiveEntryName(name)) refuse('entry_name_invalid');
    } else if (bytes.length < 4 || (view.getUint32(0, true) !== ZIP_LOCAL && view.getUint32(0, true) !== ZIP_END)) {
      refuse('type_mismatch');
    }

    let total = 0;
    const entryLimit = Math.min(LOG_ARCHIVE_ENTRY_MAX_BYTES, limits?.entryBytes ?? Infinity);
    const totalLimit = Math.min(LOG_ARCHIVE_TOTAL_MAX_BYTES, limits?.totalBytes ?? Infinity);
    async function consume(
      source: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, entryName: string, compressedBytes: number, expected: { crc: number; inflatedBytes: number },
    ): Promise<Omit<LogArchiveEntry, 'order'>> {
      const digest = io.hash();
      let size = 0;
      let crc = CRC_START;
      let lineCount = 0;
      let previous = -1;
      const head = new Uint8Array(HEAD_BYTES);
      for await (const chunk of source) {
        io.checkAbort();
        const offset = size;
        size += chunk.length;
        total += chunk.length;
        if (size > entryLimit) refuse('entry_too_large');
        if (total > totalLimit) refuse('archive_too_large');
        if (size > compressedBytes * LOG_ARCHIVE_MAX_RATIO) refuse('inflate_ratio');
        if (offset < head.length) {
          head.set(chunk.subarray(0, head.length - offset), offset);
          checkHead(head.subarray(0, Math.min(size, head.length)));
        }
        if (chunk.includes(0)) refuse('unsupported_text');
        digest.update(chunk);
        for (const byte of chunk) {
          crc = crcByte(crc, byte);
          if (byte === 13 || (byte === 10 && previous !== 13)) lineCount++;
          previous = byte;
        }
      }
      if (size !== expected.inflatedBytes || finishCrc(crc) !== expected.crc) refuse('invalid_archive');
      const textStart = startsWith(head, BOM_UTF8) ? BOM_UTF8.length : 0;
      if (size > textStart && previous !== 10 && previous !== 13) lineCount++;
      return { name: entryName, sha256: digest.digest(), lineCount, inflatedBytes: size };
    }

    if (extension === '.gz') {
      const gzip = gzipBody(bytes, view);
      const entry = await consume(io.inflate(gzip.body, 'deflate-raw'), name, gzip.body.length, gzip);
      return { ok: true, entries: [{ ...entry, order: 1 }] };
    }

    const entries: LogArchiveEntry[] = [];
    for (const zip of zipBodies(bytes, io.decodeName)) {
      if (!zip.directory && NESTED_EXTENSIONS.test(zip.name)) refuse('nested_archive');
      const output = zip.method === STORED ? chunks(zip.body) : io.inflate(zip.body, 'deflate-raw');
      const entry = await consume(output, zip.name, zip.compressedBytes, zip);
      if (zip.directory) {
        if (entry.inflatedBytes !== 0) refuse('invalid_archive');
      } else {
        entries.push({ ...entry, order: entries.length + 1 });
      }
    }
    if (entries.length === 0) refuse('invalid_archive');
    return { ok: true, entries };
  } catch (err) {
    io.checkAbort();
    if (err instanceof Refusal) return { ok: false, reason: err.reason };
    // Host adapters surface invalid compressed streams and invalid filename encodings as typed refusals.
    if (err instanceof TypeError) return { ok: false, reason: 'invalid_archive' };
    throw err;
  }
}
