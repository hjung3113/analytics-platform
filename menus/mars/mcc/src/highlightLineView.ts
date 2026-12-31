import type { TimelinePlacement } from '@ap/components';
import {
  highlightUsesWaferData, waferTargetId,
  type HighlightLineSummary, type HighlightMatch, type HighlightMatchedBar, type HighlightTarget,
} from './barHighlight';
import type { HighlightLine } from './highlightList';
import type { MccSummary } from './summary';
import type { MccChunkPart } from './timelineLayers';
import type { MccWaferVisits } from './waferLinks';
import type { WaferLinkState } from './waferRows';

export type HighlightLineStatus = 'reading' | 'refused' | 'failed' | 'partial' | 'complete';

export type HighlightLineView = {
  readonly id: string;
  readonly line: HighlightLine;
  readonly field: HighlightTarget['field'];
  /** Current display name without field prefix, or null when not readable (refused). */
  readonly name: string | null;
  /** Full display label (`${field} ${name}`), or null when not readable (refused). */
  readonly label: string | null;
  readonly status: HighlightLineStatus;
  readonly match: HighlightMatch;
  readonly matches: readonly HighlightMatchedBar[];
  readonly count: number;
  /** 1-based position in `matches` of the bar the walk stands on, or null when that is no bar of this line. */
  readonly position: number | null;
  readonly previousBarId: string | undefined;
  readonly nextBarId: string | undefined;
  readonly detail?: string;
  readonly summary?: HighlightLineSummary;
};

export type HighlightLineProjectionData = {
  readonly chunkKeys: readonly string[];
  readonly modules: ReadonlyMap<string, MccSummary['modules'][number]>;
  readonly parts: ReadonlyMap<string, MccChunkPart> | undefined;
  readonly barsFailed: boolean;
  readonly visits: MccWaferVisits | null;
  readonly visitsStatus: 'loading' | 'ready' | 'visits-failed' | 'denied';
  readonly waferDenied: boolean;
  readonly waferChunks: ReadonlyMap<string, WaferLinkState>;
  readonly waferLinkStatuses?: ReadonlyMap<string, 'waiting' | 'reading' | 'ready' | 'failed'>;
  readonly waferLost: readonly string[];
  readonly waferNeedsSummary: boolean;
  readonly placements: ReadonlyMap<string, TimelinePlacement>;
  /** The bar the line's walk stands on: the chosen bar, or the bar whose menu added the line. */
  readonly selectedBarId: string | null;
  readonly chosenStart: number | undefined;
  readonly waferDetailByValue?: ReadonlyMap<string, string>;
};

const EMPTY_MATCHES: readonly HighlightMatchedBar[] = [];
const EMPTY_MATCH: HighlightMatch = { byChunk: new Map(), bars: EMPTY_MATCHES };

/** Resolves a target's current name from authorized summary/visits by stable ID; keeps the stored name when naming data is absent or the target is missing from a present answer, and returns null when refused. */
export function resolveHighlightTargetName(
  target: HighlightTarget,
  modules: ReadonlyMap<string, MccSummary['modules'][number]>,
  visits: MccWaferVisits | null,
  waferDenied: boolean,
): string | null {
  if (highlightUsesWaferData(target.field) && waferDenied) return null;
  if (target.field === 'Module') {
    return modules.get(target.value)?.name ?? target.name;
  }
  if (target.field === 'Motion') {
    return target.value;
  }
  if (target.field === 'Lot') {
    if (visits) {
      const visit = visits.visits.find(v => v.lotId === target.value);
      if (visit?.lotId) return visit.lotId;
    }
    return target.name;
  }
  if (visits) {
    const visit = visits.visits.find(v => waferTargetId(v) === target.value);
    if (visit?.waferName != null) return visit.waferName;
  }
  return target.name;
}

/**
 * Pure projection of one highlight line for every surface (window row, chart summary line,
 * legend/paint label, covered text, spoken text, and both pairs of step buttons).
 */
export function projectHighlightLine(
  line: HighlightLine,
  match: HighlightMatch | undefined,
  data: HighlightLineProjectionData,
  summary?: HighlightLineSummary,
): HighlightLineView {
  const { field, value } = line.target;
  const usesWafer = highlightUsesWaferData(field);
  const refused = usesWafer && data.waferDenied;

  if (refused) {
    return {
      id: line.id,
      line,
      field,
      name: null,
      label: null,
      status: 'refused',
      match: EMPTY_MATCH,
      matches: EMPTY_MATCHES,
      count: 0,
      position: null,
      previousBarId: undefined,
      nextBarId: undefined,
    };
  }

  const name = resolveHighlightTargetName(line.target, data.modules, data.visits, data.waferDenied);
  const label = name === null ? null : `${field} ${name}`;

  let barPending = false;
  let barFailed = data.barsFailed;
  let barReadyCount = 0;
  let linkPending = false;
  let linkFailed = false;
  let linkMissing = false;
  let linkReadyCount = 0;

  if (usesWafer) {
    if (data.visitsStatus === 'visits-failed' || data.waferLost.length > 0 || data.waferNeedsSummary) {
      linkFailed = true;
    }
    if (data.visitsStatus === 'loading') {
      if (line.off) linkMissing = true;
      else linkPending = true;
    }
  }

  for (const key of data.chunkKeys) {
    const barStatus = data.parts?.get(key)?.status;
    if (barStatus === 'ready') {
      barReadyCount++;
      if (usesWafer) {
        const waferChunk = data.waferChunks.get(key);
        const rawLinkStatus = data.waferLinkStatuses?.get(key);
        if (waferChunk?.status === 'ready') {
          linkReadyCount++;
        } else if (
          waferChunk?.status === 'links-failed'
          || waferChunk?.status === 'visits-failed'
          || waferChunk?.status === 'missing-visit'
          || rawLinkStatus === 'failed'
        ) {
          linkFailed = true;
        } else if (!line.off) {
          // On-line awaits links for ready bar chunks unless visits already failed.
          if (data.visitsStatus !== 'visits-failed') linkPending = true;
        } else {
          // Completeness is a fact about the data: an off line with unread chunks is partial, never reading.
          linkMissing = true;
        }
      }
    } else if (barStatus === 'failed') {
      barFailed = true;
    } else {
      barPending = true;
    }
  }

  const hasReading = barPending || linkPending;
  const hasFailure = barFailed || linkFailed;
  const hasSomeReady = usesWafer ? linkReadyCount > 0 : barReadyCount > 0;

  let status: HighlightLineStatus;
  if (hasReading) {
    status = 'reading';
  } else if (hasFailure) {
    status = hasSomeReady ? 'partial' : 'failed';
  } else if (linkMissing) {
    status = 'partial';
  } else {
    status = 'complete';
  }

  const resolvedMatch = match ?? EMPTY_MATCH;
  const matches = resolvedMatch.bars;
  const count = matches.length;
  const isPlaced = (bar: HighlightMatchedBar) => bar.chunks.some(key => data.placements.has(key));

  const activeIndex = data.selectedBarId ? matches.findIndex(bar => bar.id === data.selectedBarId) : -1;
  const position = activeIndex >= 0 ? activeIndex + 1 : null;

  let previousBarId: string | undefined;
  let nextBarId: string | undefined;

  if (count > 0) {
    if (activeIndex >= 0) {
      for (let i = activeIndex - 1; i >= 0; i--) {
        const bar = matches[i];
        if (bar && isPlaced(bar)) { previousBarId = bar.id; break; }
      }
      for (let i = activeIndex + 1; i < count; i++) {
        const bar = matches[i];
        if (bar && isPlaced(bar)) { nextBarId = bar.id; break; }
      }
    } else if (data.chosenStart !== undefined) {
      for (let i = count - 1; i >= 0; i--) {
        const bar = matches[i];
        if (bar && bar.start < data.chosenStart && isPlaced(bar)) { previousBarId = bar.id; break; }
      }
      for (let i = 0; i < count; i++) {
        const bar = matches[i];
        if (bar && bar.start > data.chosenStart && isPlaced(bar)) { nextBarId = bar.id; break; }
      }
    } else {
      nextBarId = matches.find(isPlaced)?.id;
    }
  }

  return {
    id: line.id,
    line,
    field,
    name,
    label,
    status,
    match: resolvedMatch,
    matches,
    count,
    position,
    previousBarId,
    nextBarId,
    detail: field === 'wafer' ? data.waferDetailByValue?.get(value) : undefined,
    summary,
  };
}
