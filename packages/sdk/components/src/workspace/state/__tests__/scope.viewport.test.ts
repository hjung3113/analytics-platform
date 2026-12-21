import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { initializedWorkspace } from '../read';
import { layoutForDisplay, openingRowCaps } from '../rows';
import { openScope, settleViewport } from '../scope';
import type { Ctx } from '../types';

const unmeasured: Ctx = {
  viewport: null,
  spec: {
    panelIds: ['a', 'b', 'c'], primaryId: 'a', initialMode: 'stack', initialPreset: 'base',
    presets: [{
      id: 'base',
      layout: {
        type: 'branch', dir: 'column', sizes: [25, 75],
        children: [
          { type: 'group', panels: ['a', 'b'], active: 'a' },
          { type: 'group', panels: ['c'], active: 'c' },
        ],
      },
    }],
  },
};
const measured: Ctx = { ...unmeasured, viewport: { visible: 1200, fitBaseline: 1000, oneRow: 1000 } };

it('uses the declared split to settle an untouched fresh stack', () => {
  const opened = openScope(unmeasured, null);
  expect(settleViewport(opened.state, opened, measured).layout).toMatchObject({
    mode: 'stack', rows: [{ px: 250 }, { px: 750 }],
  });
});

it('preserves an edit to a fresh stack before the first viewport measurement', () => {
  const initial = initializedWorkspace(unmeasured);
  const edited = applyCommand(initial, { type: 'activate', panelId: 'b' }, unmeasured);
  expect(settleViewport(edited, { state: initial, hasStoredState: false, built: true, legacy: false, settled: false }, measured).layout).toEqual({
    mode: 'stack',
    rows: [
      { node: { type: 'group', panels: ['a', 'b'], active: 'b' }, px: 360 },
      { node: { type: 'group', panels: ['c'], active: 'c' }, px: 360 },
    ],
  });
});

it('keeps main settle when a panel is hidden before the first viewport measurement', () => {
  const initial = initializedWorkspace(unmeasured);
  const hidden = applyCommand(initial, { type: 'hide', panelId: 'b' }, unmeasured);
  expect(settleViewport(hidden, { state: initial, hasStoredState: false, built: true, legacy: false, settled: false }, measured).layout).toEqual({
    mode: 'stack',
    rows: [
      { node: { type: 'group', panels: ['a'], active: 'a' }, px: 360 },
      { node: { type: 'group', panels: ['c'], active: 'c' }, px: 360 },
    ],
  });
});

it('preserves fixed heights and shared memory during first measurement', () => {
  const saved = applyCommand(initializedWorkspace(measured), { type: 'resizeRow', index: 0, px: 900 }, measured);
  const smaller: Ctx = { ...unmeasured, viewport: { visible: 800, fitBaseline: 760, oneRow: 760 } };

  const settled = settleViewport(saved, { state: saved, hasStoredState: true, built: false, legacy: false, settled: false }, smaller);
  expect(settled.layout).toMatchObject({ mode: 'stack', rows: [{ px: 900 }, { px: 750 }] });
  expect(layoutForDisplay(settled, smaller, openingRowCaps(saved.layout, 800))).toMatchObject({
    mode: 'stack', rows: [{ px: 800 }, { px: 750 }],
  });
});

it('preserves a restored shared row when it exceeds the first viewport', () => {
  const before = applyCommand(initializedWorkspace(measured), { type: 'resizeRow', index: 1, px: 900 }, measured);
  const saved = { ...before, sharedRows: { comparison: { height: 900 } } };
  const ctx: Ctx = {
    ...measured, spec: { ...measured.spec, sharedRows: [{ id: 'comparison', panels: ['c'] }] },
    viewport: { visible: 600, fitBaseline: 600, oneRow: 600 },
  };
  const settled = settleViewport(saved, { state: saved, hasStoredState: true, built: false, legacy: false, settled: false }, ctx);
  expect(settled.layout).toMatchObject({ mode: 'stack', rows: [{ px: 250 }, { px: 900 }] });
  expect(settled.sharedRows).toEqual({ comparison: { height: 900 } });
});
