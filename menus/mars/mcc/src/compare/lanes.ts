import { placeKey, type ComparePlace, type CompareRow } from './rows';
import { compareEntry } from './values';

type Lane = { key: string; place: ComparePlace; widthMs: number; startMs: number };
type Candidate = { lane: Lane; score: number; index: number; appearances: { row: number; after: number }[] };

export function alignCompareRows(rows: readonly CompareRow[]) {
  const candidates = new Map<string, Candidate>();
  const entries = [...rows].sort(compareEntry).map((row, r) => {
    const bars = row.bars.flatMap(bar => {
      if (!bar.place) return [];
      const key = placeKey(bar.place);
      let candidate = candidates.get(key);
      if (candidate === undefined) {
        candidate = { lane: { key, place: bar.place, widthMs: 0, startMs: 0 },
          score: 0, index: -1, appearances: [] };
        candidates.set(key, candidate);
      }
      candidate.lane.widthMs = Math.max(candidate.lane.widthMs, bar.durationMs);
      return [{ bar, candidate, after: 0 }];
    });
    const added = new Int32Array(bars.length + 1);
    for (const [i, item] of bars.entries()) {
      // Strictly later, non-overlapping bars form a suffix in start order.
      let lo = i + 1;
      let hi = bars.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const start = bars[mid]?.bar.start ?? Infinity;
        if (start < item.bar.end || start === item.bar.start) lo = mid + 1;
        else hi = mid;
      }
      item.after = lo;
      item.candidate.appearances.push({ row: r, after: lo });
      added[lo] = (added[lo] ?? 0) + 1;
    }
    let previous = 0;
    for (const [i, item] of bars.entries()) {
      previous += added[i] ?? 0;
      item.candidate.score += previous;
    }
    return { visitId: row.input.visitId, bars };
  });

  const all = [...candidates.values()];
  const width = all.reduce((sum, { lane }) => sum + lane.widthMs, 0);
  const gap = Math.min(width * 0.02, width * (0.08 / 0.92) / Math.max(1, all.length - 1));
  const lanes: Lane[] = [];
  let cursor = 0;
  while (lanes.length < all.length) {
    let next: Candidate | undefined;
    for (const candidate of all) {
      if (candidate.index >= 0 || candidate.score >= (next?.score ?? Infinity)) continue;
      next = candidate;
      if (next.score === 0) break;
    }
    if (!next) break;
    next.index = lanes.length;
    next.lane.startMs = cursor;
    lanes.push(next.lane);
    cursor += next.lane.widthMs + gap;
    for (const { row, after } of next.appearances) {
      const entry = entries[row];
      if (!entry) continue;
      for (let i = after; i < entry.bars.length; i++) {
        const successor = entry.bars[i];
        if (successor) successor.candidate.score--;
      }
    }
  }

  const outOfOrderVisitIds: string[] = [];
  const alignedRows = entries.map(({ visitId, bars }) => {
    const earliest = new Int32Array(bars.length + 1).fill(lanes.length);
    for (let i = bars.length - 1; i >= 0; i--) {
      earliest[i] = Math.min(earliest[i + 1] ?? lanes.length, bars[i]?.candidate.index ?? lanes.length);
    }
    if (bars.some(({ after, candidate }) => (earliest[after] ?? lanes.length) < candidate.index)) {
      outOfOrderVisitIds.push(visitId);
    }
    return { visitId, bars: bars.map(({ bar, candidate: { lane, index } }) => ({
      barId: bar.id, place: lane.place, laneIndex: index, startMs: lane.startMs, endMs: lane.startMs + bar.durationMs,
    })).sort((a, b) => a.laneIndex - b.laneIndex) };
  });
  return { lanes, totalWidthMs: width + gap * Math.max(0, lanes.length - 1), outOfOrderVisitIds, rows: alignedRows };
}
