import type { ReadState } from '@ap/feature-screens/operator-screens/log-lifecycle';

/**
 * A read that says its target is not for this reader: refused, gone, or answered without it (`lost` is the caller's proof).
 * Unsent text is dropped on this alone. A lost proof also covers answers that say nothing about access, such as one that is too large.
 */
export function readRefused(read: Pick<ReadState<unknown>, 'status' | 'denied' | 'code'>, lost: boolean): boolean {
  return lost && (read.denied === true || read.status === 'done' || read.code === 'http_404' || read.code === 'not_found');
}
