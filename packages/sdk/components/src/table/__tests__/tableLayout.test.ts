import { expect, it } from 'vitest';
import { actionColumnMode } from '../actionColumnMode';
import { toolbarBand } from '../toolbarBand';

it('reserves the count and trust widths before merging the filter band', () => {
  const widths = { toolbar: 572, controls: 100, lead: 0, pageControls: null, status: 500, count: 80, refresh: null, probe: 110 };
  const flags = { canMerge: true, alwaysMerge: false, hasLead: true, hasPageControls: false, hasSubtitle: false, hasFilters: true, refreshing: false };
  expect(toolbarBand(widths, flags)).toMatchObject({ measuredMerge: true, leftBasis: 168 });
  expect(toolbarBand({ ...widths, toolbar: 571 }, flags).measuredMerge).toBe(false);
});

it('compacts on a wide viewport when the compact edge reveals a whole column', () => {
  const widths = {
    viewport: 900, selection: 60, leftPinned: 108, data: 1070,
    center: () => [{ leafWidths: [542] }, { leafWidths: [40, 100], clipWidth: 160 }, { leafWidths: [200] }],
  };
  expect(actionColumnMode(widths)).toEqual({ compact: true, pinned: true, width: 72 });
  const clipped = () => [{ leafWidths: [542] }, { leafWidths: [60, 100], clipWidth: 40 }, { leafWidths: [320] }];
  expect(actionColumnMode({ ...widths, center: clipped })).toEqual({ compact: false, pinned: true, width: 128 });
  expect(actionColumnMode({ ...widths, viewport: 328 })).toEqual({ compact: true, pinned: true, width: 72 });
  expect(actionColumnMode({ ...widths, viewport: 299 })).toEqual({ compact: false, pinned: false, width: 128 });
  expect(actionColumnMode({ ...widths, viewport: null })).toEqual({ compact: false, pinned: true, width: 128 });
});
