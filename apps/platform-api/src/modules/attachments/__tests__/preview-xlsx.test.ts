import { mkdtemp, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';

import { attachmentPreviewSchema } from '@ap/contract-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';

import { defined } from '../../../test-support/defined.js';
import { previewXlsx } from '../preview-xlsx.js';
import { sharedStrings, sheet, workbookZip, zipBytes } from './fixtures/preview-xlsx/workbook.js';

const temps: { path: string; sizes?: Record<string, number> }[] = [];

vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    mkdtemp: vi.fn(async (prefix: string) => {
      const path = await real.mkdtemp(prefix);
      temps.push({ path });
      return path;
    }),
    rm: vi.fn(async (path: string, options?: Parameters<typeof real.rm>[1]) => {
      const temp = temps.find(item => item.path === path);
      if (temp) {
        temp.sizes = Object.fromEntries(await Promise.all((await readdir(path)).map(async name => [name, (await stat(join(path, name))).size])));
      }
      await real.rm(path, options);
    }),
  };
});

vi.mock('node:zlib', async importOriginal => {
  const real = await importOriginal<typeof import('node:zlib')>();
  return { ...real, createInflateRaw: vi.fn(real.createInflateRaw) };
});

const first = 'xl/worksheets/sheet1.xml';
const second = 'xl/worksheets/sheet2.xml';
const names = ['First', 'Later'];
const sheetContract = defined(attachmentPreviewSchema.options.find(option => option.shape.format.value === 'sheet'));
const maxSheets = defined(z.toJSONSchema(sheetContract.shape.sheets).maxItems);
const window = { from: 1, limit: 500 };
const read = (bytes: Buffer, input: Partial<Omit<Parameters<typeof previewXlsx>[0], 'source'>> = {}) =>
  previewXlsx({ source: Readable.from([bytes]), window, ...input });

async function simpleWorkbook(): Promise<Buffer> {
  return zipBytes(workbookZip(['First']).file(first, sheet('<row r="1"><c r="A1"><v>9</v></c></row>')));
}

/** Change the declared inflated length but keep the actual byte stream, which the preview must count. */
function understateEntry(zip: Buffer, path: string): void {
  const centralSignature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  for (let pos = zip.indexOf(centralSignature); pos >= 0; pos = zip.indexOf(centralSignature, pos + 4)) {
    const length = zip.readUInt16LE(pos + 28);
    if (zip.toString('utf8', pos + 46, pos + 46 + length) !== path) continue;
    zip.writeUInt32LE(1, pos + 24);
    zip.writeUInt32LE(1, zip.readUInt32LE(pos + 42) + 22);
    return;
  }
  throw new Error(`Missing test entry: ${path}`);
}

beforeEach(() => {
  temps.length = 0;
  vi.mocked(createInflateRaw).mockClear();
});

afterEach(async () => {
  for (const { path } of temps) {
    try {
      await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      // Ensure a failed cleanup assertion or mutation leaves no fixture behind.
      const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      await real.rm(path, { recursive: true, force: true });
    }
  }
});

describe('XLSX attachment preview', () => {
  it.each(['before', 'after'])('resolves shared strings %s the selected sheet and returns a source-numbered window', async (order) => {
    const zip = workbookZip(names, { shared: true });
    const addStrings = () => zip.file('xl/sharedStrings.xml', sharedStrings('<si><r><t>한</t></r><r><t> &amp; 글</t></r><rPh><t>ignored</t></rPh></si>'));
    if (order === 'before') addStrings();
    zip.file(first, sheet('<row r="1"><c r="A1"><v>1</v></c></row>'));
    zip.file(second, sheet([
      '<row r="2"><c r="A2"><v>2</v></c></row>',
      '<row r="7"><c r="B7" t="s"><v>0</v></c><c r="C7" t="inlineStr"><is><t>inline</t></is></c><c r="D7" t="b"><v>0</v></c><c r="E7" t="d"><v>2026-12-08</v></c><c r="F7"><f>1+1</f><v>2</v></c><c r="G7"><f>2+2</f></c></row>',
      '<row r="12"><c r="A12"><v>12</v></c></row>',
    ].join('')));
    if (order === 'after') addStrings();
    const bytes = await zipBytes(zip);
    expect(await read(bytes, { window: { sheet: 'Later', from: 4, limit: 1 } })).toEqual({
      ok: true,
      window: {
        format: 'sheet', sheet: 'Later', sheets: [{ name: 'First' }, { name: 'Later' }],
        encoding: null, delimiter: null, encodingReplaced: false,
        rows: [{ row: 7, cells: ['', '한 & 글', 'inline', '0', '2026-12-08', '2', ''] }],
        nextFrom: 12, truncated: { columns: false, cells: false },
      },
    });
  });

  it('keeps sparse source rows, defaulting to the first workbook sheet', async () => {
    const zip = workbookZip(names)
      .file(second, sheet('<row r="1"><c r="A1"><v>1</v></c></row>'))
      .file(first, sheet('<row r="3"><c r="C3"><v>3</v></c></row><row r="20"><c r="B20"><v>20</v></c></row>'));
    expect(await read(await zipBytes(zip))).toMatchObject({
      ok: true,
      window: { sheet: 'First', nextFrom: null, rows: [{ row: 3, cells: ['', '', '3'] }, { row: 20, cells: ['', '20'] }] },
    });
  });

  it('clips columns and cells, ending at the next source row when the window character cap is reached', async () => {
    const wide = Array.from({ length: 201 }, () => `<c t="inlineStr"><is><t>${'x'.repeat(1999)}😀</t></is></c>`).join('');
    const rows = Array.from({ length: 7 }, (_, i) => `<row r="${i + 1}">${wide}</row>`).join('');
    const result = await read(await zipBytes(workbookZip(['First']).file(first, sheet(rows))));
    expect(result).toMatchObject({ ok: true, window: { nextFrom: 6, truncated: { columns: true, cells: true } } });
    if (!result.ok) throw new Error(result.code);
    expect(result.window.rows).toHaveLength(5);
    expect(result.window.rows[0]?.cells).toEqual(Array.from({ length: 200 }, () => 'x'.repeat(1999)));
  });

  it('returns all sheet names at the contract limit', async () => {
    const all = Array.from({ length: maxSheets }, (_, i) => `Sheet ${i + 1}`);
    const zip = workbookZip(all);
    all.forEach((_name, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheet('')));
    expect(await read(await zipBytes(zip))).toMatchObject({ ok: true, window: { sheet: 'Sheet 1', sheets: all.map(name => ({ name })) } });
  });

  it('refuses one more than the contract limit before reading any sheet', async () => {
    const all = Array.from({ length: maxSheets + 1 }, (_, i) => `Sheet ${i + 1}`);
    const zip = workbookZip(all);
    all.forEach((_name, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheet('')));
    expect(await read(await zipBytes(zip))).toEqual({ ok: false, code: 'preview.too_large' });
    expect(createInflateRaw).toHaveBeenCalledTimes(1);
  });

  it('answers not-found for an unknown sheet', async () => {
    expect(await read(await simpleWorkbook(), { window: { ...window, sheet: 'Absent' } })).toEqual({ ok: false, code: 'preview.not_found' });
  });

  it('checks the compressed stream ceiling before starting any inflate', async () => {
    const bytes = await simpleWorkbook();
    expect(await read(bytes, { limits: { compressedBytes: bytes.length - 1 } })).toEqual({ ok: false, code: 'preview.too_large' });
    expect(createInflateRaw).not.toHaveBeenCalled();
  });

  it('counts actual entry output before writing any byte beyond the per-entry budget', async () => {
    const entryBytes = 20_000;
    const zip = workbookZip(['First']).file(first, sheet(`<row><c t="inlineStr"><is><t>${'x'.repeat(100_000)}</t></is></c></row>`));
    const bytes = await zipBytes(zip);
    understateEntry(bytes, first);
    expect(await read(bytes, { limits: { entryBytes } })).toEqual({ ok: false, code: 'preview.too_large' });
    expect(temps[0]?.sizes?.sheet).toBeGreaterThan(0);
    expect(temps[0]?.sizes?.sheet).toBeLessThanOrEqual(entryBytes);
  });

  it('counts aggregate output even in entries outside the sheet window', async () => {
    const totalBytes = 59_000;
    const zip = workbookZip(['First']);
    for (let i = 0; i < 4; i++) zip.file(`extra-${i}`, 'x'.repeat(10_000));
    zip.file(first, sheet(`<row><c t="inlineStr"><is><t>${'x'.repeat(24_000)}</t></is></c></row>`));
    const bytes = await zipBytes(zip);
    understateEntry(bytes, first);
    expect(await read(bytes, { limits: { entryBytes: 28_000, totalBytes } })).toEqual({ ok: false, code: 'preview.too_large' });
    const { archive, ...inflated } = defined(temps[0]?.sizes);
    expect(archive).toBe(bytes.length);
    expect(inflated.sheet).toBeGreaterThan(0);
    expect(Object.values(inflated).reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(totalBytes - 40_000);
  });

  it('removes the owned directory after success', async () => {
    expect(await read(await simpleWorkbook())).toMatchObject({ ok: true });
    expect(mkdtemp).toHaveBeenCalled();
    expect(temps).toHaveLength(1);
  });

  it('removes the owned directory after a workbook error', async () => {
    const bytes = await zipBytes(workbookZip(['First']).file(first, sheet('<row>')));
    expect(await read(bytes)).toEqual({ ok: false, code: 'preview.unsupported' });
    expect(temps).toHaveLength(1);
  });

  it('times out a stalled stream and removes the owned directory', async () => {
    const source = new Readable({ read() {} });
    expect(await previewXlsx({ source, window, budgetMs: 40 })).toEqual({ ok: false, code: 'preview.timeout' });
    expect(source.destroyed).toBe(true);
    expect(temps).toHaveLength(1);
  });

  it('rejects with the caller abort reason and removes the owned directory', async () => {
    const controller = new AbortController();
    const reason = new Error('caller disconnected');
    const source = new Readable({ read() { controller.abort(reason); } });
    await expect(previewXlsx({ source, window, signal: controller.signal })).rejects.toBe(reason);
    expect(source.destroyed).toBe(true);
    expect(temps).toHaveLength(1);
  });
});
