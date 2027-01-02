import type { ListTasksResponse, TaskDto, TaskStatus } from '@ap/feature-shared';
import { type InfiniteData, type Query, type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';

import { captureApiSession } from '../../../lib/api/client';
import { ApiError } from '../../../lib/api/types';
import { hasFetchedAnswer, nextReadOrder, readProvenance, withdrawsRecord } from '../../../lib/query/read-retention';
import { refreshSaveRead } from '../../../lib/query/use-save-frame';

/** `at` is the order in which a read or a save started. */
type Placed = { status: TaskStatus; at: number };
/** A status the server gave, in a read or as the receipt of a save. */
type Answer = Placed & { version: string };
/** A Task on its way to `status`: `task` is as it was before, `at` is the press, `answered` the order in which its receipt came. */
export type Move = Placed & { task: TaskDto; answered?: number };

/** The newest version, and for one version the answer that started last. */
function newest(left: Answer | undefined, right: Answer | undefined) {
  if (!left || !right) return left ?? right;
  return right.version > left.version || (right.version === left.version && right.at > left.at) ? right : left;
}

function isTaskAnswer({ queryKey }: Query) {
  return queryKey[0] === 'task' || (queryKey[0] === 'tasks' && (queryKey[1] === 'board' || queryKey[3] === 'pages'));
}

function readTasks(client: QueryClient, query: Query) {
  const data = query.state.data as TaskDto | ListTasksResponse | InfiniteData<ListTasksResponse> | undefined;
  if (!data || !hasFetchedAnswer(client, query.queryHash) || withdrawsRecord(query.state.error)) return [];
  const at = readProvenance(client)?.starts.get(query)?.answers.get(data) ?? 0;
  const tasks = 'id' in data ? [data] : 'pages' in data ? data.pages.flatMap((page) => page.items) : data.items;
  return tasks.map(({ id, status, updated_at }) => ({ id, status, version: updated_at, at }));
}

/** One session's Task statuses. A Task has at most one status save, whichever control started it. */
function createStore(client: QueryClient) {
  const ownsSession = captureApiSession();
  const saving = new Map<string, Move>();
  /** The last success, until a read carries its version or a newer one. */
  const saved = new Map<string, Move & Answer>();
  const refusals = new Map<string, { error: ApiError; at: number }>();
  const listeners = new Set<() => void>();
  let revision = 0;
  function publish() {
    revision++;
    for (const notify of listeners) notify();
  }
  const refusedAt = (id: string) => refusals.get(id)?.at ?? -1;

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (!ownsSession()) {
      unsubscribe();
      publish();
      return;
    }
    const { query, type } = event;
    if (!isTaskAnswer(query)) return;
    if (type === 'updated') {
      const { action } = event;
      if (action.type !== 'success' && action.type !== 'setState' && action.type !== 'error') return;
      const { error } = query.state;
      const id = query.queryKey[0] === 'task' && query.queryKey[1];
      if (typeof id === 'string' && action.type !== 'success' && error instanceof ApiError &&
          (error.status === 403 || error.status === 404) && refusals.get(id)?.error !== error) {
        refusals.set(id, { error, at: nextReadOrder() });
        saved.delete(id);
        queueMicrotask(() => { if (ownsSession()) refreshSaveRead(client, ['tasks', 'board']); });
      }
      if (saved.size > 0) {
        for (const read of readTasks(client, query)) {
          if (newest(saved.get(read.id), read) === read) saved.delete(read.id);
        }
      }
    } else if (type !== 'removed') return;
    publish();
  });

  function latestReads(onlyId?: string) {
    const latest = new Map<string, Answer>();
    for (const query of client.getQueryCache().getAll()) {
      if (!isTaskAnswer(query)) continue;
      for (const read of readTasks(client, query)) {
        if ((onlyId !== undefined && read.id !== onlyId) || read.at <= refusedAt(read.id)) continue;
        latest.set(read.id, newest(latest.get(read.id), read) ?? read);
      }
    }
    return latest;
  }

  function view() {
    const reads = latestReads();
    // A refusal ends what is drawn of a move. Its request stays open, and the Task stays busy, until it answers.
    const moves = new Map<string, Move>([...saved, ...[...saving].filter(([id, { at }]) => at > refusedAt(id))]);
    const busy = new Set(saving.keys());
    return {
      moves: moves as ReadonlyMap<string, Move>,
      saving: (id: string) => busy.has(id),
      // `saved` leaves as soon as a read is newer, so a known move always names the status.
      status: ({ id, status }: TaskDto) => (moves.get(id) ?? reads.get(id))?.status ?? status,
      refused: (id: string) => refusals.has(id) && !reads.has(id),
    };
  }

  /** Takes the Task for one save. Nothing is returned when the press has nothing to send. */
  function begin(task: TaskDto, target: TaskStatus): Answer | undefined {
    const read = latestReads(task.id).get(task.id);
    if (!ownsSession() || saving.has(task.id) || (refusals.has(task.id) && !read)) return;
    const known = newest(newest({ status: task.status, version: task.updated_at, at: -1 }, read), saved.get(task.id));
    if (!known || known.status === target) return;
    saving.set(task.id, { task: { ...task, status: known.status }, status: target, at: nextReadOrder() });
    publish();
    return known;
  }

  /** Ends the save: with the version of its receipt, or as failed. */
  function end(id: string, version?: string) {
    const move = saving.get(id);
    if (!move || !ownsSession()) return;
    saving.delete(id);
    if (version !== undefined && move.at > refusedAt(id)) {
      const receipt = { ...move, version, answered: nextReadOrder() };
      if (newest(latestReads(id).get(id), receipt) === receipt) saved.set(id, receipt);
      else saved.delete(id);
    }
    publish();
  }

  return { ownsSession, begin, end, view, snapshot: () => revision,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}

const stores = new WeakMap<QueryClient, ReturnType<typeof createStore>>();

export function useTaskStatusStore() {
  const client = useQueryClient();
  const existing = stores.get(client);
  if (existing?.ownsSession()) return existing;
  const store = createStore(client);
  stores.set(client, store);
  return store;
}

export function useTaskStatusView() {
  const store = useTaskStatusStore();
  const revision = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  return useMemo(() => {
    void revision;
    return store.view();
  }, [store, revision]);
}
