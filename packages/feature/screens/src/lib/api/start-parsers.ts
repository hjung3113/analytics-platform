import type { ApiParser, LazyApiParser } from './client';

/**
 * The parser of a read whose module is in the start: its schema loads beside the request (#4924). Each read imports again, so a file that
 * failed to load fails that read only.
 */
export const startParser = <T>(pick: (schemas: typeof import('./start-schemas')) => ApiParser<T>): LazyApiParser<T> => ({
  load: async () => pick(await import('./start-schemas')),
});
