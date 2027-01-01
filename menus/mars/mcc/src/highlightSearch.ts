import type { FloatingArea, FloatingGeometry, FloatingSize } from '@ap/components';
import { waferTargetId, type HighlightTarget } from './barHighlight';
import type { MccWaferVisitRow } from './endpoints';
import type { MccSummary } from './summary';
import type { MccWaferVisits } from './waferLinks';

export type HighlightCandidate = {
  readonly target: HighlightTarget;
  readonly detail?: string;
  readonly shortDetail?: string;
  /** Non-shrinking disambiguator shown when another wafer shares the same name and shortDetail. */
  readonly disambiguator?: string;
  readonly searchName: string;
  readonly searchFull: string;
  readonly searchDetail: string;
};

export const HIGHLIGHT_KINDS = ['Module', 'Motion', 'Lot', 'wafer'] as const;
export type HighlightKind = (typeof HIGHLIGHT_KINDS)[number];

export const HIGHLIGHT_WINDOW_MIN: FloatingSize = { width: 288, height: 224 };
export const HIGHLIGHT_WINDOW_DEFAULT: FloatingSize = { width: 352, height: 336 };

export function buildHighlightCandidates(
  summary: MccSummary,
  visits: MccWaferVisits | null,
  waferDenied: boolean,
  formatWaferDetail: (visit: MccWaferVisitRow) => string,
  formatWaferShortDetail?: (visit: MccWaferVisitRow) => string,
): readonly HighlightCandidate[] {
  const candidates: HighlightCandidate[] = [];

  if (!waferDenied && visits) {
    const seenWafers = new Set<string>();
    const seenLots = new Set<string>();
    const byEntry = [...visits.visits].sort((a, b) => a.enteredAt === null ? Number(b.enteredAt !== null) : b.enteredAt === null ? -1 : a.enteredAt - b.enteredAt);
    const waferEntries: { visit: MccWaferVisitRow; target: HighlightTarget; detail: string; shortDetail: string }[] = [];
    for (const visit of byEntry) {
      if (visit.lotId !== null && !seenLots.has(visit.lotId)) {
        seenLots.add(visit.lotId);
        const target: HighlightTarget = { field: 'Lot', value: visit.lotId, name: visit.lotId };
        candidates.push({
          target,
          searchName: visit.lotId.toLowerCase(),
          searchFull: `lot ${visit.lotId}`.toLowerCase(),
          searchDetail: '',
        });
      }
      if (visit.waferName !== null) {
        const value = waferTargetId(visit);
        if (!seenWafers.has(value)) {
          seenWafers.add(value);
          const detail = formatWaferDetail(visit);
          const shortDetail = formatWaferShortDetail ? formatWaferShortDetail(visit) : detail;
          const target: HighlightTarget = { field: 'wafer', value, name: visit.waferName };
          waferEntries.push({ visit, target, detail, shortDetail });
        }
      }
    }
    // Disambiguate wafers sharing the same name and shortDetail (e.g. same minute or both unknown)
    // by falling back to the full detail (with seconds) or visitId.
    const byNameAndShort = new Map<string, number>();
    for (const entry of waferEntries) {
      const k = `${entry.target.name}\0${entry.shortDetail}`;
      byNameAndShort.set(k, (byNameAndShort.get(k) ?? 0) + 1);
    }
    const byNameAndDetail = new Map<string, number>();
    for (const entry of waferEntries) {
      const k = `${entry.target.name}\0${entry.detail}`;
      byNameAndDetail.set(k, (byNameAndDetail.get(k) ?? 0) + 1);
    }
    for (const entry of waferEntries) {
      let detail = entry.detail;
      const shortDetail = entry.shortDetail;
      let disambiguator: string | undefined;
      if ((byNameAndShort.get(`${entry.target.name}\0${shortDetail}`) ?? 0) > 1) {
        if ((byNameAndDetail.get(`${entry.target.name}\0${entry.detail}`) ?? 0) > 1) {
          disambiguator = entry.visit.visitId;
          detail = `${entry.detail} · ${entry.visit.visitId}`;
        } else {
          // Differs in full entry timestamp (e.g. seconds); keep it as a non-shrinking disambiguator.
          disambiguator = entry.detail;
        }
      }
      candidates.push({
        target: entry.target,
        detail,
        shortDetail: disambiguator === entry.detail ? undefined : shortDetail,
        disambiguator,
        searchName: entry.target.name.toLowerCase(),
        searchFull: `wafer ${entry.target.name}`.toLowerCase(),
        searchDetail: detail.toLowerCase(),
      });
    }
  }

  for (const mod of summary.modules) {
    const target: HighlightTarget = { field: 'Module', value: mod.id, name: mod.name };
    candidates.push({
      target,
      searchName: mod.name.toLowerCase(),
      searchFull: `module ${mod.name}`.toLowerCase(),
      searchDetail: '',
    });
  }

  const seenMotions = new Set<string>();
  for (const kind of summary.kinds) {
    if (!kind || seenMotions.has(kind.motion)) continue;
    seenMotions.add(kind.motion);
    const target: HighlightTarget = { field: 'Motion', value: kind.motion, name: kind.motion };
    candidates.push({
      target,
      searchName: kind.motion.toLowerCase(),
      searchFull: `motion ${kind.motion}`.toLowerCase(),
      searchDetail: '',
    });
  }

  return candidates;
}

export function buildExactHighlightIndex(
  candidates: readonly HighlightCandidate[],
): ReadonlyMap<string, readonly HighlightCandidate[]> {
  const index = new Map<string, HighlightCandidate[]>();
  const push = (key: string, candidate: HighlightCandidate) => {
    let bucket = index.get(key);
    if (!bucket) {
      bucket = [];
      index.set(key, bucket);
    }
    bucket.push(candidate);
  };
  for (const candidate of candidates) {
    push(candidate.searchName, candidate);
    if (candidate.searchFull !== candidate.searchName) {
      push(candidate.searchFull, candidate);
    }
  }
  return index;
}

export function findHighlightCandidatesInIndex(
  index: ReadonlyMap<string, readonly HighlightCandidate[]>,
  rawName: string,
): readonly HighlightCandidate[] {
  const query = rawName.trim().toLowerCase();
  if (!query) return [];
  return index.get(query) ?? [];
}

export function findHighlightCandidates(
  candidates: readonly HighlightCandidate[],
  rawName: string,
): readonly HighlightCandidate[] {
  const query = rawName.trim().toLowerCase();
  if (!query) return [];
  return candidates.filter(c => c.searchName === query || c.searchFull === query);
}

export function suggestHighlightCandidates(
  candidates: readonly HighlightCandidate[],
  rawQuery: string,
  limit = 40,
): { list: readonly HighlightCandidate[]; count: number } {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return { list: candidates.slice(0, limit), count: candidates.length };

  const exact: HighlightCandidate[] = [];
  const prefix: HighlightCandidate[] = [];
  const other: HighlightCandidate[] = [];
  for (const candidate of candidates) {
    if (candidate.searchName === query || candidate.searchFull === query) {
      exact.push(candidate);
    } else if (candidate.searchName.startsWith(query) || candidate.searchFull.startsWith(query)) {
      prefix.push(candidate);
    } else if (
      candidate.searchName.includes(query)
      || candidate.searchFull.includes(query)
      || candidate.searchDetail.includes(query)
    ) {
      other.push(candidate);
    }
  }
  const all = [...exact, ...prefix, ...other];
  return { list: all.slice(0, limit), count: all.length };
}

export type HighlightBarRect = {
  readonly x: number;
  readonly to: number;
  readonly y: number;
  readonly bottom: number;
  readonly chosen: boolean;
};

/** Picks one of four plot corners covering the fewest highlighted bars and avoiding the chosen bar. */
export function chooseHighlightWindowGeometry(
  area: FloatingArea,
  plot: { left: number; top: number; width: number; height: number },
  highlightedBars: readonly HighlightBarRect[],
): FloatingGeometry {
  const inset = 4;
  const availW = Math.max(HIGHLIGHT_WINDOW_MIN.width, plot.width - inset * 2);
  const availH = Math.max(HIGHLIGHT_WINDOW_MIN.height, plot.height - inset * 2);
  const width = Math.min(HIGHLIGHT_WINDOW_DEFAULT.width, availW, Math.max(HIGHLIGHT_WINDOW_MIN.width, area.width));
  const height = Math.min(HIGHLIGHT_WINDOW_DEFAULT.height, availH, Math.max(HIGHLIGHT_WINDOW_MIN.height, area.height));

  const minX = Math.max(0, Math.min(area.width - width, plot.left + inset));
  const maxX = Math.max(minX, Math.min(area.width - width, plot.left + plot.width - width - inset));
  const minY = Math.max(0, Math.min(area.height - height, plot.top + inset));
  const maxY = Math.max(minY, Math.min(area.height - height, plot.top + plot.height - height - inset));

  const firstCorner: FloatingGeometry = { x: minX, y: minY, width, height };
  const corners: readonly FloatingGeometry[] = [
    firstCorner,
    { x: maxX, y: minY, width, height },
    { x: minX, y: maxY, width, height },
    { x: maxX, y: maxY, width, height },
  ];

  let best = firstCorner;
  let bestScore = Infinity;
  for (const corner of corners) {
    let score = 0;
    for (const bar of highlightedBars) {
      if (bar.to > corner.x && bar.x < corner.x + corner.width && bar.bottom > corner.y && bar.y < corner.y + corner.height) {
        score += bar.chosen ? 1_000_000 : 1;
      }
    }
    if (score < bestScore) {
      bestScore = score;
      best = corner;
    }
  }
  return best;
}
