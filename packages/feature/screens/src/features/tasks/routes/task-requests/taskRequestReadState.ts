import type { TaskRequestDto } from '@ap/feature-shared';
import { type QueryClient, skipToken } from '@tanstack/react-query';
import { useMemo } from 'react';

import { useCheckQuery } from '../../../../lib/query/use-read';

type TaskRequestRead = { order: number; item: TaskRequestDto };
type TaskRequestReads = Record<string, TaskRequestRead | undefined>;
type TaskRequestDenials = Record<string, { denied: boolean; order: number } | undefined>;
type TaskRequestReadState = { denied: boolean; latest?: TaskRequestRead | undefined };

let readOrder = 0;

export function startTaskRequestRead(): number {
  return ++readOrder;
}

// Both belong to the feature session. The decision and its order are this browser's own. The items are answers of the server, so a refusal
// takes them like any other answer.
const denialKey = ['task-request-read-denial'] as const;
const latestKey = ['task-request-latest-read'] as const;

export function taskRequestReadStateKey(id: string): string {
  return id.toLowerCase();
}

/** Kept across filter changes and the ordinary queue/detail cache expiry. */
export function useTaskRequestReadStates(): Record<string, TaskRequestReadState | undefined> | undefined {
  const { shown: denials } = useCheckQuery<TaskRequestDenials>({ queryKey: denialKey, queryFn: skipToken, gcTime: Infinity });
  const { shown: latest } = useCheckQuery<TaskRequestReads>({ queryKey: latestKey, queryFn: skipToken, gcTime: Infinity });
  return useMemo(() => denials && Object.fromEntries(
    Object.entries(denials).map(([id, denial]) => [id, denial && { denied: denial.denied, latest: latest?.[id] }]),
  ), [denials, latest]);
}

export function recordTaskRequestDenial(client: QueryClient, id: string): void {
  const order = startTaskRequestRead();
  const key = taskRequestReadStateKey(id);
  client.setQueryData<TaskRequestReads>(latestKey, (reads) => reads && { ...reads, [key]: undefined });
  client.setQueryData<TaskRequestDenials>(denialKey, (denials) => ({ ...denials, [key]: { denied: true, order } }));
}

export function recordTaskRequestReads(
  client: QueryClient,
  items: readonly TaskRequestDto[],
  order: number,
  recoversDenial = false,
): void {
  for (const item of items) {
    const key = taskRequestReadStateKey(item.id);
    const denial = client.getQueryData<TaskRequestDenials>(denialKey)?.[key];
    if (!denial || order <= denial.order) continue;
    // Order reads by start so a late earlier response, a cached page, or
    // a new page containing other IDs cannot restore old fields.
    client.setQueryData<TaskRequestReads>(latestKey, (reads) =>
      (reads?.[key]?.order ?? 0) > order ? reads : { ...reads, [key]: { order, item } });
    if (denial.denied && recoversDenial) {
      client.setQueryData<TaskRequestDenials>(denialKey, (denials) => ({ ...denials, [key]: { ...denial, denied: false } }));
    }
  }
}

export function recordTaskRequestDecision(client: QueryClient, item: TaskRequestDto): void {
  const key = taskRequestReadStateKey(item.id);
  if (client.getQueryData<TaskRequestDenials>(denialKey)?.[key]?.denied !== false) return;
  client.setQueryData<TaskRequestReads>(latestKey, (reads) => {
    const latest = reads?.[key];
    if (!latest || Date.parse(item.updated_at) < Date.parse(latest.item.updated_at)) return undefined;
    // The decision updates the request fields. Its payload does not project source access.
    return { ...reads, [key]: { ...latest, item: { ...item, source: latest.item.source } } };
  });
}

export function applyTaskRequestVocSource(item: TaskRequestDto, state: TaskRequestReadState | undefined): TaskRequestDto {
  if (item.source_type !== 'voc' || !state) return item;
  if (!state.denied && !state.latest) return item;
  const source = state.denied ? undefined : state.latest?.item.source;
  return source === item.source ? item : { ...item, source };
}
