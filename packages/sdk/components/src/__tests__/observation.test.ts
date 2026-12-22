import { afterEach, expect, it, vi } from 'vitest';
import { observe } from '../observation';
import { collectMarks } from './observedMarks';

afterEach(() => { vi.restoreAllMocks(); });

it('marks nothing and builds no detail unless the page opted in', () => {
  const mark = vi.spyOn(performance, 'mark');
  const detail = vi.fn(() => ({ a: 1 }));
  observe('sample', detail);
  expect(detail).not.toHaveBeenCalled();
  expect(mark).not.toHaveBeenCalled();
});

it('states the fact as a platform mark once the page opted in', () => {
  const seen = collectMarks();
  try {
    observe('sample', () => ({ a: 1 }));
    observe('sample', () => ({ a: 2 }), 12);
    expect(seen.marks).toEqual([
      { name: 'platform:sample', detail: { a: 1 } },
      { name: 'platform:sample', detail: { a: 2 }, startTime: 12 },
    ]);
  } finally { seen.stop(); }
});
