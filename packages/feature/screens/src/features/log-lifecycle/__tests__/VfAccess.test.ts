import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useVfAccess } from '../VfReviewPanel';

// Kept here when the decide tests moved to the log-models menu (#3809): the access state machine is the Round's own.
describe('VF item decisions — review 3 (#3426 part b: Round-owned drafts, after-save moved to part c)', () => {
  it('C2: a withdrawal ends the access epoch in the same transition that hides VF', () => {
    const { result } = renderHook(() => useVfAccess('target-a', true));
    const before = result.current.epoch;
    act(() => result.current.withdraw('hidden'));
    expect(result.current.withdrawn).toBe('hidden');
    expect(result.current.epoch).toBe(before + 1);
    // A late report from a reader of the ended epoch changes nothing.
    act(() => result.current.withdraw('denied'));
    expect(result.current).toMatchObject({ withdrawn: 'hidden', epoch: before + 1 });
  });
});
