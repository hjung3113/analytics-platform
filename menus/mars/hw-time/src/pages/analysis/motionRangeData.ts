import { isRecord } from '@ap/contracts';
import { dateCodec, type HwTimeMotionDays } from '../../endpoints';

export type MotionDateRange = { from: string; to: string };
type EquipmentMean = { equipmentId: string; count: number; mean: number; delta: number };
type MotionRangeSummary = {
  rows: EquipmentMean[];
  bins: HwTimeMotionDays['bins'];
  means: ReadonlyMap<string, number>;
  runs: number;
};

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isCount = (value: unknown): value is number => isFiniteNumber(value) && Number.isSafeInteger(value) && value >= 0;

export function isHwTimeMotionDays(data: unknown): data is HwTimeMotionDays {
  if (!isRecord(data) || !Array.isArray(data.bins) || !Array.isArray(data.days) || !isRecord(data.bounds)) return false;
  const { bins, days, bounds } = data;
  return (bounds.lower === null || isFiniteNumber(bounds.lower)) && (bounds.upper === null || isFiniteNumber(bounds.upper))
    && bins.every(bin => isRecord(bin) && isFiniteNumber(bin.start) && isFiniteNumber(bin.end) && isCount(bin.count))
    && days.every(day => isRecord(day) && typeof day.date === 'string' && dateCodec.decode(day.date) !== null
      && Array.isArray(day.binCounts) && day.binCounts.length === bins.length && day.binCounts.every(isCount)
      && Array.isArray(day.equipment) && day.equipment.every(row => isRecord(row)
        && typeof row.equipmentId === 'string' && isCount(row.count) && row.count > 0 && isFiniteNumber(row.sumSeconds)));
}

export function summarizeMotionRange(data: Pick<HwTimeMotionDays, 'bins' | 'days'>, range: MotionDateRange | null, full?: MotionRangeSummary): MotionRangeSummary {
  const totals = new Map<string, { count: number; sum: number }>();
  const bins = range ? data.bins.map(bin => ({ ...bin, count: 0 })) : data.bins;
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
    if (range) bins.forEach((bin, index) => {
      const count = day.binCounts[index];
      if (count === undefined) throw new Error('HW Time daily distribution does not match its bins');
      bin.count += count;
    });
  }
  const means = new Map<string, number>();
  const rows = Array.from(totals, ([equipmentId, { count, sum }]) => {
    const mean = sum / count;
    means.set(equipmentId, mean);
    return { equipmentId, count, mean, delta: mean - (full?.means.get(equipmentId) ?? mean) };
  }).sort((left, right) => right.mean - left.mean || left.equipmentId.localeCompare(right.equipmentId));
  return { rows, bins, means, runs };
}
