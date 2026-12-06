import fc from 'fast-check';
import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { openScope, settleViewport } from '../scope';
import type { Command, Ctx, WorkspaceSpec, WorkspaceState } from '../types';

const primary = { type: 'group' as const, panels: ['main', 'tab'], active: 'main' };
const detail = { type: 'group' as const, panels: ['detail'], active: 'detail' };
const peer = { type: 'group' as const, panels: ['peer'], active: 'peer' };
const details = { type: 'branch' as const, dir: 'row' as const, sizes: [1, 1], children: [detail, peer] };
const spec: WorkspaceSpec = {
  primaryId: 'main', panelIds: ['main', 'tab', 'detail', 'peer'],
  initialPreset: 'base', initialMode: 'stack',
  presets: [{ id: 'base', layout: { type: 'branch', dir: 'column', sizes: [1, 1], children: [primary, details] } }],
  sharedRows: [{ id: 'details', panels: ['detail', 'peer'] }],
};

const viewport = (height: number) => ({ visible: height, fitBaseline: height, oneRow: height });
const preference = (height: number): WorkspaceState => ({
  version: 2, preset: 'base',
  layout: { mode: 'stack', rows: [{ node: primary, px: 400 }, { node: details, px: height }] },
  sharedRows: { details: { height } },
});

const command = fc.constantFrom<Command>(
  { type: 'mode', mode: 'fit' }, { type: 'mode', mode: 'stack' },
  { type: 'activate', panelId: 'main' }, { type: 'activate', panelId: 'tab' },
  { type: 'move', panelId: 'tab', target: { panelId: 'detail', position: 'center' } },
  { type: 'engineEdit', edit: { kind: 'drop', panels: ['peer'], whole: false, target: { panelId: 'main', position: 'top' } } },
  { type: 'hide', panelId: 'peer' }, { type: 'show', panelId: 'peer' },
);
const height = fc.integer({ min: 300, max: 1600 });
const action = fc.oneof(
  command.map(value => ({ kind: 'command' as const, command: value })),
  fc.boolean().map(include => ({ kind: 'declarations' as const, include })),
  fc.constantFrom('a', 'b').map(scope => ({ kind: 'scope' as const, scope })),
  height.map(value => ({ kind: 'viewport' as const, height: value })),
);

it('keeps each scope’s remembered shared row height through non-height commands', () => {
  fc.assert(fc.property(height, height, height, fc.array(action, { minLength: 1, maxLength: 60 }),
    (first, second, visible, actions) => {
      // The scopes have independent stored preferences. Generated declarations never specify preferred heights.
      const heights = new Map([['a', first], ['b', second]]);
      let ctx: Ctx = { spec, viewport: null };
      let scope = 'a';
      let { opened } = openScope(scope, ctx, () => preference(first), null);
      ctx = { ...ctx, viewport: viewport(visible) };
      let state = settleViewport(opened.state, opened, ctx);
      expect(state.sharedRows?.details?.height).toBe(first);
      for (const step of actions) {
        switch (step.kind) {
          case 'command':
            state = applyCommand(state, step.command, ctx);
            break;
          case 'declarations':
            ctx = { ...ctx, spec: { ...spec, panelIds: step.include ? spec.panelIds : ['main', 'tab'] } };
            state = applyCommand(state, { type: 'stage' }, ctx);
            break;
          case 'scope':
            scope = step.scope;
            ({ opened } = openScope(scope, ctx, () => preference(heights.get(scope)!), null));
            state = settleViewport(opened.state, opened, ctx);
            break;
          case 'viewport':
            ctx = { ...ctx, viewport: viewport(step.height) };
            state = applyCommand(state, { type: 'constraints' }, ctx);
            break;
        }
        expect(state.sharedRows?.details?.height).toBe(heights.get(scope));
      }
    }), { seed: 3548 });
});

it('remembers the height set by a shared-row resize', () => {
  fc.assert(fc.property(
    fc.integer({ min: 300, max: 700 }), fc.integer({ min: 701, max: 1600 }),
    (before, after) => {
      const ctx = { spec, viewport: viewport(1600) };
      const { opened } = openScope('a', ctx, () => preference(before), null);
      const resized = applyCommand(opened.state, { type: 'resizeRow', index: 1, px: after }, ctx);
      expect(resized.sharedRows?.details?.height).toBe(after);
    },
  ), { seed: 3548 });
});
