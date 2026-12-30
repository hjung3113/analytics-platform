type RouteFact = {
  readonly id: string | null;
  readonly start: number;
  readonly end: number;
  readonly moduleId: string | null;
  readonly fromId: string | null;
  readonly toId: string | null;
  readonly motion: string | null;
};
// Count both unsuccessful candidates and the work of retaining/replaying successful branches.
const ROUTE_WORK_LIMIT = 2048;
const exhausted = Symbol('route work exhausted');
type Spend = (work: number) => void;

type Transfer<T> = T & { readonly fromId: string; readonly toId: string };

const byText = (a: string | null, b: string | null) =>
  a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1;

const transfer = <T extends RouteFact>(fact: T): fact is Transfer<T> => fact.fromId !== null && fact.toId !== null;
const sameLeg = (a: RouteFact, b: RouteFact) =>
  a.fromId === b.fromId && a.toId === b.toId && a.moduleId === b.moduleId;
const byFact = (a: RouteFact, b: RouteFact) =>
  a.start - b.start || byText(a.fromId, b.fromId) || byText(a.toId, b.toId) ||
  byText(a.moduleId, b.moduleId) || a.end - b.end || byText(a.motion, b.motion) || byText(a.id, b.id);

/** Find the complete chains, so a departure that strands another leg is never chosen over a route that joins up. */
function* chains<T extends RouteFact>(
  waiting: readonly Transfer<T>[], at: string | null, spend: Spend, path: readonly Transfer<T>[] = [], through = -Infinity,
): Generator<readonly Transfer<T>[]> {
  if (!waiting.length) {
    yield path;
    return;
  }
  const previous = path.at(-1);
  for (const [i, next] of waiting.entries()) {
    spend(1);
    const earlierPart = waiting[i - 1];
    if (earlierPart && sameLeg(earlierPart, next)) continue;
    // Several records (for example Get and Put) can describe parts of the same move.
    const related = previous && sameLeg(previous, next);
    if (!related && ((at !== null && next.fromId !== at) || through > next.start)) continue;
    spend(waiting.length + path.length);
    yield* chains(waiting.filter((_, j) => i !== j), next.toId, spend, [...path, next], Math.max(through, next.end));
  }
}

function* atStays<T extends RouteFact>(moves: readonly Transfer<T>[], facts: readonly T[], spend: Spend): Generator<T[]> {
  spend(moves.length);
  const slots = moves.map((): T[] => []);
  const terminal: T[] = [];
  slots.push(terminal);
  const modules: (string | null | undefined)[] = [moves[0]?.fromId];
  const robots: (string | null)[] = [null];
  for (const [i, move] of moves.entries()) {
    const next = moves[i + 1];
    const moreParts = next && sameLeg(move, next);
    modules.push(moreParts ? null : move.toId);
    robots.push(moreParts ? null : move.moduleId);
  }
  const ambiguous: { fact: T; eligible: T[][] }[] = [];
  for (const fact of facts) {
    spend(slots.length);
    const eligible = slots.filter((_, i) => modules[i] === fact.moduleId || robots[i] === fact.moduleId);
    if (eligible.length > 1) ambiguous.push({ fact, eligible });
    else (eligible[0] ?? terminal).push(fact);
  }
  function* place(index: number): Generator<T[]> {
    const choice = ambiguous[index];
    if (!choice) {
      spend(slots.length + facts.length);
      yield slots.flatMap((local, i) => {
        const move = moves[i];
        const ordered = [...local].sort(byFact);
        return move ? [...ordered, move] : ordered;
      });
      return;
    }
    for (const slot of choice.eligible) {
      spend(1);
      slot.push(choice.fact);
      yield* place(index + 1);
      slot.pop();
    }
  }
  yield* place(0);
}

function* atMoment<T extends RouteFact>(facts: readonly T[], at: string | null, spend: Spend): Generator<readonly T[]> {
  const moves = facts.filter(transfer);
  const local = facts.filter(fact => !transfer(fact));
  const first = moves[0];
  if (!first) { yield local; return; }
  if (moves.every(move => sameLeg(first, move))) {
    yield* atStays(moves, local, spend);
    return;
  }
  for (const start of at === null ? [null] : [at, null]) {
    let joined = false;
    for (const chain of chains(moves, start, spend)) {
      joined = true;
      yield* atStays(chain, local, spend);
    }
    if (joined) return;
  }
  // A disconnected answer still has evidence on each side of the break.
  yield [...moves, ...local];
}

type RouteOrders<T> =
  | { orders: readonly (readonly T[])[]; unknownFrom: null }
  | { orders: readonly [readonly T[]]; unknownFrom: number };

/** Use only facts the routes agree on. If search runs out of work, retain the prefix before branching. */
export function orderWaferRoute<T extends RouteFact>(
  facts: readonly T[],
): RouteOrders<T> {
  const sorted = [...facts].sort(byFact);
  const ordered: T[] = [];
  let remaining = ROUTE_WORK_LIMIT;
  let searchingAt = Infinity;
  let firstBranch: number | undefined;
  const spend: Spend = work => {
    remaining -= work;
    if (remaining < 0) throw exhausted;
  };
  type Location = { module: string | null; movingUntil: number };
  function append(fact: T, position: Location) {
    ordered.push(fact);
    if (transfer(fact)) {
      position.module = fact.toId;
      position.movingUntil = Math.max(position.movingUntil, fact.end);
    } else if (fact.start > position.movingUntil) {
      position.module = fact.moduleId;
    }
  }
  function* follow(from: number, position: Location): Generator<readonly T[]> {
    const prefix = ordered.length;
    let i = from;
    for (let fact = sorted[i]; fact !== undefined; fact = sorted[i]) {
      if (firstBranch !== undefined) spend(1);
      i++;
      if (sorted[i]?.start !== fact.start) {
        append(fact, position);
        continue;
      }
      const at = i - 1;
      while (sorted[i]?.start === fact.start) i++;
      searchingAt = fact.start;
      if (firstBranch !== undefined) spend(i - at);
      const orders = atMoment(sorted.slice(at, i), position.module, spend);
      const first = orders.next();
      if (first.done) continue;
      const second = orders.next();
      if (second.done) {
        for (const fact of first.value) append(fact, position);
        continue;
      }

      firstBranch ??= fact.start;
      const before = ordered.length;
      const branch = function* (batch: readonly T[]) {
        spend(batch.length);
        const next = { ...position };
        for (const fact of batch) append(fact, next);
        yield* follow(i, next);
        ordered.length = before;
      };
      yield* branch(first.value);
      yield* branch(second.value);
      for (const batch of orders) yield* branch(batch);
      ordered.length = prefix;
      return;
    }
    if (firstBranch !== undefined) spend(ordered.length);
    yield ordered.slice();
    ordered.length = prefix;
  }
  try {
    return { orders: [...follow(0, { module: null, movingUntil: -Infinity })], unknownFrom: null };
  } catch (error) {
    if (error !== exhausted) throw error;
    const unknownFrom = firstBranch ?? searchingAt;
    const prefix = ordered.findIndex(fact => fact.start >= unknownFrom);
    const suffix = sorted.findIndex(fact => fact.start >= unknownFrom);
    return { orders: [[...(prefix < 0 ? ordered : ordered.slice(0, prefix)), ...sorted.slice(suffix)]], unknownFrom };
  }
}
