/* eslint-disable @typescript-eslint/no-non-null-assertion -- Every index is inside its column array by construction; a check per bar would be measured as part of the frame. */
/**
 * A 344-row timeline and three panels in the real DeclaredWorkspace (#4934 stage 0). Address: `hours`, `timeline=current|new`,
 * `panels=interval` (they read a chosen interval) or `view` (they read what the timeline shows, like the prototype did).
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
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

let interval: [number, number] = [ALL * 0.4, ALL * 0.4 + 20 * MINUTE];
const heard = new Set<() => void>();
const choose = (next: [number, number]) => { interval = next; heard.forEach(f => f()); };
const useInterval = () => useSyncExternalStore(f => { heard.add(f); return () => heard.delete(f); }, () => interval);
const within = ([a, b]: [number, number]) => { const out: number[] = []; for (let i = 0; i < bars.count && bars.start[i]! < b; i++) if (bars.end[i]! > a) out.push(i); return out; };
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);

type Item = { id: string; name: string; start: string; sec: number };
const columns: PlatformColumn<Item>[] = [{ id: 'name', header: '행', size: 200 }, { id: 'start', header: '시작', size: 90 }, { id: 'sec', header: '시간 (초)', align: 'right', size: 90 }];
function List() {
  const range = useInterval();
  const rows = useMemo(() => within(range).map(i => ({ id: String(i), name: bars.rows[bars.row[i]!]!.id, start: clock(bars.start[i]!), sec: (bars.end[i]! - bars.start[i]!) / 1000 })), [range]);
  return <PlatformDataTable<Item> title="구간 안" ariaLabel="구간 안" columns={columns} getRowId={r => r.id} rows={rows} preferenceKey="bench-list" pageSize={100} height={260} />;
}
function Scatter() {
  const range = useInterval();
  const points = useMemo(() => within(range).filter(i => MOTIONS[bars.motion[i]!] === 'Purge').map(i => ({ id: String(i), x: bars.start[i]! / MINUTE, y: (bars.end[i]! - bars.start[i]!) / 1000, group: 'purge' })), [range]);
  return <AnalysisChart chartId="bench-scatter" title="Purge 시간" unit="초" height={260} trust={null} spec={{ kind: 'scatter', points, xUnit: '분', xLabel: '시작', yLabel: '시간', density: 'quiet' }} />;
}
type Sum = { id: string; n: number; sec: number };
const sums: PlatformColumn<Sum>[] = [{ id: 'id', header: '행', size: 200 }, { id: 'n', header: '횟수', align: 'right', size: 80 }, { id: 'sec', header: '합계 (초)', align: 'right', size: 100 }];
function Compare() {
  const range = useInterval();
  const rows = useMemo(() => {
    const by = bars.rows.map(r => ({ id: r.id, n: 0, sec: 0 }));
    for (const i of within(range)) { const s = by[bars.row[i]!]!; s.n++; s.sec += (Math.min(bars.end[i]!, range[1]) - Math.max(bars.start[i]!, range[0])) / 1000; }
    return by.map(s => ({ ...s, sec: Math.round(s.sec * 10) / 10 }));
  }, [range]);
  return <PlatformDataTable<Sum> title="행별 합계" ariaLabel="행별 합계" columns={sums} getRowId={r => r.id} rows={rows} preferenceKey="bench-sum" pageSize={400} height={260} />;
}

const followsView = query.get('panels') === 'view';
let settle = 0;
const shown = (view: [number, number]) => { if (!followsView) return; clearTimeout(settle); settle = window.setTimeout(() => choose(view), 150); };

/** The planned shape in its smallest form: a canvas that a wheel redraws without React. Names of the visible rows only. */
function NewTimeline() {
  const box = useRef<HTMLDivElement>(null), names = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = box.current!, canvas = host.querySelector('canvas')!, painter = strip2d(canvas, byRow(bars));
    const view: View = { a: 0, b: ALL, scroll: 0, rowHeight: 24 }, labels: HTMLDivElement[] = [];
    let raf = 0, H = 0, W = 0;
    const paint = () => {
      raf = 0; painter.draw(view);
      const first = Math.floor(view.scroll / view.rowHeight), count = Math.ceil(H / view.rowHeight) + 1;
      while (labels.length < count) { const label = document.createElement('div'); label.className = 'absolute left-0 truncate px-2 text-xs text-text-primary'; label.style.width = `${GUTTER}px`; names.current!.append(label); labels.push(label); }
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
  return <div ref={box} data-timeline className="relative h-[420px] overflow-hidden"><canvas className="block" /><div ref={names} className="absolute inset-0 overflow-hidden" /></div>;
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
    list: panel('구간 안', () => <List />), scatter: panel('산점도', () => <Scatter />), compare: panel('행별 합계', () => <Compare />),
  },
  layout: column([60, tabs('timeline')], [40, split([34, tabs('list')], [33, tabs('scatter')], [33, tabs('compare')])]),
});
function Screen() {
  return <main className="flex h-dvh flex-col p-4"><DeclaredWorkspace {...WORKSPACE} /></main>;
}
createRoot(document.getElementById('root')!).render(<I18nProvider><PlatformProvider equipmentAxes={[]} adapter={adapter} registry={registry}><Screen /></PlatformProvider></I18nProvider>);

/** One wheel step per frame on the timeline, the way a hand turns the wheel; then a pause, as a hand stops. */
async function wheel(move: 'zoom' | 'pan' | 'scroll', frames = 90) {
  const own = document.querySelector<HTMLElement>('[data-timeline] [data-lane-scroll]');
  const target = own?.querySelector('canvas') ?? document.querySelector<HTMLElement>('[data-timeline] canvas')!, at = target.getBoundingClientRect();
  const gaps: number[] = [], long: number[] = [], watch = new PerformanceObserver(list => { for (const e of list.getEntries()) long.push(e.duration); });
  watch.observe({ type: 'longtask' });
  const next = () => new Promise<number>(resolve => requestAnimationFrame(() => resolve(performance.now())));
  let last = await next();
  for (let i = 0; i < frames + 60; i++) {
    const turn = i < frames / 2 ? -1 : 1;
    // Today's timeline scrolls natively, which a scripted wheel does not start.
    if (own && move === 'scroll') own.scrollTop -= i < frames ? turn * 120 : 0;
    else if (i < frames) target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: at.left + 700, clientY: at.top + 150, ctrlKey: move === 'zoom', shiftKey: false, deltaX: move === 'pan' ? -turn * 60 : 0, deltaY: move === 'pan' ? 0 : turn * (move === 'zoom' ? 60 : -120) }));
    const now = await next(); gaps.push(now - last); last = now;
    if (i >= frames) await new Promise(resolve => setTimeout(resolve, 5));
  }
  watch.disconnect();
  const s = gaps.slice(1, frames).sort((a, b) => a - b), round = (v: number) => Math.round(v * 10) / 10;
  return { p50: round(s[Math.floor(s.length * 0.5)]!), p95: round(s[Math.floor(s.length * 0.95)]!), max: round(Math.max(...gaps)), longTasks: long.length, longest: round(Math.max(0, ...long)) };
}
/** Moves the chosen interval in small steps, one per frame, as a drag of its edge does. */
async function drag(frames = 40) {
  const gaps: number[] = []; let last = performance.now(); const [a, b] = interval;
  for (let i = 0; i < frames; i++) { choose([a + i * 5000, b + i * 5000]); await new Promise(resolve => requestAnimationFrame(resolve)); const now = performance.now(); gaps.push(now - last); last = now; }
  const s = gaps.sort((x, y) => x - y); return { p50: Math.round(s[Math.floor(s.length * 0.5)]!), p95: Math.round(s[Math.floor(s.length * 0.95)]!), max: Math.round(s.at(-1)!) };
}
Object.assign(window, { bench: { wheel, drag } });
