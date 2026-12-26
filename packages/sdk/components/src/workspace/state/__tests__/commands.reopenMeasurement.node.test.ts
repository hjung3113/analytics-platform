import { expect, it } from 'vitest';
import { activate } from '../../../dock/engine/edit';
import type { FreeBranch, FreeGroup, StackRow } from '../../../dock/engine/tree';
import { DOCK_GAP } from '../../../dock/layoutGeometry';
import { rowPreferredOf } from '../../../dock/workspaceGeometry';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import { automaticRows, drawnRows } from '../rows';
import { settleViewport } from '../scope';
import type { Ctx, WorkspaceState } from '../types';

it('replays at the reopen viewport whether first measurement came before or after the second hide (R3 and R4)', () => {
  const group = (id: string): FreeGroup => ({ type: 'group', panels: [id], active: id });
  const split = <D extends FreeBranch['dir']>(dir: D, ...children: FreeBranch['children']): FreeBranch & { dir: D } =>
    ({ type: 'branch', dir, children, sizes: [500_000, 500_000] });
  const first = split('row', split('column', group('primary'), group('a')), group('b'));
  const rows: StackRow[] = [{ node: first }, { node: group('other') }];
  const preferredHeights = new Map([['a', 600]]);
  const unmeasured: Ctx = {
    spec: {
      panelIds: ['primary', 'a', 'b', 'other'], primaryId: 'primary', initialPreset: 'base',
      presets: [{ id: 'base', layout: split('column', first, group('other')) }],
      below: ['other'], preferredHeights, rowPreferred: rowPreferredOf(preferredHeights, new Map(), DOCK_GAP),
    },
    viewport: null,
  };
  const measured = { ...unmeasured, viewport: { visible: 900, fitBaseline: 850, oneRow: 500 } };
  const initial = readWorkspace({ version: 2, preset: 'base', layout: { mode: 'stack', rows } }, unmeasured.spec, unmeasured);
  const opened = { state: initial, hasStoredState: true };
  const hide = (state: WorkspaceState, panelId: string, ctx: Ctx) => applyCommand(state, { type: 'hide', panelId }, ctx);
  const measure = (state: WorkspaceState) => settleViewport(state, opened, measured);
  const reload = (state: WorkspaceState) => readWorkspace(JSON.parse(JSON.stringify(state)) as unknown, measured.spec, measured);
  const afterA = hide(initial, 'a', unmeasured);
  expect(automaticRows(afterA, measured.spec)).toBe(true);
  expect(automaticRows(hide(afterA, 'b', unmeasured), measured.spec)).toBe(true);
  const early = reload(hide(measure(afterA), 'b', measured));
  const late = reload(measure(hide(afterA, 'b', unmeasured)));
  expect(early).toEqual(late);

  const expected = hide(initial, 'b', measured);
  const heights = ({ layout }: WorkspaceState) => layout.mode === 'stack' && layout.rows.map(row => row.px);
  expect(heights(expected)).toEqual([246, 640, 246]);
  // The same viewport also validates a single hide whose actual settled heights differ from replay.
  const measuredAfterHide = reload(measure(hide(initial, 'b', unmeasured)));
  expect(heights(measuredAfterHide)).toEqual([360, 640, 360]);
  expect(applyCommand(measuredAfterHide, { type: 'show', panelId: 'b' }, measured).layout)
    .toEqual(initial.layout);

  for (const state of [early, late]) {
    const reopened = applyCommand(state, { type: 'show', panelId: 'a' }, measured);
    expect(reopened.layout).toEqual(activate(expected.layout, 'a'));
    expect(applyCommand(reload(reopened), { type: 'show', panelId: 'b' }, measured).layout)
      .toEqual(initial.layout);
  }
});

it('applies a new declared minimum to a row that was hidden when the constraint changed', () => {
  const first = { type: 'group' as const, panels: ['primary'], active: 'primary' };
  const second = { type: 'group' as const, panels: ['detail'], active: 'detail' };
  const viewport = { visible: 300, fitBaseline: 300, oneRow: 300 };
  const spec: Ctx['spec'] = {
    panelIds: ['primary', 'detail'], primaryId: 'primary', initialPreset: 'base', presets: [{ id: 'base', layout: first }],
  };
  const start: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'stack', rows: [
    { node: first, px: 200 }, { node: second, px: 200 },
  ] } };
  const hidden = applyCommand(start, { type: 'hide', panelId: 'detail' }, { spec, viewport });
  const newCtx = { viewport, spec: { ...spec, rowMinimum: () => 700 } };
  const constrained = applyCommand(hidden, { type: 'stage' }, newCtx);
  const reopened = applyCommand(constrained, { type: 'show', panelId: 'detail' }, newCtx);
  // A minimum is an answer: it is stored uncut, and the row is limited to the visible height when the minimum ends.
  expect(JSON.parse(JSON.stringify(reopened.layout))).toEqual({ mode: 'stack', rows: [
    { node: first, px: 700 }, { node: second, px: 700 },
  ] });
  const drawn = (declared: Ctx['spec']) => reopened.layout.mode === 'stack' && drawnRows(reopened.layout.rows, declared, 300).map(({ px }) => px);
  expect([drawn(newCtx.spec), drawn(spec)]).toEqual([[700, 700], [300, 300]]);
  expect(applyCommand(reopened, { type: 'measure' }, newCtx)).toBe(reopened);
});
