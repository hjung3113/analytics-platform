import { expect, it } from 'vitest';
import { chartFrameWarnings } from '../chartFrameWarnings';

it('accepts a stacked horizontal category chart with additive values and a controlled legend', () => {
  const warnings = chartFrameWarnings({
    xType: 'category', horizontal: true, stacked: true, stackMode: 'stack', reaggregation: 'sum',
    mayClientSum: true, startAlign: true, valueLabels: 'both', rowPitch: 24, hideEmpty: true,
    itemTooltip: true, fillMin: 160, legend: false, controlledVisibility: true,
  });
  expect(warnings).toEqual([]);
});

it('reports independent warnings in order for incompatible axis, stack and Top N declarations', () => {
  const warnings = chartFrameWarnings({
    xType: 'time', horizontal: false, stacked: false, stackMode: 'percent', mayClientSum: false,
    rowFocus: true, startAlign: true, minMax: true, rowGroups: true, hideEmpty: true, itemTooltip: true,
    valueLabels: 'total', unsupportedTopN: true, invalidTopN: true, rawHasRight: true,
  });
  expect(warnings.map(warning => warning.id)).toEqual([
    'rowFocus', 'startAlign', 'minMax', 'categoryTopNUnsupported', 'categoryTopNInvalid',
    'rowGroups', 'hideEmptyUnsupported', 'tooltipMode', 'valueLabels', 'stackModeNonAdditive', 'rightAxisMissing',
  ]);
  expect(warnings.find(warning => warning.id === 'stackModeNonAdditive')?.message)
    .toBe('stackMode="percent" requires additive reaggregation="sum"; drawing unstacked series.');
});

it.each([
  { valueLabels: undefined, unit: 's', stacked: true, expected: ['totalUnit'] },
  { valueLabels: 'segment', unit: 's', stacked: true, expected: ['totalUnit'] },
  { valueLabels: 'both', unit: 's', stacked: true, expected: [] },
  { valueLabels: 'segment', unit: '', stacked: true, expected: [] },
  { valueLabels: 'segment', unit: 's', stacked: false, expected: ['valueLabels'] },
] as const)('diagnoses totalUnit with $valueLabels labels, unit "$unit", stacked=$stacked', ({ valueLabels, unit, stacked, expected }) => {
  const warnings = chartFrameWarnings({ xType: 'category', horizontal: true, stacked, reaggregation: 'sum', mayClientSum: true, valueLabels, unit, totalUnit: true });
  expect(warnings.map(warning => warning.id)).toEqual(expected);
});
