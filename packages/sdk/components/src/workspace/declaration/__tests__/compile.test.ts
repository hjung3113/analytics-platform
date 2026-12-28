import { describe, expect, it } from 'vitest';
import { Gauge } from 'lucide-react';
import { workspace } from '../compile';
import { column, conditional, named, preset, split, tabs, type WorkspaceRole } from '../schema';

const text = (ko: string, en = ko) => ({ ko, en });
const render = () => null;
const role = (label: string, extra: Partial<WorkspaceRole> = {}): WorkspaceRole => ({ title: text(label), render, ...extra });

describe('workspace', () => {
  it('compiles a bare tree into a single default preset with exact role order, primary flag, and optional fields', () => {
    const badge = { count: 3, tone: 'neutral' as const, description: text('badge') };
    const result = workspace({
      key: 'overview',
      label: text('개요', 'Overview'),
      roles: {
        summary: role('요약', { icon: Gauge, height: 360 }),
        trend: role('추세', { minWidth: 480, minHeight: 320, height: 420 }),
        dist: role('분포', { badge }),
      },
      primary: 'trend',
      layout: split([68, tabs('trend')], [32, column([38, tabs('summary')], [62, tabs('dist')])]),
    });

    expect(result.persistKey).toBe('overview');
    expect(result.label).toEqual(text('개요', 'Overview'));
    expect(result.initialPreset).toBe('default');
    expect('stackPreset' in result).toBe(false);
    expect('initialMode' in result).toBe(false);
    expect('compactBelow' in result).toBe(false);
    expect('compactLayout' in result).toBe(false);

    expect(result.panels.map(panel => panel.id)).toEqual(['summary', 'trend', 'dist']);
    expect(result.panels.map(panel => panel.primary)).toEqual([undefined, true, undefined]);
    expect(result.panels[0]).toEqual({ id: 'summary', title: text('요약'), render, icon: Gauge, preferredHeight: 360 });
    expect(result.panels[1]).toEqual({ id: 'trend', title: text('추세'), render, primary: true, minWidth: 480, minHeight: 320, preferredHeight: 420 });
    expect(result.panels[2]).toEqual({ id: 'dist', title: text('분포'), render, badge });

    expect(result.presets).toEqual([{
      id: 'default',
      label: text('개요', 'Overview'),
      layout: {
        type: 'branch',
        dir: 'row',
        sizes: [68, 32],
        children: [
          { type: 'group', panels: ['trend'] },
          {
            type: 'branch',
            dir: 'column',
            sizes: [38, 62],
            children: [
              { type: 'group', panels: ['summary'] },
              { type: 'group', panels: ['dist'] },
            ],
          },
        ],
      },
    }]);
  });

  it('compiles a named layout preserving preset order and mapping fit/stack defaults', () => {
    const result = workspace({
      key: 'drilldown',
      label: text('분석'),
      roles: {
        summary: role('요약'),
        trend: role('추세'),
        distribution: role('분포'),
        slow: role('느린'),
      },
      primary: 'trend',
      layout: named(
        { fit: 'balanced', stack: 'column' },
        {
          balanced: {
            label: text('기본'),
            tree: split([68, tabs('trend')], [32, column([38, tabs('summary')], [62, tabs('distribution', 'slow')])]),
          },
          focus: {
            label: text('집중'),
            tree: split([70, tabs('trend')], [30, tabs('summary', 'distribution', 'slow')]),
          },
          column: {
            label: text('세로'),
            tree: column(
              [34, tabs('trend')],
              [33, split([40, tabs('summary')], [60, tabs('distribution')])],
              [33, tabs('slow')],
            ),
          },
        },
      ),
    });

    expect(result.initialPreset).toBe('balanced');
    expect(result.stackPreset).toBe('column');
    expect(result.presets.map(item => [item.id, item.label.ko])).toEqual([
      ['balanced', '기본'],
      ['focus', '집중'],
      ['column', '세로'],
    ]);
    expect(result.presets[0]!.layout).toEqual({
      type: 'branch',
      dir: 'row',
      sizes: [68, 32],
      children: [
        { type: 'group', panels: ['trend'] },
        {
          type: 'branch',
          dir: 'column',
          sizes: [38, 62],
          children: [
            { type: 'group', panels: ['summary'] },
            { type: 'group', panels: ['distribution', 'slow'] },
          ],
        },
      ],
    });
    expect(result.presets[1]!.layout).toEqual({
      type: 'branch',
      dir: 'row',
      sizes: [70, 30],
      children: [
        { type: 'group', panels: ['trend'] },
        { type: 'group', panels: ['summary', 'distribution', 'slow'] },
      ],
    });
    expect(result.presets[2]!.layout).toEqual({
      type: 'branch',
      dir: 'column',
      sizes: [34, 33, 33],
      children: [
        { type: 'group', panels: ['trend'] },
        {
          type: 'branch',
          dir: 'row',
          sizes: [40, 60],
          children: [
            { type: 'group', panels: ['summary'] },
            { type: 'group', panels: ['distribution'] },
          ],
        },
        { type: 'group', panels: ['slow'] },
      ],
    });
  });

  it('omits stackPreset when named fit and stack defaults are identical', () => {
    const result = workspace({
      key: 'same-default',
      label: text('같은 기본'),
      roles: { a: role('A'), b: role('B') },
      primary: 'a',
      layout: named(
        { fit: 'only', stack: 'only' },
        { only: { label: text('유일'), tree: split([50, tabs('a')], [50, tabs('b')]) } },
      ),
    });

    expect(result.initialPreset).toBe('only');
    expect('stackPreset' in result).toBe(false);
  });

  it('compiles a single preset layout, explicit mode, and compact rules including below: 0 and compact.layout', () => {
    const rcc = workspace({
      key: 'rcc-comparison-side-0',
      label: text('비교'),
      roles: { totals: role('총시간'), tree: role('묶음') },
      primary: 'totals',
      mode: 'stack',
      compact: { below: 0 },
      layout: preset('comparison', text('비교'), split([18, tabs('tree')], [82, tabs('totals')])),
    });
    expect(rcc.persistKey).toBe('rcc-comparison-side-0');
    expect(rcc.initialPreset).toBe('comparison');
    expect(rcc.initialMode).toBe('stack');
    expect(rcc.compactBelow).toBe(0);
    expect('compactLayout' in rcc).toBe(false);
    expect('stackPreset' in rcc).toBe(false);
    expect(rcc.presets).toEqual([{
      id: 'comparison',
      label: text('비교'),
      layout: {
        type: 'branch',
        dir: 'row',
        sizes: [18, 82],
        children: [
          { type: 'group', panels: ['tree'] },
          { type: 'group', panels: ['totals'] },
        ],
      },
    }]);

    const withCompact = workspace({
      key: 'compact-demo',
      label: text('좁은 화면'),
      roles: { a: role('A'), b: role('B') },
      primary: 'a',
      mode: 'fit',
      compact: { below: 900, layout: tabs('b', 'a') },
      layout: split([60, tabs('a')], [40, tabs('b')]),
    });
    expect(withCompact.initialMode).toBe('fit');
    expect(withCompact.compactBelow).toBe(900);
    expect(withCompact.compactLayout).toEqual({ type: 'group', panels: ['b', 'a'] });
  });

  it('preserves explicit role order and avoids leaking optional properties when absent', () => {
    const result = workspace({
      key: 'minimal',
      label: text('최소'),
      roles: { first: role('첫째'), second: role('둘째') },
      primary: 'first',
      layout: tabs('first', 'second'),
    });

    expect(Object.keys(result.panels[0]!)).toEqual(['id', 'title', 'render', 'primary']);
    expect(Object.keys(result.panels[1]!)).toEqual(['id', 'title', 'render']);
  });

  it('rejects repeated or omitted roles in every tree', () => {
    const base = {
      key: 'valid',
      label: text('유효'),
      roles: { a: role('A'), b: role('B') },
      primary: 'a' as const,
      layout: split([50, tabs('a')], [50, tabs('b')]),
    };

    expect(() => workspace({ ...base, layout: tabs('a') })).toThrow(/layout omits declared role "b"/);
    expect(() => workspace({ ...base, layout: tabs('a', 'b', 'a') })).toThrow(/layout repeats role "a"/);
    expect(() => workspace({ ...base, layout: split([50, tabs('a')], [50, tabs('a', 'b')]) })).toThrow(/layout repeats role "a"/);
    expect(() => workspace({ ...base, layout: preset('solo', text('단일'), tabs('a')) })).toThrow(/preset "solo" omits declared role "b"/);
    expect(() => workspace({ ...base, layout: preset('solo', text('단일'), tabs('a', 'b', 'b')) })).toThrow(/preset "solo" repeats role "b"/);
    expect(() => workspace({
      ...base,
      layout: named(
        { fit: 'p1', stack: 'p1' },
        { p1: { label: text('P1'), tree: tabs('a') } },
      ),
    })).toThrow(/preset "p1" omits declared role "b"/);
    expect(() => workspace({ ...base, compact: { below: 900, layout: tabs('a') } })).toThrow(/compact\.layout omits declared role "b"/);
    expect(() => workspace({ ...base, compact: { below: 900, layout: tabs('a', 'b', 'a') } })).toThrow(/compact\.layout repeats role "a"/);
  });

  it('rejects named layouts whose defaults are not emitted preset IDs or whose preset map is empty', () => {
    const tree = split([50, tabs('a')], [50, tabs('b')]);
    const base = {
      key: 'valid',
      label: text('유효'),
      roles: { a: role('A'), b: role('B') },
      primary: 'a' as const,
    };

    expect(() => workspace({
      ...base,
      layout: {
        kind: 'named',
        defaults: { fit: 'missing', stack: 'real' },
        presets: {
          first: { label: text('첫째'), tree },
          real: { label: text('둘째'), tree },
        },
      },
    })).toThrow(/named defaults\.fit names unknown preset "missing"/);

    expect(() => workspace({
      ...base,
      layout: {
        kind: 'named',
        defaults: { fit: 'real', stack: 'missing' },
        presets: {
          first: { label: text('첫째'), tree },
          real: { label: text('둘째'), tree },
        },
      },
    })).toThrow(/named defaults\.stack names unknown preset "missing"/);

    expect(() => workspace({
      ...base,
      layout: {
        kind: 'named',
        defaults: { fit: 'missing', stack: 'missing' },
        presets: {},
      },
    })).toThrow(/named defaults\.fit names unknown preset "missing"/);
  });

  it('rejects unknown primary and unknown role references in every tree', () => {
    const openRoles: { main: WorkspaceRole } & Record<`chart-${string}`, WorkspaceRole> = { main: role('Main') };
    const base = {
      key: 'valid',
      label: text('유효'),
      roles: openRoles,
      primary: 'main' as const,
    };

    // @ts-expect-error template-literal index signature is rejected at compile time; verify runtime guard too
    expect(() => workspace({
      ...base,
      primary: 'chart-missing',
      layout: tabs('main'),
    })).toThrow(/primary names unknown role "chart-missing"/);

    // @ts-expect-error template-literal index signature is rejected at compile time; verify runtime guard too
    expect(() => workspace({
      ...base,
      layout: tabs('main', 'chart-missing'),
    })).toThrow(/layout names unknown role "chart-missing"/);

    // @ts-expect-error template-literal index signature is rejected at compile time; verify runtime guard too
    expect(() => workspace({
      ...base,
      layout: split([50, tabs('main')], [50, tabs('chart-missing')]),
    })).toThrow(/layout names unknown role "chart-missing"/);

    // @ts-expect-error template-literal index signature is rejected at compile time; verify runtime guard too
    expect(() => workspace({
      ...base,
      layout: preset('solo', text('단일'), tabs('main', 'chart-missing')),
    })).toThrow(/preset "solo" names unknown role "chart-missing"/);

    // @ts-expect-error template-literal index signature is rejected at compile time; verify runtime guard too
    expect(() => workspace({
      ...base,
      layout: named(
        { fit: 'p1', stack: 'p1' },
        { p1: { label: text('P1'), tree: tabs('main', 'chart-missing') } },
      ),
    })).toThrow(/preset "p1" names unknown role "chart-missing"/);

    // @ts-expect-error template-literal index signature is rejected at compile time; verify runtime guard too
    expect(() => workspace({
      ...base,
      layout: tabs('main'),
      compact: { below: 900, layout: tabs('main', 'chart-missing') },
    })).toThrow(/compact\.layout names unknown role "chart-missing"/);
  });

  it('enforces compile-time role, primary, preset, and arity constraints', () => {
    const valid = workspace({
      key: 'typed',
      label: text('타입'),
      roles: { a: role('A'), b: role('B') },
      primary: 'a',
      layout: split([50, tabs('a')], [50, tabs('b')]),
    });
    expect(valid.panels.map(panel => panel.id)).toEqual(['a', 'b']);

    // Compile-time only: intentionally invalid inputs are never invoked at runtime.
    const checkTypes = () => {
      // @ts-expect-error roles must not be empty
      workspace({ key: 'bad', label: text('x'), roles: {}, primary: 'a', layout: tabs('a') });
      // @ts-expect-error primary must be a declared role key
      workspace({ key: 'bad', label: text('x'), roles: { a: role('A') }, primary: 'ghost', layout: tabs('a') });
      // @ts-expect-error tree references are closed over declared roles
      workspace({ key: 'bad', label: text('x'), roles: { a: role('A') }, primary: 'a', layout: tabs('ghost') });
      // @ts-expect-error compact.layout references are closed over declared roles
      workspace({ key: 'bad', label: text('x'), roles: { a: role('A') }, primary: 'a', layout: tabs('a'), compact: { below: 900, layout: tabs('ghost') } });
      // @ts-expect-error named defaults must reference declared presets
      named({ fit: 'a', stack: 'missing' }, { a: { label: text('A'), tree: tabs('a') } });
      // @ts-expect-error wide Record<string, WorkspaceRole> keys are rejected
      workspace({ key: 'bad', label: text('x'), roles: {} as Record<string, WorkspaceRole>, primary: 'a', layout: tabs('a') });
      const templateRoles: { main: WorkspaceRole } & Record<`chart-${string}`, WorkspaceRole> = { main: role('Main') };
      // @ts-expect-error template-literal index signatures in roles are rejected
      workspace({ key: 'bad', label: text('x'), roles: templateRoles, primary: 'chart-missing', layout: tabs('main', 'chart-missing') });
      type FixedRoles = { main: WorkspaceRole; detail: WorkspaceRole };
      type OpenRoles = { main: WorkspaceRole } & Record<`chart-${string}`, WorkspaceRole>;
      const unionRoles = (roles: FixedRoles | OpenRoles) =>
        // @ts-expect-error union members with template-literal index signatures in roles are rejected
        workspace({ key: 'bad', label: text('x'), roles, primary: 'main', layout: tabs('main') });
      void unionRoles;
      type DiffKeyUnion =
        | { main: WorkspaceRole; detail: WorkspaceRole }
        | { main: WorkspaceRole; chart: WorkspaceRole };
      const diffKeyUnionRoles = (roles: DiffKeyUnion) =>
        // @ts-expect-error union members with different role keys are rejected
        workspace({ key: 'bad', label: text('x'), roles, primary: 'main', layout: tabs('main') });
      void diffKeyUnionRoles;
      type SameKeyUnion =
        | { main: WorkspaceRole; detail: WorkspaceRole & { minWidth: 300 } }
        | { main: WorkspaceRole; detail: WorkspaceRole & { minWidth: 400 } };
      const sameKeyUnionRoles = (roles: SameKeyUnion) =>
        workspace({ key: 'ok', label: text('x'), roles, primary: 'main', layout: split([50, tabs('main')], [50, tabs('detail')]) });
      void sameKeyUnionRoles;
      // @ts-expect-error numeric literal role keys are rejected
      workspace({ key: 'bad', label: text('x'), roles: { main: role('Main'), 1: role('One') }, primary: 'main', layout: tabs('main') });
      workspace({ key: 'ok', label: text('x'), roles: { main: role('Main'), '1': role('One') }, primary: 'main', layout: split([50, tabs('main')], [50, tabs('1')]) });
      workspace({ key: 'ok', label: text('x'), roles: { main: role('Main'), 'chart-a': role('Chart A') }, primary: 'main', layout: tabs('main', 'chart-a') });
      const optionalRoles: { a: WorkspaceRole; b?: WorkspaceRole } = { a: role('A') };
      // @ts-expect-error every key of roles must be required
      workspace({ key: 'bad', label: text('x'), roles: optionalRoles, primary: 'b', layout: tabs('a', 'b') });
      // @ts-expect-error tabs requires at least one role
      tabs();
      // @ts-expect-error split requires at least two children
      split([100, tabs('a')]);
      // @ts-expect-error column requires at least two children
      column([100, tabs('a')]);
    };
    expect(checkTypes).toBeTypeOf('function');
  });

  it('compiles conditional roles without requiring them in trees, omits disabled ones, and rejects a conditional primary', () => {
    const onRemove = () => {};
    const onSelect = () => {};
    const menuItems = () => [{ id: 'recipe', label: text('설명', 'Recipe'), onSelect }];
    const reveal = { panelId: 'extra', seq: 2, restoreHidden: true };
    const addition = { items: [{ id: 'linked', title: text('연결', 'Linked') }], onAdd: () => {} };

    const result = workspace({
      key: 'linked-demo',
      label: text('연결'),
      primary: 'main',
      layout: preset('base', text('기본'), tabs('main')),
      reveal,
      addition,
      roles: {
        main: role('메인', { menuItems }),
        off: conditional(role('꺼짐', { menuItems: () => [{ id: 'hidden', label: text('숨김'), onSelect }] }), false),
        extra: conditional(role('추가', {
          placement: { row: 'extras' },
          selectionSourceId: 'other/panel',
          onRemove,
          height: 420,
        })),
        linked: conditional(role('연결됨', {
          placement: 'below',
        }), true),
      },
    });

    expect(result.panels.map(panel => panel.id)).toEqual(['main', 'extra', 'linked']);
    expect(result.panels[0]?.primary).toBe(true);
    expect(result.panels[1]).toMatchObject({
      id: 'extra',
      placement: { row: 'extras' },
      analysisSelectionSourceId: 'other/panel',
      onRemove,
      preferredHeight: 420,
    });
    expect(result.panels[2]).toMatchObject({ id: 'linked', placement: 'below' });
    expect('placement' in result.panels[0]!).toBe(false);
    expect('analysisSelectionSourceId' in result.panels[0]!).toBe(false);
    expect('onRemove' in result.panels[0]!).toBe(false);
    expect(result.revealRequest).toBe(reveal);
    expect(result.analysisPanelAddition).toBe(addition);
    expect(result.panelMenuItems?.('main')).toEqual([{ id: 'recipe', label: text('설명', 'Recipe'), onSelect }]);
    expect(result.panelMenuItems?.('extra')).toEqual([]);
    expect(result.panelMenuItems?.('off')).toEqual([]);

    const checkConditionalTypes = () => {
      workspace({
        key: 'bad',
        label: text('x'),
        roles: { main: role('M'), opt: conditional(role('O'), true) },
        // @ts-expect-error conditional role cannot be primary
        primary: 'opt',
        layout: tabs('main'),
      });
      workspace({
        key: 'ok',
        label: text('x'),
        roles: { main: role('M'), opt: conditional(role('O'), true) },
        primary: 'main',
        layout: tabs('main', 'opt'),
      });
    };
    expect(checkConditionalTypes).toBeTypeOf('function');

    // A runtime object with conditional: false is treated as a fixed role and still required in trees.
    const fakeConditional = { ...role('가짜'), conditional: false } as unknown as WorkspaceRole;
    expect(() => workspace({
      key: 'fake-cond',
      label: text('가짜'),
      roles: { main: role('M'), fake: fakeConditional },
      primary: 'main',
      layout: tabs('main'),
    })).toThrow(/omits declared role "fake"/);

    // Without menuItems/reveal/addition, those optional props are omitted from the compiled output.
    const minimal = workspace({
      key: 'no-extras',
      label: text('없음'),
      primary: 'main',
      layout: tabs('main'),
      roles: { main: role('M'), opt: conditional(role('O'), false) },
    });
    expect('panelMenuItems' in minimal).toBe(false);
    expect('revealRequest' in minimal).toBe(false);
    expect('analysisPanelAddition' in minimal).toBe(false);

    // Rejects invalid tree node kind at runtime.
    expect(() => workspace({
      key: 'bad-kind',
      label: text('오류'),
      primary: 'main',
      roles: { main: role('M') },
      layout: { kind: 'bogus' } as unknown as ReturnType<typeof tabs<'main'>>,
    })).toThrow(/invalid node kind/);
  });

  it('keeps conditional roles out of primary and accepts them in trees while they are on', () => {
    const roles = {
      main: role('Main'),
      optOn: conditional(role('On'), true),
      optOff: conditional(role('Off'), false),
    };

    // Valid conditional roles (enabled or disabled) do not trip unknown-role or omitted-role checks.
    const valid = workspace({
      key: 'cond-valid',
      label: text('유효'),
      roles,
      primary: 'main',
      layout: tabs('main'),
      compact: { below: 900, layout: tabs('main') },
    });
    expect(valid.panels.map(panel => panel.id)).toEqual(['main', 'optOn']);

    // Conditional roles cannot be referenced as primary at runtime either.
    expect(() => workspace({
      key: 'cond-primary-on',
      label: text('오류'),
      roles,
      // @ts-expect-error conditional role is excluded from primary at compile time; verify runtime guard too
      primary: 'optOn',
      layout: tabs('main'),
    })).toThrow(/primary must be a fixed role; "optOn" is conditional/);

    expect(() => workspace({
      key: 'cond-primary-off',
      label: text('오류'),
      roles,
      // @ts-expect-error conditional role is excluded from primary at compile time; verify runtime guard too
      primary: 'optOff',
      layout: tabs('main'),
    })).toThrow(/primary must be a fixed role; "optOff" is conditional/);

    const inTrees = workspace({
      key: 'cond-layout',
      label: text('유효'),
      roles,
      primary: 'main',
      layout: tabs('main', 'optOn'),
      compact: { below: 900, layout: tabs('main', 'optOff') },
    });
    expect(inTrees.presets[0]!.layout).toEqual({ type: 'group', panels: ['main', 'optOn'] });
    expect(inTrees.compactLayout).toEqual({ type: 'group', panels: ['main'] });

    expect(() => workspace({
      key: 'cond-unknown',
      label: text('오류'),
      roles,
      primary: 'main',
      // @ts-expect-error undeclared role is excluded at compile time; verify runtime guard with conditional roles present
      layout: tabs('main', 'missing'),
    })).toThrow(/layout names unknown role "missing"/);
  });

  it('passes the collapse edges on, and leaves them out when not declared', () => {
    const declaration = { key: 'edges', label: text('접기'), roles: { main: role('Main') }, primary: 'main' as const, layout: tabs('main') };
    expect(workspace({ ...declaration, edges: ['right', 'bottom'] }).edges).toEqual(['right', 'bottom']);
    expect('edges' in workspace(declaration)).toBe(false);
  });

  it('passes the strip on, and leaves it out when not declared', () => {
    const declaration = { key: 'strip', label: text('띠'), roles: { main: role('Main') }, primary: 'main' as const, layout: tabs('main') };
    const strip = { label: text('시간 범위'), height: 48, render: () => null };
    expect(workspace({ ...declaration, strip }).primaryStrip).toBe(strip);
    expect('primaryStrip' in workspace(declaration)).toBe(false);
  });
});
