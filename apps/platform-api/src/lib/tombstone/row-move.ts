// Tombstone row move (#3764): the storage step shared by every "delete now, undo from a toast" feature (notices; saved
// views, validation and permission requests to come). A delete copies the live row into its tombstone table and removes
// it from the live one; an undo copies it back. Both run inside PostgreSQL in the caller's transaction, so a persisted
// timestamp keeps every digit PostgreSQL stored (`created_at` at microsecond precision; a round trip through a
// JavaScript `Date` would keep milliseconds). One statement deletes the source row and inserts its returned values.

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
   * `[destination column, source column]` pairs with the same database name, including the primary key.
   * Each column must belong to its respective table and appear once. Unlisted columns use destination defaults.
   */
  columns: ReadonlyArray<readonly [PgColumn, PgColumn]>;
  /** The same explicit primary-key value for the source deletion, destination check and destination insertion. */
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
 * either removed no row when a move was expected or inserted a different number of rows than it deleted.
 * A count mismatch must propagate out of the transaction callback so the entire transaction rolls back.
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
/** The table's one primary-key column, used for source identity and destination occupancy. */
const primaryKey = (table: PgTable) => {
  const keys = getTableConfig(table).columns.filter(column => column.primary);
  if (keys.length !== 1) throw new Error(`row move: ${tableName(table)} needs a single-column primary key, has ${keys.length}`);
  return defined(keys[0], 'primary key column');
};

/**
 * Moves one scoped row inside `tx`, an open transaction. The delete selects by the source key and only runs
 * when the destination key is free. The insert copies its returned columns in the same statement.
 * A concurrent destination insert can raise a unique violation. A count mismatch, such as when a destination
 * trigger suppresses the insert, throws after the statement. Let this error escape the transaction callback
 * so the caller's entire transaction rolls back.
 */
export async function moveRow(tx: DrizzleTx, move: RowMove): Promise<RowMoveResult> {
  const source = qualified(move.from);
  const destination = qualified(move.to);
  const sourceKey = primaryKey(move.from).name;
  const destinationKey = primaryKey(move.to).name;
  const listed = new Set<string>();
  for (const [to, from] of move.columns) {
    if (to.table !== move.to) throw new Error(`row move: destination column ${tableName(to.table)}.${to.name} does not belong to ${tableName(move.to)}`);
    if (listed.has(to.name)) throw new Error(`row move: destination column ${tableName(move.to)}.${to.name} is listed twice`);
    listed.add(to.name);
    if (from.table !== move.from) throw new Error(`row move: source column ${tableName(from.table)}.${from.name} does not belong to the table (it should be ${tableName(move.from)}'s)`);
    if (from.name !== to.name) throw new Error(`row move: column names must match: ${from.name} and ${to.name}`);
  }
  if (sourceKey !== destinationKey || !listed.has(destinationKey)) {
    throw new Error('row move: the shared primary-key column must be listed');
  }
  const names = sql.join(move.columns.map(([to]) => quoted(to.name)), sql`, `);
  const fromKey = quoted(sourceKey);
  // A destination collision must not hide a second row the scope names.
  const candidates = await tx.execute(sql`select ${source}.${fromKey} as move_key from ${source} where ${move.where}`);
  if (candidates.rows.length > 1) throw new RowMoveError('ambiguous', `${candidates.rows.length} rows, expected 1`);
  const [candidate] = candidates.rows;
  if (candidate === undefined || String(candidate.move_key) !== String(move.key)) return { kind: 'missing' };

  const scopedKey = sql`(${move.where}) and ${source}.${fromKey} = ${move.key}`;
  const occupied = sql`exists (select 1 from ${destination} where ${destination}.${quoted(destinationKey)} = ${move.key})`;
  // Keep the driver's native types for the inserted row and reserve a separate field for the counts.
  const destinationNames = new Set(getTableConfig(move.to).columns.map(column => column.name));
  let countsField = 'move_counts';
  while (destinationNames.has(countsField)) countsField += '_';
  const result = await tx.execute(sql`
    with moved as (
      delete from ${source} where ${scopedKey} and not ${occupied}
      returning *
    ), ins as (
      insert into ${destination} (${names}) select ${names} from moved returning *
    )
    select array[(select count(*)::int from moved), (select count(*)::int from ins)] as ${quoted(countsField)}, ins.*
    from (values (1)) as tally(n) left join ins on true
  `);
  const { [countsField]: counts, ...row } = defined(result.rows[0], 'row move counts');
  const [deleted, inserted] = counts as [number, number];
  if (deleted !== inserted) {
    throw new RowMoveError('incomplete', `removed ${deleted} rows, inserted ${inserted}`);
  }
  if (inserted === 1) return { kind: 'moved', row };

  const current = await tx.execute(sql`select ${occupied} as occupied from ${source} where ${scopedKey}`);
  const [sourceRow] = current.rows;
  if (sourceRow === undefined) return { kind: 'missing' };
  if (sourceRow.occupied === true) return { kind: 'occupied' };
  throw new RowMoveError('incomplete', 'removed 0 rows, expected 1');
}
