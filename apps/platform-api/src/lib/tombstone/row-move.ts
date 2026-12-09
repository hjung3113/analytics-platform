import { is, SQL, sql } from 'drizzle-orm';
import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';

import type { DrizzleTx } from '../../db/tx.js';

export interface RowMove {
  from: PgTable;
  to: PgTable;
  /** Same-name column pairs copied inside PostgreSQL, including the shared primary key. */
  columns: ReadonlyArray<readonly [destination: PgColumn, source: PgColumn]>;
  /** Bound values or source-free SQL. Columns in neither list take their destination defaults. */
  set?: ReadonlyArray<readonly [destination: PgColumn, value: SQL | string | number | boolean | null]>;
  key: string | number;
  /** The caller's scope on the keyed row. Reference columns of `from` only. */
  where: SQL;
}

export type RowMoveResult = 'moved' | 'missing' | 'occupied';

export class RowMoveError extends Error {
  constructor(readonly code: 'incomplete', detail: string, options?: ErrorOptions) {
    super(`row move: ${detail}`, options);
  }
}

/** Drizzle's `sql.identifier` does not escape quotes inside the name. */
const quoted = (name: string) => sql.raw(`"${name.replaceAll('"', '""')}"`);
const qualified = (table: PgTable) => {
  const { name, schema } = getTableConfig(table);
  return schema ? sql`${quoted(schema)}.${quoted(name)}` : quoted(name);
};
const tableName = (table: PgTable) => {
  const { name, schema } = getTableConfig(table);
  return schema ? `${schema}.${name}` : name;
};

const primaryKey = (table: PgTable) => {
  const keys = getTableConfig(table).columns.filter(column => column.primary);
  const [key] = keys;
  if (!key || keys.length !== 1) {
    throw new Error(`row move: ${tableName(table)} needs a single-column primary key, has ${keys.length}`);
  }
  return key.name;
};

type MoveTally = { found: boolean; occupied: boolean; deleted: number; inserted: number };

/**
 * Moves one row inside an open transaction. Callers lock that row under the same scope before checking its revision
 * or deriving values for `set`. The `where` filter references only `from` columns, and this helper leaves `from`
 * unaliased. Copied columns stay in PostgreSQL and retain their stored precision.
 *
 * Unequal counts raise `incomplete` in PostgreSQL and leave the transaction aborted. If the caller catches the error
 * and returns normally, PostgreSQL still rolls back at commit. If a scoped row with a free destination is skipped
 * and both counts are zero, the helper throws `incomplete` with the transaction still usable.
 */
export async function moveRow(tx: DrizzleTx, move: RowMove): Promise<RowMoveResult> {
  const sourceKey = primaryKey(move.from);
  const destinationKey = primaryKey(move.to);
  const listed = new Set<string>();

  function listDestination(column: PgColumn) {
    if (column.table !== move.to) {
      throw new Error(`row move: destination column ${tableName(column.table)}.${column.name} does not belong to ${tableName(move.to)}`);
    }
    if (listed.has(column.name)) {
      throw new Error(`row move: destination column ${tableName(move.to)}.${column.name} is listed twice`);
    }
    listed.add(column.name);
  }

  for (const [to, from] of move.columns) {
    listDestination(to);
    if (from.table !== move.from) {
      throw new Error(`row move: source column ${tableName(from.table)}.${from.name} does not belong to the table (it should be ${tableName(move.from)}'s)`);
    }
    if (from.name !== to.name) throw new Error(`row move: column names must match: ${from.name} and ${to.name}`);
  }
  if (sourceKey !== destinationKey || !listed.has(destinationKey)) {
    throw new Error('row move: the shared primary-key column must be listed');
  }
  const assignments = move.set ?? [];
  for (const [column] of assignments) listDestination(column);

  const comma = sql`, `;
  const names = sql.join([...listed].map(quoted), comma);
  const projection = sql.join([
    ...move.columns.map(([, from]) => sql`moved.${quoted(from.name)}`),
    ...assignments.map(([column, value]) =>
      is(value, SQL) ? value : sql`cast(${value} as ${sql.raw(column.getSQLType())})`,
    ),
  ], comma);

  const source = qualified(move.from);
  const destination = qualified(move.to);
  const key = quoted(sourceKey);
  const occupied = sql`exists (select 1 from ${destination} where ${destination}.${key} = ${move.key})`;

  let tally: MoveTally | undefined;
  try {
    const { rows } = await tx.execute<MoveTally>(sql`
      with src_row as (
        select ${source}.${key} from ${source}
        where (${move.where}) and ${source}.${key} = ${move.key}
        for update
      ), occupant as (
        select ${occupied} as occupied
      ), moved as (
        delete from ${source}
        where ${source}.${key} in (select ${key} from src_row)
          and not (select occupied from occupant)
        returning *
      ), ins as (
        insert into ${destination} (${names}) select ${projection} from moved returning 1
      ), counts as (
        select (select count(*)::int from moved) as deleted,
          (select count(*)::int from ins) as inserted
      )
      select exists (select 1 from src_row) as found, (select occupied from occupant) as occupied,
        counts.deleted, counts.inserted, platform.row_move_assert(counts.deleted, counts.inserted)
      from (values (1)) as singleton(n) cross join counts
    `);
    [tally] = rows;
  } catch (error) {
    const tag = 'row_move_incomplete:';
    if (error instanceof Error && 'code' in error && error.code === 'P0001' && error.message.startsWith(tag)) {
      throw new RowMoveError('incomplete', error.message.slice(tag.length).trimStart(), { cause: error });
    }
    throw error;
  }

  if (tally === undefined) throw new Error('row move: statement returned no tally');
  if (!tally.found) return 'missing';
  if (tally.occupied) return 'occupied';
  // PostgreSQL has already asserted that every removed row was inserted.
  if (tally.deleted === 1) return 'moved';
  throw new RowMoveError('incomplete', 'removed 0 rows, expected 1');
}
