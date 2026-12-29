import { actionOf, type ChartKeymap } from '../input/chartKeymap';
import type { TimelineGesture, TimelinePart } from './timelineGestures';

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
