type ModifierEvent = { altKey?: boolean; getModifierState?: (key: string) => boolean };

/** True when Alt is active without AltGraph. */
export function isPlainAlt(event: ModifierEvent): boolean {
  return Boolean(event.altKey) && event.getModifierState?.('AltGraph') !== true;
}

/** Next Alt state for a keydown/keyup event, or undefined when the event is not a plain Alt transition. */
export function altKeyTransition(event: KeyboardEvent): boolean | undefined {
  if (event.key !== 'Alt' || event.getModifierState?.('AltGraph') === true) return undefined;
  return event.type === 'keydown' ? true : isPlainAlt(event);
}

export type SnapHit<M> = { time: number; mark: M };

/** One pointer place resolved from a single drawn frame. */
export type SnapPoint<M> = { rawTime: number; hit: SnapHit<M> | null };

/** The anchor fixed at press: keeps its raw time, chosen time, and optional mark. */
export type SnapAnchor<M> = { rawTime: number; time: number; mark: M | null };

/** The resolved draft for a drag: the two endpoints (in drag order) and the two optional marks. */
export type SnapDraft<M> = { range: [number, number]; marks: readonly [M | null, M | null] };

/** What the scene gives the host for bar-edge snapping; `M` stays opaque to the host. */
export type TimelineRangeSnap<M = unknown> = {
  enabled: () => boolean;
  /** Whether holding Alt lets the ends go free: not where Alt is part of the range drag itself. */
  altFrees: () => boolean;
  /** Resolves one pointer position from the single current drawn frame. Returns null if no frame is drawn. */
  point: (clientX: number, clientY: number, snap: boolean) => SnapPoint<M> | null;
  show: (anchor: M | null, moving: M | null) => void;
};

/**
 * Resolves a moving point against the press anchor into `{ range, marks }`.
 * When both ends would be equal: first the moving end lets go and takes its pointer time;
 * if still equal, the anchor lets go too and takes its press raw time. An end that let go has no mark.
 * Returns null when every proposed endpoint coincides (no zero-width draft).
 */
export function resolveSnapDraft<M>(anchor: SnapAnchor<M>, moving: SnapPoint<M>): SnapDraft<M> | null {
  let aTime = anchor.time;
  let aMark = anchor.mark;
  let mTime = moving.hit ? moving.hit.time : moving.rawTime;
  let mMark = moving.hit ? moving.hit.mark : null;
  if (mTime === aTime) {
    mTime = moving.rawTime;
    mMark = null;
  }
  if (mTime === aTime) {
    aTime = anchor.rawTime;
    aMark = null;
  }
  if (mTime === aTime) return null;
  return { range: [aTime, mTime], marks: [aMark, mMark] };
}

export type SnapSession<M> = {
  move: (clientX: number, clientY: number, altHeld: boolean) => [number, number] | null;
  release: (clientX: number, clientY: number, altHeld: boolean) => [number, number] | null;
  end: () => void;
};

export function createSnapSession<M>(
  snap: TimelineRangeSnap<M>,
  press: { clientX: number; clientY: number; altHeld: boolean },
  onDraft: (range: [number, number]) => void,
  during: <T>(run: () => T) => T,
): SnapSession<M> | null {
  const altFrees = snap.altFrees();
  const first = snap.point(press.clientX, press.clientY, !(altFrees && press.altHeld));
  if (!first) return null;
  const anchor: SnapAnchor<M> = {
    rawTime: first.rawTime,
    time: first.hit ? first.hit.time : first.rawTime,
    mark: first.hit ? first.hit.mark : null,
  };
  let lastX = press.clientX;
  let lastY = press.clientY;
  let altHeld = press.altHeld;
  let moved = false;
  let draft: SnapDraft<M> | null = null;
  let ended = false;

  function apply(clientX: number, clientY: number, alt: boolean): [number, number] | null {
    const moving = snap.point(clientX, clientY, !(altFrees && alt));
    if (!moving) return null;
    const next = resolveSnapDraft(anchor, moving);
    if (!next) return null;
    draft = next;
    snap.show(draft.marks[0], draft.marks[1]);
    return draft.range;
  }

  function onAlt(event: KeyboardEvent) {
    if (ended) return;
    const nextAlt = altKeyTransition(event);
    if (nextAlt === undefined) return;
    event.preventDefault();
    if (nextAlt === altHeld) return;
    altHeld = nextAlt;
    if (moved) {
      during(() => {
        const range = apply(lastX, lastY, altHeld);
        if (range) onDraft(range);
      });
    }
  }

  if (altFrees) {
    window.addEventListener('keydown', onAlt, true);
    window.addEventListener('keyup', onAlt, true);
  }

  return {
    move(clientX, clientY, alt) {
      moved = true;
      lastX = clientX;
      lastY = clientY;
      altHeld = alt;
      return apply(clientX, clientY, altHeld);
    },
    release(clientX, clientY, alt) {
      if (!draft || clientX !== lastX || clientY !== lastY) {
        const range = apply(clientX, clientY, alt);
        if (range) return range;
      }
      return draft ? draft.range : null;
    },
    end() {
      if (ended) return;
      ended = true;
      window.removeEventListener('keydown', onAlt, true);
      window.removeEventListener('keyup', onAlt, true);
      snap.show(null, null);
    },
  };
}

export type SnapTagInput = {
  box: { x: number; y: number; width: number; height: number };
  edge: 'start' | 'end';
  edgeX: number;
  text: string;
  w: number;
  h: number;
};

export type PlacedSnapTag = {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

function clamp(value: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, value));
}

function rectsOverlap(a: PlacedSnapTag, b: PlacedSnapTag) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * Places 1 or 2 snap edge tags inside `[plotLeft + 1, plotRight - 1]` × `[1, plotHeight - 1]` without overlapping each other.
 * When two tags collide: tries side-by-side first; if they do not fit side-by-side, places one above and one below the bar,
 * and at the first or last row places them on one line each.
 */
export function placeSnapTags(
  tags: readonly SnapTagInput[],
  plotLeft: number,
  plotRight: number,
  plotHeight: number,
  gap: number,
): PlacedSnapTag[] {
  const minX = plotLeft + 1;
  const maxX = plotRight - 1;
  const minY = 1;
  const maxY = plotHeight - 1;
  const innerW = Math.max(0, maxX - minX);
  const placed: PlacedSnapTag[] = tags.map(tag => {
    const rawX = tag.edge === 'start' ? tag.edgeX - tag.w - gap : tag.edgeX + gap;
    const x = clamp(rawX, minX, Math.max(minX, maxX - tag.w));
    const aboveY = tag.box.y - tag.h - gap;
    const belowY = tag.box.y + tag.box.height + gap;
    const y = aboveY >= minY
      ? aboveY
      : belowY + tag.h <= maxY
        ? belowY
        : clamp(aboveY, minY, Math.max(minY, maxY - tag.h));
    return { text: tag.text, x, y, w: tag.w, h: tag.h };
  });
  if (placed.length < 2) return placed;
  const [p0, p1] = placed;
  const [t0, t1] = tags;
  if (!p0 || !p1 || !t0 || !t1 || !rectsOverlap(p0, p1)) return placed;

  const firstIsLeft = t0.edgeX < t1.edgeX || (t0.edgeX === t1.edgeX && t0.edge === 'start');
  const left = firstIsLeft ? p0 : p1;
  const right = firstIsLeft ? p1 : p0;
  if (left.w + gap + right.w <= innerW) {
    const leftX = clamp(Math.min(left.x, right.x - left.w - gap), minX, maxX - left.w - gap - right.w);
    left.x = leftX;
    right.x = leftX + left.w + gap;
    return placed;
  }

  const topEdge = Math.min(t0.box.y, t1.box.y);
  const bottomEdge = Math.max(t0.box.y + t0.box.height, t1.box.y + t1.box.height);
  const aboveY = topEdge - p0.h - gap;
  const belowY = bottomEdge + gap;
  if (aboveY >= minY && belowY + p1.h <= maxY) {
    p0.y = aboveY;
    p1.y = belowY;
    return placed;
  }
  if (belowY + p0.h + gap + p1.h <= maxY) {
    p0.y = Math.max(minY, belowY);
    p1.y = p0.y + p0.h + gap;
  } else if (aboveY - gap - p0.h >= minY) {
    p0.y = aboveY - gap - p0.h;
    p1.y = aboveY;
  } else {
    p0.y = minY;
    p1.y = clamp(p0.y + p0.h + gap, minY, Math.max(minY, maxY - p1.h));
  }
  return placed;
}
