import { notifyManager, type Query, type QueryClient } from '@tanstack/react-query';

import { ApiError } from '../api/types';
import { clearAnswer, dropAnswer, settleRefused } from './refused-read';

const PERMISSION_READS = new Set<unknown>(['permission-check', 'permission-scope', 'managed-system-scope']);
const signalEpochs = new WeakMap<QueryClient, number>();

export function permissionSignalEpoch(client: QueryClient): number {
  return signalEpochs.get(client) ?? 0;
}

function isUnprotectedQuery(query: Query): boolean {
  const [family, second] = query.queryKey;
  return (
    family === 'me' ||
    PERMISSION_READS.has(family) ||
    (family === 'surveys' && second === 'results-read-denial')
  );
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

function readAgain(client: QueryClient): void {
  signalEpochs.set(client, (signalEpochs.get(client) ?? 0) + 1);
  notifyManager.batch(() => {
    for (const query of client.getQueryCache().getAll()) {
      if (isUnprotectedQuery(query)) continue;
      if (!query.isActive()) {
        clearAnswer(client, query);
        continue;
      }
      void query.cancel({ silent: true });
      query.setState({ fetchStatus: 'idle' });
      query.invalidate();
      void query.fetch().catch(() => undefined);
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
      if (refuses(action.error) && query.state.data !== undefined && !isUnprotectedQuery(query)) {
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
