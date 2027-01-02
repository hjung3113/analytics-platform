import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useActionBatch } from '../useActionBatch';

const held = () => {
  const ends: (() => void)[] = [];
  return { action: vi.fn(() => new Promise<void>(resolve => { ends.push(resolve); })), end: () => { ends.splice(0).forEach(end => { end(); }); } };
};

describe('useActionBatch (#4694)', () => {
  it('takes no press from a button that still says busy, also after the last action has settled', async () => {
    const read = held();
    const { result } = renderHook(() => useActionBatch([read.action]));
    act(() => { result.current.buttonProps.onClick(); });
    const busy = result.current.buttonProps;
    expect(busy['aria-disabled']).toBe(true);
    // Inside `act` nothing is committed yet: the button on screen is still the busy one.
    await act(async () => {
      read.end();
      await new Promise(resolve => { setTimeout(resolve, 0); });
      busy.onClick();
    });
    expect(read.action).toHaveBeenCalledTimes(1);
    expect(result.current.running).toBe(false);
    act(() => { result.current.buttonProps.onClick(); });
    expect(read.action).toHaveBeenCalledTimes(2);
  });

  it('takes the next press after actions that settle before the busy state is drawn', async () => {
    const action = vi.fn();
    const { result } = renderHook(() => useActionBatch([action]));
    await act(async () => { result.current.buttonProps.onClick(); await new Promise(resolve => { setTimeout(resolve, 0); }); });
    await act(async () => { result.current.buttonProps.onClick(); });
    expect(action).toHaveBeenCalledTimes(2);
  });
});
