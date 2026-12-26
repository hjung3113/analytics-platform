import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThemeColorToken } from '@ap/ui/theme';
import { LaneTimeline, type TimelineLane } from '../LaneTimeline';
import { recordingContext, type Op } from './laneTimelineLod.helpers';

const logs = new Map<HTMLCanvasElement, Op[]>();
let queue: Map<number, FrameRequestCallback>;
let counter: number;

function flush() {
  act(() => {
    const tasks = [...queue.values()];
    queue.clear();
    tasks.forEach((cb) => cb(0));
  });
}

function makeDenseLane(
  id: string,
  label: string,
  count: number,
  t0 = 0,
  step = 4,
  len = 2,
  opts?: (i: number) => Partial<TimelineLane['segments'][number]>,
): TimelineLane {
  return {
    id,
    label,
    segments: Array.from({ length: count }, (_, i) => ({
      id: `${id}-${i}`,
      start: t0 + i * step,
      end: t0 + i * step + len,
      colorToken: 'chart-series-1' as ThemeColorToken,
      rank: 'run',
      ...opts?.(i),
    })),
  };
}

beforeEach(() => {
  logs.clear();
  counter = 0;
  queue = new Map();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.set(++counter, cb); return counter; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => queue.delete(id));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 1; });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    if (!logs.has(this)) logs.set(this, []);
    return recordingContext(logs.get(this)!) as never;
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 600, bottom: 280, width: 600, height: 280, x: 0, y: 0, toJSON: () => {},
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const dataCanvas = () => screen.getByRole('img') as HTMLCanvasElement;
const overlayCanvas = () => dataCanvas().parentElement!.querySelector<HTMLCanvasElement>('canvas:not([role])')!;

describe('LaneTimeline dense bins and legend (#4560)', () => {
  // Outcome #1 & #22: Existing menu without `legend` and no dense row is identical to today.
  it('draws sparse rows identically with no legend row when legend is omitted and no row is dense', () => {
    const lane: TimelineLane = {
      id: 'a',
      label: 'A',
      segments: [
        { id: 'x', start: 0, end: 40 },
        { id: 'y', start: 50, end: 90 },
      ],
    };
    render(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={[lane]} /></I18nProvider>);
    flush();
    expect(screen.queryByText('묶음: 가장 긴 상태')).not.toBeInTheDocument();
    const fillRects = logs.get(dataCanvas())!.filter((op) => op[0] === 'fillRect');
    expect(fillRects).toHaveLength(2);
  });

  // Outcome #2, #16: Dense row shows bins + legend key; quiet lane keeps legend key sr-only.
  it('shows the dense legend key only while a dense row is drawn, and sr-only in quiet mode', () => {
    // width=600 -> plotWidth=488. span=1000 -> 1 unit ≈ 0.488px. len=2 -> 0.98px (< 4px).
    const dense = makeDenseLane('d', 'Dense', 250, 0, 4, 2);
    const sparse: TimelineLane = {
      id: 's',
      label: 'Sparse',
      segments: [{ id: 'sp-1', start: 0, end: 500, colorToken: 'chart-series-2' }],
    };
    const { rerender } = render(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={[dense, sparse]} /></I18nProvider>);
    flush();
    const key = screen.getByText('묶음: 가장 긴 상태');
    expect(key).toBeInTheDocument();
    expect(key.closest('.sr-only')).toBeNull();

    // Quiet mode: legend key is screen-reader-only.
    rerender(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={[dense, sparse]} quiet /></I18nProvider>);
    flush();
    expect(screen.getByText('묶음: 가장 긴 상태').closest('.sr-only')).not.toBeNull();
  });

  it('keeps the room of the legend key when zooming ends the bins, and drops it with data that has none', () => {
    const lanes = [makeDenseLane('d', 'Dense', 250, 0, 4, 2)];
    const { rerender } = render(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={lanes} /></I18nProvider>);
    flush();
    const key = () => screen.queryByText('묶음: 가장 긴 상태');
    expect(key()).toBeVisible();
    expect(key()).not.toHaveClass('invisible');
    // A bin is 8 px wide: a click on it zooms in far enough to draw the intervals one by one.
    fireEvent.pointerDown(dataCanvas(), { button: 0, clientX: 300, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(dataCanvas(), { button: 0, clientX: 300, clientY: 12, pointerId: 1 });
    flush();
    expect(key()).toHaveClass('invisible');
    expect(key()).toHaveAttribute('aria-hidden', 'true');
    rerender(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={[{ id: 's', label: 'S', segments: [{ id: 'x', start: 0, end: 500 }] }]} /></I18nProvider>);
    flush();
    expect(key()).toBeNull();
  });
  it('writes the range of a bin to the second, also where the axis shows only minutes', () => {
    render(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={[makeDenseLane('d', 'Dense', 250, 0, 4_000, 2_000)]} formatTick={time => new Date(time).toISOString().slice(11, 16)} /></I18nProvider>);
    flush();
    fireEvent.pointerMove(dataCanvas(), { clientX: 300, clientY: 12 });
    flush();
    expect(screen.getByText(/확대하면 하나씩 보임/).textContent).toMatch(/1970-01-01 \d\d:\d\d:\d\d–1970-01-01 \d\d:\d\d:\d\d/);
  });

  // Outcome #10: Neutral segments of the lane are their own state with neutral colour.
  it('treats neutral segments as their own state in dense bins', () => {
    const lane: TimelineLane = {
      id: 'n',
      label: 'Lane N',
      segments: Array.from({ length: 250 }, (_, i) => ({
        id: `n-${i}`,
        start: i * 4,
        end: i * 4 + 2,
        ...(i % 2 === 0 ? { neutral: true, rank: '유휴' } : { colorToken: 'chart-series-1' as ThemeColorToken, rank: '가동' }),
      })),
    };
    render(
      <I18nProvider>
        <LaneTimeline
          ariaLabel="Timeline"
          lanes={[lane]}
          legend={[
            { label: '가동', colorToken: 'chart-series-1' },
            { label: '유휴', colorToken: 'chart-no-data' },
          ]}
        />
      </I18nProvider>,
    );
    flush();
    fireEvent.pointerMove(dataCanvas(), { clientX: 140, clientY: 12 });
    const tip = screen.getByText(/확대하면 하나씩 보임/);
    expect(tip).toHaveTextContent(/가동/);
    expect(tip).toHaveTextContent(/유휴/);
  });

  // Outcome #11: Orphan/open marks are suppressed inside dense rows while legend keys remain.
  it('suppresses orphan/open boundary strokes inside dense rows while keeping their legend keys', () => {
    const lane = makeDenseLane('b', 'Boundary', 250, 0, 4, 2, (i) =>
      i === 5 ? { startBoundary: 'orphan' } : i === 10 ? { endBoundary: 'open' } : {},
    );
    render(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={[lane]} /></I18nProvider>);
    flush();
    expect(screen.getByText('시작 미확인')).toBeInTheDocument();
    expect(screen.getByText('종료 미확인')).toBeInTheDocument();
    // No open-end dashed stroke ([2, 2]) on data canvas.
    expect(logs.get(dataCanvas())!.some((op) => op[0] === 'setLineDash' && JSON.stringify(op[1]) === '[2,2]')).toBe(false);
  });

  // Outcome #12: Selected interval, overlays, and range brush band still draw on overlay canvas above bins.
  it('draws selection outline and overlays above dense bins on the overlay canvas', () => {
    const lane = makeDenseLane('o', 'Overlay', 250, 0, 4, 2);
    const overlays = [{ kind: 'instant' as const, id: 'ov-1', time: 500, label: 'Mark' }];
    render(
      <I18nProvider>
        <LaneTimeline ariaLabel="Timeline" lanes={[lane]} selectedId="o-10" overlays={overlays} rangeBrush={{ defaultValue: [100, 300] }} />
      </I18nProvider>,
    );
    flush();
    // Overlay canvas has range band + selection outline (strokeRect) + instant line (moveTo/lineTo).
    const ovOps = logs.get(overlayCanvas())!;
    expect(ovOps.filter((op) => op[0] === 'strokeRect').length).toBeGreaterThanOrEqual(2);
    expect(ovOps.some((op) => op[0] === 'moveTo')).toBe(true);
  });

  // Outcome #13 & #14: Click on a bin zooms to bin without selecting; existing selection stays; brush mode ignores click.
  it('clicks a bin to zoom without changing selection, and ignores bin click when rangeBrush mode is on', () => {
    const onSelectedChange = vi.fn();
    const lane = makeDenseLane('c', 'ClickLane', 250, 0, 4, 2);
    render(
      <I18nProvider>
        <LaneTimeline ariaLabel="Timeline" lanes={[lane]} selectedId="c-0" onSelectedChange={onSelectedChange} rangeBrush={{}} />
      </I18nProvider>,
    );
    flush();
    // Hover shows bin tooltip in ko.
    fireEvent.pointerMove(dataCanvas(), { clientX: 140, clientY: 12 });
    expect(screen.getByText(/확대하면 하나씩 보임/)).toBeInTheDocument();

    // With range-selection toggle on: click does nothing.
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    fireEvent.pointerDown(dataCanvas(), { button: 0, clientX: 140, clientY: 12, pointerId: 1 });
    fireEvent.pointerUp(dataCanvas(), { button: 0, clientX: 140, clientY: 12, pointerId: 1 });
    flush();
    expect(screen.getByText('묶음: 가장 긴 상태')).toBeInTheDocument();
    expect(onSelectedChange).not.toHaveBeenCalled();

    // Turn off range-selection toggle: click zooms to the single 8px bin (now zoomed in -> no longer dense!).
    fireEvent.click(screen.getByRole('button', { name: '구간 선택' }));
    fireEvent.pointerDown(dataCanvas(), { button: 0, clientX: 140, clientY: 12, pointerId: 2 });
    fireEvent.pointerUp(dataCanvas(), { button: 0, clientX: 140, clientY: 12, pointerId: 2 });
    flush();
    expect(onSelectedChange).not.toHaveBeenCalled();
    expect(screen.getByText('묶음: 가장 긴 상태')).toHaveClass('invisible');
  });

  // Outcome #20: No `legend`, one colour carries 2 or 3+ `formatState` names -> grouped under one share with all names.
  it('groups intervals of the same colour under one share and joins multiple formatState names when legend is omitted', () => {
    const names = ['공정A', '공정B', '공정C'];
    const lane = makeDenseLane('m', 'Multi', 250, 0, 4, 2, (i) => ({
      colorToken: 'chart-series-1',
      rank: names[i % 3],
    }));
    render(
      <I18nProvider>
        <LaneTimeline ariaLabel="Timeline" lanes={[lane]} formatState={(seg) => seg.rank ?? ''} />
      </I18nProvider>,
    );
    flush();
    fireEvent.pointerMove(dataCanvas(), { clientX: 140, clientY: 12 });
    expect(screen.getByText(/공정A, 공정B 외 1/)).toBeInTheDocument();
  });

  // Outcome #21: `legend` given (with invalid & repeated tokens filtered), undeclared colours count, can win, and appear after declared ones; legend row shows only declared.
  it('renders declared legend entries (filtering invalid/duplicate tokens) while counting and naming undeclared colours after declared ones', () => {
    const lane = makeDenseLane('u', 'Undeclared', 250, 0, 4, 2, (i) =>
      i % 4 === 0
        ? { colorToken: 'chart-series-1', rank: 'r1' }
        : { colorToken: 'chart-series-3', rank: '미선언' },
    );
    render(
      <I18nProvider>
        <LaneTimeline
          ariaLabel="Timeline"
          lanes={[lane]}
          legend={[
            { label: '공정', colorToken: 'chart-series-1' },
            { label: '중복공정', colorToken: 'chart-series-1' },
            { label: '잘못된색', colorToken: 'not-a-token' as ThemeColorToken },
          ]}
        />
      </I18nProvider>,
    );
    flush();
    // Legend row shows only the first valid declared entry.
    expect(screen.getByText('공정')).toBeInTheDocument();
    expect(screen.queryByText('중복공정')).not.toBeInTheDocument();
    expect(screen.queryByText('잘못된색')).not.toBeInTheDocument();
    expect(screen.queryByText('미선언')).not.toBeInTheDocument();

    // Hover shows declared '공정' BEFORE undeclared '미선언'.
    fireEvent.pointerMove(dataCanvas(), { clientX: 140, clientY: 12 });
    const tip = screen.getByText(/확대하면 하나씩 보임/).textContent ?? '';
    expect(tip).toContain('공정');
    expect(tip).toContain('미선언');
    expect(tip.indexOf('공정')).toBeLessThan(tip.indexOf('미선언'));
  });

  // Outcome #17: Image copy captures the same data canvas (bins) as on screen.
  it('captures the painted dense bins canvas on image copy', async () => {
    const lane = makeDenseLane('img', 'ImgLane', 250, 0, 4, 2);
    render(
      <I18nProvider>
        <LaneTimeline ariaLabel="Timeline" lanes={[lane]} imageCopy exportActions={{ exportAllowed: true }} />
      </I18nProvider>,
    );
    flush();
    const plotCanvas = dataCanvas();
    // Bins were painted onto the data canvas.
    expect(logs.get(plotCanvas)!.some((op) => op[0] === 'fillRect')).toBe(true);
    const drawImage = vi.fn();
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = realCreate(tag);
      if (tag === 'canvas') {
        Object.assign(el, {
          toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob(['png'], { type: 'image/png' })),
          getContext: () => ({ fillStyle: '', fillRect: vi.fn(), drawImage, save: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillText: vi.fn(), restore: vi.fn() }),
        });
      }
      return el;
    }) as typeof document.createElement);
    // Open export menu and trigger image copy.
    fireEvent.click(screen.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '이미지 복사' }));
    await act(async () => { await Promise.resolve(); });
    expect(drawImage).toHaveBeenCalledWith(plotCanvas, 0, expect.any(Number));
  });

  // Outcome #19: Dark theme / theme change resolves tokens again and redraws dense bins.
  it('re-resolves colour tokens and redraws dense bins on theme change', async () => {
    const lane = makeDenseLane('th', 'ThemeLane', 250, 0, 4, 2);
    render(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={[lane]} /></I18nProvider>);
    flush();
    const beforeCount = logs.get(dataCanvas())!.filter((op) => op[0] === 'fillRect').length;
    expect(beforeCount).toBeGreaterThan(0);
    await act(async () => {
      document.documentElement.setAttribute('data-theme', 'violet');
      await Promise.resolve();
    });
    flush();
    const afterCount = logs.get(dataCanvas())!.filter((op) => op[0] === 'fillRect').length;
    expect(afterCount).toBeGreaterThan(beforeCount);
    document.documentElement.removeAttribute('data-theme');
  });

  it('paints the legend swatches in the colour of the token, also after a theme change', async () => {
    const root = document.documentElement;
    const fills = () => [
      screen.getByText('공정').querySelector<HTMLElement>('[data-legend-sample]')?.style.backgroundColor.replace(/ /g, ''),
      screen.getByText('묶음: 가장 긴 상태').querySelectorAll('rect')[1]?.getAttribute('fill'),
    ];
    try {
      root.style.setProperty('--chart-series-1', '10 20 30');
      render(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={[makeDenseLane('sw', 'Swatch', 250)]} legend={[{ label: '공정', colorToken: 'chart-series-1' }]} /></I18nProvider>);
      flush();
      expect(fills()).toEqual(['rgb(10,20,30)', 'rgb(10,20,30)']);
      await act(async () => { root.style.setProperty('--chart-series-1', '90 0 0'); root.setAttribute('data-theme', 'violet'); await Promise.resolve(); });
      expect(fills()).toEqual(['rgb(90,0,0)', 'rgb(90,0,0)']);
    } finally {
      root.style.removeProperty('--chart-series-1');
      root.removeAttribute('data-theme');
    }
  });

  // Outcome #18: Table view still lists every individual interval unchanged.
  it('keeps table view listing every individual interval unchanged when dense', () => {
    const lane = makeDenseLane('t', 'TableLane', 250, 0, 4, 2);
    render(<I18nProvider><LaneTimeline ariaLabel="Timeline" lanes={[lane]} /></I18nProvider>);
    flush();
    fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
    // IntervalTable shows all 250 intervals paged by 20 -> 13 pages, 20 rows on page 1.
    const table = screen.getByRole('table');
    expect(table).toBeInTheDocument();
    expect(screen.getByText(/1\/13/)).toBeInTheDocument();
    expect(table.querySelectorAll('tbody tr')).toHaveLength(20);
  });
});
