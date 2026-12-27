import type { ApiParser, LazyApiParser } from '../lib/api/client';

/** What `apiRequest` does with its parser, for a fake of it: a parser in its own file is loaded first (#4924). */
export async function parseWith<T>(parser: ApiParser<T> | LazyApiParser<T>, body: unknown): Promise<T> {
  const ready = 'load' in parser ? await parser.load() : parser;
  return typeof ready === 'function' ? ready(body) : ready.parse(body);
}
