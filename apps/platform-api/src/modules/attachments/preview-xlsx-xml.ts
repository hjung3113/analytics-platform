// SpreadsheetML metadata and one sheet window. Shared strings use a disk index so the unselected strings
// do not accumulate in heap. Offsets and string bytes stay in the reader's owned directory.
import { createReadStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { TextDecoder } from 'node:util';

import { ATTACHMENT_PREVIEW_SHEET_NAME_MAX, attachmentPreviewSchema } from '@ap/contract-schemas';
import { z } from 'zod/v4';

import { PREVIEW_MAX_CELL_CHARS, PREVIEW_MAX_COLUMNS, type WindowCollector } from './preview-window.js';
import { XlsxRefusal, invalidXlsx } from './preview-xlsx-zip.js';

interface XmlAttribute { uri: string; local: string; value: string }
interface XmlTag { uri: string; local: string; attributes: Record<string, XmlAttribute> }
interface XmlEvents {
  opentag: XmlTag;
  closetag: XmlTag;
  text: string;
  cdata: string;
  doctype: string;
  error: Error;
}
interface SaxParser {
  on<K extends keyof XmlEvents>(event: K, handle: (value: XmlEvents[K]) => void): void;
  write(text: string): void;
  close(): void;
}

// ExcelJS 4.4 already ships saxes 5. Resolve the public parser from its owning package under pnpm.
const requireHere = createRequire(import.meta.url);
const { SaxesParser } = createRequire(requireHere.resolve('exceljs'))('saxes') as {
  SaxesParser: new (options: { xmlns: boolean }) => SaxParser;
};

const workbookSheetList = attachmentPreviewSchema.options.find(option => option.shape.format.value === 'sheet')?.shape.sheets;
const WORKBOOK_SHEETS_MAX = workbookSheetList && z.toJSONSchema(workbookSheetList).maxItems;
if (WORKBOOK_SHEETS_MAX == null) throw new Error('The attachment sheet contract must bound its sheet list');

const SHEET_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://purl.oclc.org/ooxml/spreadsheetml/main',
]);
const OFFICE_REL_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
]);
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_CHUNK_BYTES = 32 * 1024;
const XML_MAX_DEPTH = 256;
const CELL_CAPTURE_CHARS = PREVIEW_MAX_CELL_CHARS + 1;
const SHARED_INDEX_BYTES = 8;
const COLUMN_RADIX = 26;
const LETTER_A = 65;
const MAX_SHEET_COLUMN = 16_384;
const MAX_SHEET_ROW = 1_048_576;

type XmlEvent =
  | { kind: 'open' | 'close'; stack: readonly XmlTag[]; tag: XmlTag }
  | { kind: 'text'; stack: readonly XmlTag[]; text: string };

function xmlEncoding(head: Buffer): string {
  if (head[0] === 0xff && head[1] === 0xfe) return 'utf-16le';
  if (head[0] === 0xfe && head[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}

async function readXml(path: string, signal: AbortSignal, visit: (event: XmlEvent) => void, afterChunk?: () => Promise<void>) {
  const stack: XmlTag[] = [];
  const parser = new SaxesParser({ xmlns: true });
  parser.on('opentag', tag => {
    if (stack.length >= XML_MAX_DEPTH) invalidXlsx();
    stack.push(tag);
    visit({ kind: 'open', stack, tag });
  });
  parser.on('closetag', tag => {
    visit({ kind: 'close', stack, tag });
    stack.pop();
  });
  const visitText = (text: string) => visit({ kind: 'text', stack, text });
  parser.on('text', visitText);
  parser.on('cdata', visitText);
  parser.on('doctype', invalidXlsx);
  parser.on('error', invalidXlsx);

  let decoder: TextDecoder | undefined;
  function decode(chunk: Buffer, { stream }: { stream: boolean }) {
    decoder ??= new TextDecoder(xmlEncoding(chunk), { fatal: true });
    try {
      return decoder.decode(chunk, { stream });
    } catch {
      // XML with an invalid byte sequence cannot supply stored cell text reliably.
      return invalidXlsx();
    }
  }
  const source = createReadStream(path, { signal, highWaterMark: XML_CHUNK_BYTES });
  const closed = new Promise<void>(resolve => source.once('close', resolve));
  try {
    for await (const chunk of source as AsyncIterable<Buffer>) {
      signal.throwIfAborted();
      parser.write(decode(chunk, { stream: true }));
      await afterChunk?.();
    }
    parser.write(decode(Buffer.alloc(0), { stream: false }));
    parser.close();
    await afterChunk?.();
  } finally {
    source.destroy();
    await closed;
  }
}

function isSheetTag(tag: XmlTag | undefined, name: string): boolean {
  return tag?.local === name && SHEET_NAMESPACES.has(tag.uri);
}

function attr(tag: XmlTag, name: string): string | undefined {
  return tag.attributes[name]?.value;
}

interface WorkbookTab { name: string; relation: string }

export async function workbookTabs(path: string, signal: AbortSignal): Promise<WorkbookTab[]> {
  const tabs: WorkbookTab[] = [];
  const names = new Set<string>();
  await readXml(path, signal, event => {
    if (event.kind !== 'open') return;
    const { tag, stack } = event;
    if (stack.length === 1 && !isSheetTag(tag, 'workbook')) invalidXlsx();
    if (stack.length !== 3 || !isSheetTag(stack[1], 'sheets') || !isSheetTag(tag, 'sheet')) return;
    if (tabs.length === WORKBOOK_SHEETS_MAX) throw new XlsxRefusal('preview.too_large');
    const name = attr(tag, 'name');
    const relation = Object.values(tag.attributes).find(value => value.local === 'id' && OFFICE_REL_NAMESPACES.has(value.uri))?.value;
    if (!name || name.length > ATTACHMENT_PREVIEW_SHEET_NAME_MAX || names.has(name) || !relation) invalidXlsx();
    names.add(name);
    tabs.push({ name, relation });
  });
  if (tabs.length === 0) invalidXlsx();
  return tabs;
}

function relationshipIs(type: string | undefined, name: string): boolean {
  if (!type) return false;
  const split = type.lastIndexOf('/');
  return type.slice(split + 1) === name && OFFICE_REL_NAMESPACES.has(type.slice(0, split));
}

function workbookTarget(tag: XmlTag): string {
  const target = attr(tag, 'Target');
  if (!target || attr(tag, 'TargetMode') === 'External' || /[\\:#?]/u.test(target)) invalidXlsx();
  const path = target.startsWith('/') ? posix.normalize(target.slice(1)) : posix.join('xl', target);
  if (path.startsWith('../') || path === '..' || path === '.') invalidXlsx();
  // This remains a logical ZIP part name. Only fixed, server-chosen names reach the filesystem.
  return path;
}

export async function workbookParts(path: string, selected: WorkbookTab, signal: AbortSignal) {
  let worksheet: string | undefined;
  let strings: string | undefined;
  await readXml(path, signal, event => {
    if (event.kind !== 'open') return;
    const { tag, stack } = event;
    if (stack.length === 1 && (tag.local !== 'Relationships' || tag.uri !== PACKAGE_RELS)) invalidXlsx();
    if (stack.length !== 2 || tag.local !== 'Relationship' || tag.uri !== PACKAGE_RELS) return;
    const type = attr(tag, 'Type');
    if (attr(tag, 'Id') === selected.relation) {
      if (worksheet || !relationshipIs(type, 'worksheet')) invalidXlsx();
      worksheet = workbookTarget(tag);
    }
    if (relationshipIs(type, 'sharedStrings')) {
      if (strings) invalidXlsx();
      strings = workbookTarget(tag);
    }
  });
  if (!worksheet) invalidXlsx();
  return { worksheet, strings };
}

/** Rich text collects only regular runs, skipping phonetic guides and styles. */
function inStringText(stack: readonly XmlTag[], parentDepth: number): boolean {
  if (!isSheetTag(stack.at(-1), 't')) return false;
  return stack.length === parentDepth + 1 || (stack.length === parentDepth + 2 && isSheetTag(stack.at(-2), 'r'));
}

function appendText(current: string, text: string): string {
  return current + text.slice(0, CELL_CAPTURE_CHARS - current.length);
}

export async function indexSharedStrings(input: {
  xml: string;
  index: FileHandle;
  data: FileHandle;
  signal: AbortSignal;
}): Promise<number> {
  const { xml, index, data, signal } = input;
  let text = '';
  let count = 0;
  let offset = 0;
  const indexBatch: Buffer[] = [];
  const dataBatch: Buffer[] = [];
  await readXml(xml, signal, event => {
    const { stack } = event;
    if (event.kind === 'open' && stack.length === 1 && !isSheetTag(event.tag, 'sst')) invalidXlsx();
    if (!isSheetTag(stack[1], 'si')) return;
    if (event.kind === 'text' && inStringText(stack, 2)) text = appendText(text, event.text);
    if (event.kind === 'close' && stack.length === 2) {
      const value = Buffer.from(text, 'utf16le');
      const pointer = Buffer.allocUnsafe(SHARED_INDEX_BYTES);
      pointer.writeUInt32LE(offset, 0);
      pointer.writeUInt32LE(value.length, 4);
      indexBatch.push(pointer);
      if (value.length) dataBatch.push(value);
      offset += value.length;
      count++;
      text = '';
    }
  }, async () => {
    if (indexBatch.length) await appendBatch(index, indexBatch);
    if (dataBatch.length) await appendBatch(data, dataBatch);
  });
  return count;
}

async function appendBatch(file: FileHandle, batch: Buffer[]) {
  const bytes = Buffer.concat(batch);
  const { bytesWritten } = await file.write(bytes);
  if (bytesWritten !== bytes.length) throw new Error('Short write to XLSX shared string index');
  batch.length = 0;
}

export function sharedStringLookup(index: FileHandle, data: FileHandle, size: number) {
  return async (key: string): Promise<string> => {
    const id = Number(key);
    if (!/^\d+$/u.test(key) || !Number.isSafeInteger(id) || id >= size) invalidXlsx();
    const pointer = Buffer.allocUnsafe(SHARED_INDEX_BYTES);
    if ((await index.read(pointer, 0, pointer.length, id * SHARED_INDEX_BYTES)).bytesRead !== pointer.length) invalidXlsx();
    const value = Buffer.allocUnsafe(pointer.readUInt32LE(4));
    if (value.length && (await data.read(value, 0, value.length, pointer.readUInt32LE(0))).bytesRead !== value.length) invalidXlsx();
    return value.toString('utf16le');
  };
}

function cellColumn(ref: string | undefined, previous: number, row: number): number {
  if (ref === undefined) return previous + 1;
  const parts = /^([A-Z]{1,3})([1-9]\d*)$/u.exec(ref);
  if (!parts?.[1] || Number(parts[2]) !== row) invalidXlsx();
  let column = 0;
  for (const letter of parts[1]) column = column * COLUMN_RADIX + letter.charCodeAt(0) - LETTER_A + 1;
  if (column <= previous || column > MAX_SHEET_COLUMN) invalidXlsx();
  return column;
}

interface Cell { text: string; shared: boolean }
interface Row { row: number; cells: (Cell | undefined)[] }
class WindowComplete extends Error {}

export async function readWorksheet(input: {
  xml: string;
  from: number;
  window: WindowCollector;
  signal: AbortSignal;
  lookup?: (id: string) => Promise<string>;
}): Promise<void> {
  const { xml, signal, window, from, lookup } = input;
  let rowNumber = 0;
  let row: Row | undefined;
  let column = 0;
  let cell: Cell | undefined;
  let inline = false;
  const rows: Row[] = [];
  async function collectRows() {
    // Repeated cells in this XML chunk can share a disk lookup. Drop the values with the chunk.
    const strings = new Map<string, Promise<string>>();
    for (const next of rows) {
      if (window.full) {
        window.endBefore(next.row);
        throw new WindowComplete();
      }
      const cells = await Promise.all(Array.from(next.cells, (value, index) => {
        if (index >= PREVIEW_MAX_COLUMNS || !value) return '';
        if (!value.shared) return value.text;
        if (!lookup) invalidXlsx();
        const key = value.text.trim();
        let text = strings.get(key);
        if (!text) {
          text = lookup(key);
          strings.set(key, text);
        }
        return text;
      }));
      if (window.accept({ row: next.row, cells, replaced: false })) throw new WindowComplete();
    }
    rows.length = 0;
  }
  try {
    await readXml(xml, signal, event => {
      const { stack } = event;
      if (event.kind === 'open' && stack.length === 1 && !isSheetTag(event.tag, 'worksheet')) invalidXlsx();
      if (!isSheetTag(stack[1], 'sheetData') || !isSheetTag(stack[2], 'row')) return;
      if (event.kind === 'open' && stack.length === 3) {
        const raw = attr(event.tag, 'r');
        const next = raw === undefined ? rowNumber + 1 : Number(raw);
        if (!Number.isInteger(next) || next <= rowNumber || next > MAX_SHEET_ROW) invalidXlsx();
        rowNumber = next;
        if (next < from) return;
        if (window.full) {
          window.endBefore(next);
          throw new WindowComplete();
        }
        row = { row: next, cells: [] };
        column = 0;
      }
      if (!row) return;
      if (isSheetTag(stack[3], 'c')) {
        if (event.kind === 'open' && stack.length === 4) {
          column = cellColumn(attr(event.tag, 'r'), column, row.row);
          const type = attr(event.tag, 't');
          inline = type === 'inlineStr';
          cell = column <= PREVIEW_MAX_COLUMNS ? { text: '', shared: type === 's' } : undefined;
          row.cells[Math.min(column, PREVIEW_MAX_COLUMNS + 1) - 1] = cell;
        }
        if (event.kind === 'text' && cell) {
          const value = stack.length === 5 && isSheetTag(stack[4], 'v');
          const inlineText = inline && isSheetTag(stack[4], 'is') && inStringText(stack, 5);
          if (value || inlineText) cell.text = appendText(cell.text, event.text);
        }
      }
      if (event.kind === 'close' && stack.length === 3) {
        rows.push(row);
        row = undefined;
      }
    }, collectRows);
  } catch (error) {
    if (!(error instanceof WindowComplete)) throw error;
  }
}
