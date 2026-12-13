import { createDockview } from 'dockview-react';
import { afterAll, expect, it } from 'vitest';
import { dockTheme } from '../dockPresentation';
import { toEngineLayout } from '../engineModel';
import { decodeV1Tree } from '../percent';
import type { Layout, StackRow } from '../engine/tree';
import fixtures from '../engine/__tests__/main-dockview.fixtures.json';
import { installResizeObserver } from './harness';

const observer = installResizeObserver();
afterAll(() => { observer.restore(); });
// The fixtures were recorded with a 6px gap; the replay checks the adapter against them, not today's gap (8px, #4044).
const theme = { ...dockTheme, gap: 6 };
it('replays recorded Dockview API geometry through the adapter', () => {
  const errors: unknown[] = [];
  function replay(fixture: string, layout: Layout, boxes: typeof fixtures.board[number]['boxes'], minimum: { width: number; height: number }) {
    for (const { box, groups } of boxes) {
      const width = box[0]!;
      const height = layout.mode === 'stack' ? layout.rows.reduce((sum, row) => sum + row.px!, 0) + (layout.rows.length - 1) * theme.gap : box[1]!;
      const host = document.body.appendChild(document.createElement('div'));
      const api = createDockview(host, { disableAutoResizing: true, theme, defaultRenderer: 'always', createComponent: () => ({ element: document.createElement('div'), init() {} }) });
      try {
        api.layout(width, height);
        const panels = groups.flatMap(group => group.panels.map(id => ({ id, title: id })));
        api.fromJSON(toEngineLayout(layout, panels, minimum, { width, height }, [], theme.gap) as ReturnType<typeof api.toJSON>);
        api.layout(width, height);
        const drawn = api.groups.map(group => ({
          panels: group.panels.map(panel => panel.id), active: group.activePanel?.id, width: group.api.width, height: group.api.height,
        }));
        const expected = groups.map(({ panels, active, width, height }) => ({ panels, active, width, height }));
        if (JSON.stringify(drawn) !== JSON.stringify(expected)) errors.push({ fixture, box, expected, drawn });
      } finally {
        api.dispose();
        host.remove();
      }
    }
  }
  for (const [index, fixture] of fixtures.workspace.entries()) {
    const read = fixture.reads.find(read => read.boxes)!;
    const root = decodeV1Tree(read.expected.layout)!;
    const heights = 'rows' in read.expected ? read.expected.rows : undefined;
    const nodes = root.type === 'branch' && root.dir === 'column' ? root.children : [root];
    replay(`workspace ${index} ${fixture.tags.join(',')}`, heights
      ? { mode: 'stack', rows: nodes.map((node, at) => ({ node: node as StackRow['node'], px: heights[at]! })) }
      : { mode: 'fit', root }, read.boxes!, { width: 240, height: 160 });
  }
  function boardTree(node: unknown): unknown {
    const value = node as { panes?: string[]; children?: unknown[] };
    return value.panes ? { ...value, panels: value.panes } : { ...value, children: value.children?.map(boardTree) };
  }
  for (const [index, fixture] of fixtures.board.entries()) {
    replay(`board ${index}`, { mode: 'fit', root: decodeV1Tree(boardTree(fixture.expected.sheets[0]!.tree))! }, fixture.boxes, { width: 340, height: 162 });
  }
  expect(errors).toEqual([]);
});
