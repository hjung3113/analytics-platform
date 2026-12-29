/**
 * What the main screen's history should do, written without the Kernel's rules (ADR-0190): two entries show the same step of the first
 * screen when they hold the same `First` object, never because their addresses are equal; side screens are an ordered list keyed by id.
 * `platform.tab-history.generated` compares the Kernel with it after every move.
 */
export type Menu = 'select' | 'second' | 'hiding' | 'timed' | 'detail' | 'board';
export type Pairs = readonly (readonly [string, string])[];
export type Content = { menu: Menu; pairs: Pairs };
type First = Content & { born: number; settled: boolean; origin?: number; undo?: { epoch: number; before: First } };
/** `written`: its query came from a page write or a link, not from an empty opening. */
export type Side = Content & { scope: string | null; written: boolean; settled: boolean };
export type SideSlot = { id: string; side: Side };
export type SideInput = { id?: string; side: Side };
export type SideChange =
  | { kind: 'update'; id: string; side: Side }
  | { kind: 'remove'; id: string }
  | { kind: 'insert'; over: string | null; side: Side; fallbackId: string };
type View = { first: First; sides: readonly SideSlot[]; tab: string };
type Entry = View & { owner: string | null; seenAs: Map<string, First>; fragment: string; numbered: boolean;
  /** A refused push numbered it, which the Kernel sees only when it arrives here again: until then a link from here records no way back. */
  unread?: boolean;
  /** The settings window is open over what it shows; `marked`: the entry says that closing goes back, which only a document that loads here believes. */
  window?: { marked: boolean };
  /** Opening the window made this entry, whether or not it is still open. */
  opened?: boolean;
};
/** `watches`: any other address of its screen asks, not only another menu. */
type Draft = { value: string; seq: number; watches: boolean };
/** `'left'` for the first screen, or a side screen's id. */
export type At = string;
/** `opens`: the host opens a side screen, so what is typed there is left also for the same menu at another address (#4638). `linkedFrom`: the first screen the link to `first` was made on, which its way back names. A link never holds the default period. */
export type Request = {
  first?: Content; linkedFrom?: Content; sides?: readonly SideInput[]; sideChange?: SideChange; opens?: boolean; tab?: string; how: 'push' | 'replace';
  /** The person arrives in the other tab, as by a link. */
  arrives?: boolean;
  select?: boolean; preserve?: boolean; undo?: First;
};
export type Attempt = {
  /** The screen the write belongs to is still shown; asked before the question. */
  owns: () => boolean;
  /** Asked after the question instead: a discard may open the same menu anew under a move. */
  stands?: () => boolean;
  next: () => Request;
  guarded?: boolean;
  /** A write in place that asks too: it closes the shown tab. */
  closes?: boolean;
  /** A screen rewrites its own conditions: it does not land once the discard it asked for moved history. */
  amends?: boolean;
  /** The host's `run` or a page write's last check: what it does, and whether the write goes on. A history move of its own refuses it. */
  run?: () => boolean;
};
export type Outcome = 'landed' | 'refused' | 'held' | 'threw';

/** The order is part of an address. */
const sameContent = (a: Content, b: Content) => a.menu === b.menu && JSON.stringify(a.pairs) === JSON.stringify(b.pairs);
const picked = ({ pairs }: Content) => pairs.find(([key]) => key === 'pick')?.[1];
export const sameSide = (a: Side | null, b: Side | null) => a === b || (a !== null && b !== null && sameContent(a, b)
  && a.scope === b.scope && a.written === b.written && a.settled === b.settled);
const sameSides = (a: readonly SideSlot[], b: readonly SideSlot[]) => a.length === b.length && a.every((slot, i) => {
  const other = b[i];
  return other !== undefined && slot.id === other.id && sameSide(slot.side, other.side);
});
const findSide = (list: readonly SideSlot[], id: string): Side | null => list.find(slot => slot.id === id)?.side ?? null;
export const patched = (pairs: Pairs, key: string, value: string): Pairs => [...pairs.filter(([name]) => name !== key), [key, value]];

function firstUnusedId(used: ReadonlySet<string>): string {
  if (!used.has('side')) return 'side';
  for (let n = 2; ; n++) {
    const candidate = `side-${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

function assignIds(inputs: readonly SideInput[]): SideSlot[] {
  const used = new Set<string>();
  return inputs.map(({ id, side }) => {
    const chosen = id !== undefined && id !== '' && !used.has(id) ? id : firstUnusedId(used);
    used.add(chosen);
    return { id: chosen, side };
  });
}

function applyChange(current: readonly SideSlot[], change: SideChange): SideSlot[] | null {
  if (change.kind === 'update') {
    const at = current.findIndex(slot => slot.id === change.id);
    if (at === -1) return null;
    return current.map((slot, i) => (i === at ? { id: change.id, side: change.side } : slot));
  }
  if (change.kind === 'remove') {
    if (!current.some(slot => slot.id === change.id)) return null;
    return current.filter(slot => slot.id !== change.id);
  }
  if (change.over !== null) {
    const over = change.over;
    const at = current.findIndex(slot => slot.id === over);
    if (at !== -1) return current.map((slot, i) => (i === at ? { id: slot.side.menu === change.side.menu ? over : change.fallbackId, side: change.side } : slot));
  }
  const used = new Set(current.map(slot => slot.id));
  const id = change.fallbackId !== '' && !used.has(change.fallbackId) ? change.fallbackId : firstUnusedId(used);
  return [...current, { id, side: change.side }];
}

/** `hides`: a page key can stay out of the first screen's address, where it has no order. */
export function tabHistoryModel({ start, person, homes, tabs, hides, old }: {
  start: Content; person: string; homes: Record<string, string>; tabs: boolean; hides: boolean;
  /** An older version numbered the first entry, so it has a position and no tab. A short address is written over it at once, with the tab. */
  old: boolean;
}) {
  const stack: Entry[] = [{ first: { ...start, born: 0, settled: true }, sides: [], tab: '', owner: null, seenAs: new Map(), fragment: '', numbered: old }];
  let cursor = 0;
  let who = person;
  let session = {};
  let opening: { owner: string | null; tab: string } = { owner: null, tab: '' };
  /** A selection undo and an origin count only while the number they were made under does. */
  let epoch = 0;
  let origins = 0;
  let visit = {};
  const mounts = new Map<string, object>();
  /** What the last ordinary Back or Forward brought. */
  let arrival = {};
  let seq = 0;
  let pendingSeq = 0;
  let drafts: Partial<Record<At, Draft>> = {};
  let held: { blockers: At[]; land: () => Outcome } | null = null;
  let failPush = false;
  let failGo = false;
  let failMark = false;
  /** This document knows that the window's entry and the one behind it, of which this is one, are the pair that opening made. */
  let paired = false;
  /** Nothing since `begin` moved the first screen. */
  let firstStayed = true;
  /** Side screens that have not changed since `begin`, by id. */
  let stayedSides = new Map<string, Side>();
  /** True during a synchronous nested callback (`onDiscard` / `run`) before React renders and settles `timed` defaults. */
  let deferSettle = false;

  /** The tab each person saw last, where their next document starts; a document keeps the one it started in. */
  const last = { ...homes };
  let started: Record<string, string> = {};
  const home = () => (!tabs ? '' : opening.owner === who ? opening.tab : started[who] ??= last[who] ?? '');
  /** What an entry shows the person now: someone else's is an ordinary link, always the same one. */
  function view(entry: Entry): View {
    if (!tabs || entry.owner === who) return entry;
    let first = entry.seenAs.get(who);
    if (!first) {
      first = { ...entry.first, undo: undefined, origin: undefined };
      entry.seenAs.set(who, first);
    }
    return { first, sides: [], tab: home() };
  }
  function entryAt(index: number): Entry {
    const at = stack[index];
    if (!at) throw new Error('No such entry');
    return at;
  }
  const entry = () => entryAt(cursor);
  if (tabs && old && !hides) Object.assign(entry(), { owner: who, tab: home() });
  const shown = () => view(entry());
  const byKey = (content: Content): Content => (hides && content.menu === 'hiding' ? { ...content, pairs: [...content.pairs].sort(([a], [b]) => a.localeCompare(b)) } : content);
  const sameFirst = (a: Content, b: Content) => sameContent(byKey(a), byKey(b));
  /** Whether the address-watching input of a first screen sees two addresses. */
  const visible = ({ menu, pairs }: Content) => JSON.stringify([menu, hides && menu === 'hiding' ? pairs.filter(([key]) => key !== 't') : pairs]);
  const addressOf = (first: First) => JSON.stringify([visible(first), first.menu !== 'timed' || first.settled]);
  const canUndo = (first: First) => first.undo?.epoch === epoch;

  function syncMounts(fromTab: string, to: View) {
    if (fromTab !== to.tab) mounts.clear();
    const active = new Set(to.sides.map(slot => slot.id));
    for (const id of [...mounts.keys()]) if (!active.has(id)) mounts.delete(id);
    for (const { id } of to.sides) if (!mounts.has(id)) mounts.set(id, {});
  }

  function blockers(to: View, opens = false): At[] {
    const from = shown();
    const otherTab = from.tab !== to.tab;
    const asking: At[] = [];
    if (drafts.left && (otherTab || from.first.menu !== to.first.menu || (drafts.left.watches && addressOf(from.first) !== addressOf(to.first)))) {
      asking.push('left');
    }
    for (const id of Object.keys(drafts)) {
      if (id === 'left') continue;
      const draft = drafts[id];
      if (!draft) continue;
      if (otherTab) { asking.push(id); continue; }
      const before = findSide(from.sides, id);
      const after = findSide(to.sides, id);
      if (sameSide(before, after)) continue;
      if (before?.menu !== after?.menu || opens || draft.watches) asking.push(id);
    }
    return asking.sort((a, b) => (drafts[a]?.seq ?? 0) - (drafts[b]?.seq ?? 0));
  }

  /** Runs `change` and drops what the screens it leaves held. */
  function show(change: () => void, arrives: boolean) {
    const from = shown();
    change();
    const to = shown();
    last[who] = to.tab;
    firstStayed &&= from.first === to.first;
    if (from.tab !== to.tab) stayedSides.clear();
    else {
      for (const [id, prevSide] of [...stayedSides]) {
        const nextSide = findSide(to.sides, id);
        if (!nextSide || !sameSide(prevSide, nextSide)) stayedSides.delete(id);
      }
    }
    if (arrives && (from.first !== to.first || from.tab !== to.tab)) arrival = {};
    if (from.tab !== to.tab || from.first.menu !== to.first.menu) delete drafts.left;
    for (const id of Object.keys(drafts)) {
      if (id === 'left') continue;
      if (from.tab !== to.tab || findSide(from.sides, id)?.menu !== findSide(to.sides, id)?.menu) delete drafts[id];
    }
    syncMounts(from.tab, to);
    if (from.tab !== to.tab || (from.first !== to.first && (arrives || from.first.menu !== to.first.menu))) visit = {};
    if (from.first.menu !== to.first.menu) epoch++;
    held = null;
  }

  /** The default period a menu writes into its own address right after it opens. */
  function settle() {
    const now = entry();
    const { first, sides } = shown();
    if (first.menu === 'timed' && !first.settled) { first.settled = true; epoch++; }
    if (sides.some(({ side }) => side.menu === 'timed' && !side.settled)) {
      now.sides = sides.map(({ id, side }) => (side.menu === 'timed' && !side.settled ? { id, side: { ...side, settled: true, written: true } } : { id, side }));
      for (const { id, side } of now.sides) {
        const prev = stayedSides.get(id);
        if (prev && !sameSide(prev, side)) stayedSides.delete(id);
      }
    }
  }

  const forgetForward = () => { for (const { first } of stack.slice(cursor + 1)) if (first.born > cursor) first.undo = undefined; };
  /** The entry says what it shows once the Kernel writes it for this person. */
  function stampCurrent() {
    const now = entry();
    if (tabs) Object.assign(now, view(now), { owner: who });
    now.numbered = true;
  }

  type Target = { content: Content; sides: readonly SideSlot[]; tab: string; settled: boolean; moved: boolean; same: boolean };
  function target({ first, linkedFrom, sides, sideChange, tab, undo }: Request): Target | null {
    const from = shown();
    const content = first ?? undo ?? from.first;
    const moved = undo !== undefined || !sameFirst(content, from.first) || (linkedFrom !== undefined && content.menu === 'timed');
    let nextSides: readonly SideSlot[];
    if (sideChange !== undefined) {
      const applied = applyChange(from.sides, sideChange);
      if (applied === null) return null;
      nextSides = content.menu === 'board' ? [] : applied;
    } else if (content.menu === 'board') {
      nextSides = [];
    } else if (sides !== undefined) {
      nextSides = assignIds(sides);
    } else {
      nextSides = from.sides;
    }
    const next = { content, sides: nextSides, tab: tab ?? from.tab, settled: !moved && from.first.settled, moved };
    return { ...next, same: !moved && next.tab === from.tab && sameSides(next.sides, from.sides) };
  }

  function land(asked: Request): Outcome {
    const covered = entry().window, here = shown(), going = target(asked);
    if (!going) return 'refused';
    // An open window goes with its screen: that one and the one beside it write in place, and another menu or tab leaves the window behind.
    const window = covered && going.tab === here.tab && going.content.menu === here.first.menu ? { marked: paired } : undefined;
    const request: Request = window ? { ...asked, how: 'replace' } : asked;
    const { how, linkedFrom, select, preserve, undo, arrives, sideChange } = request;
    const from = shown();
    const to = target(request);
    if (!to) return 'refused';
    const sideOnly = !to.moved && to.tab === from.tab && (sideChange !== undefined || !to.same);
    if (how === 'push' && failPush) {
      failPush = false;
      if (!sideOnly) forgetForward();
      if (!entry().numbered) { stampCurrent(); entry().unread = true; }
      if (!sideOnly) held = null;
      return 'threw';
    }
    let { first } = from;
    if (!sideOnly) {
      const index = how === 'push' ? cursor + 1 : cursor;
      first = { menu: to.content.menu, pairs: to.content.pairs, born: index, settled: to.settled };
      if (select && picked(first) !== picked(from.first)) first.undo = { epoch, before: from.first };
      if (undo) first.undo = undo.undo;
      const recorded = from.first.menu === 'detail' ? from.first.origin === origins : how === 'push' && !entry().unread && linkedFrom !== undefined && visible(linkedFrom) === visible(from.first);
      if (first.menu === 'detail' && (request.tab === undefined || arrives) && recorded) first.origin = origins;
      if (how === 'replace') {
        if (preserve && canUndo(from.first)) { first.undo = from.first.undo; forgetForward(); }
        else epoch++;
      }
    }
    const fragment = sideOnly ? entry().fragment : '';
    // A write in place keeps the pair while the same screen stays.
    paired &&= how === 'replace' && to.tab === from.tab && to.content.menu === from.first.menu;
    if (how === 'push' && !entry().numbered) stampCurrent();
    show(() => {
      const next: Entry = { first, sides: to.sides, tab: to.tab, owner: tabs ? who : null, seenAs: new Map(), fragment, numbered: how === 'push' || entry().numbered, unread: how === 'replace' && entry().unread, window };
      if (how === 'push') stack.splice(++cursor, stack.length, next);
      else stack[cursor] = next;
    }, false);
    if (!deferSettle) settle();
    return 'landed';
  }

  const viewOf = ({ content, sides, tab, settled }: Target): View => ({ first: { ...content, born: 0, settled }, sides, tab });

  /** Every write and arrival leaves another entry shown. */
  function finish({ run }: Attempt, request: Request): Outcome {
    const at = entry();
    if (run) {
      const wasDeferred = deferSettle;
      deferSettle = true;
      let ok: boolean;
      try { ok = run(); } finally { deferSettle = wasDeferred; }
      if (!ok) { if (!deferSettle) settle(); return 'refused'; }
    }
    if (entry() !== at) { if (!deferSettle) settle(); return 'refused'; }
    return land(request);
  }

  function attempt(made: Attempt): Outcome {
    if (!made.owns()) return 'refused';
    const request = made.next();
    const planned = target(request);
    if (!planned || planned.same) return 'refused';
    const asks = made.guarded && (request.how === 'push' || made.closes) ? blockers(viewOf(planned), request.opens) : [];
    if (asks.length === 0) return finish(made, request);
    // A second write waits for nobody: the first question stays.
    const at = entry(), stands = made.stands ?? made.owns;
    held ??= { blockers: asks, land: () => {
      if ((made.amends && entry() !== at) || !stands()) return 'refused';
      const next = target(request);
      return next && !next.same ? finish(made, request) : 'refused';
    } };
    return 'held';
  }

  /** Straight between the two of the pair: what is shown now is what both show. */
  const isWindowMove = (to: Entry) => paired && stack.indexOf(to) - cursor === (entry().window ? -1 : 1);
  function arrive(to: Entry): Outcome {
    if (isWindowMove(to)) {
      const { first, sides, tab } = shown();
      show(() => { cursor = stack.indexOf(to); Object.assign(to, { first, sides, tab, owner: tabs ? who : null, seenAs: new Map(), unread: false }); }, false);
      return 'landed';
    }
    // Reached another way, the entry behind may show anything by now, whether or not the browser lets the entry say so.
    paired = false;
    if (to.window && !failMark) to.window = { marked: false };
    failMark = false;
    show(() => { cursor = stack.indexOf(to); to.unread = false; }, true);
    if (!deferSettle) settle();
    return 'landed';
  }

  function pop(delta: number): Outcome {
    const entry = stack[cursor + delta];
    if (!entry) return 'refused';
    const asks = isWindowMove(entry) ? [] : blockers(view(entry));
    if (asks.length === 0) return arrive(entry);
    if (failGo) { failGo = false; arrive(entry); return 'threw'; }
    held = { blockers: asks, land: () => {
      // The entry the person agreed to go to, if the discard left it there.
      if (!stack.includes(entry)) return 'refused';
      if (!failGo) return arrive(entry);
      failGo = false;
      const { first, sides, tab } = view(entry);
      show(() => stack.splice(++cursor, stack.length, { sides, tab, first: { ...first, born: cursor, undo: undefined, origin: undefined },
        owner: tabs ? who : null, seenAs: new Map(), fragment: '', numbered: true, window: entry.window && { marked: false } }), true);
      paired = false;
      return 'threw';
    } };
    return 'held';
  }

  return {
    shown, attempt, pop,
    entry,
    size: () => stack.length,
    cursor: () => cursor,
    /** A window is or was open at this entry. */
    isWindowEntry: (index: number) => { const { window, opened } = entryAt(index); return window !== undefined || opened === true; },
    who: () => who,
    /** Whose writers still count: those of the person who is signed in, since they did. */
    session: () => session,
    visit: () => visit,
    mount: (id: string) => mounts.get(id),
    arrival: () => arrival,
    home,
    drafts: () => drafts,
    held: () => held,
    firstStayed: () => firstStayed,
    sideStayed: (id: string) => stayedSides.has(id),
    recorded: () => shown().first.origin === origins,
    nextRandomId: () => `~${++pendingSeq}`,
    isPendingId: (id: string) => id.startsWith('~'),
    /** Replaces a placeholder id minted for a Kernel-chosen random id once the Kernel's id is observed. */
    bindSideId(tempId: string, realId: string) {
      for (const item of stack) {
        if (item.sides.some(slot => slot.id === tempId)) {
          item.sides = item.sides.map(slot => (slot.id === tempId ? { ...slot, id: realId } : slot));
        }
      }
      if (drafts[tempId]) { drafts[realId] = drafts[tempId]; delete drafts[tempId]; }
      const mount = mounts.get(tempId);
      if (mount !== undefined) { mounts.set(realId, mount); mounts.delete(tempId); }
      const stayed = stayedSides.get(tempId);
      if (stayed !== undefined) { stayedSides.set(realId, stayed); stayedSides.delete(tempId); }
    },
    begin() {
      firstStayed = true;
      stayedSides = new Map(shown().sides.map(slot => [slot.id, slot.side]));
    },
    refuse(call: 'push' | 'go') { if (call === 'push') failPush = true; else failGo = true; },
    /** Going there takes the mark from the entry, and asks nobody. */
    clearsMark(delta: number) { const to = stack[cursor + delta]; return to?.window?.marked === true && !isWindowMove(to) && blockers(view(to)).length === 0; },
    refuseMark() { failMark = true; },
    endRefusal() { failPush = false; failGo = false; failMark = false; },
    draft(at: At, value: string, watches: boolean) { drafts[at] = { value, watches, seq: drafts[at]?.seq ?? ++seq }; },
    fragment(value: string) { entry().fragment = value; },
    undo(): Outcome {
      const { first, sides, tab } = shown();
      if (held || entry().window || !first.undo || !canUndo(first)) return 'refused';
      const { before } = first.undo;
      const behind = entryAt(cursor - 1);
      const one = view(behind).first === before && view(behind).tab === tab && sameSides(view(behind).sides, sides);
      if (!one) return attempt({ owns: () => true, guarded: true, amends: true, next: () => ({ how: 'push', undo: before }) });
      if (failGo) { failGo = false; return 'threw'; }
      return pop(-1);
    },
    openWindow(): Outcome {
      if (entry().window) return 'refused';
      if (failPush) {
        failPush = false;
        if (!entry().numbered) { stampCurrent(); entry().unread = true; }
        return 'threw';
      }
      if (!entry().numbered) stampCurrent();
      const { fragment } = entry(), { first, sides, tab } = shown();
      show(() => { stack.splice(++cursor, stack.length, { first, sides, tab, owner: tabs ? who : null, seenAs: new Map(), fragment, numbered: true, window: { marked: true }, opened: true }); }, false);
      paired = true;
      return 'landed';
    },
    closeWindow(): Outcome {
      if (!entry().window) return 'refused';
      if (paired && !failGo) return pop(-1);
      const refusedGo = paired;
      paired = false;
      failGo &&= !refusedGo;
      stampCurrent();
      show(() => { entry().window = undefined; }, false);
      return refusedGo ? 'threw' : 'landed';
    },
    /** `discard` is what the last of the asking screens does as it drops its input. */
    confirm(discard: () => void): Outcome {
      if (!held) throw new Error('Nothing waits for an answer');
      const { blockers: asked, land: move } = held;
      held = null;
      for (const at of asked) delete drafts[at];
      const wasDeferred = deferSettle;
      deferSettle = true;
      let outcome: Outcome;
      try {
        discard();
        outcome = move();
      } finally {
        deferSettle = wasDeferred;
      }
      if (!deferSettle) settle();
      return outcome;
    },
    cancel() { held = null; },
    reload() {
      const now = entry();
      opening = { owner: now.owner, tab: now.tab };
      started = {};
      now.unread = false;
      paired = now.window?.marked === true;
      epoch++; origins++; visit = {}; mounts.clear(); stayedSides.clear(); drafts = {}; held = null;
      syncMounts('', shown());
    },
    become(next: string) {
      who = next;
      last[who] = shown().tab;
      session = {};
      // An entry means another tab to someone else.
      paired = false;
      epoch++; origins++; visit = {}; mounts.clear(); stayedSides.clear(); drafts = {}; held = null;
      syncMounts('', shown());
    },
  };
}
export type TabHistoryModel = ReturnType<typeof tabHistoryModel>;
