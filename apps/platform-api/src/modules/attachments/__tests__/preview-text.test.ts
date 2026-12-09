// #3807 c1 — the streamed text preview of a data file (`preview-text.ts`), DB- and storage-free: early stop on a 64 MiB csv,
// encoding detection with characters split across chunks, source row numbers that hold in every window, `none` = lines,
// the caps and their flags, the parse refusals and the time budget. Fixtures are small synthetic files; large inputs are
// generated as streams here.

import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { attachmentPreviewSchema } from '@ap/contract-schemas';
import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';

import {
  PREVIEW_TEXT_DETECT_BYTES,
  PREVIEW_TEXT_MAX_CELL_CHARS,
  PREVIEW_TEXT_MAX_COLUMNS,
  PREVIEW_TEXT_MAX_RECORD_BYTES,
  PREVIEW_TEXT_WINDOW_MAX_CHARS,
  type TextPreviewInput,
  type TextPreviewWindow,
  previewText,
} from '../preview-text.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/preview-text/${name}`, import.meta.url));
const MiB = 1024 * 1024;
const SOURCE_BYTES = 64 * MiB;
const SOURCE_CHUNK_BYTES = 64 * 1024;

/** The bytes as a stream cut at `cuts` (byte offsets), so a character can straddle two chunks. */
function chunked(bytes: Buffer, cuts: readonly number[] = []): Readable {
  const edges = [0, ...cuts, bytes.length];
  return Readable.from(edges.slice(1).map((end, i) => bytes.subarray(edges[i], end)));
}

async function preview(source: Readable, over: Partial<Omit<TextPreviewInput, 'source'>> = {}): Promise<TextPreviewWindow> {
  const result = await previewText({ source, extension: '.csv', window: { from: 1, limit: 500 }, ...over });
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.window;
}
const cellsOf = (window: TextPreviewWindow) => window.rows.map(row => row.cells);
const rowsOf = (window: TextPreviewWindow) => window.rows.map(row => [row.row, ...row.cells]);

/** `global.gc` when the run exposes it; otherwise the flag is set at runtime and a fresh context hands the function out. */
function collector(): () => void {
  const exposed = (globalThis as { gc?: () => void }).gc;
  if (exposed) return exposed;
  setFlagsFromString('--expose-gc');
  return runInNewContext('gc') as () => void;
}

describe('a 64 MiB csv', () => {
  it('answers rows 1–500 after reading only the head of the file, with bounded heap growth', async () => {
    const line = Buffer.from('row,alpha,beta\n');
    const chunk = Buffer.alloc(SOURCE_CHUNK_BYTES);
    for (let at = 0; at < chunk.length; at += line.length) line.copy(chunk, at);
    let bytesRead = 0;
    let peakHeap = 0;
    // One chunk object, yielded again and again: the heap growth measured is the preview's, not the generator's.
    async function* source() {
      for (let sent = 0; sent < SOURCE_BYTES; sent += chunk.length) {
        bytesRead += chunk.length;
        peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
        yield chunk;
      }
    }
    const gc = collector();
    gc();
    const baseline = process.memoryUsage().heapUsed;
    const started = performance.now();
    const window = await preview(Readable.from(source()), { window: { from: 1, limit: 500 } });
    const elapsedMs = performance.now() - started;
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);

    expect(window.rows).toHaveLength(500);
    expect(window.rows.map(row => row.row)).toEqual(Array.from({ length: 500 }, (_, i) => i + 1));
    expect(window.nextFrom).toBe(501);
    // The window needs ~7.5 KB of lines; detection reads 64 KiB; what follows is stream read-ahead, never the file.
    expect(bytesRead).toBeLessThanOrEqual(MiB);
    expect(peakHeap - baseline).toBeLessThan(32 * MiB);
    console.info(`[preview-text 64 MiB] bytesRead=${bytesRead} peakHeapGrowth=${peakHeap - baseline} elapsedMs=${elapsedMs.toFixed(1)}`);
  });
});

describe('encoding', () => {
  const text = [['이름', '수량', '비고'], ['똠양꿍', '1', '됬다, 맞다'], ['합성 항목', '2', '끝']];
  // ASCII lines that push the fixture's second copy past the detection prefix: there the bytes reach the streaming
  // decoder chunk by chunk, not as one concatenated head.
  const fillerLines = Math.ceil(PREVIEW_TEXT_DETECT_BYTES / 100);
  const filler = Buffer.from(`${'-'.repeat(99)}\n`.repeat(fillerLines));

  it.each([
    ['korean-utf8-bom.csv', 'utf-8', 'utf-8-bom'],
    ['korean-utf8.csv', 'utf-8', 'utf-8'],
    ['korean-cp949.csv', 'cp949', 'cp949'],
  ] as const)('%s decodes to the same text, with 똠 and 됬 split across chunks, and names %s as %s', async (name, iconvName, named) => {
    const bytes = fixture(name);
    const body = named === 'utf-8-bom' ? bytes.subarray(3) : bytes;
    const source = Buffer.concat([bytes, filler, body]);
    const second = bytes.length + filler.length;
    // Cut inside 똠 and inside 됬 of the second copy, so each arrives in two chunks.
    const cuts = ['똠', '됬'].map(ch => second + body.indexOf(iconv.encode(ch, iconvName)) + 1);
    const first = await preview(chunked(source, cuts), { window: { from: 1, limit: text.length } });
    expect(cellsOf(first)).toEqual(text);
    expect(first).toMatchObject({ encoding: named, delimiter: 'comma', encodingReplaced: false });
    const secondFrom = text.length + fillerLines + 1;
    const again = await preview(chunked(source, cuts), { window: { from: secondFrom, limit: 500 } });
    expect(rowsOf(again)).toEqual(text.map((cells, i) => [secondFrom + i, ...cells]));
    expect(again).toMatchObject({ encoding: named, encodingReplaced: false });
  });

  it('reads UTF-8 whose detection prefix ends inside a character as UTF-8', async () => {
    // 655 lines of 100 bytes, then 35 more bytes: the prefix ends after the first byte of 똠 on line 656.
    const lines = `${'a'.repeat(99)}\n`.repeat(655);
    const bytes = Buffer.from(`${lines}${'a'.repeat(PREVIEW_TEXT_DETECT_BYTES - 1 - lines.length)}똠\n`, 'utf8');
    const window = await preview(chunked(bytes, [PREVIEW_TEXT_DETECT_BYTES]), { extension: '.txt', window: { from: 656, limit: 500 } });
    expect(window).toMatchObject({ encoding: 'utf-8', encodingReplaced: false });
    expect(window.rows).toEqual([{ row: 656, cells: [`${'a'.repeat(35)}똠`] }]);
  });

  it('honours encoding=cp949 over a detection that saw only ASCII, and flags the replaced characters without it', async () => {
    // The Korean starts after the detection prefix, so detection reads UTF-8 and the CP949 bytes come out replaced.
    const head = `${'x'.repeat(PREVIEW_TEXT_DETECT_BYTES)}\n`;
    const bytes = Buffer.concat([Buffer.from(head), iconv.encode('똠양꿍,됬다\n', 'cp949')]);
    const insideFirstSyllable = head.length + 1;
    const detected = await preview(chunked(bytes, [insideFirstSyllable]));
    expect(detected).toMatchObject({ encoding: 'utf-8', encodingReplaced: true });
    const forced = await preview(chunked(bytes, [insideFirstSyllable]), { window: { from: 1, limit: 500, encoding: 'cp949' } });
    expect(forced).toMatchObject({ encoding: 'cp949', encodingReplaced: false });
    expect(forced.rows[1]).toEqual({ row: 2, cells: ['똠양꿍', '됬다'] });
  });
});

describe('source row numbers', () => {
  const golden = [
    [1, 'id', 'note', 'value'],
    [2, '1', 'first line\nsecond line', '10'],
    [4, ''],
    [5, '2', 'plain', '20'],
    [6, ''],
    [7, ''],
    [8, '3', 'quoted "inner", comma', '30'],
    [9, '4', 'a\nb\nc', '40'],
    [12, '5', 'last', '50'],
  ];

  it('numbers each record by its first physical line, header, empty lines and quoted newlines included', async () => {
    const window = await preview(chunked(fixture('rows-golden.csv')));
    expect(rowsOf(window)).toEqual(golden);
    expect(window.nextFrom).toBeNull();
  });

  it.each([1, 2, 3, 4])('gives the same numbers when walked in windows of %i through nextFrom', async (limit) => {
    const walked: unknown[] = [];
    let from: number | null = 1;
    while (from !== null) {
      const window: TextPreviewWindow = await preview(chunked(fixture('rows-golden.csv'), [7, 30]), { window: { from, limit } });
      expect(window.rows.length).toBeLessThanOrEqual(limit);
      walked.push(...rowsOf(window));
      from = window.nextFrom;
    }
    expect(walked).toEqual(golden);
  });

  it('starts a window at the first record that begins at or after `from`, never inside a record', async () => {
    const window = await preview(chunked(fixture('rows-golden.csv')), { window: { from: 10, limit: 500 } });
    expect(rowsOf(window)).toEqual([[12, '5', 'last', '50']]);
    const inner = await preview(chunked(fixture('rows-golden.csv')), { window: { from: 3, limit: 2 } });
    expect(rowsOf(inner)).toEqual([[4, ''], [5, '2', 'plain', '20']]);
    expect(inner.nextFrom).toBe(6);
  });

  it('counts \\r\\n, \\n and \\r as one line break each, the same with and without a delimiter', async () => {
    const bytes = Buffer.from('a,1\r\nb,2\rc,3\n\r\nd,4');
    // Cut between \r and \n so the pair straddles two chunks.
    const comma = await preview(chunked(bytes, [4]));
    const none = await preview(chunked(bytes, [4]), { window: { from: 1, limit: 500, delimiter: 'none' } });
    expect(rowsOf(comma)).toEqual([[1, 'a', '1'], [2, 'b', '2'], [3, 'c', '3'], [4, ''], [5, 'd', '4']]);
    expect(rowsOf(none)).toEqual([[1, 'a,1'], [2, 'b,2'], [3, 'c,3'], [4, ''], [5, 'd,4']]);
  });

  // Fix round 1 (C1): csv-parse's `info.lines` counts a `\r\n` inside quotes as two lines.
  describe('line breaks inside quotes', () => {
    const text = 'id,note\r\n1,"x\r\ny"\r\n2,"p\rq\nr"\r\n3,z\r\n4,w';
    // Cuts inside the first quoted \r\n and between the \r and \n that end its record.
    const cuts = [text.indexOf('\r\ny"') + 1, text.indexOf('"\r\n2') + 2];
    const comma = [[1, 'id', 'note'], [2, '1', 'x\r\ny'], [4, '2', 'p\rq\nr'], [7, '3', 'z'], [8, '4', 'w']];
    const none = [[1, 'id,note'], [2, '1,"x'], [3, 'y"'], [4, '2,"p'], [5, 'q'], [6, 'r"'], [7, '3,z'], [8, '4,w']];

    it.each([
      ['comma', comma],
      ['none', none],
    ] as const)('counts each break inside or outside quotes as one physical line (%s), in every window', async (delimiter, expected) => {
      for (const limit of [500, 1, 2, 3]) {
        const walked: unknown[] = [];
        let from: number | null = 1;
        while (from !== null) {
          const window: TextPreviewWindow = await preview(chunked(Buffer.from(text), cuts), { window: { from, limit, delimiter } });
          walked.push(...rowsOf(window));
          from = window.nextFrom;
        }
        expect(walked, `limit ${limit}`).toEqual(expected);
      }
    });

    it('gives the rows after a quoted break the same number with and without a delimiter', async () => {
      const comma = await preview(chunked(Buffer.from(text), cuts), { window: { from: 7, limit: 500 } });
      const none = await preview(chunked(Buffer.from(text), cuts), { window: { from: 7, limit: 500, delimiter: 'none' } });
      expect(comma.rows.map(row => row.row)).toEqual(none.rows.map(row => row.row));
      expect(rowsOf(comma)).toEqual([[7, '3', 'z'], [8, '4', 'w']]);
    });
  });
});

describe('delimiter', () => {
  it.each(['.txt', '.log'] as const)('detects consistent tab columns in %s', async extension => {
    const window = await preview(chunked(Buffer.from('\uFEFFname\tvalue\r\n\r\nEQ-A01\t2'), [4]), { extension });
    expect(window).toMatchObject({
      delimiter: 'tab',
      rows: [{ row: 1, cells: ['name', 'value'] }, { row: 2, cells: [''] }, { row: 3, cells: ['EQ-A01', '2'] }],
    });
  });

  it('keeps prose with inconsistent tabs intact', async () => {
    const window = await preview(chunked(Buffer.from('name\tvalue\nprose\twith\tmore tabs'), [4]), { extension: '.txt' });
    expect(window.delimiter).toBe('none');
    expect(window.rows[1]?.cells).toEqual(['prose\twith\tmore tabs']);
  });

  it('honors an explicit delimiter on a TSV-shaped text file', async () => {
    const window = await preview(chunked(Buffer.from('name\tvalue\nEQ-A01\t2'), [4]), {
      extension: '.txt', window: { from: 1, limit: 2, delimiter: 'none' },
    });
    expect(window.delimiter).toBe('none');
    expect(window.rows[0]?.cells).toEqual(['name\tvalue']);
  });

  it('reads .txt as one cell per line, quotes and tabs kept as text', async () => {
    const window = await preview(chunked(fixture('lines.txt'), [5]), { extension: '.txt' });
    expect(window.delimiter).toBe('none');
    expect(rowsOf(window)).toEqual([[1, 'plain line'], [2, '"quoted, with comma"'], [3, 'a\ttab\tline'], [4, ''], [5, 'last "open quote']]);
  });

  it.each([
    ['.tsv', undefined, 'tab', [['a', 'b,c']]],
    ['.log', undefined, 'none', [['a\tb,c']]],
    ['.csv', 'tab', 'tab', [['a', 'b,c']]],
    ['.tsv', 'comma', 'comma', [['a\tb', 'c']]],
  ] as const)('%s with delimiter %s splits by %s', async (extension, delimiter, named, cells) => {
    const window = await preview(chunked(Buffer.from('a\tb,c\n')), { extension, window: { from: 1, limit: 500, ...(delimiter ? { delimiter } : {}) } });
    expect(window.delimiter).toBe(named);
    expect(cellsOf(window)).toEqual(cells);
  });
});

describe('caps', () => {
  it('keeps the first 200 columns and flags the rest', async () => {
    const wide = Array.from({ length: PREVIEW_TEXT_MAX_COLUMNS + 1 }, (_, i) => `c${i}`).join(',');
    const window = await preview(chunked(Buffer.from(`${wide}\nshort\n`)));
    expect(window.rows[0]?.cells).toHaveLength(PREVIEW_TEXT_MAX_COLUMNS);
    expect(window.rows[0]?.cells.at(-1)).toBe(`c${PREVIEW_TEXT_MAX_COLUMNS - 1}`);
    expect(window.truncated).toEqual({ columns: true, cells: false });
  });

  it.each([
    ['comma', '.csv'],
    ['none', '.txt'],
  ] as const)('cuts a cell over 2 000 characters and flags it (%s)', async (_label, extension) => {
    const long = '가'.repeat(PREVIEW_TEXT_MAX_CELL_CHARS + 1);
    const window = await preview(chunked(Buffer.from(`${long}\nok\n`), [1001]), { extension });
    expect(window.rows[0]?.cells).toEqual(['가'.repeat(PREVIEW_TEXT_MAX_CELL_CHARS)]);
    expect(window.rows[1]).toEqual({ row: 2, cells: ['ok'] });
    expect(window.truncated).toEqual({ columns: false, cells: true });
  });

  it('never cuts a surrogate pair in half', async () => {
    const window = await preview(chunked(Buffer.from(`${'a'.repeat(PREVIEW_TEXT_MAX_CELL_CHARS - 1)}😀\n`)));
    expect(window.rows[0]?.cells[0]).toBe('a'.repeat(PREVIEW_TEXT_MAX_CELL_CHARS - 1));
    expect(window.truncated.cells).toBe(true);
  });

  it('answers flags false when nothing was cut', async () => {
    expect((await preview(chunked(fixture('rows-golden.csv')))).truncated).toEqual({ columns: false, cells: false });
  });

  it('ends a window early when its cells reach the window character budget, and nextFrom continues there', async () => {
    const cell = 'x'.repeat(PREVIEW_TEXT_MAX_CELL_CHARS);
    const record = Array.from({ length: PREVIEW_TEXT_MAX_COLUMNS }, () => cell).join(',');
    const perRecord = PREVIEW_TEXT_MAX_COLUMNS * PREVIEW_TEXT_MAX_CELL_CHARS;
    const fits = Math.floor(PREVIEW_TEXT_WINDOW_MAX_CHARS / perRecord);
    const window = await preview(chunked(Buffer.from(`${record}\n`.repeat(fits + 2))));
    expect(window.rows).toHaveLength(fits);
    expect(window.nextFrom).toBe(fits + 1);
  });

  it('the caps are the contract’s: a window at every cap parses, one more column or character does not', () => {
    const atCap: TextPreviewWindow & { attachmentId: string; sha256: string } = {
      attachmentId: 'synthetic', sha256: 'a'.repeat(64), format: 'text', encoding: 'utf-8', delimiter: 'comma', sheet: null, sheets: [],
      rows: [{ row: 1, cells: Array.from({ length: PREVIEW_TEXT_MAX_COLUMNS }, () => 'x'.repeat(PREVIEW_TEXT_MAX_CELL_CHARS)) }],
      nextFrom: null, truncated: { columns: true, cells: true }, encodingReplaced: false,
    };
    expect(attachmentPreviewSchema.safeParse(atCap).success).toBe(true);
    const wider = { ...atCap, rows: [{ row: 1, cells: [...(atCap.rows[0]?.cells ?? []), 'x'] }] };
    const longer = { ...atCap, rows: [{ row: 1, cells: ['x'.repeat(PREVIEW_TEXT_MAX_CELL_CHARS + 1)] }] };
    expect(attachmentPreviewSchema.safeParse(wider).success).toBe(false);
    expect(attachmentPreviewSchema.safeParse(longer).success).toBe(false);
  });
});

// Fix round 1 (C3): a full window stands whatever follows it, and learning where the next record starts reads little.
describe('the record after a full window', () => {
  /** `head`, then `tailBytes` of `x` in 64 KiB chunks, never closed; counts what the reader pulled. */
  function openTail(head: string, tailBytes: number) {
    const counter = { bytes: 0 };
    const filler = Buffer.alloc(SOURCE_CHUNK_BYTES, 'x');
    async function* chunks() {
      counter.bytes += head.length;
      yield Buffer.from(head);
      for (let sent = 0; sent < tailBytes; sent += filler.length) {
        counter.bytes += filler.length;
        yield filler;
      }
    }
    return { source: Readable.from(chunks()), counter };
  }

  it('keeps the window and points nextFrom at a record that never closes its quote; that window refuses', async () => {
    const bytes = Buffer.from('a,1\nb,2\nc,"open\nmore\n');
    const window = await preview(chunked(bytes, [12]), { window: { from: 1, limit: 2 } });
    expect(rowsOf(window)).toEqual([[1, 'a', '1'], [2, 'b', '2']]);
    expect(window.nextFrom).toBe(3);
    expect(await previewText({ source: chunked(bytes), extension: '.csv', window: { from: 3, limit: 2 } }))
      .toEqual({ ok: false, code: 'preview.unsupported' });
  });

  it('answers a full window at once while the source still has a read pending (budget far away)', async () => {
    // One chunk past the detection prefix, then the source neither sends more nor ends: the stop must not wait for it.
    const stalled = new Readable({ read() {} });
    stalled.push(Buffer.from('a,1\n'.repeat(PREVIEW_TEXT_DETECT_BYTES / 2)));
    const result = await previewText({ source: stalled, extension: '.csv', window: { from: 1, limit: 1 }, budgetMs: 60_000 });
    expect(result).toMatchObject({ ok: true, window: { rows: [{ row: 1 }], nextFrom: 2 } });
    expect(stalled.destroyed).toBe(true);
  }, 3_000);

  it.each([
    ['a quote that never closes', 'a,1\nb,2\nc,"open\nmore\n', [1, 2], 3],
    ['a record over the record cap', `a,1\nb,"${'x'.repeat(PREVIEW_TEXT_MAX_RECORD_BYTES + 1)}"\n`, [1], 2],
  ] as const)('keeps the rows before %s when the window is not full yet, and points nextFrom at it', async (_label, text, rows, nextFrom) => {
    const window = await preview(chunked(Buffer.from(text)), { window: { from: 1, limit: 500 } });
    expect(window.rows.map(row => row.row)).toEqual(rows);
    expect(window.nextFrom).toBe(nextFrom);
  });

  it.each([
    ['an open quote', '.csv', 'a,1\nb,2\nc,"'],
    ['an unquoted field', '.csv', 'a,1\nb,2\nc,'],
    ['a line without a break', '.txt', 'a,1\nb,2\nc,'],
  ] as const)('learns where the next record starts without reading the rest of %s (8 MiB, no end)', async (_label, extension, head) => {
    const { source, counter } = openTail(head, 8 * MiB);
    const window = await preview(source, { extension, window: { from: 1, limit: 2 } });
    expect(window.rows.map(row => row.row)).toEqual([1, 2]);
    expect(window.nextFrom).toBe(3);
    expect(counter.bytes).toBeLessThanOrEqual(MiB);
  });
});

describe('refusals', () => {
  it('answers preview.too_large for a record over the record cap', async () => {
    const huge = `a,"${'x'.repeat(PREVIEW_TEXT_MAX_RECORD_BYTES + 1)}"\n`;
    expect(await previewText({ source: chunked(Buffer.from(huge)), extension: '.csv', window: { from: 1, limit: 10 } }))
      .toEqual({ ok: false, code: 'preview.too_large' });
  });

  it('answers preview.unsupported for a quote that never closes', async () => {
    expect(await previewText({ source: chunked(Buffer.from('a,"b\nc')), extension: '.csv', window: { from: 1, limit: 10 } }))
      .toEqual({ ok: false, code: 'preview.unsupported' });
  });

  it.each([
    ['while detecting the encoding', 'a,b\n'],
    // Past the detection prefix but fewer rows than the window asks for, so the reader waits for more.
    ['while filling the window', `${'x'.repeat(255)}\n`.repeat(300)],
  ])('answers preview.timeout when the budget runs out %s, and stops the source', async (_label, sent) => {
    const slow = new Readable({ read() {} });
    slow.push(Buffer.from(sent)); // then nothing more, never the end
    const started = performance.now();
    const result = await previewText({ source: slow, extension: '.csv', window: { from: 1, limit: 500 }, budgetMs: 50 });
    expect(result).toEqual({ ok: false, code: 'preview.timeout' });
    expect(slow.destroyed).toBe(true);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('rejects with the reason when the caller aborts, and stops the source', async () => {
    const slow = new Readable({ read() {} });
    const controller = new AbortController();
    const pending = previewText({ source: slow, extension: '.csv', window: { from: 1, limit: 10 }, signal: controller.signal });
    controller.abort(new Error('client left'));
    await expect(pending).rejects.toThrow('client left');
    expect(slow.destroyed).toBe(true);
  });
});

describe('resuming from a parser checkpoint', () => {
  it.each([
    { encoding: 'cp949', codec: 'cp949', prefix: '', delimiter: 'comma', head: '이름,비고\r\n똠,"됬다\r\n계속"\r\n', tail: '마침,값\n', next: 4 },
    { encoding: 'utf-8-bom', codec: 'utf-8', prefix: '\uFEFF', delimiter: 'comma', head: '이름,비고\r\n똠,"됬다\n계속"\r', tail: '\uFEFF마침,값\n', next: 4 },
    { encoding: 'utf-8', codec: 'utf-8', prefix: '', delimiter: 'none', head: '이름\r\n똠\r\n', tail: '마침\n', next: 3 },
  ] as const)('finds the source byte offset and resumes with $encoding and $delimiter', async ({ encoding, codec, prefix, delimiter, head, tail, next }) => {
    // Push the last break beyond detection so the raw index and decoder see the cuts as separate chunks.
    const paddedHead = head.replace('\r\n', `${'x'.repeat(PREVIEW_TEXT_DETECT_BYTES)}\r\n`);
    const before = iconv.encode(prefix + paddedHead, codec, { addBOM: false });
    const after = iconv.encode(tail, codec);
    const bytes = Buffer.concat([before, after]);
    const source = () => chunked(bytes, [before.length - 1, before.length, before.length + 1]);
    const first = await previewText({ source: source(), extension: '.csv', window: { from: 1, limit: 2, delimiter } });
    expect(first).toMatchObject({ ok: true, window: { nextFrom: next }, nextOffset: before.length });
    if (!first.ok || first.nextOffset === null) throw new Error('missing preview checkpoint');
    const resumed = await previewText({
      source: chunked(bytes.subarray(first.nextOffset), [1]),
      extension: '.csv',
      window: { from: next, limit: 2, delimiter },
      start: { row: next, offset: first.nextOffset, encoding },
    });
    const full = await previewText({ source: source(), extension: '.csv', window: { from: next, limit: 2, delimiter } });
    expect(resumed).toEqual(full);
    expect(resumed).toMatchObject({ ok: true, nextOffset: null });
  });
});
