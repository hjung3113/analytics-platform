import type { ReadState } from './contracts';

export type Admission = 'held' | 'proving' | 'lost';

/** An answered loss wins over a pending refresh. Other failures only suspend admission. */
export function readAdmission<T>(read: Pick<ReadState<T>, 'status' | 'data' | 'denied' | 'refreshing'>, matches: (data: T) => boolean): Admission {
  if (read.denied || (read.status === 'done' && (!read.data || !matches(read.data)))) return 'lost';
  return read.status === 'done' && !read.refreshing ? 'held' : 'proving';
}
