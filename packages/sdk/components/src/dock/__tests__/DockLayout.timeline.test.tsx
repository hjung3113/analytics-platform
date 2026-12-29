import { useState } from 'react';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Timeline } from '../../chart/Timeline';
import { recordingContext } from '../../chart/__tests__/laneTimelineLod.helpers';
import { installTimelineScrollBox } from '../../chart/__tests__/timelineScrollBox.helpers';
import { TimelineViewStore } from '../../chart/timeline/timelineView';
import type { TimelineData, TimelinePaint, TimelineRows } from '../../chart/timelineTypes';
import { group, installResizeObserver, mountDock, row } from './harness';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const rows: TimelineRows = {
  rows: Array.from({ length: 16 }, (_, i) => ({ id: `r${i}`, label: `Row ${i}` })),
  placements: new Map([['k', { row: Uint32Array.of(10) }]]),
};
const data: TimelineData = { revision: 'one', domain: [0, 50_000], chunks: [
  { key: 'k', from: 0, to: 50_000, carried: 0, start: Float64Array.of(10_000), end: Float64Array.of(20_000), barId: () => 'target' },
] };
const paint: TimelinePaint = { palette: [], colorOf: new Map() };

it.each(['inactive tab', 'maximized neighbour'])('keeps the requested row in the real dock with %s', async mode => {
  const observer = installResizeObserver({ deferred: true });
  const box = installTimelineScrollBox();
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => { frames.delete(frame); });
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy(recordingContext([]), {
    get: (target, key) => key === 'getImageData' ? () => ({ data: Uint8ClampedArray.of(1, 2, 3, 255) }) : Reflect.get(target, key) as unknown,
  }));
  const flush = () => act(() => {
    for (let turn = 0; frames.size && turn < 5; turn++) {
      const batch = [...frames.values()]; frames.clear(); batch.forEach(callback => { callback(0); });
    }
  });
  const view = new TimelineViewStore();
  let setHeight: (height: number) => void = () => {};
  function Body() {
    const [height, resize] = useState(112);
    setHeight = resize;
    return <Timeline ariaLabel="Dock timeline" data={data} rows={rows} paint={paint} view={view} height={height} />;
  }
  try {
    const tab = mode === 'inactive tab';
    const layout = tab ? group(['a', 'b'], 'b') : row([50, 50], group(['a']), group(['b']));
    const { controls } = mountDock({ layout, ids: ['a', 'b'], inner: id => id === 'a' ? <Body /> : null });
    await screen.findByText('content a');
    observer.deliver(); flush();
    const scroll = document.querySelector<HTMLElement>('[aria-label="Dock timeline"] .overflow-y-auto');
    if (!scroll) throw new Error('Expected a mounted timeline scroll box');
    if (!tab) controls.setMaximized('b');
    expect(scroll.checkVisibility()).toBe(tab); // The inactive tab uses visibility:hidden.
    const reported = vi.fn(); view.subscribe(reported, { when: 'frame' });
    act(() => { expect(view.revealBar('target')).toBe(true); });
    fireEvent.scroll(scroll); flush();
    if (!tab) expect(reported).not.toHaveBeenCalled();
    act(() => { setHeight(64); });
    if (tab) controls.setLayout(group(['a', 'b'], 'a')); else controls.setMaximized(null);
    observer.touch(target => target === scroll, 600); fireEvent.scroll(scroll); flush();
    expect(document.querySelector('[aria-label="Dock timeline"] .overflow-y-auto') === scroll).toBe(true);
    expect(scroll.scrollTop).toBe(240);
    expect(view.get().topRowId).toBe('r10');
  } finally {
    cleanup(); observer.restore(); box.restore();
  }
});
