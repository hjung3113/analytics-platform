import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { useI18n } from '@ap/kernel';
import { itemAt } from '../../itemAt';
import type { HeatmapCell, HeatmapSpec } from '../heatmapOption';
import { arrive, AXIS_CHARTS, beside, engines, frame, frames, installUnitCharts, kind, mount, NAMES, painted, paintAt, paintedWidth, plotRects, press, resize, series, widen, type Box, type PanelSize } from './unitCharts';

/** The engine and these tests wait for frames. A frame that comes at once and not 60 times a second leaves their order and saves the waiting. */
vi.hoisted(() => {
  const waiting = new Map<number, ReturnType<typeof setTimeout>>();
  let last = 0;
  window.requestAnimationFrame = done => { const id = last += 1; waiting.set(id, setTimeout(() => { waiting.delete(id); done(performance.now()); }, 0)); return id; };
  window.cancelAnimationFrame = id => { clearTimeout(waiting.get(id)); waiting.delete(id); };
});

/**
 * The five properties of a unit (#4605). The place of a unit follows from what the chart declares, so each sweep takes the longest unit an axis
 * has room for and one that is a letter longer. P5, the height of the plot, needs a browser: `apps/platform-e2e/tests-storybook/chart-unit-line.spec.ts`.
 */
installUnitCharts();

/** A letter in the width table of the rule, at 12px. */
const LETTER = 7.2;
/** Px kept free of the unit for the shortest label: three broad letters, an ellipsis, a space and the brackets. */
const LABEL = 64.2;
/** Px of the unit that each axis has at any size (chart contract §16 (15)). */
const ROOMS: Record<keyof typeof AXIS_CHARTS, number> = {
  'vertical bars': 52, 'lines': 52, 'two value axes': 52, 'rows': 48, 'rows of a fixed pitch': 128, 'rows with a measured gutter': 20, 'rows in groups': 74.4, 'rows with labels': 16,
  'Top N': 40, 'box plot': 64, 'Pareto': 64, 'scatter, y': 112 - LABEL, 'scatter, x': 212 - LABEL, 'histogram': 212 - LABEL,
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
const NUMBER = /^-?[\d,.]+$/;

describe('P1 a unit stands in one place, on the canvas and clear of the numbers', () => {
  /** The name of each axis that says a unit: whole, or with its last letters gone where `cut` allows it. */
  function expectClear(units: readonly string[], [width, height]: PanelSize, cut: boolean, where: string) {
    const texts = painted();
    for (const unit of units) {
      const letter = itemAt([...unit], 0);
      const names = texts.filter(({ text, axisName }) => axisName && text.includes(letter));
      expect(names, where).toHaveLength(1);
      expect(beside().filter(text => text.includes(letter)), where).toEqual([]);
      const name = itemAt(names, 0);
      if (!cut) expect(name.text, where).toContain(unit);
      expect([name.x >= -0.01, name.x + name.width <= width + 0.01, name.y >= -0.01, name.y + name.height <= height + 0.01], `${where}: ${JSON.stringify(name)}`).toEqual([true, true, true, true]);
      expect(texts.filter(text => text !== name && meets(text, name)).map(({ text }) => text), where).toEqual([]);
      // Beside a number on its own line the unit keeps 8px, whichever number that is.
      for (const tick of texts.filter(text => NUMBER.test(text.text) && text.y < name.y + name.height && name.y < text.y + text.height)) {
        expect(Math.max(tick.x - name.x - name.width, name.x - tick.x - tick.width), `${where}: ${tick.text}`).toBeGreaterThanOrEqual(8 - 0.01);
      }
    }
  }
  /** The longest unit its axis has room for. That one letter more leaves the axis, for each kind and at each step, is in P2. */
  const unitsOf = (name: string, { letter, other }: { letter: string; other: string }) => (name === 'two value axes' ? [letter, other] : [letter]).map(each => each.repeat(Math.floor(ROOMS[name]! / LETTER)));
  it.each(KINDS.flatMap(name => FONTS.map(font => [name, font.ratio, font] as const)))('%s, letters x %f', async (name, ratio, font) => {
    const units = unitsOf(name, font);
    for (const values of TICKS) {
      paintAt(ratio);
      await mount(build(name)(itemAt(units, 0), values, units[1] ?? ''), itemAt(SIZES, 0));
      await arrive();
      for (const size of SIZES) {
        if (size !== SIZES[0]) await resize(size);
        expectClear(units, size, ratio > 1, `ticks to ${values[0]}, ${size.join('x')}`);
      }
      cleanup();
    }
  });
  // One kind for each way a name is fitted: over one axis, over two, before the numbers, in the middle. The engine holds the narrow widths then.
  it.each(['vertical bars', 'two value axes', 'rows', 'Top N', 'scatter, y', 'scatter, x'])('%s, when a font twice as wide replaces the one that was drawn', async name => {
    const units = unitsOf(name, { letter: 'x', other: 'd' });
    for (const values of TICKS) for (const size of SIZES) {
      paintAt(1);
      await mount(build(name)(itemAt(units, 0), values, units[1] ?? ''), size);
      const where = `ticks to ${values[0]}, ${size.join('x')}`;
      expectClear(units, size, false, `${where}, before`);
      await widen(2);
      expectClear(units, size, true, `${where}, after`);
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
  /** A menu names what the axis measures in the reader's language. */
  function Localized({ build: chart }: { build: (label: string) => ReactElement }) { return chart(useI18n().lang === 'ko' ? '처리량' : 'Mean elapsed time of all steps'); }
  it.each([['scatter, y', 0], ['scatter, y', 1], ['scatter, x', 0], ['scatter, x', 1], ['histogram', 0], ['histogram', 1]] as const)('%s, %i letters past its room: the label in another language', async (name, more) => {
    const unit = 'v'.repeat(Math.floor(ROOMS[name]! / LETTER) + more);
    const points = [{ id: 'A', x: 1, y: 2 }, { id: 'B', x: 3, y: 4 }];
    await mount(<Localized build={label => name === 'histogram' ? kind('', { kind: 'histogram', xLabel: label, xUnit: unit, bins: [{ start: 0, end: 1, count: 3 }] })
      : name === 'scatter, x' ? kind('', { kind: 'scatter', xLabel: label, xUnit: unit, yLabel: 'Y', points }) : kind(unit, { kind: 'scatter', xLabel: 'X', xUnit: '', yLabel: label, points })} />, [340, 320]);
    const seen = [];
    for (let i = 0; i < 3; i += 1) { seen.push([placeOf('v'), plotRects()]); await press('other language'); }
    expect(seen).toEqual(seen.map(() => [more ? [0, 1] : [1, 0], plotRects()]));
  });
});

/** A sweep draws 80 cells at 86 sizes: 3 s here, and over the 5 s of a test on a shared CI machine. */
describe('P3 a mark in a cell of a heatmap takes no number from another cell', { timeout: 30_000 }, () => {
  const [COLUMNS, ROWS] = [8, 10];
  const status = { tone: 'danger', label: 'Check' } as const;
  /** Each cell has a value of its own, so a number on the canvas says which cell wrote it. */
  const grid = (marks: readonly number[], more: Partial<HeatmapSpec> = {}): HeatmapSpec => ({
    kind: 'heatmap', xLabels: Array.from({ length: COLUMNS }, (_, i) => `C${i}`), yLabels: Array.from({ length: ROWS }, (_, i) => `R${i}`), ...more,
    cells: Array.from({ length: COLUMNS * ROWS }, (_, i): HeatmapCell => ({ x: `C${i % COLUMNS}`, y: `R${Math.floor(i / COLUMNS)}`, value: 100 + i, ...(marks.includes(i) ? { status } : {}) })),
  });
  const EVERY = Array.from({ length: COLUMNS * ROWS }, (_, i) => i);
  /** The canvas of a full 680x420 panel: 110px of it are the page around the plot. The rule was found there. */
  const FULL_PANEL: PanelSize = [680, 310];
  const SWEEP: PanelSize[] = [FULL_PANEL, [220, 170], [680, 420], ...[260, 480, 680, 900].flatMap(width => [170, 280, 300, 330, 360, 400, 440, 480, 600, 900].map(height => [width, height] as const))];
  /** The sides of a cell without its gaps. */
  const cell = () => { const { width, height } = itemAt(plotRects(), 0); return [width / COLUMNS, height / ROWS].map(pitch => pitch - Math.min(8, pitch / 4)) as [number, number]; };
  /** What each cell shows: its number, and the mark that stands in it. */
  function read() {
    const chart = itemAt(engines(), 0);
    const [width, height] = cell();
    const texts = painted();
    const numbers = new Map(texts.flatMap(text => /^1\d\d$/.test(text.text) ? [[Number(text.text) - 100, text] as const] : []));
    const marks = new Map<number, Box>();
    for (const text of texts) if (text.text === '■') {
      const at = [text.x + text.width / 2, text.y + text.height / 2];
      const own = EVERY.filter(i => { const [x = 0, y = 0] = chart.convertToPixel('grid', [i % COLUMNS, Math.floor(i / COLUMNS)]); return Math.abs(x - at[0]!) <= width / 2 && Math.abs(y - at[1]!) <= height / 2; });
      expect(own).toHaveLength(1);
      marks.set(itemAt(own, 0), text);
    }
    return { numbers, marks };
  }
  /** Whether a text of this size stands in a cell, inside a ring of 2px or, in a pale cell, of 4px. Between the two either answer is right. */
  const holds = ([width, height]: readonly [number, number], cellSize: readonly [number, number]) => {
    const fits = (free: number) => width <= cellSize[0] - 2 * free && height <= cellSize[1] - 2 * free;
    return fits(1 + 4) ? 'yes' : fits(1 + Math.min(2, Math.min(...cellSize) / 4)) ? 'either' : 'no';
  };
  const FORMS = ['above', 'beside', 'mark', 'value'] as const;
  function formsOf(cellSize: readonly [number, number]) {
    const [number, badge] = [paintedWidth('100'), paintedWidth('■') + 4];
    const sizes = { above: [Math.max(number, badge), 12 + 2 + 12], beside: [number + 4 + badge, 12], mark: [badge, 12], value: [number, 12] } as const;
    const allowed: string[] = [];
    for (const form of FORMS) { const fit = holds(sizes[form], cellSize); if (fit !== 'no') allowed.push(form); if (fit === 'yes') return allowed; }
    return [...allowed, 'none'];
  }
  const formOf = (number: Box | undefined, mark: Box | undefined) => number && mark ? mark.y >= number.y + number.height ? 'above' : 'beside' : mark ? 'mark' : number ? 'value' : 'none';
  /** Sizes one chart in the font it was first drawn in and again in a wider one that arrives after that. */
  async function sweep(spec: HeatmapSpec, visit: (where: string) => void) {
    paintAt(1);
    await mount(kind('', spec, { chrome: 'full' }), [900, 900]);
    for (const ratio of [1, 1.6]) {
      if (ratio !== 1) await widen(ratio);
      for (const size of SWEEP) { await resize(size); visit(`${size.join('x')}, letters x ${ratio}`); }
    }
    cleanup();
  }
  /** Without a mark a cell keeps 1px free on each side of its number. The first case below holds the chart to this, and the next two build on it. */
  const plainFits = ([width, height]: readonly [number, number]) => paintedWidth('100') <= width - 2 && 12 <= height - 2;
  it('with no mark', async () => {
    const plain = new Map<string, number>();
    await sweep(grid([]), where => {
      const { numbers } = read();
      expect(numbers.size, where).toBe(plainFits(cell()) ? EVERY.length : 0);
      plain.set(where, numbers.size);
    });
    expect(new Set(plain.values())).toEqual(new Set([0, EVERY.length]));
    expect(plain.get('680x310, letters x 1')).toBe(EVERY.length);
  });
  it.each<[string, readonly number[]]>([['two cells', [9, 44]], ['each cell', EVERY]])('with a mark on %s', async (_, marked) => {
    const forms = new Set<string>();
    await sweep(grid(marked), where => {
      const { numbers, marks } = read();
      const size = cell();
      const unmarked = EVERY.filter(i => !marked.includes(i));
      expect(unmarked.filter(i => numbers.has(i)), where).toHaveLength(plainFits(size) ? unmarked.length : 0);
      expect(unmarked.filter(i => marks.has(i)), where).toEqual([]);
      for (const i of marked) {
        const [number, mark] = [numbers.get(i), marks.get(i)];
        const form = formOf(number, mark);
        const badge = holds([paintedWidth('■') + 4, 12], size);
        expect(plainFits(size) ? formsOf(size) : [...badge === 'no' ? [] : ['mark'], ...badge === 'yes' ? [] : ['none']], `${where}, cell ${size.map(px => px.toFixed(1)).join('x')}`).toContain(form);
        forms.add(form);
        for (const text of [number, mark]) if (text) expect(text.width, where).toBeLessThanOrEqual(size[0]);
      }
    });
    // Without the 1px status frame (#4560 D3), the mark is 12px tall (same as '100') and narrower than '100', so 'mark' fits whenever 'value' would.
    expect(forms).toEqual(new Set(['above', 'beside', 'mark', 'none']));
  });
  it('a mark leaves every cell as large as it was', async () => {
    const seen: string[][] = [];
    for (const marked of [[], [9, 44], EVERY]) {
      const cells: string[] = [];
      paintAt(1);
      await mount(kind('', grid(marked), { chrome: 'full' }), [900, 900]);
      for (const size of [FULL_PANEL, [480, 280], [260, 330], [220, 170]] as const) { await resize(size); cells.push(cell().map(px => px.toFixed(2)).join('x')); }
      cleanup();
      seen.push(cells);
    }
    expect(new Set(seen[0]).size).toBe(4);
    expect(seen.slice(1)).toEqual([seen[0], seen[0]]);
  });
  it('and with a border for a mark, its number stands alone in the ring', async () => {
    await sweep(grid([9, 44], { statusDisplay: 'border' }), where => {
      const { numbers, marks } = read();
      const size = cell();
      const fit = plainFits(size) ? holds([paintedWidth('100'), 12], size) : 'no';
      expect(marks.size, where).toBe(0);
      if (fit !== 'either') expect([9, 44].filter(i => numbers.has(i)), where).toHaveLength(fit === 'yes' ? 2 : 0);
    });
  });
  it('and values on two lines are measured as they are drawn, the mark beside the last one', async () => {
    paintAt(1);
    const cells = Array.from({ length: 24 }, (_, i): HeatmapCell => ({ x: `C${i % 4}`, y: `R${Math.floor(i / 4)}`, value: i === 7 ? null : 101 + i, ...(i === 2 || i === 7 ? { status } : {}) }));
    await mount(kind('', { kind: 'heatmap', xLabels: ['C0', 'C1', 'C2', 'C3'], yLabels: Array.from({ length: 6 }, (_, i) => `R${i}`), cells, valueFormat: value => `${value}\nB` }), [260, 310]);
    const texts = painted();
    expect(texts.filter(({ text }) => /^1\d\d$/.test(text))).toHaveLength(23);
    const last = texts.filter(({ text }) => text === 'B');
    expect(last).toHaveLength(23);
    const value = itemAt(texts.filter(({ text }) => text === '103'), 0);
    expect(texts.filter(({ text, x, y }) => text === '■' && Math.abs(x - value.x) < 30 && y > value.y && y < value.y + 24)).toHaveLength(1);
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
  /** The unit and the format a menu declares, and what stands between a number and its unit in a reading. */
  const FORMATS = [['a format without the unit', 'qz', number, ' '], ['a format that ends in the unit', 'qz', (value: number) => `${number(value)} qz`, ' '], ['a padded percent, written by the format', ' % ', (value: number) => `${number(value)}%`, ''], ['a padded percent, not written by it', ' % ', number, ' '], ['no format', 'qz', undefined, ' ']] as const;
  const SHARES = ['50', '33.33333333333333', '16.666666666666664'];
  /**
   * What each surface says of the numbers above: `tips`, one part of each tooltip in order; `said`, the readings beside the picture; `strip`, the
   * line over a copied picture; `head` and `rows`, the whole file. `say` writes a number as this format and unit have it.
   */
  type Said = { tips: string[]; said: string[]; strip: string[]; head: string; rows: string[] };
  const byName = (row: (value: number, i: number) => string) => NAMES.map((name, i) => `${name},${row(itemAt(values, i), i)}`);
  const EXPECTED: Record<string, (say: (value: number) => string, unit: string) => Said> = {
    'vertical bars': (say, unit) => ({ tips: values.map(value => `Runs: ${say(value)} · `), said: [`Etch line · Runs · ${say(30)} · `, 'Polish line · Other · '], strip: ['Other: kg'], head: `x,Runs (${unit}),Other (kg),하한 (${unit}),상한 (${unit})`, rows: byName(value => `${value},${value},5,40`) }),
    'rows': (say, unit) => ({ tips: values.map(value => `Runs: ${say(value)}`), said: [`Runs: 최소 Polish line ${say(10)} · 최대 Etch line ${say(30)}`], strip: ['Other: kg'], head: `x,Runs (${unit}),Other (kg)`, rows: byName(value => `${value},${value}`) }),
    'heatmap': (say, unit) => ({ tips: values.map((value, i) => `${NAMES[i]} · Row: ${say(value)}`), said: [], strip: [`단위: ${unit}`], head: `x,y,값 (${unit})`, rows: byName(value => `Row,${value}`) }),
    'Top N': (say, unit) => ({ tips: values.map((value, i) => `${NAMES[i]} · ${say(value)}`), said: [], strip: [], head: `이름,값 (${unit})`, rows: byName(value => `${value}`) }),
    'box plot': (say, unit) => ({ tips: NAMES.map(name => `${name} · Min: ${say(1)} · Q1: ${say(2)} · 중앙값: ${say(3)} · Q3: ${say(4)} · Max: ${say(5)} · `), said: [], strip: [], head: `그룹,Min (${unit}),Q1 (${unit}),중앙값 (${unit}),Q3 (${unit}),Max (${unit}),n,이상치 (${unit})`, rows: byName(() => '1,2,3,4,5,미측정,[]') }),
    'Pareto': (say, unit) => ({ tips: values.map((value, i) => `${NAMES[i]} · ${say(value)} · `), said: [`합계 ${say(60)} · `], strip: [], head: `이름,값 (${unit}),누적 %`, rows: byName((value, i) => `${value},${['50', '83.33333333333334', '100'][i]}`) }),
    'donut': (say, unit) => ({ tips: values.map((value, i) => `${NAMES[i]}: ${say(value)} · `), said: [`합계 ${say(60)}`], strip: [`단위: ${unit}`], head: `이름,값 (${unit}),%`, rows: byName((value, i) => `${value},${SHARES[i]}`) }),
    'Sankey': (say, unit) => ({ tips: [`1단계 · Etch line · ${say(30)} · `, `Etch line → Clean line · ${say(30)} · `], said: [`전체 ${say(30).replace(new RegExp(` ?${unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '')} · `, `2단계 · Clean line · ${say(30)} · `], strip: [`단위: ${unit}`], head: `구분,단계,항목,출발,도착,경로,${unit},전체 대비 (%)`,
      rows: ['경로,,,,,Etch line → Clean line → Polish line,30,100', '항목,1단계,Etch line,,,,30,100', '항목,2단계,Clean line,,,,30,100', '항목,3단계,Polish line,,,,30,100', '흐름,1단계,,Etch line,Clean line,,30,100', '흐름,2단계,,Clean line,Polish line,,30,100'] }),
    'scatter': (say, unit) => ({ tips: values.map((value, i) => `Hours ${i + 1} · Size ${say(value)}`), said: [], strip: [], head: `ID,이름,그룹,Hours,Size (${unit})`, rows: values.map((value, i) => `P${i},P${i},기본 그룹,${i + 1},${value}`) }),
    'scatter of categories': (say, unit) => ({ tips: values.map(value => `Size: ${say(value)} · `), said: [], strip: [], head: `ID,이름,그룹,Line,Size (${unit}),하한 (${unit}),상한 (${unit})`, rows: values.map((value, i) => `P${i},P${i},기본 그룹,${NAMES[i]},${value},5,40`) }),
    'histogram': (say, unit) => ({ tips: values.map((value, i) => `${say(i + 1)} · 개수: ${value} · `), said: [], strip: [], head: `구간 시작 (${unit}),구간 끝 (${unit}),개수,비율 (%)`, rows: values.map((value, i) => `${i},${i + 1},${value},${SHARES[i]}`) }),
  };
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
    for (const select of document.querySelectorAll('select')) for (const { value } of [...select.options].filter((option, i, all) => !option.disabled && (i === all.length - 1 || all[i - 1]?.disabled !== false))) { fireEvent.change(select, { target: { value } }); await frames(); collect(); }
    // The bare number in the middle of a donut belongs to the picture, whose unit line speaks for it.
    return [...said].filter(text => text && !/^‹\d+›$/.test(text));
  }
  const PLACES = Object.keys(CHARTS).flatMap(name => FORMATS.map(([format, unit, write, gap]) => [name, format, unit, write, gap] as const));
  it.each(PLACES)('%s, %s', async (name, _, declared, write, gap) => {
    const unit = declared.trim();
    const between = name === 'Sankey' && unit === '%' ? '' : gap;
    const expected = EXPECTED[name]!(value => `${write ? number(value) : value}${between}${unit}`, unit);
    await mount(itemAt([CHARTS[name]!], 0)(declared, write), [680, 420]);
    const [tips, said] = [tooltips(name), await read()];
    expected.tips.forEach((tip, i) => { expect(tips[i]).toContain(tip); });
    for (const reading of expected.said) expect(said.some(text => text.includes(reading)), `${reading} in ${said.join(' | ')}`).toBe(true);
    // The total of a Sankey stands under the unit line and does not repeat it.
    const readings = [...tips, ...said.map(text => name === 'Sankey' ? text.replace(/전체 ‹[^›]*› ·/, '전체 ·') : text)];
    // A series in a unit of its own is read with that one.
    const [bracketed, attached] = [/‹[^›]*›(–‹[^›]*›)?/, new RegExp(`(‹[^›]*›|(?<=: )\\d+)(–‹[^›]*›( ?${unit})?)?( ?${unit}| kg)(?![ ]?${unit})`, 'g')];
    for (const reading of readings) {
      expect(reading).not.toMatch(/lx/);
      expect(reading, 'twice').not.toMatch(new RegExp(`${unit} ?${unit}`));
      if (write) expect(reading.replace(attached, ''), reading).not.toMatch(bracketed);
      // Beside a reading the unit stands in no heading of the same line.
      if (/‹/.test(reading) && unit !== '%') for (const line of reading.split('\n')) expect(line.replace(attached, ''), line).not.toContain(unit);
    }
    // The export of the picture.
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(function (this: HTMLCanvasElement) {
      return new Proxy({ canvas: this, measureText: (text: string) => ({ width: paintedWidth(text) }), fillText: (text: string) => { texts.push(text); } }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
    } as never);
    const open = async (label: string) => {
      if (!screen.queryByRole('button', { name: label })) await press('내보내기');
      await press(label);
    };
    await open('이미지 복사');
    expect(texts.filter(text => /lx|단위|Other/.test(text))).toEqual(expected.strip);
    // The picture has numbers beside it, and says the unit once: on that line or on an axis.
    expect(texts.length).toBeGreaterThan(expected.strip.length + (name === 'donut' ? -1 : 0));
    if (write === number && unit !== '%') expect(texts.filter(text => text.includes(unit))).toHaveLength(1);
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
    expect([head, ...rows]).toEqual([expected.head, ...expected.rows, '']);
  });
});
