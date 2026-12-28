import { notifyManager, type Query, type QueryClient } from '@tanstack/react-query';

import { ApiError } from '../api/types';
import { clearAnswer, dropAnswer, settleRefused } from './refused-read';

const PERMISSION_READS = new Set<unknown>(['permission-check', 'permission-scope', 'managed-system-scope']);
const signalEpochs = new WeakMap<QueryClient, number>();

export function permissionSignalEpoch(client: QueryClient): number {
  return signalEpochs.get(client) ?? 0;
}

function isInput(query: Query): boolean {
  const family = query.queryKey[0];
  return family === 'me' || PERMISSION_READS.has(family);
}

function isProtected(query: Query): boolean {
  return !isInput(query) && query.meta?.localState !== true;
}

const refuses = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 403 || error.status === 404);

function said(query: Query): string | undefined {
  const data = query.state.data as
    | { state?: string; scope?: { kind: string; managed_system_ids?: string[] } }
    | undefined;
  if (!data) return undefined;
  return data.scope
    ? JSON.stringify([data.scope.kind, [...(data.scope.managed_system_ids ?? [])].sort()])
    : String(data.state === 'approved');
}

/** Reads that already have their one follow-up. */
const followed = new WeakSet<Promise<unknown>>();

function align(client: QueryClient, query: Query): void {
  if (!isProtected(query)) return;
  if (client.getQueryCache().get(query.queryHash) !== query) return;
  const { data, fetchStatus, status } = query.state;
  const running = fetchStatus === 'idle' ? undefined : query.promise;
  if (running !== undefined) {
    if (followed.has(running)) return;
    followed.add(running);
    const again = () => {
      if (query.promise === running) align(client, query);
    };
    void running.then(again, again);
    return;
  }
  if (query.getObserversCount() === 0) {
    clearAnswer(client, query);
    return;
  }
  if (data !== undefined || status === 'error' || query.isActive()) {
    query.invalidate();
    void query.fetch().catch(() => undefined);
  }
}

function readAgain(client: QueryClient): void {
  signalEpochs.set(client, (signalEpochs.get(client) ?? 0) + 1);
  notifyManager.batch(() => {
    for (const query of client.getQueryCache().getAll()) {
      align(client, query);
    }
  });
}

export function watchPermissionAnswers(client: QueryClient): () => void {
  const last = new Map<string, string>();
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    const { query, action } = event;
    if (action.type !== 'success' && action.type !== 'error' && action.type !== 'failed') return;
    if (action.type !== 'success') {
      if (refuses(action.error) && query.state.data !== undefined && isProtected(query)) {
        if (action.type === 'failed') settleRefused(query, action.error);
        else dropAnswer(query);
      }
      if (!PERMISSION_READS.has(query.queryKey[0]) || !refuses(action.error)) return;
    }
    if (!PERMISSION_READS.has(query.queryKey[0])) return;
    const key = query.queryHash;
    const next = action.type === 'success' ? said(query) : 'refused';
    if (next === undefined) return;
    const before = last.get(key);
    last.set(key, next);
    if (before !== undefined && before !== next) readAgain(client);
  });
  return () => last.clear();
}
