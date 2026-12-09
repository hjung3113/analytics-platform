// Tombstone row move (#3764): the storage step shared by every "delete now, undo from a toast" feature (notices; saved
// views, validation and permission requests to come). A delete copies the live row into its tombstone table and removes
// it from the live one; an undo copies it back. Both run inside PostgreSQL in the caller's transaction, so a persisted
// timestamp keeps every digit PostgreSQL stored (`created_at` at microsecond precision; a round trip through a
// JavaScript `Date` would keep milliseconds). The move runs inside its own savepoint on the caller's open
// transaction: one row named by its primary key, copied then removed together or not at all.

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
  /** The primary key of the row to move, in `from`'s own primary-key column. The removal is bound to this value. */
  key: string | number;
  /**
   * The caller's scope (the workspace and the like), evaluated against `from` only. Together with `key` it must
   * name exactly one row: no row is `missing`, two or more is an `ambiguous` refusal that changes nothing. The
   * caller holds a row lock on the row.
   */
  where: SQL;
}

export type RowMoveResult =
  | { kind: 'moved'; row: Record<string, unknown> }
  /** The destination's primary key is taken. Nothing was written or removed. */
  | { kind: 'occupied' }
  /** `from` holds no row with `key` under `where` (under the caller's row lock: it left between the lock and the move). */
  | { kind: 'missing' };

/**
 * A refusal that throws. `ambiguous`: `where` names two or more rows, so `key` does not identify one row; nothing
 * moved. `incomplete`: the copy or the removal did not touch exactly the one row; the helper's savepoint rolled the
 * whole move back. A caller may catch it inside its own transaction callback: no statement of the move survives.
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
/** The table's one primary-key column: the conflict target on the way in, the removed row's identity on the way out. */
const primaryKey = (table: PgTable) => {
  const keys = getTableConfig(table).columns.filter(column => column.primary);
  if (keys.length !== 1) throw new Error(`row move: ${tableName(table)} needs a single-column primary key, has ${keys.length}`);
  return defined(keys[0], 'primary key column');
};

/**
 * Moves one row from `move.from` to `move.to` inside `tx`, an open transaction. The candidate is selected first
 * (`where` must name exactly the one row whose primary key is `key`), then copied and removed inside a savepoint of
 * the helper's own: an error after the copy — thrown through the caller or caught by it — leaves neither statement,
 * and the caller's transaction stays usable. `tx` takes the transaction client only; a pool-backed `Db` does not
 * compile.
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
  const fromKey = quoted(primaryKey(move.from).name);
  return tx.transaction(async (savepoint: DrizzleTx) => {
    // Before anything is written: a destination collision must not hide a second row the predicate names.
    const candidates = await savepoint.execute(sql`select ${source}.${fromKey} as move_key from ${source} where ${move.where}`);
    if (candidates.rows.length > 1) throw new RowMoveError('ambiguous', `${candidates.rows.length} rows, expected 1`);
    const [candidate] = candidates.rows;
    if (candidate === undefined || String(candidate.move_key) !== String(move.key)) return { kind: 'missing' as const };
    const copied = await savepoint.execute(sql`
      insert into ${destination} (${names})
      select ${values} from ${source} where (${move.where}) and ${source}.${fromKey} = ${move.key}
      on conflict (${quoted(primaryKey(move.to).name)}) do nothing
      returning *
    `);
    const [first] = copied.rows;
    // The destination's primary key refused the row: the candidate was just proven present.
    if (first === undefined) return { kind: 'occupied' as const };
    if (copied.rows.length !== 1) throw new RowMoveError('incomplete', `copied ${copied.rows.length} rows, expected 1`);
    // Bound to the key the caller gave, never to a destination value: that may be an expression or a default.
    const removed = await savepoint.execute(sql`
      delete from ${source} where ${source}.${fromKey} = ${move.key}
      returning 1
    `);
    if (removed.rows.length !== 1) throw new RowMoveError('incomplete', `removed ${removed.rows.length} rows, expected 1`);
    return { kind: 'moved' as const, row: first as Record<string, unknown> };
  });
}
