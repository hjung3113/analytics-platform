import type { ListTasksResponse, TaskDto, TaskStatus } from '@ap/feature-shared';
import { type InfiniteData, type Query, type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';

import { captureApiSession } from '../../../lib/api/client';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { ApiError } from '../../../lib/api/types';
import { hasFetchedAnswer, isFinalAnswer, nextReadOrder, readProvenance, withdrawsRecord } from '../../../lib/query/read-retention';
import { refreshSaveRead } from '../../../lib/query/use-save-frame';

export type TaskStatusIntent = { id: string; target: TaskStatus; at: number; sentAt?: number; retired?: boolean };
type Basis = { version: string; target: TaskStatus };
type Send = (key: string, basis: Basis, saved: (version: string) => void, failed: (error: unknown) => void, current: () => boolean) => Promise<void>;
type Gesture = {
  target: TaskStatus;
  initial: Basis;
  send: Send;
  at: number;
  resolve: () => void;
  reject: (error: unknown) => void;
};
type Request = Pick<Gesture, 'target' | 'send'> & { basis: Basis; key: string; sentAt: number };
type Entry = {
  running?: (() => void) | undefined;
  wish?: Gesture | undefined;
  unknown?: Request | undefined;
  confirmed?: (Basis & { projection?: TaskStatusIntent }) | undefined;
};
type Answer = { task: TaskDto; at: number };

function isTaskAnswer({ queryKey }: Query) {
  return queryKey[0] === 'task' || (queryKey[0] === 'tasks' && (queryKey[1] === 'board' || queryKey[3] === 'pages'));
}

function readAnswer(client: QueryClient, query: Query) {
  const data = query.state.data as TaskDto | ListTasksResponse | InfiniteData<ListTasksResponse> | undefined;
  if (!data || !hasFetchedAnswer(client, query.queryHash) || withdrawsRecord(query.state.error)) return;
  const at = readProvenance(client)?.starts.get(query)?.answers.get(data) ?? 0;
  const tasks = 'id' in data ? [data] : 'pages' in data ? data.pages.flatMap((page) => page.items) : data.items;
  return { at, tasks };
}

function latestAnswer(previous: Answer | undefined, next: Answer) {
  return !previous || next.task.updated_at > previous.task.updated_at ||
    (next.task.updated_at === previous.task.updated_at && next.at > previous.at) ? next : previous;
}

/** Views supply population separately. Only the winning answer or an active move supplies status. */
export function resolveTaskStatus(task: TaskDto, answer: Answer | undefined, move?: TaskStatusIntent): TaskStatus {
  return move && !move.retired && (answer?.at ?? 0) <= move.at ? move.target : answer?.task.status ?? task.status;
}

function createQueue(client: QueryClient) {
  const ownsSession = captureApiSession();
  const entries = new Map<string, Entry>();
  const refusals = new Map<string, { error: ApiError; at: number }>();
  const listeners = new Set<() => void>();
  let revision = 0;
  function publish() {
    revision++;
    for (const notify of listeners) notify();
  }
  function recordRead(entry: Entry, task: TaskDto, at: number) {
    const confirmed = entry.confirmed;
    if (confirmed && task.updated_at < confirmed.version) return;
    const projection = confirmed?.projection;
    if (projection && !projection.retired && confirmed?.version === task.updated_at && at <= projection.at) {
      return;
    }
    entry.confirmed = projection
      ? { version: task.updated_at, target: task.status, projection: { ...projection, retired: true } }
      : { version: task.updated_at, target: task.status };
  }
  const unsubscribe = client.getQueryCache().subscribe(({ type, query, ...event }) => {
    if (!ownsSession()) {
      for (const entry of entries.values()) entry.wish?.resolve();
      entries.clear();
      refusals.clear();
      unsubscribe();
      publish();
      return;
    }
    if (!isTaskAnswer(query)) return;
    if (type === 'updated' && 'action' in event) {
      const { action } = event;
      const error = query.state.error;
      const id = query.queryKey[0] === 'task' && query.queryKey[1];
      if (typeof id === 'string' && error instanceof ApiError && (error.status === 403 || error.status === 404) &&
          (action.type === 'error' || action.type === 'setState') && refusals.get(id)?.error !== error) {
        refusals.set(id, { error, at: nextReadOrder() });
        const entry = entries.get(id);
        entry?.running?.();
        entry?.wish?.reject(error);
        if (entry) entry.wish = entry.unknown = entry.confirmed = undefined;
        queueMicrotask(() => { if (ownsSession()) refreshSaveRead(client, ['tasks', 'board']); });
      } else if (action.type !== 'success' && action.type !== 'setState' && action.type !== 'error') return;
      if (action.type === 'success' && !action.manual && entries.size > 0) {
        const answer = readAnswer(client, query);
        for (const task of answer?.tasks ?? []) {
          const entry = entries.get(task.id);
          if (entry && answer && answer.at > (refusals.get(task.id)?.at ?? -1)) recordRead(entry, task, answer.at);
        }
      }
    } else if (type !== 'removed') return;
    let oldest: number | undefined;
    for (const [id, entry] of entries) {
      const projection = entry.confirmed?.projection;
      if (!entry.running && !entry.unknown && !entry.wish &&
          (!projection || (oldest ??= taskAnswers().oldest) > projection.at)) entries.delete(id);
    }
    publish();
  });

  function taskAnswers(onlyId?: string) {
    const latest = new Map<string, Answer>();
    let oldest = Infinity;
    for (const query of client.getQueryCache().getAll()) {
      if (!isTaskAnswer(query)) continue;
      const answer = readAnswer(client, query);
      if (!answer) continue;
      oldest = Math.min(oldest, answer.at);
      for (const task of answer.tasks) {
        if ((onlyId !== undefined && task.id !== onlyId) || answer.at <= (refusals.get(task.id)?.at ?? -1)) continue;
        latest.set(task.id, latestAnswer(latest.get(task.id), { task, at: answer.at }));
      }
    }
    return { latest, oldest };
  }

  function view() {
    const { latest } = taskAnswers();
    const confirmedById = new Map<string, Basis>();
    const moves = new Map<string, TaskStatusIntent>();
    for (const [id, entry] of entries) {
      const { wish, confirmed } = entry;
      if (confirmed) confirmedById.set(id, confirmed);
      if (wish) moves.set(id, { id, target: wish.target, at: Infinity, sentAt: wish.at });
      else if (confirmed?.projection) moves.set(id, confirmed.projection);
    }
    return {
      moves,
      status: (task: TaskDto) => {
        const answer = latest.get(task.id);
        const confirmed = confirmedById.get(task.id);
        const move = moves.get(task.id);
        if (move?.at === Infinity) return move.target;
        if (confirmed && confirmed.version > (answer?.task ?? task).updated_at) return confirmed.target;
        return resolveTaskStatus(task, answer, move);
      },
      refused: (id: string) => refusals.has(id) && !latest.has(id),
    };
  }

  function submit(id: string, target: TaskStatus, initial: Basis, send: Send): Promise<void> {
    if (!ownsSession()) return Promise.resolve();
    const refusal = refusals.get(id);
    if (refusal && !taskAnswers(id).latest.has(id)) return Promise.reject(refusal.error);
    const entry = entries.get(id) ?? {};
    entries.set(id, entry);
    return new Promise<void>((resolve, reject) => {
      entry.wish?.resolve();
      entry.wish = { target, initial, send, at: nextReadOrder(), resolve, reject };
      advance(id, entry);
    });
  }

  function advance(id: string, entry: Entry) {
    const wish = entry.wish;
    if (!entry.running && wish) {
      const read = taskAnswers(id).latest.get(id);
      if (read) recordRead(entry, read.task, read.at);
      if (entry.unknown) return void run(id, entry, entry.unknown, true);
      const confirmed = entry.confirmed;
      const basis = confirmed && confirmed.version >= wish.initial.version ? confirmed : wish.initial;
      if (basis.target !== wish.target) {
        return void run(id, entry, { target: wish.target, send: wish.send, basis, key: mintIdempotencyKey(), sentAt: wish.at }, false);
      }
      entry.wish = undefined;
      wish.resolve();
    }
    if (!entry.running && !entry.unknown && !entry.confirmed?.projection) entries.delete(id);
    publish();
  }

  async function run(id: string, entry: Entry, request: Request, replay: boolean) {
    const refusal = refusals.get(id);
    const current = () => ownsSession() && refusals.get(id) === refusal;
    const ownWish = () => !replay && entry.wish?.at === request.sentAt ? entry.wish : undefined;
    let withdrawn: Gesture | undefined;
    entry.running = function withdrawWish() {
      // A refusal revokes projection while the dispatched write still owns its outcome.
      const wish = ownWish();
      if (!wish) return;
      withdrawn = wish;
      entry.wish = undefined;
    };
    entry.unknown = undefined;
    publish();
    let rejected: Gesture | undefined;
    let failed = false;
    function fail(error: unknown) {
      if (failed || !current()) return;
      failed = true;
      const unknown = !isFinalAnswer(error);
      if (unknown) entry.unknown = request;
      // Roll back before reconciliation, but settle the gesture after the mutation finishes.
      rejected = replay && unknown ? entry.wish : ownWish();
      if (rejected) entry.wish = undefined;
      publish();
    }
    try {
      await request.send(request.key, request.basis, (version) => {
        if (!current()) return;
        const { target, sentAt } = request;
        if (!entry.confirmed || version >= entry.confirmed.version) {
          entry.confirmed = { version, target, projection: { id, target, at: nextReadOrder(), sentAt } };
        }
      }, fail, current);
      const wish = ownWish();
      if (wish) entry.wish = undefined;
      (wish ?? withdrawn)?.resolve();
    } catch (error) {
      fail(error);
      (rejected ?? withdrawn)?.reject(error);
    } finally {
      entry.running = undefined;
      if (ownsSession()) advance(id, entry);
      else entry.wish?.resolve();
    }
  }

  return { ownsSession, submit, view, size: () => ownsSession() ? entries.size : 0, snapshot: () => revision,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}

const queues = new WeakMap<QueryClient, ReturnType<typeof createQueue>>();

function taskQueue(client: QueryClient) {
  const existing = queues.get(client);
  if (existing?.ownsSession()) return existing;
  const queue = createQueue(client);
  queues.set(client, queue);
  return queue;
}

export function useTaskStatusSubmit() {
  return taskQueue(useQueryClient()).submit;
}

export function useTaskStatusView() {
  const queue = taskQueue(useQueryClient());
  const revision = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  return useMemo(() => {
    void revision;
    return queue.view();
  }, [queue, revision]);
}

export function taskQueueSize(client: QueryClient) {
  return queues.get(client)?.size() ?? 0;
}
