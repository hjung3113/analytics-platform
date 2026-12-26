/**
 * What the main screen's history should do, written without the Kernel's rules (ADR-0190): two entries show the same step of the first
 * screen when they hold the same `First` object, never because their addresses are equal. `platform.tab-history.generated` compares the
 * Kernel with it after every move.
 */
export type Menu = 'select' | 'second' | 'hiding' | 'timed' | 'detail' | 'board';
export type Pairs = readonly (readonly [string, string])[];
export type Content = { menu: Menu; pairs: Pairs };
type First = Content & { born: number; settled: boolean; origin?: number; undo?: { epoch: number; before: First } };
/** `written`: its query came from a page write or a link, not from an empty opening. */
export type Side = Content & { scope: string | null; written: boolean; settled: boolean };
type View = { first: First; side: Side | null; tab: string };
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
export type At = 'left' | 'right';
/** `opens`: the host opens `side`, so what is typed in the side screen is left also for the same menu at another address (#4638). `linkedFrom`: the first screen the link to `first` was made on, which its way back names. A link never holds the default period. */
export type Request = {
  first?: Content; linkedFrom?: Content; side?: Side | null; opens?: boolean; tab?: string; how: 'push' | 'replace';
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
const sameSide = (a: Side | null, b: Side | null) => a === b || (a !== null && b !== null && sameContent(a, b)
  && a.scope === b.scope && a.written === b.written && a.settled === b.settled);
export const patched = (pairs: Pairs, key: string, value: string): Pairs => [...pairs.filter(([name]) => name !== key), [key, value]];

/** `hides`: a page key can stay out of the first screen's address, where it has no order. */
export function tabHistoryModel({ start, person, homes, tabs, hides, old }: {
  start: Content; person: string; homes: Record<string, string>; tabs: boolean; hides: boolean;
  /** An older version numbered the first entry, so it has a position and no tab. A short address is written over it at once, with the tab. */
  old: boolean;
}) {
  const stack: Entry[] = [{ first: { ...start, born: 0, settled: true }, side: null, tab: '', owner: null, seenAs: new Map(), fragment: '', numbered: old }];
  let cursor = 0;
  let who = person;
  let session = {};
  let opening: { owner: string | null; tab: string } = { owner: null, tab: '' };
  /** A selection undo and an origin count only while the number they were made under does. */
  let epoch = 0;
  let origins = 0;
  let visit = {};
  let mount = {};
  /** What the last ordinary Back or Forward brought. */
  let arrival = {};
  let seq = 0;
  let drafts: Partial<Record<At, Draft>> = {};
  let held: { blockers: At[]; land: () => Outcome } | null = null;
  let failPush = false;
  let failGo = false;
  let failMark = false;
  /** This document knows that the window's entry and the one behind it, of which this is one, are the pair that opening made. */
  let paired = false;
  /** Nothing since `begin` moved the first screen. */
  let firstStayed = true;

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
    return { first, side: null, tab: home() };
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

  function blockers(to: View, opens = false): At[] {
    const from = shown();
    const otherTab = from.tab !== to.tab;
    const leaves = {
      left: otherTab || from.first.menu !== to.first.menu || (drafts.left?.watches === true && addressOf(from.first) !== addressOf(to.first)),
      right: otherTab || from.side?.menu !== to.side?.menu || ((opens || drafts.right?.watches === true) && !sameSide(from.side, to.side)),
    };
    return (['left', 'right'] as const).filter(at => drafts[at] && leaves[at]).sort((a, b) => (drafts[a]?.seq ?? 0) - (drafts[b]?.seq ?? 0));
  }

  /** Runs `change` and drops what the screens it leaves held. */
  function show(change: () => void, arrives: boolean) {
    const from = shown();
    change();
    const to = shown();
    last[who] = to.tab;
    firstStayed &&= from.first === to.first;
    if (arrives && (from.first !== to.first || from.tab !== to.tab)) arrival = {};
    if (from.tab !== to.tab || from.first.menu !== to.first.menu) delete drafts.left;
    if (from.tab !== to.tab || from.side?.menu !== to.side?.menu) delete drafts.right;
    if (from.tab !== to.tab || !to.side || !from.side) mount = {};
    if (from.tab !== to.tab || (from.first !== to.first && (arrives || from.first.menu !== to.first.menu))) visit = {};
    if (from.first.menu !== to.first.menu) epoch++;
    held = null;
  }

  /** The default period a menu writes into its own address right after it opens. */
  function settle() {
    const now = entry();
    const { first, side } = shown();
    if (first.menu === 'timed' && !first.settled) { first.settled = true; epoch++; }
    if (side?.menu === 'timed' && !side.settled) now.side = { ...side, settled: true, written: true };
  }

  const forgetForward = () => { for (const { first } of stack.slice(cursor + 1)) if (first.born > cursor) first.undo = undefined; };
  /** The entry says what it shows once the Kernel writes it for this person. */
  function stampCurrent() {
    const now = entry();
    if (tabs) Object.assign(now, view(now), { owner: who });
    now.numbered = true;
  }

  function target({ first, linkedFrom, side, tab, undo }: Request) {
    const from = shown();
    const content = first ?? undo ?? from.first;
    const moved = undo !== undefined || !sameFirst(content, from.first) || (linkedFrom !== undefined && content.menu === 'timed');
    const next = { content, side: content.menu === 'board' ? null : side === undefined ? from.side : side, tab: tab ?? from.tab, settled: !moved && from.first.settled, moved };
    return { ...next, same: !moved && next.tab === from.tab && sameSide(next.side, from.side) };
  }

  function land(asked: Request): Outcome {
    const covered = entry().window, here = shown(), going = target(asked);
    // An open window goes with its screen: that one and the one beside it write in place, and another menu or tab leaves the window behind.
    const window = covered && going.tab === here.tab && going.content.menu === here.first.menu ? { marked: paired } : undefined;
    const request: Request = window ? { ...asked, how: 'replace' } : asked;
    const { how, linkedFrom, select, preserve, undo, arrives, side: sideAsked } = request;
    const from = shown();
    const to = target(request);
    const sideOnly = !to.moved && to.tab === from.tab && (sideAsked !== undefined || !to.same);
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
      const next: Entry = { first, side: to.side, tab: to.tab, owner: tabs ? who : null, seenAs: new Map(), fragment, numbered: how === 'push' || entry().numbered, unread: how === 'replace' && entry().unread, window };
      if (how === 'push') stack.splice(++cursor, stack.length, next);
      else stack[cursor] = next;
    }, false);
    settle();
    return 'landed';
  }

  const viewOf = (request: Request): View => {
    const { content, side, tab, settled } = target(request);
    return { first: { ...content, born: 0, settled }, side, tab };
  };

  /** Every write and arrival leaves another entry shown. */
  function finish({ run }: Attempt, request: Request): Outcome {
    const at = entry();
    if (run && !run()) return 'refused';
    return entry() === at ? land(request) : 'refused';
  }

  function attempt(made: Attempt): Outcome {
    if (!made.owns()) return 'refused';
    const request = made.next();
    if (target(request).same) return 'refused';
    const asks = made.guarded && (request.how === 'push' || made.closes) ? blockers(viewOf(request), request.opens) : [];
    if (asks.length === 0) return finish(made, request);
    // A second write waits for nobody: the first question stays.
    const at = entry(), stands = made.stands ?? made.owns;
    held ??= { blockers: asks, land: () => (!(made.amends && entry() !== at) && stands() && !target(request).same ? finish(made, request) : 'refused') };
    return 'held';
  }

  /** Straight between the two of the pair: what is shown now is what both show. */
  const isWindowMove = (to: Entry) => paired && stack.indexOf(to) - cursor === (entry().window ? -1 : 1);
  function arrive(to: Entry): Outcome {
    if (isWindowMove(to)) {
      const { first, side, tab } = shown();
      show(() => { cursor = stack.indexOf(to); Object.assign(to, { first, side, tab, owner: tabs ? who : null, seenAs: new Map(), unread: false }); }, false);
      return 'landed';
    }
    // Reached another way, the entry behind may show anything by now, whether or not the browser lets the entry say so.
    paired = false;
    if (to.window && !failMark) to.window = { marked: false };
    failMark = false;
    show(() => { cursor = stack.indexOf(to); to.unread = false; }, true);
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
      const { first, side, tab } = view(entry);
      show(() => stack.splice(++cursor, stack.length, { side, tab, first: { ...first, born: cursor, undo: undefined, origin: undefined },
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
    mount: () => mount,
    arrival: () => arrival,
    home,
    drafts: () => drafts,
    held: () => held,
    firstStayed: () => firstStayed,
    recorded: () => shown().first.origin === origins,
    begin() { firstStayed = true; },
    refuse(call: 'push' | 'go') { if (call === 'push') failPush = true; else failGo = true; },
    /** Going there takes the mark from the entry, and asks nobody. */
    clearsMark(delta: number) { const to = stack[cursor + delta]; return to?.window?.marked === true && !isWindowMove(to) && blockers(view(to)).length === 0; },
    refuseMark() { failMark = true; },
    endRefusal() { failPush = false; failGo = false; failMark = false; },
    draft(at: At, value: string, watches: boolean) { drafts[at] = { value, watches, seq: drafts[at]?.seq ?? ++seq }; },
    fragment(value: string) { entry().fragment = value; },
    undo(): Outcome {
      const { first, side, tab } = shown();
      if (held || entry().window || !first.undo || !canUndo(first)) return 'refused';
      const { before } = first.undo;
      const behind = entryAt(cursor - 1);
      const one = view(behind).first === before && view(behind).tab === tab && sameSide(view(behind).side, side);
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
      const { fragment } = entry(), { first, side, tab } = shown();
      show(() => { stack.splice(++cursor, stack.length, { first, side, tab, owner: tabs ? who : null, seenAs: new Map(), fragment, numbered: true, window: { marked: true }, opened: true }); }, false);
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
      discard();
      return move();
    },
    cancel() { held = null; },
    reload() {
      const now = entry();
      opening = { owner: now.owner, tab: now.tab };
      started = {};
      now.unread = false;
      paired = now.window?.marked === true;
      epoch++; origins++; visit = {}; mount = {}; drafts = {}; held = null;
    },
    become(next: string) {
      who = next;
      last[who] = shown().tab;
      session = {};
      // An entry means another tab to someone else.
      paired = false;
      epoch++; origins++; visit = {}; mount = {}; drafts = {}; held = null;
    },
  };
}
export type TabHistoryModel = ReturnType<typeof tabHistoryModel>;
