import type { ApiResponse } from '@ap/contracts';
import { useLayoutEffect, useState } from 'react';

/**
 * One read as the menu's own read layer answers it. `done` with `data: null` means the target is hidden now; `denied`
 * means the reader lost the right; `code` is the failed answer's short code (`cursor_invalid`, `client_timeout`, …).
 */
export type CursorWalkRead<D> = {
  status: 'loading' | 'done' | 'error';
  data: D | null;
  denied?: boolean | undefined;
  code?: string | undefined;
  /** Optional envelope to present if this later page fails or blocks the walk. */
  response?: ApiResponse<unknown> | null;
  retry(): void;
};

/** One page as the walk sees it: its rows and the cursor of the page after it (none at the end). */
export type CursorWalkPage<T> = { rows: readonly T[]; cursor?: string | undefined };

export type CursorWalkOptions<D, T> = {
  /** The walk's identity (filter, write epoch, read generation…). A different value starts again from the first page. */
  binding: unknown;
  /** The first page, read by the menu. */
  first: CursorWalkRead<D>;
  /**
   * Reads the page at `cursor` with the menu's read hook; `undefined` means no page is wanted now (the read stays off).
   * Called on every render, so it follows the rules of hooks.
   */
  useNext(cursor: string | undefined): CursorWalkRead<D>;
  select(data: D): CursorWalkPage<T>;
  /** A later page this returns false for ends the walk as `hidden` (for example a page of another target). */
  accept?(data: D): boolean;
  /** The pages come newest first (an activity stream read backwards): rows are returned oldest first. */
  newestFirst?: boolean;
};

/** The failed answer's code for a cursor the server no longer accepts. */
const INVALID_CURSOR = 'cursor_invalid';

export type CursorWalk<T> = {
  /** The first page and every later page read so far, in reading order (oldest first with `newestFirst`). */
  rows: readonly T[];
  /** The next page's cursor; undefined at the end. */
  cursor: string | undefined;
  /** A later page answered that the reader lost the right (`denied`) or can no longer see the target (`hidden`). */
  blocked: 'denied' | 'hidden' | undefined;
  loading: boolean;
  /** The later page failed for another reason; `retry` reads it again. */
  error: boolean;
  failureResponse?: ApiResponse<unknown> | undefined;
  load(): void;
  retry(): void;
  /** Drops the later pages and reads the first page again. */
  restart(): void;
};

type Walk<T> = { binding: unknown; pages: CursorWalkPage<T>[]; request?: string | undefined; blocked?: 'denied' | 'hidden' | undefined; failureResponse?: ApiResponse<unknown> | undefined };

const start = <T>(binding: unknown): Walk<T> => ({ binding, pages: [] });

/**
 * A cursor-paged read whose first page the menu reads and whose later pages the reader asks for ("이전 활동 더 보기"). Later
 * pages hang off one first-page answer and one binding: a new binding or a lost first page drops them, so no row between
 * two answers goes missing, and a cursor the server no longer accepts starts the walk again from the first page.
 * Domain-blind: rows, cursors and the read hook are the menu's.
 */
export function useCursorWalk<D, T>({
  binding, first, useNext, select, accept, newestFirst = false,
}: CursorWalkOptions<D, T>): CursorWalk<T> {
  const [stored, setWalk] = useState<Walk<T>>(() => start(binding));
  const readable = first.status === 'done' && !first.denied && first.data !== null;
  const walk = Object.is(stored.binding, binding) && readable ? stored : start<T>(binding);
  const next = useNext(walk.request);
  const retryFirst = first.retry;
  const invalidCursor = walk.request !== undefined && next.status === 'error' && next.code === INVALID_CURSOR;
  useLayoutEffect(() => {
    if (!invalidCursor) return;
    setWalk(start(binding));
    retryFirst();
  }, [binding, retryFirst, invalidCursor]);

  let accepted = walk;
  if (walk.request !== undefined && (next.denied || next.status === 'done')) {
    if (next.denied || next.data === null || (accept && !accept(next.data))) {
      accepted = { ...start(binding), blocked: next.denied ? 'denied' : 'hidden', failureResponse: next.response?.outcome === 'ok' ? undefined : next.response ?? undefined };
    } else {
      accepted = { binding, pages: [...walk.pages, select(next.data)] };
    }
  }
  if (accepted !== stored && (readable || !Object.is(stored.binding, binding) || stored.pages.length || stored.request || stored.blocked)) {
    setWalk(accepted);
  }

  const firstPage = readable && first.data !== null ? select(first.data) : null;
  const pages = firstPage && !accepted.blocked ? [firstPage, ...accepted.pages] : [];
  const cursor = pages.at(-1)?.cursor;
  const error = accepted.request !== undefined && next.status === 'error' && !invalidCursor;
  const failureResponse = error ? next.response : accepted.failureResponse;
  return {
    ...(failureResponse ? { failureResponse } : {}),
    rows: (newestFirst ? pages.reverse() : pages).flatMap(page => page.rows),
    cursor,
    blocked: accepted.blocked,
    loading: accepted.request !== undefined && (next.status === 'loading' || invalidCursor),
    error,
    load: () => { if (cursor && !accepted.request) setWalk({ ...accepted, request: cursor }); },
    retry: next.retry,
    restart: () => { setWalk(start(binding)); retryFirst(); },
  };
}
