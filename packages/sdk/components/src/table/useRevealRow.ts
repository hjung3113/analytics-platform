import { useLayoutEffect, useRef, type RefObject } from 'react';

type Options = {
  rowId: string | null | undefined;
  /** The current read has settled and its rows are in the table. A preview or withheld table never is. */
  ready: boolean;
  page: number;
  /** What the pages are cut from: Context, filters, sort, group and page size. */
  scope: string;
  /** `shown`: the scroll was asked for or not needed. `opening`: the row sits in a collapsed group that now opens. */
  show: (rowId: string) => 'shown' | 'opening' | 'absent';
  /** The page that holds the row, when the table knows every row. */
  pageOf: (rowId: string) => number | null;
  goToPage: (page: number) => void;
};

type Attempt = { rowId: string; target: { page: number; scope: string } | null; done: boolean };

/**
 * One attempt per change of the id: after the read settles, bring the row into view, through its page or collapsed group when needed. A
 * row that is not there ends the attempt, so a later page, sort or refresh never moves the reader. `null` ends it too and lets the same
 * id ask again. A page the address owner has not answered yet is waited for by its number; a new scope ends the wait.
 */
export function useRevealRow({ rowId, ready, page, scope, show, pageOf, goToPage }: Options) {
  const current = useRef<Attempt | null>(null);
  useLayoutEffect(() => {
    if (rowId == null) { current.current = null; return; }
    if (current.current?.rowId !== rowId) {
      const left = current.current?.done === false ? current.current.target : null;
      current.current = { rowId, target: null, done: false };
      // The page asked for the previous row may still arrive, so this row's page is asked for even when it is the one shown now.
      const own = left && left.page !== page && ready ? pageOf(rowId) : null;
      if (own === page) goToPage(own);
    }
    const attempt = current.current;
    if (attempt.done) return;
    if (attempt.target && attempt.target.scope !== scope) { attempt.done = true; return; }
    if (!ready || (attempt.target && attempt.target.page !== page)) return;
    const result = show(rowId);
    if (result === 'opening') return;
    const target = result === 'absent' && !attempt.target ? pageOf(rowId) : null;
    if (target === null || target === page) { attempt.done = true; return; }
    attempt.target = { page: target, scope };
    goToPage(target);
  });
}

/** Height of the sticky rows over the scrollport: the column headers and a pinned row, the first rowgroup in a grid and a plain table alike. */
export function stickyRowsHeight(port: HTMLElement): number {
  return port.querySelector('[role="rowgroup"]')?.getBoundingClientRect().height ?? 0;
}

/** Whether the drawn row is wholly between the sticky rows (headers, a pinned row) and the bottom of the scrollport. */
export function rowInView(viewport: RefObject<HTMLElement | null>, rowId: string): boolean {
  const port = viewport.current;
  const row = port && [...port.querySelectorAll<HTMLElement>('[data-row-id]')].find(node => node.dataset.rowId === rowId);
  if (!port || !row) return false;
  const area = port.getBoundingClientRect();
  const sticky = stickyRowsHeight(port);
  const box = row.getBoundingClientRect();
  // clientHeight leaves out the horizontal scrollbar, which covers the rows under it. It is whole pixels, so less than one is no cover.
  return box.top >= area.top + sticky && box.bottom < area.top + port.clientTop + port.clientHeight + 1;
}
