import { memo, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isFocusUnclaimed } from '@ap/ui';
import { programmaticFocus } from './programmaticFocus';

const pendingFocus = new WeakMap<HTMLElement, HTMLElement>();

export function rememberRetainedFocus(group: HTMLElement) {
  const element = group.ownerDocument.activeElement;
  if (!(element instanceof HTMLElement) || !group.contains(element)) return;
  const slot = group.querySelector(':scope > [data-dock-slot]');
  // The retained child of this slot moves with the field, even if the field
  // also sits inside another retained panel in a nested dock.
  const portal = Array.from(slot?.children ?? []).find(child => child.contains(element));
  if (portal instanceof HTMLElement) pendingFocus.set(portal, element);
}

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
    const doc = node.ownerDocument;
    const active = doc.activeElement;
    if (active instanceof HTMLElement && node.contains(active)) pendingFocus.set(node, active);
    if (!target) { node.remove(); return; }
    const parent = target as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void };
    if (node.isConnected && parent.moveBefore) {
      parent.moveBefore(node, null);
    } else target.append(node);
    const focus = pendingFocus.get(node);
    pendingFocus.delete(node);
    if (focus?.isConnected && !focus.closest('[inert], [hidden]') && isFocusUnclaimed(doc)) {
      programmaticFocus(() => focus.focus({ preventScroll: true }), 'recovery');
    }
  });
  return null;
}
