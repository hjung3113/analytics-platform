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
};

export const compareCodeUnits = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const placeKey = (p: ComparePlace) => `${p.moduleType}\0${p.visit}\0${p.motion}\0${p.occurrence}`;
const isMove = (bar: Route) => bar.fromId !== null && bar.toId !== null;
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

export function buildCompareRow(
  input: CompareWaferInput, notKnown: readonly CompareNotKnownInterval[],
  moduleTypeOf: Readonly<Record<string, string>>,
): CompareRow {
  const bars = [...new Map(input.bars.map(bar => [bar.id, bar])).values()].sort((a, b) =>
    a.start - b.start || Number(isMove(b)) - Number(isMove(a)) || compareCodeUnits(a.id, b.id),
  );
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
  const { stays: draft, brokenAt } = splitStays(bars, from, to, exit !== null);
  const terminal = draft.at(-1);
  const hiddenMotions = new Set<string>();
  let allHidden = false;
  let cutoff = brokenAt;

  // A shared row can affect this wafer where its Module or route meets a stay.
  const stayed = draft.map(stay => {
    const hidden = new Map<string, number>();
    let back = -Infinity;
    const stayEnd = stay.complete ? stay.to : brokenAt;
    const move = stay.move;
    for (const row of uncertain) {
      if (row.kind === 'unlinked') {
        const sameMove = move && row.moduleId === stay.moduleId && row.fromId === move.bar.fromId &&
          row.toId === move.bar.toId && intersects(row, move.source.from, move.destination.bars[0]?.start ??
            (move.destination.complete ? move.destination.to : brokenAt));
        if (!sameMove && !intersects(row, stay.from, stayEnd)) continue;
        if (row.moduleId === null || row.moduleId === stay.moduleId) {
          hidden.set(row.motion, Math.min(hidden.get(row.motion) ?? Infinity, row.from));
          hiddenMotions.add(row.motion);
        }
        if (row.toId === stay.moduleId && row.fromId !== null && row.fromId !== row.toId) back = Math.max(back, row.from);
        if (row.fromId === stay.moduleId || row.toId === stay.moduleId) hiddenMotions.add(row.motion);
        // A departure after the last confirmed location need not be followed by a return.
        if (stay === terminal && row.fromId === stay.moduleId && row.toId !== null &&
            row.toId !== row.fromId && row.from >= (stay.bars.at(-1)?.start ?? stay.from)) {
          cutoff = Math.min(cutoff, row.from);
        }
      } else if ((row.moduleId === null || row.moduleId === stay.moduleId) && intersects(row, stay.from, stayEnd)) {
        cutoff = Math.min(cutoff, Math.max(stay.from, row.from));
        allHidden = true;
      }
    }
    if (back !== -Infinity) {
      for (const row of uncertain) {
        if (row.kind === 'unlinked' && row.fromId === stay.moduleId && row.toId !== null &&
            row.toId !== row.fromId && row.to <= back && intersects(row, stay.from, stayEnd)) {
          cutoff = Math.min(cutoff, Math.max(stay.from, row.from));
        }
      }
    }
    return { stay, hidden };
  });

  // Once the location is unknown, a relevant-time row can hide a Motion on any Module.
  for (const row of uncertain) {
    if (!draft.length || (row.kind !== 'unlinked' && row.moduleId === null)) cutoff = Math.min(cutoff, row.from);
  }
  for (const row of uncertain) {
    if (draft.length && !intersects(row, cutoff, Infinity)) continue;
    if (row.kind === 'unlinked') hiddenMotions.add(row.motion);
    else allHidden = true;
  }

  const visits = new Map<string, number>();
  const places = new Map<string, ComparePlace>();
  const stays: CountedStay[] = [];
  for (const { stay, hidden } of stayed) {
    if (stay.from >= cutoff) continue;
    const moduleType = moduleTypeOf[stay.moduleId] ?? stay.moduleId;
    const visit = (visits.get(moduleType) ?? 0) + 1;
    visits.set(moduleType, visit);
    stays.push({ moduleId: stay.moduleId, from: stay.from, to: stay.to, moduleType, visit,
      complete: stay.complete && stay.to <= cutoff, transfer: stay.move !== undefined, hidden });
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
    hiddenMotions: allHidden ? 'all' : hiddenMotions, barByPlace,
  };
}

export const buildCompareRows = (
  inputs: readonly CompareWaferInput[], notKnown: readonly CompareNotKnownInterval[],
  moduleTypeOf: Readonly<Record<string, string>>,
) => inputs.map(input => buildCompareRow(input, notKnown, moduleTypeOf));

export function readComparePlace(row: CompareRow, place: ComparePlace) {
  const bar = row.barByPlace.get(placeKey(place));
  if (bar) return { kind: 'value', bar } as const;
  const stay = row.stays.find(s => s.moduleType === place.moduleType && s.visit === place.visit);
  return { kind: (stay ? stay.complete && !stay.hidden.has(place.motion) : row.whole) ? 'none' : 'unknown' } as const;
}
