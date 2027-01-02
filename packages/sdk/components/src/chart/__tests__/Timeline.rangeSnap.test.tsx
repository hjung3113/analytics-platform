import { useEffect } from 'react';
import { Gauge } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useI18n } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { itemAt } from '../../itemAt';
import { Timeline, type TimelineProps } from '../Timeline';
import { useTimelineView, type TimelineView } from '../timeline/timelineView';
import type { TimelineChunk, TimelineData, TimelinePaint, TimelineRows } from '../timelineTypes';
import type { AxisRange } from '../useRangeBrush';
import { recordingContext, type Op } from './laneTimelineLod.helpers';

const logs = new Map<HTMLCanvasElement, Op[]>();
let queue: Map<number, FrameRequestCallback>;
let counter: number;

function flush() {
  act(() => {
    for (let turn = 0; queue.size && turn < 5; turn++) {
      const tasks = [...queue.values()];
      queue.clear();
      tasks.forEach(run => { run(0); });
    }
  });
}

beforeEach(() => {
  logs.clear();
  counter = 0;
  queue = new Map();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    queue.set(++counter, run);
    return counter;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerType: string;
    readonly pointerId: number;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? '';
      this.pointerId = init.pointerId ?? 0;
      this.isPrimary = init.isPrimary ?? true;
    }
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    readonly width: number;
    readonly height: number;
    constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
      this.width = typeof data === 'number' ? data : width;
      this.height = typeof data === 'number' ? width : height!;
      this.data = typeof data === 'number' ? new Uint8ClampedArray(data * width * 4) : data;
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (!logs.has(this)) logs.set(this, []);
    const log = logs.get(this)!;
    return new Proxy(recordingContext(log) as object, {
      get: (target, key) => {
        if (key === 'measureText') return (value: string) => ({ width: value.length * 8 });
        if (key === 'fillText') return (value: string, x: number, y: number, maxWidth?: number) => {
          log.push(['fillText', value, x, y, maxWidth]);
        };
        if (key === 'strokeRect') return (x: number, y: number, w: number, h: number) => {
          log.push(['strokeRect', x, y, w, h]);
        };
        if (key === 'fillRect') return (x: number, y: number, w: number, h: number) => {
          log.push(['fillRect', x, y, w, h]);
        };
        if (key === 'putImageData') return (...args: unknown[]) => {
          log.push(['putImageData', ...args]);
        };
        return Reflect.get(target, key) as unknown;
      },
    }) as never;
  } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Plot width is 424 px (600 - 176 gutter). Domain is [0, 424_000] ms -> 1 CSS px = 1000 ms.
const S = 1000;
const GUTTER = 176;
const BAR_A_START = 40_123.456;
const BAR_A_END = 80_654.321;
const BAR_B_START = 150_000;
const BAR_B_END = 220_000;
const BAR_C_START = 100_000;
const BAR_C_END = 180_000;

const baseChunk: TimelineChunk = {
  key: 'k',
  from: 0,
  to: 424 * S,
  carried: 0,
  start: Float64Array.of(BAR_A_START, BAR_B_START, BAR_C_START),
  end: Float64Array.of(BAR_A_END, BAR_B_END, BAR_C_END),
  barId: i => itemAt(['a', 'b', 'c'], i),
};
const baseData: TimelineData = { revision: 'one', domain: [0, 424 * S], chunks: [baseChunk] };
const baseRows: TimelineRows = {
  rows: [
    { id: 'r0', label: 'Row 0' },
    { id: 'r1', label: 'Row 1' },
  ],
  placements: new Map([['k', { row: Uint32Array.of(0, 0, 1) }]]),
};
const paint: TimelinePaint = {
  palette: [{ label: 'Run', colorToken: 'chart-blue', emphasis: false }],
  colorOf: new Map([['k', Uint8Array.of(0, 0, 0)]]),
};

function WithLang({ lang, children }: { lang: 'ko' | 'en'; children: React.ReactNode }) {
  const { setLang } = useI18n();
  useEffect(() => { setLang(lang); }, [lang, setLang]);
  return <>{children}</>;
}

function renderTimeline(
  props: Partial<TimelineProps> = {},
  options: { lang?: 'ko' | 'en' } = {},
) {
  const lang = options.lang ?? 'ko';
  const rendered = render(
    <I18nProvider>
      <WithLang lang={lang}>
        <Timeline
          ariaLabel="Snap timeline"
          data={baseData}
          rows={baseRows}
          paint={paint}
          height={200}
          {...props}
        />
      </WithLang>
    </I18nProvider>,
  );
  const canvases = rendered.container.querySelectorAll('canvas');
  const axis = canvases[0]!;
  const dataCanvas = canvases[1]!;
  const overlay = canvases[2]!;
  for (const el of [axis, dataCanvas, overlay]) {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
    });
  }
  flush();
  return { ...rendered, axis, dataCanvas, overlay };
}

function pointer(target: EventTarget, type: string, clientX: number, clientY: number, init: PointerEventInit = {}) {
  act(() => {
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
      pointerId: 1, isPrimary: true, clientX, clientY, ...init,
    }));
  });
}

function overlayTexts(overlay: HTMLCanvasElement) {
  return (logs.get(overlay) ?? []).filter(([op]) => op === 'fillText');
}

describe('Timeline rangeSnap', () => {
  it('omitted rangeSnap preserves existing unsnapped behaviour and adds no button', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas, overlay, container } = renderTimeline({ onRangeChange });
    expect(container.querySelectorAll('button').length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain('달라붙기');

    // Press 4px from BAR_A_START (40.123px) and drag to 4px from BAR_B_END (220px).
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 216, 10);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([44 * S, 216 * S]);
    expect(overlayTexts(overlay)).toHaveLength(0);
    pointer(dataCanvas, 'pointerup', GUTTER + 216, 10);
  });

  it('snaps within 8 CSS px to exact unrounded bar numbers, not beyond 8 px or outside rows', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas } = renderTimeline({ rangeSnap: 'bars', onRangeChange });

    // Within 8px of BAR_A_START (40.123456px): 47px is 6.87px away -> snaps to exact BAR_A_START.
    // Within 8px of BAR_A_END (80.654321px): 88px is 7.34px away -> snaps to exact BAR_A_END.
    pointer(dataCanvas, 'pointerdown', GUTTER + 47, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 88, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_A_END]);

    // Beyond 8px (89px is 8.34px away from BAR_A_END) -> does not attach.
    pointer(dataCanvas, 'pointermove', GUTTER + 89, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, 89 * S]);

    // Empty space below last row (2 rows * 28px = 56px; y = 120 is below rows) -> does not attach.
    pointer(dataCanvas, 'pointermove', GUTTER + 152, 120);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, 152 * S]);

    // Gutter / axis side (x < GUTTER) -> does not attach.
    pointer(dataCanvas, 'pointermove', GUTTER - 10, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([0, BAR_A_START]);

    pointer(dataCanvas, 'pointerup', GUTTER + 88, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_A_END]);
  });

  it('does not attach in the right rowValues column', () => {
    const onRangeChange = vi.fn();
    const rowValues = { name: 'Total', of: new Map([['r0', { text: '10' }], ['r1', { text: '20' }]]) };
    // With 144px right column: plotWidth = 600 - 176 - 144 = 280px.
    const { dataCanvas } = renderTimeline({ rangeSnap: 'bars', onRangeChange, rowValues });
    pointer(dataCanvas, 'pointerdown', GUTTER + 10, 10);
    // Pointer inside the right column (x = 500 >= GUTTER + 280 = 456).
    pointer(dataCanvas, 'pointermove', 500, 10);
    const last = onRangeChange.mock.calls.at(-1)?.[0] as AxisRange;
    expect(last[1]).toBe(424 * S);
    pointer(dataCanvas, 'pointerup', 500, 10);
  });

  it('anchor is fixed at press in pressed row; moving end follows hovered row; short press stays plain press', () => {
    const onRangeChange = vi.fn();
    const onSelectBar = vi.fn();
    const { dataCanvas, overlay } = renderTimeline({ rangeSnap: 'bars', onRangeChange, onSelectBar });

    // Short press (<= 3px) on bar A stays a plain press.
    pointer(dataCanvas, 'pointerdown', GUTTER + 42, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 44, 10);
    flush();
    expect(onRangeChange).not.toHaveBeenCalled();
    expect(overlayTexts(overlay)).toHaveLength(0);
    pointer(dataCanvas, 'pointerup', GUTTER + 44, 10);
    expect(onRangeChange).not.toHaveBeenCalled();

    // Drag starting in row 0 near BAR_A_START, moving into row 1 near BAR_C_END (180s).
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 183, 36);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_C_END]);
    // Moving back to row 0 near BAR_B_START (150s): anchor stays BAR_A_START!
    pointer(dataCanvas, 'pointermove', GUTTER + 153, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_START]);
    pointer(dataCanvas, 'pointerup', GUTTER + 153, 10);
  });

  it('if both ends would become the same time, moving end keeps pointer time', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas } = renderTimeline({ rangeSnap: 'bars', onRangeChange });

    // Press at 38px (snaps to BAR_A_START = 40.123456s), drag past threshold to 45px (still within 8px of BAR_A_START).
    pointer(dataCanvas, 'pointerdown', GUTTER + 38, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 45, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, 45 * S]);
    pointer(dataCanvas, 'pointerup', GUTTER + 45, 10);
  });

  it('Alt disables snap at press and mid-drag without pointer move, prevents menu bar, and respects Alt+Drag binding', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas } = renderTimeline({ rangeSnap: 'bars', onRangeChange });

    // Press WITH Alt held starts range drag with unsnapped first end.
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10, { altKey: true });
    pointer(dataCanvas, 'pointermove', GUTTER + 153, 10, { altKey: true });
    expect(onRangeChange).toHaveBeenLastCalledWith([44 * S, 153 * S]);

    // Release Alt mid-drag WITHOUT pointer move -> moving end snaps immediately, first end stays 44s.
    const upEvent = new KeyboardEvent('keyup', { key: 'Alt', code: 'AltLeft', altKey: false, cancelable: true });
    act(() => { window.dispatchEvent(upEvent); });
    expect(upEvent.defaultPrevented).toBe(true);
    expect(onRangeChange).toHaveBeenLastCalledWith([44 * S, BAR_B_START]);

    // Press Alt again mid-drag WITHOUT pointer move -> moving end unsnaps immediately.
    const downEvent = new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', altKey: true, cancelable: true });
    act(() => { window.dispatchEvent(downEvent); });
    expect(downEvent.defaultPrevented).toBe(true);
    expect(onRangeChange).toHaveBeenLastCalledWith([44 * S, 153 * S]);
    pointer(dataCanvas, 'pointerup', GUTTER + 153, 10, { altKey: true });
  });

  /** A timeline of a person who set their own chart keys. */
  async function withKeys(own: Record<string, string | null>) {
    const onRangeChange = vi.fn();
    const registry = createRegistry({
      spaces: [testSpace({ homeMenuId: 'first' })],
      groups: [{ id: groupId('overview'), label: { ko: '분석', en: 'Analysis' }, icon: Gauge, space: spaceId('mars') }],
      menus: [testMenu({ id: 'first', path: '/mars/first' })],
    });
    const session = testSession(['platform:view']);
    const values = { chartKeys: { v: 1, set: 'ctrl', own } };
    const adapter = testAdapter({
      session: () => session,
      readPreferences: async () => ({ outcome: 'ok', data: { values, importedAt: '2026-11-01T00:00:00Z' }, assessments: [], trust: null, correlationId: 'c' }),
    });
    const rendered = render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry} serverPreferences>
          <Timeline ariaLabel="Snap timeline" data={baseData} rows={baseRows} paint={paint} height={200} rangeSnap="bars" onRangeChange={onRangeChange} />
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { for (let i = 0; i < 6; i++) await new Promise(done => setTimeout(done, 0)); });
    const canvases = rendered.container.querySelectorAll('canvas');
    const axis = canvases[0]!, dataCanvas = canvases[1]!, overlay = canvases[2]!;
    for (const el of [axis, dataCanvas, overlay]) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
      });
    }
    flush();
    return { onRangeChange, dataCanvas, container: rendered.container };
  }

  it('does not take over a user binding on Alt+Drag', async () => {
    const { onRangeChange, dataCanvas } = await withKeys({ 'view.drag': 'Alt+Drag' });
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10, { altKey: true });
    pointer(dataCanvas, 'pointermove', GUTTER + 153, 10, { altKey: true });
    pointer(dataCanvas, 'pointerup', GUTTER + 153, 10, { altKey: true });
    expect(onRangeChange).not.toHaveBeenCalled();
  });

  it('attaches both ends where Alt+Drag itself is the range drag, whether or not Alt is still down', async () => {
    const { onRangeChange, dataCanvas } = await withKeys({ 'range.pick': 'Alt+Drag' });
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10, { altKey: true });
    pointer(dataCanvas, 'pointermove', GUTTER + 153, 10, { altKey: true });
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_START]);
    // Alt is the person's own key here: the drag neither listens to it nor takes it from the browser.
    expect(fireEvent.keyUp(window, { key: 'Alt', cancelable: true })).toBe(true);
    pointer(dataCanvas, 'pointerup', GUTTER + 153, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_START]);
  });

  it('the help says that a range attaches and how to drag freely, only where that holds', async () => {
    const attaches = '구간을 끌면 양끝이 가까운 막대의 시작이나 끝에 붙음', freely = 'Alt를 누르고 있으면 붙지 않음';
    expect(renderTimeline().container.textContent).not.toContain(attaches);
    cleanup();
    expect(renderTimeline({ rangeSnap: 'bars' }).container.textContent).toContain(`${attaches} · ${freely}`);
    cleanup();
    const { container } = await withKeys({ 'range.pick': 'Alt+Drag' });
    expect(container.textContent).toContain(attaches);
    expect(container.textContent).not.toContain(freely);
    cleanup();
    expect((await withKeys({ 'range.pick': null })).container.textContent).not.toContain(attaches);
  });

  it('keyboard range (Shift+ArrowRight) and controlled range do not attach', () => {
    const onRangeChange = vi.fn();
    const { container } = renderTimeline({ rangeSnap: 'bars', onRangeChange });
    const plot = container.querySelector('section[tabindex="0"]') as HTMLElement;
    fireEvent.keyDown(plot, { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true });
    expect(onRangeChange).toHaveBeenCalledTimes(1);
    const [from, to] = onRangeChange.mock.calls[0]![0] as AxisRange;
    expect(from).toBe(0);
    expect(to).toBeCloseTo(424 * S / 20, 3);
  });

  it('shows both «시작»/«끝» (ko & en) on overlay inside plot, clears on end, and does not redraw data layer', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas, overlay } = renderTimeline({ rangeSnap: 'bars', onRangeChange }, { lang: 'ko' });
    const dataDrawsBefore = (logs.get(dataCanvas) ?? []).length;

    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();

    // Data layer was not redrawn because of snap.
    expect((logs.get(dataCanvas) ?? []).length).toBe(dataDrawsBefore);

    const texts = overlayTexts(overlay);
    expect(texts.map(entry => entry[1])).toEqual(['시작', '끝']);
    // Labels stay inside plot bounds [GUTTER, 600] x [0, 172].
    for (const [, , x, y] of texts) {
      expect(x as number).toBeGreaterThanOrEqual(GUTTER);
      expect(x as number).toBeLessThan(600);
      expect(y as number).toBeGreaterThanOrEqual(0);
      expect(y as number).toBeLessThan(172);
    }

    // Release clears snap indicators.
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointerup', GUTTER + 223, 10);
    flush();
    expect(overlayTexts(overlay)).toHaveLength(0);

    // Escape also clears snap indicators.
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    logs.get(overlay)!.length = 0;
    act(() => {
      const plot = dataCanvas.closest('section[tabindex="0"]') as HTMLElement;
      fireEvent.keyDown(plot, { key: 'Escape', code: 'Escape' });
    });
    flush();
    expect(overlayTexts(overlay)).toHaveLength(0);

    // Blur restores the range, clears snap indicators, and stops Alt interception.
    const blurOnRange = vi.fn();
    const blurred = renderTimeline({ rangeSnap: 'bars', range: [1000, 2000], onRangeChange: blurOnRange });
    pointer(blurred.dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(blurred.dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    expect(overlayTexts(blurred.overlay).map(entry => entry[1])).toEqual(['시작', '끝']);
    logs.get(blurred.overlay)!.length = 0;
    act(() => { window.dispatchEvent(new FocusEvent('blur')); });
    flush();
    expect(blurOnRange).toHaveBeenLastCalledWith([1000, 2000]);
    expect(overlayTexts(blurred.overlay)).toHaveLength(0);
    const altAfterBlur = new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', altKey: true, cancelable: true });
    act(() => { window.dispatchEvent(altAfterBlur); });
    expect(altAfterBlur.defaultPrevented).toBe(false);
    blurred.unmount();

    // Lost pointer capture also clears snap indicators.
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'lostpointercapture', GUTTER + 223, 10);
    flush();
    expect(overlayTexts(overlay)).toHaveLength(0);
  });

  it('renders English Start / End snap labels', () => {
    const { dataCanvas, overlay } = renderTimeline({ rangeSnap: 'bars' }, { lang: 'en' });
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['Start', 'End']);
    pointer(dataCanvas, 'pointerup', GUTTER + 223, 10);
  });

  it('when data arrives during drag, first end keeps its time and its outline goes when its bar is gone', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas, overlay, rerender } = renderTimeline({ rangeSnap: 'bars', onRangeChange });

    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_END]);
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작', '끝']);

    // Replace data (same revision) without bar A; bar B remains.
    const nextChunk: TimelineChunk = {
      key: 'k',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(BAR_B_START),
      end: Float64Array.of(BAR_B_END),
      barId: () => 'b',
    };
    const nextData: TimelineData = { revision: 'one', domain: [0, 424 * S], chunks: [nextChunk] };
    const nextRows: TimelineRows = {
      rows: [{ id: 'r0', label: 'Row 0' }, { id: 'r1', label: 'Row 1' }],
      placements: new Map([['k', { row: Uint32Array.of(0) }]]),
    };
    const nextPaint: TimelinePaint = {
      palette: [{ label: 'Run', colorToken: 'chart-blue', emphasis: false }],
      colorOf: new Map([['k', Uint8Array.of(0)]]),
    };

    logs.get(overlay)!.length = 0;
    rerender(
      <I18nProvider>
        <WithLang lang="ko">
          <Timeline
            ariaLabel="Snap timeline"
            data={nextData}
            rows={nextRows}
            paint={nextPaint}
            height={200}
            rangeSnap="bars"
            onRangeChange={onRangeChange}
          />
        </WithLang>
      </I18nProvider>,
    );
    flush();

    // Anchor bar A is gone -> only moving bar B's «끝» remains.
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['끝']);
    // Moving pointer still keeps BAR_A_START as first end!
    pointer(dataCanvas, 'pointermove', GUTTER + 219, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_END]);

    // Replaced query (new revision) ends drag and leaves no snap overlay.
    logs.get(overlay)!.length = 0;
    rerender(
      <I18nProvider>
        <WithLang lang="ko">
          <Timeline
            ariaLabel="Snap timeline"
            data={{ ...nextData, revision: 'two' }}
            rows={nextRows}
            paint={nextPaint}
            height={200}
            rangeSnap="bars"
            onRangeChange={onRangeChange}
          />
        </WithLang>
      </I18nProvider>,
    );
    flush();
    expect(overlayTexts(overlay)).toHaveLength(0);
  });

  it('clamps snap edge labels inside plot bounds at extreme left, right, and top edges', () => {
    const edgeChunk: TimelineChunk = {
      key: 'edge',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(0),
      end: Float64Array.of(424 * S),
      barId: () => 'full',
    };
    const { dataCanvas, overlay } = renderTimeline({
      rangeSnap: 'bars',
      data: { revision: 'edge', domain: [0, 424 * S], chunks: [edgeChunk] },
      rows: { rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['edge', { row: Uint32Array.of(0) }]]) },
      paint: { palette: [{ label: 'Run', colorToken: 'chart-blue', emphasis: false }], colorOf: new Map([['edge', Uint8Array.of(0)]]) },
    });
    pointer(dataCanvas, 'pointerdown', GUTTER + 2, 4);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 422, 4);
    flush();
    const texts = overlayTexts(overlay);
    expect(texts.map(entry => entry[1])).toEqual(['시작', '끝']);
    for (const [, , x, y] of texts) {
      expect(x as number).toBeGreaterThanOrEqual(GUTTER + 1);
      expect(x as number).toBeLessThan(600);
      expect(y as number).toBeGreaterThanOrEqual(1);
      expect(y as number).toBeLessThan(172);
    }
    pointer(dataCanvas, 'pointerup', GUTTER + 422, 4);
  });

  it('stationary release commits the last preview draft even after data updates under the pointer', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas, rerender } = renderTimeline({ rangeSnap: 'bars', onRangeChange });

    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 216, 10);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_END]);

    // Same-revision data update moves BAR_B_END from 220_000 to 213_000 while pointer stays at 216.
    const movedChunk: TimelineChunk = {
      ...baseChunk,
      end: Float64Array.of(BAR_A_END, 213_000, BAR_C_END),
    };
    rerender(
      <I18nProvider>
        <WithLang lang="ko">
          <Timeline
            ariaLabel="Snap timeline"
            data={{ ...baseData, chunks: [movedChunk] }}
            rows={baseRows}
            paint={paint}
            height={200}
            rangeSnap="bars"
            onRangeChange={onRangeChange}
          />
        </WithLang>
      </I18nProvider>,
    );
    flush();

    // Release at the exact same point (216, 10) commits the previewed [BAR_A_START, 220_000], not 213_000.
    pointer(dataCanvas, 'pointerup', GUTTER + 216, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_END]);
  });

  it('threshold-crossing drag never publishes an empty range when raw moving time equals snapped anchor', () => {
    const onRangeChange = vi.fn();
    const exactChunk: TimelineChunk = {
      key: 'k',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(40_000),
      end: Float64Array.of(120_000),
      barId: () => 'bar',
    };
    const { dataCanvas, overlay } = renderTimeline({
      rangeSnap: 'bars',
      onRangeChange,
      data: { revision: 'c2', domain: [0, 424 * S], chunks: [exactChunk] },
      rows: { rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['k', { row: Uint32Array.of(0) }]]) },
      paint: { palette: [{ label: 'Run', colorToken: 'chart-blue', emphasis: false }], colorOf: new Map([['k', Uint8Array.of(0)]]) },
    });

    // Press at x=35 (snaps to 40_000), drag 5px past threshold to x=40 (raw time = 40_000 = snapped anchor).
    pointer(dataCanvas, 'pointerdown', GUTTER + 35, 10);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 40, 10);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([35_000, 40_000]);
    expect(overlayTexts(overlay)).toHaveLength(0);
    pointer(dataCanvas, 'pointerup', GUTTER + 40, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([35_000, 40_000]);

    // Opposite direction: press at x=45 (snaps to 40_000), drag 5px to x=40 -> [40_000, 45_000], no tags.
    pointer(dataCanvas, 'pointerdown', GUTTER + 45, 10);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 40, 10);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([40_000, 45_000]);
    expect(overlayTexts(overlay)).toHaveLength(0);
    pointer(dataCanvas, 'pointerup', GUTTER + 40, 10);
  });

  it('uses the single drawn frame for time, reach, rows and bars after a mid-drag zoom', () => {
    const onRangeChange = vi.fn();
    let handle!: TimelineView;
    function Harness() {
      handle = useTimelineView();
      return (
        <I18nProvider>
          <WithLang lang="ko">
            <Timeline
              ariaLabel="Snap timeline"
              data={baseData}
              rows={baseRows}
              paint={paint}
              height={200}
              view={handle}
              rangeSnap="bars"
              onRangeChange={onRangeChange}
            />
          </WithLang>
        </I18nProvider>
      );
    }
    const rendered = render(<Harness />);
    const canvases = rendered.container.querySelectorAll('canvas');
    for (const el of canvases) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
      });
    }
    const dataCanvas = canvases[1]!;
    flush();

    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    // Zoom to half the domain [0, 212_000] during the drag and wait for paint.
    act(() => { handle.set({ time: [0, 212_000] }); });
    flush();

    // At view [0, 212_000] over 424px, 1px = 500ms, so x = 161.3 is 80_650ms (0.008px from BAR_A_END = 80_654.321).
    pointer(dataCanvas, 'pointermove', GUTTER + 161.3, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_A_END]);
    pointer(dataCanvas, 'pointerup', GUTTER + 161.3, 10);

    // Press between a view.set call and its first paint: must use the drawn [0, 212_000] frame, not the unpainted [0, 424_000].
    act(() => { handle.set({ time: [0, 424_000] }); });
    // Still painted at [0, 212_000] -> BAR_A_START (40_123.456) is at x = 80.25.
    pointer(dataCanvas, 'pointerdown', GUTTER + 80, 10);
    flush();
    // Now painted at [0, 424_000] -> BAR_B_END (220_000) is at x = 220.
    pointer(dataCanvas, 'pointermove', GUTTER + 220, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_END]);
    pointer(dataCanvas, 'pointerup', GUTTER + 220, 10);
  });

  it('controlled rerender mid-drag still clears snap overlay on release, and prop change counts from next press', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas, overlay, rerender } = renderTimeline({
      rangeSnap: 'bars',
      range: [1000, 2000],
      onRangeChange,
    });

    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작', '끝']);

    // Unrelated controlled rerender with the same range while dragging.
    rerender(
      <I18nProvider>
        <WithLang lang="ko">
          <Timeline
            ariaLabel="Snap timeline"
            data={baseData}
            rows={baseRows}
            paint={paint}
            height={200}
            rangeSnap={undefined}
            range={[1000, 2000]}
            onRangeChange={onRangeChange}
          />
        </WithLang>
      </I18nProvider>,
    );
    flush();

    // Release must still schedule an overlay redraw that clears the painted snap markers.
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointerup', GUTTER + 223, 10);
    flush();
    expect((logs.get(overlay) ?? []).length).toBeGreaterThan(0);
    expect(overlayTexts(overlay)).toHaveLength(0);

    // Alt is no longer intercepted after release.
    const altAfter = new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', altKey: true, cancelable: true });
    act(() => { window.dispatchEvent(altAfter); });
    expect(altAfter.defaultPrevented).toBe(false);

    // Next press sees rangeSnap=undefined and does not snap.
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 216, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([44 * S, 216 * S]);
    pointer(dataCanvas, 'pointerup', GUTTER + 216, 10);
  });

  it('occluded bar in a 4px row does not attach when another bar owns its edge pixels', () => {
    const onRangeChange = vi.fn();
    const occChunk: TimelineChunk = {
      key: 'occ',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(30_000, 40_000),
      end: Float64Array.of(90_000, 80_000),
      barId: i => (i === 0 ? 'outer' : 'inner'),
    };
    const occPaint: TimelinePaint = {
      palette: [
        { label: 'Emph', colorToken: 'chart-status-critical', emphasis: true },
        { label: 'Norm', colorToken: 'chart-blue', emphasis: false },
      ],
      colorOf: new Map([['occ', Uint8Array.of(0, 1)]]),
    };
    let handle!: TimelineView;
    function Harness() {
      handle = useTimelineView({ initial: { rowHeight: 4 } });
      return (
        <I18nProvider>
          <WithLang lang="ko">
            <Timeline
              ariaLabel="Snap timeline"
              data={{ revision: 'occ', domain: [0, 424 * S], chunks: [occChunk] }}
              rows={{ rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['occ', { row: Uint32Array.of(0, 0) }]]) }}
              paint={occPaint}
              height={200}
              view={handle}
              rangeSnap="bars"
              onRangeChange={onRangeChange}
            />
          </WithLang>
        </I18nProvider>
      );
    }
    const rendered = render(<Harness />);
    const canvases = rendered.container.querySelectorAll('canvas');
    for (const el of canvases) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
      });
    }
    const dataCanvas = canvases[1]!;
    const overlay = canvases[2]!;
    flush();

    // Inner bar [40_000, 80_000] is occluded by emphasized outer [30_000, 90_000] in 4px row.
    pointer(dataCanvas, 'pointerdown', GUTTER + 42, 2);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 78, 2);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([42_000, 78_000]);
    expect(overlayTexts(overlay)).toHaveLength(0);
    pointer(dataCanvas, 'pointerup', GUTTER + 78, 2);

    // At 28px row height, outer and inner split into two visible lanes: inner attaches even from outer's lane.
    act(() => { handle.set({ rowHeight: 28 }); });
    flush();
    pointer(dataCanvas, 'pointerdown', GUTTER + 42, 4);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 78, 4);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([40_000, 80_000]);
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작', '끝']);
    pointer(dataCanvas, 'pointerup', GUTTER + 78, 4);
  });

  it('missing anchor plus selectedId does not rescan the dataset on every pointer move', () => {
    const count = 400;
    let idCalls = 0;
    const makeChunk = (includeAnchor: boolean): TimelineChunk => {
      const n = includeAnchor ? count + 1 : count;
      const start = new Float64Array(n);
      const end = new Float64Array(n);
      const ids: string[] = [];
      let idx = 0;
      if (includeAnchor) {
        start[idx] = BAR_A_START;
        end[idx] = BAR_A_END;
        ids.push('anchor-gone');
        idx++;
      }
      for (let i = 0; i < count; i++) {
        start[idx] = 150_000 + i * 500;
        end[idx] = 150_000 + i * 500 + 200;
        ids.push(i === count - 1 ? 'selected-last' : `b-${i}`);
        idx++;
      }
      return {
        key: 'big',
        from: 0,
        to: 424 * S,
        carried: 0,
        start,
        end,
        barId: i => {
          idCalls++;
          return ids[i]!;
        },
      };
    };

    const chunk1 = makeChunk(true);
    const makeProps = (c: TimelineChunk): Partial<TimelineProps> => ({
      rangeSnap: 'bars',
      selectedBarId: 'selected-last',
      data: { revision: 'c6', domain: [0, 424 * S], chunks: [c] },
      rows: { rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['big', { row: new Uint32Array(c.start.length) }]]) },
      paint: { palette: [{ label: 'Run', colorToken: 'chart-blue', emphasis: false }], colorOf: new Map([['big', new Uint8Array(c.start.length)]]) },
    });

    const { dataCanvas, rerender } = renderTimeline(makeProps(chunk1));
    pointer(dataCanvas, 'pointerdown', GUTTER + 42, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 160, 10);
    flush();

    // Replace chunk without 'anchor-gone', keeping 'selected-last' at the end.
    const chunk2 = makeChunk(false);
    const nextProps = makeProps(chunk2);
    rerender(
      <I18nProvider>
        <WithLang lang="ko">
          <Timeline {...nextProps as TimelineProps} ariaLabel="Snap timeline" height={200} />
        </WithLang>
      </I18nProvider>,
    );
    flush();

    // After the replacement frame has reconciled once, subsequent moves must not rescan all 400 bars.
    idCalls = 0;
    for (let step = 0; step < 3; step++) {
      pointer(dataCanvas, 'pointermove', GUTTER + 170 + step * 5, 10);
      flush();
    }
    expect(idCalls).toBeLessThan(count);
    pointer(dataCanvas, 'pointerup', GUTTER + 180, 10);
  });

  it('AltGraph key event is not consumed as bare Alt and does not alter the range', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas } = renderTimeline({ rangeSnap: 'bars', onRangeChange });

    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 216, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_END]);

    const altGr = new KeyboardEvent('keydown', { key: 'AltGraph', code: 'AltRight', altKey: false, cancelable: true });
    vi.spyOn(altGr, 'getModifierState').mockImplementation(key => key === 'AltGraph');
    act(() => { window.dispatchEvent(altGr); });

    expect(altGr.defaultPrevented).toBe(false);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, BAR_B_END]);
    pointer(dataCanvas, 'pointerup', GUTTER + 216, 10);
  });

  it('two snap tags at the plot border never overlap each other or leave the plot', () => {
    const tinyChunk: TimelineChunk = {
      key: 'tiny',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(0),
      end: Float64Array.of(2000),
      barId: () => 'tiny',
    };
    const { dataCanvas, overlay } = renderTimeline({
      rangeSnap: 'bars',
      data: { revision: 'c8', domain: [0, 424 * S], chunks: [tinyChunk] },
      rows: { rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['tiny', { row: Uint32Array.of(0) }]]) },
      paint: { palette: [{ label: 'Run', colorToken: 'chart-blue', emphasis: false }], colorOf: new Map([['tiny', Uint8Array.of(0)]]) },
    });

    // 2px bar at left border; drag 6px so both start (0) and end (2000) attach.
    pointer(dataCanvas, 'pointerdown', GUTTER + 0, 10);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 6, 10);
    flush();

    const texts = overlayTexts(overlay);
    expect(texts.map(entry => entry[1])).toEqual(['시작', '끝']);
    // Tag background rects are the fillRects with height === 16 (range band has height === 172).
    const tagRects = (logs.get(overlay) ?? [])
      .filter(entry => entry[0] === 'fillRect' && (entry[4] as number) <= 20)
      .map(([, x, y, w, h]) => ({ x: x as number, y: y as number, w: w as number, h: h as number }));
    expect(tagRects).toHaveLength(2);
    const [a, b] = tagRects as [{ x: number; y: number; w: number; h: number }, { x: number; y: number; w: number; h: number }];
    for (const rect of [a, b]) {
      expect(rect.x).toBeGreaterThanOrEqual(GUTTER + 1);
      expect(rect.x + rect.w).toBeLessThanOrEqual(600 - 1);
      expect(rect.y).toBeGreaterThanOrEqual(1);
      expect(rect.y + rect.h).toBeLessThanOrEqual(172 - 1);
    }
    const overlaps = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    expect(overlaps).toBe(false);
    pointer(dataCanvas, 'pointerup', GUTTER + 6, 10);
  });

  it('returning to the exact press point keeps the last valid draft, and releasing with no valid draft publishes nothing', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas, overlay } = renderTimeline({
      rangeSnap: 'bars',
      range: [1000, 2000],
      onRangeChange,
    });

    // Press at exact BAR_B_START (150_000 -> x = 150), drag to 174, return to 150, release at 150.
    pointer(dataCanvas, 'pointerdown', GUTTER + 150, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 174, 10);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_B_START, 174 * S]);
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작']);

    pointer(dataCanvas, 'pointermove', GUTTER + 150, 10);
    flush();
    // Never publishes an empty [150_000, 150_000] range and keeps the last valid preview + mark.
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_B_START, 174 * S]);
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작']);

    pointer(dataCanvas, 'pointerup', GUTTER + 150, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_B_START, 174 * S]);
    for (const [arg] of onRangeChange.mock.calls) {
      expect(arg[0]).not.toBe(arg[1]);
    }

    // Release before any valid draft: press at left border (x = 0, raw = 0), drag left past threshold (clamped to 0), release.
    onRangeChange.mockClear();
    pointer(dataCanvas, 'pointerdown', GUTTER + 0, 10);
    pointer(dataCanvas, 'pointermove', GUTTER - 10, 10);
    pointer(dataCanvas, 'pointerup', GUTTER - 10, 10);
    expect(onRangeChange).not.toHaveBeenCalled();
  });

  it('narrow subpixel bar [100800, 101400] beside 101700 in 4px row owns its visible end edge', () => {
    const onRangeChange = vi.fn();
    const narrowChunk: TimelineChunk = {
      key: 'n',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(100_800, 101_700),
      end: Float64Array.of(101_400, 140_000),
      barId: i => (i === 0 ? 'narrow' : 'neighbour'),
    };
    let handle!: TimelineView;
    function Harness() {
      handle = useTimelineView({ initial: { rowHeight: 4 } });
      return (
        <I18nProvider>
          <WithLang lang="ko">
            <Timeline
              ariaLabel="Snap timeline"
              data={{ revision: 'narrow', domain: [0, 424 * S], chunks: [narrowChunk] }}
              rows={{ rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['n', { row: Uint32Array.of(0, 0) }]]) }}
              paint={{ palette: [{ label: 'Run', colorToken: 'chart-blue', emphasis: false }], colorOf: new Map([['n', Uint8Array.of(0, 0)]]) }}
              height={200}
              view={handle}
              rangeSnap="bars"
              onRangeChange={onRangeChange}
            />
          </WithLang>
        </I18nProvider>
      );
    }
    const rendered = render(<Harness />);
    const canvases = rendered.container.querySelectorAll('canvas');
    for (const el of canvases) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
      });
    }
    const dataCanvas = canvases[1]!;
    const overlay = canvases[2]!;
    flush();

    // Press at x = 101.4 (closest to narrow bar end 101_400 which owns column 101).
    pointer(dataCanvas, 'pointerdown', GUTTER + 101.4, 2);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 180, 2);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([101_400, 180_000]);
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['끝']);
    pointer(dataCanvas, 'pointerup', GUTTER + 180, 2);
  });

  it('adding an emphasized cover over a held bar hides its retained marks while keeping the chosen range', () => {
    const onRangeChange = vi.fn();
    const shortChunk: TimelineChunk = {
      key: 'c',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(55_000),
      end: Float64Array.of(85_000),
      barId: () => 'short',
    };
    const coveredChunk: TimelineChunk = {
      key: 'c',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(50_000, 55_000),
      end: Float64Array.of(90_000, 85_000),
      barId: i => (i === 0 ? 'cover' : 'short'),
    };
    const coverPaint: TimelinePaint = {
      palette: [
        { label: 'Emph', colorToken: 'chart-status-critical', emphasis: true },
        { label: 'Norm', colorToken: 'chart-blue', emphasis: false },
      ],
      colorOf: new Map([['c', Uint8Array.of(1)]]),
    };
    const coveredPaint: TimelinePaint = {
      palette: coverPaint.palette,
      colorOf: new Map([['c', Uint8Array.of(0, 1)]]),
    };
    let handle!: TimelineView;
    function Harness({ covered }: { covered: boolean }) {
      handle = useTimelineView({ initial: { rowHeight: 4 } });
      const chunk = covered ? coveredChunk : shortChunk;
      return (
        <I18nProvider>
          <WithLang lang="ko">
            <Timeline
              ariaLabel="Snap timeline"
              data={{ revision: 'same-rev', domain: [0, 424 * S], chunks: [chunk] }}
              rows={{
                rows: [{ id: 'r0', label: 'Row 0' }],
                placements: new Map([['c', { row: new Uint32Array(chunk.start.length) }]]),
              }}
              paint={covered ? coveredPaint : coverPaint}
              height={200}
              view={handle}
              rangeSnap="bars"
              onRangeChange={onRangeChange}
            />
          </WithLang>
        </I18nProvider>
      );
    }
    const rendered = render(<Harness covered={false} />);
    const canvases = rendered.container.querySelectorAll('canvas');
    for (const el of canvases) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
      });
    }
    const dataCanvas = canvases[1]!;
    const overlay = canvases[2]!;
    flush();

    // Snap both ends to short [55_000, 85_000].
    pointer(dataCanvas, 'pointerdown', GUTTER + 55, 2);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 85, 2);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([55_000, 85_000]);
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작', '끝']);

    // Add emphasized cover [50_000, 90_000] in the same revision, keeping short's ID, times and row.
    logs.get(overlay)!.length = 0;
    rendered.rerender(<Harness covered />);
    flush();
    expect(overlayTexts(overlay)).toHaveLength(0);

    // Releasing without moving keeps the chosen times [55_000, 85_000].
    pointer(dataCanvas, 'pointerup', GUTTER + 85, 2);
    expect(onRangeChange).toHaveBeenLastCalledWith([55_000, 85_000]);
  });

  /** One row of 4 px with an ordinary and an emphasized colour; `more` bars go to the row below. */
  function lowRow({ span, bars, more = 0 }: { span: number; bars: readonly (readonly [number, number, 0 | 1])[]; more?: number }) {
    const onRangeChange = vi.fn(), all = bars.length + more;
    const chunkOf = (held: number): TimelineChunk => ({
      key: 'l', from: 0, to: span, carried: 0, barId: i => `bar ${i}`,
      start: Float64Array.from({ length: held + more }, (_, i) => bars[i] && i < held ? bars[i][0] : (i - held) * span * 0.75 / (more + 1)),
      end: Float64Array.from({ length: held + more }, (_, i) => bars[i] && i < held ? bars[i][1] : (i - held + 0.5) * span * 0.75 / (more + 1)),
    });
    let handle!: TimelineView;
    function Harness({ held }: { held: number }) {
      handle = useTimelineView({ initial: { rowHeight: 4 } });
      return <I18nProvider><WithLang lang="ko"><Timeline
        ariaLabel="Snap timeline" height={200} view={handle} rangeSnap="bars" onRangeChange={onRangeChange}
        data={{ revision: 'low', domain: [0, span], chunks: [chunkOf(held)] }}
        rows={{ rows: [{ id: 'r0', label: 'Row 0' }, { id: 'r1', label: 'Row 1' }], placements: new Map([['l', { row: Uint32Array.from({ length: held + more }, (_, i) => i < held ? 0 : 1) }]]) }}
        paint={{ palette: [{ label: 'Norm', colorToken: 'chart-blue', emphasis: false }, { label: 'Emph', colorToken: 'chart-status-critical', emphasis: true }],
          colorOf: new Map([['l', Uint8Array.from({ length: held + more }, (_, i) => bars[i] && i < held ? bars[i][2] : 0)]]) }}
      /></WithLang></I18nProvider>;
    }
    const rendered = render(<Harness held={all - more} />);
    const canvases = rendered.container.querySelectorAll('canvas');
    for (const el of canvases) vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
    });
    const overlay = canvases[2]!;
    return {
      onRangeChange, data: canvases[1]!, overlay, view: () => handle,
      hold: (held: number) => { logs.get(overlay)!.length = 0; rendered.rerender(<Harness held={held} />); flush(); },
      tags: () => overlayTexts(overlay).map(entry => entry[1]),
    };
  }

  it('a start whose place is a column to the last bit goes by the same sum as the painter', () => {
    const { onRangeChange, data, hold, tags } = lowRow({ span: 1078, bars: [[535, 536, 0], [539, 600, 0], [540, 620, 1]] });
    flush();
    for (const covered of [true, false]) {
      hold(covered ? 3 : 2);
      pointer(data, 'pointerdown', GUTTER + 211.95, 2);
      pointer(data, 'pointermove', GUTTER + 100, 2);
      flush();
      expect(onRangeChange.mock.lastCall?.[0]).toContain(539);
      expect(tags()).toEqual(['시작']);
      hold(3);
      expect(tags()).toEqual(['시작']);
      pointer(data, 'pointerup', GUTTER + 100, 2);
    }
  });

  it('a start in the last column of a sampled picture is marked where it attached', () => {
    const { onRangeChange, data, overlay, view, tags } = lowRow({ span: 256_000, more: 41_000, bars: [[210_600, 211_200, 0], [211_600, 250_000, 0]] });
    act(() => { view().set({ time: [0, 220_000] }); }); flush();
    act(() => { view().set({ time: [0, 211_900] }); });
    act(() => { const [first] = [...queue.values()]; queue.clear(); first?.(0); });
    pointer(data, 'pointerdown', GUTTER + 423.55, 2);
    logs.get(overlay)!.length = 0;
    pointer(data, 'pointermove', GUTTER + 300, 2);
    act(() => { const [first] = [...queue.values()]; queue.clear(); first?.(0); });
    expect(onRangeChange.mock.lastCall?.[0]).toContain(211_600);
    expect(tags()).toEqual(['시작']);
    expect((logs.get(overlay) ?? []).some(([name, x]) => name === 'strokeRect' && Number(x) > GUTTER + 415)).toBe(true);
  });

  it.each([
    ['left', [0, 1_000], 0.5], ['right', [423_000, 424_000], 423.5],
  ] as const)('the outline of a one-pixel bar at the %s border is whole inside the plot', (side, [from, to], x) => {
    const { onRangeChange, data, overlay } = lowRow({ span: 424_000, bars: [[from, to, 0]] });
    flush();
    pointer(data, 'pointerdown', GUTTER + x, 2);
    logs.get(overlay)!.length = 0;
    pointer(data, 'pointermove', GUTTER + 200, 2);
    flush();
    expect(onRangeChange).toHaveBeenCalled();
    // A stroke of 2 px reaches 1 px outside its rectangle.
    const outline = (logs.get(overlay) ?? []).find(([name, , , wide]) => name === 'strokeRect' && Number(wide) < 10);
    expect(outline, side).toBeDefined();
    expect(Number(outline![1]) - 1).toBeGreaterThanOrEqual(GUTTER);
    expect(Number(outline![1]) + Number(outline![3]) + 1).toBeLessThanOrEqual(GUTTER + 424);
  });

  it.each([
    // Lost on the standard outline alone, then on the consumer's selection outline alone.
    ['#a00010', ['rgb(20,40,160)', 'rgb(255,255,255)'], ['rgb(16,24,40)']],
    ['#000000', ['rgb(20,40,160)'], ['rgb(16,24,40)', 'rgb(255,255,255)']],
  ] as const)('the snap outline keeps its own token and card line on a %s fill beside a consumer selection outline', (colorHex, snap, selection) => {
    const { dataCanvas, overlay } = renderTimeline({ rangeSnap: 'bars', selectedBarId: 'c', rowPresentation: { selectedOutline: 'text-primary' },
      paint: { ...paint, palette: [{ label: 'Run', colorToken: 'chart-blue', colorHex, emphasis: false }] } });
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 120, 120);
    flush();
    let color: unknown;
    const strokes = (logs.get(overlay) ?? []).flatMap(([op, value]) => {
      if (op === '=strokeStyle') color = value;
      return op === 'strokeRect' ? [color] : [];
    });
    // The range band comes first, and the tag stands between the two outlines.
    expect(strokes).toEqual(['rgb(20,40,160)', ...snap, 'rgb(20,40,160)', ...selection]);
  });

  it('a start painted before its rounded column attaches, and keeps its mark when a cover comes over the rest', () => {
    const onRangeChange = vi.fn();
    const shortChunk: TimelineChunk = {
      key: 'c',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(19_300, 20_600),
      end: Float64Array.of(20_200, 21_400),
      barId: i => (i === 0 ? 'before' : 'short'),
    };
    const coveredChunk: TimelineChunk = {
      key: 'c',
      from: 0,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(19_300, 20_600, 20_800),
      end: Float64Array.of(20_200, 21_400, 24_000),
      barId: i => ['before', 'short', 'cover'][i] ?? '',
    };
    const coverPaint: TimelinePaint = {
      palette: [
        { label: 'Emph', colorToken: 'chart-status-critical', emphasis: true },
        { label: 'Norm', colorToken: 'chart-blue', emphasis: false },
      ],
      colorOf: new Map([['c', Uint8Array.of(1, 1)]]),
    };
    const coveredPaint: TimelinePaint = {
      palette: coverPaint.palette,
      colorOf: new Map([['c', Uint8Array.of(1, 1, 0)]]),
    };
    let handle!: TimelineView;
    function Harness({ covered }: { covered: boolean }) {
      handle = useTimelineView({ initial: { rowHeight: 4 } });
      const chunk = covered ? coveredChunk : shortChunk;
      return (
        <I18nProvider>
          <WithLang lang="ko">
            <Timeline
              ariaLabel="Snap timeline"
              data={{ revision: 'same-rev', domain: [0, 424 * S], chunks: [chunk] }}
              rows={{
                rows: [{ id: 'r0', label: 'Row 0' }],
                placements: new Map([['c', { row: new Uint32Array(chunk.start.length) }]]),
              }}
              paint={covered ? coveredPaint : coverPaint}
              height={200}
              view={handle}
              rangeSnap="bars"
              onRangeChange={onRangeChange}
            />
          </WithLang>
        </I18nProvider>
      );
    }
    const rendered = render(<Harness covered={false} />);
    const canvases = rendered.container.querySelectorAll('canvas');
    for (const el of canvases) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
      });
    }
    const dataCanvas = canvases[1]!;
    const overlay = canvases[2]!;
    flush();

    pointer(dataCanvas, 'pointerdown', GUTTER + 20.55, 2);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 70, 2);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([20_600, 70_000]);
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작']);

    logs.get(overlay)!.length = 0;
    rendered.rerender(<Harness covered />);
    flush();
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작']);
    pointer(dataCanvas, 'pointerup', GUTTER + 70, 2);

    // Also where the cover stood there before the press.
    pointer(dataCanvas, 'pointerdown', GUTTER + 20.55, 2);
    pointer(dataCanvas, 'pointermove', GUTTER + 70, 2);
    expect(onRangeChange).toHaveBeenLastCalledWith([20_600, 70_000]);
    pointer(dataCanvas, 'pointerup', GUTTER + 70, 2);
  });

  it('bar cut by the left plot border attaches only to its visible end edge', () => {
    const onRangeChange = vi.fn();
    const cutChunk: TimelineChunk = {
      key: 'cut',
      from: -10_000,
      to: 424 * S,
      carried: 0,
      start: Float64Array.of(-5_000),
      end: Float64Array.of(6_500),
      barId: () => 'cut',
    };
    let handle!: TimelineView;
    function Harness() {
      handle = useTimelineView({ initial: { time: [0, 424 * S] } });
      return (
        <I18nProvider>
          <WithLang lang="ko">
            <Timeline
              ariaLabel="Snap timeline"
              data={{ revision: 'cut', domain: [-10_000, 424 * S], chunks: [cutChunk] }}
              rows={{ rows: [{ id: 'r0', label: 'Row 0' }], placements: new Map([['cut', { row: Uint32Array.of(0) }]]) }}
              paint={{ palette: [{ label: 'Run', colorToken: 'chart-blue', emphasis: false }], colorOf: new Map([['cut', Uint8Array.of(0)]]) }}
              height={200}
              view={handle}
              rangeSnap="bars"
              onRangeChange={onRangeChange}
            />
          </WithLang>
        </I18nProvider>
      );
    }
    const rendered = render(<Harness />);
    const canvases = rendered.container.querySelectorAll('canvas');
    for (const el of canvases) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
      });
    }
    const dataCanvas = canvases[1]!;
    const overlay = canvases[2]!;
    flush();

    // Press at x = 2 (within 8px of 6_500 end, and 7px from out-of-view -5_000 start) -> attaches to 6_500 end.
    pointer(dataCanvas, 'pointerdown', GUTTER + 2, 10);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 50, 10);
    flush();
    expect(onRangeChange).toHaveBeenLastCalledWith([6_500, 50_000]);
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['끝']);
    pointer(dataCanvas, 'pointerup', GUTTER + 50, 10);
  });

  it('without rangeSnap, a controlled range update during a drag paints the controlled range immediately', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas, overlay, rerender } = renderTimeline({
      range: [10_000, 20_000],
      onRangeChange,
    });

    // Drag [44_000, 216_000] without rangeSnap.
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 216, 10);
    flush();

    // Controlled consumer supplies [60_000, 70_000] in a commit that also renames rows (synchronous updateNow).
    logs.get(overlay)!.length = 0;
    const renamedRows: TimelineRows = {
      rows: [
        { id: 'r0', label: 'Row 0 renamed' },
        { id: 'r1', label: 'Row 1' },
      ],
      placements: baseRows.placements,
    };
    rerender(
      <I18nProvider>
        <WithLang lang="ko">
          <Timeline
            ariaLabel="Snap timeline"
            data={baseData}
            rows={renamedRows}
            paint={paint}
            height={200}
            range={[60_000, 70_000]}
            onRangeChange={onRangeChange}
          />
        </WithLang>
      </I18nProvider>,
    );
    // Before the next RAF, the synchronous redraw must paint the 10px controlled band at x = GUTTER + 60, not the 172px draft.
    const bandRects = (logs.get(overlay) ?? [])
      .filter(entry => entry[0] === 'fillRect' && (entry[4] as number) === 160)
      .map(([, x, , w]) => ({ x: x as number, w: w as number }));
    expect(bandRects).toContainEqual({ x: GUTTER + 60, w: 10 });
    pointer(dataCanvas, 'pointerup', GUTTER + 203, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([44 * S, 203 * S]);
  });

  it('active snap session keeps its translated tags even after rangeSnap is turned off mid-drag', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas, overlay, rerender } = renderTimeline({
      rangeSnap: 'bars',
      onRangeChange,
    });
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작', '끝']);

    // Turn rangeSnap off mid-drag: the active session must still render translated tags on move.
    rerender(
      <I18nProvider>
        <WithLang lang="ko">
          <Timeline
            ariaLabel="Snap timeline"
            data={baseData}
            rows={baseRows}
            paint={paint}
            height={200}
            rangeSnap={undefined}
            onRangeChange={onRangeChange}
          />
        </WithLang>
      </I18nProvider>,
    );
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 152, 10);
    flush();
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['시작', '시작']);
    pointer(dataCanvas, 'pointerup', GUTTER + 152, 10);
  });

  it.each(['bars', undefined] as const)('replacing Timeline.view during a drag with rangeSnap %s clears at once only what the snap drew', rangeSnap => {
    const onRangeChange = vi.fn();
    function Harness({ second }: { second: boolean }) {
      const viewA = useTimelineView();
      const viewB = useTimelineView();
      return (
        <I18nProvider>
          <WithLang lang="ko">
            <Timeline
              ariaLabel="Snap timeline"
              data={baseData}
              rows={baseRows}
              paint={paint}
              height={200}
              view={second ? viewB : viewA}
              rangeSnap={rangeSnap}
              range={[1000, 2000]}
              onRangeChange={onRangeChange}
            />
          </WithLang>
        </I18nProvider>
      );
    }
    const rendered = render(<Harness second={false} />);
    const canvases = rendered.container.querySelectorAll('canvas');
    for (const el of canvases) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, right: 600, bottom: 172, width: 600, height: 172, x: 0, y: 0, toJSON: () => {},
      });
    }
    const dataCanvas = canvases[1]!;
    const overlay = canvases[2]!;
    flush();

    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(rangeSnap ? ['시작', '끝'] : []);

    // Replace Timeline.view mid-drag -> old renderer is destroyed synchronously in useLayoutEffect.
    logs.get(overlay)!.length = 0;
    rendered.rerender(<Harness second />);
    // Immediately at that commit (before RAF), the snap marks must be gone; an ordinary band waits for the next frame, as before.
    const cleared = (logs.get(overlay) ?? []).some(entry => entry[0] === 'clearRect');
    expect(cleared || overlay.hidden).toBe(rangeSnap === 'bars');
    flush();
    expect(overlayTexts(overlay)).toHaveLength(0);
  });
});
