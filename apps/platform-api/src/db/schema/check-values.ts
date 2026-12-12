import { sql } from 'drizzle-orm';

/** Quote a static value for DDL, where parameter placeholders are unavailable. */
export function checkValue(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function checkValues(values: readonly string[]) {
  return sql.raw(`(${values.map(checkValue).join(',')})`);
}
