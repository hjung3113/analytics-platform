import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { itemAt } from '../../itemAt';
import type { HeatmapCell, HeatmapSpec } from '../heatmapOption';
import { arrive, AXIS_CHARTS, beside, engines, frame, frames, installUnitCharts, kind, mount, NAMES, painted, paintAt, paintedWidth, plotRects, press, resize, series, type Box, type PanelSize } from './unitCharts';

/**
 * The five properties of a unit (#4605). The place of a unit follows from what the chart declares, so each sweep takes the longest unit an axis
 * has room for and one that is a letter longer. P5, the height of the plot, needs a browser: `apps/platform-e2e/tests-storybook/chart-unit-line.spec.ts`.
 */
installUnitCharts();

/** A letter in the width table of the rule, at 12px. */
const LETTER = 7.2;
/** Px of the unit that each axis has at any size, beside the words that stand with it (chart contract §16 (15)). */
const ROOMS: Record<keyof typeof AXIS_CHARTS, number> = {
  'vertical bars': 52, 'lines': 52, 'two value axes': 52, 'rows': 48, 'rows of a fixed pitch': 128, 'rows with a measured gutter': 20, 'rows in groups': 20, 'rows with labels': 16,
  'Top N': 40, 'box plot': 64, 'Pareto': 64, 'scatter, y': 112 - 25.8, 'scatter, x': 212 - 52.2, 'histogram': 212 - 52.2,
};
const KINDS = Object.keys(AXIS_CHARTS);
/** The engine keeps the width of a text it has measured, so each font has letters of its own. */
const FONTS = [{ ratio: 0.8, letter: 'z', other: 'q' }, { ratio: 1, letter: 'x', other: 'd' }, { ratio: 1.3, letter: 'v', other: 'b' }, { ratio: 2, letter: 'k', other: 'y' }] as const;
const TICKS = [[3, 2, 1], [1_000_000, 900_000, 800_000]] as const;
const SIZES: PanelSize[] = [[550, 320], [340, 320], [220, 170]];
const build = (name: string) => AXIS_CHARTS[name] ?? AXIS_CHARTS.lines!;

const saysOf = (letter: string) => (text: string) => new RegExp(`${letter}(${letter}|…)`).test(text);
const placeOf = (letter: string) => [painted().filter(({ text }) => saysOf(letter)(text)).length, beside().filter(saysOf(letter)).length];
const meets = (a: Box, b: Box) => a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height - 0.01 && b.y < a.y + a.height - 0.01;
const isRow = (name: string) => name.startsWith('rows') || name === 'Top N';

describe('P1 a unit stands in one place, on the canvas and clear of the numbers', () => {
  it.each(KINDS.flatMap(name => FONTS.map(font => [name, font.ratio, font] as const)))('%s, letters x %f', async (name, ratio, { letter, other }) => {
    for (const values of TICKS) for (const more of [0, 1]) {
      const count = Math.floor(ROOMS[name]! / LETTER) + more;
      const units = name === 'two value axes' ? [letter, other] : [letter];
      paintAt(ratio);
      await mount(build(name)(letter.repeat(count), values, other.repeat(count)), itemAt(SIZES, 0));
      await arrive();
      for (const size of SIZES) {
        await resize(size);
        const where = `${count} letters, ticks to ${values[0]}, ${size.join('x')}`;
        const texts = painted();
        for (const each of units) {
          expect(placeOf(each), where).toEqual(more ? [0, 1] : [1, 0]);
          for (const unit of texts.filter(({ text }) => saysOf(each)(text))) {
            if (ratio <= 1) expect(unit.text, where).toContain(each.repeat(count));
            expect([unit.x >= -0.01, unit.x + unit.width <= size[0] + 0.01, unit.y >= -0.01, unit.y + unit.height <= size[1] + 0.01], `${where}: ${JSON.stringify(unit)}`).toEqual([true, true, true, true]);
            expect(texts.filter(text => text !== unit && meets(text, unit)).map(({ text }) => text), where).toEqual([]);
            const zero = isRow(name) && texts.find(({ text }) => text === '0');
            if (zero) expect(zero.x - unit.x - unit.width, where).toBeGreaterThanOrEqual(8 - 0.01);
          }
        }
      }
      cleanup();
    }
  });
});

describe('P2 the unit never moves the plot, and never moves', () => {
  /** What happens to a chart while a reader looks at it. */
  const steps: [string, () => Promise<void>, frameOnly?: boolean][] = [
    ['a late font', arrive], ['another language', () => press('other language')], ['a hidden series', () => press('Lots', 'checkbox'), true],
    ['the series shown again', () => press('Lots', 'checkbox'), true], ['a zoom', () => press('확대'), true], ['a narrow panel', () => resize([340, 170])],
  ];
  const framed = new Set(KINDS.filter(name => !['Top N', 'box plot', 'Pareto', 'scatter, y', 'scatter, x', 'histogram'].includes(name)));
  async function run(name: string, unit: string, other: string, watch: string) {
    paintAt(1.3);
    await mount(build(name)(unit, [30, 20, 10], other, framed.has(name) ? 'full' : undefined), [550, 320]);
    const seen = [{ step: 'the first draw', rects: plotRects(), place: placeOf(watch) }];
    for (const [step, act, frameOnly] of steps) if (!frameOnly || framed.has(name)) {
      if (step === 'a zoom') {
        await press('other language');
        // Rows of a declared height are scrolled and not zoomed.
        if (!screen.queryByRole('button', { name: '확대' })) continue;
      }
      await act();
      seen.push({ step, rects: plotRects(), place: placeOf(watch) });
    }
    cleanup();
    return seen;
  }
  it.each(KINDS.flatMap(name => [0, 1].map(more => [name, more ? 'on the unit line' : 'on the axis', more] as const)))('%s, %s', async (name, _, more) => {
    const count = Math.floor(ROOMS[name]! / LETTER) + more;
    const seen = await run(name, 'v'.repeat(count), 'b'.repeat(count), 'v');
    // In the same place: one letter on the axis, or nothing there at all.
    const plain = await run(name, more ? '' : 'v', more ? '' : 'b', 'v');
    expect(seen.map(({ step, rects }) => [step, rects])).toEqual(plain.map(({ step, rects }) => [step, rects]));
    expect(seen.map(({ step, place }) => [step, place])).toEqual(seen.map(({ step }) => [step, more ? [0, 1] : [1, 0]]));
  });
});

describe('P3 the cells of a heatmap write all of their values or none', () => {
  const COLUMNS = ['C1', 'C2', 'C3', 'C4'];
  const ROWS = Array.from({ length: 6 }, (_, i) => `R${i}`);
  const status = { tone: 'warning', label: 'Check' } as const;
  const grid = (marks: number): HeatmapSpec => ({ kind: 'heatmap', xLabels: COLUMNS, yLabels: ROWS, cells: COLUMNS.flatMap((x, i) => ROWS.map((y, j): HeatmapCell => ({ x, y, value: 101 + i * 6 + j, ...(i * 6 + j < marks ? { status } : {}) }))) });
  const cell = () => { const { width, height } = itemAt(plotRects(), 0); const pitch = [width / COLUMNS.length, height / ROWS.length] as const; return pitch.map(px => px - Math.min(8, px / 4)) as [number, number]; };
  const read = () => {
    const texts = painted();
    return { numbers: texts.filter(({ text }) => /^\d{3}$/.test(text)), marks: texts.filter(({ text }) => text === '◆' || text === '▲' || text === '!') };
  };
  const SWEEP: PanelSize[] = [150, 260, 420, 700].flatMap(width => [130, 160, 190, 220, 260, 320, 420].map(height => [width, height] as const));
  it.each([['no mark', 0], ['one mark', 1], ['a mark on every cell', 24]] as const)('%s', async (_, marks) => {
    for (const ratio of [1, 1.6]) {
      paintAt(ratio);
      await mount(kind('', grid(marks)), [420, 320]);
      if (ratio !== 1) await arrive();
      const seen = new Set<number>();
      for (const size of SWEEP) {
        await resize(size);
        const { numbers, marks: glyphs } = read();
        const [width, height] = cell();
        const where = `${size.join('x')}, letters x ${ratio}, cell ${width.toFixed(1)}x${height.toFixed(1)}`;
        expect([0, 24], where).toContain(numbers.length);
        seen.add(numbers.length);
        for (const each of [...numbers, ...glyphs]) expect(each.width, where).toBeLessThanOrEqual(width);
        // The badge: its glyph with 3px on each side, a line of 12px in a border, and the ring of the cell round it.
        if (width >= paintedWidth('◆') + 6 + 16 && height >= Math.max(12, paintedWidth('국')) + 2 + 16) expect(glyphs, where).toHaveLength(marks);
      }
      expect(seen, `letters x ${ratio}`).toEqual(new Set([0, 24]));
      cleanup();
    }
  });
});

describe('P4 every reading says its unit once, and a table says it in the header', () => {
  /** A format that brackets its number, so the number of a reading and what follows it can be told from every other word. */
  const number = (value: number) => `‹${value}›`;
  const actions = { chrome: 'full', imageCopy: true, exportActions: { exportAllowed: true } } as const;
  type Format = ((value: number) => string) | undefined;
  const values = [30, 20, 10];
  const items = NAMES.map((label, i) => ({ id: label, label, value: itemAt(values, i), colorToken: 'chart-series-1' as const }));
  const bounds = new Map(NAMES.map(name => [name, { lower: 5, upper: 40 }]));
  const spec = (more: object) => (unit: string, valueFormat: Format) => kind(unit, { ...more, valueFormat } as never, actions as never);
  const other = { id: 'b', name: 'Other', unit: 'kg' };
  const frameOf = (more: object) => (unit: string, valueFormat: Format) => frame(unit, {
    series: [series(values), series(values, other), series(values, { id: 'c', name: 'Hidden', unit: 'lx' })], visibleSeriesIds: ['a', 'b'],
    ...actions, ...more, valueFormat,
  } as never);
  const CHARTS: Record<string, (unit: string, format: Format) => ReactElement> = {
    'vertical bars': frameOf({ vertical: { bounds, boundFormat: number } }),
    'rows': frameOf({ orientation: 'horizontal', horizontal: { minMax: true } }),
    'heatmap': spec({ kind: 'heatmap', xLabels: NAMES, yLabels: ['Row'], cells: NAMES.map((x, i) => ({ x, y: 'Row', value: itemAt(values, i) })) }),
    'Top N': spec({ kind: 'topNBar', defaultExpanded: true, items }),
    'box plot': spec({ kind: 'boxPlot', whisker: 'minMax', groups: NAMES.map(label => ({ id: label, label, stats: { min: 1, q1: 2, median: 3, q3: 4, max: 5 } })) }),
    'Pareto': spec({ kind: 'pareto', items }),
    'donut': spec({ kind: 'donut', slices: items }),
    'Sankey': spec({ kind: 'sankey', items: items.map(({ id, label }) => ({ id, label })), paths: [{ steps: NAMES, value: 30 }] }),
    'scatter': spec({ kind: 'scatter', xLabel: 'Hours', xUnit: '', yLabel: 'Size', points: values.map((y, i) => ({ id: `P${i}`, x: i + 1, y })) }),
    'scatter of categories': spec({ kind: 'scatter', xLabel: 'Line', xUnit: '', yLabel: 'Size', points: values.map((y, i) => ({ id: `P${i}`, x: null, category: itemAt(NAMES, i), y })), xCategories: { order: NAMES, bounds } }),
    'histogram': (unit, valueFormat) => spec({ kind: 'histogram', xLabel: 'Size', xUnit: unit, bins: values.map((count, i) => ({ start: i, end: i + 1, count })) })('', valueFormat),
  };
  const FORMATS = [['a format without the unit', 'qz', number], ['a format that ends in the unit', 'qz', (value: number) => `${number(value)} qz`], ['a padded percent, written by the format', ' % ', (value: number) => `${number(value)}%`], ['a padded percent, not written by it', ' % ', number], ['no format', 'qz', undefined]] as const;
  const csv: Blob[] = [];
  let texts: string[] = [];
  beforeEach(() => {
    csv.length = 0; texts = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (blob: Blob) => { csv.push(blob); return 'blob:x'; }, revokeObjectURL: () => {} }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => { done(new Blob(['x'], { type: 'image/png' })); });
  });
  const words = (html: unknown) => { const box = document.createElement('div'); if (html instanceof HTMLElement) box.append(html.cloneNode(true)); else box.innerHTML = String(html).replaceAll('<br/>', '\n'); return box.textContent ?? ''; };
  function tooltips(name: string): string[] {
    const { tooltip } = itemAt(engines(), 0).getOption() as { tooltip: { formatter?: (given: unknown) => unknown }[] };
    const said = (given: unknown) => words(itemAt(tooltip, 0).formatter?.(given) ?? '');
    if (CHARTS[name] === CHARTS['vertical bars'] || CHARTS[name] === CHARTS.rows) return NAMES.map((x, i) => said(['a', 'b'].map((seriesId, seriesIndex) => ({ seriesId, seriesIndex, dataIndex: i, name: x, marker: '', value: itemAt(values, i) }))));
    return [0, 1, 2].flatMap(dataIndex => (name === 'Sankey' ? ['node', 'edge'] : [undefined]).map(dataType => said({ seriesIndex: 0, dataIndex, dataType, name: itemAt(NAMES, dataIndex), data: { key: '' } })));
  }
  /** What is read beside the picture: the keyboard's point, the summary, the chosen point and the lists to choose from. */
  async function read(): Promise<string[]> {
    const said = new Set<string>();
    const collect = () => { for (const element of document.querySelectorAll<HTMLElement>('[aria-live], [role="status"], .sr-only, option, p')) if (!element.closest('table, ul, legend, [data-heatmap-step]') && !element.querySelector('table, ul, [data-heatmap-step], [data-chart-unit]')) said.add(element.textContent ?? ''); };
    collect();
    for (const box of document.querySelectorAll<HTMLElement>('[tabindex="0"]')) {
      act(() => { box.focus(); });
      for (const key of ['ArrowRight', 'Enter', 'ArrowDown']) { fireEvent.keyDown(box, { key }); await frames(); collect(); }
    }
    for (const select of document.querySelectorAll('select')) for (const { value } of [...select.options]) { fireEvent.change(select, { target: { value } }); await frames(); collect(); }
    // The bare number in the middle of a donut belongs to the picture, whose unit line speaks for it.
    return [...said].filter(text => text && !/^‹\d+›$/.test(text));
  }
  const PLACES = Object.keys(CHARTS).flatMap(name => FORMATS.map(([format, unit, write]) => [name, format, unit, write] as const));
  it.each(PLACES)('%s, %s', async (name, _, declared, write) => {
    const unit = declared.trim();
    await mount(itemAt([CHARTS[name]!], 0)(declared, write), [680, 420]);
    const readings = [...tooltips(name), ...await read()];
    // A series in a unit of its own is read with that one.
    const [bracketed, attached] = [/‹[^›]*›(–‹[^›]*›)?/, new RegExp(`(‹[^›]*›|(?<=: )\\d+)(–‹[^›]*›( ?${unit})?)?( ?${unit}| kg)(?![ ]?${unit})`, 'g')];
    for (const reading of readings) {
      expect(reading).not.toMatch(/lx/);
      expect(reading, 'twice').not.toMatch(new RegExp(`${unit} ?${unit}`));
      if (write) expect(reading.replace(attached, ''), reading).not.toMatch(bracketed);
      // Beside a reading the unit stands in no heading of the same line.
      if (/‹/.test(reading) && unit !== '%') for (const line of reading.split('\n')) expect(line.replace(attached, ''), line).not.toContain(unit);
    }
    if (write) expect(readings.filter(reading => reading.includes('‹')).length).toBeGreaterThan(2);
    // The export of the picture.
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      return new Proxy({ canvas: this, measureText: (text: string) => ({ width: paintedWidth(text) }), fillText: (text: string) => { texts.push(text); } }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
    } as never);
    const open = async (label: string) => {
      if (!screen.queryByRole('button', { name: label })) await press('내보내기');
      await press(label);
    };
    await open('이미지 복사');
    expect(texts.filter(text => /lx/.test(text))).toEqual([]);
    // The table and its file.
    if (!document.querySelector('table')) await press('표로 보기');
    const tables = [...document.querySelectorAll('table')];
    const heads = tables.flatMap(table => [...table.querySelectorAll('thead th')].map(({ textContent }) => textContent ?? ''));
    expect(heads.filter(head => head.split(unit).length > 2)).toEqual([]);
    expect(heads.some(head => head.includes(unit)), heads.join()).toBe(true);
    if (write === number || !write) for (const cell of tables.flatMap(table => [...table.querySelectorAll('tbody td')])) {
      // The members of a merged item are named with their values: no column holds them.
      if (!/, /.test(cell.textContent ?? '')) expect(cell.textContent).not.toMatch(new RegExp(`(›|\\d) ?(${unit}|%)`));
    }
    await open('내보내기 CSV');
    const file = await new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => { resolve(String(reader.result)); }; reader.readAsText(itemAt(csv.filter(({ type }) => type === 'text/csv'), 0)); });
    const [context = '', head = '', ...rows] = file.replace(/^\uFEFF/, '').split(/\r?\n/);
    expect(context).not.toMatch(/unit= | $/);
    expect(head).toContain(unit);
    expect(head).not.toMatch(new RegExp(`${unit} ?${unit}|\\( | \\)|lx`));
    expect(rows.join()).not.toContain(unit);
  });
});
