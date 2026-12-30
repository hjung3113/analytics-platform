import type { TaskRequestDto } from '@ap/feature-shared';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it } from 'vitest';

import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import {
  applyTaskRequestVocSource,
  recordTaskRequestDenial,
  recordTaskRequestReads,
  startTaskRequestRead,
  useTaskRequestReadStates,
} from '../taskRequestReadState';

const row: TaskRequestDto = {
  id: 'df000000-0000-4000-8000-000000000001',
  workspace_id: 'df000000-0000-4000-8000-000000000002',
  display_id: 'REQ-42',
  source_type: 'voc',
  source_id: 'df000000-0000-4000-8000-000000000003',
  primary_managed_system_id: 'df000000-0000-4000-8000-000000000004',
  evidence_summary: 'Review the report',
  requested_outcome: 'Old queue title',
  requester_actor_id: 'df000000-0000-4000-8000-000000000005',
  status: 'pending_review',
  assigned_reviewer_actor_id: null,
  assigned_reviewer_team_id: null,
  reviewer_actor_id: null,
  decision_reason: null,
  decided_at: null,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: {
    type: 'voc',
    id: 'df000000-0000-4000-8000-000000000003',
    display_id: 'VOC-42',
    title: 'Hidden report',
    relation_type: 'requested_task',
    link_id: 'df000000-0000-4000-8000-000000000006',
  },
};
const redacted = { ...row, requested_outcome: 'Current title', source: undefined };

function observe(client: QueryClient) {
  return renderHook(() => useTaskRequestReadStates()?.[row.id], {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function pointRead(client: QueryClient, answer: () => TaskRequestDto | Promise<TaskRequestDto>) {
  return client.fetchQuery({
    queryKey: ['task-request', row.id],
    queryFn: async () => {
      const order = startTaskRequestRead();
      const item = await answer();
      recordTaskRequestReads(client, [item], order, true);
      return item;
    },
    retry: false,
  });
}

it('retains the latest drawer title and source masking after ordinary query expiry', async () => {
  const client = createFeatureQueryClient();
  recordTaskRequestDenial(client, row.id);
  await pointRead(client, () => redacted);
  client.removeQueries({ queryKey: ['task-request', row.id], exact: true });

  const { result } = observe(client);
  expect(result.current?.latest?.item.requested_outcome).toBe('Current title');
  expect(applyTaskRequestVocSource(row, result.current).source).toBeUndefined();
});

it('keeps a same-role denial when an older read completes after it', async () => {
  const client = createFeatureQueryClient();
  let finish!: (item: TaskRequestDto) => void;
  const read = pointRead(client, () => new Promise(resolve => { finish = resolve; }));
  recordTaskRequestDenial(client, row.id);

  finish(row);
  await read;
  const { result } = observe(client);
  expect(result.current?.denied).toBe(true);
  expect(result.current?.latest).toBeUndefined();

  await pointRead(client, () => redacted);
  await waitFor(() => expect(result.current?.latest?.item).toEqual(redacted));
});
