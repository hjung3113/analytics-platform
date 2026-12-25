// #4493, #3451: a panel the menu no longer declares, and that no step says is away, comes back where a person put it. A deleted one does not.
import { describe, expect, it } from 'vitest';
import { FULL } from '../../../dock/engine/shares';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { Command, Ctx, WorkspaceState } from '../types';
import { box, column, draw, group, panelsOf, reload, row, visit } from './steps.inputs';

const answers = ['breakdown', 'spread', 'units'];
const base = { initialPreset: 'step', initialMode: 'fit' as const, panelSplits: { previous: { before: 'current', share: 34 * FULL / 100 } } };
const rows = [{ id: 'answers', panels: answers }, { id: 'trend', panels: ['trend'] }, { id: 'tables', panels: ['table', 'table-2'] }];
type Step = (...added: string[]) => Ctx;
/** The last step in its plain form. None of the steps says that `added` is away: the address opens them. */
const last: Step = (...added) => ({ viewport: null, spec: { ...base, panelIds: ['current', 'tree', 'previous', 'trend', ...added], awayIds: new Set(answers), primaryId: 'current', sharedRows: rows,
  presets: [{ id: 'step', layout: column([60, 40], row([20, 80], group('tree'), row([34, 66], group('previous'), group('current', ...added))), group('trend')) }] } });
/** The last step with its answers, where the breakdown is the main result and shares the group of `current`. */
const answered: Step = (...added) => ({ viewport: null, spec: { ...base, panelIds: [...answers, 'current', 'tree', 'previous', 'trend', ...added], awayIds: new Set(), primaryId: 'breakdown', sharedRows: rows,
  presets: [{ id: 'step', layout: column([60, 40], row([20, 25, 23, 32], group('tree', 'previous'), group('breakdown', 'current'), group('spread', ...added), group('units')), group('trend')) }] } });
/** The step before it, which has no trend either. */
const earlier: Step = (...added) => ({ viewport: null, spec: { ...base, panelIds: ['current', 'tree', 'previous', ...added], awayIds: new Set([...answers, 'trend']), primaryId: 'current', sharedRows: rows,
  presets: [{ id: 'step', layout: row([20, 80], group('tree'), row([34, 66], group('previous'), group('current', ...added))) }] } });

const run = (state: WorkspaceState, ctx: Ctx, ...commands: Command[]) => commands.reduce((current, command) => applyCommand(current, command, ctx), state);
const open = (ctx: Ctx) => readWorkspace(null, ctx.spec, ctx);
const put = (panelId: string, target: string, position: 'left' | 'right' | 'top' | 'bottom' | 'center'): Command => ({ type: 'move', panelId, target: { panelId: target, position } });
const resize = (index: number, delta: number): Command => ({ type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index, delta, minimums: [1, 1] } });
const groupsOf = (state: WorkspaceState) => draw(state.layout, { sizes: false });
const travel = (state: WorkspaceState, ...steps: Ctx[]) => steps.reduce(visit, state);

describe('a panel a person placed, which the next step does not declare', () => {
  it('returns below its neighbour after the answers shared the group of that neighbour and widths changed meanwhile (#3451)', () => {
    const placed = run(open(last('added')), last('added'), put('added', 'current', 'bottom'));
    const sized = run(reload(placed, earlier()), earlier(), resize(0, 40_000), resize(1, -50_000));
    expect(panelsOf(sized.layout)).not.toContain('added');
    const back = travel(sized, answered(), last(), last('added'));
    expect(groupsOf(back)).toBe('column[row[(tree) | (previous) | column[(current) | (added)]] | (trend)]');
    expect(groupsOf(back)).toBe(groupsOf(placed));
  });

  it('returns also after an edit where the answers are', () => {
    const placed = run(open(last('added')), last('added'), put('added', 'current', 'bottom'));
    const edited = run(travel(placed, answered()), answered(), put('previous', 'units', 'center'));
    expect(groupsOf(travel(edited, last('added')))).toContain('column[(current) | (added)]');
  });

  it.each<[string, string[], Command[]]>([
    ['a chart of the person beside the hierarchy', ['made-1'], [put('made-1', 'tree', 'bottom')]],
    ['a pinned table taken out of its row', ['table'], [put('table', 'previous', 'bottom')]],
    ['the second of two tables', ['table', 'table-2'], [put('table-2', 'tree', 'bottom')]],
    ['two panels in one new group', ['added', 'made-1'], [put('added', 'current', 'bottom'), put('made-1', 'added', 'center')]],
  ])('%s returns to where it was', (_, added, commands) => {
    const placed = run(open(last(...added)), last(...added), ...commands);
    expect(groupsOf(travel(placed, earlier(), answered(), last(...added)))).toBe(groupsOf(placed));
  });

  it('returns with another one that is added later', () => {
    const both = last('added', 'made-1');
    const placed = run(open(both), both, put('added', 'current', 'bottom'), put('made-1', 'added', 'center'));
    expect(groupsOf(travel(placed, earlier(), answered(), last('made-1'), both))).toBe(groupsOf(placed));
  });

  it('opens at its declared place when nobody placed it, or when it was hidden or floated as it left', () => {
    const start = open(last('added'));
    const away: Command = put('added', 'tree', 'bottom');
    for (const commands of [[put('previous', 'tree', 'center')], [away, { type: 'hide', panelId: 'added' }], [away, { type: 'float', panelId: 'added', box }]] satisfies Command[][]) {
      const state = run(start, last('added'), ...commands);
      expect(JSON.stringify(travel(state, earlier()).wholeLayout ?? null)).not.toContain('"added"');
      expect(groupsOf(travel(state, earlier(), last('added')))).toContain('(current added)');
      // The other panels keep their places and shares, and a reload still trusts the ones of the absent panels.
      expect(draw(travel(state, earlier(), last()).layout)).toBe(draw(travel(state, last()).layout));
    }
  });

  it('is gone from every place once it is deleted, at the step that has it and at one that has not', () => {
    const placed = run(open(last('added')), last('added'), { type: 'mode', mode: 'stack' }, { type: 'mode', mode: 'fit' }, put('added', 'current', 'bottom'));
    const remove: Command = { type: 'delete', panelId: 'added' };
    const away = travel(placed, earlier());
    expect(JSON.stringify(away)).toContain('"added"');
    for (const state of [run(placed, last(), remove), run(away, earlier(), remove), run(travel(away, answered()), answered(), remove)]) {
      expect(JSON.stringify(state)).not.toContain('"added"');
      expect(groupsOf(travel(state, earlier(), last('added')))).toContain('(current added)');
    }
    expect(JSON.stringify(run(away, earlier(), { type: 'reset' }))).not.toContain('"added"');
  });

  it('keeps the places of at most sixteen, and those that left last', () => {
    const many = Array.from({ length: 20 }, (_, index) => `added-${index}`);
    const placed = run(open(last(...many)), last(...many), ...many.map(id => put(id, 'tree', 'bottom')));
    // The first three leave last, so they stay although they were placed first.
    const first = many.slice(0, 3);
    const left = travel(placed, last(...first), earlier());
    const held = panelsOf(left.wholeLayout!).filter(id => many.includes(id));
    expect(held).toHaveLength(16);
    expect(held).toEqual(expect.arrayContaining([...first, ...many.slice(-13)]));
    expect(travel(left, earlier()).wholeLayout).toEqual(left.wholeLayout);
  });

  it('returns after a visit to a step whose own panels nobody placed, whose leaving changes no row height', () => {
    const stack = (step: Ctx): Ctx => ({ ...step, viewport: { visible: 700, fitBaseline: 600, oneRow: 300 }, spec: { ...step.spec, initialMode: 'stack' } });
    const here = stack(last('added'));
    const placed = run({ version: 2, preset: 'step', layout: { mode: 'stack', rows: [{ node: group('current', 'tree', 'previous'), px: 300 }, { node: group('trend'), px: 300 }] } },
      here, { type: 'resizeRow', index: 1, px: 400 }, put('added', 'trend', 'right'), { type: 'resizeRow', index: 1, px: 487 });
    // The declared row of the trend alone still remembers the first height.
    expect(placed.sharedRows?.trend?.height).toBe(400);
    const back = travel(placed, stack(answered()), stack(last()));
    expect(back.layout).toMatchObject({ rows: [{ px: 300 }, { px: 487 }] });
    expect(draw(visit(back, here).layout)).toBe(draw(placed.layout));
  });

  it('keeps a place that an older version recorded, although the answers share the group it is beside', () => {
    const placed = run(open(last('added')), last('added'), put('added', 'current', 'bottom'));
    const { wholeLayout: _whole, ...plain } = placed;
    // Without steps the record is still the one an older version writes.
    const { awayIds: _away, ...unstepped } = last().spec;
    const old = visit(plain, { viewport: null, spec: unstepped });
    expect(old.memory?.departures?.map(({ panelId }) => panelId)).toEqual(['added']);
    expect(groupsOf(travel(old, earlier(), answered(), last('added')))).toBe(groupsOf(placed));
    const edited = run(travel(old, answered()), answered(), put('spread', 'units', 'center'));
    expect(groupsOf(travel(edited, last('added')))).toContain('column[(current) | (added)]');
  });
});
