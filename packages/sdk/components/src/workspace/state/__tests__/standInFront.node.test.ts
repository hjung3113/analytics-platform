// #4493: the front tab of a group is absent at this step. The nearest visible tab to its left stands in, in the order of the whole layout, or else
// the nearest one to its right. It is no choice of the person, so the front tab is in front again wherever it is on screen. A panel nobody placed
// counts from the visit on, where the first edit takes it in, so an edit elsewhere changes no front tab.
import { describe, expect, it } from 'vitest';
import type { Target } from '../../../dock/engine/edit';
import { locatePanel, type FreeNode, type Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import type { Command, Ctx, WorkspaceState } from '../types';
import { box, group, layoutOf, panelsOf, reload, row, stage, visit } from './steps.inputs';

/** «a b* c» is a tab group with `b` in front. */
const parse = (text: string) => {
  const panels = text.split(' ').map(id => id.replace('*', ''));
  return { ...group(...panels), active: panels[text.split(' ').findIndex(id => id.endsWith('*'))] ?? panels[0]! };
};
const tabsOf = ({ layout }: WorkspaceState, id: string) => {
  const found = locatePanel(layout, id)?.group;
  return found?.panels.map(panel => panel === found.active ? `${panel}*` : panel).join(' ');
};
const run = (state: WorkspaceState, ctx: Ctx, commands: readonly Command[]) => commands.reduce((current, command) => applyCommand(current, command, ctx), state);

type Step = { away: string; main?: string; unplaced?: string; preset?: FreeNode };
/** `p`, the main result, then the group of the test, then `q` and `r`. The step `there` lacks the panels `away`. */
function arrange(mode: Layout['mode'], tabs: string, { away, main = 'p', unplaced, preset = group(main) }: Step) {
  const layout = layoutOf(mode, row([40, 30, 30], group('p'), parse(tabs), group('q', 'r')));
  const visitors = unplaced?.split(' ') ?? [];
  const ids = [...panelsOf(layout), ...visitors];
  const context = (gone: string[], primaryId: string, root: FreeNode): Ctx => ({ viewport: null, spec: {
    panelIds: ids.filter(id => !gone.includes(id)), awayIds: new Set(gone), primaryId, initialPreset: 'base', presets: [{ id: 'base', layout: root }] } });
  const full = context(visitors, 'p', group('p'));
  const there = context(away.split(' '), main, preset);
  const start = stage({ version: 2, preset: 'base', layout }, full);
  expect(tabsOf(start, parse(tabs).active)).toBe(tabs);
  return { full, there, start };
}

const drop = (panels: string, whole: boolean, target: Target, tabIndex?: number): Command => ({ type: 'engineEdit', edit: { kind: 'drop', panels: panels.split(' '), whole, target, tabIndex } });
const intoQ: Target = { panelId: 'q', position: 'center' };
const move = (panelId: string, target: Target): Command => ({ type: 'move', panelId, target });
const border: Command = { type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: 40_000, minimums: [1, 1] } };

describe.each(['fit', 'stack'] as const)('%s', mode => {
  const other = mode === 'fit' ? 'stack' : 'fit';
  /** The tabs at the full step, what the step lacks, what the person does there, and the tabs after it there and at the full step. */
  it.each<[name: string, tabs: string, step: Step, commands: Command[], there: string, full: string]>([
    ['left neighbour', 'a b c* d', { away: 'c' }, [], 'a b* d', 'a b c* d'],
    ['nothing on the left', 'a* b c d', { away: 'a' }, [], 'b* c d', 'a* b c d'],
    ['left neighbour absent too', 'a b c d* e', { away: 'c d' }, [], 'a b* e', 'a b c d* e'],
    ['left side absent, next on the right too', 'a b c* d e f', { away: 'a b c d' }, [], 'e* f', 'a b c* d e f'],
    ['group dragged into another', 'a b c* d', { away: 'c' }, [drop('a b d', true, intoQ)], 'q r a b* d', 'q r a b c* d'],
    ['group dragged into another, front first', 'c* a b', { away: 'c' }, [drop('a b', true, intoQ)], 'q r* a b', 'q r c* a b'],
    ['group dragged to a new place', 'a b c* d', { away: 'c' }, [drop('a b d', true, { panelId: 'q', position: 'right' })], 'a b* d', 'a b c* d'],
    ['stand-in moved out', 'a b d c*', { away: 'c' }, [move('d', intoQ)], 'a b*', 'a b c*'],
    ['another tab moved out', 'a b d c*', { away: 'c' }, [move('a', intoQ)], 'b d*', 'b d c*'],
    ['another tab clicked', 'a b c* d', { away: 'c' }, [{ type: 'activate', panelId: 'd' }], 'a b d*', 'a b c d*'],
    ['border moved', 'a b c* d', { away: 'c' }, [border], 'a b* d', 'a b c* d'],
    ['tab order of another group', 'a b c* d', { away: 'c' }, [drop('q', false, { panelId: 'r', position: 'center' }, 1)], 'a b* d', 'a b c* d'],
    ['another panel moved', 'a b c* d', { away: 'c' }, [move('r', { panelId: 'p', position: 'bottom' })], 'a b* d', 'a b c* d'],
    ['height mode switched', 'a b c* d', { away: 'c' }, [{ type: 'mode', mode: other }], 'a b* d', 'a b c* d'],
    ['height mode switched and back', 'a b c* d', { away: 'c' }, [{ type: 'mode', mode: other }, { type: 'mode', mode }], 'a b* d', 'a b c* d'],
    ['main result in the group', 'a b c* d', { away: 'c', main: 'd' }, [], 'a b d*', 'a b c* d'],
    ['a tab nobody placed', 'a b c*', { away: 'c', unplaced: 'v', preset: row([50, 50], group('p'), group('v', 'a')) }, [], 'v a b*', 'a b c*'],
  ])('%s', (_, tabs, step, commands, expected, whole) => {
    const { full, there, start } = arrange(mode, tabs, step);
    const id = parse(expected).active;
    const edited = run(visit(start, there), there, commands);
    const back = visit(edited, full);
    expect({
      there: tabsOf(edited, id), reloaded: tabsOf(reload(edited, there), id), full: tabsOf(back, id), live: tabsOf(stage(edited, full), id), again: tabsOf(visit(back, there), id),
    }).toEqual({ there: expected, reloaded: expected, full: whole, live: whole, again: expected });
  });

  it.each<[string, Command, Command]>([
    ['hidden', { type: 'hide', panelId: 'c' }, { type: 'show', panelId: 'c' }],
    ['floated', { type: 'float', panelId: 'c', box }, { type: 'dock', panelId: 'c' }],
    ['collapsed', { type: 'collapse', panelId: 'c', edge: 'left' }, { type: 'dock', panelId: 'c' }],
  ])('front tab %s', (_, away, open) => {
    const { full, there, start } = arrange(mode, 'a b c* d e', { away: 'e' });
    const gone = applyCommand(visit(start, there), away, there);
    const again = reload(gone, there);
    const shown = applyCommand(again, open, there);
    expect([tabsOf(gone, 'a'), tabsOf(again, 'a'), tabsOf(visit(gone, full), 'a'), tabsOf(shown, 'a'), tabsOf(visit(shown, full), 'a')])
      .toEqual(['a b* d', 'a b* d', 'a b* d e', 'a b c* d', 'a b c* d e']);
  });

  const elsewhere: [string, Command][] = [['border', border], ['click', { type: 'activate', panelId: 'r' }], ['mode', { type: 'mode', mode: other }]];
  it.each([
    ['right of the placed tab', 'a c*', 'a v', 'a v*', 'a v c*'],
    ['left of the placed tab', 'c* a', 'v a', 'v* a', 'c* v a'],
  ])('a panel nobody placed, %s, is in front at the visit and after an edit elsewhere', (_, tabs, preset, front, whole) => {
    const { full, there, start } = arrange(mode, tabs, { away: 'c', unplaced: 'v', preset: row([50, 50], group('p'), group(...preset.split(' '))) });
    const visited = visit(start, there);
    const seen = Object.fromEntries(elsewhere.map(([name, command]) => {
      const edited = applyCommand(visited, command, there);
      return [name, [tabsOf(edited, 'a'), tabsOf(reload(edited, there), 'a'), tabsOf({ ...edited, layout: edited.wholeLayout! }, 'a'), tabsOf(visit(edited, full), 'a')]];
    }));
    const all = [front, front, whole, tabs];
    expect({ live: tabsOf(stage(start, there), 'a'), visit: tabsOf(visited, 'a'), ...seen }).toEqual({ live: front, visit: front, border: all, click: all, mode: all });
  });

  it('a group of only panels nobody placed keeps its own front tab, here that of a step whose main result it was', () => {
    const preset = row([50, 50], group('p'), group('v', 'w'));
    const { there, start } = arrange(mode, 'a c*', { away: 'c', unplaced: 'v w', preset });
    const main = visit(start, { ...there, spec: { ...there.spec, primaryId: 'w' } });
    const next = stage(main, there);
    expect([visit(start, there), main, next, reload(next, there), ...elsewhere.map(([, command]) => applyCommand(next, command, there))].map(state => tabsOf(state, 'v')))
      .toEqual(['v* w', ...Array.from({ length: 6 }, () => 'v w*')]);
  });
});
