import { useLayoutEffect, useState } from 'react';
import type { Params, ReadState } from '@ap/feature-screens/operator-screens/log-lifecycle';

export type IssueApi = {
  useRead<T>(name: string, params: Params, enabled?: boolean, readKey?: string): ReadState<T>;
};

type Page<T> = { rows: readonly T[]; cursor?: string | undefined };
type Walk<T> = {
  binding: string;
  pages: Page<T>[];
  request?: string | undefined;
  blocked?: 'denied' | 'hidden' | undefined;
};

const start = <T,>(binding: string): Walk<T> => ({ binding, pages: [] });

/** The first read stays subscribed while a cursor is in flight. Losing it drops the whole walk. */
export function useIssuePages<D, T>({
  api, name, params, binding, first, select, accept, prepend = false,
}: {
  api: IssueApi;
  name: string;
  params: Params;
  binding: string;
  first: ReadState<D>;
  select(data: D): Page<T>;
  accept?(data: D): boolean;
  prepend?: boolean;
}) {
  const [stored, setWalk] = useState<Walk<T>>(() => start(binding));
  const readable = first.status === 'done' && !first.denied && first.data !== null;
  const walk = stored.binding === binding && readable ? stored : start<T>(binding);
  const more = api.useRead<D>(name, { ...params, cursor: walk.request }, walk.request !== undefined, binding);
  const retryFirst = first.retry;
  const invalidCursor = walk.request !== undefined && more.status === 'error' && more.code === 'cursor_invalid';
  useLayoutEffect(() => {
    if (invalidCursor) {
      setWalk(start(binding));
      retryFirst();
    }
  }, [binding, retryFirst, invalidCursor]);

  let accepted = walk;
  if (walk.request !== undefined && (more.denied || more.status === 'done')) {
    if (more.denied || more.data === null || (accept && !accept(more.data))) {
      accepted = { ...start(binding), blocked: more.denied ? 'denied' : 'hidden' };
    } else {
      accepted = { binding, pages: [...walk.pages, select(more.data)] };
    }
  }
  if (accepted !== stored && (readable || stored.binding !== binding || stored.pages.length || stored.request || stored.blocked)) {
    setWalk(accepted);
  }

  const firstPage = readable && first.data !== null ? select(first.data) : null;
  const pages = firstPage && !accepted.blocked ? [firstPage, ...accepted.pages] : [];
  const cursor = pages.at(-1)?.cursor;
  return {
    rows: (prepend ? pages.reverse() : pages).flatMap(page => page.rows),
    cursor,
    blocked: accepted.blocked,
    loading: accepted.request !== undefined && (more.status === 'loading' || invalidCursor),
    error: accepted.request !== undefined && more.status === 'error' && !invalidCursor,
    load: () => { if (cursor && !accepted.request) setWalk({ ...accepted, request: cursor }); },
    retry: more.retry,
    restart: () => { setWalk(start(binding)); retryFirst(); },
  };
}
