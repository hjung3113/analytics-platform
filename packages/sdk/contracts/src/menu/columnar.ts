/**
 * Chunked menu-query params validation and columnar row packing (#4934).
 * Pure, dependency-free so both `@ap/mock-server` (via `@ap/contracts`) and `@ap/platform-api`
 * (via the `@ap/contract-schemas/columnar` server leaf) share one runtime implementation.
 */

export type ChunkSpec = { maxMinutes: number };
export type ColumnsSpec = { dictionary: readonly string[] };

declare const columnarRowsBrand: unique symbol;

export type ColumnarDictionaryColumn<T = unknown> = { values: T[]; at: number[] };
export type ColumnarColumn<T = unknown> = T[] | ColumnarDictionaryColumn<T>;
export type ColumnarRows = {
  count: number;
  columns: Record<string, ColumnarColumn>;
  /** Type-only marker separating explicit `ColumnarRows` endpoints from structurally matching ordinary responses; absent at runtime. */
  readonly [columnarRowsBrand]?: true;
};

const CHUNK_VERSION_MAX_LENGTH = 200;

const CALENDAR_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;
const MINUTE_MS = 60_000;

/** Wall-clock epoch ms of `YYYY-MM-DDTHH:mm:ss` read as UTC digits, or NaN for an impossible date or other form. */
function calendarTimeMs(value: unknown): number {
  const match = typeof value === 'string' ? CALENDAR_TIME.exec(value) : null;
  if (!match) return Number.NaN;
  const [y, mo, d, h, mi, s] = match.slice(1).map(Number) as [number, number, number, number, number, number];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  const valid =
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === mo - 1 &&
    date.getUTCDate() === d &&
    h <= 23 &&
    mi <= 59 &&
    s <= 59;
  return valid ? date.getTime() : Number.NaN;
}

/**
 * Step 2 judgment for a `chunk` endpoint (before permission, server and mock alike).
 * Returns a rule-naming message without echoing request values, or `null` when valid.
 */
export function chunkParamsProblem(
  chunk: ChunkSpec,
  context: { from?: unknown; to?: unknown },
  params: Readonly<Record<string, unknown>>,
): string | null {
  const fromMs = calendarTimeMs(params.from);
  const toMs = calendarTimeMs(params.to);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) {
    return 'chunk params from and to must be calendar times YYYY-MM-DDTHH:mm:ss';
  }
  if (!(fromMs < toMs)) {
    return 'chunk param from must be before to';
  }
  const ctxFromMs = calendarTimeMs(context.from);
  const ctxToMs = calendarTimeMs(context.to);
  if (Number.isNaN(ctxFromMs) || Number.isNaN(ctxToMs) || fromMs < ctxFromMs || toMs > ctxToMs) {
    return 'chunk window must lie within context.from and context.to';
  }
  if (toMs - fromMs > chunk.maxMinutes * MINUTE_MS) {
    return 'chunk window exceeds chunk.maxMinutes';
  }
  const { version } = params;
  if (typeof version !== 'string' || version.trim().length === 0 || version.length > CHUNK_VERSION_MAX_LENGTH) {
    return `chunk param version must be a non-blank string of at most ${CHUNK_VERSION_MAX_LENGTH} characters`;
  }
  return null;
}

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isColumnCell = (value: unknown): boolean =>
  value === null || typeof value === 'string' || typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value));

function isCellArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!isColumnCell(value[i])) return false;
  }
  return true;
}

/**
 * Packs a row array into the columnar wire shape in the field order of the first row.
 * Returns `null` for invalid rows or cells, or when rows do not share the same own keys.
 * Safe for keys such as `__proto__` and `constructor`.
 */
export function packColumnarRows(rows: readonly unknown[], spec: ColumnsSpec): ColumnarRows | null {
  if (rows.length === 0) return { count: 0, columns: {} };
  const first = rows[0];
  if (!isRecordObject(first)) return null;
  const keys = Object.keys(first);
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!isRecordObject(row)) return null;
    const rowKeys = Object.keys(row);
    if (rowKeys.length !== keys.length) return null;
    for (const key of keys) {
      if (!Object.hasOwn(row, key)) return null;
    }
  }
  const dict = new Set(spec.dictionary);
  const columns: Record<string, ColumnarColumn> = {};
  for (const key of keys) {
    if (dict.has(key)) {
      const values: unknown[] = [];
      const indexByValue = new Map<unknown, number>();
      const at: number[] = new Array<number>(rows.length);
      for (let i = 0; i < rows.length; i += 1) {
        const value = (rows[i] as Record<string, unknown>)[key];
        if (!isColumnCell(value)) return null;
        let index = indexByValue.get(value);
        if (index === undefined) {
          index = values.length;
          values.push(value);
          indexByValue.set(value, index);
        }
        at[i] = index;
      }
      Object.defineProperty(columns, key, {
        value: { values, at },
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      const column: unknown[] = new Array<unknown>(rows.length);
      for (let i = 0; i < rows.length; i += 1) {
        const value = (rows[i] as Record<string, unknown>)[key];
        if (!isColumnCell(value)) return null;
        column[i] = value;
      }
      Object.defineProperty(columns, key, {
        value: column,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return { count: rows.length, columns };
}

/**
 * Validates the columnar shape returned by an envelope upstream:
 * `{ count, columns }` with exact keys, every column length equal to `count`, and dictionary indices in range.
 */
export function isValidColumnarRows(value: unknown, spec: ColumnsSpec): value is ColumnarRows {
  if (!isRecordObject(value)) return false;
  const topKeys = Object.keys(value);
  if (topKeys.length !== 2 || !Object.hasOwn(value, 'count') || !Object.hasOwn(value, 'columns')) return false;
  const { count, columns } = value;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return false;
  if (!isRecordObject(columns)) return false;
  const colKeys = Object.keys(columns);
  if (count === 0) return colKeys.length === 0;
  const dictionary = new Set(spec.dictionary);
  for (const key of colKeys) {
    const col = columns[key];
    if (!dictionary.has(key)) {
      if (!isCellArray(col) || col.length !== count) return false;
      continue;
    }
    if (!isRecordObject(col)) return false;
    const dictKeys = Object.keys(col);
    if (dictKeys.length !== 2 || !Object.hasOwn(col, 'values') || !Object.hasOwn(col, 'at')) return false;
    const { values, at } = col;
    if (!isCellArray(values) || !Array.isArray(at) || at.length !== count) return false;
    for (let i = 0; i < at.length; i += 1) {
      const idx = at[i];
      if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= values.length) return false;
    }
  }
  return true;
}
