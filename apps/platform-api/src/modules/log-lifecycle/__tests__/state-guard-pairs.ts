import type { Pool } from 'pg';
import { expect } from 'vitest';

import { defined } from '../../../test-support/defined.js';

export async function installedGuardSource(pool: Pool, guard: string): Promise<string> {
  const { rows } = await pool.query<{ body: string }>('select pg_get_functiondef($1::regprocedure) as body', [guard]);
  return defined(rows[0]).body;
}

export async function expectInstalledGuardPairs<State extends string>(
  pool: Pool, guard: string, marker: string, legal: Readonly<Record<State, readonly State[]>>,
): Promise<void> {
  const source = await installedGuardSource(pool, guard);
  const block = new RegExp(`-- ${marker} begin\\n([\\s\\S]*?)-- ${marker} end`).exec(source)?.[1] ?? '';
  const pairs = [...block.matchAll(/(?:OLD|NEW)\.\w+ = '(\w+)' AND NEW\.\w+ IN \(([^)]*)\)/g)]
    .flatMap(([, from, destinations]) => [...(destinations ?? '').matchAll(/'(\w+)'/g)].map(([, to]) => `${from}/${to}`));
  const states = Object.keys(legal) as State[];
  expect(pairs.sort()).toEqual(states.flatMap((from) => legal[from].map((to) => `${from}/${to}`)).sort());
}
