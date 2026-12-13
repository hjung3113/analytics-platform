import type { HwTimeDistribution, HwTimeMotionDays, HwTimeRunObservation } from '../endpoints';

type BinCounts = ReadonlyMap<number, number>;
type EquipmentTotal = HwTimeMotionDays['days'][number]['equipment'][number];

export function distributionBins(counts: BinCounts, width: number): HwTimeDistribution['bins'] {
  if (counts.size === 0) return [];
  const indices = [...counts.keys()];
  const first = Math.min(...indices);
  const length = Math.max(...indices) - first + 1;
  return Array.from({ length }, (_, offset) => {
    const index = first + offset;
    return { start: index * width, end: (index + 1) * width, count: counts.get(index) ?? 0 };
  });
}

export function countRunBin(counts: Map<number, number>, seconds: number, width: number) {
  const index = Math.floor(seconds / width);
  counts.set(index, (counts.get(index) ?? 0) + 1);
}

export function aggregateMotionDays(runs: readonly Pick<HwTimeRunObservation, 'equipmentId' | 'at' | 'seconds'>[], width: number): Omit<HwTimeMotionDays, 'bounds'> {
  const totals = new Map<number, number>();
  const byDay = new Map<string, { equipment: Map<string, EquipmentTotal>; counts: Map<number, number> }>();
  for (const { at, equipmentId, seconds } of runs) {
    const date = at.slice(0, 10);
    const group = byDay.get(date) ?? { equipment: new Map(), counts: new Map() };
    byDay.set(date, group);
    const equipment = group.equipment.get(equipmentId) ?? { equipmentId, count: 0, sumSeconds: 0 };
    equipment.count++;
    equipment.sumSeconds += seconds;
    group.equipment.set(equipmentId, equipment);
    countRunBin(group.counts, seconds, width);
    countRunBin(totals, seconds, width);
  }
  const bins = distributionBins(totals, width);
  return { bins, days: [...byDay].sort(([left], [right]) => left.localeCompare(right)).map(([date, group]) => ({
    date, equipment: [...group.equipment.values()], binCounts: bins.map(bin => group.counts.get(Math.round(bin.start / width)) ?? 0),
  })) };
}
