import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { useSurfacePaused } from '@ap/ui';

/**
 * A row of tabs, one per sheet (docs/16 §4, ADR-0190): ←/→, Home and End move focus only, since opening a tab is a history entry; a drag puts
 * a tab in the place of another, and Escape ends it without a move, as the browser does for its own drags. Each tab carries `data-sheet-id`.
 */
export function useTabRow({ ids, onMove }: { ids: readonly string[]; onMove: (id: string, toIndex: number) => void }) {
  const [dragging, setDragging] = useState<string | null>(null);
  // A tab drag cannot finish on a covered surface.
  const paused = useSurfacePaused();
  if (paused && dragging !== null) setDragging(null);
  const list = useRef<HTMLDivElement>(null);
  const tabs = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
  const tabOf = (id: string) => tabs().find(tab => tab.dataset.sheetId === id);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = tabs();
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at === -1) return;
    const target = event.key === 'ArrowRight' ? items[(at + 1) % items.length]
      : event.key === 'ArrowLeft' ? items[(at - 1 + items.length) % items.length]
        : event.key === 'Home' ? items[0] : event.key === 'End' ? items[items.length - 1] : null;
    if (!target) return;
    event.preventDefault();
    target.focus();
  };
  const dragProps = (id: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => { setDragging(id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', id); },
    onDragEnd: () => { setDragging(null); },
  });
  const dropProps = (id: string) => ({
    onDragOver: (event: DragEvent) => { if (dragging !== null) event.preventDefault(); },
    onDrop: (event: DragEvent) => { event.preventDefault(); if (dragging !== null && dragging !== id) onMove(dragging, ids.indexOf(id)); setDragging(null); },
  });
  return { list, dragging, tabOf, onKeyDown, dragProps, dropProps };
}
