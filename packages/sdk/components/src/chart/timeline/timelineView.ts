import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { useTabDisplay } from '@ap/kernel/host';
import { WHEEL_REST_MS } from './timelineGestures';
import { rowsChanged, stepFor, timeChanged, ViewSteps, type ViewRows, type ViewStep } from './viewSteps';

/** The lowest row a person makes by hand; «all rows» goes lower, down to `LEAST_ROW`. */
export const LEAST_HAND_ROW = 4;
export const LEAST_ROW = 1.5;
export const MOST_ROW = 48;
export const DEFAULT_ROW = 24;
export const handRowHeight = (height: number) => Math.min(MOST_ROW, Math.max(LEAST_HAND_ROW, height));

export type TimelineViewState = {
  /** The visible time. `null` follows the whole domain as it changes. */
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
type RevealOptions = { by?: MovedBy; step?: boolean; row?: string };
type ViewSetOptions = { by?: MovedBy; run?: 'wheel' };
export type ViewRun = 'wheel' | 'drag' | 'overview' | 'reveal' | 'move' | 'back' | `key:${string}`;
type HoldKind = 'drag' | 'overview' | 'mark';
type Run = { kind: ViewRun; by: MovedBy; before: TimelineViewState; timer?: ReturnType<typeof setTimeout> };
export type ViewHold = { start: () => boolean; finish: (cancel: boolean) => void };
/** Time limits of the mounted timeline, for a paired scatter wheel to apply the same bounds. Internal to the store, not on `TimelineView`. */
export type TimelineTimeLimits = { domain: readonly [number, number]; leastSpan?: number };
/** What a mounted timeline does for its view. */
export type ViewTarget = {
  apply: (next: Partial<TimelineViewState>, by: MovedBy, run: ViewSetOptions['run']) => void;
  revealBar: (barId: string, by: MovedBy, step: boolean, row?: string) => boolean;
  showRange?: (range: readonly [number, number]) => boolean;
  goBack?: () => boolean;
  read: () => TimelineViewState;
  effective: (saved?: TimelineViewState) => TimelineViewState;
  limits: () => TimelineTimeLimits;
  /** Reads the row place to keep while this timeline is still attached. */
  leave?: () => RowPlace;
  activityChanged?: () => void;
  continueOn?: (view: TimelineViewStore) => void;
};
/** Where a mounted timeline sits on screen, for a scatter that shares its view to line up with it. Internal to the store, not on `TimelineView`. */
export type TimelinePlotBox = {
  /** The timeline's outer plot box on screen (before its vertical scrollbar), matched against the scatter's box. */
  boxLeft: number;
  boxWidth: number;
  /** The timeline's drawing area on screen (after its name gutter, without its vertical scrollbar). */
  plotLeft: number;
  plotWidth: number;
  raster?: { columns: number; ratio: number };
};
/** What Escape ends in a mounted timeline; each returns whether there was something to end. */
export type EscapeTarget = { endDrag: () => boolean; /** The chosen bar and the place of the keyboard, while the focus is in the timeline. */ endPlace: () => boolean; markFocused?: () => boolean; focused?: () => boolean; /** Clears the mark and returns focus when the label owned it. */ endMark?: () => boolean };
type ViewRange = TimelineViewState['time'];
type ViewReport = { state: TimelineViewState; range: ViewRange };
type Listener = (state: TimelineViewState) => void;
type ReportListener = (state: TimelineViewState, range: ViewRange) => void;
type PlotListener = (plot: TimelinePlotBox | null) => void;

/** How long a view must rest to be settled. */
export const SETTLED_MS = 150;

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
 * What a timeline shows, held outside React. Zoom and scroll update the canvas directly. Undo availability can update the toolbar.
 * A screen that keeps the view finds the same place when the timeline comes back. Data of another `revision` starts again from `initial`.
 */
export type TimelineView = {
  get: () => TimelineViewState;
  /** `by: 'person'` for screen input; otherwise it counts as code. `run: 'wheel'` groups turns until the wheel rests. */
  set: (next: Partial<TimelineViewState>, options?: ViewSetOptions) => void;
  /** Brings a bar into sight: its row, and the time only if too little of the bar is in view. False when no timeline is mounted, the bar's part of the time has not arrived, or it is on no row. With `row`, only that row’s copy qualifies. With `step: true`, a change by a person gets its own undo step. */
  revealBar: (barId: string, options?: RevealOptions) => boolean;
  /** Fits the mounted timeline to the given time range (with 5% padding and a person undo step). False when no timeline is mounted or it already stands there. */
  showRange?: (range: readonly [number, number]) => boolean;
  /** Records a consumer action in view history. Its direct undo can expire or be cancelled. Abort when its data owner ends. */
  recordUndo?: (undo: () => void, signal: AbortSignal, id?: symbol) => () => void;
  /** Consumes a live action by identity without taking other steps. Returns false when the step is unavailable. */
  undoRecorded?: (id: symbol) => boolean;
  /** Steps back one recorded action or view change in this view's history. Returns false when nothing can be undone or a gesture is active. */
  undo?: () => boolean;
  /** The saved view and the effective time of that frame. `settled` waits until the frame has rested. Returns the way to stop. */
  subscribe: (listener: ReportListener, options: { when: 'frame' | 'settled' }) => () => void;
  /** The start and the end of every move of the view, so that a screen can keep steps to go back to. Returns the way to stop. */
  onMove: (listener: (move: TimelineMove) => void) => () => void;
};
type RowPlace = { part: number; wanted: string | null; wasVisible?: boolean };
type RowKey = { initial: TimelineViewState };
type RowSet = {
  place: RowPlace;
  handHeight: number;
  undoTop?: string | null;
  state: TimelineViewState;
};

function rowSet(initial: TimelineViewState): RowSet {
  return {
    state: initial,
    place: { part: 0, wanted: null }, handHeight: initial.rowHeight === 'all' ? DEFAULT_ROW : initial.rowHeight,
  };
}

class SharingView implements TimelineView {
  constructor(readonly store: TimelineViewStore, readonly key: RowKey) {}
  get() { return this.store.readRows(this.key); }
  set(next: Partial<TimelineViewState>, options?: ViewSetOptions) { this.store.writeRows(this.key, next, options); }
  revealBar(barId: string, options?: RevealOptions) { return this.store.revealBar(barId, options, this.key); }
  showRange(range: readonly [number, number]) { return this.store.showRange(range, this.key); }
  recordUndo(undo: () => void, signal: AbortSignal, id?: symbol) { return this.store.recordUndo(undo, signal, id); }
  undoRecorded(id: symbol) { return this.store.undoRecorded(id); }
  undo() { return this.store.undo(); }
  subscribe(listener: ReportListener, options: { when: 'frame' | 'settled' }) { return this.store.subscribe(listener, options); }
  onMove(listener: (move: TimelineMove) => void) { return this.store.onMove(listener); }
}

/** One timeline view, with a row set for each handle that writes or attaches. */
export class TimelineViewStore implements TimelineView {
  /** What the listeners know; `null` when the next frame has to tell them in any case. */ #reported: ViewReport | null; #settled: ViewReport; #attachment: { target: ViewTarget } | null = null; #timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether a reported view still owes an internal settlement. Cleared by any settlement or revision change. */
  #settleOwed = false;
  /** The next drawn overview frame also goes straight to the paired chart. */
  #followOverview = false;
  get #target(): ViewTarget | null { return this.#attachment?.target ?? null; }
  readonly #listeners = { frame: new ViewNotice<ViewReport>(), settled: new ViewNotice<ViewReport>() };
  readonly #settledListeners = new ViewNotice<TimelineViewState>();
  readonly #moves = new ViewNotice<TimelineMove>(false);
  readonly #pendingMoves: TimelineMove[] = [];
  #changing = 0;
  #telling = false;
  #plot: TimelinePlotBox | null = null;
  readonly #plotListeners = new ViewNotice<TimelinePlotBox | null>();
  #revision: string | null = null;
  #mark: number | null = null;
  readonly #markListeners = new ViewNotice<number | null>();
  #run: Run | null = null;
  #hold: (ViewHold & { kind: HoldKind }) | null = null;
  readonly #escapes = new Set<EscapeTarget>();
  readonly #history = new ViewSteps<RowKey>();
  readonly #undo = new ViewNotice<void>();
  readonly #own: RowKey;
  #rows = new WeakMap<RowKey, RowSet>();
  #shown: RowKey;
  #time: ViewRange;
  readonly steps = {
    canGoBack: () => this.#canGoBack(),
    subscribe: (listener: () => void) => this.#undo.subscribe(listener),
  };
  constructor(initial: Partial<TimelineViewState> = {}) {
    const state = { time: null, topRowId: null, rowHeight: DEFAULT_ROW, ...initial };
    this.#shown = this.#own = { initial: state };
    this.#time = state.time;
    this.#reported = this.#settled = { state, range: state.time };
  }
  share(initial: Partial<ViewRows> = {}): TimelineView {
    return new SharingView(this, { initial: { rowHeight: DEFAULT_ROW, topRowId: null, ...initial, time: this.#own.initial.time } });
  }
  initialFor(handle: TimelineView): TimelineViewState { return handle instanceof SharingView ? handle.key.initial : this.#own.initial; }
  get initial(): TimelineViewState { return this.#shown.initial; }
  get #state(): TimelineViewState { return this.readRows(this.#shown); }
  set #state(state: TimelineViewState) {
    if (!sameRange(this.#time, state.time)) this.#time = state.time;
    this.#keepRows(this.#rowSet(this.#shown), state);
  }
  #rowSet(key: RowKey): RowSet {
    let rows = this.#rows.get(key);
    if (!rows) {
      rows = rowSet(key.initial);
      this.#rows.set(key, rows);
    }
    return rows;
  }
  readRows(key: RowKey): TimelineViewState {
    const set = this.#rowSet(key);
    if (set.state.time !== this.#time) set.state = { ...set.state, time: this.#time };
    return set.state;
  }
  #keepRows(set: RowSet, { rowHeight, topRowId }: ViewRows) {
    if (set.state.rowHeight === rowHeight && set.state.topRowId === topRowId) return;
    set.state = { time: this.#time, rowHeight, topRowId };
    if (rowHeight !== 'all') set.handHeight = rowHeight;
  }
  #commitSettled(report: ViewReport): void {
    this.#settleOwed = false;
    this.#settled = report;
    this.#settledListeners.send({ ...report.state, time: report.range });
  }
  #snapshot(state: TimelineViewState): ViewReport {
    return { state, range: state.time ?? this.limits?.domain ?? null };
  }
  /** The query this place belongs to; another one starts again from the initial view. */
  get revision(): string | null { return this.#revision; }
  /** What waits to be settled belongs to the query before, so nobody hears of it any more. */
  set revision(next: string | null) {
    if (next === this.#revision) return;
    // Whoever has not heard of the last frame or rest hears of the next one instead, also when it stands at the same place.
    const cut = [this.#listeners.frame.stop(), this.#listeners.settled.stop(), this.#settledListeners.stop()];
    this.during(() => {
      if (this.#hold?.kind === 'mark') this.#hold.finish(false);
      if (this.#revision !== null) {
        this.cancelHold();
        this.end(undefined, false);
        this.#history.clear();
        this.#rows = new WeakMap();
        this.#time = this.initial.time;
        this.#settled = { state: this.initial, range: this.initial.time };
        this.refreshSteps();
      }
      this.#revision = next;
      this.#rowSet(this.#shown).place = { part: 0, wanted: null };
      this.#settleOwed = false;
      this.#followOverview = false;
      if (this.#timer !== null || cut.includes(true)) this.#reported = null;
      if (this.#timer !== null) { clearTimeout(this.#timer); this.#timer = null; }
      this.setMark(null);
    });
  }
  /** A person's marked time, shared by the surfaces showing this view. */
  get mark(): number | null { return this.#mark; }
  subscribeMark(listener: (mark: number | null) => void): () => void {
    return this.#markListeners.subscribe(listener);
  }
  setMark(mark: number | null): void {
    if (this.#mark === mark || (mark !== null && !this.#containsMark(mark))) return;
    this.#mark = mark;
    this.#markListeners.send(mark);
  }
  #containsMark(mark: number): boolean {
    const domain = this.limits?.domain;
    return Number.isFinite(mark) && (!domain || (mark >= domain[0] && mark <= domain[1]));
  }
  #checkMarkDomain(): void {
    if (this.#mark === null || this.#containsMark(this.#mark)) return;
    if (this.#hold?.kind === 'mark') this.#hold.finish(false);
    this.setMark(null);
  }
  get(): TimelineViewState { return this.readRows(this.#own); }
  get holding(): boolean { return this.#hold !== null; }
  get inputActive(): boolean {
    const kind = this.#run?.kind;
    return this.holding || kind === 'wheel' || kind?.startsWith('key:') === true;
  }
  set(next: Partial<TimelineViewState>, options?: ViewSetOptions): void {
    this.writeRows(this.#own, next, options);
  }
  writeRows(key: RowKey, next: Partial<TimelineViewState>, options?: ViewSetOptions): void {
    if (key !== this.#shown && this.#attachment) {
      const { time, rowHeight, topRowId } = next;
      const rows = this.#rowSet(key);
      if (topRowId !== undefined) {
        rows.place = { part: 0, wanted: null };
        rows.undoTop = undefined;
      }
      this.#keepRows(rows, {
        rowHeight: rowHeight ?? rows.state.rowHeight,
        topRowId: topRowId === undefined ? rows.state.topRowId : topRowId,
      });
      if (time !== undefined) this.setShown({ time }, options);
      return;
    }
    this.during(() => {
      this.#show(key);
      this.setShown(next, options);
    });
  }
  #show(key: RowKey) {
    if (key === this.#shown) return;
    this.end();
    this.#shown = key;
    this.#reported = null;
    this.#listeners.frame.stop();
    this.#listeners.settled.stop();
    this.#settledListeners.stop();
    if (this.#timer !== null) { clearTimeout(this.#timer); this.#timer = null; }
    this.#settleOwed = false;
  }
  setShown(next: Partial<TimelineViewState>, { by = 'code', run }: ViewSetOptions = {}): void {
    if (next.topRowId !== undefined) this.#rowSet(this.#shown).undoTop = undefined;
    if (run === 'wheel' && this.#hold) return;
    if (this.#target) { this.#target.apply(next, by, run); return; }
    this.during(() => {
      this.begin(run ?? 'move', by);
      if (next.topRowId !== undefined) this.#rowSet(this.#shown).place = { part: 0, wanted: null };
      const state = { ...this.#state, ...next };
      if (run === 'wheel' && typeof next.rowHeight === 'number') state.rowHeight = handRowHeight(next.rowHeight);
      this.report(state);
      if (!run) this.end('move');
    });
  }
  begin(kind: ViewRun, by: MovedBy = 'person'): boolean {
    if (this.#hold && (kind === 'wheel' || kind === 'back' || kind.startsWith('key:'))) return false;
    this.cancelHold();
    this.#begin(kind, by);
    return true;
  }
  #begin(kind: ViewRun, by: MovedBy = 'person'): void {
    this.during(() => {
      let run = this.#run;
      if (kind === 'move' || kind === 'back' || run?.kind !== kind || run.by !== by) {
        if (kind !== 'overview') this.#followOverview = false;
        this.end();
        const state = this.#read();
        run = { kind, by, before: this.#effective() };
        this.#run = run;
        this.#target?.activityChanged?.();
        if (kind !== 'reveal') this.#notice('start', by, state);
      }
      if (kind === 'wheel') {
        clearTimeout(run.timer);
        run.timer = setTimeout(() => this.end('wheel'), WHEEL_REST_MS);
      }
    });
  }
  end(kind?: ViewRun, record = true): void {
    this.during(() => {
      const run = this.#run;
      if (!run || (kind !== undefined && kind !== run.kind)) return;
      this.#run = null;
      this.#target?.activityChanged?.();
      clearTimeout(run.timer);
      const state = this.#read();
      const step = record && this.#stepFor(run);
      if (step) this.#history.record(step);
      if (run.kind !== 'reveal') this.#notice('end', run.by, state);
      this.refreshSteps();
    });
  }
  endKey(code?: string): void {
    const kind = this.#run?.kind;
    if (kind?.startsWith('key:') && (code === undefined || kind === `key:${code}`)) this.end(kind);
  }
  /** A single attachment owns a draft until it releases it or gives back its starting view. */
  #take(kind: HoldKind, restore: () => void, release: () => void): ViewHold | undefined {
    if (this.#hold) return;
    let started = false;
    const hold = {
      kind,
      start: () => {
        if (this.#hold !== hold) return false;
        if (!started) {
          started = true;
          if (kind !== 'mark') this.#begin(kind);
        }
        if (kind === 'overview') this.#followOverview = true;
        return this.#hold === hold;
      },
      finish: (cancel: boolean) => this.during(() => {
        if (this.#hold !== hold) return;
        this.#hold = null;
        this.#target?.activityChanged?.();
        release();
        if (started && cancel) {
          if (kind === 'overview') this.#followOverview = true;
          restore();
        }
        if (kind === 'mark') return;
        if (started) this.end(kind, !cancel);
        else this.refreshSteps();
      }),
    };
    this.#hold = hold;
    this.#target?.activityChanged?.();
    return hold;
  }
  cancelHold(kind?: HoldKind): boolean {
    const hold = this.#hold;
    if (!hold || (kind !== undefined && hold.kind !== kind)) return false;
    hold.finish(true);
    return true;
  }
  /** A successful reveal reports each call, while the run keeps the first call's undo origin. */
  reveal(by: MovedBy, apply: () => void, step: boolean): void {
    this.during(() => {
      if (step) this.end('reveal');
      this.begin('reveal', by);
      this.#notice('start', by, this.#read());
      try {
        apply();
      } finally {
        this.#notice('end', by, this.#read());
        if (step) this.end('reveal');
        else this.refreshSteps();
      }
    });
  }
  #read() {
    const state = this.#target?.read() ?? this.#state;
    this.#state = state;
    return state;
  }
  #effective(saved?: TimelineViewState) {
    return this.#target?.effective(saved) ?? saved ?? this.#state;
  }
  #stepFor(run: Run, current = () => this.#effective()) {
    if (run.by !== 'person' || run.kind === 'back') return;
    return stepFor(this.#shown, run.before, current(), run.kind, this.limits?.domain, this.#effective(run.before));
  }
  #restore(step: ViewStep<RowKey>, current: () => TimelineViewState): Partial<TimelineViewState> | undefined {
    const rows = step.rows?.owner === this.#shown ? step.rows.before : undefined;
    if (step.time === undefined && !rows) return;
    const now = current();
    const saved = this.#effective({ ...now, ...rows, time: step.time === undefined ? now.time : step.time });
    const time = step.time !== undefined && timeChanged(saved.time, now.time, this.limits?.domain);
    const height = rows && saved.rowHeight !== now.rowHeight;
    const top = rows && saved.topRowId !== now.topRowId;
    if (time || height || top) return {
      ...(time && { time: saved.time }),
      ...(height && { rowHeight: saved.rowHeight }),
      ...(top && { topRowId: rows.topRowId }),
    };
  }
  #canGoBack(): boolean {
    const run = this.#run;
    const draft = run?.kind === 'drag' || run?.kind === 'overview';
    let state: TimelineViewState | undefined;
    const current = () => state ??= this.#effective(draft ? run.before : undefined);
    // Undo can finish an open run first. A draft supplies its own step only when it is committed.
    return Boolean(run && !draft && this.#stepFor(run, current)) ||
      this.#history.has(step => step.action ? !step.action.signal.aborted : this.#restore(step, current) !== undefined);
  }
  refreshSteps() { this.#undo.send(undefined); }
  recordUndo(undo: () => void, signal: AbortSignal, id?: symbol) {
    this.end();
    const step = { action: { id, undo, signal } };
    this.#history.record(step);
    this.refreshSteps();
    return () => { this.#undoAction(saved => saved === step); };
  }
  undoRecorded(id: symbol) {
    return this.#undoAction(saved => saved.action?.id === id);
  }
  undo(): boolean {
    if (this.#target?.goBack) return this.#target.goBack();
    if (this.#hold) return false;
    const next = this.back();
    if (!next) return false;
    if (next.time !== undefined || next.topRowId !== undefined || next.rowHeight !== undefined) {
      this.setShown(next, { by: 'person' });
    }
    return true;
  }
  #undoAction(matches: (step: ViewStep<RowKey>) => boolean) {
    const action = this.#history.take(step => !!step.action && !step.action.signal.aborted && matches(step))?.action;
    if (!action) return false;
    action.undo();
    this.refreshSteps();
    return true;
  }
  back(): Partial<TimelineViewState> | undefined {
    if (this.#hold) return;
    this.end();
    let now: TimelineViewState | undefined;
    const current = () => now ??= this.#effective();
    let next: Partial<TimelineViewState> | undefined;
    const before = this.#history.back(saved => {
      if (saved.action) return saved.action.signal.aborted ? 'unchanged' : 'visible';
      next = this.#restore(saved, current);
      if (next) return 'visible';
      const rows = saved.rows;
      return rows && rows.owner !== this.#shown && rowsChanged(rows.before, this.#rowSet(rows.owner).state, true) ? 'hidden' : 'unchanged';
    });
    if (before?.action) {
      before.action.undo();
      this.refreshSteps();
      return {};
    }
    if (before?.rows && before.rows.owner !== this.#shown) {
      const { owner, before: rows } = before.rows;
      const set = this.#rowSet(owner);
      this.#keepRows(set, { ...set.state, rowHeight: rows.rowHeight });
      set.undoTop = rows.topRowId;
    }
    this.refreshSteps();
    return next;
  }
  revealBar(barId: string, { by = 'code', step = false, row }: RevealOptions = {}, key = this.#own): boolean {
    return key === this.#shown && (this.#target?.revealBar(barId, by, step, row) ?? false);
  }
  showRange(range: readonly [number, number], key = this.#own): boolean {
    return key === this.#shown && (this.#target?.showRange?.(range) ?? false);
  }
  onMove(listener: (move: TimelineMove) => void): () => void { return this.#moves.subscribe(listener); }
  /** What stands now. A timeline that goes away before its next frame leaves it so; the listeners hear of it with that frame. */
  keep(state: TimelineViewState): void {
    this.#state = state;
    this.refreshSteps();
    this.#checkMarkDomain();
  }
  /** The part of the top row, and any row request to resolve when a box returns. */
  get place(): RowPlace { return this.#rowSet(this.#shown).place; }
  get handHeight(): number { return this.#rowSet(this.#shown).handHeight; }
  takeUndoTop(): string | null | undefined {
    const top = this.#rowSet(this.#shown).undoTop;
    this.#rowSet(this.#shown).undoTop = undefined;
    return top;
  }
  /** Tell every listener about the completed change before telling them about changes a listener made. */
  during<T>(run: () => T): T {
    this.#changing++;
    try {
      return run();
    } finally {
      this.#changing--;
      if (!this.#changing && !this.#telling && this.#pendingMoves.length) {
        this.#telling = true;
        for (const move of this.#pendingMoves) this.#moves.send(move);
        this.#pendingMoves.length = 0;
        this.#telling = false;
      }
    }
  }
  #notice(phase: TimelineMove['phase'], by: MovedBy, state: TimelineViewState) {
    this.#pendingMoves.push({ phase, by, state });
  }
  subscribe(listener: ReportListener, { when }: { when: 'frame' | 'settled' }): () => void {
    return this.#listeners[when].subscribe(({ state, range }) => listener(state, range));
  }
  /** The one way out of the store, unmounted or replaced: the gesture ends and the place is handed over. */
  #leave(queryChanged = false) {
    if (!this.#attachment) return;
    this.#hold?.finish(this.#hold.kind === 'mark' || queryChanged);
    const place = this.#attachment.target.leave?.();
    this.end();
    if (place) this.#rowSet(this.#shown).place = place;
  }
  /** Only the latest attachment can publish. When it leaves, the view stands alone until an explicit attachment. */
  attach(target: ViewTarget, revision?: string, handle: TimelineView = this) {
    const key = handle instanceof SharingView ? handle.key : this.#own;
    const attachment = { target };
    const publish = <T>(run: () => T) => this.#attachment === attachment ? run() : undefined;
    this.during(() => {
      const outgoing = this.#target;
      this.#leave(revision !== undefined && this.#revision !== null && revision !== this.#revision);
      const copy = outgoing?.continueOn && new TimelineViewStore(this.initial);
      if (copy) {
        copy.#state = this.#state;
        copy.#reported = copy.#settled = this.#snapshot(this.#state);
        copy.#rowSet(copy.#own).place = this.place;
        copy.#revision = this.#revision;
        copy.#rowSet(copy.#own).handHeight = this.handHeight;
        copy.#mark = this.#mark;
      }
      if (revision !== undefined) this.revision = revision;
      const rows = this.#rowSet(key);
      // Same-row-set replacement keeps the usual visible place at the top of the row.
      // A different row set keeps its fractional place until its saved row can be checked.
      if (key === this.#shown && rows.place.wasVisible && rows.undoTop === undefined) {
        rows.place = { part: 0, wanted: null };
      }
      this.#show(key);
      this.#attachment = attachment;
      this.#checkMarkDomain();
      if (copy) outgoing.continueOn?.(copy);
    });
    return {
      take: (kind: Exclude<HoldKind, 'mark'>, restore: () => void, release: () => void) =>
        publish(() => this.#take(kind, restore, release)),
      takeMark: (release: () => void) => publish(() => {
        const before = this.#mark, revision = this.#revision;
        return this.#take('mark', () => publish(() => {
          if (this.#revision === revision) this.setMark(before !== null && this.#containsMark(before) ? before : null);
        }), release);
      }),
      setMark: (mark: number | null) => publish(() => this.setMark(mark)),
      cancelHold: (kind?: HoldKind) => publish(() => this.cancelHold(kind)) ?? false,
      keep: (state: TimelineViewState) => publish(() => this.keep(state)),
      begin: (kind: ViewRun, by?: MovedBy) => publish(() => this.begin(kind, by)),
      end: (kind?: ViewRun, record?: boolean) => publish(() => this.end(kind, record)),
      endKey: (code?: string) => publish(() => this.endKey(code)),
      reveal: (by: MovedBy, apply: () => void, step: boolean) => publish(() => this.reveal(by, apply, step)),
      back: () => publish(() => this.back()),
      report: (state: TimelineViewState, range?: ViewRange) => publish(() => this.report(state, range)),
      reportPlot: (plot: TimelinePlotBox | null) => publish(() => this.#reportPlot(plot)),
      settle: (state: TimelineViewState, plot?: TimelinePlotBox | null) => publish(() => this.#settle(state, plot)),
      revise: (next: string) => publish(() => { this.revision = next; }),
      detach: () => publish(() => this.during(() => {
        this.#leave();
        this.#attachment = null;
        this.#plot = null;
        this.#commitSettled(this.#snapshot(this.#state));
        this.#notifyPlot(null);
      })),
    };
  }
  /** The effective time at the last settlement. Without a timeline or a time range, the scatter pads its points. */
  get settledTime(): ViewRange { return this.#settled.range; }
  /** The moving time range: `null` with a mounted timeline means its whole domain; without one, `null` (padded points). */
  get movingTime(): readonly [number, number] | null { return this.#state.time ?? this.#target?.limits().domain ?? null; }
  /** Subscribes to the store's settled period (rest end, timeline attach/detach, revision reset). Internal to the store. */
  subscribeSettled(listener: Listener): () => void {
    return this.#settledListeners.subscribe(listener);
  }
  /** Commits a lifecycle state (timeline attach or revision reset) as both moving and settled, optionally with its plot box. */
  #settle(state: TimelineViewState, plot?: TimelinePlotBox | null): void {
    this.#followOverview = false;
    this.keep(state);
    if (plot !== undefined) this.#plot = plot;
    this.#commitSettled(this.#snapshot(state));
    if (plot !== undefined) this.#notifyPlot(plot);
  }
  /** The mounted timeline's domain and `leastSpan`, or `null` when none is mounted. */
  get limits(): TimelineTimeLimits | null { return this.#target?.limits() ?? null; }
  /** The mounted timeline's drawing area on screen, or `null` when none is mounted. */
  get plot(): TimelinePlotBox | null { return this.#plot; }
  #reportPlot(next: TimelinePlotBox | null): void {
    const last = this.#plot;
    if (last === null && next === null) return;
    if (last && next && last.boxLeft === next.boxLeft && last.boxWidth === next.boxWidth && last.plotLeft === next.plotLeft && last.plotWidth === next.plotWidth
      && last.raster?.columns === next.raster?.columns && last.raster?.ratio === next.raster?.ratio) return;
    this.#plot = next;
    this.#notifyPlot(next);
  }
  #notifyPlot(plot: TimelinePlotBox | null): void {
    if (this.#plot === plot) this.#plotListeners.send(plot);
  }
  subscribePlot(listener: PlotListener): () => void {
    return this.#plotListeners.subscribe(listener);
  }
  /** Every mounted timeline of the view, for as long as it is mounted. Returns the way to leave. */
  onEscape(target: EscapeTarget): () => void {
    this.#escapes.add(target);
    return () => { this.#escapes.delete(target); };
  }
  /** For a host that takes Escape before a timeline sees it: ends one thing, a drag before anything else. False when there was nothing to end. */
  escape(local?: EscapeTarget): boolean {
    const mounted = local ? [local] : [...this.#escapes];
    if (mounted.some(target => target.endDrag()) || (!local && this.cancelHold('mark'))) return true;
    const focused = mounted.find(target => target.markFocused?.());
    if (focused?.endMark?.()) return true;
    if (mounted.some(target => target.endPlace())) return true;
    const own = mounted.find(target => target.focused?.());
    return own ? own.endMark?.() ?? false : mounted.some(target => target.endMark?.());
  }
  /** What the last frame showed. */
  report(state: TimelineViewState, range = state.time ?? this.limits?.domain ?? null): void {
    const followOverview = this.#followOverview;
    this.#followOverview = false;
    const report = { state, range };
    const told = sameReport(this.#reported, report);
    this.keep(state);
    if (told && sameReport(this.#settled, report)) return;
    this.#settledListeners.stop();
    if (!told) {
      this.#reported = report;
      this.#listeners.settled.stop();
      if (this.#timer !== null) { clearTimeout(this.#timer); this.#timer = null; }
    }
    // An unchanged frame joins the running rest. Internal settlement finishes before public listeners run.
    this.#settleOwed = true;
    this.#timer ??= setTimeout(() => {
      this.#timer = null;
      if (this.#settleOwed) this.#commitSettled(report);
      if (!told && this.#reported === report) this.#listeners.settled.send(report);
    }, SETTLED_MS);
    if (followOverview) this.#commitSettled(report);
    if (!told && this.#reported === report) this.#listeners.frame.send(report);
  }
}

const sameRange = (a: ViewRange, b: ViewRange) => a?.[0] === b?.[0] && a?.[1] === b?.[1];
const sameReport = (a: ViewReport | null, b: ViewReport) => a !== null &&
  sameRange(a.range, b.range) && sameRange(a.state.time, b.state.time) &&
  a.state.topRowId === b.state.topRowId && a.state.rowHeight === b.state.rowHeight;

type TimelineViewOptions = { tabKey?: string; tabRevision?: string | null } & (
  | { initial?: Partial<TimelineViewState>; timeOf?: undefined }
  | { initial?: Partial<ViewRows> & { time?: never }; timeOf: TimelineView }
);

/** A view that lives with its caller or main tab, with optional shared time and local rows. */
export function useTimelineView(options: TimelineViewOptions = {}): TimelineView {
  return useKeptTimelineView(options, () => undefined).view;
}

/** Keeps consumer display state together with the view and its undo history. Null revision clears the live tab slot. */
export function useTimelineViewWithState<T>(options: TimelineViewOptions, createState: (view: TimelineView) => T): {
  view: TimelineView; state: T;
} {
  return useKeptTimelineView(options, createState);
}

function useKeptTimelineView<T>({ initial, tabKey, tabRevision, timeOf }: TimelineViewOptions, createState: (view: TimelineView) => T) {
  type Value = { timeOf: TimelineView | undefined; tabRevision: string | null | undefined; view: TimelineView; state: T };
  const display = useTabDisplay<Value>(`timeline-view:${tabKey ?? ''}`);
  const owner = tabKey === undefined ? undefined : display?.keep;
  const create = (restoreTab: boolean) => {
    const left = restoreTab && owner ? display?.left : undefined;
    if (tabRevision !== null && left && left.timeOf === timeOf && left.tabRevision === tabRevision) return { owner, value: left };
    const view = timeOf ? storeOf(timeOf).share(initial) : new TimelineViewStore(initial);
    const value = { timeOf, tabRevision, view, state: createState(view) };
    return { owner, value };
  };
  const [kept, setKept] = useState(() => create(true));
  if (kept.owner !== owner || kept.value.timeOf !== timeOf || kept.value.tabRevision !== tabRevision) {
    setKept(create(kept.owner !== owner));
  }
  useLayoutEffect(() => { owner?.(tabRevision === null ? undefined : kept.value); }, [owner, tabRevision, kept.value]);
  return kept.value;
}
/** Whether the view's existing history can take a step back. */
export function useTimelineCanUndo(view: TimelineView): boolean {
  const { steps } = storeOf(view);
  return useSyncExternalStore(steps.subscribe, steps.canGoBack, steps.canGoBack);
}

export function storeOf(view: TimelineView): TimelineViewStore {
  if (view instanceof TimelineViewStore) return view;
  if (view instanceof SharingView) return view.store;
  throw new Error('Timeline: `view` must come from useTimelineView');
}
/** Escape for a timeline inside a part of the shell that takes the key first; see `TimelineViewStore.escape`. */
export const escapeTimeline = (view: TimelineView): boolean => storeOf(view).escape();
