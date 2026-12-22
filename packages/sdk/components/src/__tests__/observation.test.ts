import { afterEach, expect, it, vi } from 'vitest';
import { observe } from '../observation';
import { collectMarks } from './observedMarks';

afterEach(() => { vi.restoreAllMocks(); });

it('marks nothing unless the page opted in', () => {
  const mark = vi.spyOn(performance, 'mark');
  observe('sample', { a: 1 });
  expect(mark).not.toHaveBeenCalled();
});

it('states the fact as a platform mark once the page opted in', () => {
  const seen = collectMarks();
  try {
    observe('sample', { a: 1 });
    expect(seen.marks).toEqual([{ name: 'platform:sample', detail: { a: 1 } }]);
  } finally { seen.stop(); }
});
