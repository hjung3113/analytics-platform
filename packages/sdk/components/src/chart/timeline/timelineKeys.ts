import { actionOf, type ChartKeymap } from '../input/chartKeymap';
import { OVERVIEW_KEYS } from '../input/chartActions';
import { bindingLabel } from '../input/chartBinding';
import type { OverviewGrip, TimelineGesture, TimelinePart } from './timelineGestures';

/** Range adjustments at the overview's single focus stop. The chart's other bindings still bubble. */
export function overviewArrow(event: KeyboardEvent): { direction: number; grip: OverviewGrip } | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.keyCode === 229) return;
  const key = `${event.shiftKey ? 'Shift+' : ''}${event.code}`;
  for (const grip of ['window', 'start', 'end'] as const) {
    const bindings: { earlier: readonly string[]; later: readonly string[] } = OVERVIEW_KEYS[grip];
    if (bindings.earlier.includes(key)) return { grip, direction: -1 };
    if (bindings.later.includes(key)) return { grip, direction: 1 };
  }
}

export function overviewKeyLabels(lang: 'ko' | 'en') {
  const label = (grip: 'start' | 'end') =>
    [OVERVIEW_KEYS[grip].earlier[0], OVERVIEW_KEYS[grip].later[0]].map(key => bindingLabel(key, lang)).join(' / ');
  return { start: label('start'), end: label('end') };
}

export function timelineGesture(event: WheelEvent | PointerEvent, part: TimelinePart, keymap: ChartKeymap, held: string | null): TimelineGesture | null {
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
  return action === 'range.pick' || action === 'view.drag' ? action : 'press';
}
