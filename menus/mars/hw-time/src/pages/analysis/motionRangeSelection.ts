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
  trendUsesOwnConditions: boolean;
};
const initial: RangeSnapshot = { local: null, projected: null, trendUsesOwnConditions: false };

export function createMotionRangeSelection() {
  let snapshot = initial;
  let distributionLinked = true;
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
    readDistributionLinked: () => distributionLinked,
    readTrendUsesOwnConditions: () => snapshot.trendUsesOwnConditions,
    toggleDistributionLink() {
      distributionLinked = !distributionLinked;
      notify();
    },
    setLocal(local: MotionDateRange | null, source?: 'drag') {
      if (local?.from === snapshot.local?.from && local?.to === snapshot.local?.to) return;
      update({ ...snapshot, local, dragUpdate: source === 'drag' ? local ?? undefined : undefined });
    },
    setProjectedDates(projected: RangeSnapshot['projected']) {
      if (snapshot.projected !== projected) update({ ...snapshot, projected });
    },
    setTrendUsesOwnConditions(trendUsesOwnConditions: boolean) {
      if (trendUsesOwnConditions === snapshot.trendUsesOwnConditions) return;
      update({ ...snapshot, trendUsesOwnConditions });
    },
  };
}

export type MotionRangeLink = {
  store: ReturnType<typeof createMotionRangeSelection>;
  brush: MotionDateRange | null;
  clearBrush: () => void;
  trendDates: TrendDates;
  target: { module: string; motion: string };
};

export function useMotionDistributionLinked(link?: MotionRangeLink) {
  return useSyncExternalStore(link?.store.subscribe ?? fallbackSubscribe, link?.store.readDistributionLinked ?? initiallyLinked, initiallyLinked);
}

export function useMotionTrendUsesOwnConditions(link?: MotionRangeLink) {
  return useSyncExternalStore(link?.store.subscribe ?? fallbackSubscribe, link?.store.readTrendUsesOwnConditions ?? initiallySameConditions, initiallySameConditions);
}

export function useMotionRangeSelection(link?: MotionRangeLink) {
  const { local, dragUpdate, projected, trendUsesOwnConditions } = useSyncExternalStore(link?.store.subscribe ?? fallbackSubscribe, link?.store.read ?? fallbackRead, fallbackRead);
  if (!link?.brush) return { range: local, dragUpdate, waiting: false, trendUsesOwnConditions };
  const { brush, trendDates: dates } = link;
  if (dates.kind !== 'ready') return { range: null, dragUpdate: undefined, waiting: dates.kind === 'pending', trendUsesOwnConditions };
  const projectedLabels = projected?.source === dates.source ? projected.labels : undefined;
  const from = projectedLabels?.get(brush.from) ?? dates.labels.get(brush.from);
  const to = projectedLabels?.get(brush.to) ?? dates.labels.get(brush.to);
  return { range: from && to && from <= to ? { from, to } : null, dragUpdate: undefined, waiting: false, trendUsesOwnConditions };
}

const fallbackSubscribe = () => () => {};
const fallbackRead = () => initial;
const initiallyLinked = () => true;
const initiallySameConditions = () => initial.trendUsesOwnConditions;
