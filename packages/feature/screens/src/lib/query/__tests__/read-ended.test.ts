import { describe, expect, it } from 'vitest';

import { readEnded } from '../read-ended';

describe('readEnded', () => {
  it('returns false for a paused read with cached data', () => {
    expect(readEnded({ isPending: false, fetchStatus: 'paused' })).toBe(false);
  });

  it('returns true for a failed idle read', () => {
    expect(readEnded({ isPending: false, fetchStatus: 'idle' })).toBe(true);
  });

  it('returns false while pending or fetching', () => {
    expect(readEnded({ isPending: true, fetchStatus: 'idle' })).toBe(false);
    expect(readEnded({ isPending: true, fetchStatus: 'fetching' })).toBe(false);
    expect(readEnded({ isPending: false, fetchStatus: 'fetching' })).toBe(false);
  });
});
