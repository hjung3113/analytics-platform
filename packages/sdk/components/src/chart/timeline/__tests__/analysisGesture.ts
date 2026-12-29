import type { GestureOf } from '../timelineGestures';

/** Original analysis policy used by the standalone host test scene. */
export const analysisGesture: GestureOf = (event, part) => {
  if (part === 'axis') return null;
  const isMainKey = event.ctrlKey || event.metaKey;
  if (event.type === 'wheel') return isMainKey ? event.shiftKey ? 'rows.zoom' : 'time.zoom' : event.shiftKey ? 'time.pan' : null;
  return event.button !== 0 || part !== 'plot' ? null : event.shiftKey ? 'view.drag' : 'range.pick';
};
