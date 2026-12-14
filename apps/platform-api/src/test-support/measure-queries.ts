import pg from 'pg';
import { expect, vi } from 'vitest';

/** Counts application-role statements, including transaction control, after one warm-up. */
export async function measureQueries(label: string, request: () => Promise<unknown>): Promise<number> {
  await request();
  const query = vi.spyOn(pg.Client.prototype, 'query');
  try {
    const samples: number[] = [];
    const counts: number[] = [];
    for (let sample = 0; sample < 5; sample++) {
      query.mockClear();
      const start = performance.now();
      await request();
      samples.push(performance.now() - start);
      counts.push(query.mock.calls.length);
    }
    console.info(label, { counts, milliseconds: samples.map(ms => ms.toFixed(2)) });
    expect(new Set(counts).size).toBe(1);
    return counts[0] ?? 0;
  } finally {
    query.mockRestore();
  }
}
