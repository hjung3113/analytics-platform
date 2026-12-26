import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DockLayoutBase } from '../DockLayout';
import { focusTabSoon } from '../focusTab';
import { fitFixture, group, installResizeObserver, mountDock, row } from './harness';

const observer = installResizeObserver();
beforeEach(() => { observer.resize(900, 600); });
afterEach(() => {
  cleanup();
  if (vi.isFakeTimers()) vi.advanceTimersByTime(400);
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(observer.restore);

describe('DockLayout command focus hand-off vs keyboard navigation (#4831 C1)', () => {
  it.each([
    { key: 'ArrowRight', expected: 'b' },
    { key: 'End', expected: 'd' },
  ] as const)('keeps focus on tab $expected after pressing $key while a hand-off for c is pending', async ({ key, expected }) => {
    const { container, calls } = mountDock({
      layout: row([50, 50], group(['a', 'b', 'd']), group(['c'])),
      ids: ['a', 'b', 'd', 'c'],
    });
    const tabA = await screen.findByRole('tab', { name: '패널 a' });
    const expectedTab = screen.getByRole('tab', { name: `패널 ${expected}` });

    act(() => { tabA.focus(); });
    expect(tabA).toHaveFocus();
    calls.activate.length = 0;

    vi.useFakeTimers();
    focusTabSoon(() => container, 'c');

    act(() => { fireEvent.keyDown(tabA, { key }); });
    expect(expectedTab).toHaveFocus();
    expect(calls.activate).toEqual([expected]);

    act(() => { vi.advanceTimersByTime(350); });
    expect(expectedTab).toHaveFocus();
  });

  it('keeps a pending command hand-off alive across dock rebuild recovery', async () => {
    const { container, controls } = mountDock({
      layout: row([50, 50], group(['a', 'b']), group(['c'])),
      ids: ['a', 'b', 'c', 'd'],
    });
    const tabA = await screen.findByRole('tab', { name: '패널 a' });

    act(() => { tabA.focus(); });
    expect(tabA).toHaveFocus();

    vi.useFakeTimers();
    focusTabSoon(() => container, 'd');

    // Rebuild the groups so `useDockGroupFocus` recovers focus onto the rebuilt tab `a` before `d` is drawn.
    act(() => {
      controls.setLayout(group(['a', 'c'], 'a'));
    });
    const rebuiltA = screen.getByRole('tab', { name: '패널 a' });
    expect(rebuiltA).toHaveFocus();

    act(() => { vi.advanceTimersByTime(30); });
    act(() => {
      controls.setLayout(row([50, 50], group(['a', 'c'], 'a'), group(['d'])));
    });
    act(() => { vi.advanceTimersByTime(35); });
    expect(screen.getByRole('tab', { name: '패널 d' })).toHaveFocus();
  });

  it('keeps focus on the floating panel whose edge the person pressed while a hand-off is pending', async () => {
    const panels = ['a', 'b', 'c'].map(id => ({ id, title: `패널 ${id}`, render: () => <div>{id}</div> }));
    const { container } = render(<I18nProvider><DockLayoutBase label="Float hand-off" separatorLabel={() => 'Divider'}
      layout={fitFixture(row([50, 50], group(['a']), group(['b'])))} panels={panels}
      floating={{ panels: [{ panelId: 'c', x: 400, y: 100, width: 260, height: 220 }], onDismissPeek: vi.fn() }} onEdit={vi.fn()} /></I18nProvider>);
    await screen.findAllByRole('tab');
    const frame = container.querySelector<HTMLElement>('[data-dock-floating="c"]')!;
    const floatTab = frame.querySelector<HTMLElement>('[role="tab"]')!;

    vi.useFakeTimers();
    focusTabSoon(() => container, 'b');
    act(() => {
      frame.querySelector('[data-dock-float-resize="se"]')!.dispatchEvent(Object.assign(
        new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 660, clientY: 320 }),
        { pointerId: 7, pointerType: 'mouse', isPrimary: true }));
    });
    expect(floatTab).toHaveFocus();

    act(() => { vi.advanceTimersByTime(350); });
    expect(floatTab).toHaveFocus();
  });
});
