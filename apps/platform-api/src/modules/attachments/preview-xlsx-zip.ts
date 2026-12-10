// Seek a bounded, locally spooled ZIP. Only compressed offsets and lengths frame the input to zlib.
// Declared inflated lengths and CRCs are integrity checks after independent output accounting.
import { createReadStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';

import type { AttachmentPreviewErrorCode } from '@ap/contract-schemas';

export class XlsxRefusal extends Error {
  constructor(readonly code: AttachmentPreviewErrorCode) {
    super(code);
  }
}

export function invalidXlsx(): never {
  throw new XlsxRefusal('preview.unsupported');
}

const END_SIGNATURE = 0x06054b50;
const ZIP64_END_SIGNATURE = 0x06064b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_BYTES = 22;
const CENTRAL_BYTES = 46;
const LOCAL_BYTES = 30;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;
const ZIP64_EXTRA_ID = 1;
const ZIP64_LOCATOR_BYTES = 20;
const ZIP64_END_BYTES = 56;
const STORED = 0;
const DEFLATE = 8;
const ENCRYPTED = 1;
const INFLATE_CHUNK_BYTES = 256 * 1024;
const PREVIEW_XLSX_MAX_ZIP_ENTRIES = 4096;
const PREVIEW_XLSX_MAX_ZIP_NAME_BYTES = 1024 * 1024;

interface Entry {
  name: string;
  method: typeof STORED | typeof DEFLATE;
  crc: number;
  compressedBytes: number;
  inflatedBytes: number;
  offset: number;
}

interface LocatedEntry extends Entry { dataOffset: number }

async function readAt(file: FileHandle, offset: number, length: number): Promise<Buffer> {
  if (offset < 0 || !Number.isSafeInteger(offset)) invalidXlsx();
  const buffer = Buffer.allocUnsafe(length);
  const { bytesRead } = await file.read(buffer, 0, length, offset);
  if (bytesRead !== length) invalidXlsx();
  return buffer;
}

function uint64(buffer: Buffer, offset: number): number {
  if (offset + 8 > buffer.length) invalidXlsx();
  const value = Number(buffer.readBigUInt64LE(offset));
  if (!Number.isSafeInteger(value)) invalidXlsx();
  return value;
}

async function directory(file: FileHandle, size: number) {
  const tailStart = Math.max(0, size - END_BYTES - U16_MAX);
  const tail = await readAt(file, tailStart, size - tailStart);
  for (let i = tail.length - END_BYTES; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== END_SIGNATURE || i + END_BYTES + tail.readUInt16LE(i + 20) !== tail.length) continue;
    // OOXML is a single archive. For ZIP64 the locator precedes the regular end record.
    if (tail.readUInt32LE(i + 4) !== 0 || tail.readUInt16LE(i + 8) !== tail.readUInt16LE(i + 10)) invalidXlsx();
    const end = tailStart + i;
    const count = tail.readUInt16LE(i + 10);
    const bytes = tail.readUInt32LE(i + 12);
    const start = tail.readUInt32LE(i + 16);
    if (count !== U16_MAX && bytes !== U32_MAX && start !== U32_MAX) return { count, bytes, start, end };
    const locator = await readAt(file, end - ZIP64_LOCATOR_BYTES, ZIP64_LOCATOR_BYTES);
    if (locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE || locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) !== 1) invalidXlsx();
    const zip64End = uint64(locator, 8);
    if (zip64End > end - ZIP64_LOCATOR_BYTES - ZIP64_END_BYTES) invalidXlsx();
    const record = await readAt(file, zip64End, ZIP64_END_BYTES);
    if (record.readUInt32LE(0) !== ZIP64_END_SIGNATURE || record.readBigUInt64LE(16) !== 0n || uint64(record, 24) !== uint64(record, 32)) invalidXlsx();
    if (zip64End + 12 + uint64(record, 4) !== end - ZIP64_LOCATOR_BYTES) invalidXlsx();
    return { count: uint64(record, 32), bytes: uint64(record, 40), start: uint64(record, 48), end: zip64End };
  }
  return invalidXlsx();
}

function largeSizes(extra: Buffer, sizes: number[]): number[] {
  for (let i = 0; i + 4 <= extra.length;) {
    const start = i + 4;
    const end = start + extra.readUInt16LE(i + 2);
    if (end > extra.length) invalidXlsx();
    if (extra.readUInt16LE(i) === ZIP64_EXTRA_ID) {
      let offset = 0;
      return sizes.map(size => {
        if (size !== U32_MAX) return size;
        const value = uint64(extra.subarray(start, end), offset);
        offset += 8;
        return value;
      });
    }
    i = end;
  }
  return invalidXlsx();
}

function validWorkbookEntryName(name: string): boolean {
  return !name.startsWith('/') && !name.includes('\\') && !name.includes(':') &&
    !name.includes('\0') && !name.split('/').some(part => part === '..' || part === '.');
}

export async function zipEntries(file: FileHandle, size: number, signal: AbortSignal, validName = validWorkbookEntryName) {
  const { count, bytes, start, end } = await directory(file, size);
  if (start > end || bytes > end - start || count > Math.floor(bytes / CENTRAL_BYTES)) invalidXlsx();
  if (count > PREVIEW_XLSX_MAX_ZIP_ENTRIES) throw new XlsxRefusal('preview.too_large');
  const entries = new Map<string, Entry>();
  let offset = start;
  let nameBytes = 0;
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    if (offset + CENTRAL_BYTES > start + bytes) invalidXlsx();
    const header = await readAt(file, offset, CENTRAL_BYTES);
    const flags = header.readUInt16LE(8);
    const method = header.readUInt16LE(10);
    if (header.readUInt32LE(0) !== CENTRAL_SIGNATURE || flags & ENCRYPTED || (method !== STORED && method !== DEFLATE) || header.readUInt16LE(34) !== 0) invalidXlsx();
    const nameLength = header.readUInt16LE(28);
    const extraLength = header.readUInt16LE(30);
    const next = offset + CENTRAL_BYTES + nameLength + extraLength + header.readUInt16LE(32);
    if (!nameLength || next > start + bytes) invalidXlsx();
    nameBytes += nameLength;
    if (nameBytes > PREVIEW_XLSX_MAX_ZIP_NAME_BYTES) throw new XlsxRefusal('preview.too_large');
    const name = (await readAt(file, offset + CENTRAL_BYTES, nameLength)).toString('utf8');
    if (entries.has(name) || !validName(name)) invalidXlsx();
    const sizes = [header.readUInt32LE(24), header.readUInt32LE(20), header.readUInt32LE(42)];
    const [inflatedBytes, compressedBytes, localOffset] = sizes.includes(U32_MAX)
      ? largeSizes(await readAt(file, offset + CENTRAL_BYTES + nameLength, extraLength), sizes)
      : sizes;
    if (inflatedBytes === undefined || compressedBytes === undefined || localOffset === undefined || localOffset + LOCAL_BYTES > start) invalidXlsx();
    entries.set(name, { name, method, crc: header.readUInt32LE(16), compressedBytes, inflatedBytes, offset: localOffset });
    offset = next;
  }
  if (offset !== start + bytes) invalidXlsx();
  const sorted = [...entries.values()].sort((a, b) => a.offset - b.offset);
  const located = new Map<string, LocatedEntry>();
  for (const [i, entry] of sorted.entries()) {
    signal.throwIfAborted();
    const dataEnd = sorted[i + 1]?.offset ?? start;
    if (entry.offset + LOCAL_BYTES > dataEnd) invalidXlsx();
    const header = await readAt(file, entry.offset, LOCAL_BYTES);
    if (header.readUInt32LE(0) !== LOCAL_SIGNATURE || header.readUInt16LE(6) & ENCRYPTED || header.readUInt16LE(8) !== entry.method) invalidXlsx();
    const nameLength = header.readUInt16LE(26);
    const dataOffset = entry.offset + LOCAL_BYTES + nameLength + header.readUInt16LE(28);
    if (entry.compressedBytes > dataEnd - dataOffset ||
        (await readAt(file, entry.offset + LOCAL_BYTES, nameLength)).toString('utf8') !== entry.name) invalidXlsx();
    located.set(entry.name, { ...entry, dataOffset });
  }
  return located;
}

export function zipInflater(input: {
  archive: string;
  signal: AbortSignal;
  entryBytes: number;
  totalBytes: number;
}) {
  const { archive, signal, entryBytes, totalBytes } = input;
  let total = 0;

  return async <T = void>(entry: LocatedEntry, consume?: (source: AsyncIterable<Buffer>) => Promise<T>): Promise<T | undefined> => {
    signal.throwIfAborted();
    let count = 0;
    let crc = 0;
    const countOutput = new Transform({
      highWaterMark: INFLATE_CHUNK_BYTES,
      transform(chunk: Buffer, _encoding, callback) {
        count += chunk.length;
        total += chunk.length;
        if (count > entryBytes || total > totalBytes) {
          callback(new XlsxRefusal('preview.too_large'));
          return;
        }
        crc = crc32(chunk, crc);
        callback(null, chunk);
      },
    });
    let result: T | undefined;
    const output = consume
      ? async (stream: AsyncIterable<Buffer>) => { result = await consume(stream); }
      : new Writable({ write(_chunk, _encoding, done) { done(); } });
    const start = entry.dataOffset;
    const source = entry.compressedBytes === 0
      ? []
      : createReadStream(archive, { start, end: start + entry.compressedBytes - 1, highWaterMark: INFLATE_CHUNK_BYTES });
    try {
      if (entry.method === DEFLATE) {
        await pipeline(source, createInflateRaw({ chunkSize: INFLATE_CHUNK_BYTES }), countOutput, output, { signal });
      } else {
        await pipeline(source, countOutput, output, { signal });
      }
    } catch (error) {
      // A deflate stream that ends early or has invalid coding is an unreadable workbook.
      if (error instanceof Error && 'code' in error && (error.code === 'Z_DATA_ERROR' || error.code === 'Z_BUF_ERROR')) invalidXlsx();
      throw error;
    }
    if (count !== entry.inflatedBytes || crc !== entry.crc) invalidXlsx();
    return result;
  };
}
