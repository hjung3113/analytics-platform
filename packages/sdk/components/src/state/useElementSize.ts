import { useCallback, useLayoutEffect, useState, type Dispatch, type SetStateAction } from 'react';

type ElementSize = { width: number; height: number };

/**
 * The content box of the element the returned `ref` is attached to, in px, kept current by a `ResizeObserver`; null until measured or
 * while `enabled` is false. Used by the `fill` chart size (height) and the table status line's fit test (width).
 */
export function useElementSize(enabled = true): { ref: (node: HTMLElement | null) => void; width: number | null; height: number | null } {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const size = useObservedElementSize(node, { enabled });
  return { ref: setNode, width: size?.width ?? null, height: size?.height ?? null };
}

export function useObservedElementSize(node: HTMLElement | null, { enabled = true } = {}) {
  const [size, setSize] = useState<ElementSize | null>(null);
  useLayoutEffect(() => {
    if (!enabled || !node) { setSize(null); return; }
    return observeElementSize(node, setSize);
  }, [enabled, node]);
  return size;
}

/** For a conditional probe whose caller already knows when it is absent. Ref cleanup only disconnects. */
export function useCommittedElementSize() {
  const [size, setSize] = useState<ElementSize | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    if (node) return observeElementSize(node, setSize);
  }, []);
  return { ref, width: size?.width ?? null };
}

function observeElementSize(node: HTMLElement, setSize: Dispatch<SetStateAction<ElementSize | null>>) {
  const update = ({ width, height }: ElementSize) => {
    setSize(prev => prev && prev.width === width && prev.height === height ? prev : { width, height });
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
  return () => observer.disconnect();
}
