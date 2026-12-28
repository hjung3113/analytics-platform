// #4748: the record of «기본 배치» in a workspace with steps, and how long the workspace stands as declared.
import { describe, expect, it } from 'vitest';
import type { FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { initializedWorkspace, restoreWorkspace } from '../read';
import { reconcileWorkspaceDeclaration } from '../scope';
import { serializePreference } from '../storage';
import type { Command, Ctx, WorkspaceState } from '../types';
import { column, draw, group, row } from './steps.inputs';

const ids = ['main', 'tree', 'other'];
const step = (id: string, panels: string[], layout: FreeNode, over: Partial<Ctx['spec']> = {}): Ctx => ({
  viewport: { visible: 700, fitBaseline: 600, oneRow: 300 },
  spec: { panelIds: panels, awayIds: new Set(ids.filter(each => !panels.includes(each))), primaryId: 'main', initialPreset: id, presets: [{ id, layout: layout as never }], ...over },
});
const one = step('one', ['main', 'tree'], row([20, 80], group('tree'), group('main')));
const two = step('two', ids, column([60, 40], row([50, 50], group('tree', 'other'), group('main')), group('other')));
const stored = (state: WorkspaceState) => JSON.parse(serializePreference(state)) as WorkspaceState;
const reset = (state: WorkspaceState, ctx: Ctx) => applyCommand(state, { type: 'reset' }, ctx);
const fresh = (ctx: Ctx, mode: Layout['mode']) => draw(initializedWorkspace(ctx, { mode }).layout);

describe.each(['fit', 'stack'] as const)('«기본 배치» with steps, %s', mode => {
  const arranged = applyCommand(initializedWorkspace(one, { mode }), { type: 'moveBelow', panelId: 'tree' }, one);

  it('stores the height mode without rows, which opens every step as declared', () => {
    const record = stored(reset(arranged, one));
    expect(record).toStrictEqual({ version: 2, preset: 'one', layout: { mode } });
    for (const ctx of [one, two]) expect(draw(restoreWorkspace(record, ctx, 'opened').state.layout)).toBe(fresh(ctx, mode));
  });

  it('keeps the edge a panel was collapsed at', () => {
    const collapsed = applyCommand(arranged, { type: 'collapse', panelId: 'tree', edge: 'right' }, one);
    const record = stored(reset(collapsed, one));
    expect(record).toStrictEqual({ version: 2, preset: 'one', layout: { mode }, panels: { tree: { place: { at: 'free' }, edge: 'right' } } });
    for (const ctx of [one, two]) {
      const { state } = restoreWorkspace(record, ctx, 'opened');
      expect(draw(state.layout)).toBe(fresh(ctx, mode));
      expect(state.panels?.tree?.edge).toBe('right');
    }
  });

  it.each<[string, Command]>([['a tab', { type: 'activate', panelId: 'other' }], ['a hidden panel', { type: 'hide', panelId: 'tree' }],
    ['the height mode', { type: 'mode', mode: mode === 'fit' ? 'stack' : 'fit' }]])('stores the rows again after %s is changed', (_, command) => {
    const together = step('together', ids, group('main', 'tree', 'other')), again = reset(applyCommand(initializedWorkspace(together, { mode }), { type: 'moveBelow', panelId: 'tree' }, together), together);
    const next = applyCommand(again, command, together);
    expect(stored(next).layout).toStrictEqual(JSON.parse(JSON.stringify(next.layout)));
    expect(applyCommand(again, { type: 'measure' }, together).declared).toBe(true);
  });

  it('opens anew at another step only, not when the menu changes a height', () => {
    const state = reset(applyCommand(initializedWorkspace(two, { mode }), { type: 'moveBelow', panelId: 'tree' }, two), two), opened = { state, hasStoredState: true };
    const declare = (stepChanged: boolean, ctx: Ctx) => reconcileWorkspaceDeclaration({ state, opened }, { followsDefault: false, stepChanged, seen: state.layout, rowMinimum: undefined }, ctx).state;
    expect(draw(declare(true, one).layout)).toBe(fresh(one, mode));
    // An opening would share the taller area out anew.
    const taller = { spec: { ...two.spec, rowMinimum: () => 100 }, viewport: { visible: 1000, fitBaseline: 900, oneRow: 300 } };
    if (mode === 'stack') expect(fresh(taller, mode)).not.toBe(draw(state.layout));
    expect(declare(false, taller).layout).toEqual(state.layout);
  });
});

it('starts a step from its own stack preset when the record names a preset of another step', () => {
  const own = step('two', ids, column([60, 40], group('main'), group('tree', 'other')), { stackPreset: 'two-stack' });
  own.spec.presets = [...own.spec.presets, { id: 'two-stack', layout: column([30, 70], group('main'), group('tree', 'other')) as never }];
  expect(restoreWorkspace({ version: 2, preset: 'one', layout: { mode: 'stack' } }, own, 'opened').state).toMatchObject({ preset: 'two-stack', layout: initializedWorkspace(own).layout });
});

it('stores rows as before in a workspace without steps', () => {
  const { awayIds: _away, ...spec } = one.spec, ctx = { ...one, spec };
  const state = reset(applyCommand(initializedWorkspace(ctx), { type: 'moveBelow', panelId: 'tree' }, ctx), ctx);
  expect(stored(state)).toStrictEqual(JSON.parse(JSON.stringify(initializedWorkspace(ctx))));
});
