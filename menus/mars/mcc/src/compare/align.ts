/** Start alignment across wafer rows: shared lanes in order-preserving stable order (Rule 7, #4922). */
import { compareCodeUnits, placeKey, type ComparePlace, type CompareRow } from './rows';

export type CompareAlignedLane = {
  readonly place: ComparePlace;
  readonly key: string;
  readonly startMs: number;
  readonly widthMs: number;
};

export type CompareAlignedBar = {
  readonly barId: string;
  readonly place: ComparePlace;
  readonly laneIndex: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly subLane: number;
};

export type CompareAlignedRow = {
  readonly visitId: string;
  readonly bars: readonly CompareAlignedBar[];
  readonly subLaneCount: number;
};

export type CompareAlignment = {
  readonly lanes: readonly CompareAlignedLane[];
  readonly totalWidthMs: number;
  readonly rows: readonly CompareAlignedRow[];
};

type LaneNode = {
  readonly id: number;
  readonly key: string;
  readonly place: ComparePlace;
  readonly firstRow: number;
  readonly firstBar: number;
  widthMs: number;
  inDegree: number;
  readonly next: number[];
};

function compareNodes(a: LaneNode, b: LaneNode): number {
  return a.firstRow - b.firstRow || a.firstBar - b.firstBar || compareCodeUnits(a.key, b.key);
}

/** Tiny binary min-heap keyed by `compareNodes` so topological sort stays O((L + E) log L). */
class NodeHeap {
  private readonly items: LaneNode[] = [];

  push(node: LaneNode): void {
    this.items.push(node);
    let idx = this.items.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      const cur = this.items[idx];
      const par = this.items[parent];
      if (!cur || !par || compareNodes(cur, par) >= 0) break;
      this.items[parent] = cur;
      this.items[idx] = par;
      idx = parent;
    }
  }

  pop(): LaneNode | undefined {
    const top = this.items[0];
    if (!top) return undefined;
    const last = this.items.pop();
    if (this.items.length > 0 && last) {
      this.items[0] = last;
      let idx = 0;
      const n = this.items.length;
      for (;;) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        const leftNode = this.items[left];
        const smallestNode = this.items[smallest];
        if (left < n && leftNode && smallestNode && compareNodes(leftNode, smallestNode) < 0) smallest = left;
        const rightNode = this.items[right];
        const nextSmallest = this.items[smallest];
        if (right < n && rightNode && nextSmallest && compareNodes(rightNode, nextSmallest) < 0) smallest = right;
        if (smallest === idx) break;
        const cur = this.items[idx];
        const swap = this.items[smallest];
        if (!cur || !swap) break;
        this.items[idx] = swap;
        this.items[smallest] = cur;
        idx = smallest;
      }
    }
    return top;
  }
}

/**
 * Aligns every row's bars onto shared lanes (one lane per place).
 * Lane order respects every row's own order whenever they agree (topological sort with deterministic tie-breaking);
 * waiting between bars is removed, lane width is the longest bar in it, and overlapping/zero-length bars never cover each other.
 */
export function alignCompareRows(rows: readonly CompareRow[]): CompareAlignment {
  const nodes: LaneNode[] = [];
  const nodeByKey = new Map<string, LaneNode>();
  const edgeSeen = new Set<number>();

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;
    let prevId = -1;
    let barOrder = 0;
    for (const b of row.bars) {
      if (b.place === null) continue;
      const key = placeKey(b.place);
      let node = nodeByKey.get(key);
      if (node === undefined) {
        node = {
          id: nodes.length,
          key,
          place: b.place,
          firstRow: r,
          firstBar: barOrder,
          widthMs: b.durationMs,
          inDegree: 0,
          next: [],
        };
        nodes.push(node);
        nodeByKey.set(key, node);
      } else if (b.durationMs > node.widthMs) {
        node.widthMs = b.durationMs;
      }
      if (prevId !== -1 && prevId !== node.id) {
        const prevNode = nodes[prevId];
        // Pack (prevId, node.id) into a safe integer key (supports up to 67M lanes).
        const edgeKey = prevId * 0x1_0000_0000 + node.id;
        if (prevNode && !edgeSeen.has(edgeKey)) {
          edgeSeen.add(edgeKey);
          prevNode.next.push(node.id);
          node.inDegree += 1;
        }
      }
      prevId = node.id;
      barOrder += 1;
    }
  }

  const totalLanes = nodes.length;
  if (totalLanes === 0) {
    return {
      lanes: [],
      totalWidthMs: 0,
      rows: rows.map(r => ({ visitId: r.visitId, bars: [], subLaneCount: 0 })),
    };
  }

  const emitted = new Uint8Array(totalLanes);
  const ready = new NodeHeap();
  for (const node of nodes) {
    if (node.inDegree === 0) ready.push(node);
  }

  const ordered: LaneNode[] = [];
  while (ordered.length < totalLanes) {
    let nextNode = ready.pop();
    if (nextNode === undefined) {
      // Rows disagree on order (cycle): break deterministically by lowest remaining inDegree, then first appearance.
      let best: LaneNode | undefined;
      for (const candidate of nodes) {
        if (emitted[candidate.id]) continue;
        if (
          best === undefined ||
          candidate.inDegree < best.inDegree ||
          (candidate.inDegree === best.inDegree && compareNodes(candidate, best) < 0)
        ) {
          best = candidate;
        }
      }
      if (!best) break;
      nextNode = best;
    }
    if (emitted[nextNode.id]) continue;
    emitted[nextNode.id] = 1;
    ordered.push(nextNode);
    for (const targetId of nextNode.next) {
      if (emitted[targetId]) continue;
      const target = nodes[targetId];
      if (!target) continue;
      target.inDegree -= 1;
      if (target.inDegree === 0) ready.push(target);
    }
  }

  const lanes: CompareAlignedLane[] = [];
  const laneIndexByKey = new Map<string, number>();
  let cursorMs = 0;
  for (let i = 0; i < ordered.length; i++) {
    const node = ordered[i];
    if (!node) continue;
    lanes.push({ place: node.place, key: node.key, startMs: cursorMs, widthMs: node.widthMs });
    laneIndexByKey.set(node.key, i);
    cursorMs += node.widthMs;
  }

  const alignedRows: CompareAlignedRow[] = rows.map(row => {
    const placed: {
      barId: string;
      place: ComparePlace;
      laneIndex: number;
      startMs: number;
      endMs: number;
      durationMs: number;
    }[] = [];
    for (const b of row.bars) {
      if (b.place === null) continue;
      const laneIndex = laneIndexByKey.get(placeKey(b.place));
      if (laneIndex === undefined) continue;
      const lane = lanes[laneIndex];
      if (!lane) continue;
      placed.push({
        barId: b.id,
        place: b.place,
        laneIndex,
        startMs: lane.startMs,
        endMs: lane.startMs + b.durationMs,
        durationMs: b.durationMs,
      });
    }
    placed.sort((a, b) => a.laneIndex - b.laneIndex);

    const laneEnds: number[] = [];
    const laneStarts: number[] = [];
    const bars: CompareAlignedBar[] = placed.map(item => {
      let subLane = -1;
      for (let l = 0; l < laneEnds.length; l++) {
        const prevEnd = laneEnds[l] ?? -Infinity;
        const prevStart = laneStarts[l] ?? -Infinity;
        if (prevEnd < item.startMs || (prevEnd === item.startMs && (item.endMs > item.startMs || prevStart < item.startMs))) {
          subLane = l;
          break;
        }
      }
      if (subLane === -1) {
        subLane = laneEnds.length;
        laneEnds.push(item.endMs);
        laneStarts.push(item.startMs);
      } else {
        laneEnds[subLane] = item.endMs;
        laneStarts[subLane] = item.startMs;
      }
      return { ...item, subLane };
    });

    return {
      visitId: row.visitId,
      bars,
      subLaneCount: laneEnds.length,
    };
  });

  return {
    lanes,
    totalWidthMs: cursorMs,
    rows: alignedRows,
  };
}
