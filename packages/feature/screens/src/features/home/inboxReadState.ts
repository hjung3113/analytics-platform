import { skipToken, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useContentQuery } from '../../lib/query/use-read';
import { useLayoutEffect, useRef } from 'react';
import { mapUnknownError } from '../../lib/api/errorMapper';
import { fetchNotifications, markNotificationRead, notificationsQueryKey } from '../../lib/api/notifications';
import { isRateLimited, rateLimitWaitSeconds } from '../../lib/api/types';
import { HOME_INBOX_COPY } from '../../lib/copy/home';

type WaitingRow = { id: string; summary: string };
type BulkRead =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'waiting'; seconds: number; rows: readonly WaitingRow[] }
  | { kind: 'finished'; succeeded: number; failures: ReadonlyMap<string, number> }
  | { kind: 'error'; message: string };

type InboxReadState = { singleReads: number; bulk: BulkRead };

const idle: InboxReadState = { singleReads: 0, bulk: { kind: 'idle' } };
const running: BulkRead = { kind: 'running' };
const readStateKey = ['inbox-read-state'] as const;
const readStateFilter = { queryKey: readStateKey, exact: true };
const BULK_READ_PAGE_SIZE = 100;
const MAX_TIMER_MS = 2_147_483_647;

function isBulkActive(bulk: BulkRead) {
  return bulk.kind === 'running' || bulk.kind === 'waiting';
}

async function pause(seconds: number, signal: AbortSignal) {
  const resumeAt = Date.now() + seconds * 1000;
  while (!signal.aborted && Date.now() < resumeAt) {
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, Math.min(MAX_TIMER_MS, resumeAt - Date.now()));
      signal.addEventListener('abort', finish, { once: true });
    });
  }
  signal.throwIfAborted();
}

async function readUnread(
  client: QueryClient, signal: AbortSignal, publish: (state: BulkRead) => void,
): Promise<BulkRead> {
  async function withinRateLimit<Value>(send: () => Promise<Value>, waitingRows: () => readonly WaitingRow[]): Promise<Value> {
    while (true) {
      signal.throwIfAborted();
      try {
        return await send();
      } catch (error) {
        if (!isRateLimited(error) || signal.aborted) throw error;
        const seconds = rateLimitWaitSeconds(error);
        publish({ kind: 'waiting', seconds, rows: waitingRows() });
        await pause(seconds, signal);
        publish(running);
      }
    }
  }

  const unread = new Map<string, WaitingRow>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  // Snapshot all unread IDs before writes can shift the cursor's result set.
  do {
    const page = await withinRateLimit(() => fetchNotifications({
      unread: true, limit: BULK_READ_PAGE_SIZE, ...(cursor ? { cursor } : {}), signal,
      meta: client.getQueryDefaults(notificationsQueryKey).meta,
    }), () => [...unread.values()]);
    signal.throwIfAborted();
    for (const row of page.items) {
      if (row.read_at === null) unread.set(row.id, { id: row.id, summary: row.summary });
    }
    if (!page.page.has_more) break;
    cursor = page.page.cursor;
    if (!cursor || seenCursors.has(cursor)) return { kind: 'error', message: HOME_INBOX_COPY.markAllReadUnexpected };
    seenCursors.add(cursor);
  } while (cursor);

  let succeeded = 0;
  const failures = new Map<string, number>();
  const rows = [...unread.values()];
  for (const [index, row] of rows.entries()) {
    try {
      await withinRateLimit(() => markNotificationRead(row.id, signal), () => rows.slice(index));
      succeeded += 1;
    } catch (error) {
      if (signal.aborted) throw error;
      const kind = mapUnknownError(error).message;
      failures.set(kind, (failures.get(kind) ?? 0) + 1);
    }
  }
  return { kind: 'finished', succeeded, failures };
}

/** Both Inbox surfaces share this state through the feature client. Clearing the client ends its session generation. */
export function useInboxReadState() {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const ownedRun = useRef<AbortController | null>(null);
  const { data: state = idle } = useContentQuery<InboxReadState>({ queryKey: readStateKey, queryFn: skipToken, gcTime: Infinity });
  useLayoutEffect(() => () => ownedRun.current?.abort(), []);

  const currentState = () => client.getQueryData<InboxReadState>(readStateKey) ?? idle;
  const generation = () => cache.find(readStateFilter);
  const setState = (update: (state: InboxReadState) => InboxReadState) => {
    client.setQueryData<InboxReadState>(readStateKey, state => update(state ?? idle));
  };

  function beginSingleRead() {
    const owner = generation();
    if (!owner || isBulkActive(currentState().bulk)) return null;
    setState(state => ({ ...state, singleReads: state.singleReads + 1 }));
    const isCurrent = () => generation() === owner;
    return {
      isCurrent,
      finish: () => {
        if (isCurrent()) setState(state => ({ ...state, singleReads: state.singleReads - 1 }));
      },
    };
  }

  async function startBulkRead() {
    const owner = generation();
    const live = currentState();
    if (!owner || live.singleReads > 0 || isBulkActive(live.bulk)) return;
    const controller = new AbortController();
    ownedRun.current = controller;
    const { signal } = controller;
    const unsubscribe = cache.subscribe(event => {
      if (event.type === 'removed' && event.query === owner) controller.abort();
    });
    const publish = (bulk: BulkRead) => {
      if (generation() === owner) setState(state => ({ ...state, bulk }));
    };
    publish(running);
    let result: BulkRead = idle.bulk;
    try {
      result = await readUnread(client, signal, publish);
    } catch (error) {
      if (!signal.aborted) result = { kind: 'error', message: mapUnknownError(error).message };
    } finally {
      unsubscribe();
      // A cancelled write may already have committed. Refresh only within the original session.
      if (generation() === owner) await client.invalidateQueries({ queryKey: notificationsQueryKey });
      if (signal.aborted) result = idle.bulk;
      publish(result);
      if (ownedRun.current === controller) ownedRun.current = null;
    }
  }

  return { ...state, active: isBulkActive(state.bulk), beginSingleRead, startBulkRead };
}
