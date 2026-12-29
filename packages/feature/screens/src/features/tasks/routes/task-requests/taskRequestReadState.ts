import type { TaskRequestDto } from '@ap/feature-shared';
import { type QueryClient, skipToken, useQuery, useQueryClient } from '@tanstack/react-query';

import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { type ReadStamp, readBoundary, readPrecedes, roleChangeStamp } from '../../../../lib/query/refused-read';

type TaskRequestRead = { startedAt: ReadStamp; item: TaskRequestDto };
type TaskRequestReadState =
  | { denied: true; withdrawnAt: ReadStamp; latest?: TaskRequestRead }
  | { denied: false; latest: TaskRequestRead };
type TaskRequestReadStates = Record<string, TaskRequestReadState | undefined>;

const readKey = ['task-request-read-denial'] as const;

export function taskRequestReadStateKey(id: string): string {
  return id.toLowerCase();
}

export function useTaskRequestReadStates() {
  // This cache belongs to the feature session. Keep the denial and the winning
  // projection across filter changes and the ordinary queue/detail cache expiry.
  const client = useQueryClient();
  const subscribe = useCallback((changed: () => void) => client.getQueryCache().subscribe(changed), [client]);
  const getRoleChange = useCallback(() => roleChangeStamp(client), [client]);
  const lastRoleChange = useSyncExternalStore(subscribe, getRoleChange, getRoleChange);
  const { data } = useQuery<TaskRequestReadStates>({ queryKey: readKey, queryFn: skipToken, gcTime: Infinity });
  return useMemo(() => data && Object.fromEntries(Object.entries(data).map(([id, state]) => {
    if (!state?.latest || !readPrecedes(state.latest.startedAt, lastRoleChange)) return [id, state];
    return [id, state.denied ? { denied: true, withdrawnAt: state.withdrawnAt } : undefined];
  })) as TaskRequestReadStates | undefined, [data, lastRoleChange]);
}

export function recordTaskRequestDenial(client: QueryClient, id: string): void {
  const withdrawnAt = readBoundary(client);
  if (withdrawnAt === undefined) return;
  const key = taskRequestReadStateKey(id);
  client.setQueryData<TaskRequestReadStates>(readKey, (states) => ({ ...states, [key]: { denied: true, withdrawnAt } }));
}

export function recordTaskRequestReads(
  client: QueryClient,
  items: readonly TaskRequestDto[],
  startedAt: ReadStamp | undefined,
  recoversDenial = false,
): void {
  if (startedAt === undefined || readPrecedes(startedAt, roleChangeStamp(client))) return;
  client.setQueryData<TaskRequestReadStates>(readKey, (states) => {
    if (!states) return undefined;
    let next: TaskRequestReadStates | undefined;
    for (const item of items) {
      const key = taskRequestReadStateKey(item.id);
      const state = states[key];
      if (!state || (state.denied && readPrecedes(startedAt, state.withdrawnAt))) continue;
      // Order reads by start so a late earlier response, a cached page, or
      // a new page containing other IDs cannot restore old fields.
      const latest = state.latest && readPrecedes(startedAt, state.latest.startedAt) ? state.latest : { startedAt, item };
      const recovered = state.denied && recoversDenial;
      if (recovered || latest !== state.latest) {
        (next ??= { ...states })[key] = recovered ? { denied: false, latest } : { ...state, latest };
      }
    }
    return next;
  });
}

export function recordTaskRequestDecision(client: QueryClient, item: TaskRequestDto): void {
  const key = taskRequestReadStateKey(item.id);
  client.setQueryData<TaskRequestReadStates>(readKey, (states) => {
    const state = states?.[key];
    if (!state || state.denied || readPrecedes(state.latest.startedAt, roleChangeStamp(client))) return undefined;
    if (Date.parse(item.updated_at) < Date.parse(state.latest.item.updated_at)) return undefined;
    // The decision updates the request fields. Its payload does not project source access.
    const latest = { ...state.latest, item: { ...item, source: state.latest.item.source } };
    return { ...states, [key]: { denied: false, latest } };
  });
}

export function applyTaskRequestVocSource(item: TaskRequestDto, state: TaskRequestReadState | undefined): TaskRequestDto {
  if (item.source_type !== 'voc' || !state) return item;
  const source = state.denied ? undefined : state.latest.item.source;
  return source === item.source ? item : { ...item, source };
}
