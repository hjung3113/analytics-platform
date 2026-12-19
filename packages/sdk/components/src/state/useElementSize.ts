import { useCallback, useLayoutEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { observeDockPanelGeometry } from '../dock/panelGeometry';

type ElementSize = { width: number; height: number };
/** A size belongs to the element it was read from: after the host is replaced, the old host's size is not the new one's. */
type ObservedSize = ElementSize & { node: HTMLElement };

/**
 * The content box of the element the returned `ref` is attached to, in px, kept current by a `ResizeObserver`; null until measured or
 * while `enabled` is false. Used by the `fill` chart size (height) and table toolbar fit (width). `atAttach` also reads the box when the
 * element attaches, so a chart sized by its container knows that size in the commit it mounts in and draws once (#4426).
 */
export function useElementSize(enabled = true, dockFit = false, atAttach = false): { ref: (node: HTMLElement | null) => void; width: number | null; height: number | null } {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [attached, setAttached] = useState<ElementSize | null>(null);
  const size = useObservedElementSize(node, { enabled, dockFit });
  // Turning `enabled` on gives a new ref callback, which React calls with the same element: the box is read again then, never kept from before.
  const reads = atAttach && enabled;
  const ref = useCallback((next: HTMLElement | null) => {
    setNode(next);
    setAttached(reads && next && isShown(next) ? contentBox(next) : null);
  }, [reads]);
  const current = size ?? attached;
  return { ref, width: current?.width ?? null, height: current?.height ?? null };
}

export function useObservedElementSize(node: HTMLElement | null, { enabled = true, dockFit = false } = {}) {
  const [size, setSize] = useState<ObservedSize | null>(null);
  useLayoutEffect(() => {
    if (!enabled || !node) { setSize(null); return; }
    return observeElementSize(node, setSize, dockFit);
  }, [enabled, node, dockFit]);
  return enabled && size?.node === node ? size : null;
}

function observeElementSize(node: HTMLElement, setSize: Dispatch<SetStateAction<ObservedSize | null>>, dockFit: boolean) {
  const update = ({ width, height }: ElementSize) => {
    setSize(prev => prev && prev.node === node && prev.width === width && prev.height === height ? prev : { node, width, height });
  };
  if (typeof ResizeObserver === 'undefined') {
    update(node.getBoundingClientRect());
    return;
  }
  const observer = new ResizeObserver(entries => {
    const entry = entries[entries.length - 1];
    if (entry) update(entry.contentRect);
  });
  observer.observe(node);
  const unobserve = dockFit ? observeDockPanelGeometry(node, { fill() {
    // A chart fill host is measured in content-box px, just like ResizeObserver.
    const box = contentBox(node);
    if (box) update(box);
  } }) : undefined;
  return () => { observer.disconnect(); unobserve?.(); };
}

/** A chart fill host is measured in content-box px, just like ResizeObserver. Resolved CSS width/height are untransformed and preserve
 * fractional px. Null when there is no box to size a chart from. */
function contentBox(node: HTMLElement): ElementSize | null {
  const style = getComputedStyle(node);
  const rect = node.getBoundingClientRect();
  const px = (value: string) => Number.parseFloat(value) || 0;
  const subtract = style.boxSizing === 'border-box';
  const width = (Number.parseFloat(style.width) || rect.width) - (subtract ? px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth) : 0);
  const height = (Number.parseFloat(style.height) || rect.height) - (subtract ? px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth) : 0);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** A hidden or detached element can still resolve a CSS px size; its rect is empty. */
function isShown(node: HTMLElement): boolean {
  const { width, height } = node.getBoundingClientRect();
  return width > 0 && height > 0;
}
