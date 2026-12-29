import { actionOf, type ChartKeymap } from '../input/chartKeymap';
import type { OverviewGrip, TimelineGesture, TimelinePart } from './timelineGestures';

/** Range adjustments at the overview's single focus stop. The chart's other bindings still bubble. */
export function overviewArrow(event: KeyboardEvent): { direction: number; grip: OverviewGrip } | undefined {
  if (event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229 || (event.shiftKey && event.altKey)) return;
  if ((event.shiftKey || event.altKey) && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const direction = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1
    : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : 0;
  if (!direction) return;
  return { direction, grip: event.shiftKey ? 'start' : event.altKey ? 'end' : 'window' };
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
