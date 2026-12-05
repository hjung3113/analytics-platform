import { act, renderHook } from '@testing-library/react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { useChartPositionTracking } from '../useChartPositionTracking';

it('cancels the pending frame when the menu closes after a tracking tick', () => {
  const scheduled = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    scheduled.set(++nextId, callback);
    return nextId;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { scheduled.delete(id); });
  onTestFinished(() => { vi.restoreAllMocks(); });
  const track = vi.fn(() => true);
  const { rerender } = renderHook((enabled: boolean) => useChartPositionTracking(enabled ? track : null), { initialProps: true });
  const [id, callback] = [...scheduled.entries()][0]!;
  scheduled.delete(id);
  act(() => callback(0));
  expect(track).toHaveBeenCalledTimes(1);
  expect(scheduled.size).toBe(1);
  rerender(false);
  expect(scheduled.size).toBe(0);
});
