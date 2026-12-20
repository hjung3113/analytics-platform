import { expect, it } from 'vitest';
import { drawEngineLayout } from '../engineModel';
import { decodeV1Tree } from '../percent';
import type { Layout, StackRow } from '../engine/tree';
import fixtures from '../engine/__tests__/main-dockview.fixtures.json';
// The recorded reference geometry uses the then-current 6px visual gap.
const gap = 6;
it('replays recorded group geometry through the first-party drawing model', () => {
  const errors: unknown[] = [];
  function replay(fixture: string, layout: Layout, boxes: typeof fixtures.board[number]['boxes'], minimum: { width: number; height: number }) {
    for (const { box, groups } of boxes) {
      const width = box[0]!;
      const height = layout.mode === 'stack' ? layout.rows.reduce((sum, row) => sum + row.px!, 0) + (layout.rows.length - 1) * gap : box[1]!;
      const panels = groups.flatMap(group => group.panels.map(id => ({ id, title: id })));
      const drawn = drawEngineLayout(layout, panels, minimum, { width, height }, gap).groups
        .map(({ group, box }) => ({ panels: group.panels, active: group.active, width: box.width, height: box.height }));
      const expected = groups.map(({ panels, active, width, height }) => ({ panels, active, width, height }));
      if (JSON.stringify(drawn) !== JSON.stringify(expected)) errors.push({ fixture, box, expected, drawn });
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
