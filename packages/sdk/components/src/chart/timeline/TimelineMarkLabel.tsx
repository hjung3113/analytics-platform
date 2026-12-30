import { useCallback, useId, useImperativeHandle, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type Ref, type RefObject } from 'react';
import { X } from 'lucide-react';
import { useMessages } from '@ap/kernel';
import { IconButton } from '@ap/ui';
import { MARK_KEYS } from '../input/chartActions';
import { holdPointer, releaseHeldEscape, type HeldHand } from '../input/heldHand';
import { RANGE_BRUSH_DRAG_THRESHOLD } from '../useRangeBrush';
import { CHART_MESSAGES } from '../messages';
import type { TimelineFrame } from './timelineHost';
import { markKey } from './timelineKeys';
import { dragMark, markColumn, markStep, markText } from './timelineMark';
import type { createTimelineRenderer } from './timelineRenderer';
import type { TimelineViewStore } from './timelineView';

const LABEL_WIDTH = 92;
/** The button with the room beside it that keeps the focus ring of the label whole. The pointer can cross it. */
const BUTTON_WIDTH = 32;

export type TimelineMarkHandle = {
  paint: (frame: TimelineFrame | null) => void;
  focused: () => boolean;
  clear: () => boolean;
};

export function TimelineMark({ ref, root, view, domain, input, watchGroup }: {
  ref: Ref<TimelineMarkHandle>;
  root: RefObject<HTMLElement | null>;
  view: TimelineViewStore;
  domain: readonly [number, number];
  watchGroup: (node: HTMLElement | null) => void;
  input: () => ReturnType<typeof createTimelineRenderer>['mark'] | undefined;
}) {
  const m = useMessages(CHART_MESSAGES);
  const none = m('timelineMarkNone');
  const helpId = useId();
  const line = useRef<HTMLDivElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLDivElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const frame = useRef<TimelineFrame | null>(null);
  const raf = useRef<number | null>(null);
  const hand = useRef<HeldHand | undefined>(undefined);

  const setGroup = useCallback((node: HTMLDivElement | null) => {
    group.current = node;
    watchGroup(node);
  }, [watchGroup]);
  const retire = useCallback((includeSlider: boolean) => {
    const box = group.current, active = box?.ownerDocument.activeElement;
    if (box?.contains(active ?? null) && (includeSlider || active !== label.current)) root.current?.focus({ preventScroll: true });
  }, [root]);

  const paintMark = useCallback(() => {
    const ink = line.current, box = group.current, slider = label.current, wordsNode = text.current;
    if (!ink || !box || !slider || !wordsNode) return;
    const at = frame.current, raster = at?.raster;
    const value = view.mark;
    const column = at && raster ? markColumn(value, at.view, raster) : null;
    if (column === null) retire(false);
    ink.style.visibility = column === null ? 'hidden' : 'inherit';
    box.dataset.marked = String(column !== null);
    const words = value === null ? none : markText(value, at && raster?.columns ? markStep(at.view, { columns: raster.columns, ratio: at.ratio }) : 1_000);
    const title = value === null ? '' : words;
    if (slider.title !== title) slider.title = title;
    if (!hand.current) {
      slider.setAttribute('aria-valuemin', String(domain[0]));
      slider.setAttribute('aria-valuemax', String(domain[1]));
      slider.setAttribute('aria-valuenow', String(value ?? (domain[0] + (domain[1] - domain[0]) / 2)));
      if (slider.getAttribute('aria-valuetext') !== words) slider.setAttribute('aria-valuetext', words);
    }
    if (!at || !raster?.columns) return;
    const { ratio } = at;
    const left = raster.origin / ratio, right = (raster.origin + raster.columns) / ratio;
    const x = (raster.origin + (column ?? Math.floor(raster.columns / 2))) / ratio;
    const middle = x + 0.5 / ratio;
    // On the right wherever both fit there, so that it changes side only near the end.
    const clearOnRight = Math.max(left, middle - LABEL_WIDTH / 2) + LABEL_WIDTH + BUTTON_WIDTH <= right;
    const labelLeft = Math.max(left + (clearOnRight ? 0 : BUTTON_WIDTH),
      Math.min(right - LABEL_WIDTH - (clearOnRight ? BUTTON_WIDTH : 0), middle - LABEL_WIDTH / 2));
    box.style.transform = `translateX(${labelLeft}px)`;
    box.style.setProperty('--timeline-mark-pointer', `${middle - labelLeft}px`);
    const clearLeft = clearOnRight ? LABEL_WIDTH : -BUTTON_WIDTH;
    box.style.setProperty('--timeline-mark-clear', `${clearLeft}px`);
    ink.style.transform = `translateX(${x}px)`;
    ink.style.width = `${1 / ratio}px`;
    const clock = value === null ? '' : words.slice(words.lastIndexOf(' ') + 1);
    if (wordsNode.textContent !== clock) wordsNode.textContent = clock;
  }, [view, none, domain, retire]);

  useImperativeHandle(ref, () => ({
    paint(next) {
      frame.current = next;
      if (raf.current !== null) { cancelAnimationFrame(raf.current); raf.current = null; }
      paintMark();
    },
    focused,
    clear,
  }));

  useLayoutEffect(() => {
    function request() {
      raf.current ??= requestAnimationFrame(() => { raf.current = null; paintMark(); });
    }
    const unsubscribe = view.subscribeMark(request);
    paintMark();
    return () => {
      unsubscribe();
      if (raf.current !== null) { cancelAnimationFrame(raf.current); raf.current = null; }
    };
  }, [view, paintMark]);

  useLayoutEffect(() => () => hand.current?.cancel(), [view]);
  useLayoutEffect(() => {
    const on = label.current;
    return () => releaseHeldEscape(on);
  }, []);

  function focused() {
    const box = group.current;
    return box?.contains(box.ownerDocument.activeElement) ?? false;
  }
  function clear() {
    const owner = input();
    if (!owner) return false;
    owner.cancel();
    if (owner.read() === null) return false;
    retire(true);
    owner.set(null);
    return true;
  }

  function byKeyboard() { delete group.current?.dataset.byHand; }

  function press(event: PointerEvent<HTMLDivElement>) {
    const value = view.mark, at = frame.current, raster = at?.raster, owner = input();
    if (event.button !== 0 || event.isPrimary === false || value === null || !at || !raster || !owner) return;
    const on = event.currentTarget, start = event.clientX;
    const geometry = { columns: raster.columns, ratio: at.ratio }, visibleTime = at.view;
    let moved = false;
    const move = (next: globalThis.PointerEvent) => {
      const distance = next.clientX - start;
      if (!moved && Math.abs(distance) <= RANGE_BRUSH_DRAG_THRESHOLD) return;
      moved = true;
      if (hold?.start()) owner.set(dragMark(value, distance, visibleTime, geometry));
    };
    const hold = owner.take(() => {
      const active = hand.current;
      hand.current = undefined;
      active?.cancel();
      // Cancellation may restore the previous mark immediately after the release.
      raf.current ??= requestAnimationFrame(() => { raf.current = null; paintMark(); });
    });
    if (!hold) return;
    const active = holdPointer(on, event.nativeEvent, move, up => {
      if (!hand.current) return;
      if (up) move(up);
      hold.finish(!up);
    });
    if (!active) { hold.finish(false); return; }
    hand.current = active;
    event.preventDefault();
    // As on the strip, the ring is for the keyboard: a hand sees what it holds.
    if (group.current) group.current.dataset.byHand = 'true';
    on.focus({ preventScroll: true });
  }

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    byKeyboard();
    const at = frame.current, raster = at?.raster;
    if (!at || !raster || event.key === 'Escape') return;
    if (event.target !== label.current && !MARK_KEYS.clear.includes(event.code)) return;
    const next = markKey(event.nativeEvent, at.view, { columns: raster.columns, ratio: at.ratio }, view.mark);
    if (!next) return;
    event.preventDefault();
    if (next.mark === null) clear();
    else if (!view.holding) input()?.set(next.mark);
  }

  return <div className="pointer-events-none absolute inset-0 z-10">
    <div id={helpId} className="sr-only">{m('timelineMarkKeys')}</div>
    <div ref={line} data-timeline-mark-line aria-hidden className="invisible absolute inset-y-0 left-0 bg-chart-selection-outline" />
    <div ref={setGroup} data-marked="false" onKeyDown={keyDown} className="group/time-mark absolute left-0 top-2"
      style={{ '--timeline-mark-label-width': `${LABEL_WIDTH}px` } as CSSProperties}>
      <div ref={label} role="slider" tabIndex={0} aria-label={m('timelineMark')} aria-valuetext={none}
        aria-describedby={helpId}
        onPointerDown={press} onBlur={byKeyboard}
        className="flex h-6 w-(--timeline-mark-label-width) select-none items-center justify-center rounded border border-transparent text-xs tabular-nums focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-focus-ring group-data-[by-hand=true]/time-mark:outline-none group-data-[marked=true]/time-mark:pointer-events-auto group-data-[marked=true]/time-mark:cursor-ew-resize group-data-[marked=true]/time-mark:touch-none group-data-[marked=true]/time-mark:border-chart-selection-outline group-data-[marked=true]/time-mark:bg-surface-card">
        <span ref={text} aria-hidden className="invisible group-data-[marked=true]/time-mark:[visibility:inherit]" />
      </div>
      <div aria-hidden className="invisible absolute left-(--timeline-mark-pointer) top-full -translate-x-1/2 border-x-4 border-t-4 border-x-transparent border-t-chart-selection-outline group-data-[marked=true]/time-mark:[visibility:inherit]" />
      <div className="invisible absolute left-(--timeline-mark-clear) top-1/2 flex w-8 -translate-y-1/2 justify-center group-data-[marked=true]/time-mark:group-hover/time-mark:pointer-events-auto group-data-[marked=true]/time-mark:group-hover/time-mark:[visibility:inherit] group-data-[marked=true]/time-mark:group-focus-within/time-mark:pointer-events-auto group-data-[marked=true]/time-mark:group-focus-within/time-mark:[visibility:inherit]">
        <span className="inline-flex rounded bg-surface-card">
          <IconButton label={m('timelineMarkClear')} shortcut="Delete" aria-keyshortcuts="Delete Backspace Escape" onClick={clear}>
            <X className="size-3.5" aria-hidden />
          </IconButton>
        </span>
      </div>
    </div>
  </div>;
}
