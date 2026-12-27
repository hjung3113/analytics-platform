import pg from 'pg';
import { vi } from 'vitest';

type QueryConfig = { text: string; values?: unknown[] };

export function mockPgQuery(
  answer: (config: QueryConfig) => Promise<{ rows: unknown[] }>,
  emitFetch?: (query: pg.Query) => void,
) {
  return vi.fn((config: QueryConfig | pg.Query) => {
    if (!(config instanceof pg.Query)) return answer(config);
    if (emitFetch) {
      emitFetch(config);
    } else {
      // pg.Query exposes text and values at runtime, but the type omits them.
      const { text, values } = config as pg.Query & QueryConfig;
      void answer({ text, ...(values ? { values } : {}) }).then(({ rows }) => {
        for (const row of rows) config.emit('row', row);
        config.emit('end');
      }, (error: unknown) => config.emit('error', error));
    }
    return config;
  });
}
