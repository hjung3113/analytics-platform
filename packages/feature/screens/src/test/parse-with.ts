import type { ApiParser } from '../lib/api/client';
import { LazyApiParser } from '../lib/api/lazy-parser';

/** What `apiRequest` does with its parser, for a fake of it: a parser in its own file is loaded first (#4924). */
export async function parseWith<T>(parser: ApiParser<T> | LazyApiParser<T>, body: unknown): Promise<T> {
  const ready = parser instanceof LazyApiParser ? await parser.load() : parser;
  return typeof ready === 'function' ? ready(body) : ready.parse(body);
}
