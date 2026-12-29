// Fixed-only trees and conditional roles outside the tree must keep compiling to the output the migrated menus already store
// layouts against. The declarations repeat the trees, modes and placements of Cycle Time, RCC and Configuration.
import { expect, it } from 'vitest';
import type { PanelWorkspaceProps } from '../../PanelWorkspace';
import { workspace } from '../compile';
import { column, conditional, named, preset, split, tabs, type WorkspaceRole } from '../schema';

const text = (ko: string) => ({ ko, en: ko });
const render = () => null;
const role = (title: string, extra: Partial<WorkspaceRole> = {}): WorkspaceRole => ({ title: text(title), render, ...extra });

/** One line per prop, panel and preset. Key order, functions and present-but-undefined fields all show. */
const lines = (props: PanelWorkspaceProps) => Object.entries(props).flatMap(([key, value]) => (Array.isArray(value) ? value : [value])
  .map((item: unknown) => `${key} ${JSON.stringify(item, (_, field: unknown) => typeof field === 'function' ? 'fn' : field === undefined ? 'undefined' : field)}`))
  .join('\n');

it('keeps the Cycle Time output', () => {
  expect(lines(workspace({
    key: 'drilldown', label: text('cycle'), primary: 'trend',
    roles: {
      summary: role('summary', { height: 360 }),
      trend: role('trend', { minWidth: 480, minHeight: 320, height: 420 }),
      distribution: role('distribution', { height: 420 }),
      slow: role('slow'),
    },
    layout: named({ fit: 'balanced', stack: 'column' }, {
      balanced: { label: text('balanced'), tree: split([68, tabs('trend')], [32, column([38, tabs('summary')], [62, tabs('distribution', 'slow')])]) },
      focus: { label: text('focus'), tree: split([70, tabs('trend')], [30, tabs('summary', 'distribution', 'slow')]) },
      column: { label: text('column'), tree: column([34, tabs('trend')], [33, split([40, tabs('summary')], [60, tabs('distribution')])], [33, tabs('slow')]) },
    }),
  }))).toMatchInlineSnapshot(`
    "persistKey "drilldown"
    label {"ko":"cycle","en":"cycle"}
    panels {"id":"summary","title":{"ko":"summary","en":"summary"},"render":"fn","preferredHeight":360}
    panels {"id":"trend","title":{"ko":"trend","en":"trend"},"render":"fn","primary":true,"minWidth":480,"minHeight":320,"preferredHeight":420}
    panels {"id":"distribution","title":{"ko":"distribution","en":"distribution"},"render":"fn","preferredHeight":420}
    panels {"id":"slow","title":{"ko":"slow","en":"slow"},"render":"fn"}
    presets {"id":"balanced","label":{"ko":"balanced","en":"balanced"},"layout":{"type":"branch","dir":"row","sizes":[68,32],"children":[{"type":"group","panels":["trend"]},{"type":"branch","dir":"column","sizes":[38,62],"children":[{"type":"group","panels":["summary"]},{"type":"group","panels":["distribution","slow"]}]}]}}
    presets {"id":"focus","label":{"ko":"focus","en":"focus"},"layout":{"type":"branch","dir":"row","sizes":[70,30],"children":[{"type":"group","panels":["trend"]},{"type":"group","panels":["summary","distribution","slow"]}]}}
    presets {"id":"column","label":{"ko":"column","en":"column"},"layout":{"type":"branch","dir":"column","sizes":[34,33,33],"children":[{"type":"group","panels":["trend"]},{"type":"branch","dir":"row","sizes":[40,60],"children":[{"type":"group","panels":["summary"]},{"type":"group","panels":["distribution"]}]},{"type":"group","panels":["slow"]}]}}
    initialPreset "balanced"
    stackPreset "column""
  `);
});

it('keeps the RCC output with and without a previous-depth row', () => {
  const common = { key: 'rcc-comparison-side-2', label: text('rcc'), mode: 'stack' as const, compact: { below: 0 } };
  const top = split([18, tabs('tree')], [82, split([38, tabs('steps')], [62, tabs('matrix')])]);
  const roles = { steps: role('steps'), matrix: role('matrix'), tree: role('tree') };
  expect([
    workspace({ ...common, primary: 'steps', roles, layout: preset('comparison', text('rcc'), top) }),
    workspace({ ...common, primary: 'steps', roles: { ...roles, layers: role('layers') },
      layout: preset('comparison', text('rcc'), column([55, top], [45, tabs('layers')])) }),
  ].map(lines).join('\n\n')).toMatchInlineSnapshot(`
    "persistKey "rcc-comparison-side-2"
    label {"ko":"rcc","en":"rcc"}
    panels {"id":"steps","title":{"ko":"steps","en":"steps"},"render":"fn","primary":true}
    panels {"id":"matrix","title":{"ko":"matrix","en":"matrix"},"render":"fn"}
    panels {"id":"tree","title":{"ko":"tree","en":"tree"},"render":"fn"}
    presets {"id":"comparison","label":{"ko":"rcc","en":"rcc"},"layout":{"type":"branch","dir":"row","sizes":[18,82],"children":[{"type":"group","panels":["tree"]},{"type":"branch","dir":"row","sizes":[38,62],"children":[{"type":"group","panels":["steps"]},{"type":"group","panels":["matrix"]}]}]}}
    initialPreset "comparison"
    initialMode "stack"
    compactBelow 0

    persistKey "rcc-comparison-side-2"
    label {"ko":"rcc","en":"rcc"}
    panels {"id":"steps","title":{"ko":"steps","en":"steps"},"render":"fn","primary":true}
    panels {"id":"matrix","title":{"ko":"matrix","en":"matrix"},"render":"fn"}
    panels {"id":"tree","title":{"ko":"tree","en":"tree"},"render":"fn"}
    panels {"id":"layers","title":{"ko":"layers","en":"layers"},"render":"fn"}
    presets {"id":"comparison","label":{"ko":"rcc","en":"rcc"},"layout":{"type":"branch","dir":"column","sizes":[55,45],"children":[{"type":"branch","dir":"row","sizes":[18,82],"children":[{"type":"group","panels":["tree"]},{"type":"branch","dir":"row","sizes":[38,62],"children":[{"type":"group","panels":["steps"]},{"type":"group","panels":["matrix"]}]}]},{"type":"group","panels":["layers"]}]}}
    initialPreset "comparison"
    initialMode "stack"
    compactBelow 0"
  `);
});

it('keeps the Configuration output with its linked panels open and closed', () => {
  const declare = (open: boolean) => workspace({
    key: 'configuration-analysis', label: text('conditions'), primary: 'matrix', mode: 'stack', compact: { below: 0 },
    layout: preset('comparison', text('configuration'), tabs('matrix')),
    roles: {
      matrix: role('matrix'),
      trend: conditional(role('trend', { placement: { row: 'trends' }, height: 360 }), open),
      linked: conditional(role('linked', { placement: { row: 'trends' }, height: 360, selectionSourceId: 'demo/trend' }), open),
      comparison: conditional(role('comparison', { placement: { row: 'comparison' }, height: 360 }), open),
    },
  });
  expect([declare(true), declare(false)].map(lines).join('\n\n')).toMatchInlineSnapshot(`
    "persistKey "configuration-analysis"
    label {"ko":"conditions","en":"conditions"}
    panels {"id":"matrix","title":{"ko":"matrix","en":"matrix"},"render":"fn","primary":true}
    panels {"id":"trend","title":{"ko":"trend","en":"trend"},"render":"fn","preferredHeight":360,"placement":{"row":"trends"}}
    panels {"id":"linked","title":{"ko":"linked","en":"linked"},"render":"fn","preferredHeight":360,"placement":{"row":"trends"},"analysisSelectionSourceId":"demo/trend"}
    panels {"id":"comparison","title":{"ko":"comparison","en":"comparison"},"render":"fn","preferredHeight":360,"placement":{"row":"comparison"}}
    presets {"id":"comparison","label":{"ko":"configuration","en":"configuration"},"layout":{"type":"group","panels":["matrix"]}}
    initialPreset "comparison"
    initialMode "stack"
    compactBelow 0

    persistKey "configuration-analysis"
    label {"ko":"conditions","en":"conditions"}
    panels {"id":"matrix","title":{"ko":"matrix","en":"matrix"},"render":"fn","primary":true}
    presets {"id":"comparison","label":{"ko":"configuration","en":"configuration"},"layout":{"type":"group","panels":["matrix"]}}
    initialPreset "comparison"
    initialMode "stack"
    compactBelow 0"
  `);
});
