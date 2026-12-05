const firstGroup = { type: 'group', panels: ['trend', 'kpi'], active: 'trend' };
const secondGroup = { type: 'group', panels: ['selector', 'detail'], active: 'selector' };
const fitBranch = (sizes: number[], children: unknown[] = [firstGroup, secondGroup]) => ({
  version: 2,
  preset: 'focus',
  layout: { mode: 'fit', root: { type: 'branch', dir: 'row', sizes, children } },
});

const stack = (heights: [unknown, unknown, unknown]) => ({
  version: 2,
  preset: 'column',
  layout: {
    mode: 'stack',
    rows: [
      { node: { type: 'group', panels: ['trend'], active: 'trend' }, px: heights[0] },
      { node: { type: 'group', panels: ['selector', 'detail'], active: 'selector' }, px: heights[1] },
      { node: { type: 'group', panels: ['kpi'], active: 'kpi' }, px: heights[2] },
    ],
  },
});

// The same panel appears in both groups.
export const duplicatePanel = fitBranch([50, 50], [firstGroup, { ...secondGroup, panels: ['kpi', 'selector', 'detail'] }]);
// The first group contains no panels.
export const emptyGroup = fitBranch([50, 50], [
  { type: 'group', panels: [], active: '' },
  { type: 'group', panels: ['trend', 'selector', 'detail', 'kpi'], active: 'trend' },
]);
// The first split weight is negative.
export const negativeWeight = fitBranch([-10, 110]);
// The first split weight is NaN.
export const nonFiniteWeight = fitBranch([Number.NaN, 100]);
// Two children share a one-element weight vector.
export const tooFewWeights = fitBranch([100]);

// The intent map hides the primary and an unknown panel and contains a malformed entry.
export const invalidHiddenIntents = {
  ...fitBranch([70, 30], [
    { type: 'group', panels: ['trend'], active: 'trend' },
    { type: 'group', panels: ['selector', 'kpi'], active: 'selector' },
  ]),
  panels: {
    detail: { place: { at: 'hidden' } },
    trend: { place: { at: 'hidden' } },
    ghost: { place: { at: 'hidden' } },
    '7': 7,
  },
};
// A panel marked hidden still appears in the free tree.
export const hiddenPanelInTree = {
  ...fitBranch([70, 30], [
    { type: 'group', panels: ['trend'], active: 'trend' },
    { type: 'group', panels: ['selector', 'detail', 'kpi'], active: 'selector' },
  ]),
  panels: { kpi: { place: { at: 'hidden' } } },
};
// An array carries the fields of a group.
export const arrayLayoutNode = {
  version: 2,
  preset: 'focus',
  layout: { mode: 'fit', root: Object.assign([], { type: 'group', panels: ['detail', 'trend'], active: 'trend' }) },
};

// Two row heights have fractional pixels.
export const fractionalRows = stack([300.4, 420.6, 380]);
// The first row is shorter than the declared minimum.
export const belowMinimumRow = stack([120, 420, 380]);
// The second row height is a string.
export const nonNumberRow = stack([300, '420', 380]);
// The second row height is zero.
export const zeroHeightRow = stack([300, 0, 380]);
// The second row height is infinite.
export const nonFiniteRow = stack([300, Number.POSITIVE_INFINITY, 380]);
// The second row height is one billion pixels.
export const absurdHeightRow = stack([300, 1e9, 380]);
// The stack's rows field is a string.
export const nonArrayRows = { version: 2, preset: 'column', layout: { mode: 'stack', rows: 'tall' } };
