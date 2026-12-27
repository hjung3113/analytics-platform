/* eslint-disable @typescript-eslint/no-non-null-assertion -- Every index is inside its column array by construction; a check per bar would be measured as part of the frame. */
/** Painters side by side on the same bars and the same scripted moves (#4934 stage 0). Driven by apps/platform-e2e/scripts/timeline-bench/run.mjs. */
import { makeBars } from './data.ts';
import { byRow, scan2d, strip2d, webgl, type RowBars, type View } from './paint.ts';

const painters = { scan: scan2d, strip: strip2d, gl: webgl }, WIDTH = 1392, HEIGHT = 700, MINUTE = 60_000;
const data = new Map<number, RowBars>();
const rowsOf = (hours: number) => { let d = data.get(hours); if (!d) data.set(hours, d = byRow(makeBars(hours))); return d; };
export type Move = 'zoom' | 'pan' | 'scroll' | 'dense' | 'fit';
/**
 * Frame i of `n` of a move: the time range goes from the whole period to 20 minutes and back, or slides, or the rows scroll. `dense` is the
 * whole period at the lowest row height of the design (4 px, 175 rows fit); `fit` makes the rows lower still, so that all of them fit.
 */
function viewAt(move: Move, i: number, n: number, hours: number, rows: number): View {
  const all = hours * 60 * MINUTE, wave = 1 - Math.abs(2 * i / (n - 1) - 1);
  if (move === 'dense') return { a: 0, b: all - i, scroll: 0, rowHeight: 4 };
  if (move === 'fit') return { a: 0, b: all - i, scroll: 0, rowHeight: Math.floor(HEIGHT / rows) };
  if (move === 'scroll') return { a: 0, b: all, scroll: wave * (rows * 24 - HEIGHT), rowHeight: 24 };
  if (move === 'pan') { const span = Math.min(all / 2, 3 * 60 * MINUTE); return { a: wave * (all - span), b: wave * (all - span) + span, scroll: 0, rowHeight: 12 }; }
  const span = all * (20 * MINUTE / all) ** wave, a = (all - span) * 0.4;
  return { a, b: a + span, scroll: 0, rowHeight: 12 };
}
const round = (v: number) => Math.round(v * 10) / 10;
const stats = (values: number[]) => { const s = [...values].sort((a, b) => a - b); return { mean: round(s.reduce((a, b) => a + b, 0) / s.length), p50: round(s[Math.floor(s.length * 0.5)]!), p95: round(s[Math.floor(s.length * 0.95)]!), max: round(s.at(-1)!) }; };

async function run(kind: keyof typeof painters, hours: number, move: Move, frames = 120, scale = devicePixelRatio) {
  const d = rowsOf(hours), old = document.querySelector('canvas')!, canvas = document.createElement('canvas');
  canvas.style.cssText = `width:${WIDTH}px;height:${HEIGHT}px`; old.replaceWith(canvas);
  const painter = painters[kind](canvas, d); painter.resize(WIDTH, HEIGHT, scale);
  const script: number[] = [], gaps: number[] = [];
  let last = 0;
  // `gaps` is the whole frame: with the browser's frame limit off, the next frame waits only for this one.
  for (let i = -10; i < frames; i++) {
    const now = await new Promise<number>(resolve => requestAnimationFrame(() => resolve(performance.now())));
    if (i > 0) gaps.push(now - last);
    last = now;
    painter.draw(viewAt(move, Math.max(0, i), frames, hours, d.rows));
    if (i >= 0) script.push(performance.now() - now);
  }
  const rowHeight = viewAt(move, 0, frames, hours, d.rows).rowHeight, gl = kind === 'gl' ? canvas.getContext('webgl2') : null;
  // Frames without a context cost nothing and would read as fast ones.
  if (gl?.isContextLost()) return { painter: painter.name, hours, move, failed: 'the WebGL context was lost' };
  // A page can hold few GPU connections; a run gives its own back.
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return { scale, rowsShown: Math.min(d.rows, Math.ceil(HEIGHT / rowHeight)), painter: painter.name, hours, move, script: stats(script), frame: stats(gaps), prepareMs: round(painter.prepareMs), mb: round(painter.bytes / 1e6), bars: d.start.length };
}
function renderer() {
  const gl = document.createElement('canvas').getContext('webgl2'), info = gl?.getExtension('WEBGL_debug_renderer_info');
  return gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'none';
}
/** The part of the pixels on which two painters differ, for one frame of each move: the same bars must give the same picture. */
function differs(a: 'scan' | 'strip', b: 'scan' | 'strip', hours: number, scale: number) {
  const d = rowsOf(hours), shot = (kind: 'scan' | 'strip', view: View) => {
    const canvas = document.createElement('canvas'), painter = painters[kind](canvas, d); painter.resize(WIDTH, HEIGHT, scale); painter.draw(view);
    return new Uint32Array(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
  };
  return Object.fromEntries((['zoom', 'pan', 'scroll', 'dense', 'fit'] as const).map(move => {
    const view = viewAt(move, 20, 60, hours, d.rows), x = shot(a, view), y = shot(b, view); let n = 0;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++;
    return [move, round(n / x.length * 1000) / 10];
  }));
}
Object.assign(window, { bench: { run, renderer, differs, prepare: (hours: number) => rowsOf(hours).start.length } });
