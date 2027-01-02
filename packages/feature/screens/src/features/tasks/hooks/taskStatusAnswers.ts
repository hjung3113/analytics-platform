import type { ListTasksResponse, TaskDto, TaskStatus } from '@ap/feature-shared';
import { type InfiniteData, isCancelledError, type Query, type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';

import { captureApiSession } from '../../../lib/api/client';
import { ApiError } from '../../../lib/api/types';
import { hasFetchedAnswer, nextReadOrder, readProvenance, withdrawsRecord } from '../../../lib/query/read-retention';
import { refreshSaveRead } from '../../../lib/query/use-save-frame';

/** A Task as a read gave it. `at` is the order in which that read started. */
type Answer = { task: TaskDto; at: number };
type Save = { from: TaskStatus; status: TaskStatus };

/** A pressed Task, which is drawn also while no list of the board holds it. It lives for the session; only a refusal ends it. */
export type Placement = {
  /** As the newest read or save receipt gave it. */
  task: TaskDto;
  /** The press. A failed save moved nothing, so it has none. */
  at?: number | undefined;
  /** When a list last left the Task out, and when the last exact read of it that ended had started. */
  leftOut: number;
  confirmed: number;
};

/** The newest version, and for one version the answer that started last. */
function newest(left: Answer | undefined, right: Answer | undefined) {
  if (!left || !right) return left ?? right;
  const [a, b] = [left.task.updated_at, right.task.updated_at];
  return b > a || (b === a && right.at > left.at) ? right : left;
}

function isTaskAnswer({ queryKey }: Query) {
  return queryKey[0] === 'task' || (queryKey[0] === 'tasks' && (queryKey[1] === 'board' || queryKey[3] === 'pages'));
}

function readTasks(client: QueryClient, query: Query): Answer[] {
  const data = query.state.data as TaskDto | ListTasksResponse | InfiniteData<ListTasksResponse> | undefined;
  if (!data || !hasFetchedAnswer(client, query.queryHash) || withdrawsRecord(query.state.error)) return [];
  const at = readProvenance(client)?.starts.get(query)?.answers.get(data) ?? 0;
  const tasks = 'id' in data ? [data] : 'pages' in data ? data.pages.flatMap((page) => page.items) : data.items;
  return tasks.map((task) => ({ task, at }));
}

/** One session's Task statuses. A Task has at most one status save, whichever control started it. */
function createStore(client: QueryClient) {
  const ownsSession = captureApiSession();
  const saving = new Map<string, Save>();
  const placements = new Map<string, Placement>();
  const exactStarts = new WeakMap<Query, number>();
  const refusals = new Map<string, { error: ApiError; at: number }>();
  const listeners = new Set<() => void>();
  let revision = 0;
  function publish() {
    revision++;
    for (const notify of listeners) notify();
  }
  const refusedAt = (id: string) => refusals.get(id)?.at ?? -1;

  function place(id: string, change: Partial<Placement>) {
    const placement = placements.get(id);
    if (placement) placements.set(id, { ...placement, ...change });
  }

  /** The list of a pressed Task's status answers without it: of the status last read and, during a save, of its target too. */
  function noteLeftOut({ queryKey }: Query, reads: Answer[]) {
    if (queryKey[1] !== 'board') return;
    const { status: column } = queryKey[2] as { status: TaskStatus | 'open' };
    for (const [id, { task }] of placements) {
      if (['open', task.status, saving.get(id)?.status].includes(column) && !reads.some((read) => read.task.id === id)) {
        place(id, { leftOut: nextReadOrder() });
      }
    }
  }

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
      if (action.type === 'fetch') exactStarts.set(query, nextReadOrder());
      if (action.type !== 'success' && action.type !== 'setState' && action.type !== 'error') return;
      const { error } = query.state;
      const id = query.queryKey[0] === 'task' && query.queryKey[1];
      if (typeof id === 'string' && action.type !== 'success' && error instanceof ApiError &&
          (error.status === 403 || error.status === 404) && refusals.get(id)?.error !== error) {
        refusals.set(id, { error, at: nextReadOrder() });
        placements.delete(id);
        queueMicrotask(() => { if (ownsSession()) refreshSaveRead(client, ['tasks', 'board']); });
      }
      if (placements.size > 0) {
        const reads = readTasks(client, query);
        for (const { task } of reads) {
          const placement = placements.get(task.id);
          if (placement && task.updated_at >= placement.task.updated_at) place(task.id, { task });
        }
        if (typeof id === 'string') {
          if (action.type === 'success' || (action.type === 'error' && !isCancelledError(action.error))) {
            place(id, { confirmed: exactStarts.get(query) ?? 0 });
          }
        } else if (action.type === 'success' && !action.manual) noteLeftOut(query, reads);
      }
    } else if (type !== 'removed') return;
    publish();
  });

  function latestReads(onlyId?: string) {
    const latest = new Map<string, Answer>();
    for (const query of client.getQueryCache().getAll()) {
      if (!isTaskAnswer(query)) continue;
      for (const read of readTasks(client, query)) {
        const { id } = read.task;
        if ((onlyId !== undefined && id !== onlyId) || read.at <= refusedAt(id)) continue;
        latest.set(id, newest(latest.get(id), read) ?? read);
      }
    }
    return latest;
  }

  function view() {
    const reads = latestReads();
    const pending = new Map(saving);
    const placed: ReadonlyMap<string, Placement> = new Map(placements);
    const status = (task: TaskDto) => {
      const placement = placed.get(task.id);
      // A refusal ends the placement, and with it what is drawn of a save. The Task stays busy until its request answers.
      if (placement) return pending.get(task.id)?.status ?? placement.task.status;
      return (reads.get(task.id)?.task ?? task).status;
    };
    return {
      placements: placed,
      saving: (id: string) => pending.has(id),
      status,
      /** Next exists while the Task has a step left. During a save that is asked of the status before the press. */
      hasNext: (task: TaskDto) => (pending.get(task.id)?.from ?? status(task)) !== 'released',
      refused: (id: string) => refusals.has(id) && !reads.has(id),
    };
  }

  /** Takes the Task for one save, and gives it as last known. Nothing is returned when the press has nothing to send. */
  function begin(task: TaskDto, target: TaskStatus): TaskDto | undefined {
    const { id } = task;
    const read = latestReads(id).get(id);
    if (!ownsSession() || saving.has(id) || (refusals.has(id) && !read)) return;
    const known = placements.get(id)?.task ?? newest({ task, at: -1 }, read)?.task;
    if (!known || known.status === target) return;
    const at = nextReadOrder();
    saving.set(id, { from: known.status, status: target });
    placements.set(id, { task: known, at, leftOut: 0, confirmed: 0 });
    publish();
    return known;
  }

  /** Ends the save: with the version of its receipt, or as failed. */
  function end(task: TaskDto, version?: string) {
    const { id } = task;
    const save = saving.get(id);
    if (!save || !ownsSession()) return;
    saving.delete(id);
    if (version === undefined) place(id, { at: undefined });
    else if (version >= (placements.get(id)?.task.updated_at ?? '')) {
      place(id, { task: { ...task, status: save.status, updated_at: version } });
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
