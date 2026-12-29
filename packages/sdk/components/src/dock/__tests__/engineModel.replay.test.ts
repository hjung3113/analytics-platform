import { afterAll, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { I18nProvider } from '@ap/kernel';
import { DockLayoutBase } from '../DockLayout';
import { drawEngineLayout } from '../engineModel';
import { dockGeometry, DOCK_GAP, measureDock } from '../layoutGeometry';
import { decodeV1Tree } from '../percent';
import type { Layout, StackRow } from '../engine/tree';
import { drawnBounds } from './drawnBounds';
import { installResizeObserver } from './harness';
import fixtures from '../engine/__tests__/main-dockview.fixtures.json';
// The recorded reference geometry uses the then-current 6px visual gap.
const gap = 6;
const observer = installResizeObserver();
afterAll(() => observer.restore());

function mountReplay() {
  const errors: unknown[] = [];
  const rendered = render(createElement(I18nProvider));
  async function replay(fixture: string, layout: Layout, boxes: typeof fixtures.board[number]['boxes'], minimum: { width: number; height: number }) {
    for (const { box, groups } of boxes) {
      const width = box[0]!;
      const height = layout.mode === 'stack' ? layout.rows.reduce((sum, row) => sum + row.px!, 0) + (layout.rows.length - 1) * gap : box[1]!;
      const panels = groups.flatMap(group => group.panels.map(id => ({ id, title: id, render: () => id })));
      const drawn = drawEngineLayout(layout, panels, minimum, { width, height }, gap).groups
        .map(({ group, box }) => ({ panels: group.panels, active: group.active, width: box.width, height: box.height }));
      const expected = groups.map(({ panels, active, width, height }) => ({ panels, active, width, height }));
      if (JSON.stringify(drawn) !== JSON.stringify(expected)) errors.push({ fixture, box, expected, drawn });
      const rows = layout.mode === 'stack' ? {
        heights: layout.rows.map(row => row.px ?? 0), minimums: layout.rows.map(() => minimum.height), maximum: height,
      } : undefined;
      const currentHeight = rows ? height + (rows.heights.length - 1) * (DOCK_GAP - gap) : height;
      rendered.rerender(createElement(I18nProvider, { children: createElement(DockLayoutBase, {
        layout, panels, rows, minPanelSize: minimum, onEdit: () => {}, label: fixture, separatorLabel: () => 'Resize',
      }) }));
      await waitFor(() => expect(rendered.container.querySelectorAll('[data-dock-group]')).toHaveLength(groups.length));
      const actual = [...rendered.container.querySelectorAll<HTMLElement>('[data-dock-group]')].map(element => {
        // Role queries compute accessibility for the whole page. This replay reads hundreds of groups.
        const tabs = [...element.querySelectorAll('[role="tab"]')];
        const selected = tabs.filter(tab => tab.getAttribute('aria-selected') === 'true');
        expect(selected, fixture).toHaveLength(1);
        return {
          panels: tabs.map(tab => tab.getAttribute('data-tab-panel-id')),
          active: selected[0]!.getAttribute('data-tab-panel-id'),
          box: drawnBounds(element, width, currentHeight),
        };
      });
      const projection = measureDock(dockGeometry(layout, new Map(panels.map(panel => [panel.id, panel])), minimum), {
        width, height: currentHeight,
      }).groups;
      expect(actual.map(({ panels, active }) => ({ panels, active })), fixture)
        .toEqual(projection.map(({ group }) => ({ panels: group.panels, active: group.active })));
      actual.forEach(({ box }, index) => {
        const target = projection[index]?.box;
        if (!target) throw new Error(fixture);
        for (const edge of ['x', 'y', 'width', 'height'] as const) expect(box[edge], fixture).toBeCloseTo(target[edge], 6);
      });
    }
  }
  return { replay, finish() {
    // One role query for the last fixture: the drawn tabs are exposed to assistive technology.
    expect(rendered.getAllByRole('tab')).toHaveLength(rendered.container.querySelectorAll('[role="tab"]').length);
    rendered.unmount();
    expect(errors).toEqual([]);
  } };
}

it('replays the recorded workspace groups through the model and the mounted renderer', async () => {
  const { replay, finish } = mountReplay();
  for (const [index, fixture] of fixtures.workspace.entries()) {
    const read = fixture.reads.find(read => read.boxes)!;
    const root = decodeV1Tree(read.expected.layout)!;
    const heights = 'rows' in read.expected ? read.expected.rows : undefined;
    const nodes = root.type === 'branch' && root.dir === 'column' ? root.children : [root];
    await replay(`workspace ${index} ${fixture.tags.join(',')}`, heights
      ? { mode: 'stack', rows: nodes.map((node, at) => ({ node: node as StackRow['node'], px: heights[at]! })) }
      : { mode: 'fit', root }, read.boxes!, { width: 240, height: 160 });
  }
  finish();
});

it('replays the recorded board groups through the model and the mounted renderer', async () => {
  const { replay, finish } = mountReplay();
  function boardTree(node: unknown): unknown {
    const value = node as { panes?: string[]; children?: unknown[] };
    return value.panes ? { ...value, panels: value.panes } : { ...value, children: value.children?.map(boardTree) };
  }
  for (const [index, fixture] of fixtures.board.entries()) {
    await replay(`board ${index}`, { mode: 'fit', root: decodeV1Tree(boardTree(fixture.expected.sheets[0]!.tree))! }, fixture.boxes, { width: 340, height: 162 });
  }
  finish();
});
