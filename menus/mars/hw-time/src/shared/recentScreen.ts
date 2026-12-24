import type { DrillRecentScreen, DrillPathProps } from '@ap/components';
import { formatText, type Text } from '@ap/kernel';
import { MOTION_EQUIPMENT_KEY, type HwTimeModuleType } from '../endpoints';
import { HW_TIME_RANGE_MESSAGES, HW_TIME_RECENT_MESSAGES as R, HW_TIME_RUN_SOURCE_MESSAGES, HW_TIME_STEPPED_MESSAGES } from '../messages';
import { TREND_RANGE_OUTPUT } from '../panels';
import { modulesForMotion } from './hierarchy';
import { hwTimeHistorySummary } from './historySummary';
import { checksOfPage } from './useHwTimeFilter';
import { admittedComparisons, COMPARE_SOURCE_KEY, comparisonLabel, DISTRIBUTION_DETACHED, DISTRIBUTION_LINK_KEY, TABLE_VIEW_KEY, TABLE_VIEW_RUNS } from './workbenchAddress';

type RecentScreen = Parameters<NonNullable<DrillPathProps['recentScreens']>>[0];

/** Ids a row spells out; more are counted. */
const LISTED_MAX = 2;

/**
 * What a row of «최근 본 화면» says of a screen (#4381). A pick writes back every page value the screen was left with, so the row names each one
 * that changes which data the screen shows: equipment, checks, verdict, date, trend target and range, the distribution link, comparisons and the open detail.
 * Left out, because they change no data: bar order, grouping and marks (`bars*`, `align`), chart marks and the active row, table sort and page, pins,
 * the active comparison tab, and `split`, whose one value is the default.
 * `types` is the hierarchy on screen, which stays while it is read again. Only when it is `settled` can a step be judged.
 */
export function describeRecentScreen({ page, trail }: RecentScreen, lang: 'ko' | 'en', types: readonly HwTimeModuleType[], settled: boolean): DrillRecentScreen {
  const values = (key: string) => page.filter(([k]) => k === key).map(([, value]) => value);
  const listed = (ids: readonly string[]) => ids.length > LISTED_MAX ? formatText(R.count, lang, { count: ids.length }) : ids.join(', ');
  const item = (label: Text, value: string | undefined) => value ? [`${label[lang]}: ${value}`] : [];
  const equipment = [...new Set(values(MOTION_EQUIPMENT_KEY))];
  const comparisons = admittedComparisons(values(COMPARE_SOURCE_KEY), checksOfPage(types, page)).map(comparisonLabel);
  const trendRange = values(TREND_RANGE_OUTPUT.key)[0]?.split('/');
  const selection = [
    ...equipment.length > LISTED_MAX ? [formatText(HW_TIME_RUN_SOURCE_MESSAGES.equipment, lang, { count: equipment.length })] : equipment.length ? [equipment.join(', ')] : [],
    ...hwTimeHistorySummary(page, lang, listed).map(({ label, value }) => `${label}: ${value}`),
    ...item(HW_TIME_STEPPED_MESSAGES.trend, values('trend')[0]),
    ...item(R.trendRange, trendRange && [...new Set(trendRange)].join(' → ')),
    ...values(DISTRIBUTION_LINK_KEY)[0] === DISTRIBUTION_DETACHED ? [formatText(HW_TIME_RANGE_MESSAGES.distributionUnlinked, lang, { panel: HW_TIME_RANGE_MESSAGES.linkedDistribution[lang] })] : [],
    ...item(R.comparison, listed(comparisons)),
    ...item(R.detail, values('focus')[0]),
  ];
  return {
    view: values(TABLE_VIEW_KEY)[0] === TABLE_VIEW_RUNS ? HW_TIME_RUN_SOURCE_MESSAGES.source[lang] : undefined,
    selection: selection.join(' · ') || undefined,
    target: targetOf(trail.map(step => step.value), types, settled),
  };
}

function targetOf([typeId, motionId, moduleId]: readonly string[], types: readonly HwTimeModuleType[], settled: boolean): DrillRecentScreen['target'] {
  if (!typeId) return;
  if (!settled) return 'checking';
  const type = types.find(({ id }) => id === typeId);
  const found = type && (!motionId || type.motions.includes(motionId)) && (!moduleId || modulesForMotion(type, motionId ?? '').includes(moduleId));
  return found ? undefined : 'missing';
}
