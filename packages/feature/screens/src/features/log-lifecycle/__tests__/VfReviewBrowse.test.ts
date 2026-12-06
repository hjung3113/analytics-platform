import { expect, it } from 'vitest';
import { restartBrowse, type Browse } from '../VfReviewPanel';

const browse = (patch: Partial<Browse> = {}): Browse => ({ itemId: '', filter: 'all', exceptions: [], cursors: ['page-2', 'page-3'], read: 4, ...patch });

it('a cursor expired in the current read generation restarts at page one in a new generation', () => {
  expect(restartBrowse(browse(), 4)).toEqual(browse({ cursors: [], read: 5 }));
});

it('keeps the filter, chips and item of the restarted browse', () => {
  const old = browse({ itemId: 'VF-001', filter: 'pending', exceptions: ['stale'] });
  expect(restartBrowse(old, 4)).toMatchObject({ itemId: 'VF-001', filter: 'pending', exceptions: ['stale'], cursors: [] });
});

it.each([3, 5])('a report from generation %i, already ended by a later browse step, changes nothing', generation => {
  const old = browse();
  expect(restartBrowse(old, generation)).toBe(old);
});

it('a replayed report of an already restarted generation changes nothing', () => {
  const restarted = restartBrowse(browse(), 4);
  expect(restartBrowse(restarted, 4)).toBe(restarted);
});
