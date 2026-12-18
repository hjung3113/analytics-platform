import { useMemo, useSyncExternalStore } from 'react';
import type { MenuQueryState } from '@ap/kernel';
import type { HwTimeRunQueryParams, HwTimeRuns } from '../../endpoints';
import type { MotionDateRange } from './motionRangeData';
import { trendDateKeys } from './runTrendData';

export type TrendQuery = MenuQueryState<HwTimeRunQueryParams, HwTimeRuns>;
type TrendDates = { kind: 'pending' | 'failed' | 'none' }
  | { kind: 'ready'; source: HwTimeRuns['daily']; labels: ReadonlyMap<string, string> };

export function useTrendRangeDates(query: TrendQuery): TrendDates {
  const response = query.showingPrevious ? null : query.response;
  const source = response?.outcome === 'ok' ? response.data?.daily : undefined;
  return useMemo(() => {
    if (!response && (query.status === 'loading' || query.status === 'refreshing')) return { kind: 'pending' };
    if (response && response.outcome !== 'ok' && response.outcome !== 'empty') return { kind: 'failed' };
    if (!source?.length) return { kind: 'none' };
    const { dates, dayKey } = trendDateKeys(source);
    return { kind: 'ready', source, labels: new Map(dates.map(date => [dayKey(date), date])) };
  }, [query.status, response, source]);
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
  if (!link?.brush || local) return { range: local, dragUpdate, waiting: false };
  const { brush, trendDates: dates } = link;
  if (dates.kind !== 'ready') return { range: null, dragUpdate: undefined, waiting: dates.kind === 'pending' };
  const projectedLabels = projected?.source === dates.source ? projected.labels : undefined;
  const from = projectedLabels?.get(brush.from) ?? dates.labels.get(brush.from);
  const to = projectedLabels?.get(brush.to) ?? dates.labels.get(brush.to);
  return { range: from && to && from <= to ? { from, to } : null, dragUpdate: undefined, waiting: false };
}

const fallbackSubscribe = () => () => {};
const fallbackRead = () => initial;
