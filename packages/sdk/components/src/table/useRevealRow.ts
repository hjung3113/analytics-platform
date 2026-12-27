import { useLayoutEffect, useRef, type RefObject } from 'react';

type Options = {
  rowId: string | null | undefined;
  /** The current read has settled and its rows are in the table. A preview or withheld table never is. */
  ready: boolean;
  page: number;
  /** `shown`: the scroll was asked for or not needed. `opening`: the row sits in a collapsed group that now opens. */
  show: (rowId: string) => 'shown' | 'opening' | 'absent';
  /** The page that holds the row, when the table knows every row. */
  pageOf: (rowId: string) => number | null;
  goToPage: (page: number) => void;
};

/**
 * One attempt per id: after the read settles, bring the row into view, through its page or collapsed group when needed. A row that is
 * not there ends the attempt, so a later page, sort or refresh never moves the reader. `null` ends it too and lets the same id ask again.
 */
export function useRevealRow({ rowId, ready, page, show, pageOf, goToPage }: Options) {
  const settled = useRef<string | null>(null);
  const asked = useRef<{ rowId: string; from: number } | null>(null);
  useLayoutEffect(() => {
    if (rowId == null) { settled.current = null; asked.current = null; return; }
    if (settled.current === rowId || !ready) return;
    const request = asked.current?.rowId === rowId ? asked.current : null;
    const result = show(rowId);
    if (result === 'opening') return;
    if (result === 'absent') {
      // The address owner may answer a page request in a later render.
      if (request && request.from === page) return;
      const target = request ? null : pageOf(rowId);
      if (target !== null && target !== page) {
        asked.current = { rowId, from: page };
        goToPage(target);
        return;
      }
    }
    settled.current = rowId;
    asked.current = null;
  });
}

/** Whether the drawn row is wholly between the sticky rows (headers, a pinned row) and the bottom of the scrollport. */
export function rowInView(viewport: RefObject<HTMLElement | null>, rowId: string): boolean {
  const port = viewport.current;
  const row = port && [...port.querySelectorAll<HTMLElement>('[data-row-id]')].find(node => node.dataset.rowId === rowId);
  if (!port || !row) return false;
  const area = port.getBoundingClientRect();
  // The header rowgroup is the first one, in a grid and in a plain table alike.
  const sticky = port.querySelector('[role="rowgroup"]')?.getBoundingClientRect().height ?? 0;
  const box = row.getBoundingClientRect();
  return box.top >= area.top + sticky && box.bottom <= area.bottom;
}
