import { useMemo, useSyncExternalStore } from 'react';
import type { PanelInstanceInput } from '@ap/contracts';
import { useAnalysisSelectionOutput, useAnalysisSelectionReader, type DrillNavigationOptions, type MenuQueryState } from '@ap/kernel';
import type { HwTimeModuleType, HwTimeRunQueryParams, HwTimeRuns } from '../../endpoints';
import { TREND_RANGE_OUTPUT } from '../../panels';
import { resolveTrendTarget } from '../../shared/hierarchy';
import type { MotionDateRange } from './motionRangeData';
import { trendDateKeys } from './runTrendData';

export type TrendQuery = MenuQueryState<HwTimeRunQueryParams, HwTimeRuns>;
type TrendDates = { kind: 'pending' | 'none' }
  | { kind: 'failed'; response: TrendQuery['response']; refetch: TrendQuery['refetch'] }
  | { kind: 'ready'; source: HwTimeRuns['daily']; labels: ReadonlyMap<string, string> };

export function useTrendRangeDates(query: TrendQuery): TrendDates {
  const { status, refetch } = query;
  const response = query.showingPrevious ? null : query.response;
  const source = response?.outcome === 'ok' ? response.data?.daily : undefined;
  return useMemo(() => {
    const failed = response ? response.outcome !== 'ok' && response.outcome !== 'empty' : status === 'done';
    if ((!response && status !== 'done') || (failed && status === 'refreshing')) return { kind: 'pending' };
    if (failed) return { kind: 'failed', response, refetch };
    if (!source?.length) return { kind: 'none' };
    const { dates, dayKey } = trendDateKeys(source);
    return { kind: 'ready', source, labels: new Map(dates.map(date => [dayKey(date), date])) };
  }, [status, response, source, refetch]);
}

type RangeSnapshot = {
  /** The range a gesture on the trend shows before it is settled. The address holds every settled one. */
  preview: MotionDateRange | null;
  projected: Extract<TrendDates, { kind: 'ready' }> | null;
};
const initial: RangeSnapshot = { preview: null, projected: null };

export function createMotionRangeSelection() {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const update = (next: RangeSnapshot) => {
    snapshot = next;
    notify();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read: () => snapshot,
    setPreview(preview: MotionDateRange | null) {
      if (preview?.from !== snapshot.preview?.from || preview?.to !== snapshot.preview?.to) update({ ...snapshot, preview });
    },
    setProjectedDates(projected: RangeSnapshot['projected']) {
      if (snapshot.projected !== projected) update({ ...snapshot, projected });
    },
  };
}

export type MotionDrillPath = { type: string | null; motion: string | null; module: string | null };

export function motionRangeDrillPatch(types: readonly HwTimeModuleType[], next: MotionDrillPath,
  current: MotionDrillPath & {
    target: string | null;
    brush: string | null;
  },
): { page?: DrillNavigationOptions['page']; dropped: boolean } {
  const { type, motion, module } = next;
  if (type === current.type && motion === current.motion && module === current.module) return { dropped: false };
  const { target, brush } = current;
  const resolved = target ? resolveTrendTarget(types, target, current.type) : undefined;
  const carriesTarget = target && resolved && (!type || resolved.type.id === type) && (!motion || resolved.motionId === motion)
    && (!module || resolved.moduleId === module) && resolveTrendTarget(types, target, type)?.type.id === resolved.type.id;
  const range = carriesTarget ? brush : null;
  return {
    page: { trend: range && !module ? target : null, [TREND_RANGE_OUTPUT.key]: range },
    dropped: !!brush && !range,
  };
}

export type MotionRangeLink = {
  store: ReturnType<typeof createMotionRangeSelection>;
  brush: MotionDateRange | null;
  /** `source`: the control that asks. It goes away with the range, so the focus it had goes to the trend. */
  clearBrush: (source: HTMLElement) => void;
  distributionLinked: boolean;
  toggleDistributionLink: () => void;
  trendDates: TrendDates;
};

/** The range the trend holds in the address. */
export function useTrendBrush(): MotionDateRange | null {
  const { selection } = useAnalysisSelectionOutput(TREND_RANGE_OUTPUT.panelId, TREND_RANGE_OUTPUT.key, { subscribeHighlight: false });
  return selection?.shape === 'range' ? selection : null;
}

/** An empty input list: the panel ignores the range and the selected equipment. */
export const NO_INPUTS: readonly PanelInstanceInput[] = [];

/**
 * The link as one panel reads it through its declared inputs. Whether the range fits the trend's dates is not asked of the kernel: its availability
 * follows the dates the trend draws, which «이 패널만» narrows, and has no state for a trend query that waits or failed (`useTrendRangeDates`).
 */
export function usePanelMotionLink(panelId: string, link?: MotionRangeLink, inputs?: readonly PanelInstanceInput[]): MotionRangeLink | undefined {
  const { requestedFilters } = useAnalysisSelectionReader(panelId)(inputs);
  if (!link || inputs?.length === 0) return undefined;
  return !link.brush || requestedFilters.includes(TREND_RANGE_OUTPUT.key) ? link : { ...link, brush: null };
}

/** `range` is what the answers draw, the preview of a gesture included. `settled` is the range the address holds: what a line says about the selection reads this one. */
export function useMotionRangeSelection(link?: MotionRangeLink) {
  const { preview, projected } = useSyncExternalStore(link?.store.subscribe ?? fallbackSubscribe, link?.store.read ?? fallbackRead, fallbackRead);
  const dragUpdate = preview ?? undefined;
  if (!link?.brush) return { range: preview, settled: null, dragUpdate, waiting: false, failure: null };
  const { brush, trendDates: dates } = link;
  if (dates.kind === 'failed') return { range: null, settled: null, dragUpdate: undefined, waiting: false, failure: dates };
  const labels = dates.kind === 'ready' ? dates.labels : undefined;
  const projectedLabels = dates.kind === 'ready' && projected?.source === dates.source ? projected.labels : undefined;
  const from = projectedLabels?.get(brush.from) ?? labels?.get(brush.from);
  const to = projectedLabels?.get(brush.to) ?? labels?.get(brush.to);
  const settled = from && to && from <= to ? { from, to } : null;
  if (preview) return { range: preview, settled, dragUpdate, waiting: false, failure: null };
  return { range: settled, settled, dragUpdate: undefined, waiting: dates.kind === 'pending', failure: null };
}

const fallbackSubscribe = () => () => {};
const fallbackRead = () => initial;
