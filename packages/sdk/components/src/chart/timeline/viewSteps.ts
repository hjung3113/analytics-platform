import type { TimelineViewState } from './timelineView';

function sameTime(a: TimelineViewState['time'], b: TimelineViewState['time']) {
  if (!a || !b) return a === b;
  const tolerance = Math.max((a[1] - a[0]) * 1e-6, 1e-3);
  return Math.abs(a[0] - b[0]) <= tolerance && Math.abs(a[1] - b[1]) <= tolerance;
}

export function changed(before: TimelineViewState, after: TimelineViewState, trackTop: boolean, domain: TimelineViewState['time'] = null) {
  return !sameTime(before.time ?? domain, after.time ?? domain) || before.rowHeight !== after.rowHeight || (trackTop && before.topRowId !== after.topRowId);
}

export class ViewSteps {
  #steps: TimelineViewState[] = [];
  #available = false;
  #listeners = new Set<() => void>();

  canGoBack = () => this.#available;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  refresh(differs: (saved: TimelineViewState) => boolean, provisional = false) {
    let available = provisional;
    for (let index = this.#steps.length - 1; !available && index >= 0; index--) {
      const step = this.#steps[index];
      available = step !== undefined && differs(step);
    }
    if (this.#available === available) return;
    this.#available = available;
    for (const listener of this.#listeners) listener();
  }

  record(before: TimelineViewState) {
    this.#steps.push(before);
    if (this.#steps.length > 30) this.#steps.shift();
  }

  back(differs: (saved: TimelineViewState) => boolean): TimelineViewState | undefined {
    while (this.#steps.length) {
      const before = this.#steps.pop();
      if (before && differs(before)) return before;
    }
  }

  clear() {
    this.#steps = [];
  }
}

export function difference(before: TimelineViewState, now: TimelineViewState, domain: TimelineViewState['time'] = null): Partial<TimelineViewState> {
  return {
    ...(!sameTime(before.time ?? domain, now.time ?? domain) && { time: before.time }),
    ...(before.rowHeight !== now.rowHeight && { rowHeight: before.rowHeight }),
    ...(before.topRowId !== now.topRowId && { topRowId: before.topRowId }),
  };
}
