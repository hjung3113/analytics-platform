import { describe, expect, it } from 'vitest';
import { AXIS_LINES, LEAST_CHOSEN_PLOT, LEAST_PLOT, panelFit, type PanelParts } from '../chartTextFit';

/** Two hint lines of 20px, a quiet line of 20px, a selection of 24px in `kept`, and a legend of four lines of 24px. */
const parts = (room: number, over: Partial<PanelParts> = {}): PanelParts => ({ room, kept: 0, hints: [20, 20], quiet: 20, legend: { lines: [24, 46, 68, 90], most: 90 }, ...over });
const shown = (fit: ReturnType<typeof panelFit>) => [fit.hints, fit.quiet, fit.lines, fit.plot];

describe('panelFit (#4557): the plot has 60% of the height under the toolbar', () => {
  // 40% of the room is for the texts: 150 → 60, and so on.
  it.each<[string, PanelParts, [number, boolean, number, number]]>([
    ['shows everything where it all fits', parts(375), [2, true, 4, 225]],
    ['takes the last hint first', parts(374), [1, true, 4, 244]],
    ['takes the first hint next', parts(324), [0, true, 4, 214]],
    ['takes the quiet line after the hints', parts(274), [0, false, 4, 184]],
    ['cuts the legend line by line', parts(224), [0, false, 3, 156]],
    ['cuts it to two lines', parts(169), [0, false, 2, 123]],
    ['cuts it to one line', parts(114), [0, false, 1, 90]],
    ['keeps one line and floors the plot at LEAST_PLOT where less than 72px remains', parts(50), [0, false, 1, 72]],
    ['keeps what must stay and floors the plot at LEAST_PLOT when remaining height is smaller', parts(140, { kept: 60 }), [0, false, 1, 72]],
    ['floors the plot at LEAST_PLOT even when kept exceeds room', parts(40, { kept: 60 }), [0, false, 1, 72]],
    ['counts the lines of the axes as text', parts(375, { axes: 48 }), [0, false, 4, 285]],
    ['needs no legend', parts(100, { legend: { lines: [], most: 80 } }), [1, true, 0, 60]],
    ['drops quiet when a side legend is cut even if plot has >= 60%', parts(200, { hints: [], quiet: 20, legend: { lines: [], most: 80 }, side: 190 }), [0, false, 0, 200]],
    ['keeps quiet when a side legend fits beside the plot', parts(200, { hints: [], quiet: 20, legend: { lines: [], most: 80 }, side: 150 }), [0, true, 0, 180]],
    ['caps legend to whole lines at 80px (no scroll)', parts(400, { legend: { lines: [24, 46, 68, 90], most: 80 } }), [2, true, 3, 272]],
  ])('%s', (_name, input, expected) => {
    expect(shown(panelFit(input))).toEqual(expected);
  });

  it('shows the same with and without the line that stands in for the extra lines, and takes its height from the plot only', () => {
    const { plot: _, tableHeight: __, ...none } = panelFit(parts(100, { quiet: 0, extra: 30 }));
    expect(none.extra).toBe(false);
    for (const table of [undefined, 100, 400]) for (const extra of [20, 30, 60]) for (let room = 60; room <= 500; room += 1) {
      const input = parts(room, { quiet: 0, extra, ...(table !== undefined && { table }) });
      const { plot, tableHeight, ...without } = panelFit(input);
      const { plot: plotWith, tableHeight: tableWith, ...withLine } = panelFit({ ...input, instead: 32 });
      expect(withLine, `room=${room} extra=${extra} table=${String(table)}`).toEqual(without);
      const lost = plot + (tableHeight ?? 0) - plotWith - (tableWith ?? 0);
      if (without.extra) expect(lost).toBe(0);
      else expect(lost).toBeGreaterThanOrEqual(0);
    }
  });

  it('drops extra selection lines last, after the legend reaches one line (FIX6-1)', () => {
    const withExtra = (room: number) => panelFit(parts(room, { quiet: 0, extra: 20, legend: { lines: [24, 46], most: 80 } }));
    // Room 110: 40% = 44; 1 line legend (24) + extra (20) = 44 -> keeps extra
    expect(withExtra(110)).toMatchObject({ hints: 0, lines: 1, extra: true, plot: 66 });
    // Room 109: 40% = 43.6 < 44 -> drops extra after legend is already at 1 line
    expect(withExtra(109)).toMatchObject({ hints: 0, lines: 1, extra: false, plot: 85 });
  });

  it('shows no more hints than fit in order, whatever the height of a later one', () => {
    expect(panelFit(parts(125, { hints: [10, 40, 4], quiet: 0, legend: { lines: [], most: 80 } })).hints).toBe(2);
    expect(panelFit(parts(124, { hints: [10, 40, 4], quiet: 0, legend: { lines: [], most: 80 } })).hints).toBe(1);
  });

  describe('an open table', () => {
    it('stands under the plot where the plot keeps its part', () => {
      expect(panelFit(parts(700, { table: 100 }))).toMatchObject({ table: 'under', tableHeight: 100, hints: 2, quiet: true, lines: 4, plot: 450 });
    });
    it('is as high as what the plot leaves it, down to 224px', () => {
      expect(panelFit(parts(785, { table: 900 }))).toMatchObject({ table: 'under', tableHeight: 224, hints: 0, quiet: false, lines: 4 });
      expect(panelFit(parts(784, { table: 900 }))).toMatchObject({ table: 'under', lines: 3 });
    });
    it('takes the place of the legend and the plot in a low panel, and the plot keeps the height it had', () => {
      const { table, tableHeight, ...rest } = panelFit(parts(140, { table: 900, kept: 24 }));
      expect([table, tableHeight]).toEqual(['instead', 116]);
      expect(rest).toMatchObject(panelFitWithoutTable(parts(140, { kept: 24 })));
    });
    it('floors tableHeight at LEAST_PLOT when table takes the place of the plot in a very low panel', () => {
      const fit = panelFit(parts(120, { table: 900, kept: 80 }));
      expect(fit).toMatchObject({ hints: 0, quiet: false, lines: 1, extra: false, plot: LEAST_PLOT, table: 'instead', tableHeight: LEAST_PLOT });
    });
  });

  describe('LEAST_PLOT floor (T-4560-FIX8)', () => {
    it('floors plot at max(LEAST_PLOT, sideMin) without changing which texts or table place are shown', () => {
      expect(LEAST_PLOT).toBe(72);
      // 550x170 with tall kept actions (e.g. 95px) + 1 legend line (28px) in room 138 -> raw 15px, floored to 72px.
      expect(panelFit(parts(138, { kept: 95, legend: { lines: [28, 52], most: 80 }, extra: 40, instead: 32 }))).toMatchObject({
        hints: 0, quiet: false, lines: 1, extra: false, plot: LEAST_PLOT,
      });
      // Side legend: floor is max(LEAST_PLOT, sideMin).
      expect(panelFit(parts(100, { kept: 60, hints: [], quiet: 0, legend: { lines: [], most: 80 }, side: 120, sideMin: 56 }))).toMatchObject({
        hints: 0, quiet: false, lines: 0, extra: false, plot: LEAST_PLOT,
      });
      expect(panelFit(parts(100, { kept: 60, hints: [], quiet: 0, legend: { lines: [], most: 80 }, side: 140, sideMin: 96 }))).toMatchObject({
        hints: 0, quiet: false, lines: 0, extra: false, plot: 96,
      });
      // When removable texts are still shown, the floor does not fire (so the panel does not scroll while hints/quiet/extra remain).
      expect(panelFit(parts(100, { legend: { lines: [], most: 80 } }))).toMatchObject({
        hints: 1, quiet: true, lines: 0, extra: false, plot: 60,
      });
      // The padding of the plot box and the margin of the table are not part of the 72px.
      expect(panelFit(parts(138, { kept: 95, legend: { lines: [28], most: 80 }, plotPadding: 8 })).plot).toBe(LEAST_PLOT + 8);
      expect(panelFit(parts(120, { table: 900, kept: 80, tableMargin: 8 })).tableHeight).toBe(LEAST_PLOT + 8);
      // Once everything removable is gone, plot floors at LEAST_PLOT and flags stay identical to without the floor.
      for (const room of [40, 80, 110, 138]) for (const kept of [40, 95]) for (const table of [undefined, 300]) {
        const fit = panelFit(parts(room, { kept, extra: 24, ...(table !== undefined && { table }) }));
        expect(fit).toMatchObject({ hints: 0, quiet: false, lines: 1, extra: false });
        expect(fit.plot).toBeGreaterThanOrEqual(LEAST_PLOT);
        if (fit.table === 'instead') expect(fit.tableHeight).toBeGreaterThanOrEqual(LEAST_PLOT);
      }
    });

    it('is 112px while something is chosen in a chart with axes, for the plot and for the table in its place, and changes nothing else', () => {
      expect(LEAST_CHOSEN_PLOT).toBe(112);
      const low = { kept: 95, legend: { lines: [28], most: 80 }, plotPadding: 8, tableMargin: 8 };
      expect(panelFit(parts(138, { ...low, axes: AXIS_LINES, chosen: true })).plot).toBe(112 + 8);
      expect(panelFit(parts(138, { ...low, axes: AXIS_LINES, chosen: true, table: 900 }))).toMatchObject({ table: 'instead', tableHeight: 112 + 8 });
      expect(panelFit(parts(138, { ...low, axes: AXIS_LINES })).plot, 'nothing is chosen').toBe(LEAST_PLOT + 8);
      expect(panelFit(parts(138, { ...low, chosen: true })).plot, 'no axes: the 72px are all drawing').toBe(LEAST_PLOT + 8);
      for (const table of [undefined, 300]) for (let room = 0; room <= 600; room += 1) {
        const input = parts(room, { kept: 40, extra: 24, quiet: 0, axes: AXIS_LINES, ...(table !== undefined && { table }) });
        const { plot, tableHeight = 0, ...texts } = panelFit(input);
        const { plot: chosenPlot, tableHeight: chosenTable = 0, ...chosenTexts } = panelFit({ ...input, chosen: true });
        expect(chosenTexts, `room=${room}`).toEqual(texts);
        expect(chosenPlot).toBe(Math.max(plot, LEAST_CHOSEN_PLOT));
        expect(chosenTable).toBe(texts.table === 'instead' ? Math.max(tableHeight, LEAST_CHOSEN_PLOT) : tableHeight);
      }
    });
  });

  const everyPart = [parts(0), parts(0, { kept: 24 }), parts(0, { hints: [], quiet: 0 }), parts(0, { legend: { lines: [24], most: 80 } }), parts(0, { legend: { lines: [], most: 80 }, side: 150 }), parts(0, { table: 150 }), parts(0, { table: 900, kept: 24 })];
  it('never shows less in a higher panel, and says the same on the way up and down', () => {
    for (const part of everyPart) {
      const up = Array.from({ length: 1000 }, (_, room) => panelFit({ ...part, room }));
      const down = Array.from({ length: 1000 }, (_, i) => panelFit({ ...part, room: 999 - i })).reverse();
      expect(down).toEqual(up);
      up.slice(1).forEach((fit, i) => {
        const lower = up[i]!;
        if (lower.table === 'under') expect(fit.table, `${i + 1}px`).toBe('under');
        // A table that comes to stand under the plot takes a part of the height for itself.
        if (fit.table !== lower.table) return;
        expect([fit.hints >= lower.hints, Number(fit.quiet) >= Number(lower.quiet), fit.lines >= lower.lines], `${i + 1}px`).toEqual([true, true, true]);
      });
    }
  });
  it('C9: never shows less in a higher panel across generated hints, quiet, side, and axes combinations (room 60..600)', () => {
    const hintSets: readonly (readonly number[])[] = [[], [20], [20, 20]];
    const quiets = [0, 20] as const;
    const sides = [undefined, 80, 100, 150, 220] as const;
    const axesList = [0, 48] as const;
    const kepts = [0, 24] as const;
    const extras = [0, 20] as const;
    for (const hints of hintSets) for (const quiet of quiets) for (const extra of extras) for (const side of sides) for (const axes of axesList) for (const kept of kepts) {
      const base: Omit<PanelParts, 'room'> = { kept, hints, quiet, extra, axes, legend: { lines: side === undefined ? [24, 46] : [], most: 80 }, ...(side !== undefined && { side }) };
      let prev = panelFit({ ...base, room: 60 });
      for (let room = 61; room <= 600; room += 1) {
        const cur = panelFit({ ...base, room });
        const label = `hints=${hints.join(',')} quiet=${quiet} extra=${extra} side=${String(side)} axes=${axes} kept=${kept} room=${room}`;
        expect([cur.hints >= prev.hints, Number(cur.quiet) >= Number(prev.quiet), cur.lines >= prev.lines, Number(cur.extra) >= Number(prev.extra)], label).toEqual([true, true, true, true]);
        prev = cur;
      }
    }
  });
  it('gives the plot 60% wherever something is left to give way', () => {
    for (const part of everyPart.filter(({ table }) => table === undefined)) for (let room = 0; room < 1000; room += 1) {
      const fit = panelFit({ ...part, room });
      if (fit.hints || fit.quiet || fit.lines > 1) expect(fit.plot, `${room}px`).toBeGreaterThanOrEqual(room * 0.6 - 1e-6);
    }
  });
});

const panelFitWithoutTable = (input: PanelParts) => {
  const { hints, quiet, lines, plot } = panelFit(input);
  return { hints, quiet, lines, plot };
};
