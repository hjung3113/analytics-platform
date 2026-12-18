import { useMemo, useSyncExternalStore } from 'react';
import { analysisSelectionParam, type DrillNavigationOptions, type MenuQueryState } from '@ap/kernel';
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
  local: MotionDateRange | null;
  dragUpdate?: MotionDateRange;
  projected: Extract<TrendDates, { kind: 'ready' }> | null;
};
const initial: RangeSnapshot = { local: null, projected: null };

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
    setLocal(local: MotionDateRange | null, source?: 'drag') {
      if (local?.from === snapshot.local?.from && local?.to === snapshot.local?.to && !!snapshot.dragUpdate === (source === 'drag')) return;
      update({ ...snapshot, local, dragUpdate: source === 'drag' ? local ?? undefined : undefined });
    },
    settleDrag() {
      if (snapshot.dragUpdate) update({ ...snapshot, dragUpdate: undefined });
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
    live?: { snapshot: RangeSnapshot; dates: TrendDates };
  },
): { page?: DrillNavigationOptions['page']; dropped: boolean } {
  const { type, motion, module } = next;
  if (type === current.type && motion === current.motion && module === current.module) return { dropped: false };
  const { target, brush, live } = current;
  const resolved = target ? resolveTrendTarget(types, target, current.type) : undefined;
  const { local, projected } = live?.snapshot ?? initial;
  const dates = live?.dates;
  const carriesTarget = target && resolved && (!type || resolved.type.id === type) && (!motion || resolved.motionId === motion)
    && (!module || resolved.moduleId === module) && resolveTrendTarget(types, target, type)?.type.id === resolved.type.id;
  let range: ReturnType<typeof analysisSelectionParam> | null = null;
  if (carriesTarget) {
    const labels = dates?.kind === 'ready' ? (projected?.source === dates.source ? projected.labels : dates.labels) : undefined;
    if (local && labels) {
      const keys = new Map([...labels].map(([key, date]) => [date, key]));
      const from = keys.get(local.from), to = keys.get(local.to);
      if (from && to) range = analysisSelectionParam({ shape: 'range', from, to });
    }
    range ??= brush;
  }
  return {
    page: { trend: range && !module ? target : null, [TREND_RANGE_OUTPUT.key]: range },
    dropped: !!(local || brush) && !range,
  };
}

export type MotionRangeLink = {
  store: ReturnType<typeof createMotionRangeSelection>;
  brush: MotionDateRange | null;
  clearBrush: () => void;
  distributionLinked: boolean;
  toggleDistributionLink: () => void;
  trendDates: TrendDates;
};

export function useMotionRangeSelection(link?: MotionRangeLink) {
  const { local, dragUpdate, projected } = useSyncExternalStore(link?.store.subscribe ?? fallbackSubscribe, link?.store.read ?? fallbackRead, fallbackRead);
  if (!link?.brush) return { range: local, dragUpdate, waiting: false, failure: null };
  const { brush, trendDates: dates } = link;
  if (dates.kind === 'failed') return { range: null, dragUpdate: undefined, waiting: false, failure: dates };
  if (local) return { range: local, dragUpdate, waiting: false, failure: null };
  if (dates.kind !== 'ready') return { range: null, dragUpdate: undefined, waiting: dates.kind === 'pending', failure: null };
  const projectedLabels = projected?.source === dates.source ? projected.labels : undefined;
  const from = projectedLabels?.get(brush.from) ?? dates.labels.get(brush.from);
  const to = projectedLabels?.get(brush.to) ?? dates.labels.get(brush.to);
  return { range: from && to && from <= to ? { from, to } : null, dragUpdate: undefined, waiting: false, failure: null };
}

const fallbackSubscribe = () => () => {};
const fallbackRead = () => initial;
