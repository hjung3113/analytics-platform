/* eslint-disable @typescript-eslint/no-non-null-assertion -- Every index is inside its column array by construction; a check per bar would be measured as part of the frame. */
import type { Bars } from './data.ts';

/** Bars in row order (by start inside a row), the shape every painter reads. The colour is one byte per bar: 0 is grey, a higher number wins. */
export type RowBars = { rows: number; from: Uint32Array; start: Int32Array; end: Int32Array; color: Uint8Array; hours: number };
export type View = { a: number; b: number; scroll: number; rowHeight: number };
export type Painter = { name: string; draw(view: View): void; resize(width: number, height: number, dpr: number): void; bytes: number; prepareMs: number };
export const COLORS = ['#c3c9d4', '#d9534f', '#2f6fde', '#2a9d62', '#c98a1b'];
export const GUTTER = 200;

export function byRow(bars: Bars): RowBars {
  const rows = bars.rows.length, from = new Uint32Array(rows + 1), n = bars.count;
  for (let i = 0; i < n; i++) from[bars.row[i]! + 1]!++;
  for (let r = 0; r < rows; r++) from[r + 1]! += from[r]!;
  const next = from.slice(), start = new Int32Array(n), end = new Int32Array(n), color = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const at = next[bars.row[i]!]!++;
    start[at] = bars.start[i]!; end[at] = bars.end[i]!;
    // Emphasis like a rule list: long purges, long processes, transfers without a wafer.
    const ms = bars.end[i]! - bars.start[i]!, motion = bars.motion[i]!;
    color[at] = motion === 4 && ms > 5000 ? 4 : motion === 3 && ms > 60_000 ? 3 : bars.link[i] === 2 ? 2 : motion === 4 ? 1 : 0;
  }
  return { rows, from, start, end, color, hours: bars.hours };
}
/** The first bar of [lo, hi) that ends after `time`. Overlapping bars of a row still end in the order they start here; a real log needs a running maximum of the ends. */
function firstAfter(end: Int32Array, lo: number, hi: number, time: number) {
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (end[mid]! <= time) lo = mid + 1; else hi = mid; }
  return lo;
}

/** Rectangles of one frame, grouped by colour, so the canvas changes its fill once per colour. */
class Batch {
  xs = COLORS.map(() => new Float32Array(1 << 16)); n = COLORS.map(() => 0);
  add(c: number, x: number, y: number, w: number) {
    const at = this.n[c]!;
    if (at + 3 > this.xs[c]!.length) { const more = new Float32Array(this.xs[c]!.length * 2); more.set(this.xs[c]!); this.xs[c] = more; }
    const xs = this.xs[c]!; xs[at] = x; xs[at + 1] = y; xs[at + 2] = w; this.n[c] = at + 3;
  }
  paint(ctx: CanvasRenderingContext2D, height: number) {
    for (let c = 0; c < COLORS.length; c++) {
      const xs = this.xs[c]!, n = this.n[c]!; ctx.fillStyle = COLORS[c]!;
      for (let i = 0; i < n; i += 3) ctx.fillRect(xs[i]!, xs[i + 1]!, xs[i + 2]!, height);
      this.n[c] = 0;
    }
  }
}
/** Runs of touching pixels of one colour become one rectangle; inside a pixel the higher colour wins. Work is in device pixels. */
function walkRow(d: RowBars, row: number, view: View, scale: number, left: number, right: number, y: number, batch: Batch) {
  const { start, end, color } = d, hi = d.from[row + 1]!;
  let x0 = -1, x1 = -1, c = 0;
  for (let i = firstAfter(end, d.from[row]!, hi, view.a); i < hi; i++) {
    if (start[i]! >= view.b) break;
    const s = Math.max(left, Math.round(left + (start[i]! - view.a) * scale));
    const e = Math.min(right, Math.max(s + 1, Math.round(left + (end[i]! - view.a) * scale))), k = color[i]!;
    if (s >= x1) {
      if (s === x1 && k === c) { x1 = e; continue; }
      if (x1 > x0) batch.add(c, x0, y, x1 - x0);
      x0 = s; x1 = e; c = k;
    } else if (k === c) { if (e > x1) x1 = e; } else if (k > c) {
      if (s > x0) batch.add(c, x0, y, s - x0);
      x0 = s; x1 = Math.max(x1, e); c = k;
    } else if (e > x1) { batch.add(c, x0, y, x1 - x0); x0 = x1; x1 = e; c = k; }
  }
  if (x1 > x0) batch.add(c, x0, y, x1 - x0);
}
function canvas2d(name: string, canvas: HTMLCanvasElement, d: RowBars, row: typeof walkRow): Painter {
  const ctx = canvas.getContext('2d', { alpha: false })!, batch = new Batch();
  let W = 0, H = 0, dpr = 1;
  return {
    name, bytes: d.start.byteLength + d.end.byteLength + d.color.byteLength, prepareMs: 0,
    resize(width, height, ratio) { dpr = ratio; W = canvas.width = Math.round(width * dpr); H = canvas.height = Math.round(height * dpr); },
    draw(view) {
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      const left = GUTTER * dpr, h = view.rowHeight * dpr, scale = (W - left) / (view.b - view.a);
      const last = Math.min(d.rows, Math.ceil((view.scroll * dpr + H) / h)), gap = h >= 12 ? 4 : h >= 6 ? 2 : 0;
      for (let r = Math.max(0, Math.floor(view.scroll * dpr / h)); r < last; r++) row(d, r, view, scale, left, W, Math.round(r * h - view.scroll * dpr) + gap / 2, batch);
      batch.paint(ctx, Math.max(1, Math.round(h) - gap));
    },
  };
}
/** Walks every visible bar. */
export const scan2d = (canvas: HTMLCanvasElement, d: RowBars) => canvas2d('Canvas 2D · 막대를 훑음', canvas, d, walkRow);

/**
 * One line of pixels per visible row, drawn as a picture that the canvas stretches to the row height. A frame costs the visible bars once
 * in a byte array and one image, however many rectangles that would be. Inside a pixel the higher colour wins.
 */
export function strip2d(canvas: HTMLCanvasElement, d: RowBars): Painter {
  const ctx = canvas.getContext('2d', { alpha: false })!, sheet = document.createElement('canvas'), into = sheet.getContext('2d', { alpha: false })!;
  const palette = Uint32Array.from(['#ffffff', ...COLORS], c => 0xff000000 | parseInt(c.slice(5, 7), 16) << 16 | parseInt(c.slice(3, 5), 16) << 8 | parseInt(c.slice(1, 3), 16));
  let W = 0, H = 0, dpr = 1, image = new ImageData(1, 1), pixels = new Uint32Array(1), line = new Uint8Array(1);
  return {
    name: 'Canvas 2D · 행마다 픽셀 한 줄', bytes: d.start.byteLength + d.end.byteLength + d.color.byteLength, prepareMs: 0,
    resize(width, height, ratio) { dpr = ratio; W = canvas.width = Math.round(width * dpr); H = canvas.height = Math.round(height * dpr); },
    draw(view) {
      const { start, end, color, from } = d, left = GUTTER * dpr, w = W - left, h = view.rowHeight * dpr, scale = w / (view.b - view.a);
      const first = Math.max(0, Math.floor(view.scroll * dpr / h)), last = Math.min(d.rows, Math.ceil((view.scroll * dpr + H) / h)), n = last - first;
      if (image.width !== w || image.height < n) { sheet.width = w; sheet.height = n; image = new ImageData(w, n); pixels = new Uint32Array(image.data.buffer); line = new Uint8Array(w); }
      for (let r = first; r < last; r++) {
        line.fill(0);
        const hi = from[r + 1]!;
        for (let i = firstAfter(end, from[r]!, hi, view.a); i < hi; i++) {
          if (start[i]! >= view.b) break;
          const s = Math.max(0, Math.round((start[i]! - view.a) * scale)), e = Math.min(w, Math.max(s + 1, Math.round((end[i]! - view.a) * scale))), v = color[i]! + 1;
          for (let x = s; x < e; x++) if (line[x]! < v) line[x] = v;
        }
        for (let x = 0, at = (r - first) * w; x < w; x++) pixels[at + x] = palette[line[x]!]!;
      }
      into.putImageData(image, 0, 0, 0, 0, w, n);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      ctx.imageSmoothingEnabled = false;
      const top = Math.round(first * h - view.scroll * dpr), gap = h >= 12 ? 4 : h >= 6 ? 2 : 0;
      ctx.drawImage(sheet, 0, 0, w, n, left, top, w, n * h);
      if (gap) for (let r = 0; r <= n; r++) ctx.fillRect(left, Math.round(top + r * h) - gap / 2, w, gap);
    },
  };
}

/** Every bar is one instance in GPU memory; a frame sends the view only. */
export function webgl(canvas: HTMLCanvasElement, d: RowBars): Painter {
  const t0 = performance.now(), gl = canvas.getContext('webgl2', { alpha: false, antialias: false })!, n = d.start.length;
  const compile = (type: number, source: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, source); gl.compileShader(s); return s; };
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl.VERTEX_SHADER, `#version 300 es
    in vec2 span; in float row; in float color; uniform vec4 time; uniform vec4 place; uniform vec2 size; out vec3 fill; uniform vec3 colors[${COLORS.length}];
    void main(){ vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1); float a=floor(time.z+(span.x-time.x)*time.y+.5), b=max(a+1.,floor(time.z+(span.y-time.x)*time.y+.5));
      float x=clamp(mix(a,b,c.x),time.z,size.x), y=floor(row*place.x-place.y+.5)+place.z*.5+c.y*max(1.,floor(place.x+.5)-place.z);
      gl_Position=vec4(x/size.x*2.-1.,1.-y/size.y*2.,-color/16.,1.); fill=colors[int(color)]; }`));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, '#version 300 es\nprecision mediump float; in vec3 fill; out vec4 o; void main(){ o=vec4(fill,1.); }'));
  gl.linkProgram(program); gl.useProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) ?? 'link');
  // Tenths of a second fit a 32-bit float exactly for 48 hours.
  const spans = new Float32Array(n * 2), rows = new Uint16Array(n);
  for (let i = 0; i < n; i++) { spans[i * 2] = d.start[i]! / 100; spans[i * 2 + 1] = d.end[i]! / 100; }
  for (let r = 0; r < d.rows; r++) rows.fill(r, d.from[r]!, d.from[r + 1]!);
  const attributes: [string, ArrayBufferView, number, number][] = [['span', spans, 2, gl.FLOAT], ['row', rows, 1, gl.UNSIGNED_SHORT], ['color', d.color, 1, gl.UNSIGNED_BYTE]];
  const bound = attributes.map(([name, data, count, type]) => {
    const at = gl.getAttribLocation(program, name), buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(at); gl.vertexAttribDivisor(at, 1); return { at, buffer, count, type, stride: count * (data as Float32Array).BYTES_PER_ELEMENT };
  });
  const u = (name: string) => gl.getUniformLocation(program, name);
  gl.uniform3fv(u('colors'), COLORS.flatMap(c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255)));
  gl.enable(gl.DEPTH_TEST); gl.clearColor(1, 1, 1, 1);
  const [time, place, size] = [u('time'), u('place'), u('size')];
  let W = 0, H = 0, dpr = 1;
  return {
    name: 'WebGL · 막대 전부 GPU에', prepareMs: performance.now() - t0, bytes: d.start.byteLength + d.end.byteLength + d.color.byteLength + spans.byteLength + rows.byteLength + d.color.byteLength,
    resize(width, height, ratio) { dpr = ratio; W = canvas.width = Math.round(width * dpr); H = canvas.height = Math.round(height * dpr); gl.viewport(0, 0, W, H); gl.uniform2f(size, W, H); },
    draw(view) {
      const left = GUTTER * dpr, h = view.rowHeight * dpr, first = Math.max(0, Math.floor(view.scroll * dpr / h)), last = Math.min(d.rows, Math.ceil((view.scroll * dpr + H) / h));
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform4f(time, view.a / 100, (W - left) / (view.b - view.a) * 100, left, 0); gl.uniform4f(place, h, view.scroll * dpr, h >= 12 ? 4 : h >= 6 ? 2 : 0, 0);
      const draw = (from: number, to: number) => {
        if (to <= from) return;
        for (const { at, buffer, count, type, stride } of bound) { gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.vertexAttribPointer(at, count, type, false, stride, from * stride); }
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, to - from);
      };
      // Wide views take one call; a narrow view draws only the bars of each row that are in it.
      if ((view.b - view.a) > d.hours * 3_600_000 / 4) { draw(d.from[first]!, d.from[last]!); return; }
      for (let r = first; r < last; r++) draw(firstAfter(d.end, d.from[r]!, d.from[r + 1]!, view.a), firstAfter(d.start, d.from[r]!, d.from[r + 1]!, view.b));
    },
  };
}
