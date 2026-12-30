import { orderWaferRoute } from '../endpoints';

export type CompareTimeState = 'known' | 'outside' | 'unknown';
type Span = { readonly from: number; readonly to: number };
type Route = { readonly fromId: string | null; readonly toId: string | null };
export type CompareBarInput = Route & {
  readonly id: string; readonly start: number; readonly end: number;
  readonly moduleId: string; readonly motion: string;
};
export type CompareNotKnownInterval = Span & { readonly moduleId: string | null } & (
  | { readonly kind: 'gap' | 'unknown' }
  | (Route & { readonly kind: 'unlinked'; readonly motion: string })
);
export type CompareWaferInput = {
  readonly visitId: string; readonly lotId: string | null;
  readonly enteredAt: number | null; readonly enteredState: CompareTimeState;
  readonly leftAt: number | null; readonly leftState: CompareTimeState;
  readonly bars: readonly CompareBarInput[]; readonly holes: readonly Span[];
};
export type ComparePlace = {
  readonly moduleType: string; readonly visit: number;
  readonly motion: string; readonly occurrence: number;
};
type CompareBar = CompareBarInput & {
  readonly durationMs: number; readonly elapsedStartMs: number; readonly elapsedEndMs: number;
  readonly place: ComparePlace | null;
};
type Stay = {
  moduleId: string; from: number; to: number; complete: boolean; bars: CompareBarInput[];
  departedAt?: number;
  move?: { bar: CompareBarInput; source: Stay; destination: Stay };
};
type CountedStay = {
  readonly moduleId: string; readonly moduleType: string; readonly visit: number;
  readonly from: number; readonly to: number; readonly complete: boolean;
  readonly transfer: boolean;
  readonly hidden: ReadonlyMap<string, number>;
};
export type CompareRow = {
  readonly input: CompareWaferInput; readonly originMs: number | null; readonly endMs: number | null;
  readonly originIsEntry: boolean; readonly elapsedMs: number; readonly totalMs: number | null;
  readonly whole: boolean; readonly bars: readonly CompareBar[]; readonly stays: readonly CountedStay[];
  readonly hiddenMotions: ReadonlySet<string> | 'all'; readonly barByPlace: ReadonlyMap<string, CompareBar>;
  readonly gaps: readonly Span[];
  readonly interpretations?: readonly PlaceEvidence[];
};

export const compareCodeUnits = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const placeKey = (p: ComparePlace) => `${p.moduleType}\0${p.visit}\0${p.motion}\0${p.occurrence}`;
const intersects = (row: CompareNotKnownInterval, from: number, to: number) =>
  row.from === row.to ? from <= row.from && row.from <= to : row.from < to && row.to > from;
const newStay = (moduleId: string, from: number, to = from): Stay =>
  ({ moduleId, from, to, complete: false, bars: [] });

function splitStays(bars: readonly CompareBarInput[], from: number, to: number, knownExit: boolean) {
  const first = bars[0];
  if (!first) return { stays: [], brokenAt: Infinity };
  let current = newStay(first.toId === null ? first.moduleId : first.fromId ?? first.moduleId, from);
  const stays = [current];
  let source = current;
  let robot = current;
  let lastMove: CompareBarInput | undefined;
  for (const bar of bars) {
    let stay = current;
    if (bar.fromId !== null && bar.toId !== null) {
      if (lastMove && lastMove.moduleId === bar.moduleId && lastMove.fromId === bar.fromId &&
          lastMove.toId === bar.toId && !current.bars.length) {
        stay = robot;
        current.from = Math.max(current.from, lastMove.end, bar.end);
      } else {
        if (bar.fromId !== current.moduleId || bar.start < (lastMove?.end ?? -Infinity)) {
          return { stays, brokenAt: bar.start };
        }
        current.to = Math.max(current.to, bar.start);
        current.complete = true;
        current.departedAt = bar.start;
        source = current;
        stay = robot = newStay(bar.moduleId, bar.start, bar.end);
        robot.complete = true;
        current = newStay(bar.toId, bar.end);
        robot.move = { bar, source, destination: current };
        stays.push(robot, current);
      }
      lastMove = bar.end < (lastMove?.end ?? -Infinity) ? lastMove : bar;
    } else if (bar.moduleId !== current.moduleId) {
      if (!lastMove || bar.start > lastMove.end) return { stays, brokenAt: bar.start };
      if (bar.moduleId === robot.moduleId) stay = robot;
      else if (bar.moduleId === source.moduleId) stay = source;
      else return { stays, brokenAt: bar.start };
    }
    stay.bars.push(bar);
    stay.from = Math.min(stay.from, bar.start);
    stay.to = Math.max(stay.to, bar.end);
  }
  current.to = Math.max(current.to, to);
  current.complete = knownExit;
  return { stays, brokenAt: Infinity };
}

/** The intervals where a missing fact can concern this wafer, and what those facts make uncertain. */
function waferUncertainty(draft: readonly Stay[], brokenAt: number, uncertain: readonly CompareNotKnownInterval[], visible: Span) {
  const terminal = draft.at(-1);
  const hiddenMotions = new Set<string>();
  const gaps: Span[] = [];
  let allHidden = false;
  let cutoff = brokenAt;
  const mark = (row: CompareNotKnownInterval, from: number, to: number) => {
    const start = Math.max(row.from, from, visible.from), end = Math.min(row.to, to, visible.to);
    if (start < end) gaps.push({ from: start, to: end });
  };

  const stayed = draft.map(stay => {
    const hidden = new Map<string, number>();
    let back = -Infinity;
    const departures: CompareNotKnownInterval[] = [];
    const stayEnd = stay.departedAt ?? (stay.complete ? stay.to : brokenAt);
    const move = stay.move;
    for (const row of uncertain) {
      if (row.kind === 'unlinked') {
        const onModule = row.moduleId === null || row.moduleId === stay.moduleId;
        const leaving = row.fromId === stay.moduleId && row.toId !== null && row.toId !== row.fromId;
        const arriving = row.toId === stay.moduleId && row.fromId !== null && row.fromId !== row.toId;
        if (!onModule && !leaving && !arriving) continue;
        const sameMove = move && onModule && row.fromId === move.bar.fromId && row.toId === move.bar.toId;
        const from = sameMove ? move.source.from : stay.from;
        const to = sameMove ? Math.max(stayEnd, move.destination.bars[0]?.start ??
          move.destination.departedAt ?? (move.destination.complete ? move.destination.to : brokenAt)) : stayEnd;
        if (!intersects(row, from, to)) continue;
        mark(row, from, to);
        hiddenMotions.add(row.motion);
        if (onModule) hidden.set(row.motion, Math.min(hidden.get(row.motion) ?? Infinity, row.from));
        if (arriving) back = Math.max(back, row.from);
        if (leaving) {
          departures.push(row);
          // A departure after the last confirmed location need not be followed by a return.
          if (stay === terminal && row.from >= (stay.bars.at(-1)?.start ?? stay.from)) cutoff = Math.min(cutoff, row.from);
        }
      } else if ((row.moduleId === null || row.moduleId === stay.moduleId) && intersects(row, stay.from, stayEnd)) {
        mark(row, stay.from, stayEnd);
        cutoff = Math.min(cutoff, Math.max(stay.from, row.from));
        allHidden = true;
      }
    }
    for (const row of departures) {
      if (row.to <= back) cutoff = Math.min(cutoff, Math.max(stay.from, row.from));
    }
    return { stay, stayEnd, hidden };
  });

  // Equipment-wide gaps have no location requirement. After losing the route, neither does any other fact.
  for (const row of uncertain) {
    if (!draft.length || (row.kind !== 'unlinked' && row.moduleId === null)) cutoff = Math.min(cutoff, row.from);
  }
  for (const row of uncertain) {
    if (!intersects(row, cutoff, Infinity)) continue;
    mark(row, cutoff, Infinity);
    if (row.kind === 'unlinked') hiddenMotions.add(row.motion);
    else allHidden = true;
  }
  return { stayed, cutoff, gaps: mergeSpans(gaps), hiddenMotions: allHidden ? 'all' as const : hiddenMotions };
}

function mergeSpans(gaps: Span[]) {
  const merged: { from: number; to: number }[] = [];
  for (const gap of gaps.sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = merged.at(-1);
    if (last && gap.from <= last.to) last.to = Math.max(last.to, gap.to);
    else merged.push(gap);
  }
  return merged;
}

export function buildCompareRow(
  input: CompareWaferInput, notKnown: readonly CompareNotKnownInterval[],
  moduleTypeOf: Readonly<Record<string, string>>,
): CompareRow {
  const { orders, unknownFrom } = orderWaferRoute([...new Map(input.bars.map(bar => [bar.id, bar])).values()]);
  const first = buildOrderedRow(input, orders[0] ?? [], notKnown, moduleTypeOf, unknownFrom);
  // Identical records can fill known occurrences, but no observable fact assigns either ID to one of them.
  const firstByFact = new Map<string, string>();
  const interchangeable = new Set<string>();
  for (const [i, bar] of first.bars.entries()) {
    if (first.bars[i - 1]?.start !== bar.start) {
      firstByFact.clear();
      if (first.bars[i + 1]?.start !== bar.start) continue;
    }
    const fact = JSON.stringify([bar.start, bar.end, bar.moduleId, bar.motion, bar.fromId, bar.toId]);
    const other = firstByFact.get(fact);
    if (other === undefined) firstByFact.set(fact, bar.id);
    else {
      interchangeable.add(other);
      interchangeable.add(bar.id);
    }
  }
  if (orders.length === 1 && !interchangeable.size) return first;

  const interpretations = [first, ...orders.slice(1).map(order => buildOrderedRow(input, order, notKnown, moduleTypeOf))];
  const places = interpretations.map(row => new Map(row.bars.map(bar => [bar.id, bar.place && placeKey(bar.place)])));
  const bars = first.bars.map(bar => {
    if (!bar.place) return bar;
    const key = placeKey(bar.place);
    return !interchangeable.has(bar.id) && places.every(route => route.get(bar.id) === key) ? bar : { ...bar, place: null };
  });
  const sequence = (row: CompareRow) => JSON.stringify(row.stays.filter(stay => !stay.transfer).map(stay => stay.moduleId));
  const initialSequence = sequence(first);
  const hiddenMotions = interpretations.some(row => row.hiddenMotions === 'all') ? 'all' as const :
    new Set(interpretations.flatMap(row => row.hiddenMotions === 'all' ? [] : [...row.hiddenMotions]));
  return { ...first, bars, hiddenMotions,
    whole: interpretations.every(row => row.whole && sequence(row) === initialSequence),
    barByPlace: new Map(bars.flatMap(bar => bar.place ? [[placeKey(bar.place), bar]] : [])),
    gaps: mergeSpans(interpretations.flatMap(row => row.gaps)),
    interpretations: interpretations.map(({ barByPlace, stays, whole }) => ({ barByPlace, stays, whole })),
  };
}

function buildOrderedRow(
  input: CompareWaferInput, bars: readonly CompareBarInput[], notKnown: readonly CompareNotKnownInterval[],
  moduleTypeOf: Readonly<Record<string, string>>, unknownFrom: number | null = null,
): CompareRow {
  const entry = input.enteredState === 'known' ? input.enteredAt : null;
  const exit = input.leftState === 'known' ? input.leftAt : null;
  const originMs = entry ?? bars[0]?.start ?? null;
  const endMs = bars.reduce<number | null>((end, bar) => Math.max(end ?? -Infinity, bar.end), exit);
  const from = Math.min(entry ?? -Infinity, bars[0]?.start ?? Infinity);
  const to = exit === null ? Infinity : endMs ?? exit;
  const uncertain = notKnown.filter(row => row.from <= row.to && intersects(row, from, to));
  for (const hole of input.holes) {
    if (hole.from < hole.to) uncertain.push({ ...hole, kind: 'unknown', moduleId: null });
  }
  if (unknownFrom !== null) uncertain.push({ from: unknownFrom, to: endMs ?? unknownFrom, kind: 'unknown', moduleId: null });
  const confirmed = unknownFrom === null ? bars : bars.filter(bar => bar.start < unknownFrom);
  const { stays: draft, brokenAt } = splitStays(confirmed, from, to, exit !== null && unknownFrom === null);
  const { stayed, cutoff, gaps, hiddenMotions } = waferUncertainty(draft, brokenAt, uncertain, {
    from: Math.min(entry ?? Infinity, bars[0]?.start ?? Infinity), to: endMs ?? -Infinity,
  });

  const visits = new Map<string, number>();
  const places = new Map<string, ComparePlace>();
  const stays: CountedStay[] = [];
  for (const { stay, stayEnd, hidden } of stayed) {
    if (stay.from >= cutoff) continue;
    const moduleType = moduleTypeOf[stay.moduleId] ?? stay.moduleId;
    const visit = (visits.get(moduleType) ?? 0) + 1;
    visits.set(moduleType, visit);
    stays.push({ moduleId: stay.moduleId, from: stay.from, to: stay.to, moduleType, visit,
      complete: stay.complete && stayEnd <= cutoff, transfer: stay.move !== undefined, hidden });
    const occurrences = new Map<string, number>();
    for (const bar of stay.bars) {
      if (bar.start >= cutoff || bar.start >= (hidden.get(bar.motion) ?? Infinity)) continue;
      const occurrence = (occurrences.get(bar.motion) ?? 0) + 1;
      occurrences.set(bar.motion, occurrence);
      places.set(bar.id, { moduleType, visit, motion: bar.motion, occurrence });
    }
  }
  const barByPlace = new Map<string, CompareBar>();
  const placedBars = bars.map(bar => {
    const place = places.get(bar.id) ?? null;
    const item = { ...bar, durationMs: Math.max(0, bar.end - bar.start), place,
      elapsedStartMs: bar.start - (originMs ?? bar.start), elapsedEndMs: bar.end - (originMs ?? bar.start) };
    if (place) barByPlace.set(placeKey(place), item);
    return item;
  });
  return {
    input, originMs, endMs, originIsEntry: entry !== null,
    elapsedMs: originMs === null || endMs === null ? 0 : Math.max(0, endMs - originMs),
    totalMs: entry === null || exit === null ? null : exit - entry,
    whole: exit !== null && cutoff === Infinity, bars: placedBars, stays,
    hiddenMotions, barByPlace, gaps,
  };
}

type PlaceEvidence = Pick<CompareRow, 'barByPlace' | 'stays' | 'whole'>;

function placeIn(row: PlaceEvidence, place: ComparePlace) {
  const bar = row.barByPlace.get(placeKey(place));
  if (bar) return { kind: 'value', bar } as const;
  const stay = row.stays.find(s => s.moduleType === place.moduleType && s.visit === place.visit);
  return { kind: (stay ? stay.complete && !stay.hidden.has(place.motion) : row.whole) ? 'none' : 'unknown' } as const;
}

export function readComparePlace(row: CompareRow, place: ComparePlace) {
  if (!row.interpretations || row.barByPlace.has(placeKey(place))) return placeIn(row, place);
  const facts = row.interpretations.map(route => placeIn(route, place));
  const first = facts[0];
  if (first?.kind === 'value' && facts.every(fact => fact.kind === 'value' && fact.bar.durationMs === first.bar.durationMs)) {
    return { kind: 'value', bar: null, durationMs: first.bar.durationMs } as const;
  }
  return { kind: facts.every(fact => fact.kind === 'none') ? 'none' : 'unknown' } as const;
}
