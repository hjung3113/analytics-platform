import type pg from 'pg';

/**
 * Keeps autovacuum off the knowledge `tables` until the returned function runs, so a test can assert what an explicit
 * ANALYZE did. `knowledge.analyze_search_tables()` skips a locked table on purpose (`ANALYZE (SKIP_LOCKED)`), and an
 * autovacuum pass on the table holds that lock. The `ALTER TABLE` waits for a running pass to leave. `pool` connects as
 * the table owner.
 */
export async function pauseAutovacuum(pool: pg.Pool, tables: readonly string[]): Promise<() => Promise<void>> {
  for (const table of tables) await pool.query(`alter table knowledge.${table} set (autovacuum_enabled = false)`);
  return async () => {
    for (const table of tables) await pool.query(`alter table knowledge.${table} reset (autovacuum_enabled)`);
  };
}
