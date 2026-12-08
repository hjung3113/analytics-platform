import type { Reaggregation } from '@ap/contracts';
import { ROW_PITCH_MIN } from './analysisChartGeometry';
import { categoryOtherWarning } from './categoryTopN';
import type { ValueLabels } from './chartValueLabels';

/** Below this the axes and labels stop being readable, so `fillMin` never goes lower. */
export const FILL_MIN_FLOOR = 160;

type WarningInputs = {
  xType: 'time' | 'category';
  horizontal: boolean;
  stacked: boolean;
  stackMode?: 'none' | 'stack' | 'percent';
  reaggregation?: Reaggregation;
  mayClientSum?: boolean;
  rowFocus?: boolean;
  rowPitch?: number;
  startAlign?: boolean;
  minMax?: boolean;
  rowGroups?: boolean;
  hideEmpty?: boolean;
  emptyCategoryLabel?: string;
  itemTooltip?: boolean;
  valueLabels?: ValueLabels;
  rowLabels?: boolean;
  wantsTotal?: boolean;
  totalUnit?: boolean;
  unit?: string;
  unsupportedTopN?: boolean;
  invalidTopN?: boolean;
  blockedValueRanking?: boolean;
  blockedOther?: boolean;
  timeMismatch?: boolean;
  duplicateTime?: boolean;
  negativeShares?: boolean;
  rawRightAxis?: boolean;
  rawHasRight?: boolean;
  fillMin?: number;
  legend?: boolean;
  controlledVisibility?: boolean;
};

/** Identify the active misuses so the Frame can warn once for each occurrence. */
export function chartFrameWarnings(inputs: WarningInputs) {
  const { xType, horizontal, stacked, stackMode, reaggregation, mayClientSum, rowPitch, fillMin } = inputs;
  const category = xType === 'category';
  const stackedCategory = category && stacked;
  const requestsStack = stackMode === 'stack' || stackMode === 'percent';
  const warnings: { id: string; message: string }[] = [];
  const warn = (id: string, condition: boolean | undefined, message: string) => {
    if (condition) warnings.push({ id, message });
  };
  warn('rowFocus', !category && inputs.rowFocus, 'activeCategory, onActiveCategoryChange, revealActive and rowPitch require a category x axis; ignored.');
  warn('startAlign', inputs.startAlign && !stackedCategory, 'startAlign requires a stacked category chart; ignored.');
  warn('minMax', inputs.minMax && !category, 'minMax requires a category x axis; ignored.');
  warn('categoryTopNUnsupported', inputs.unsupportedTopN, 'categoryTopN requires category bars on a common scale for value ranking and no startAlign; ignored.');
  warn('categoryTopNInvalid', inputs.invalidTopN, 'categoryTopN.count must be a positive safe integer; ignored.');
  warn('categoryTopNValueRanking', inputs.blockedValueRanking, 'categoryTopN value ranking across visible series requires reaggregation="sum"; ignored.');
  warn('categoryTopNOther', inputs.blockedOther, categoryOtherWarning);
  warn('rowGroups', inputs.rowGroups && !category, 'rowGroups requires a category x axis; ignored.');
  warn('hideEmptyUnsupported', inputs.hideEmpty && !horizontal, 'hideEmptyCategories requires horizontal category bars; ignored.');
  warn('hideEmptyLabelConflict', horizontal && inputs.hideEmpty && inputs.emptyCategoryLabel !== undefined, 'hideEmptyCategories takes precedence over emptyCategoryLabel.');
  warn('tooltipMode', inputs.itemTooltip && !category, 'tooltipMode="item" requires a category x axis; using the axis tooltip.');
  warn('valueLabels', !!inputs.valueLabels && !stackedCategory, 'valueLabels applies only to stacked category charts; ignored.');
  warn('rowLabelsUnsupported', inputs.rowLabels && !horizontal, 'horizontal.rowLabels requires horizontal category bars; ignored.');
  warn('rowLabelsTotalConflict', inputs.rowLabels && inputs.wantsTotal, 'Stacked valueLabels="total" or "both" takes precedence over horizontal.rowLabels.');
  warn('totalUnit', horizontal && stackedCategory && inputs.totalUnit === true && !!inputs.unit
    && (inputs.valueLabels === undefined || inputs.valueLabels === 'segment'),
    'horizontal.totalUnit requires valueLabels="total" or "both"; ignored.');
  warn('nonAdditive', stackMode === undefined && stacked && reaggregation !== undefined && !mayClientSum, `stacked draws a sum of the segments, but reaggregation "${reaggregation}" is not additive; draw grouped bars instead.`);
  warn('stackModeNonAdditive', requestsStack && !mayClientSum, `stackMode="${stackMode}" requires additive reaggregation="sum"; drawing unstacked series.`);
  warn('stackTimeMismatch', inputs.timeMismatch, `stackMode="${stackMode}" requires matching timestamps within each mark kind; drawing unstacked series.`);
  warn('duplicateTime', inputs.duplicateTime, 'duplicate timestamp in a series; using the first observation.');
  warn('noReaggregation', stackMode === undefined && !!inputs.valueLabels && inputs.valueLabels !== 'segment' && reaggregation === undefined, 'valueLabels="total" or "both" without reaggregation: the Frame treats the measure as not additive and draws only serverTotals.');
  warn('rightAxisUnsupported', (inputs.rawHasRight && horizontal) || ((inputs.rawRightAxis || inputs.rawHasRight) && stacked), 'axis: "right" and rightAxis apply only to a vertical, unstacked chart; every series is drawn on the left.');
  warn('rightAxisMissing', inputs.rawHasRight && !inputs.rawRightAxis && !horizontal && !stacked, 'a series has axis: "right" but rightAxis is not given; it is drawn on the left.');
  warn(`rowPitch:${rowPitch}`, horizontal && rowPitch !== undefined && !(rowPitch >= ROW_PITCH_MIN), `rowPitch ${rowPitch} is below the ${ROW_PITCH_MIN}px target size; using ${ROW_PITCH_MIN}.`);
  warn(`fillMin:${fillMin}`, fillMin !== undefined && !(fillMin >= FILL_MIN_FLOOR), `fillMin ${fillMin} is below ${FILL_MIN_FLOOR}px, where axes and labels stop being readable; using ${FILL_MIN_FLOOR}.`);
  warn('legend', inputs.legend === false && !inputs.controlledVisibility, 'legend={false} without visibleSeriesIds leaves the user no way to toggle series; pass visibleSeriesIds or keep the legend.');
  warn('negativeShares', inputs.negativeShares, 'stackMode="percent" cannot normalize negative values; drawing a raw stack.');
  return warnings;
}
