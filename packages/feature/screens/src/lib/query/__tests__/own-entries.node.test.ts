import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskRequestDto } from '@ap/feature-shared';
import { expect, it } from 'vitest';

import { createFeatureQueryClient } from '../query-client';
import { OWN_ENTRIES } from '../read-retention';
import { ApiError } from '../../api/types';
import {
  recordTaskRequestDecision, recordTaskRequestDenial, recordTaskRequestReads, startTaskRequestRead,
} from '../../../features/tasks/routes/task-requests/taskRequestReadState';

const SRC = join(import.meta.dirname, '../../..');
const FOREVER = /(?:setQueryDefaults\(|queryKey: )([\w.]+),[^;]*?gcTime: (?:Infinity|Number\.POSITIVE_INFINITY)/g;

/** An entry that outlives its readers was written by this browser. An entry whose key is not declared in the same file is named by the file. */
function entriesThatOutliveTheirReaders(): string[][] {
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/__tests__|\.test\.|^test\//.test(file));
  return files.flatMap((file) => {
    const text = readFileSync(join(SRC, file), 'utf8');
    return [...text.matchAll(FOREVER)].map(([, name = '']) => {
      const declared = new RegExp(`${name.split('.').at(-1)}(?: =|:) \\[([^\\]]*)\\] as const`).exec(text)?.[1];
      return declared === undefined ? [file] : [...declared.matchAll(/'([^']+)'/g)].map((part) => part[1] ?? '');
    });
  });
}

/** These outlive their readers as well, but they hold items of the server, so a refusal takes them. */
const SERVER_ENTRIES = ['permission-grants-returned', 'task-request-latest-read', 'features/integration/routes/EvidenceScreen.tsx'];

it('names every cache entry that no read filled', () => {
  const named = [...OWN_ENTRIES.map((key) => key.join('/')), ...SERVER_ENTRIES];
  expect(entriesThatOutliveTheirReaders().map((key) => key.join('/')).sort()).toEqual(named.sort());
});

it('keeps the items of a Task request out of its own entry', () => {
  const client = createFeatureQueryClient();
  const item = { id: 'ONE', source_type: 'voc', updated_at: '2026-07-10T00:00:00.000Z' } as TaskRequestDto;
  recordTaskRequestDenial(client, item.id);
  recordTaskRequestReads(client, [item], startTaskRequestRead(), true);
  recordTaskRequestDecision(client, item);
  expect(client.getQueryData(['task-request-latest-read'])).toMatchObject({ one: { item } });
  expect(client.getQueryData(['task-request-read-denial'])).toEqual({ one: { denied: false, order: expect.any(Number) } });
  client.clear();
});

it('keeps what this browser wrote through a refusal, and takes an entry nobody named', async () => {
  const client = createFeatureQueryClient();
  for (const key of OWN_ENTRIES) client.setQueryData([...key, 'x'], 'own');
  client.setQueryData(['somebody forgot to name this'], 'answer');
  await client.fetchQuery({
    queryKey: ['list'], queryFn: () => Promise.reject(new ApiError(403, { code: 'permission.scope_required', message: 'no' })),
  }).catch(() => undefined);
  expect(OWN_ENTRIES.map((key) => client.getQueryData([...key, 'x']))).toEqual(OWN_ENTRIES.map(() => 'own'));
  expect(client.getQueryData(['somebody forgot to name this'])).toBeUndefined();
  client.clear();
});
