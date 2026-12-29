import { once } from 'node:events';
import { mkdtemp, open, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';

import { attachmentPreviewSchema } from '@ap/contract-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/v4';

import { defined } from '../../../test-support/defined.js';
import { createPreviewAdmission } from '../preview-admission.js';
import { previewXlsx } from '../preview-xlsx.js';
import { workbookTabs } from '../preview-xlsx-xml.js';
import { XlsxRefusal } from '../preview-xlsx-zip.js';
import { overlappingZip, withZip64Directory, sharedStrings, sheet, workbookZip, zipBytes } from './fixtures/preview-xlsx/workbook.js';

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
    open: vi.fn(real.open),
    readdir: vi.fn(real.readdir),
    rm: vi.fn(async (path: string, options?: Parameters<typeof real.rm>[1]) => {
      const temp = temps.find(item => item.path === path);
      if (temp) {
        temp.sizes = Object.fromEntries(await Promise.all((await readdir(path)).map(async name => [name, (await stat(join(path, name))).size])));
      }
      await real.rm(path, options);
    }),
  };
});

vi.mock('node:os', async importOriginal => {
  const real = await importOriginal<typeof import('node:os')>();
  return { ...real, tmpdir: vi.fn(real.tmpdir) };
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

// Runner bounds, not speed budgets. The admission and teardown cases below end as soon as the code settles its promises, and
// the waiter budgets in them are 0-500 ms. A run past the bound means a preview slot or a destroy callback was never released
// (a hang), which the bound reports in about a second instead of after the package's 15 s. A case that first sets up a
// directory or ends a source has the larger bound.
const SETUP_HANG_LIMIT_MS = 1000;
const HANG_LIMIT_MS = 800;
// The first preview answers before the stale-directory sweep, which its test holds back: a longer run means it waited for the sweep.
const UNDELAYED_PREVIEW_LIMIT_MS = 800;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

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

  it('counts actual entry output before passing bytes beyond the per-entry budget to the XML reader', async () => {
    const entryBytes = 20_000;
    const zip = workbookZip(['First']).file(first, sheet(`<row><c t="inlineStr"><is><t>${'x'.repeat(100_000)}</t></is></c></row>`));
    const bytes = await zipBytes(zip);
    understateEntry(bytes, first);
    expect(await read(bytes, { limits: { entryBytes } })).toEqual({ ok: false, code: 'preview.too_large' });
    expect(temps[0]?.sizes).toEqual({ archive: bytes.length });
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
    expect(inflated).toEqual({});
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

describe('XLSX preview resource guards', () => {
  it.each([
    ['in one chunk', ['<!DOCTYPE']],
    ['split across chunks', ['<!DOC', 'TYPE']],
  ] as const)('refuses a DTD at its marker %s', async (_layout, markerChunks) => {
    let bytesRead = 0;
    async function* entry() {
      for (const chunk of markerChunks) {
        bytesRead += Buffer.byteLength(chunk);
        yield Buffer.from(chunk);
      }
      const declaration = `<!ELEMENT workbook (${'x'.repeat(64 * 1024)})>`;
      const subset = Buffer.from(` workbook [${declaration.repeat(48)}]>`);
      bytesRead += subset.length;
      yield subset;
    }
    await expect(workbookTabs(entry(), new AbortController().signal))
      .rejects.toMatchObject({ code: 'preview.unsupported' });
    expect(bytesRead).toBe(Buffer.byteLength('<!DOCTYPE'));
  });

  it.each([
    ['text', (value: string) => `<row><c t="inlineStr"><is><t>${value}</t></is></c></row>`],
    ['attribute', (value: string) => `<row ignored="${value}"/>`],
    ['CDATA', (value: string) => `<row><c t="inlineStr"><is><t><![CDATA[${value}]]></t></is></c></row>`],
  ] as const)('refuses a giant XML %s construct', async (kind, wrap) => {
    const fragment = kind === 'text' ? 'x' : 'x>';
    const xml = sheet(wrap(fragment.repeat((8 * 1024 * 1024) / fragment.length)));
    expect(await read(await zipBytes(workbookZip(['First']).file(first, xml)))).toEqual({ ok: false, code: 'preview.too_large' });
    expect(temps).toHaveLength(1);
  }, 20_000);

  it.each([
    [200, true],
    [300, false],
  ] as const)('reads XML nested %i elements deep only under the 256-element stack bound', async (depth, readable) => {
    const xml = sheet(`${'<x>'.repeat(depth)}${'</x>'.repeat(depth)}`);
    const result = await read(await zipBytes(workbookZip(['First']).file(first, xml)));
    if (readable) expect(result).toMatchObject({ ok: true });
    else expect(result).toEqual({ ok: false, code: 'preview.unsupported' });
  });

  it.each([
    ['record count', 4096, 'entry'],
    ['name bytes', 18, 'x'.repeat(60_000)],
  ] as const)('bounds ZIP directory %s before inflating', async (_limit, count, prefix) => {
    const zip = workbookZip(['First']).file(first, sheet(''));
    for (let i = 0; i < count; i++) zip.file(`${prefix}-${i}`, '');
    const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
    expect(await read(bytes)).toEqual({ ok: false, code: 'preview.too_large' });
    expect(createInflateRaw).not.toHaveBeenCalled();
    expect(temps).toHaveLength(1);
  }, 20_000);

  it('maps the first source error during directory setup and waits for source close', async () => {
    const failure = new XlsxRefusal('preview.unsupported');
    const create = defined(vi.mocked(mkdtemp).getMockImplementation());
    const closing = deferred<undefined>();
    const emitted = deferred<undefined>();
    let reachedSetupFailure = false;
    const source = new Readable({
      read() {},
      destroy(error, callback) {
        void closing.promise.then(() => callback(error));
      },
    });
    vi.mocked(mkdtemp).mockImplementationOnce(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
      try {
        source.emit('error', failure);
        reachedSetupFailure = true;
        throw new Error('directory setup failed');
      } finally {
        emitted.resolve(undefined);
      }
    });
    let settled = false;
    const result = previewXlsx({ source, window }).finally(() => { settled = true; });
    // Observe the failure immediately even when the guard is mutated away.
    void result.catch(() => {});
    try {
      await Promise.race([emitted.promise, result]);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(reachedSetupFailure).toBe(true);
    } finally {
      closing.resolve(undefined);
      vi.mocked(mkdtemp).mockImplementation(create);
    }
    expect(await result).toEqual({ ok: false, code: 'preview.unsupported' });
    expect(source.closed).toBe(true);
  });

  it('cleans the delayed directory when its source has already failed', async () => {
    const failure = new XlsxRefusal('preview.unsupported');
    const create = defined(vi.mocked(mkdtemp).getMockImplementation());
    const source = new Readable({ read() {} });
    vi.mocked(mkdtemp).mockImplementationOnce(async prefix => {
      await new Promise<void>(resolve => setImmediate(resolve));
      source.emit('error', failure);
      return create(prefix);
    });
    expect(await previewXlsx({ source, window })).toEqual({ ok: false, code: 'preview.unsupported' });
    expect(temps).toHaveLength(1);
  });

  it('removes the setup directory and admits the next waiter when the source emits no close', async () => {
    const admission = createPreviewAdmission(1);
    const setup = deferred<undefined>();
    const create = defined(vi.mocked(mkdtemp).getMockImplementation());
    const failure = new XlsxRefusal('preview.unsupported');
    const source = new Readable({
      emitClose: false,
      read() {},
      destroy(error, callback) {
        setImmediate(() => callback(error));
      },
    });
    vi.mocked(mkdtemp).mockImplementationOnce(async prefix => {
      const dir = await create(prefix);
      setup.resolve(undefined);
      return dir;
    });
    const openSource = vi.fn(async () => {
      const { path } = defined(temps[0]);
      await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
      return null;
    });
    const failed = previewXlsx({ source, window, admission });
    await setup.promise;
    const next = previewXlsx({ openSource, window, admission, budgetMs: 500 });
    expect(openSource).not.toHaveBeenCalled();
    source.emit('error', failure);
    await expect(next).resolves.toEqual({ ok: false, code: 'preview.not_found' });
    await expect(failed).resolves.toEqual({ ok: false, code: 'preview.unsupported' });
    expect(source.closed).toBe(true);
    expect(openSource).toHaveBeenCalledOnce();
  }, SETUP_HANG_LIMIT_MS);

  it('waits for destruction of an already-ended source', async () => {
    const destroying = deferred<undefined>();
    const close = deferred<undefined>();
    const source = new Readable({
      autoDestroy: false,
      read() { this.push(null); },
      destroy(error, callback) {
        destroying.resolve(undefined);
        void close.promise.then(() => callback(error));
      },
    });
    const ended = once(source, 'end');
    source.resume();
    await ended;
    let settled = false;
    const result = previewXlsx({ source, window, budgetMs: 0 }).finally(() => { settled = true; });
    try {
      await destroying.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false);
    } finally {
      close.resolve(undefined);
      await result;
    }
    expect(source.closed).toBe(true);
  }, SETUP_HANG_LIMIT_MS);

  it('maps a delayed source teardown error after reading a valid workbook', async () => {
    const bytes = await simpleWorkbook();
    const workbookClosed = deferred<undefined>();
    const failure = new XlsxRefusal('preview.unsupported');
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const file = await real.open(...args);
      vi.spyOn(file, Symbol.asyncDispose).mockImplementation(async () => {
        await file.close();
        setImmediate(() => workbookClosed.resolve(undefined));
      });
      return file;
    });
    const source = new Readable({
      read() {
        this.push(bytes);
        this.push(null);
      },
      destroy(_error, callback) {
        void workbookClosed.promise.then(() => callback(failure));
      },
    });
    expect(await previewXlsx({ source, window })).toEqual({ ok: false, code: 'preview.unsupported' });
    expect(source.readableEnded).toBe(true);
    expect(source.closed).toBe(true);
  }, HANG_LIMIT_MS);

  it('sweeps stale XLSX directories once on first use without delaying the preview', async () => {
    const { tmpdir: realTmpdir } = await vi.importActual<typeof import('node:os')>('node:os');
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const root = await real.mkdtemp(join(realTmpdir(), 'xlsx-sweep-test-'));
    const stale = join(root, 'ap-preview-xlsx-stale');
    const fresh = join(root, 'ap-preview-xlsx-fresh');
    const unrelated = join(root, 'other-stale');
    const listing = deferred<undefined>();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const tempRoot = vi.mocked(tmpdir).mockReturnValue(root);
    const list = vi.mocked(readdir).mockClear();
    list.mockImplementationOnce(async (...args) => {
      await listing.promise;
      return real.readdir(...args);
    });
    try {
      for (const dir of [stale, fresh, unrelated]) await real.mkdir(dir);
      const old = new Date(now - 11 * 60_000);
      await real.utimes(stale, old, old);
      await real.utimes(unrelated, old, old);
      vi.resetModules();
      const { previewXlsx: firstUse } = await import('../preview-xlsx.js');
      const input = { openSource: async () => null, window };
      await expect(firstUse(input)).resolves.toEqual({ ok: false, code: 'preview.not_found' });
      await expect(real.stat(stale)).resolves.toBeDefined();
      listing.resolve(undefined);
      await vi.waitFor(() => expect(real.stat(stale)).rejects.toMatchObject({ code: 'ENOENT' }), { interval: 5, timeout: 250 });
      await expect(real.stat(fresh)).resolves.toBeDefined();
      await expect(real.stat(unrelated)).resolves.toBeDefined();
      await expect(firstUse(input)).resolves.toEqual({ ok: false, code: 'preview.not_found' });
      expect(list).toHaveBeenCalledTimes(1);
    } finally {
      listing.resolve(undefined);
      list.mockReset();
      tempRoot.mockReset();
      clock.mockRestore();
      await real.rm(root, { recursive: true, force: true });
    }
  }, UNDELAYED_PREVIEW_LIMIT_MS);

  it('times out when the source silently destroys itself mid-copy and admits the next waiter', async () => {
    const admission = createPreviewAdmission(1);
    const copying = deferred<undefined>();
    const source = new Readable({ emitClose: false, read() {} });
    source.once('resume', () => {
      source.push(Buffer.from('partial archive'));
      copying.resolve(undefined);
      setImmediate(() => source.destroy());
    });
    const openSource = vi.fn(async () => {
      await expect(stat(defined(temps[0]).path)).rejects.toMatchObject({ code: 'ENOENT' });
      return null;
    });
    const preview = previewXlsx({ source, window, admission, budgetMs: 75 });
    await copying.promise;
    const next = previewXlsx({ openSource, window, admission, budgetMs: 450 });
    expect(openSource).not.toHaveBeenCalled();
    await expect(next).resolves.toEqual({ ok: false, code: 'preview.not_found' });
    await expect(preview).resolves.toEqual({ ok: false, code: 'preview.timeout' });
    expect(source.closed).toBe(true);
    expect(source.readableEnded).toBe(false);
    expect(openSource).toHaveBeenCalledOnce();
  }, HANG_LIMIT_MS);

  it('retries a transient directory removal failure before admitting the next waiter', async () => {
    const admission = createPreviewAdmission(1);
    const removing = deferred<undefined>();
    const failRemoval = deferred<undefined>();
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rm).mockImplementationOnce(async () => {
      removing.resolve(undefined);
      await failRemoval.promise;
      throw Object.assign(new Error('directory temporarily busy'), { code: 'EBUSY' });
    });
    const openSource = vi.fn(async () => {
      await expect(stat(defined(temps[0]).path)).rejects.toMatchObject({ code: 'ENOENT' });
      return null;
    });
    const preview = read(await simpleWorkbook(), { admission });
    await removing.promise;
    const next = previewXlsx({ openSource, window, admission, budgetMs: 450 });
    try {
      expect(openSource).not.toHaveBeenCalled();
      failRemoval.resolve(undefined);
      await Promise.all([
        expect(preview).resolves.toMatchObject({ ok: true }),
        expect(next).resolves.toEqual({ ok: false, code: 'preview.not_found' }),
      ]);
    } finally {
      failRemoval.resolve(undefined);
      await Promise.allSettled([preview, next]);
      await real.rm(defined(temps[0]).path, { recursive: true, force: true });
    }
  }, HANG_LIMIT_MS);

  it('logs an exhausted directory removal and admits the next waiter after the attempts', async () => {
    const admission = createPreviewAdmission(1);
    const removing = deferred<undefined>();
    const failRemoval = deferred<undefined>();
    const remove = defined(vi.mocked(rm).getMockImplementation());
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const logError = vi.fn();
    let attempts = 0;
    vi.mocked(rm).mockImplementation(async () => {
      attempts++;
      removing.resolve(undefined);
      await failRemoval.promise;
      throw Object.assign(new Error('cannot remove private-file.xlsx'), { code: 'EACCES' });
    });
    const openSource = vi.fn(async () => {
      expect(attempts).toBe(3);
      expect(logError.mock.calls).toEqual([
        ['attachments: XLSX preview temp directory removal failed', { dir: defined(temps[0]).path, code: 'EACCES' }],
      ]);
      return null;
    });
    const preview = read(Buffer.from('invalid workbook'), { admission, logError });
    await removing.promise;
    const next = previewXlsx({ openSource, window, admission, budgetMs: 450 });
    try {
      expect(openSource).not.toHaveBeenCalled();
      failRemoval.resolve(undefined);
      await Promise.all([
        expect(preview).resolves.toEqual({ ok: false, code: 'preview.unsupported' }),
        expect(next).resolves.toEqual({ ok: false, code: 'preview.not_found' }),
      ]);
      await expect(stat(defined(temps[0]).path)).resolves.toBeDefined();
    } finally {
      failRemoval.resolve(undefined);
      await Promise.allSettled([preview, next]);
      vi.mocked(rm).mockImplementation(remove);
      await real.rm(defined(temps[0]).path, { recursive: true, force: true });
    }
  }, HANG_LIMIT_MS);

  it('times out waiting for a preview slot and makes the slot available after cancellation', async () => {
    const admission = createPreviewAdmission(1);
    const started = deferred<undefined>();
    const cancel = new AbortController();
    const reason = new Error('release the first slot');
    const held = previewXlsx({
      source: new Readable({ read() { started.resolve(undefined); } }), window, admission, signal: cancel.signal,
    });
    const heldCheck = expect(held).rejects.toBe(reason);
    let waiting: ReturnType<typeof read> | undefined;
    try {
      await started.promise;
      const bytes = await simpleWorkbook();
      expect(await read(bytes, { admission, budgetMs: 50 })).toEqual({ ok: false, code: 'preview.timeout' });
      waiting = read(bytes, { admission });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(temps).toHaveLength(1);
    } finally {
      cancel.abort(reason);
      await heldCheck;
      await waiting;
    }
    expect(await waiting).toMatchObject({ ok: true });
    expect(temps).toHaveLength(2);
  });

  it('includes the storage open in the deadline and closes a late source', async () => {
    const opened = deferred<Readable>();
    const source = new Readable({ read() {} });
    try {
      expect(await previewXlsx({ openSource: () => opened.promise, window, budgetMs: 30 })).toEqual({ ok: false, code: 'preview.timeout' });
      expect(temps).toHaveLength(0);
      opened.resolve(source);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(source.closed).toBe(true);
    } finally {
      opened.resolve(source);
      source.destroy();
    }
  });

  it('holds the slot until a late source finishes closing after the deadline', async () => {
    const admission = createPreviewAdmission(1);
    const opened = deferred<Readable>();
    const closing = deferred<undefined>();
    const finishClose = deferred<undefined>();
    const source = new Readable({
      read() {},
      destroy(error, callback) {
        closing.resolve(undefined);
        void finishClose.promise.then(() => callback(error));
      },
    });
    const openNext = vi.fn(async () => {
      expect(source.closed).toBe(true);
      return null;
    });
    const preview = previewXlsx({ openSource: () => opened.promise, window, admission, budgetMs: 30 });
    let next: ReturnType<typeof previewXlsx> | undefined;
    try {
      await expect(preview).resolves.toEqual({ ok: false, code: 'preview.timeout' });
      opened.resolve(source);
      await closing.promise;
      next = previewXlsx({ openSource: openNext, window, admission });
      // Observe early admission without letting its callback reject before we can await it.
      void next.catch(() => {});
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(openNext).not.toHaveBeenCalled();
      finishClose.resolve(undefined);
      await expect(next).resolves.toEqual({ ok: false, code: 'preview.not_found' });
    } finally {
      opened.resolve(source);
      finishClose.resolve(undefined);
      await Promise.allSettled([preview, next]);
    }
  });

  it('counts worksheet output after the requested window is complete', async () => {
    const zip = workbookZip(['First']).file(first, sheet(
      '<row r="1"/><row r="2"/>' + `<row r="3"><c><v>${'x'.repeat(1024 * 1024)}</v></c></row>`,
    ));
    expect(await read(await zipBytes(zip), { window: { from: 1, limit: 1 }, limits: { entryBytes: 512 * 1024 } }))
      .toEqual({ ok: false, code: 'preview.too_large' });
    expect(temps).toHaveLength(1);
  });

  it('counts both sidecars of the shared-string index against the temp write budget', async () => {
    const bytes = await zipBytes(workbookZip(['First'], { shared: true })
      .file('xl/sharedStrings.xml', sharedStrings(`<si><t>${'x'.repeat(2000)}</t></si>`))
      .file(first, sheet('<row><c t="s"><v>0</v></c></row>')));
    expect(await read(bytes, { limits: { writeBytes: bytes.length + 4008 } })).toMatchObject({ ok: true });
    expect(await read(bytes, { limits: { writeBytes: bytes.length + 4007 } })).toEqual({ ok: false, code: 'preview.too_large' });
    expect(temps).toHaveLength(2);
  });

  it('accepts a ZIP64 workbook and refuses an out-of-file ZIP64 directory offset', async () => {
    const zip64 = withZip64Directory(await simpleWorkbook());
    expect(await read(zip64)).toMatchObject({ ok: true, window: { rows: [{ row: 1, cells: ['9'] }] } });
    const zip64End = zip64.length - 22 - 20 - 56;
    zip64.writeBigUInt64LE(BigInt(zip64.length + 1), zip64End + 48);
    expect(await read(zip64)).toEqual({ ok: false, code: 'preview.unsupported' });
    expect(temps).toHaveLength(2);
  });

  it('refuses overlapping local entry ranges before inflating the workbook', async () => {
    const inner = await zipBytes(workbookZip(['First']).file(first, sheet('')));
    const overlap = await overlappingZip(inner);
    expect(await read(overlap)).toEqual({ ok: false, code: 'preview.unsupported' });
    expect(createInflateRaw).not.toHaveBeenCalled();
    expect(temps).toHaveLength(1);
  });

  it('refuses a path-like ZIP name before inflating the workbook', async () => {
    const zip = workbookZip(['First']).file(first, sheet('')).file('../x', 'ignored', { createFolders: false });
    expect(await read(await zipBytes(zip))).toEqual({ ok: false, code: 'preview.unsupported' });
    expect(createInflateRaw).not.toHaveBeenCalled();
    expect(temps).toHaveLength(1);
  });
});
