import { useState } from 'react';
import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OrderedIntervalTrack } from '../OrderedIntervalTrack';
import { ORDERED_TRACK_RESPONSE_LIMIT, type OrderedTrackItem } from '../orderedIntervalTypes';
import { itemAt } from '../../itemAt';
const lanes = [
  { laneKey: 'a', label: 'Lane A' },
  { laneKey: 'b', label: 'Lane B' },
];
const states = { ok: { label: '완료', colorToken: 'chart-series-1' as const } };
const items: OrderedTrackItem[] = Array.from({ length: 25 }, (_, i) => ({
  id: String(i),
  laneKey: i === 24 ? 'b' : 'a',
  orderStart: i * 3,
  orderEnd: i * 3 + 2,
  state: 'ok',
  label: `항목 ${i}`,
}));
const base = { ariaLabel: 'Track', lanes, states, items, domain: [0, 100] as [number, number] };
const context = {
  setTransform: vi.fn(),
  clearRect: vi.fn(),
  fillRect: vi.fn(),
  strokeRect: vi.fn(),
  fillText: vi.fn(),
  beginPath: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  stroke: vi.fn(),
  save: vi.fn(),
  restore: vi.fn(),
  rect: vi.fn(),
  clip: vi.fn(),
  setLineDash: vi.fn(),
  measureText: () => ({ width: 30 }),
  closePath: vi.fn(),
  fill: vi.fn(),
};
const mount = (props = {}) =>
  render(
    <I18nProvider>
      <OrderedIntervalTrack {...base} {...props} />
    </I18nProvider>,
  );
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'PointerEvent',
    class extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('aborts superseded requests and ignores stale successes, even when the loader ignores abort', async () => {
  const pending: { signal: AbortSignal; resolve: (items: readonly OrderedTrackItem[]) => void }[] =
    [];
  const loader = vi.fn(
    (_from, _to, signal: AbortSignal) =>
      new Promise<readonly OrderedTrackItem[]>((resolve) => pending.push({ signal, resolve })),
  );
  const { unmount } = mount({ onRangeRequest: loader });
  fireEvent.click(screen.getByRole('button', { name: '확대' }));
  expect(pending[0]?.signal.aborted).toBe(true);
  await act(async () =>
    pending[1]?.resolve([
      { ...itemAt(items, 0), kind: 'interval', orderStart: 30, orderEnd: 40, label: 'Fresh' },
    ]),
  );
  await act(async () =>
    pending[0]?.resolve([
      { ...itemAt(items, 0), kind: 'interval', orderStart: 30, orderEnd: 40, label: 'Stale' },
    ]),
  );
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(screen.getByRole('table')).toHaveTextContent('Fresh');
  expect(screen.getByRole('table')).not.toHaveTextContent('Stale');
  unmount();
  expect(pending[1]?.signal.aborted).toBe(true);
});
it('retains dimmed items and aria-busy while requesting a range', () => {
  mount({ onRangeRequest: () => new Promise(() => {}) });
  expect(screen.getByRole('region', { name: 'Track' })).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByRole('img', { name: 'Track' }).closest('.opacity-50')).toHaveClass(
    'opacity-50',
  );
});

async function mountDeferredZoom() {
  const resolveRange: ((rows: readonly OrderedTrackItem[]) => void)[] = [];
  const loader = vi.fn(
    () => new Promise<readonly OrderedTrackItem[]>((resolve) => resolveRange.push(resolve)),
  );
  const props = {
    ...base,
    markers: [{ kind: 'boundary' as const, order: 50, label: 'File boundary' }],
    onRangeRequest: loader,
  };
  const view = mount(props);
  await act(async () => resolveRange[0]!(items));
  const track = screen.getByRole('region', { name: 'Track' });
  const plot = screen.getByRole('img', { name: 'Track' });
  const zoom = () => fireEvent.click(screen.getByRole('button', { name: '확대' }));
  const resolveZoom = (rows: readonly OrderedTrackItem[]) =>
    act(async () => resolveRange[1]!(rows));
  return { ...view, props, track, plot, loader, zoom, resolveZoom };
}

it('paints zoom once while the range loader is pending', async () => {
  const { track, plot, loader, zoom } = await mountDeferredZoom();
  expect(context.fillRect).toHaveBeenCalledWith(112, expect.closeTo(1.2), expect.closeTo(9.76), expect.closeTo(21.6));
  context.clearRect.mockClear();
  context.fillRect.mockClear();
  context.fillText.mockClear();
  await act(async () => zoom());
  expect(loader).toHaveBeenLastCalledWith(10, 90, expect.any(AbortSignal));
  expect(track).toHaveAttribute('aria-busy', 'true');
  expect(plot.closest('.opacity-50')).toHaveClass('opacity-50');
  expect(context.fillRect).toHaveBeenCalledWith(112, expect.closeTo(1.2), expect.closeTo(6.1), expect.closeTo(21.6));
  expect(context.fillText).toHaveBeenCalledWith('20', expect.closeTo(158), 13, 488);
  expect(context.clearRect.mock.calls).toEqual([[0, 0, 600, 288], [0, 0, 600, 56]]);
});

it.each(['same rows', 'new row metadata'] as const)(
  'keeps the settled canvas when a range response only changes loading state (%s)',
  async (response) => {
    const { track, plot, props, zoom, resolveZoom, rerender } = await mountDeferredZoom();
    await act(async () => zoom());
    context.clearRect.mockClear();
    const rows = response === 'same rows' ? items : items.map((item) => ({ ...item, label: 'Updated metadata' }));
    await resolveZoom(rows);
    expect(track).toHaveAttribute('aria-busy', 'false');
    expect(plot.closest('.opacity-50')).toBeNull();
    if (response === 'new row metadata') expect(screen.getByRole('status')).toHaveTextContent('Updated metadata');
    expect(context.clearRect).not.toHaveBeenCalled();

    const onSelect = vi.fn();
    await act(async () => {
      rerender(
        <I18nProvider>
          <OrderedIntervalTrack
            {...props}
            description="Updated description"
            lanes={props.lanes.map((lane) => ({ ...lane }))}
            markers={props.markers.map((marker) => ({ ...marker }))}
            onSelect={onSelect}
          />
        </I18nProvider>,
      );
    });
    expect(context.clearRect).not.toHaveBeenCalled();
    fireEvent.keyDown(track, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith(rows[3]);
  },
);

it('repaints when the range response changes visible marks', async () => {
  const { zoom, resolveZoom } = await mountDeferredZoom();
  await act(async () => zoom());
  context.clearRect.mockClear();
  context.fillRect.mockClear();
  await resolveZoom(items.map((item) => (
    item.id === '4' && item.kind !== 'point' ? { ...item, orderEnd: 17 } : item
  )));
  expect(context.fillRect).toHaveBeenCalledWith(expect.closeTo(124.2), expect.closeTo(1.2), expect.closeTo(30.5), expect.closeTo(21.6));
  expect(context.clearRect.mock.calls).toEqual([[0, 0, 600, 288], [0, 0, 600, 56]]);
});

it('repaints when scoped chart theme tokens change', async () => {
  const themedClass = 'scoped-ordered-track-theme';
  const style = document.createElement('style');
  style.textContent = `
    .${themedClass} canvas { --chart-series-1: 12 34 56; }
    [data-theme="ordered-test"] canvas { --chart-series-1: 56 34 12; }
  `;
  document.head.append(style);
  const fills = vi.fn();
  const themedContext = {
    ...context,
    fillStyle: '',
    fillRect: () => fills(themedContext.fillStyle),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    themedContext as unknown as CanvasRenderingContext2D,
  );
  function ThemedTrack() {
    const [className, setClassName] = useState(themedClass);
    return (
      <div className={className} onClickCapture={() => setClassName('')}>
        <I18nProvider><OrderedIntervalTrack {...base} /></I18nProvider>
      </div>
    );
  }
  try {
    const { container } = render(<ThemedTrack />);
    expect(fills).toHaveBeenCalledWith('rgb(12,34,56)');
    const ancestor = container.firstElementChild as HTMLElement;
    context.clearRect.mockClear();
    fills.mockClear();
    await act(async () => {
      ancestor.dataset.theme = 'ordered-test';
    });
    expect(fills).toHaveBeenCalledWith('rgb(56,34,12)');
    expect(context.clearRect).toHaveBeenCalledTimes(2);

    await act(async () => {
      delete ancestor.dataset.theme;
    });
    context.clearRect.mockClear();
    fills.mockClear();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '확대' })));
    expect(fills).toHaveBeenCalled();
    expect(fills).not.toHaveBeenCalledWith('rgb(12,34,56)');
    expect(context.clearRect).toHaveBeenCalledTimes(2);
  } finally {
    style.remove();
  }
});

it.each([
  { input: 'lane labels', props: { lanes: lanes.map((lane) => ({ ...lane, label: `Updated ${lane.label}` })) }, text: ['Updated Lane A', 8, 16] },
  { input: 'formatted axis ticks', props: { formatTick: (order: number) => `#${order}` }, text: ['#0', 112, 13, 488] },
])('repaints changed $input at a fixed range', ({ props, text }) => {
  const { rerender } = mount();
  context.fillText.mockClear();
  rerender(<I18nProvider><OrderedIntervalTrack {...base} {...props} /></I18nProvider>);
  expect(context.fillText).toHaveBeenCalledWith(...text);
});

it('paints and clears the brush band without changing the range', () => {
  mount();
  const track = screen.getByRole('region', { name: 'Track' });
  fireEvent.keyDown(track, { key: 'ArrowRight', shiftKey: true });
  expect(context.fillRect).toHaveBeenCalledWith(112, 0, expect.closeTo(24.4), 288);
  expect(context.strokeRect).toHaveBeenCalledWith(112, 1, expect.closeTo(24.4), 286);

  context.clearRect.mockClear();
  context.fillRect.mockClear();
  fireEvent.keyDown(track, { key: 'Escape' });
  expect(context.clearRect.mock.calls).toEqual([[0, 0, 600, 288], [0, 0, 600, 56]]);
  expect(context.fillRect).not.toHaveBeenCalledWith(112, 0, expect.closeTo(24.4), 288);
  expect(screen.queryByRole('button', { name: '선택 구간 확대' })).toBeNull();
});
it('rejects responses above the documented performance limit and allows retry', async () => {
  const loader = vi.fn(async () =>
    Array.from({ length: ORDERED_TRACK_RESPONSE_LIMIT + 1 }, (_, i) => ({
      ...items[0],
      kind: 'interval',
      id: `too-${i}`,
    })),
  );
  mount({
    onRangeRequest: loader,
    state: { kind: 'ready', title: 'Range failed', body: 'Retry range', retryLabel: 'Retry' },
  });
  await screen.findByText('Range failed');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
});
it('moves by item and lane with keys, selects and clears, and supplies paged text with state names', () => {
  const onSelect = vi.fn();
  mount({ onSelect });
  const root = screen.getByRole('region', { name: 'Track' });
  fireEvent.keyDown(root, { key: 'ArrowRight' });
  fireEvent.keyDown(root, { key: 'Enter' });
  expect(onSelect).toHaveBeenLastCalledWith(items[1]);
  fireEvent.keyDown(root, { key: 'ArrowDown' });
  fireEvent.keyDown(root, { key: 'Enter' });
  expect(onSelect).toHaveBeenLastCalledWith(items[24]);
  fireEvent.keyDown(root, { key: 'Escape' });
  expect(onSelect).toHaveBeenLastCalledWith(null);
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(within(screen.getByRole('table')).getAllByRole('row').slice(1)).toHaveLength(20);
  expect(screen.getByRole('table')).toHaveTextContent('완료');
  fireEvent.click(screen.getByRole('button', { name: '다음 쪽' }));
  expect(within(screen.getByRole('table')).getAllByRole('row').slice(1)).toHaveLength(5);
});
it('keeps scrollTop when the first visible lane changes, and reveals only on arrow keys (#2026)', () => {
  const manyLanes = Array.from({ length: 16 }, (_, i) => ({ laneKey: `l${i}`, label: `Lane ${i}` }));
  const manyItems: OrderedTrackItem[] = manyLanes.map((lane, i) => ({
    id: `i${i}`,
    laneKey: lane.laneKey,
    orderStart: i * 3,
    orderEnd: i * 3 + 2,
    state: 'ok',
    label: `항목 ${i}`,
  }));
  const props = { ...base, lanes: manyLanes, items: manyItems };
  const { rerender } = mount(props);
  const scroller = document.querySelector('[data-ordered-scroll]') as HTMLDivElement;
  expect(scroller.scrollTop).toBe(0); // mount does not scroll
  act(() => {
    scroller.scrollTop = 300;
  });
  fireEvent.click(screen.getByRole('button', { name: '확대' })); // view narrows; the first visible lane changes
  expect(scroller.scrollTop).toBe(300);
  rerender(
    <I18nProvider>
      <OrderedIntervalTrack {...props} items={[]} />
    </I18nProvider>,
  ); // empty view does not scroll
  expect(scroller.scrollTop).toBe(300);
  rerender(
    <I18nProvider>
      <OrderedIntervalTrack {...props} />
    </I18nProvider>,
  );
  fireEvent.keyDown(screen.getByRole('region', { name: 'Track' }), { key: 'ArrowDown' });
  expect(scroller.scrollTop).toBeLessThan(300); // keyboard navigation still reveals the focused lane
});
it.each(['loading', 'empty', 'error', 'partial', 'forbidden', 'unsupported'] as const)(
  'frames consumer copy for %s and hides restricted content',
  (kind) => {
    mount({
      state: {
        kind,
        title: `State ${kind}`,
        body: 'Consumer reason',
        onRetry: vi.fn(),
        retryLabel: 'Retry',
      },
      trust: { source: 'Private source', updated: 'Now', coverage: 'All' },
    });
    expect(screen.getByText(`State ${kind}`)).toBeVisible();
    if (kind === 'forbidden' || kind === 'unsupported' || kind === 'empty')
      expect(screen.queryByRole('img')).toBeNull();
    if (kind === 'forbidden') expect(screen.queryByText('Private source')).toBeNull();
  },
);
it('uses pointer-following max-w-xs tooltip, dashed open cap, and no narrow-bar border', () => {
  mount({
    items: [{ ...items[0], kind: 'interval', orderStart: 0, orderEnd: undefined, carryover: true }],
  });
  const canvas = screen.getByRole('img');
  fireEvent.pointerMove(canvas, { clientX: 200, clientY: 12 });
  const tooltip = screen.getByRole('tooltip');
  expect(tooltip).toHaveClass('max-w-xs');
  expect(tooltip.style.width).toBe('');
  expect(tooltip).toHaveTextContent('종료 미확인');
  fireEvent.pointerMove(canvas, { clientX: 240, clientY: 12 });
  expect(tooltip.style.left).toBe('252px');
  expect(context.setLineDash).toHaveBeenCalledWith([2, 2]);
  cleanup();
  context.strokeRect.mockClear();
  mount({ items: [{ ...items[0], kind: 'interval', orderStart: 0, orderEnd: 0.1 }] });
  expect(context.strokeRect).not.toHaveBeenCalled();
});
it('supports keyboard brush and zoom while leaving unmodified wheel to native scrolling', () => {
  mount();
  const root = screen.getByRole('region', { name: 'Track' });
  fireEvent.keyDown(root, { key: 'ArrowRight', shiftKey: true });
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('선택 구간');
  fireEvent.click(screen.getByRole('button', { name: '선택 구간 확대' }));
  const wheel = new WheelEvent('wheel', { deltaY: 10, cancelable: true });
  screen.getByRole('img').dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(false);
});
it('draws only viewport lanes and scrolls without creating per-item DOM', () => {
  const manyLanes = Array.from({ length: 40 }, (_, i) => ({
    laneKey: `lane-${i}`,
    label: `Row ${i}`,
  }));
  const manyItems: OrderedTrackItem[] = manyLanes.map((lane) => ({
    id: lane.laneKey,
    laneKey: lane.laneKey,
    orderStart: 0,
    orderEnd: 100,
    state: 'ok',
    label: lane.label,
  }));
  mount({ lanes: manyLanes, items: manyItems, height: 48 });
  expect(context.fillRect.mock.calls.filter((call) => Math.abs(Number(call[3]) - 21.6) < 0.001)).toHaveLength(2);
  expect(context.fillText).toHaveBeenCalledWith('Row 0', 8, 16);
  expect(context.fillText.mock.calls.some((call) => call[0] === 'Row 39')).toBe(false);
  context.fillRect.mockClear();
  const scroll = screen.getByRole('img').closest('[data-ordered-scroll]');
  if (!scroll) throw new Error('Missing chart scroll viewport');
  scroll.scrollTop = 888;
  fireEvent.scroll(scroll);
  expect(context.fillRect.mock.calls.filter((call) => Math.abs(Number(call[3]) - 21.6) < 0.001)).toHaveLength(2);
  expect(document.querySelectorAll('canvas')).toHaveLength(2);
});
it('merges dense points into the axis row and reveals state-coloured points after zoom', () => {
  const points: OrderedTrackItem[] = Array.from({ length: 100 }, (_, i) => ({
    id: `p${i}`,
    kind: 'point',
    laneKey: 'a',
    orderStart: i,
    state: 'ok',
    label: `Point ${i}`,
  }));
  mount({ items: points });
  // Only the keyboard focus point survives the density merge.
  expect(context.fill).toHaveBeenCalledTimes(1);
  context.fill.mockClear();
  for (let i = 0; i < 12; i++) fireEvent.click(screen.getByRole('button', { name: '확대' }));
  expect(context.fill.mock.calls.length).toBeGreaterThan(1);
});
it('selects a hit, cancels pointer drags, and offers pointer brush alongside keyboard brush', () => {
  const onSelect = vi.fn();
  mount({ onSelect });
  const canvas = screen.getByRole('img');
  fireEvent.pointerDown(canvas, { clientX: 205, clientY: 12, button: 0 });
  fireEvent.pointerUp(canvas, { clientX: 205, clientY: 12 });
  expect(onSelect).toHaveBeenLastCalledWith(items[6]);
  onSelect.mockClear();
  fireEvent.pointerDown(canvas, { clientX: 205, clientY: 12, button: 0 });
  fireEvent.pointerCancel(canvas);
  fireEvent.pointerUp(canvas, { clientX: 205, clientY: 12 });
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  fireEvent.pointerDown(canvas, { clientX: 205, clientY: 12, button: 0 });
  fireEvent.pointerUp(canvas, { clientX: 350, clientY: 12 });
  expect(screen.getByRole('button', { name: '선택 구간 확대' })).toBeVisible();
});
it.each(['pointerCancel', 'lostPointerCapture'] as const)('keeps the range of the first finger when a second one comes down, lifts and ends with %s', end => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  const canvas = screen.getByRole('img');
  const zoom = () => screen.queryByRole('button', { name: '선택 구간 확대' });
  const held = new Set<number>();
  Object.assign(canvas, { setPointerCapture: (id: number) => held.add(id), hasPointerCapture: (id: number) => held.has(id), releasePointerCapture: (id: number) => held.delete(id) });
  fireEvent.pointerDown(canvas, { clientX: 205, clientY: 12, button: 0, pointerId: 1 });
  fireEvent.pointerDown(canvas, { clientX: 400, clientY: 12, button: 0, pointerId: 2 });
  fireEvent.pointerUp(canvas, { clientX: 500, clientY: 12, pointerId: 2 });
  fireEvent[end](canvas, { pointerId: 2 });
  expect(zoom()).toBeNull();
  expect([...held]).toEqual([1]);
  fireEvent.pointerUp(canvas, { clientX: 350, clientY: 12, pointerId: 1 });
  expect(zoom()).toBeVisible();
});
it.each(['the window loses focus', 'the canvas no longer holds the pointer'])('picks a range with the next press when a release never came and %s', how => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  const canvas = screen.getByRole('img');
  const held = new Set<number>();
  Object.assign(canvas, { setPointerCapture: (id: number) => held.add(id), hasPointerCapture: (id: number) => held.has(id), releasePointerCapture: (id: number) => held.delete(id) });
  fireEvent.pointerDown(canvas, { clientX: 205, clientY: 12, button: 0, pointerId: 1 });
  if (how === 'the window loses focus') fireEvent.blur(window);
  else held.clear();
  expect(held.size).toBe(0);
  fireEvent.pointerDown(canvas, { clientX: 205, clientY: 12, button: 0, pointerId: 2 });
  fireEvent.pointerUp(canvas, { clientX: 350, clientY: 12, pointerId: 2 });
  expect(screen.getByRole('button', { name: '선택 구간 확대' })).toBeVisible();
});
it.each([true, false])('drops the held drag on Escape, so its release neither pans nor selects (range selection on: %s) (#4531)', brush => {
  const onRangeRequest = vi.fn(async () => items);
  const onSelect = vi.fn();
  mount({ onRangeRequest, onSelect });
  // Zoomed in, so a pan has room to move.
  for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: '확대' }));
  if (brush) fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  const canvas = screen.getByRole('img');
  const track = screen.getByRole('region', { name: 'Track' });
  onRangeRequest.mockClear();
  fireEvent.pointerDown(canvas, { clientX: 205, clientY: 12, button: 0 });
  fireEvent.pointerMove(canvas, { clientX: 260, clientY: 12 });
  fireEvent.keyDown(track, { key: 'Escape' });
  expect(onSelect).toHaveBeenLastCalledWith(null);
  onSelect.mockClear();
  fireEvent.pointerUp(canvas, { clientX: 260, clientY: 12 });
  expect(onRangeRequest, 'the view stays').not.toHaveBeenCalled();
  expect(onSelect).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: '선택 구간 확대' })).toBeNull();

  fireEvent.pointerDown(canvas, { clientX: 205, clientY: 12, button: 0 });
  fireEvent.pointerUp(canvas, { clientX: 260, clientY: 12 });
  expect(onRangeRequest, 'the next drag pans').toHaveBeenCalledOnce();
});
it('retries a consumer error with the current range without an onRetry callback', async () => {
  const loader = vi.fn(async () => items);
  mount({ state: { kind: 'error', title: 'Consumer failure' }, onRangeRequest: loader });
  expect(loader).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '확대' }));
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() => expect(loader).toHaveBeenCalledWith(10, 90, expect.any(AbortSignal)));
  await waitFor(() => expect(screen.queryByText('Consumer failure')).toBeNull());
  expect(screen.getByRole('region', { name: 'Track' })).toHaveAttribute('aria-busy', 'false');
});
it('keeps following the consumer error when retry is callback-only', () => {
  const onRetry = vi.fn();
  mount({ state: { kind: 'error', title: 'Consumer failure', onRetry } });
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Consumer failure')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(onRetry).toHaveBeenCalledTimes(2);
});
it('shows a new external error after the loader recovered the previous one', async () => {
  const loader = vi.fn(async () => items);
  const { rerender } = mount({
    state: { kind: 'error', title: 'First failure' },
    onRangeRequest: loader,
  });
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() => expect(screen.queryByText('First failure')).toBeNull());
  rerender(
    <I18nProvider>
      <OrderedIntervalTrack
        {...base}
        onRangeRequest={loader}
        state={{ kind: 'error', title: 'Second failure' }}
      />
    </I18nProvider>,
  );
  expect(screen.getByText('Second failure')).toBeVisible();
});
it('clears cancelled loading when a consumer error interrupts a request and retries it', async () => {
  const pending: {
    signal: AbortSignal;
    resolve: (value: readonly OrderedTrackItem[]) => void;
  }[] = [];
  const loader = vi.fn(
    (_from, _to, signal: AbortSignal) =>
      new Promise<readonly OrderedTrackItem[]>((resolve) => pending.push({ signal, resolve })),
  );
  const { rerender } = mount({ onRangeRequest: loader });
  rerender(
    <I18nProvider>
      <OrderedIntervalTrack
        {...base}
        onRangeRequest={loader}
        state={{ kind: 'error', title: 'Interrupted' }}
      />
    </I18nProvider>,
  );
  expect(pending[0]?.signal.aborted).toBe(true);
  expect(screen.getByRole('region', { name: 'Track' })).toHaveAttribute('aria-busy', 'false');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(loader).toHaveBeenCalledTimes(2);
  await act(async () => pending[1]?.resolve(items));
  expect(screen.queryByText('Interrupted')).toBeNull();
});
it('never submits the containing form from toolbar, help, retry, list, paging or brush buttons', () => {
  const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
  render(
    <I18nProvider>
      <form onSubmit={submit}>
        <OrderedIntervalTrack
          {...base}
          formatTime={String}
          state={{ kind: 'error', title: 'Failed', onRetry: vi.fn() }}
        />
      </form>
    </I18nProvider>,
  );
  for (const name of [
    '조작 방법',
    '다시 시도',
    '시간 라벨',
    '확대',
    '축소',
    '확대 초기화',
    '구간 선택',
    '표로 보기',
    '다음 쪽',
    '이전 쪽',
  ]) {
    const button = screen.getByRole('button', { name });
    fireEvent.click(button);
    expect(submit, name).not.toHaveBeenCalled();
    expect(button, name).toHaveAttribute('type', 'button');
  }
  const item = itemAt(within(screen.getByRole('table')).getAllByRole('button'), 0);
  fireEvent.click(item);
  expect(item).toHaveAttribute('type', 'button');
  fireEvent.keyDown(screen.getByRole('region', { name: 'Track' }), {
    key: 'ArrowRight',
    shiftKey: true,
  });
  const zoom = screen.getByRole('button', { name: '선택 구간 확대' });
  fireEvent.click(zoom);
  expect(zoom).toHaveAttribute('type', 'button');
  expect(submit).not.toHaveBeenCalled();
});
it('redraws both canvases when DPR changes at fixed CSS width and cleans the resolution listener', () => {
  const subscriptions: { callback?: () => void; remove: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal('devicePixelRatio', 1);
  const matchMedia = vi.fn(() => {
    const subscription = { callback: undefined as (() => void) | undefined, remove: vi.fn() };
    subscriptions.push(subscription);
    return {
      addEventListener: (_event: string, callback: () => void) => {
        subscription.callback = callback;
      },
      removeEventListener: subscription.remove,
    };
  });
  vi.stubGlobal('matchMedia', matchMedia);
  const { unmount } = mount();
  expect(Array.from(document.querySelectorAll('canvas'), (canvas) => canvas.width)).toEqual([
    600, 600,
  ]);
  vi.stubGlobal('devicePixelRatio', 2);
  act(() => subscriptions[0]?.callback?.());
  expect(Array.from(document.querySelectorAll('canvas'), (canvas) => canvas.width)).toEqual([
    1200, 1200,
  ]);
  expect(matchMedia).toHaveBeenLastCalledWith('(resolution: 2dppx)');
  expect(subscriptions[0]?.remove).toHaveBeenCalledWith('change', expect.any(Function));
  unmount();
  expect(subscriptions[1]?.remove).toHaveBeenCalledWith('change', expect.any(Function));
});
it('shades only declared visible partial gaps and describes their ranges in the text alternative', () => {
  mount({
    partialGaps: [
      { orderStart: 60, orderEnd: 120 },
      { orderStart: -30, orderEnd: -10 },
      { orderStart: 30, orderEnd: 20 },
    ],
    state: { kind: 'partial', title: 'Partial' },
  });
  expect(context.fillRect).toHaveBeenCalledWith(404.8, 0, 195.2, 288);
  expect(context.fillText.mock.calls.some((call) => call[0] === '미수신')).toBe(true);
  expect(document.querySelector('output')).toHaveTextContent('미수신: 60–100');
  expect(document.querySelector('output')).not.toHaveTextContent('-30');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(screen.getByRole('table')).toHaveAccessibleDescription(
    expect.stringContaining('미수신: 60–100'),
  );
});
it('includes declared marker labels, kinds and order positions for only the current range', () => {
  mount({
    initialView: [20, 80],
    markers: [
      { kind: 'boundary', label: 'File B', order: 40 },
      { kind: 'inversion', label: 'Clock reversal', order: 45 },
      { kind: 'boundary', label: 'Outside', order: 90 },
    ],
  });
  expect(screen.getByRole('status')).toHaveTextContent('파일 경계 · File B · 40');
  expect(screen.getByRole('status')).toHaveTextContent('시간 역전 · Clock reversal · 45');
  expect(screen.getByRole('status')).not.toHaveTextContent('Outside');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(screen.getByRole('table')).toHaveAccessibleDescription(
    expect.stringContaining('Clock reversal · 45'),
  );
});
it('shows visible loading text next to the range summary while retaining busy items', () => {
  mount({ onRangeRequest: () => new Promise(() => {}) });
  expect(screen.getByRole('region', { name: 'Track' })).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByText('불러오는 중')).toBeVisible();
  expect(screen.getByText('불러오는 중').parentElement).toHaveTextContent('0–100');
});
it('keeps the item tooltip outside paint containment with a stable token width', () => {
  render(
    <I18nProvider>
      <div style={{ contain: 'paint' }} data-testid="paint">
        <OrderedIntervalTrack {...base} />
      </div>
    </I18nProvider>,
  );
  fireEvent.pointerMove(screen.getByRole('img'), { clientX: 115, clientY: 12 });
  const tooltip = screen.getByRole('tooltip');
  expect(screen.getByTestId('paint')).not.toContainElement(tooltip);
  expect(tooltip).toHaveClass('text-xs', 'max-w-xs');
  expect(tooltip).not.toHaveClass('w-80');
});
it.each(['interval', 'point'] as const)(
  'separates the selected %s outline from the state fill with a neutral halo',
  (kind) => {
    const strokes: { color: string | CanvasGradient | CanvasPattern; width: number }[] = [];
    const record = () =>
      strokes.push({
        color: (context as unknown as CanvasRenderingContext2D).strokeStyle,
        width: (context as unknown as CanvasRenderingContext2D).lineWidth,
      });
    context.stroke.mockImplementation(record);
    context.strokeRect.mockImplementation(record);
    mount({
      items: [{ ...items[0], kind, orderEnd: kind === 'point' ? undefined : 30 }],
      selectedId: '0',
    });
    const index = strokes.findIndex(
      (stroke) => stroke.width === (kind === 'point' ? 6 : 2) && stroke.color === 'rgb(255,255,255)',
    );
    expect(index).toBeGreaterThanOrEqual(0);
    expect(strokes[index + 1]).toEqual({ color: 'rgb(20,40,160)', width: 2 });
  },
);
it('draws the same distinct keyboard focus marker for points and intervals independently of selection', () => {
  const strokes: { color: string | CanvasGradient | CanvasPattern; width: number }[] = [];
  const record = () =>
    strokes.push({
      color: (context as unknown as CanvasRenderingContext2D).strokeStyle,
      width: (context as unknown as CanvasRenderingContext2D).lineWidth,
    });
  context.stroke.mockImplementation(record);
  context.strokeRect.mockImplementation(record);
  mount({
    items: [
      { ...items[0], orderEnd: 30 },
      { ...items[1], kind: 'point', orderEnd: undefined },
    ],
  });
  expect(context.fillText.mock.calls.some((call) => call[0] === '▾')).toBe(false);
  expect(strokes.some((stroke) => stroke.color === 'rgb(20,40,160)' && stroke.width === 2)).toBe(false);
  strokes.length = 0;
  const region = screen.getByRole('region', { name: 'Track' });
  fireEvent.focus(region);
  expect(strokes.some((stroke) => stroke.color === 'rgb(20,40,160)' && stroke.width === 2)).toBe(true);
  strokes.length = 0;
  fireEvent.keyDown(region, { key: 'ArrowRight' });
  expect(strokes.some((stroke) => stroke.color === 'rgb(20,40,160)' && stroke.width === 2)).toBe(true);
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('선택 없음');
});
it('does not suppress a new consumer error after retrying an internal loader failure', async () => {
  const loader = vi.fn().mockRejectedValueOnce(new Error('Failed')).mockResolvedValue(items);
  const { rerender } = mount({ onRangeRequest: loader });
  await screen.findByText('구간 불러오기 실패');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() =>
    expect(screen.getByRole('region', { name: 'Track' })).toHaveAttribute('aria-busy', 'false'),
  );
  rerender(
    <I18nProvider>
      <OrderedIntervalTrack
        {...base}
        onRangeRequest={loader}
        state={{ kind: 'error', title: 'New failure' }}
      />
    </I18nProvider>,
  );
  expect(screen.getByText('New failure')).toBeVisible();
  expect(loader).toHaveBeenCalledTimes(2);
});
it('uses compact table semantics, named columns, selection and twenty-item paging', () => {
  const onSelect = vi.fn();
  mount({ onSelect });
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = screen.getByRole('table');
  // The shared IntervalTable (#2792): `@ap/ui` Table in compact density, tabular figures on its wrapper.
  expect(table).toHaveClass('w-full', 'text-xs');
  expect(table.parentElement).toHaveClass('tabular');
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent),
  ).toEqual(['줄', '항목', '시작', '끝', '상태', '길이']);
  expect(within(table).getAllByRole('row')).toHaveLength(21);
  // One row per interval: start, end, state and length after the lane and item (#2792).
  expect(itemAt(itemAt(within(table).getAllByRole('row'), 1)?.querySelectorAll('td'), 2).textContent).toBe('0');
  expect([...itemAt(within(table).getAllByRole('row'), 2)?.querySelectorAll('td')].slice(2).map((cell) => cell.textContent)).toEqual(['3', '5', '완료', '2']);
  const select = within(table).getByRole('button', { name: '항목 0' });
  expect(select.closest('tr')).toHaveAttribute('aria-selected', 'false');
  expect(select).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(select);
  expect(onSelect).toHaveBeenLastCalledWith(items[0]);
  expect(select).toHaveAttribute('aria-pressed', 'true');
  expect(select.closest('tr')).toHaveAttribute('aria-selected', 'true');
  expect(select.closest('tr')).toHaveAttribute('aria-current', 'true');
  expect(table.parentElement).toHaveClass(
    'mx-4',
    'mb-2',
    'rounded-md',
    'border',
    'border-border-subtle',
  );
  expect(table.parentElement).not.toHaveClass('max-h-56', 'overflow-auto');
  expect(screen.getByText('현재 범위 항목 목록 · 1/2')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '다음 쪽' }));
  expect(within(table).getAllByRole('row')).toHaveLength(6);
  fireEvent.click(screen.getByRole('button', { name: '이전 쪽' }));
  expect(within(table).getAllByRole('row')).toHaveLength(21);
});
it.each(['구간 선택', '시간 라벨', '표로 보기'])(
  'gives the %s toggle the shared toggle look (#2720): bordered, the selected surface while pressed',
  (name) => {
    mount({ formatTime: String });
    const toggle = screen.getByRole('button', { name });
    expect(toggle).toHaveClass('border-border-subtle', 'aria-pressed:bg-surface-row-selected', 'aria-pressed:border-border-selected');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  },
);
it('uses the consumer axis label and one integer formatter for ticks and zoomed range text', () => {
  mount({ domain: [1, 12000], initialView: [3543.1, 8457.9], axisLabel: '순번' });
  expect(screen.getByText('순번 3,543–8,458 · 2개 줄 · 0개 항목')).toBeVisible();
  expect(context.fillText).toHaveBeenCalledWith('순번', 8, 13);
  expect(context.fillText.mock.calls.some((call) => call[0] === '4,000')).toBe(true);
  expect(context.fillText.mock.calls.some((call) => call[0] === '4000')).toBe(false);
});
it('omits an unspecified axis label and shares a consumer formatter between ticks and summary', () => {
  const formatTick = (value: number) => `#${Math.round(value)}`;
  mount({ domain: [0, 12000], initialView: [3543.1, 8457.9], formatTick });
  expect(screen.getByText('#3543–#8458 · 2개 줄 · 0개 항목')).toBeVisible();
  expect(context.fillText.mock.calls.some((call) => call[0] === '#4000')).toBe(true);
  expect(context.fillText.mock.calls.some((call) => call[1] === 8 && call[2] === 13)).toBe(
    false,
  );
});
it('retains fractional formatting for a noninteger domain', () => {
  mount({ domain: [0.5, 100.5], initialView: [10.25, 90.75] });
  expect(screen.getByText('10.25–90.75 · 2개 줄 · 22개 항목')).toBeVisible();
});
it.each([false, true])(
  'keeps marker caption baselines sixteen pixels apart with time labels %s',
  (timeLabels) => {
    mount({
      markers: [
        { kind: 'boundary', label: 'File B', order: 40 },
        { kind: 'inversion', label: 'Clock reversal', order: 42 },
      ],
      partialGaps: [{ orderStart: 60, orderEnd: 70 }],
      formatTime: () => '12:00',
    });
    if (timeLabels) {
      context.fillText.mockClear();
      fireEvent.click(screen.getByRole('button', { name: '시간 라벨' }));
    }
    const baseline = (text: string) => {
      const call = context.fillText.mock.calls.find((call) => call[0] === text);
      expect(call, text).toBeDefined();
      return Number(call?.[2]);
    };
    expect(Math.abs(baseline('File B') - baseline('↶ Clock reversal'))).toBeGreaterThanOrEqual(
      16,
    );
    if (timeLabels)
      for (const caption of ['File B', '↶ Clock reversal', '미수신'])
        expect(baseline(caption) - baseline('12:00')).toBeGreaterThanOrEqual(16);
  },
);
it.each([false, true])('keeps marker captions clear of the ticks and the density strip with time labels %s (#4656)', (timeLabels) => {
  const { container } = mount({
    items: [...items, { id: 'point', kind: 'point', laneKey: 'a', orderStart: 41, state: 'ok', label: 'Point' }],
    markers: [
      { kind: 'boundary', label: 'File B', order: 40 },
      { kind: 'inversion', label: 'Clock reversal', order: 42 },
    ],
    formatTime: () => '12:00',
  });
  context.fillRect.mockClear();
  context.fillText.mockClear();
  if (timeLabels) fireEvent.click(screen.getByRole('button', { name: '시간 라벨' }));
  else fireEvent.click(screen.getByRole('button', { name: '확대' }));
  const strip = parseFloat(container.querySelector('canvas')!.style.height) - 8;
  expect(context.fillRect.mock.calls.some(([, y, , h]) => y === strip && h === 8)).toBe(true);
  const baselines = (test: (text: string) => boolean) => context.fillText.mock.calls.filter(([text]) => test(String(text))).map(call => Number(call[2]));
  const captions = baselines(text => text === 'File B' || text === '↶ Clock reversal');
  const ticks = baselines(text => timeLabels ? text === '12:00' : /^\d+$/.test(text));
  expect(captions).toHaveLength(2);
  expect(ticks.length).toBeGreaterThan(0);
  // Caption glyphs are 12px: at most 10px above the baseline and 3px below it.
  expect(Math.max(...captions) + 3).toBeLessThan(strip);
  expect(Math.min(...captions) - 10).toBeGreaterThan(Math.max(...ticks) + 3);
});
it.each([
  { timeLabels: false, time: [], inversion: 28, boundary: 44, strip: 48, gapCaption: 72, height: 76 },
  { timeLabels: true, time: [28], inversion: 44, boundary: 60, strip: 64, gapCaption: 88, height: 92 },
])('sets every row of the axis with a gap caption, time labels $timeLabels (#4656)', ({ timeLabels, time, inversion, boundary, strip, gapCaption, height }) => {
  const { container } = mount({
    items: [...items, { id: 'point', kind: 'point', laneKey: 'a', orderStart: 41, state: 'ok', label: 'Point' }],
    markers: [
      { kind: 'boundary', label: 'File B', order: 40 },
      { kind: 'inversion', label: 'Clock reversal', order: 42 },
    ],
    partialGaps: [{ orderStart: 60, orderEnd: 80 }],
    formatTime: () => '12:00',
  });
  if (timeLabels) {
    context.fillRect.mockClear();
    context.fillText.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '시간 라벨' }));
  }
  const baselines = (wanted: string) => [...new Set(context.fillText.mock.calls.filter(([text]) => text === wanted).map(call => Number(call[2])))];
  expect(container.querySelector('canvas')!.style.height).toBe(`${height}px`);
  expect(baselines('50')).toEqual([13]);
  expect(baselines('12:00')).toEqual(time);
  expect(baselines('↶ Clock reversal')).toEqual([inversion]);
  expect(baselines('File B')).toEqual([boundary]);
  expect(baselines('미수신')).toEqual([gapCaption]);
  expect(context.fillRect.mock.calls.some(([, y, , h]) => y === strip && h === 8)).toBe(true);
});
it('thins ticks of different widths in the order of the axis (#4658)', () => {
  const widths: Record<string, number> = { '': 0, zero: 20, ten: 300, twenty: 20 };
  const measure = context.measureText;
  context.measureText = ((text: string) => ({ width: widths[text] ?? 30 })) as typeof measure;
  try {
    mount({ domain: [0, 40], items: [], formatTick: (order: number) => ({ 0: 'zero', 10: 'ten', 20: 'twenty' })[order] ?? String(order) });
    const ticks = context.fillText.mock.calls.filter(call => call[2] === 13).map(call => [call[0], call[1]]);
    expect(ticks).toEqual([['zero', 112], ['twenty', 346], ['30', 463], ['40', 570]]);
  } finally { context.measureText = measure; }
});
it.each(['', '   '])('gives a marker without a name (%j) no room, so the name beside it stays (#4658)', (label) => {
  mount({ markers: [{ kind: 'boundary', label, order: 40 }, { kind: 'boundary', label: 'File B', order: 41 }, { kind: 'inversion', label, order: 80 }] });
  expect(context.fillText).toHaveBeenCalledWith('File B', expect.closeTo(112 + 0.41 * 488 + 3), 44, 488);
  expect(context.fillText.mock.calls.some(([text]) => String(text).startsWith('↶'))).toBe(true);
  expect(context.moveTo).toHaveBeenCalledWith(expect.closeTo(112 + 0.4 * 488), 0);
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(within(screen.getByRole('table')).getByText('파일 경계 · 40').closest('caption')).toBeVisible();
});
it.each([false, true])('leaves out a marker caption that would touch its neighbour and keeps it in the table, time labels %s (#4658)', (timeLabels) => {
  mount({
    markers: [
      { kind: 'boundary', label: 'File C', order: 44 },
      { kind: 'boundary', label: 'File B', order: 40 },
      { kind: 'inversion', label: 'Clock reversal', order: 42 },
      { kind: 'boundary', label: 'File D', order: 60 },
    ],
    formatTime: () => '12:00',
  });
  // The marker lines are painted one after another, each as one whole path: its top, its bottom, then its stroke.
  const path: string[] = [];
  context.beginPath.mockImplementation(() => { path.length = 0; });
  context.moveTo.mockImplementation((x: number, y: number) => { path.push(`${Math.round(x)},${y}`); });
  context.lineTo.mockImplementation((x: number, y: number) => { path.push(`${Math.round(x)},${y}`); });
  const lines: string[] = [];
  context.stroke.mockImplementation(() => { lines.push(path.join(' ')); });
  context.fillText.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '시간 라벨' }));
  if (!timeLabels) {
    context.fillText.mockClear();
    lines.length = 0;
    fireEvent.click(screen.getByRole('button', { name: '시간 라벨' }));
  }
  for (const call of [context.beginPath, context.moveTo, context.lineTo, context.stroke]) call.mockReset();
  const drawn = context.fillText.mock.calls.map(call => String(call[0]));
  expect(drawn).toEqual(expect.arrayContaining(['File B', '↶ Clock reversal', 'File D']));
  expect(drawn).not.toContain('File C');
  // Its line stays from the top to the bottom, and its name is read in the table.
  const at = Math.round(112 + 0.44 * 488);
  expect(lines).toContain(`${at},0 ${at},288`);
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(within(screen.getByRole('table')).getByText('파일 경계 · File C · 44').closest('caption')).toBeVisible();
});
it('shows a neutral diamond with a one-pixel outline in the point legend', () => {
  mount({ items: [...items, { id: 'point', kind: 'point', laneKey: 'a', orderStart: 41, state: 'ok', label: 'Point' }] });
  const legend = screen.getByText('점 이벤트').querySelector('svg');
  expect(legend).toHaveClass('fill-chart-no-data', 'stroke-text-secondary');
  expect(legend).toHaveAttribute('stroke-width', '1');
  expect(legend?.querySelector('path')).toHaveAttribute('d', 'M6 1 L11 6 L6 11 L1 6 Z');
});
it.each([1, 9, 10, 30])(
  'draws a two-pixel interval halo only at widths of at least ten pixels (%s)',
  (width) => {
    const strokes: { color: unknown; width: number; rect: unknown[] }[] = [];
    context.strokeRect.mockImplementation((...rect) => {
      const ctx = context as unknown as CanvasRenderingContext2D;
      strokes.push({ color: ctx.strokeStyle, width: ctx.lineWidth, rect });
    });
    mount({
      items: [{ ...items[0], orderStart: 20, orderEnd: 20 + (width * 100) / 488 }],
      selectedId: '0',
    });
    const halos = strokes.filter((stroke) => stroke.color === 'rgb(255,255,255)');
    const outline = strokes.find((stroke) => stroke.color === 'rgb(20,40,160)');
    expect(outline?.width).toBe(2);
    const x = 112 + (20 / 100) * 488;
    if (width >= 10) {
      expect(halos).toEqual([
        { color: 'rgb(255,255,255)', width: 2, rect: [x + 3, expect.closeTo(4.2), width - 6, expect.closeTo(15.6)] },
      ]);
      expect(outline?.rect).toEqual([x + 1, expect.closeTo(2.2), width - 2, expect.closeTo(19.6)]);
    } else {
      expect(halos).toHaveLength(0);
      expect(Number(outline?.rect[2])).toBeGreaterThanOrEqual(6);
      expect(outline?.rect[1]).toBeCloseTo(2.2);
      expect(outline?.rect[3]).toBeCloseTo(19.6);
    }
  },
);
it('keeps range annotations in the accessible summary and shows them above the table only', () => {
  mount({
    markers: [{ kind: 'boundary', label: 'File B', order: 40 }],
    partialGaps: [{ orderStart: 60, orderEnd: 70 }],
  });
  const summary = screen.getByRole('status');
  const marker = within(summary).getByText('파일 경계 · File B · 40');
  expect(marker.parentElement).toHaveClass('sr-only');
  expect(marker.closest('[aria-hidden="true"]')).toBeNull();
  expect(summary).toHaveTextContent('미수신: 60–70');
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = screen.getByRole('table');
  expect(table).toHaveAccessibleDescription(expect.stringContaining('파일 경계 · File B · 40'));
  expect(within(table).getByText('파일 경계 · File B · 40').closest('caption')).toBeVisible();
  expect(within(table).getByText('미수신: 60–70').closest('caption')).toBeVisible();
});

it.each(['view', 'empty items', 'height', 'list remount'] as const)(
  'does not replay keyboard reveal after %s with a short viewport (C1)', change => {
    const manyLanes = Array.from({ length: 16 }, (_, i) => ({ laneKey: `l${i}`, label: `Lane ${i}` }));
    const manyItems: OrderedTrackItem[] = manyLanes.map((lane, i) => ({
      id: `i${i}`, laneKey: lane.laneKey, orderStart: i * 3, orderEnd: i * 3 + 2, state: 'ok', label: `Item ${i}`,
    }));
    const props = { ...base, lanes: manyLanes, items: manyItems, height: 24 };
    const { rerender } = mount(props);
    const scroller = document.querySelector<HTMLDivElement>('[data-ordered-scroll]')!;
    fireEvent.keyDown(screen.getByRole('region', { name: 'Track' }), { key: 'ArrowDown' });
    expect(scroller.scrollTop).toBe(24);
    scroller.scrollTop = 240;
    fireEvent.scroll(scroller);
    if (change === 'view') fireEvent.click(screen.getByRole('button', { name: '확대' }));
    if (change === 'empty items') rerender(<I18nProvider><OrderedIntervalTrack {...props} items={[]} /></I18nProvider>);
    if (change === 'height') rerender(<I18nProvider><OrderedIntervalTrack {...props} height={48} /></I18nProvider>);
    if (change === 'list remount') {
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      expect(document.querySelector('[data-ordered-scroll]')!.scrollTop).toBe(0);
      return;
    }
    expect(scroller.scrollTop).toBe(240);
    if (change === 'height') {
      const canvas = screen.getByRole('img', { name: 'Track' });
      fireEvent.pointerMove(canvas, { clientX: 260, clientY: 12 });
      expect(screen.getByRole('tooltip')).toHaveTextContent('Item 10');
      fireEvent.pointerDown(canvas, { clientX: 260, clientY: 12, button: 0 });
      fireEvent.pointerUp(canvas, { clientX: 260, clientY: 12 });
      fireEvent.pointerLeave(canvas);
      fireEvent.pointerDown(canvas, { clientX: 260, clientY: 12, button: 0 });
      fireEvent.pointerUp(canvas, { clientX: 200, clientY: 12 });
    }
    expect(scroller.scrollTop).toBe(240);
  },
);

it('hit-tests only drawn dense points and leaves the interval reachable (#2028 SHE-20)', () => {
  mount({ items: [{ ...items[0], id: 'interval', label: 'Visible interval', orderStart: 0, orderEnd: 100 }, ...Array.from({ length: 30 }, (_, i) => ({ ...items[0], id: `point-${i}`, label: `Hidden point ${i}`, kind: 'point', orderStart: 50, orderEnd: undefined }))] });
  fireEvent.pointerMove(screen.getByRole('img', { name: 'Track' }), { clientX: 356, clientY: 12 });
  expect(screen.getByRole('tooltip')).toHaveTextContent('Visible interval');
  expect(screen.getByRole('tooltip')).not.toHaveTextContent('Hidden point');
});

it('drops loaded items, selection, navigation and Brush when sourceKey changes', async () => {
  const loader = vi.fn(async () => items);
  const props = { ...base, sourceKey: 'source-a', onRangeRequest: loader };
  const { rerender } = mount(props);
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
  const root = screen.getByRole('region', { name: 'Track' });
  fireEvent.keyDown(root, { key: 'ArrowRight' });
  fireEvent.keyDown(root, { key: 'Enter' });
  fireEvent.keyDown(root, { key: 'ArrowRight', shiftKey: true });
  fireEvent.click(screen.getByRole('button', { name: '확대' }));
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
  const failed = vi.fn(async () => { throw new Error('New source failed'); });
  rerender(<I18nProvider><OrderedIntervalTrack {...props} {...{ sourceKey: "source-b" }} items={[]} onRangeRequest={failed} /></I18nProvider>);
  await screen.findByText('구간 불러오기 실패');
  expect(failed).toHaveBeenCalledWith(0, 100, expect.any(AbortSignal));
  expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('선택 없음');
  expect(screen.getByRole('button', { name: '구간 선택' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByRole('button', { name: '선택 구간 확대' })).toBeNull();
  expect(screen.getByText('0–100 · 2개 줄 · 0개 항목')).toBeVisible();
});
it('does not repeat a range request when an unmemoized loader reports state to its parent', async () => {
  const loader = vi.fn(async (_from: number, _to: number, _signal: AbortSignal) => items);
  function Parent() {
    const [state, setState] = useState('initial');
    return <><output>{state}</output><OrderedIntervalTrack {...base} onRangeRequest={(...args) => loader(...args)} onLoadStateChange={setState} /></>;
  }
  render(<I18nProvider><Parent /></I18nProvider>);
  await screen.findByText('ready');
  expect(loader).toHaveBeenCalledTimes(1);
});

it('says 불완전 and 파일 경계 once per cell and caption (#4035 item 11)', () => {
  mount({
    states: { incomplete: { label: '불완전', colorToken: 'chart-series-3' }, ok: { label: '완료', colorToken: 'chart-series-1' } },
    items: [{ id: 'both', laneKey: 'a', orderStart: 1, orderEnd: undefined, state: 'incomplete', label: 'a:1', carryover: true }, { id: 'ok-both', laneKey: 'a', orderStart: 5, orderEnd: undefined, state: 'ok', label: 'a:5', carryover: true }],
    markers: [{ kind: 'boundary', label: '파일 경계', order: 40 }],
  });
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const table = screen.getByRole('table');
  const states = within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[4]!.textContent ?? '');
  expect(states).toEqual(['불완전 · 종료 미확인 · 파일 경계 이월', '완료 · 종료 미확인 · 파일 경계 이월 · 불완전']);
  expect(table.querySelector('caption')!.textContent).toBe('파일 경계 · 40');
});

it('preserves consumer lane, item, state and marker strings whole across tooltip, summaries, table, caption and CSV (#4035 C1)', async () => {
  const blobs: Blob[] = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob: Blob) => { blobs.push(blob); return 'blob:c1'; };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    const laneLabel = 'Line A · Stage · Line A';
    const itemLabel = 'Line A · Step · Line A';
    const stateLabel = 'Start · Middle · Start';
    mount({
      lanes: [
        { laneKey: 'a', label: laneLabel },
        { laneKey: 'r', label: 'Robot 1' },
      ],
      states: {
        compound: { label: stateLabel, colorToken: 'chart-series-1' },
        active: { label: '동작', colorToken: 'chart-series-2' },
      },
      items: [
        { id: 'c1', laneKey: 'a', orderStart: 10, orderEnd: 80, state: 'compound', label: itemLabel },
        { id: 'mars-carry', laneKey: 'r', orderStart: 20, orderEnd: 60, state: 'active', label: '파일 경계 이월', carryover: true },
      ],
      markers: [
        { kind: 'boundary', label: 'Part A · Part B · Part A', order: 30 },
        { kind: 'boundary', label: '40', order: 40 },
        { kind: 'boundary', label: '파일 B · 파일 경계', order: 50 },
        { kind: 'inversion', label: '시간 역전', order: 60 },
      ],
      exportActions: { exportAllowed: true },
    });
    const expectedText = `${laneLabel} · ${itemLabel} · ${stateLabel} · 10–80`;
    // Tooltip, focused summary, and selected summary keep every consumer label whole.
    const canvas = screen.getByRole('img', { name: 'Track' });
    fireEvent.pointerMove(canvas, { clientX: 260, clientY: 12 });
    expect(screen.getByRole('tooltip')).toHaveTextContent(expectedText);
    const root = screen.getByRole('region', { name: 'Track' });
    expect(screen.getByRole('status')).toHaveTextContent(expectedText);
    fireEvent.keyDown(root, { key: 'Enter' });
    expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent(expectedText);
    // MARS-style carryover item: item label is preserved whole, generated carryover reason suppressed only on exact full match.
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    fireEvent.keyDown(root, { key: 'Enter' });
    expect(screen.getByRole('region', { name: '선택 요약' })).toHaveTextContent('Robot 1 · 파일 경계 이월 · 동작 · 불완전 · 20–60');
    // Table cells and caption preserve repeated-segment consumer strings and coordinates, dropping generated marker kind only on exact full match.
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = screen.getByRole('table');
    const bodyRows = within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent ?? ''));
    expect(bodyRows[0]).toEqual([laneLabel, itemLabel, '10', '80', stateLabel, '70']);
    expect(bodyRows[1]).toEqual(['Robot 1', '파일 경계 이월', '20', '60', '동작 · 파일 경계 이월 · 불완전', '40']);
    const captionLines = [...table.querySelectorAll('caption > span')].map((span) => span.textContent);
    expect(captionLines).toEqual([
      '파일 경계 · Part A · Part B · Part A · 30',
      '파일 경계 · 40 · 40',
      '파일 경계 · 파일 B · 파일 경계 · 50',
      '시간 역전 · 60',
    ]);
    // CSV preserves the full consumer strings too.
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '내보내기' })).getByRole('button', { name: '내보내기 CSV' }));
    const csvText = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).replace(/^\uFEFF/, '').trim());
      reader.readAsText(blobs[0]!);
    });
    expect(csvText.split(/\r?\n/).slice(1)).toEqual([
      '줄,항목,시작,끝,상태,길이',
      `${laneLabel},${itemLabel},10,80,${stateLabel},70`,
      'Robot 1,파일 경계 이월,20,60,동작 · 파일 경계 이월 · 불완전,40',
    ]);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

it('compares raw marker labels against the kind label while handling blank labels independently (#4035 C1)', () => {
  mount({
    markers: [
      { kind: 'boundary', label: '파일 경계', order: 40 },
      { kind: 'boundary', label: ' 파일 경계', order: 50 },
      { kind: 'inversion', label: '시간 역전 ', order: 55 },
      { kind: 'boundary', label: '   ', order: 60 },
      { kind: 'boundary', label: '', order: 70 },
    ],
  });
  const expected = [
    '파일 경계 · 40',
    '파일 경계 ·  파일 경계 · 50',
    '시간 역전 · 시간 역전  · 55',
    '파일 경계 · 60',
    '파일 경계 · 70',
  ];
  const srLines = [...screen.getByRole('status').querySelectorAll('.sr-only > span')].map(
    (span) => span.textContent,
  );
  expect(srLines).toEqual(expected);
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  const captionLines = [...screen.getByRole('table').querySelectorAll('caption > span')].map(
    (span) => span.textContent,
  );
  expect(captionLines).toEqual(expected);
});

it('paints a fitting unreceived label inside the shaded plot and leaves narrow ranges in the alternative', () => {
  mount({
    partialGaps: [{ orderStart: 60, orderEnd: 80 }, { orderStart: 95, orderEnd: 96 }],
    markers: [{ order: 60, kind: 'inversion', label: 'Axis annotation' }],
    timeLabels: true,
  });
  expect(context.fillText.mock.calls.filter(call => call[0] === '미수신')).toEqual([['미수신', 408.8, 72]]);
  expect(document.querySelector('output')).toHaveTextContent('미수신: 95–96');
});

it('insets sequence marks vertically without changing touching order coordinates', () => {
  mount({ items: [
    { ...items[0], orderStart: 0, orderEnd: 50 },
    { ...items[1], orderStart: 50, orderEnd: 100 },
  ] });
  expect(context.fillRect).toHaveBeenCalledWith(112, expect.closeTo(1.2), 244, expect.closeTo(21.6));
  expect(context.fillRect).toHaveBeenCalledWith(356, expect.closeTo(1.2), 244, expect.closeTo(21.6));
});

it('ignores hover and clicks in both halves of the blank row gutter while keeping interior hits after scroll and point tolerance at DPR 2', () => {
  vi.stubGlobal('devicePixelRatio', 2);
  const onSelect = vi.fn();
  const fourLanes = [
    { laneKey: 'a', label: 'Lane A' },
    { laneKey: 'b', label: 'Lane B' },
    { laneKey: 'c', label: 'Lane C' },
    { laneKey: 'd', label: 'Lane D' },
  ];
  const fourItems: OrderedTrackItem[] = [
    { id: 'ia', laneKey: 'a', orderStart: 0, orderEnd: 100, state: 'ok', label: 'Row A' },
    { id: 'pa', kind: 'point', laneKey: 'a', orderStart: 50, state: 'ok', label: 'Point A' },
    { id: 'ib', laneKey: 'b', orderStart: 0, orderEnd: 100, state: 'ok', label: 'Row B' },
    { id: 'ic', laneKey: 'c', orderStart: 0, orderEnd: 100, state: 'ok', label: 'Row C' },
  ];
  mount({ lanes: fourLanes, items: fourItems, height: 48, onSelect });
  const canvas = screen.getByRole('img', { name: 'Track' }) as HTMLCanvasElement;
  expect(canvas.height).toBe(96);
  expect(context.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);

  // Gutter between row 0 (band 1.2..22.8) and row 1 (band 25.2..46.8), away from the point at order 50 (x=356).
  for (const gutterY of [23.6, 24.4]) {
    fireEvent.pointerMove(canvas, { clientX: 200, clientY: gutterY });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerDown(canvas, { clientX: 200, clientY: gutterY, button: 0 });
    fireEvent.pointerUp(canvas, { clientX: 200, clientY: gutterY });
    expect(onSelect).not.toHaveBeenCalled();
  }

  // Point-marker horizontal tolerance stays independent of the vertical interval band.
  fireEvent.pointerMove(canvas, { clientX: 356, clientY: 23.6 });
  expect(screen.getByRole('tooltip')).toHaveTextContent('Point A');

  // Scroll down one row (24px) so row 1 occupies band 1.2..22.8.
  const scroller = document.querySelector('[data-ordered-scroll]') as HTMLDivElement;
  scroller.scrollTop = 24;
  fireEvent.scroll(scroller);

  for (const gutterY of [23.6, 24.4]) {
    fireEvent.pointerMove(canvas, { clientX: 200, clientY: gutterY });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerDown(canvas, { clientX: 200, clientY: gutterY, button: 0 });
    fireEvent.pointerUp(canvas, { clientX: 200, clientY: gutterY });
    expect(onSelect).not.toHaveBeenCalled();
  }

  fireEvent.pointerMove(canvas, { clientX: 200, clientY: 12 });
  expect(screen.getByRole('tooltip')).toHaveTextContent('Row B');
  fireEvent.pointerDown(canvas, { clientX: 200, clientY: 12, button: 0 });
  fireEvent.pointerUp(canvas, { clientX: 200, clientY: 12 });
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenLastCalledWith(fourItems[2]);

  // Brush drag starting in the gutter still converts order coordinates.
  fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
  fireEvent.pointerDown(canvas, { clientX: 200, clientY: 23.6, button: 0 });
  fireEvent.pointerUp(canvas, { clientX: 350, clientY: 23.6 });
  expect(screen.getByRole('button', { name: '선택 구간 확대' })).toBeVisible();
});

it('reuses visible-window edge sets across selection-only redraws', () => {
  const roundRectSpy = vi.fn();
  const customCtx = { ...context, roundRect: roundRectSpy };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    customCtx as unknown as CanvasRenderingContext2D,
  );
  const partialGaps = [{ orderStart: 60, orderEnd: 90 }];
  let narrowStartReads = 0;
  const narrowItem: OrderedTrackItem = {
    id: 'g-narrow',
    laneKey: 'a',
    get orderStart() {
      narrowStartReads += 1;
      return 56;
    },
    orderEnd: 56.1,
    state: 'ok',
    label: 'GN',
  };
  const gapItems: OrderedTrackItem[] = [
    { id: 'g1', laneKey: 'a', orderStart: 0, orderEnd: 30, state: 'ok', label: 'G1' },
    { id: 'g2', laneKey: 'a', orderStart: 30, orderEnd: 55, state: 'ok', label: 'G2' },
    narrowItem,
  ];
  const { rerender } = mount({ items: gapItems, partialGaps, selectedId: null });
  expect(roundRectSpy).toHaveBeenCalled();
  roundRectSpy.mockClear();
  narrowStartReads = 0;
  rerender(
    <I18nProvider>
      <OrderedIntervalTrack {...base} items={gapItems} partialGaps={partialGaps} selectedId="g1" />
    </I18nProvider>,
  );
  // Only intervalShape reads narrowItem.orderStart on selection redraw (1 read); recomputing orderedIntervalEdges would add 2 more reads.
  expect(narrowStartReads).toBe(1);
  expect(roundRectSpy).toHaveBeenCalledWith(112, expect.closeTo(1.2), expect.any(Number), expect.closeTo(21.6), [2, 0, 0, 2]);
});

it('remeasures and paints the unreceived caption when a web font loads across the fit threshold (C4)', () => {
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  const face: { status: FontFaceLoadStatus } = { status: 'loading' };
  const fonts = Object.assign(new EventTarget(), {
    status: 'loading' as FontFaceSetLoadStatus,
    forEach: (visit: (f: { status: FontFaceLoadStatus }) => void) => [face].forEach(visit),
  });
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
  let glyphWidth = 150;
  const customCtx = {
    ...context,
    measureText: vi.fn((text: string) => ({ width: text === '미수신' ? glyphWidth : 30 })),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    customCtx as unknown as CanvasRenderingContext2D,
  );
  try {
    mount({ partialGaps: [{ orderStart: 60, orderEnd: 90 }] });
    const axisCanvas = document.querySelectorAll('canvas')[0] as HTMLCanvasElement;
    expect(axisCanvas.style.height).toBe('56px');
    expect(context.fillText.mock.calls.some((call) => call[0] === '미수신')).toBe(false);

    glyphWidth = 30;
    face.status = 'loaded';
    fonts.status = 'loaded';
    act(() => {
      fonts.dispatchEvent(new Event('loadingdone'));
    });

    expect(axisCanvas.style.height).toBe('76px');
    expect(context.fillText.mock.calls.some((call) => call[0] === '미수신')).toBe(true);
  } finally {
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
    else Reflect.deleteProperty(document, 'fonts');
  }
});

it('updates canvas font and caption measurement when a resize changes the computed font while mounted (C4)', () => {
  let onResize: ResizeObserverCallback | undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: ResizeObserverCallback) {
        onResize = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
  let fontSize = '12px';
  const origGetComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => {
    const baseStyle = origGetComputedStyle(el);
    return new Proxy(baseStyle, {
      get(target, prop) {
        if (prop === 'fontWeight') return '400';
        if (prop === 'fontSize') return fontSize;
        if (prop === 'fontFamily') return 'Inter';
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  });
  const drawnFonts: { text: string; font: string }[] = [];
  const customCtx = {
    ...context,
    font: '',
    measureText: vi.fn((text: string) => ({
      width: text === '미수신' ? (String(customCtx.font).includes('10px') ? 30 : 160) : 30,
    })),
    fillText: vi.fn((text: string) => {
      drawnFonts.push({ text, font: customCtx.font });
    }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    customCtx as unknown as CanvasRenderingContext2D,
  );

  mount({ partialGaps: [{ orderStart: 60, orderEnd: 90 }] });
  expect(drawnFonts.some((entry) => entry.text === '미수신')).toBe(false);

  const scroller = document.querySelector('[data-ordered-scroll]') as HTMLDivElement;
  Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 640 });
  fontSize = '10px';
  act(() => {
    onResize?.([], {} as ResizeObserver);
  });

  expect(drawnFonts).toContainEqual({ text: '미수신', font: '400 10px Inter' });
});
