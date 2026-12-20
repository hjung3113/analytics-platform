import { memo, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { programmaticFocus } from './programmaticFocus';

/**
 * A panel owns its portal container for its lifetime. The group's content slot
 * only owns its position. Attaching before the body commits makes the first
 * body layout effect run in the final slot, including in a nested workspace.
 */
export const RetainedPanel = memo(function RetainedPanel({ slot, children }: {
  slot: () => HTMLElement | undefined;
  children: ReactNode;
}) {
  const [node] = useState(() => {
    const element = document.createElement('div');
    element.className = 'dv-render-overlay';
    return element;
  });
  return createPortal(<><Attach node={node} slot={slot} />{children}</>, node);
});

function Attach({ node, slot }: { node: HTMLElement; slot: () => HTMLElement | undefined }) {
  useLayoutEffect(() => () => { node.remove(); }, [node]);
  useLayoutEffect(() => {
    const target = slot();
    if (target === node.parentElement) return;
    if (!target) { node.remove(); return; }
    const parent = target as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
    if (node.isConnected && parent.moveBefore) {
      parent.moveBefore(node, null);
      return;
    }
    const focus = node.contains(document.activeElement) ? document.activeElement : null;
    target.append(node);
    if (focus instanceof HTMLElement) programmaticFocus(() => focus.focus({ preventScroll: true }));
  });
  return null;
}
