import { useState } from 'react';

/** The lowest row a person makes by hand; «all rows» goes lower, down to `LEAST_ROW`. */
export const LEAST_HAND_ROW = 4;
export const LEAST_ROW = 1.5;
export const MOST_ROW = 48;
export const DEFAULT_ROW = 24;

export type TimelineViewState = {
  /** The visible time; `null`, until the timeline is on screen, is all of it. */
  time: readonly [number, number] | null;
  /** The row at the top; it stays there when the rows change. */
  topRowId: string | null;
  /** A height in px, or `all`: as low as it takes to see every row. */
  rowHeight: number | 'all';
};
/** Who moved the view: a person, by a gesture, a key or a button, or the code of the screen. */
export type MovedBy = 'person' | 'code';
/** One end of a move. Turns of the wheel that follow each other, a drag and a held key are one move each; scrolling the rows and walking the bars by arrow keys are none. */
export type TimelineMove = { phase: 'start' | 'end'; by: MovedBy; /** What stood at that moment. A cancelled drag ends as it started. */ state: TimelineViewState };
/** What a mounted timeline does for its view. */
export type ViewTarget = { apply: (next: Partial<TimelineViewState>, by: MovedBy) => void; revealBar: (barId: string, by: MovedBy) => boolean };
type Listener = (state: TimelineViewState) => void;

/** How long a view must rest to be settled. */
const SETTLED_MS = 150;

/**
 * Tells the listeners of one channel. A newer notice, or `stop()`, ends the one under way; with `replace` false each one is told to the end.
 * One that left is not called, and one that throws keeps nobody from hearing: its error comes out on its own, as from a DOM event.
 */
class ViewNotice<T> {
  #listeners = new Set<(value: T) => void>();
  #delivery = 0;
  #sending = 0;
  readonly #replace: boolean;
  constructor(replace = true) { this.#replace = replace; }

  subscribe(listener: (value: T) => void): () => void {
    const own = (value: T) => { listener(value); };
    this.#listeners.add(own);
    return () => { this.#listeners.delete(own); };
  }

  send(value: T): void {
    const delivery = this.#replace ? ++this.#delivery : 0;
    this.#sending++;
    for (const listener of [...this.#listeners]) {
      if (this.#replace && delivery !== this.#delivery) break;
      if (!this.#listeners.has(listener)) continue;
      try { listener(value); } catch (error) { setTimeout(() => { throw error; }); }
    }
    this.#sending--;
  }

  /** Ends a delivery under way, for the listeners it has not reached. False when there was none. */
  stop(): boolean {
    this.#delivery++;
    return this.#sending > 0;
  }
}

/**
 * What a timeline shows, held outside React: a zoom or a scroll draws and renders nothing. It outlives the timeline, so a screen that keeps
 * it finds the same place when the timeline comes back. Data of another `revision` starts again from `initial`.
 */
export type TimelineView = {
  get: () => TimelineViewState;
  /** `by: 'person'` when a button of the screen asks for it; otherwise it counts as code. */
  set: (next: Partial<TimelineViewState>, options?: { by?: MovedBy }) => void;
  /** Brings a bar into sight: its row, and the time only if too little of the bar is in view. False when no timeline is mounted, the bar's part of the time has not arrived, or it is on no row. */
  revealBar: (barId: string, options?: { by?: MovedBy }) => boolean;
  /** `frame`: with every drawn frame that moved. `settled`: once it has rested. Returns the way to stop. */
  subscribe: (listener: (state: TimelineViewState) => void, options: { when: 'frame' | 'settled' }) => () => void;
  /** The start and the end of every move of the view, so that a screen can keep steps to go back to. Returns the way to stop. */
  onMove: (listener: (move: TimelineMove) => void) => () => void;
};
/** The view and what its timeline alone uses. */
export class TimelineViewStore implements TimelineView {
  #state: TimelineViewState; /** What the listeners know; `null` when the next frame has to tell them in any case. */ #reported: TimelineViewState | null; #target: ViewTarget | null = null; #timer: ReturnType<typeof setTimeout> | null = null;
  readonly #listeners = { frame: new ViewNotice<TimelineViewState>(), settled: new ViewNotice<TimelineViewState>() };
  readonly #moves = new ViewNotice<TimelineMove>(false);
  #revision: string | null = null;
  #place: { part: number; wanted: string | null } = { part: 0, wanted: null };
  readonly initial: TimelineViewState;
  constructor(initial: Partial<TimelineViewState> = {}) {
    this.initial = { time: null, topRowId: null, rowHeight: DEFAULT_ROW, ...initial };
    this.#state = this.#reported = this.initial;
  }
  /** The query this place belongs to; another one starts again from the initial view. */
  get revision(): string | null { return this.#revision; }
  /** What waits to be settled belongs to the query before, so nobody hears of it any more. */
  set revision(next: string | null) {
    if (next === this.#revision) return;
    // Whoever has not heard of the last frame or rest hears of the next one instead, also when it stands at the same place.
    const cut = [this.#listeners.frame.stop(), this.#listeners.settled.stop()];
    this.#revision = next;
    this.#place = { part: 0, wanted: null };
    if (this.#timer !== null || cut.includes(true)) this.#reported = null;
    if (this.#timer !== null) { clearTimeout(this.#timer); this.#timer = null; }
  }
  get(): TimelineViewState { return this.#state; }
  set(next: Partial<TimelineViewState>, { by = 'code' }: { by?: MovedBy } = {}): void {
    if (this.#target) { this.#target.apply(next, by); return; }
    if (next.topRowId !== undefined) this.#place = { part: 0, wanted: null };
    this.moving('start', by, this.#state); this.report({ ...this.#state, ...next }); this.moving('end', by, this.#state);
  }
  revealBar(barId: string, { by = 'code' }: { by?: MovedBy } = {}): boolean { return this.#target?.revealBar(barId, by) ?? false; }
  onMove(listener: (move: TimelineMove) => void): () => void { return this.#moves.subscribe(listener); }
  /** What stands now. A timeline that goes away before its next frame leaves it so; the listeners hear of it with that frame. */
  keep(state: TimelineViewState): void { this.#state = state; }
  /** The part of the top row, and any row request to resolve when a box returns. */
  get place() { return this.#place; }
  set place(next: { part: number; wanted: string | null }) { this.#place = next; }
  moving(phase: TimelineMove['phase'], by: MovedBy, state: TimelineViewState): void {
    if (phase === 'end') this.keep(state);
    this.#moves.send({ phase, by, state });
  }
  subscribe(listener: Listener, { when }: { when: 'frame' | 'settled' }): () => void {
    return this.#listeners[when].subscribe(listener);
  }
  /** The mounted timeline. Returns the way to leave, which does nothing once another one took its place. */
  attach(target: ViewTarget): () => void {
    this.#target = target;
    return () => { if (this.#target === target) this.#target = null; };
  }
  /** What the last frame showed. */
  report(state: TimelineViewState): void {
    const last = this.#reported; this.#state = state;
    if (last && last.time?.[0] === state.time?.[0] && last.time?.[1] === state.time?.[1] && last.topRowId === state.topRowId && last.rowHeight === state.rowHeight) return;
    this.#reported = state;
    this.#listeners.settled.stop();
    // Set before anyone hears of it: a listener that moves the view again starts its own wait, and this older one must not take its place.
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { this.#timer = null; this.#listeners.settled.send(state); }, SETTLED_MS);
    this.#listeners.frame.send(state);
  }
}

/** A view that lives as long as the component that calls this. Keep it above whatever unmounts the timeline. */
export function useTimelineView({ initial }: { initial?: Partial<TimelineViewState> } = {}): TimelineView {
  return useState(() => new TimelineViewStore(initial))[0];
}
export function storeOf(view: TimelineView): TimelineViewStore {
  if (view instanceof TimelineViewStore) return view;
  throw new Error('Timeline: `view` must come from useTimelineView');
}
