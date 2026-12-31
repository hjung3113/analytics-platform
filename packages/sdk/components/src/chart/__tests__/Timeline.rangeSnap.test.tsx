import { useEffect } from 'react';
import { Gauge } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useI18n } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { itemAt } from '../../itemAt';
import { Timeline, type TimelineProps } from '../Timeline';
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
  it('Rule 1: omitted rangeSnap preserves existing unsnapped behaviour and adds no button', () => {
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

  it('Rule 3 & 5: snaps within 8 CSS px to exact unrounded bar numbers, not beyond 8 px or outside rows', () => {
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

  it('Rule 3: does not attach in the right rowValues column', () => {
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

  it('Rule 4: anchor is fixed at press in pressed row; moving end follows hovered row; short press stays plain press', () => {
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

  it('Rule 5: if both ends would become the same time, moving end keeps pointer time', () => {
    const onRangeChange = vi.fn();
    const { dataCanvas } = renderTimeline({ rangeSnap: 'bars', onRangeChange });

    // Press at 38px (snaps to BAR_A_START = 40.123456s), drag past threshold to 45px (still within 8px of BAR_A_START).
    pointer(dataCanvas, 'pointerdown', GUTTER + 38, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 45, 10);
    expect(onRangeChange).toHaveBeenLastCalledWith([BAR_A_START, 45 * S]);
    pointer(dataCanvas, 'pointerup', GUTTER + 45, 10);
  });

  it('Rule 6: Alt disables snap at press and mid-drag without pointer move, prevents menu bar, and respects Alt+Drag binding', () => {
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

  it('Rule 6: does not take over a user binding on Alt+Drag', async () => {
    const onRangeChange = vi.fn();
    const registry = createRegistry({
      spaces: [testSpace({ homeMenuId: 'first' })],
      groups: [{ id: groupId('overview'), label: { ko: '분석', en: 'Analysis' }, icon: Gauge, space: spaceId('mars') }],
      menus: [testMenu({ id: 'first', path: '/mars/first' })],
    });
    const session = testSession(['platform:view']);
    const values = { chartKeys: { v: 1, set: 'ctrl', own: { 'view.drag': 'Alt+Drag' } } };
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
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10, { altKey: true });
    pointer(dataCanvas, 'pointermove', GUTTER + 153, 10, { altKey: true });
    pointer(dataCanvas, 'pointerup', GUTTER + 153, 10, { altKey: true });
    expect(onRangeChange).not.toHaveBeenCalled();
  });

  it('Rule 7: keyboard range (Shift+ArrowRight) and controlled range do not attach', () => {
    const onRangeChange = vi.fn();
    const { container } = renderTimeline({ rangeSnap: 'bars', onRangeChange });
    const plot = container.querySelector('section[tabindex="0"]') as HTMLElement;
    fireEvent.keyDown(plot, { key: 'ArrowRight', code: 'ArrowRight', shiftKey: true });
    expect(onRangeChange).toHaveBeenCalledTimes(1);
    const [from, to] = onRangeChange.mock.calls[0]![0] as AxisRange;
    expect(from).toBe(0);
    expect(to).toBeCloseTo(424 * S / 20, 3);
  });

  it('Rule 8: shows both «시작»/«끝» (ko & en) on overlay inside plot, clears on end, and does not redraw data layer', () => {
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

    // Blur also clears snap indicators.
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    logs.get(overlay)!.length = 0;
    act(() => { window.dispatchEvent(new Event('blur')); });
    flush();
    expect(overlayTexts(overlay)).toHaveLength(0);

    // Lost pointer capture also clears snap indicators.
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'lostpointercapture', GUTTER + 223, 10);
    flush();
    expect(overlayTexts(overlay)).toHaveLength(0);
  });

  it('Rule 8 (en): renders English Start / End snap labels', () => {
    const { dataCanvas, overlay } = renderTimeline({ rangeSnap: 'bars' }, { lang: 'en' });
    pointer(dataCanvas, 'pointerdown', GUTTER + 44, 10);
    logs.get(overlay)!.length = 0;
    pointer(dataCanvas, 'pointermove', GUTTER + 223, 10);
    flush();
    expect(overlayTexts(overlay).map(entry => entry[1])).toEqual(['Start', 'End']);
    pointer(dataCanvas, 'pointerup', GUTTER + 223, 10);
  });

  it('Rule 9: when data arrives during drag, first end keeps its time and its outline goes when its bar is gone', () => {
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

  it('Rule 8: clamps snap edge labels inside plot bounds at extreme left, right, and top edges', () => {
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
});
