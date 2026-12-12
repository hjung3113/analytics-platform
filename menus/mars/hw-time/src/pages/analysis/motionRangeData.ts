import type { HwTimeMotionDays } from '../../endpoints';

export type MotionDateRange = { from: string; to: string };
type EquipmentMean = { equipmentId: string; count: number; mean: number; delta: number };
type MotionRangeSummary = {
  rows: EquipmentMean[];
  bins: HwTimeMotionDays['bins'];
  means: ReadonlyMap<string, number>;
  runs: number;
};

export function summarizeMotionRange(data: Pick<HwTimeMotionDays, 'bins' | 'days'>, range: MotionDateRange | null, full?: MotionRangeSummary): MotionRangeSummary {
  const totals = new Map<string, { count: number; sum: number }>();
  const counts = data.bins.map(() => 0);
  let runs = 0;
  for (const day of data.days) {
    if (range && (day.date < range.from || day.date > range.to)) continue;
    for (const { equipmentId, count, sumSeconds } of day.equipment) {
      const total = totals.get(equipmentId) ?? { count: 0, sum: 0 };
      total.count += count;
      total.sum += sumSeconds;
      totals.set(equipmentId, total);
      runs += count;
    }
    if (range) counts.forEach((count, index) => { counts[index] = count + day.binCounts[index]!; });
  }
  const means = new Map<string, number>();
  const rows = Array.from(totals, ([equipmentId, { count, sum }]) => {
    const mean = sum / count;
    means.set(equipmentId, mean);
    return { equipmentId, count, mean, delta: mean - (full?.means.get(equipmentId) ?? mean) };
  }).sort((left, right) => right.mean - left.mean || left.equipmentId.localeCompare(right.equipmentId));
  const bins = range ? data.bins.map((bin, index) => ({ ...bin, count: counts[index]! })) : data.bins;
  return { rows, bins, means, runs };
}
