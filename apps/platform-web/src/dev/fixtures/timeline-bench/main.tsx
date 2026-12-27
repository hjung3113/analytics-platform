/* eslint-disable @typescript-eslint/no-non-null-assertion -- Every index is inside its column array by construction; a check per bar would be measured as part of the frame. */
/**
 * A 344-row timeline and three panels in the real DeclaredWorkspace (#4934 stage 0). Address: `hours`, `timeline=current|new`,
 * `panels=interval` (they read a chosen interval) or `view` (they read what the timeline shows, like the prototype did).
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { getInstanceByDom } from 'chart-engine';
import { House } from 'lucide-react';
import { AnalysisChart, column, declaredWorkspace, DeclaredWorkspace, LaneTimeline, PlatformDataTable, split, tabs, type PlatformColumn, type TimelineLane } from '@ap/components';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
// eslint-disable-next-line no-restricted-imports -- The standalone browser fixture uses the Kernel's public test adapter.
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { makeBars, MOTIONS } from './data.ts';
import { byRow, GUTTER, strip2d, type View } from './paint.ts';
import './style.css';

const query = new URLSearchParams(location.search), HOURS = Number(query.get('hours') ?? 24), MINUTE = 60_000, ALL = HOURS * 60 * MINUTE;
const bars = makeBars(HOURS), text = (ko: string) => ({ ko, en: ko });
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })], groups: [{ id: groupId('overview'), label: text('개요'), icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: text('홈'), description: text(''), path: location.pathname, icon: House, permission: 'platform:view', requiresScope: false,
    context: noContext, query: { mode: 'live' }, pageType: 'analysis', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'bench-user' } }), adapter = testAdapter({ session: () => session });

/** `id` tells one choice from the next: each panel carries the id of the interval it shows. */
type Interval = { id: number; range: [number, number] };
let interval: Interval = { id: 1, range: [ALL * 0.4, ALL * 0.4 + 20 * MINUTE] };
const heard = new Set<() => void>();
const choose = (range: [number, number]) => { interval = { id: interval.id + 1, range }; heard.forEach(f => f()); };
const useInterval = () => useSyncExternalStore(f => { heard.add(f); return () => heard.delete(f); }, () => interval);
const within = ([a, b]: [number, number]) => { const out: number[] = []; for (let i = 0; i < bars.count && bars.start[i]! < b; i++) if (bars.end[i]! > a) out.push(i); return out; };
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);

type Item = { id: string; name: string; start: string; sec: number };
const columns: PlatformColumn<Item>[] = [{ id: 'name', header: '행', size: 200 }, { id: 'start', header: '시작', size: 90 }, { id: 'sec', header: '시간 (초)', align: 'right', size: 90 }];
function List() {
  const { id, range } = useInterval();
  const rows = useMemo(() => within(range).map(i => ({ id: String(i), name: bars.rows[bars.row[i]!]!.id, start: clock(bars.start[i]!), sec: (bars.end[i]! - bars.start[i]!) / 1000 })), [range]);
  return <div data-shows={id}><PlatformDataTable<Item> title="구간 안" ariaLabel="구간 안" columns={columns} getRowId={r => r.id} rows={rows} preferenceKey="bench-list" pageSize={100} height={260} /></div>;
}
/** The scatter is a canvas: the id is in the name of its axis, so what it draws tells which interval it is. */
const axisName = (id: number) => `시작 ${id}`;
function Scatter() {
  const { id, range } = useInterval();
  const points = useMemo(() => within(range).filter(i => MOTIONS[bars.motion[i]!] === 'Purge').map(i => ({ id: String(i), x: bars.start[i]! / MINUTE, y: (bars.end[i]! - bars.start[i]!) / 1000, group: 'purge' })), [range]);
  return <AnalysisChart chartId="bench-scatter" title="Purge 시간" unit="초" height={260} trust={null} spec={{ kind: 'scatter', points, xUnit: '분', xLabel: axisName(id), yLabel: '시간', density: 'quiet' }} />;
}
type Sum = { id: string; n: number; sec: number };
const sums: PlatformColumn<Sum>[] = [{ id: 'id', header: '행', size: 200 }, { id: 'n', header: '횟수', align: 'right', size: 80 }, { id: 'sec', header: '합계 (초)', align: 'right', size: 100 }];
const sumsIn = (range: [number, number]): Sum[] => {
  const by = bars.rows.map(r => ({ id: r.id, n: 0, sec: 0 }));
  for (const i of within(range)) { const s = by[bars.row[i]!]!; s.n++; s.sec += (Math.min(bars.end[i]!, range[1]) - Math.max(bars.start[i]!, range[0])) / 1000; }
  return by.map(s => ({ ...s, sec: Math.round(s.sec * 10) / 10 }));
};
function Compare() {
  const { id, range } = useInterval(), rows = useMemo(() => sumsIn(range), [range]);
  return <div data-shows={id}><PlatformDataTable<Sum> title="행별 합계" ariaLabel="행별 합계" columns={sums} getRowId={r => r.id} rows={rows} preferenceKey="bench-sum" pageSize={400} height={260} /></div>;
}

const followsView = query.get('panels') === 'view';
let settle = 0;
const shown = (view: [number, number]) => { if (!followsView) return; clearTimeout(settle); settle = window.setTimeout(() => choose(view), 150); };

/** The planned shape in its smallest form: a canvas that a wheel redraws without React. Names of the visible rows only. */
let shownView = (): View => ({ a: 0, b: ALL, scroll: 0, rowHeight: 24 });
function NewTimeline() {
  const box = useRef<HTMLDivElement>(null), names = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = box.current!, canvas = host.querySelector('canvas')!, painter = strip2d(canvas, byRow(bars));
    const view: View = { a: 0, b: ALL, scroll: 0, rowHeight: 24 }, labels: HTMLDivElement[] = [];
    shownView = () => ({ ...view });
    let raf = 0, H = 0, W = 0;
    const paint = () => {
      raf = 0; painter.draw(view);
      const first = Math.floor(view.scroll / view.rowHeight), count = Math.ceil(H / view.rowHeight) + 1;
      while (labels.length < count) { const label = document.createElement('div'); label.dataset.name = ""; label.style.width = `${GUTTER}px`; names.current!.append(label); labels.push(label); }
      labels.forEach((label, i) => { const row = bars.rows[first + i], name = i < count && row ? row.id : ''; if (label.textContent !== name) label.textContent = name; label.style.transform = `translateY(${(first + i) * view.rowHeight - view.scroll}px)`; });
    };
    const ask = () => { raf ||= requestAnimationFrame(paint); };
    const size = new ResizeObserver(() => { W = host.clientWidth; H = host.clientHeight; painter.resize(W, H, devicePixelRatio); canvas.style.width = `${W}px`; canvas.style.height = `${H}px`; paint(); });
    size.observe(host);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const span = view.b - view.a, x = Math.max(0, event.clientX - host.getBoundingClientRect().left - GUTTER) / (W - GUTTER);
      if (event.ctrlKey) {
        const next = Math.min(ALL, Math.max(MINUTE, span * 1.0015 ** event.deltaY)), at = view.a + x * span;
        view.a = Math.max(0, Math.min(ALL - next, at - x * next)); view.b = view.a + next; shown([view.a, view.b]);
      } else if (event.deltaX || event.shiftKey) { const by = (event.deltaX || event.deltaY) / (W - GUTTER) * span; view.a = Math.max(0, Math.min(ALL - span, view.a + by)); view.b = view.a + span; shown([view.a, view.b]); }
      else view.scroll = Math.max(0, Math.min(bars.rows.length * view.rowHeight - H, view.scroll + event.deltaY));
      ask();
    };
    host.addEventListener('wheel', wheel, { passive: false });
    return () => { size.disconnect(); host.removeEventListener('wheel', wheel); cancelAnimationFrame(raf); };
  }, []);
  return <div ref={box} data-timeline="new"><canvas /><div ref={names} /></div>;
}
const TOKENS = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4', 'chart-series-5'] as const;
function CurrentTimeline() {
  const lanes = useMemo<TimelineLane[]>(() => {
    const out: TimelineLane[] = bars.rows.map(r => ({ id: r.id, label: r.id, segments: [] }));
    for (let i = 0; i < bars.count; i++) out[bars.row[i]!]!.segments.push({ id: String(i), start: bars.start[i]!, end: bars.end[i]!, colorToken: TOKENS[bars.motion[i]! % 5]! });
    return out;
  }, []);
  return <div data-timeline><LaneTimeline lanes={lanes} ariaLabel="시간선" height={420} quiet /></div>;
}

const panel = (title: string, render: () => React.ReactNode) => ({ title: text(title), render });
const WORKSPACE = declaredWorkspace({
  key: 'timeline-bench', label: text('시간선'), primary: 'timeline',
  roles: {
    timeline: panel('시간선', () => query.get('timeline') === 'current' ? <CurrentTimeline /> : <NewTimeline />),
    list: panel('구간 안', () => <div data-panel="list"><List /></div>), scatter: panel('산점도', () => <div data-panel="scatter"><Scatter /></div>), compare: panel('행별 합계', () => <div data-panel="compare"><Compare /></div>),
  },
  layout: column([60, tabs('timeline')], [40, split([34, tabs('list')], [33, tabs('scatter')], [33, tabs('compare')])]),
});
function Screen() {
  return <main data-bench-screen><DeclaredWorkspace {...WORKSPACE} /></main>;
}
createRoot(document.getElementById('root')!).render(<I18nProvider><PlatformProvider equipmentAxes={[]} adapter={adapter} registry={registry}><Screen /></PlatformProvider></I18nProvider>);

const nextFrame = () => new Promise<number>(resolve => requestAnimationFrame(() => resolve(performance.now())));
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const round = (v: number) => Math.round(v * 10) / 10;
const spread = (values: number[]) => { const s = [...values].sort((a, b) => a - b); return { p50: round(s[Math.floor(s.length * 0.5)]!), p95: round(s[Math.floor(s.length * 0.95)]!), max: round(s.at(-1)!) }; };

/** One wheel step per frame on the timeline, the way a hand turns the wheel; then a pause, as a hand stops. */
async function wheel(move: 'zoom' | 'pan' | 'scroll', frames = 90) {
  const own = document.querySelector<HTMLElement>('[data-timeline] [data-lane-scroll]');
  const target = own?.querySelector('canvas') ?? document.querySelector<HTMLElement>('[data-timeline] canvas')!, at = target.getBoundingClientRect();
  const turnWheel = (deltaX: number, deltaY: number, ctrlKey = false) => target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: at.left + 700, clientY: at.top + 150, ctrlKey, deltaX, deltaY }));
  // The whole period has nowhere to slide to: a pan starts at an eighth of it.
  const near = Math.log(8) / Math.log(1.0015);
  if (move === 'pan') { turnWheel(0, -near, true); await nextFrame(); await nextFrame(); await pause(400); }
  const gaps: number[] = [], long: number[] = [], places = new Set<string>(), watch = new PerformanceObserver(list => { for (const e of list.getEntries()) long.push(e.duration); });
  watch.observe({ type: 'longtask' });
  let last = await nextFrame();
  for (let i = 0; i < frames + 60; i++) {
    const turn = i < frames / 2 ? -1 : 1;
    // Today's timeline scrolls natively, which a scripted wheel does not start.
    if (own && move === 'scroll') own.scrollTop -= i < frames ? turn * 120 : 0;
    else if (i < frames) turnWheel(move === 'pan' ? -turn * 60 : 0, move === 'pan' ? 0 : turn * (move === 'zoom' ? 60 : -120), move === 'zoom');
    const now = await nextFrame(); gaps.push(now - last); last = now;
    if (i < frames && !own) { const v = shownView(); places.add(`${v.a} ${v.b} ${v.scroll}`); }
    if (i >= frames) await pause(5);
  }
  watch.disconnect();
  if (move === 'pan') turnWheel(0, near * 2, true);
  // Panels that follow the view still have the last turn to show, which must not run into the next measurement.
  if (followsView) { await pause(200); await panelsShow(expected(interval), performance.now(), { late: true }); }
  if (!own && places.size < frames / 3) throw new Error(`${move} showed only ${places.size} different views in ${frames} frames`);
  return { ...spread(gaps.slice(1, frames)), max: round(Math.max(...gaps)), longTasks: long.length, longest: round(Math.max(0, ...long)) };
}
/** Moves the chosen interval in small steps, one per frame, as a drag of its edge does: the time between frames, not until a panel has caught up. */
async function drag(frames = 40) {
  const gaps: number[] = [], [a, b] = interval.range; let last = await nextFrame();
  for (let i = 0; i < frames; i++) { choose([a + i * 5000, b + i * 5000]); const now = await nextFrame(); gaps.push(now - last); last = now; }
  return spread(gaps);
}
// What the scatter last drew: the names on its axis, and when it had nothing left to draw. From 3,000 points on, the engine makes them in parts
// over many frames after the axis, and its painter may take several frames for one part. The engine tells `rendered` after every part, and right
// after it `finished` when no part, animation or later draw is left. A pause in drawing says neither: a late frame would pass for the end.
const canvasProto = CanvasRenderingContext2D.prototype, { fillText } = canvasProto, scatterNames = new Set<string>();
let engine: ReturnType<typeof getInstanceByDom>, made = false, painted = false, scatterAt = 0;
canvasProto.fillText = function (value, ...place) {
  fillText.call(this, value, ...place);
  const dom = this.canvas.isConnected ? this.canvas.closest<HTMLElement>('[data-panel="scatter"] [_echarts_instance_]') : null;
  if (!dom) return;
  scatterNames.add(value);
  const now = getInstanceByDom(dom);
  if (!now || now === engine) return;
  // A chart that was made anew has another engine. This is inside its first draw, before it tells anything.
  engine = now; made = painted = false;
  now.on('rendered', () => { made = false; });
  now.on('finished', () => { made = true; scatterAt = performance.now(); });
  const { painter } = now.getZr(), draw = painter._doPaintList;
  painter._doPaintList = function (...list) { painted = draw.apply(this, list); scatterAt = performance.now(); return painted; };
  // Nobody heard whether the draw this is in the middle of was whole, so ask for one more. The painter forgets a request made during a draw.
  queueMicrotask(() => now.getZr().refresh());
};
const cells = (panel: string, id: number, row: string) => [...document.querySelectorAll<HTMLElement>(`[data-panel="${panel}"] [data-shows="${id}"] [data-row-id]`)].filter(found => found.dataset.rowId === row).flatMap(found => [...found.children].map(cell => cell.textContent?.trim().replaceAll(',', '')));
/** What the panels must show for an interval: its first bar and the first row's sum. Costs a pass over the bars, so it is made before a clock starts. */
const expected = ({ id, range }: Interval) => { const sum = sumsIn(range)[0]!; return { id, first: String(within(range)[0]), row: sum.id, sum: String(sum.sec) }; };
/** Resolves with the time at which both tables and the scatter show the interval, the scatter with its last point. `late`: they may have shown it before `since`. */
async function panelsShow(want: ReturnType<typeof expected>, since: number, { late = false, limit = 120_000 } = {}) {
  let tables = 0;
  const name = `${axisName(want.id)} (분)`;
  for (;;) {
    const now = await nextFrame(), scatter = scatterNames.has(name) && made && painted ? scatterAt : undefined;
    tables ||= cells('list', want.id, want.first).length && cells('compare', want.id, want.row).includes(want.sum) ? now : 0;
    if (tables && scatter !== undefined && (late || scatter >= since)) return Math.max(tables, scatter);
    if (now - since > limit) throw new Error(`the panels did not show the interval in ${limit} ms: tables ${tables > 0}, scatter drew ${[...scatterNames].join(' | ')}`);
  }
}
/** Chooses another interval once, as letting go of its edge does, and waits until all three panels show it. */
async function release(times = 10) {
  const took: number[] = [], [a, b] = interval.range;
  for (let i = 1; i <= times; i++) {
    const next: [number, number] = [a + i * 7 * MINUTE % (ALL / 3), b + i * 7 * MINUTE % (ALL / 3)], want = expected({ id: interval.id + 1, range: next });
    await pause(100);
    const start = performance.now(); choose(next); took.push(await panelsShow(want, start) - start);
  }
  return spread(took);
}
/** From the start of the document until the timeline and the first interval's panels are on screen. The bars are made in between. */
const opened = () => panelsShow(expected(interval), 0).then(Math.round);
Object.assign(window, { bench: { wheel, drag, release, opened } });
