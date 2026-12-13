import { sql } from 'drizzle-orm';

/** Quote a static SQL string value. */
export function checkValue(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function checkValues(values: readonly string[], separator: ',' | ', ' = ',') {
  return sql.raw(`(${values.map(checkValue).join(separator)})`);
}

/** Inline a literal checked against the column's state union, preserving SQL predicates. */
export function stateLiteral<State extends string>(value: State) {
  return sql.raw(checkValue(value));
}
