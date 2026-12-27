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
/** What a mounted timeline does for its view. */
export type ViewTarget = { apply: (next: Partial<TimelineViewState>) => void; revealBar: (barId: string) => boolean };
type Listener = (state: TimelineViewState) => void;

/** How long a view must rest to be settled. */
const SETTLED_MS = 150;

/**
 * What a timeline shows, held outside React: a zoom or a scroll draws and renders nothing. It outlives the timeline, so a screen that keeps
 * it finds the same place when the timeline comes back. Data of another `revision` starts again from `initial`.
 */
export type TimelineView = {
  get: () => TimelineViewState;
  set: (next: Partial<TimelineViewState>) => void;
  /** Brings a bar into sight. False when no timeline is mounted, the bar's part of the time has not arrived, or it is on no row. */
  revealBar: (barId: string) => boolean;
  /** `frame`: with every drawn frame that moved. `settled`: once it has rested. Returns the way to stop. */
  subscribe: (listener: (state: TimelineViewState) => void, options: { when: 'frame' | 'settled' }) => () => void;
};
/** The view and what its timeline alone uses. */
export class TimelineViewStore implements TimelineView {
  #state: TimelineViewState; #target: ViewTarget | null = null; #timer: ReturnType<typeof setTimeout> | null = null;
  #listeners = { frame: new Set<Listener>(), settled: new Set<Listener>() };
  /** The query this place belongs to; another one starts again from the initial view. */
  revision: string | null = null;
  readonly initial: TimelineViewState;
  constructor(initial: Partial<TimelineViewState> = {}) {
    this.initial = { time: null, topRowId: null, rowHeight: DEFAULT_ROW, ...initial };
    this.#state = this.initial;
  }
  get(): TimelineViewState { return this.#state; }
  set(next: Partial<TimelineViewState>): void {
    if (this.#target) this.#target.apply(next); else this.report({ ...this.#state, ...next });
  }
  revealBar(barId: string): boolean { return this.#target?.revealBar(barId) ?? false; }
  subscribe(listener: Listener, { when }: { when: 'frame' | 'settled' }): () => void {
    const own: Listener = state => { listener(state); };
    this.#listeners[when].add(own);
    return () => { this.#listeners[when].delete(own); };
  }
  /** The mounted timeline. Returns the way to leave, which does nothing once another one took its place. */
  attach(target: ViewTarget): () => void {
    this.#target = target;
    return () => { if (this.#target === target) this.#target = null; };
  }
  /** What the last frame showed. */
  report(state: TimelineViewState): void {
    const last = this.#state;
    if (last.time?.[0] === state.time?.[0] && last.time?.[1] === state.time?.[1] && last.topRowId === state.topRowId && last.rowHeight === state.rowHeight) return;
    this.#state = state;
    for (const listener of [...this.#listeners.frame]) listener(state);
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { this.#timer = null; for (const listener of [...this.#listeners.settled]) listener(this.#state); }, SETTLED_MS);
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
