const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Text every saved-view path stores: no NUL and no unpaired surrogate (PostgreSQL `text`/`jsonb` cannot hold them). The one rule the server, the HTTP adapter, the mock store and the browser import share (#2991). */
export function isWellFormedText(value: string): boolean {
  return !value.includes('\u0000') && !LONE_SURROGATE.test(value);
}
