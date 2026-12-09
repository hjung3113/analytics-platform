// Tombstone row move (#3764): the storage step shared by every "delete now, undo from a toast" feature (notices; saved
// views, validation and permission requests to come). A delete copies the live row into its tombstone table and removes
// it from the live one; an undo copies it back. Both run inside PostgreSQL in the caller's transaction, so a persisted
// timestamp keeps every digit PostgreSQL stored (`created_at` at microsecond precision; a round trip through a
// JavaScript `Date` would keep milliseconds). The move is two statements on one open transaction: the copy refuses
// when the destination's primary key is taken (`occupied`) and the removal names the one row the copy returned.

import { sql, type SQL } from 'drizzle-orm';
import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';

import type { DrizzleTx } from '../../db/tx.js';
import { defined } from '../../test-support/defined.js';

export interface RowMove {
  /** The table the row leaves. */
  from: PgTable;
  /** The table the row enters. */
  to: PgTable;
  /**
   * `[destination column, source column or SQL expression]`: every destination column without a default, once. A
   * source column must belong to `from` and a destination column to `to` (checked before any statement runs; a
   * column of another table with the same physical name is refused). An expression is the value written in its
   * place (a new `revision`, `now()`); its own column references are the caller's to keep inside `from`.
   */
  columns: ReadonlyArray<readonly [PgColumn, PgColumn | SQL]>;
  /**
   * Names the row to move. It is evaluated against `from` for the copy and again for the removal, so it reads only
   * columns the move copies unchanged (the id and its workspace). The caller holds a row lock on the row, so one
   * is expected: no match is `missing`, more than one is an error that rolls the transaction back.
   */
  where: SQL;
}

export type RowMoveResult =
  | { kind: 'moved'; row: Record<string, unknown> }
  /** The destination's primary key is taken. Nothing was written or removed. */
  | { kind: 'occupied' }
  /** `from` holds no row under `where` (under the caller's row lock: it left between the lock and the move). */
  | { kind: 'missing' };

/** A double-quoted identifier with embedded quotes doubled: Drizzle's `sql.identifier` leaves them as they are. */
const quoted = (name: string) => sql.raw(`"${name.replaceAll('"', '""')}"`);
const qualified = (table: PgTable) => {
  const { name, schema } = getTableConfig(table);
  return schema ? sql`${quoted(schema)}.${quoted(name)}` : quoted(name);
};
const tableName = (table: PgTable) => { const { name, schema } = getTableConfig(table); return schema ? `${schema}.${name}` : name; };
const isColumn = (value: PgColumn | SQL): value is PgColumn => typeof (value as PgColumn).name === 'string';
/** The table's one primary-key column: the conflict target on the way in, the removed row's identity on the way out. */
const primaryKey = (table: PgTable) => {
  const keys = getTableConfig(table).columns.filter(column => column.primary);
  if (keys.length !== 1) throw new Error(`row move: ${tableName(table)} needs a single-column primary key, has ${keys.length}`);
  return defined(keys[0], 'primary key column');
};

/**
 * Moves one row from `move.from` to `move.to` inside `tx`, an open transaction: the copy and the removal commit or
 * roll back together, so `tx` takes the transaction client only and a pool-backed `Db` does not compile.
 */
export async function moveRow(tx: DrizzleTx, move: RowMove): Promise<RowMoveResult> {
  const source = qualified(move.from);
  const destination = qualified(move.to);
  const listed = new Set<string>();
  for (const [to, value] of move.columns) {
    if (to.table !== move.to) throw new Error(`row move: destination column ${tableName(to.table)}.${to.name} does not belong to ${tableName(move.to)}`);
    if (listed.has(to.name)) throw new Error(`row move: destination column ${tableName(move.to)}.${to.name} is listed twice`);
    listed.add(to.name);
    if (isColumn(value) && value.table !== move.from) throw new Error(`row move: source column ${tableName(value.table)}.${value.name} does not belong to the table (it should be ${tableName(move.from)}'s)`);
  }
  const names = sql.join(
    move.columns.map(([to]) => quoted(to.name)),
    sql`, `,
  );
  const values = sql.join(
    move.columns.map(([, value]) => (isColumn(value) ? sql`${source}.${quoted(value.name)}` : value)),
    sql`, `,
  );
  const key = primaryKey(move.to).name;
  const copied = await tx.execute(sql`
    insert into ${destination} (${names})
    select ${values} from ${source} where ${move.where}
    on conflict (${quoted(key)}) do nothing
    returning *
  `);
  const first = copied.rows[0];
  if (first === undefined) {
    // The destination's primary key refused the row, or nothing matched the predicate.
    const present = await tx.execute(sql`select 1 from ${source} where ${move.where}`);
    return present.rowCount === 0 ? { kind: 'missing' } : { kind: 'occupied' };
  }
  if (copied.rows.length !== 1) throw new Error(`row move copied ${copied.rows.length} rows, expected 1`);
  // The removal is bound to the row the copy returned: the same predicate and the primary key the destination took.
  const removed = await tx.execute(sql`
    delete from ${source} where (${move.where}) and ${source}.${quoted(primaryKey(move.from).name)} = ${first[key]}
    returning 1
  `);
  if (removed.rows.length !== 1) {
    // Cannot happen under the caller's row lock; a throw rolls the copy back with the transaction.
    throw new Error(`row move removed ${removed.rows.length} rows, expected 1`);
  }
  return { kind: 'moved', row: first as Record<string, unknown> };
}
