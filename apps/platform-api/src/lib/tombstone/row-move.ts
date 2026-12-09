// Tombstone row move (#3764): the storage step shared by every "delete now, undo from a toast" feature (notices; saved
// views, validation and permission requests to come). A delete copies the live row into its tombstone table and removes
// it from the live one; an undo copies it back. Both run inside PostgreSQL in the caller's transaction, so a persisted
// timestamp keeps every digit PostgreSQL stored (`created_at` at microsecond precision; a round trip through a
// JavaScript `Date` would keep milliseconds). One statement deletes the source row and inserts its returned values.

import { mapColumnsInSQLToAlias, sql, type SQL } from 'drizzle-orm';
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
   * place (a new `revision`, `now()`). Use Drizzle columns in expressions so the helper can bind source references
   * to the deleted row. A mapped primary-key expression must be stable for the source row so the occupancy check
   * uses the key the insert will write.
   */
  columns: ReadonlyArray<readonly [PgColumn, PgColumn | SQL]>;
  /** The primary key of the row to move, in `from`'s own primary-key column. The removal is bound to this value. */
  key: string | number;
  /**
   * The caller's scope (the workspace and the like), evaluated against `from` only. Together with `key` it must
   * name exactly one row: no row is `missing`, two or more is an `ambiguous` refusal that changes nothing. The
   * notice caller holds a row lock on the row.
   */
  where: SQL;
}

export type RowMoveResult =
  | { kind: 'moved'; row: Record<string, unknown> }
  /** The destination's primary key is taken. Nothing was written or removed. */
  | { kind: 'occupied' }
  /** `from` holds no row with `key` under `where`. */
  | { kind: 'missing' };

/**
 * A refusal that throws. `ambiguous` means the scope names more than one row. `incomplete` means the statement
 * returned no row and the keyed source still exists with a free destination key. These refusals leave the
 * transaction usable and preserve the source.
 */
export class RowMoveError extends Error {
  readonly code: 'ambiguous' | 'incomplete';
  constructor(code: 'ambiguous' | 'incomplete', detail: string) {
    super(`row move: ${detail}`);
    this.code = code;
  }
}

/** A double-quoted identifier with embedded quotes doubled: Drizzle's `sql.identifier` leaves them as they are. */
const quoted = (name: string) => sql.raw(`"${name.replaceAll('"', '""')}"`);
const qualified = (table: PgTable) => {
  const { name, schema } = getTableConfig(table);
  return schema ? sql`${quoted(schema)}.${quoted(name)}` : quoted(name);
};
const tableName = (table: PgTable) => { const { name, schema } = getTableConfig(table); return schema ? `${schema}.${name}` : name; };
const isColumn = (value: PgColumn | SQL): value is PgColumn => typeof (value as PgColumn).name === 'string';
/** The table's one primary-key column, used for source identity and destination occupancy. */
const primaryKey = (table: PgTable) => {
  const keys = getTableConfig(table).columns.filter(column => column.primary);
  if (keys.length !== 1) throw new Error(`row move: ${tableName(table)} needs a single-column primary key, has ${keys.length}`);
  return defined(keys[0], 'primary key column');
};

/**
 * Moves one scoped row inside `tx`, an open transaction. The delete selects by the source key and only runs
 * when the destination key is free. It returns the mapped values to the insert in the same statement.
 * The destination must insert the row or raise an error. A concurrent destination insert can raise a unique
 * violation. SQL errors propagate so the caller's transaction rolls back.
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
    move.columns.map(([, value]) => (isColumn(value) ? sql`moved.${quoted(value.name)}` : mapColumnsInSQLToAlias(value, 'moved'))),
    sql`, `,
  );
  const fromKey = quoted(primaryKey(move.from).name);
  // A destination collision must not hide a second row the scope names.
  const candidates = await tx.execute(sql`select ${source}.${fromKey} as move_key from ${source} where ${move.where}`);
  if (candidates.rows.length > 1) throw new RowMoveError('ambiguous', `${candidates.rows.length} rows, expected 1`);
  const [candidate] = candidates.rows;
  if (candidate === undefined || String(candidate.move_key) !== String(move.key)) return { kind: 'missing' };

  const destinationKey = primaryKey(move.to).name;
  const keyMapping = move.columns.find(([to]) => to.name === destinationKey)?.[1];
  const mappedKey = keyMapping === undefined ? sql`${move.key}` : isColumn(keyMapping) ? sql`${source}.${quoted(keyMapping.name)}` : keyMapping;
  const scopedKey = sql`(${move.where}) and ${source}.${fromKey} = ${move.key}`;
  const occupied = sql`exists (select 1 from ${destination} where ${destination}.${quoted(destinationKey)} = (${mappedKey}))`;
  const moved = await tx.execute(sql`
    with moved as (
      delete from ${source} where ${scopedKey} and not ${occupied}
      returning *
    )
    insert into ${destination} (${names}) select ${values} from moved returning *
  `);
  const [row] = moved.rows;
  if (row !== undefined) return { kind: 'moved', row };

  const current = await tx.execute(sql`select ${occupied} as occupied from ${source} where ${scopedKey}`);
  const [sourceRow] = current.rows;
  if (sourceRow === undefined) return { kind: 'missing' };
  if (sourceRow.occupied === true) return { kind: 'occupied' };
  throw new RowMoveError('incomplete', 'removed 0 rows, expected 1');
}
