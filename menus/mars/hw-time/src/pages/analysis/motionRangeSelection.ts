import { useSyncExternalStore } from 'react';
import type { MotionDateRange } from './motionRangeData';

type RangeSnapshot = {
  local: MotionDateRange | null;
  dates: ReadonlyMap<string, string> | null;
  trendUsesOwnConditions: boolean;
};
const initial: RangeSnapshot = { local: null, dates: null, trendUsesOwnConditions: false };

export function createMotionRangeSelection() {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const update = (next: RangeSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read: () => snapshot,
    setLocal(local: MotionDateRange | null) {
      if (local?.from === snapshot.local?.from && local?.to === snapshot.local?.to) return;
      update({ ...snapshot, local });
    },
    setDates(dates: ReadonlyMap<string, string>) {
      update({ ...snapshot, dates });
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
  target: { module: string; motion: string };
};

export function useMotionRangeSelection(link?: MotionRangeLink) {
  const { local, dates, trendUsesOwnConditions } = useSyncExternalStore(link?.store.subscribe ?? fallbackSubscribe, link?.store.read ?? fallbackRead, fallbackRead);
  const brush = link?.brush;
  if (!brush) return { range: local, waiting: false, trendUsesOwnConditions };
  const from = dates?.get(brush.from);
  const to = dates?.get(brush.to);
  return { range: from && to && from <= to ? { from, to } : null, waiting: dates === null, trendUsesOwnConditions };
}

const fallbackSubscribe = () => () => {};
const fallbackRead = () => initial;
