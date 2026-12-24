import { describe, expect, it } from 'vitest';
import { workspace } from '../compile';
import { column, conditional, named, preset, split, tabs, type WorkspaceAddedRole, type WorkspaceRole } from '../schema';

const text = (ko: string) => ({ ko, en: ko });
const render = () => null;
const role = (title: string, extra: Partial<WorkspaceRole> = {}): WorkspaceRole => ({ title: text(title), render, ...extra });
const added = (id: string, extra: Partial<WorkspaceRole> = {}): WorkspaceAddedRole => ({ id, ...role(id, extra) });
const base = { key: 'demo', label: text('Demo'), primary: 'main' as const };
const group = (...panels: string[]) => ({ type: 'group', panels });
const branch = (dir: 'row' | 'column', ...parts: [number, unknown][]) =>
  ({ type: 'branch', dir, sizes: parts.map(([size]) => size), children: parts.map(([, child]) => child) });

describe('collapse', () => {
  const drill = (previous: boolean, trend: boolean) => workspace({
    ...base,
    roles: {
      side: role('side'), main: role('main'),
      previous: conditional(role('previous', { placement: { before: 'main', share: 34 } }), previous),
      trend: conditional(role('trend', { placement: { below: 40 } }), trend),
    },
    layout: column([60, split([20, tabs('side')], [80, split([34, tabs('previous')], [66, tabs('main')])])], [40, tabs('trend')]),
  }).presets[0]!.layout;

  it('gives a lone child its branch\'s weight and drops the weight of an empty group', () => {
    const inner = branch('row', [34, group('previous')], [66, group('main')]);
    expect(drill(false, false)).toEqual(branch('row', [20, group('side')], [80, group('main')]));
    expect(drill(true, false)).toEqual(branch('row', [20, group('side')], [80, inner]));
    expect(drill(false, true)).toEqual(branch('column', [60, branch('row', [20, group('side')], [80, group('main')])], [40, group('trend')]));
    expect(drill(true, true)).toEqual(branch('column', [60, branch('row', [20, group('side')], [80, inner])], [40, group('trend')]));
  });

  it('keeps the authored weights of the remaining siblings in presets and in compact.layout', () => {
    const tree = split([50, tabs('main')], [30, tabs('extra')], [20, tabs('side')]);
    const result = workspace({
      ...base, roles: { main: role('main'), side: role('side'), extra: conditional(role('extra', { placement: 'below' }), false) },
      layout: tree, compact: { below: 900, layout: tree },
    });
    const kept = branch('row', [50, group('main')], [20, group('side')]);
    expect(result.presets[0]!.layout).toEqual(kept);
    expect(result.compactLayout).toEqual(kept);
  });
});

describe('added roles', () => {
  it('expands \'*\' in order without shared-row panels and ids the tree already names', () => {
    const result = workspace({
      ...base,
      roles: { main: role('main'), side: role('side'), extra: conditional(role('extra'), true) },
      added: [added('b'), added('row', { placement: { row: 'tables' } }), added('extra'), added('a', { placement: 'below' }), added('b')],
      layout: split([60, tabs('main', '*')], [40, tabs('side', 'extra')]),
    });
    // Saved views supply these ids: a repeated one reaches the dev check of PanelWorkspace instead of throwing.
    expect(result.panels.map(panel => panel.id)).toEqual(['main', 'side', 'extra', 'b', 'row', 'extra', 'a', 'b']);
    expect(result.presets[0]!.layout).toEqual(branch('row', [60, group('main', 'b', 'a')], [40, group('side', 'extra')]));
    expect(result.panels.filter(panel => panel.primary).map(panel => panel.id)).toEqual(['main']);
  });

  it('drops \'*\' when nothing was added and serves an added panel\'s own menu items', () => {
    const items = [{ id: 'recipe', label: text('Recipe'), onSelect: () => {} }];
    const declare = (extra: WorkspaceAddedRole[]) => workspace({ ...base, roles: { main: role('main') }, added: extra, layout: tabs('main', '*') });
    expect(declare([]).presets[0]!.layout).toEqual(group('main'));
    expect(declare([added('a', { menuItems: () => items })]).panelMenuItems?.('a')).toBe(items);
  });
});

it('emits each declared placement, and the splits of disabled roles too', () => {
  const declare = (enabled: boolean) => workspace({
    ...base,
    roles: {
      main: role('main'),
      tab: conditional(role('tab'), enabled),
      loose: conditional(role('loose'), enabled),
      left: conditional(role('left', { placement: { before: 'main', share: 34 } }), enabled),
      under: conditional(role('under', { placement: { below: 40 } }), enabled),
      last: conditional(role('last', { placement: 'below' }), enabled),
      shared: conditional(role('shared', { placement: { row: 'tables' } }), enabled),
    },
    added: enabled ? [added('more'), added('split', { placement: { before: 'main', share: 20 } })] : [],
    layout: column([60, split([34, tabs('left')], [66, tabs('main', 'tab', '*')])], [40, tabs('under')]),
  });
  expect(Object.fromEntries(declare(true).panels.map(panel => [panel.id, panel.placement]))).toEqual({
    main: undefined, tab: 'preset', loose: undefined, left: undefined, under: 'below', last: 'below', shared: { row: 'tables' },
    more: 'preset', split: undefined,
  });
  const splits = { left: { before: 'main', share: 34 }, under: { below: 40 } };
  expect(declare(true).panelSplits).toEqual({ ...splits, split: { before: 'main', share: 20 } });
  expect(declare(false).panelSplits).toEqual(splits);
});

it('passes panel and workspace fields through under their PanelWorkspace names', () => {
  const fields = {
    declarationId: 'demo/main', analysisSelectionDrop: { onDrop: () => {} }, onOpenSettings: () => {}, collapse: false, float: false,
    preserveStackRowHeight: true, pin: { pinned: true, onToggle: () => {} }, keep: { reason: text('held') },
  } as const;
  const away = ['later'];
  const removed = { ids: ['gone'], seq: 1 };
  const recipe = () => undefined;
  const handover = { attach: () => () => {}, onTaken: () => {} };
  const declare = (mode?: 'fit' | 'stack') => workspace({
    ...base, roles: { main: role('main', fields) }, layout: tabs('main'), ...(mode && { mode }),
    form: 'classic', away, removed, scope: 'view-1', handover, recipe, toolbar: 'actions',
  });
  expect(declare().panels[0]).toEqual({ id: 'main', title: text('main'), render, primary: true, ...fields });
  expect(declare()).toMatchObject({ awayPanels: away, removedPanels: removed, persistenceScope: 'view-1', persistenceHandover: handover, panelRecipe: recipe, toolbarActions: 'actions' });
  expect([declare(), declare('stack'), declare('fit')].map(props => props.defaultLayoutRevision)).toEqual(['classic:stack', 'classic:stack', 'classic:fit']);
});

describe('checks run while the role is disabled', () => {
  const roles = { main: role('main'), side: role('side'), extra: conditional(role('extra'), false) };
  const both = split([50, tabs('main')], [50, tabs('side')]);
  it.each([
    ['an unknown role', () => workspace({ ...base, roles, layout: tabs('main', 'side', 'ghost' as 'extra') }), /layout names unknown role "ghost"/],
    ['a repeated optional role', () => workspace({ ...base, roles, layout: split([50, tabs('main', 'extra')], [50, tabs('side', 'extra')]) }), /layout repeats role "extra"/],
    ['a repeated *', () => workspace({ ...base, roles, layout: split([50, tabs('main', '*')], [50, tabs('side', '*')]) }), /layout repeats role "\*"/],
    ['an omitted fixed role', () => workspace({ ...base, roles, layout: tabs('main', 'extra') }), /layout omits declared role "side"/],
    ['an optional role alone in its group', () => workspace({ ...base, roles, layout: column([60, both], [40, tabs('extra')]) }),
      /layout: role "extra" shares no tab group with a fixed role; declare placement/],
    ['the same in the preset only Stack uses', () => workspace({ ...base, roles, layout: named({ fit: 'a', stack: 'b' }, {
      a: { label: text('A'), tree: tabs('main', 'side', 'extra') }, b: { label: text('B'), tree: column([60, both], [40, tabs('extra')]) },
    }) }), /preset "b": role "extra" shares no tab group with a fixed role/],
    ['* without a fixed neighbour, whatever was added', () => workspace({ ...base, roles, layout: preset('p', text('P'), column([60, both], [40, tabs('*')])) }),
      /preset "p": role "\*" shares no tab group with a fixed role/],
    ['a split before an undeclared role', () => workspace({ ...base, layout: both,
      roles: { ...roles, extra: conditional(role('extra', { placement: { before: 'ghost', share: 30 } }), false) } }), /role "extra" is placed before unknown role "ghost"/],
  ])('rejects %s', (_, declare, message) => { expect(declare).toThrow(message); });

  it('lets compact.layout, which places no arrival, hold an optional role alone', () => {
    expect(workspace({ ...base, roles, layout: both, compact: { below: 900, layout: column([60, both], [40, tabs('extra')]) } }).compactLayout)
      .toEqual(branch('row', [50, group('main')], [50, group('side')]));
  });
});
