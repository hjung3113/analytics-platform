import { actionOf, type ChartKeymap } from '../input/chartKeymap';
import { MARK_KEYS, OVERVIEW_KEYS } from '../input/chartActions';
import { bindingLabel, parseBinding } from '../input/chartBinding';
import type { OverviewGrip, TimelineGesture, TimelinePart } from './timelineGestures';
import { markStep, roundMark, stepMark, type MarkGeometry } from './timelineMark';
import { isPlainAlt } from './timelineRangeSnap';

type SliderKey = Pick<KeyboardEvent, 'code'> & Partial<Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode'>>;

function sliderBinding(event: SliderKey): string | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.keyCode === 229) return;
  return `${event.shiftKey ? 'Shift+' : ''}${event.code}`;
}

/** Range adjustments at the overview's single focus stop. The chart's other bindings still bubble. */
export function overviewArrow(event: KeyboardEvent): { direction: number; grip: OverviewGrip } | undefined {
  const key = sliderBinding(event);
  if (key === undefined) return;
  for (const grip of ['window', 'start', 'end'] as const) {
    const bindings: { earlier: readonly string[]; later: readonly string[] } = OVERVIEW_KEYS[grip];
    if (bindings.earlier.includes(key)) return { grip, direction: -1 };
    if (bindings.later.includes(key)) return { grip, direction: 1 };
  }
}

/** A handled binding carries the next mark, including null to clear it. Escape also goes through the store's drag priority. */
export function markKey(event: SliderKey, view: readonly [number, number], geometry: MarkGeometry, mark: number | null): { mark: number | null } | undefined {
  const key = sliderBinding(event);
  if (key === undefined) return;
  if (MARK_KEYS.clear.includes(key)) return { mark: null };
  if (MARK_KEYS.first.includes(key)) return { mark: roundMark(view[0], view, markStep(view, geometry)) };
  if (MARK_KEYS.last.includes(key)) return { mark: roundMark(view[1], view, markStep(view, geometry)) };
  if (MARK_KEYS.earlier.includes(key)) return { mark: stepMark(mark, view, geometry, -1) };
  if (MARK_KEYS.later.includes(key)) return { mark: stepMark(mark, view, geometry, 1) };
  if (MARK_KEYS.muchEarlier.includes(key)) return { mark: stepMark(mark, view, geometry, -10) };
  if (MARK_KEYS.muchLater.includes(key)) return { mark: stepMark(mark, view, geometry, 10) };
}

export function overviewKeyLabels(lang: 'ko' | 'en') {
  const label = (grip: 'start' | 'end') =>
    [OVERVIEW_KEYS[grip].earlier[0], OVERVIEW_KEYS[grip].later[0]].map(key => bindingLabel(key, lang)).join(' / ');
  return { start: label('start'), end: label('end') };
}

/** Whether Alt can let the ends of a snapped range go free: not where the person made Alt part of the range drag. */
export const altFreesSnap = (keymap: ChartKeymap) => parseBinding(keymap.bindings.get('range.pick') ?? '')?.alt !== true;

export function timelineGesture(
  event: WheelEvent | PointerEvent,
  part: TimelinePart,
  keymap: ChartKeymap,
  held: string | null,
  rangeSnap?: 'bars',
): TimelineGesture | null {
  const { ctrlKey, metaKey, shiftKey, altKey, button } = event;
  const modifiers = { ctrlKey, metaKey, shiftKey, altKey };
  if (event.type === 'wheel') {
    if (part === 'axis') return null;
    const action = actionOf(keymap, { kind: 'wheel', ...modifiers }, held);
    return action === 'time.zoom' || action === 'rows.zoom' || action === 'both.zoom' || action === 'time.pan' ? action : null;
  }
  if (button !== 0) return null;
  if (part === 'axis') return 'time.zoom';
  if (part === 'names') return 'rows.zoom';
  const action = actionOf(keymap, { kind: 'drag', button, ...modifiers }, held);
  if (action === 'range.pick' || action === 'view.drag') return action;
  if (rangeSnap === 'bars' && isPlainAlt(event) && action === null
    && actionOf(keymap, { kind: 'drag', button, ...modifiers, altKey: false }, held) === 'range.pick') {
    return 'range.pick';
  }
  return 'press';
}
