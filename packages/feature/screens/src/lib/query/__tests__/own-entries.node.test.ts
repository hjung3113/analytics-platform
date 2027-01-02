import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { createFeatureQueryClient } from '../query-client';
import { OWN_ENTRIES } from '../read-retention';
import { ApiError } from '../../api/types';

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

it('names every cache entry that no read filled', () => {
  const sorted = (keys: readonly (readonly string[])[]) => keys.map((key) => key.join('/')).sort();
  expect(sorted(entriesThatOutliveTheirReaders())).toEqual(sorted(OWN_ENTRIES));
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
