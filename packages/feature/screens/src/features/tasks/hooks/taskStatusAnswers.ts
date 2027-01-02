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
type Send = (key: string, receipt: Basis | undefined, saved: (version: string) => void, failed: () => void, current: () => boolean) => Promise<void>;
type Job = {
  target: TaskStatus;
  key: string;
  send: Send;
  sentAt: number;
  done: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
  failed?: boolean;
  refused?: boolean;
};
type Entry = {
  running?: Job | undefined;
  wish?: Job | undefined;
  uncertain?: Job | undefined;
  saved?: TaskStatusIntent | undefined;
  receipt?: Basis | undefined;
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
  return !previous || next.at > previous.at ||
    (next.at === previous.at && next.task.updated_at > previous.task.updated_at) ? next : previous;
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
  function drop(id: string, error: ApiError) {
    const entry = entries.get(id);
    if (!entry) return;
    if (entry.running) entry.running.refused = true;
    entry.wish?.reject(error);
    entry.wish = entry.saved = entry.uncertain = entry.receipt = undefined;
    if (!entry.running) entries.delete(id);
  }
  const unsubscribe = client.getQueryCache().subscribe(({ type, query, ...event }) => {
    if (!ownsSession()) {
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
        drop(id, error);
        queueMicrotask(() => { if (ownsSession()) refreshSaveRead(client, ['tasks', 'board']); });
      } else if (action.type !== 'success' && action.type !== 'setState' && action.type !== 'error') return;
      if (action.type === 'success' && !action.manual && entries.size > 0) {
        const answer = readAnswer(client, query);
        for (const task of answer?.tasks ?? []) {
          const entry = entries.get(task.id);
          if (entry && (!entry.receipt || task.updated_at > entry.receipt.version)) {
            entry.receipt = { target: task.status, version: task.updated_at };
          }
          if (entry?.saved && !entry.saved.retired && answer && answer.at > entry.saved.at) {
            entry.saved = { ...entry.saved, retired: true };
          }
        }
      }
    } else if (type !== 'removed') return;
    let oldest: number | undefined;
    for (const [id, entry] of entries) {
      if (!entry.running && !entry.uncertain && !entry.wish &&
          (!entry.saved || (oldest ??= taskAnswers().oldest) > entry.saved.at)) entries.delete(id);
    }
    publish();
  });

  function taskAnswers() {
    const latest = new Map<string, Answer>();
    let oldest = Infinity;
    for (const query of client.getQueryCache().getAll()) {
      if (!isTaskAnswer(query)) continue;
      const answer = readAnswer(client, query);
      if (!answer) continue;
      oldest = Math.min(oldest, answer.at);
      for (const task of answer.tasks) {
        if (refusals.has(task.id) && answer.at <= (refusals.get(task.id)?.at ?? 0)) continue;
        latest.set(task.id, latestAnswer(latest.get(task.id), { task, at: answer.at }));
      }
    }
    return { latest, oldest };
  }

  function view() {
    const { latest } = taskAnswers();
    const moves = new Map<string, TaskStatusIntent>();
    for (const [id, entry] of entries) {
      const job = entry.wish ?? entry.running;
      if (job && !job.failed && !job.refused && entry.saved?.sentAt !== job.sentAt) {
        moves.set(id, { id, target: job.target, at: Infinity, sentAt: job.sentAt });
      }
      else if (entry.saved) moves.set(id, entry.saved);
    }
    return {
      moves,
      status: (task: TaskDto) => resolveTaskStatus(task, latest.get(task.id), moves.get(task.id)),
      refused: (id: string) => refusals.has(id) && !latest.has(id),
    };
  }

  function submit(id: string, target: TaskStatus, send: Send): Promise<void> {
    if (!ownsSession()) return Promise.resolve();
    const refusal = refusals.get(id);
    if (refusal && !taskAnswers().latest.has(id)) return Promise.reject(refusal.error);
    const entry = entries.get(id) ?? {};
    entries.set(id, entry);
    if (entry.running && entry.wish?.target === target) return entry.wish.done;
    if (entry.running?.target === target && !entry.running.refused) {
      entry.wish?.resolve();
      entry.wish = undefined;
      publish();
      return entry.running.done;
    }

    let resolve!: Job['resolve'];
    let reject!: Job['reject'];
    const done = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    const retry = entry.uncertain;
    const job = { target, send, key: mintIdempotencyKey(), sentAt: nextReadOrder(), done, resolve, reject };
    if (entry.wish?.target !== target) {
      entry.wish?.resolve();
      entry.wish = job;
    }
    const wanted = entry.wish ?? job;
    if (!entry.running) {
      if (retry) {
        entry.uncertain = undefined;
        if (retry.target === target) entry.wish = undefined;
        void run({
          ...retry,
          done: wanted.done,
          resolve: retry.target === target ? wanted.resolve : () => {},
          reject: retry.target === target ? wanted.reject : () => {},
        }, true);
      } else advance();
    } else publish();
    return wanted.done;

    function advance() {
      const next = entry.wish;
      entry.wish = undefined;
      if (next) void run(next);
      else publish();
    }

    async function run(job: Job, replay = false): Promise<void> {
      job.failed = false;
      entry.running = job;
      publish();
      const current = () => ownsSession() && !job.refused;
      try {
        await job.send(job.key, entry.receipt, (version) => {
          if (!current()) return;
          if (!entry.receipt || version >= entry.receipt.version) entry.receipt = { target: job.target, version };
          entry.saved = { id, target: job.target, at: nextReadOrder(), sentAt: job.sentAt };
        }, () => {
          if (!current()) return;
          job.failed = true;
          publish();
        }, current);
        job.resolve();
      } catch (error) {
        if (current() && !isFinalAnswer(error)) {
          if (entry.wish && !replay) return run(job, true);
          entry.uncertain = job;
        }
        job.reject(error);
      }
      entry.running = undefined;
      if (!ownsSession()) entry.wish?.resolve();
      else if (entry.uncertain) publish();
      else advance();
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

export function taskWriteBasis(client: QueryClient, id: string, initial: Basis) {
  let basis = initial;
  for (const query of client.getQueryCache().getAll()) {
    if (!isTaskAnswer(query)) continue;
    for (const task of readAnswer(client, query)?.tasks ?? []) {
      if (task.id === id && task.updated_at >= basis.version) basis = { version: task.updated_at, target: task.status };
    }
  }
  return basis;
}
