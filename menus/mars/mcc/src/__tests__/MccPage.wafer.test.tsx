// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TimelineView } from '@ap/components';
import { useWaferStart } from '../useWaferRows';
import { buildWaferRows } from '../waferRows';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const frame = () => act(() => { vi.advanceTimersToNextFrame(); vi.advanceTimersToNextFrame(); });

const domain = [0, 100] as const;
const placements = new Map();
const rows = buildWaferRows({
  visits: [
    { visitId: 'early', waferName: 'A', lotId: 'L', enteredAt: 0, enteredState: 'known', leftAt: 10, leftState: 'known' },
    { visitId: 'late', waferName: 'B', lotId: 'L', enteredAt: 80, enteredState: 'known', leftAt: null, leftState: 'outside' },
  ],
  indexOf: new Map([['early', 0], ['late', 1]]),
}, 'ko');

it.each(['waits', 'scroll', 'time', 'remount', 'basis'] as const)('handles the first wafer start when the view %s', action => {
  let topRowId = action === 'remount' ? rows.rows[0]!.id : null;
  let time: ReturnType<TimelineView['get']>['time'] = [80, 90];
  const listener = new Set<Parameters<TimelineView['onMove']>[0]>();
  const set = vi.fn<TimelineView['set']>(({ topRowId: top }) => { if (top !== undefined) topRowId = top; });
  const view: TimelineView = {
    get: () => ({ topRowId, time, rowHeight: 24 }),
    set, revealBar: () => false, subscribe: () => () => {},
    onMove: fn => { listener.add(fn); return () => { listener.delete(fn); }; },
  };
  function Probe({ enabled, answered }: { enabled: boolean; answered: boolean }) {
    const cancel = useWaferStart(enabled, answered ? rows : null, placements, undefined, view, domain, true);
    return <button onWheel={cancel}>Scroll</button>;
  }

  const host = document.createElement('div');
  const mounted = createRoot(host);
  try {
    act(() => mounted.render(<Probe enabled answered={false} />));
    expect(set).not.toHaveBeenCalled();
    if (action === 'scroll') act(() => host.querySelector('button')?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 })));
    if (action === 'time') {
      const before = view.get();
      time = [0, 10];
      for (const notify of listener) notify({ phase: 'start', by: 'person', state: before });
    }
    act(() => mounted.render(<Probe enabled={action !== 'basis'} answered />));
    frame();
    if (action === 'waits') expect(set).toHaveBeenCalledExactlyOnceWith({ topRowId: rows.rows[1]!.id });
    else expect(set).not.toHaveBeenCalled();
    time = [0, 10];
    act(() => mounted.render(<Probe enabled={action !== 'basis'} answered />));
    frame();
    expect(set).toHaveBeenCalledTimes(action === 'waits' ? 1 : 0);
    if (action === 'basis') {
      act(() => mounted.render(<Probe enabled answered />));
      frame();
      expect(set).toHaveBeenCalledExactlyOnceWith({ topRowId: rows.rows[0]!.id });
    }
  } finally {
    act(() => mounted.unmount());
  }
});

it('keeps the note pending until the wafer start is applied or the person takes over', () => {
  let topRowId: string | null = null;
  const view: TimelineView = {
    get: () => ({ topRowId, time: [80, 90], rowHeight: 24 }),
    set: ({ topRowId: next }) => { topRowId = next ?? null; },
    revealBar: () => false, subscribe: () => () => {}, onMove: () => () => {},
  };
  const noteReady = vi.fn();
  function Probe({ ready }: { ready: boolean }) {
    const cancel = useWaferStart(true, rows, placements, undefined, view, domain, ready, noteReady);
    return <button onWheel={cancel}>Scroll</button>;
  }
  const host = document.createElement('div');
  const mounted = createRoot(host);
  try {
    act(() => mounted.render(<Probe ready={false} />));
    frame();
    expect(noteReady).toHaveBeenLastCalledWith(true);
    expect(topRowId).toBeNull();
    act(() => mounted.render(<Probe ready />));
    frame();
    expect(topRowId).toBe(rows.rows[1]?.id);
    expect(noteReady).toHaveBeenLastCalledWith(false);
    act(() => mounted.unmount());
    const reopened = createRoot(host);
    try {
      topRowId = null;
      act(() => reopened.render(<Probe ready={false} />));
      expect(noteReady).toHaveBeenLastCalledWith(true);
      act(() => host.querySelector('button')?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 })));
      expect(noteReady).toHaveBeenLastCalledWith(false);
      expect(topRowId).toBeNull();
    } finally {
      act(() => reopened.unmount());
    }
  } finally {
    if (host.firstChild) act(() => mounted.unmount());
  }
});
