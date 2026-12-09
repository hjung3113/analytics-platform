// Tombstone row move (#3764): the storage step shared by every "delete now, undo from a toast" feature (notices; saved
// views, validation and permission requests to come). A delete copies the live row into its tombstone table and removes
// it from the live one; an undo copies it back. Both run inside PostgreSQL in the caller's transaction, so a persisted
// timestamp keeps every digit PostgreSQL stored (`created_at` at microsecond precision; a round trip through a
// JavaScript `Date` would keep milliseconds). The move is two statements: the copy refuses when the destination
// already holds the id and answers `occupied` before anything is removed, so the two rows stay as they were.

import { sql, type SQL } from 'drizzle-orm';
import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';

import type { Tx } from '../../db/tx.js';

export interface RowMove {
  /** The table the row leaves. */
  from: PgTable;
  /** The table the row enters. */
  to: PgTable;
  /**
   * `[destination column, source column or SQL expression]`: every destination column without a default, once. A
   * source column is read from `from`; an expression is the value written in its place (a new `revision`, `now()`).
   */
  columns: ReadonlyArray<readonly [PgColumn, PgColumn | SQL]>;
  /**
   * Names the rows to move. It is evaluated against `from` for the copy and again for the removal, so it reads only
   * columns the move copies unchanged (the id and its workspace). The caller holds a row lock on each named row, so
   * one is expected; no match reads as `occupied`.
   */
  where: SQL;
}

export type RowMoveResult =
  | { kind: 'moved'; row: Record<string, unknown> }
  /** The destination already holds a row with the moving row's primary key. Nothing was written or removed. */
  | { kind: 'occupied' };

const qualified = (table: PgTable) => {
  const { name, schema } = getTableConfig(table);
  return schema ? sql`${sql.identifier(schema)}.${sql.identifier(name)}` : sql.identifier(name);
};
const sourceValue = (from: PgTable, value: PgColumn | SQL) =>
  typeof (value as PgColumn).name === 'string'
    ? sql`${qualified(from)}.${sql.identifier((value as PgColumn).name)}`
    : (value as SQL);

export async function moveRow(tx: Tx, move: RowMove): Promise<RowMoveResult> {
  const source = qualified(move.from);
  const names = sql.join(
    move.columns.map(([to]) => sql.identifier(to.name)),
    sql`, `,
  );
  const values = sql.join(
    move.columns.map(([, value]) => sourceValue(move.from, value)),
    sql`, `,
  );
  const copied = await tx.execute(sql`
    insert into ${qualified(move.to)} (${names})
    select ${values} from ${source} where ${move.where}
    on conflict do nothing
    returning *
  `);
  if (copied.rows.length === 0) return { kind: 'occupied' };
  const removed = await tx.execute(sql`delete from ${source} where ${move.where} returning 1`);
  if (removed.rows.length !== 1) {
    // Cannot happen under the caller's row lock; a throw rolls the copy back with the transaction.
    throw new Error(`row move removed ${removed.rows.length} rows, expected 1`);
  }
  return { kind: 'moved', row: copied.rows[0] as Record<string, unknown> };
}
