import { settleQueries } from '@ap/kernel/testing';

/** Far above what an instant fixture answer needs; it only bounds a read that never answers. */
const MAX_TURNS = 20;

/**
 * Waits until `read` stops throwing, for a panel whose fixture adapter answers at once or a `history` step. It counts settled event-loop turns, not
 * milliseconds: `findBy*` gives up after 1 s of clock time even when a loaded runner held the loop and the draw was next (#4569).
 * A read that never answers fails after `MAX_TURNS` with the error of `read`. Do not use it for real timers or a chunk's first load.
 */
export async function drawn<T>(read: () => T): Promise<T> {
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    try { return read(); } catch { await settleQueries(); }
  }
  return read();
}
