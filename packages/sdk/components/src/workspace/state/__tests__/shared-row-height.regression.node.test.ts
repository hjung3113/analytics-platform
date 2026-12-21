import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import type { Ctx } from '../types';

it('persists the resized row height after dragging its former peer into a separate row', () => {
  const group = (active: string) => ({ type: 'group' as const, active, panels: [active] });
  const ctx: Ctx = {
    viewport: { visible: 900, fitBaseline: 1000, oneRow: 900 },
    spec: {
      panelIds: ['a', 'b', 'c'],
      primaryId: 'a',
      initialPreset: 'stack',
      initialMode: 'stack',
      sharedRows: [{ id: 'comparison', panels: ['b', 'c'] }],
      presets: [{
        id: 'stack',
        layout: { type: 'branch', dir: 'column', sizes: [1, 1], children: [
          group('a'), { type: 'branch', dir: 'row', sizes: [1, 1], children: [group('b'), group('c')] },
        ] },
      }],
    },
  };
  const start = readWorkspace(null, ctx.spec, ctx);
  const split = applyCommand(start, { type: 'moveBelow', panelId: 'c' }, ctx);
  expect(split.layout).toMatchObject({ mode: 'stack', rows: [group('a'), group('b'), group('c')].map(node => ({ node })) });

  const resized = applyCommand(split, { type: 'resizeRow', index: 1, px: 840 }, ctx);
  expect(resized.layout.mode === 'stack' && resized.layout.rows[1]?.px).toBe(840);
  expect(resized.sharedRows?.comparison?.height).toBe(840);
});
