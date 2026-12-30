import { useLayoutEffect, useState } from 'react';
import { useTabDisplay } from '@ap/kernel/host';
import { WHEEL_REST_MS } from './timelineGestures';
import { changed, difference, ViewSteps } from './viewSteps';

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
  revealBar: (barId: string, by: MovedBy) => boolean;
  read: () => TimelineViewState;
  effective: (saved?: TimelineViewState) => TimelineViewState;
  limits: () => TimelineTimeLimits;
  /** Reads the row place to keep while this timeline is still attached. */
  leave?: () => { part: number; wanted: string | null };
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
  /** Brings a bar into sight: its row, and the time only if too little of the bar is in view. False when no timeline is mounted, the bar's part of the time has not arrived, or it is on no row. */
  revealBar: (barId: string, options?: { by?: MovedBy }) => boolean;
  /** The saved view and the effective time of that frame. `settled` waits until the frame has rested. Returns the way to stop. */
  subscribe: (listener: ReportListener, options: { when: 'frame' | 'settled' }) => () => void;
  /** The start and the end of every move of the view, so that a screen can keep steps to go back to. Returns the way to stop. */
  onMove: (listener: (move: TimelineMove) => void) => () => void;
};
/** The view and what its timeline alone uses. */
export class TimelineViewStore implements TimelineView {
  #state: TimelineViewState; /** What the listeners know; `null` when the next frame has to tell them in any case. */ #reported: ViewReport | null; #settled: ViewReport; #attachment: { target: ViewTarget } | null = null; #timer: ReturnType<typeof setTimeout> | null = null;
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
  #place: { part: number; wanted: string | null } = { part: 0, wanted: null };
  #run: Run | null = null;
  #hold: (ViewHold & { kind: HoldKind }) | null = null;
  #handHeight: number;
  readonly #escapes = new Set<EscapeTarget>();
  readonly steps = new ViewSteps();
  readonly initial: TimelineViewState;
  constructor(initial: Partial<TimelineViewState> = {}) {
    this.initial = { time: null, topRowId: null, rowHeight: DEFAULT_ROW, ...initial };
    this.#state = this.initial;
    this.#reported = this.#settled = { state: this.initial, range: this.initial.time };
    this.#handHeight = this.initial.rowHeight === 'all' ? DEFAULT_ROW : this.initial.rowHeight;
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
        this.steps.clear();
        this.refreshSteps();
        this.#state = this.initial;
        this.#handHeight = this.initial.rowHeight === 'all' ? DEFAULT_ROW : this.initial.rowHeight;
        this.#settled = { state: this.initial, range: this.initial.time };
      }
      this.#revision = next;
      this.#place = { part: 0, wanted: null };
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
  get(): TimelineViewState { return this.#state; }
  get holding(): boolean { return this.#hold !== null; }
  get inputActive(): boolean {
    const kind = this.#run?.kind;
    return this.holding || kind === 'wheel' || kind?.startsWith('key:') === true;
  }
  set(next: Partial<TimelineViewState>, { by = 'code', run }: ViewSetOptions = {}): void {
    if (run === 'wheel' && this.#hold) return;
    if (this.#target) { this.#target.apply(next, by, run); return; }
    this.during(() => {
      this.begin(run ?? 'move', by);
      if (next.topRowId !== undefined) this.#place = { part: 0, wanted: null };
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
      if (record && this.#isUndoable(run, () => this.#effective())) this.steps.record(run.before);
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
  reveal(by: MovedBy, apply: () => void): void {
    this.during(() => {
      this.begin('reveal', by);
      this.#notice('start', by, this.#read());
      try {
        apply();
      } finally {
        this.#notice('end', by, this.#read());
        this.refreshSteps();
      }
    });
  }
  #read() {
    const state = this.#target?.read() ?? this.#state;
    this.#state = state;
    if (state.rowHeight !== 'all') this.#handHeight = state.rowHeight;
    return state;
  }
  #effective(saved?: TimelineViewState) {
    return this.#target?.effective(saved) ?? saved ?? this.#state;
  }
  #isUndoable(run: Run, current: () => TimelineViewState) {
    const trackTop = run.kind === 'move' || run.kind === 'reveal';
    return run.by === 'person' && run.kind !== 'back'
      && changed(this.#effective(run.before), current(), trackTop, this.limits?.domain);
  }
  refreshSteps() {
    const run = this.#run;
    const draft = run?.kind === 'drag' || run?.kind === 'overview';
    let now: TimelineViewState | undefined;
    const current = () => now ??= this.#effective(draft ? run.before : undefined);
    // Undo can finish an open run first. A draft supplies its own step only when it is committed.
    const provisional = run !== null && !draft && this.#isUndoable(run, current);
    const domain = this.limits?.domain;
    this.steps.refresh(saved => changed(this.#effective(saved), current(), true, domain), provisional);
  }
  back(): Partial<TimelineViewState> | undefined {
    if (this.#hold) return;
    this.end();
    const now = this.#effective();
    const domain = this.limits?.domain;
    const before = this.steps.back(saved => changed(this.#effective(saved), now, true, domain));
    this.refreshSteps();
    if (!before) return;
    const next = difference(this.#effective(before), now, domain);
    if (next.topRowId !== undefined) next.topRowId = before.topRowId;
    return next;
  }
  revealBar(barId: string, { by = 'code' }: { by?: MovedBy } = {}): boolean { return this.#target?.revealBar(barId, by) ?? false; }
  onMove(listener: (move: TimelineMove) => void): () => void { return this.#moves.subscribe(listener); }
  /** What stands now. A timeline that goes away before its next frame leaves it so; the listeners hear of it with that frame. */
  keep(state: TimelineViewState): void {
    this.#state = state;
    if (state.rowHeight !== 'all') this.#handHeight = state.rowHeight;
    this.refreshSteps();
    this.#checkMarkDomain();
  }
  /** The part of the top row, and any row request to resolve when a box returns. */
  get place() { return this.#place; }
  set place(next: { part: number; wanted: string | null }) { this.#place = next; }
  get handHeight(): number { return this.#handHeight; }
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
    if (place) this.#place = place;
  }
  /** Only the latest attachment can publish. When it leaves, the view stands alone until an explicit attachment. */
  attach(target: ViewTarget, revision?: string) {
    const attachment = { target };
    const publish = <T>(run: () => T) => this.#attachment === attachment ? run() : undefined;
    this.during(() => {
      const outgoing = this.#target;
      this.#leave(revision !== undefined && this.#revision !== null && revision !== this.#revision);
      const copy = outgoing?.continueOn && new TimelineViewStore(this.initial);
      if (copy) {
        copy.#state = this.#state;
        copy.#reported = copy.#settled = this.#snapshot(this.#state);
        copy.#place = this.#place;
        copy.#revision = this.#revision;
        copy.#handHeight = this.#handHeight;
        copy.#mark = this.#mark;
      }
      this.#attachment = attachment;
      if (revision !== undefined) this.revision = revision;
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
      reveal: (by: MovedBy, apply: () => void) => publish(() => this.reveal(by, apply)),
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

/** A view that lives with its caller, or with its live main tab when given a per-screen key. */
export function useTimelineView({ initial, tabKey }: { initial?: Partial<TimelineViewState>; tabKey?: string } = {}): TimelineView {
  const display = useTabDisplay<TimelineViewStore>(`timeline-view:${tabKey ?? ''}`);
  const owner = tabKey === undefined ? undefined : display?.keep;
  const create = () => ({ owner, store: (owner && display?.left) || new TimelineViewStore(initial) });
  const [kept, setKept] = useState(create);
  if (kept.owner !== owner) setKept(create());
  useLayoutEffect(() => { owner?.(kept.store); }, [owner, kept.store]);
  return kept.store;
}
export function storeOf(view: TimelineView): TimelineViewStore {
  if (view instanceof TimelineViewStore) return view;
  throw new Error('Timeline: `view` must come from useTimelineView');
}
/** Escape for a timeline inside a part of the shell that takes the key first; see `TimelineViewStore.escape`. */
export const escapeTimeline = (view: TimelineView): boolean => storeOf(view).escape();
