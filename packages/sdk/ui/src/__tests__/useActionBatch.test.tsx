import { Activity } from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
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

  it.each(['while hidden', 'after it is shown'] as const)('keeps the press when its panel is hidden and shown again, and frees it when the action settles %s', async when => {
    const read = held();
    const Press = () => <button type="button" {...useActionBatch([read.action]).buttonProps}>다시</button>;
    const panel = (mode: 'visible' | 'hidden') => <Activity mode={mode}><Press /></Activity>;
    const view = render(panel('visible'));
    const settle = () => act(async () => { read.end(); await new Promise(resolve => { setTimeout(resolve, 0); }); });
    act(() => { screen.getByText('다시').click(); });
    view.rerender(panel('hidden'));
    if (when === 'while hidden') await settle();
    view.rerender(panel('visible'));
    const button = screen.getByText('다시');
    if (when === 'after it is shown') {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      act(() => { button.click(); });
      expect(read.action).toHaveBeenCalledTimes(1);
      await settle();
    }
    expect(button.getAttribute('aria-disabled')).toBeNull();
    act(() => { button.click(); });
    expect(read.action).toHaveBeenCalledTimes(2);
  });
});
