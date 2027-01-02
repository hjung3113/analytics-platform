import type { ListTasksResponse, TaskDto, TaskStatus } from '@ap/feature-shared';
import { type InfiniteData, type Query, type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { saveReadStart, useSaveSequence } from '../../../lib/query/use-save-frame';
import { useReadRevision } from '../../../lib/query/use-read';

function isTaskAnswer({ queryKey }: Query) {
  return queryKey[0] === 'task' || (queryKey[0] === 'tasks' && (queryKey[1] === 'board' || queryKey[3] === 'pages'));
}

export function useTaskStatusSequence() {
  useReadRevision();
  return useSaveSequence<TaskStatus>('task-status', isTaskAnswer, answerVersion);
}

export function taskAnswerStart(client: QueryClient, queryKey: QueryKey, data: unknown) {
  return saveReadStart(client, client.getQueryCache().find({ queryKey, exact: true }), data);
}

export function useTaskStatusIntents(queryKey: QueryKey, data: TaskDto | undefined) {
  const client = useQueryClient();
  const { wanted } = useTaskStatusSequence();
  const at = taskAnswerStart(client, queryKey, data);
  return useMemo(() => at === undefined ? [] : wanted.filter((intent) => intent.at >= at), [at, wanted]);
}

function answerVersion(query: Query, id: string) {
  const data = query.state.data as TaskDto | ListTasksResponse | InfiniteData<ListTasksResponse> | undefined;
  if (!data) return;
  const rows = 'id' in data ? [data] : 'pages' in data
    ? data.pages.flatMap((page) => page.items) : data.items;
  let latest: TaskDto | undefined;
  for (const task of rows) {
    if (task.id === id && (!latest || task.updated_at > latest.updated_at)) latest = task;
  }
  return latest && { version: latest.updated_at, target: latest.status };
}

export function taskWriteBasis(client: QueryClient, id: string, initial: { version: string; target: TaskStatus }) {
  let basis = initial;
  for (const query of client.getQueryCache().getAll()) {
    if (!isTaskAnswer(query) || saveReadStart(client, query, query.state.data) === undefined) continue;
    const answer = answerVersion(query, id);
    if (answer && answer.version >= basis.version) basis = answer;
  }
  return basis;
}
