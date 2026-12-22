import { settleQueries } from '@ap/kernel/testing';

/** Far above what an instant fixture answer needs; it only bounds a read that never answers. */
const MAX_TURNS = 20;
const NOT_YET = new Set(['TestingLibraryElementError', 'AssertionError']);

/**
 * Waits until `read` stops throwing, for a panel whose fixture adapter answers at once or a `history` step. It counts settled event-loop turns, not
 * milliseconds: `findBy*` gives up after 1 s of clock time even when a loaded runner held the loop and the draw was next (#4569).
 * A read that never answers fails after `MAX_TURNS` with the error of `read`; an error other than a missing element or a failed assertion fails
 * at once. Do not use it for real timers or a chunk's first load.
 */
export async function drawn<T>(read: () => T): Promise<T> {
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    try { return read(); } catch (error) {
      if (!(error instanceof Error && NOT_YET.has(error.name))) throw error;
      await settleQueries();
    }
  }
  return read();
}
