import { itemAt } from '../../itemAt';
import type { TimelineViewState, ViewRun } from './timelineView';

type Time = TimelineViewState['time'];
export type ViewRows = Omit<TimelineViewState, 'time'>;
export type ViewStep<Owner> = {
  time?: Time;
  rows?: { owner: Owner; before: ViewRows };
  action?: { id?: symbol; undo: () => void; signal: AbortSignal };
};

function sameTime(a: Time, b: Time) {
  if (!a || !b) return a === b;
  const tolerance = Math.max((a[1] - a[0]) * 1e-6, 1e-3);
  return (
    Math.abs(a[0] - b[0]) <= tolerance && Math.abs(a[1] - b[1]) <= tolerance
  );
}

export function timeChanged(before: Time, now: Time, domain: Time = null) {
  return !sameTime(before ?? domain, now ?? domain);
}

export function rowsChanged(
  before: ViewRows,
  now: ViewRows,
  trackTop: boolean,
) {
  return (
    before.rowHeight !== now.rowHeight ||
    (trackTop && before.topRowId !== now.topRowId)
  );
}

export function stepFor<Owner>(
  owner: Owner,
  before: TimelineViewState,
  now: TimelineViewState,
  kind: ViewRun,
  domain: Time = null,
  effectiveBefore = before,
): ViewStep<Owner> | undefined {
  const time = timeChanged(effectiveBefore.time, now.time, domain);
  const trackTop = kind === 'move' || kind === 'reveal';
  if (!time && !rowsChanged(effectiveBefore, now, trackTop)) return;
  return {
    ...(time && { time: before.time }),
    ...(rowsChanged(effectiveBefore, now, trackTop || kind === 'drag') && {
      rows: {
        owner,
        before: { rowHeight: before.rowHeight, topRowId: before.topRowId },
      },
    }),
  };
}

export class ViewSteps<Owner> {
  #steps: ViewStep<Owner>[] = [];

  has(visible: (step: ViewStep<Owner>) => boolean) {
    for (let index = this.#steps.length - 1; index >= 0; index--) {
      if (visible(itemAt(this.#steps, index))) return true;
    }
    return false;
  }

  record(step: ViewStep<Owner>) {
    this.#steps.push(step);
    if (this.#steps.length > 30) this.#steps.shift();
  }

  take(matches: (step: ViewStep<Owner>) => boolean) {
    for (let index = this.#steps.length - 1; index >= 0; index--) {
      const step = itemAt(this.#steps, index);
      if (!matches(step)) continue;
      this.#steps.splice(index, 1);
      return step;
    }
  }

  back(
    classify: (step: ViewStep<Owner>) => 'visible' | 'hidden' | 'unchanged',
  ): ViewStep<Owner> | undefined {
    for (let index = this.#steps.length - 1; index >= 0; index--) {
      const step = itemAt(this.#steps, index);
      const kind = classify(step);
      if (kind === 'hidden') continue;
      this.#steps.splice(index, 1);
      if (kind === 'visible') return step;
    }
  }

  clear() {
    this.#steps = [];
  }
}
