import type { TimelinePlacement } from '@ap/components';
import {
  highlightUsesWaferData, visitsOfTarget,
  type HighlightLineSummary, type HighlightMatch, type HighlightMatchedBar, type HighlightTarget,
} from './barHighlight';
import type { HighlightLine } from './highlightList';
import type { MccSummary } from './summary';
import type { MccChunkPart } from './timelineLayers';
import type { MccWaferVisits } from './waferLinks';
import type { WaferLinkState } from './waferRows';

export type HighlightLineStatus = 'reading' | 'refused' | 'failed' | 'partial' | 'complete';

export type HighlightLineContent = {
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
  readonly detail?: string;
};

export type HighlightLineView = HighlightLineContent & {
  /** 1-based position in `matches` of the bar the walk stands on, or null when that is no bar of this line. */
  readonly position: number | null;
  readonly previousBarId: string | undefined;
  readonly nextBarId: string | undefined;
  readonly summary?: HighlightLineSummary;
};

export type BarLineProjectionData = {
  readonly chunkKeys: readonly string[];
  readonly modules: ReadonlyMap<string, MccSummary['modules'][number]>;
  readonly parts: ReadonlyMap<string, MccChunkPart> | undefined;
  readonly barsFailed: boolean;
};

export type WaferLineProjectionData = {
  readonly visits: MccWaferVisits | null;
  readonly visitsStatus: 'loading' | 'ready' | 'visits-failed' | 'denied';
  readonly waferDenied: boolean;
  readonly waferChunks: ReadonlyMap<string, WaferLinkState>;
  readonly waferLinkStatuses?: ReadonlyMap<string, 'waiting' | 'reading' | 'ready' | 'failed'>;
  readonly waferLost: readonly string[];
  readonly waferNeedsSummary: boolean;
  readonly waferDetailByValue?: ReadonlyMap<string, string>;
  readonly unknownWaferLabel: string;
};

export type WaferReadState = {
  readonly denied: boolean;
  readonly visits: 'ok' | 'failed' | 'too-large';
  /** Some links failed and may answer differently, some are over the size limit, some belong to a changed version. */
  readonly linksFailed: boolean;
  readonly linksTooLarge: boolean;
  readonly linksChanged: boolean;
};

/** Every shared cause of the wafer reads, in the one order in which it is said, whatever shows it. */
export const WAFER_CAUSES = ['waferDenied', 'waferVisitsFailed', 'waferLinksFailed', 'waferVisitsTooLarge', 'waferLinksTooLarge', 'changedChunk'] as const;

export type WaferProblem = {
  readonly kind: 'denied' | 'failed' | 'too-large' | 'changed';
  /** The reads it is about, by the message that names each. */
  readonly names: readonly (typeof WAFER_CAUSES)[number][];
};

/**
 * What went wrong with the wafer reads, one entry for each thing a person can do about it, so that no cause loses its words to another and
 * each action stands beside its reason. A refusal stands alone: nothing else can be asked before it.
 */
export function waferProblems({ denied, visits, linksFailed, linksTooLarge, linksChanged }: WaferReadState): readonly WaferProblem[] {
  if (denied) return [{ kind: 'denied', names: ['waferDenied'] }];
  const all: readonly WaferProblem[] = [
    { kind: 'failed', names: [...(visits === 'failed' ? ['waferVisitsFailed'] as const : []), ...(linksFailed ? ['waferLinksFailed'] as const : [])] },
    { kind: 'too-large', names: [...(visits === 'too-large' ? ['waferVisitsTooLarge'] as const : []), ...(linksTooLarge ? ['waferLinksTooLarge'] as const : [])] },
    { kind: 'changed', names: linksChanged ? ['changedChunk'] : [] },
  ];
  return all.filter(({ names }) => names.length > 0);
}

export type HighlightLineWalkData = {
  readonly placements: ReadonlyMap<string, TimelinePlacement>;
  /** The bar the line's walk stands on: the chosen bar, or the bar whose menu added the line. */
  readonly selectedBarId: string | null;
  readonly chosenStart: number | undefined;
};


const EMPTY_MATCHES: readonly HighlightMatchedBar[] = [];
const EMPTY_MATCH: HighlightMatch = { byChunk: new Map(), bars: EMPTY_MATCHES };

/** Resolves a target's current name from authorized summary/visits by stable ID; returns null when visits has no answer (loading, failed, too_large, or denied) or when a present visit has an unknown wafer name, and keeps the stored name only when a target is absent from a present answer. */
export function resolveHighlightTargetName(
  target: HighlightTarget,
  modules: ReadonlyMap<string, MccSummary['modules'][number]>,
  visits: MccWaferVisits | null,
  waferDenied: boolean,
): string | null {
  if (target.field === 'Module') {
    return modules.get(target.value)?.name ?? target.name;
  }
  if (target.field === 'Motion') {
    return target.value;
  }
  if (waferDenied || visits === null) return null;
  const visit = visits.visits[visitsOfTarget(visits, target)[0] ?? -1];
  if (!visit) return target.name;
  return target.field === 'Lot' ? visit.lotId : visit.waferName;
}

/**
 * First part of the line projection: what a line is (name, label, status, match, count).
 * Paint and legend read this part only; it does not depend on the chosen bar, starts or placements.
 * A Module/Motion line reads only `barData` and ignores `waferData`.
 */
export function projectHighlightLineContent(
  line: HighlightLine,
  match: HighlightMatch | undefined,
  barData: BarLineProjectionData,
  waferData?: WaferLineProjectionData,
): HighlightLineContent {
  const { field, value } = line.target;
  const usesWafer = highlightUsesWaferData(field);
  const waferDenied = usesWafer && Boolean(waferData?.waferDenied);

  if (waferDenied) {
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
    };
  }

  const visitsAnswer = usesWafer ? (waferData?.visits ?? null) : null;
  const name = resolveHighlightTargetName(
    line.target,
    barData.modules,
    visitsAnswer,
    waferDenied,
  );
  const label = usesWafer && visitsAnswer === null
    ? null
    : name === null
      ? (waferData?.unknownWaferLabel ?? null)
      : `${field} ${name}`;

  let barPending = false;
  let barMissing = false;
  let barFailed = barData.barsFailed;
  let barReadyCount = 0;
  let linkPending = false;
  let linkFailed = false;
  let linkMissing = false;
  let linkReadyCount = 0;

  if (usesWafer && waferData) {
    if (waferData.visitsStatus === 'visits-failed' || waferData.waferLost.length > 0 || waferData.waferNeedsSummary) {
      linkFailed = true;
    }
    if (waferData.visitsStatus === 'loading') {
      if (line.off) linkMissing = true;
      else linkPending = true;
    }
  }

  for (const key of barData.chunkKeys) {
    const barStatus = barData.parts?.get(key)?.status;
    if (barStatus === 'ready') {
      barReadyCount++;
      if (usesWafer && waferData) {
        const waferChunk = waferData.waferChunks.get(key);
        const rawLinkStatus = waferData.waferLinkStatuses?.get(key);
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
          if (waferData.visitsStatus !== 'visits-failed') linkPending = true;
        } else {
          linkMissing = true;
        }
      }
    } else if (barStatus === 'failed') {
      barFailed = true;
    } else if (line.off) {
      // An off line is never reading, even while base bar windows are pending.
      barMissing = true;
    } else {
      barPending = true;
    }
  }

  const hasReading = !line.off && (barPending || linkPending);
  const hasFailure = barFailed || linkFailed;
  const hasMissing = barMissing || linkMissing;
  const hasSomeReady = usesWafer ? linkReadyCount > 0 : barReadyCount > 0;

  let status: HighlightLineStatus;
  if (hasReading) {
    status = 'reading';
  } else if (hasFailure) {
    status = hasSomeReady ? 'partial' : 'failed';
  } else if (hasMissing) {
    status = 'partial';
  } else {
    status = 'complete';
  }

  const resolvedMatch = match ?? EMPTY_MATCH;
  const matches = resolvedMatch.bars;

  return {
    id: line.id,
    line,
    field,
    name,
    label,
    status,
    match: resolvedMatch,
    matches,
    count: matches.length,
    detail: field === 'wafer' ? waferData?.waferDetailByValue?.get(value) : undefined,
  };
}

/**
 * Second part of the line projection: extends `HighlightLineContent` with the walk
 * (1-based position, previous and next placed bars, and paint summary).
 */
export function projectHighlightLineWalk(
  content: HighlightLineContent,
  walk: HighlightLineWalkData,
  summary?: HighlightLineSummary,
): HighlightLineView {
  if (content.status === 'refused') {
    return {
      ...content,
      position: null,
      previousBarId: undefined,
      nextBarId: undefined,
      summary,
    };
  }

  const { matches, count } = content;
  const isPlaced = (bar: HighlightMatchedBar) => bar.chunks.some(key => walk.placements.has(key));

  const activeIndex = walk.selectedBarId ? matches.findIndex(bar => bar.id === walk.selectedBarId) : -1;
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
    } else if (walk.chosenStart !== undefined) {
      for (let i = count - 1; i >= 0; i--) {
        const bar = matches[i];
        if (bar && bar.start < walk.chosenStart && isPlaced(bar)) { previousBarId = bar.id; break; }
      }
      for (let i = 0; i < count; i++) {
        const bar = matches[i];
        if (bar && bar.start > walk.chosenStart && isPlaced(bar)) { nextBarId = bar.id; break; }
      }
    } else {
      nextBarId = matches.find(isPlaced)?.id;
    }
  }

  return {
    ...content,
    position,
    previousBarId,
    nextBarId,
    summary,
  };
}
