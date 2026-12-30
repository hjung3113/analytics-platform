/* eslint-disable @typescript-eslint/no-non-null-assertion -- Every index is inside its column array by construction; a check per bar would be measured as part of the frame. */
/**
 * Fixed synthetic bars for the timeline measurements (#4934): one equipment with 56 Modules (4 clusters of VTM, LL and 12 PM), 344 rows
 * when a transfer has one row per route. Everything is made here from a fixed seed; no real log is used. Times are ms from the start.
 */
export const MOTIONS = ['Get', 'Put', 'Stabilize', 'Process', 'Purge', 'Vent', 'Pumping'] as const;
/** Why a bar that should follow a wafer has none. */
export const LINK = { linked: 0, noWafer: 1, lost: 2 } as const;
export type Bars = {
  hours: number; count: number; rows: { id: string; module: string; motion: string }[]; modules: string[];
  start: Int32Array; end: Int32Array; row: Uint16Array; module: Uint8Array; motion: Uint8Array; link: Uint8Array;
  /** Wafers of bar i: `wafers[waferAt[i]] … wafers[waferAt[i + 1] - 1]`. A bar can hold none, one or two. */
  waferAt: Uint32Array; wafers: Uint32Array; waferCount: number; twoStopWafers: number;
  /** The name of each wafer number. A name comes back for a later wafer, so only the number tells two apart. */
  waferNames: string[];
  /** When each wafer came into the equipment and left it; -1 when it had not left by the end. */
  waferIn: Int32Array; waferOut: Int32Array;
  /** One entry per time a wafer was in a PM. A wafer can be in the same PM twice. `exact` is false when the log only bounds the time. */
  stays: { wafer: number; module: string; enter: number; exit: number; exact: boolean }[]; reentries: number;
  /** The source has no data here, for one Module or (`null`) for all; bars that would start inside are missing. */
  gaps: { module: string | null; from: number; to: number }[];
};
export const HOUR = 3_600_000;
type Raw = { s: number; e: number; module: string; motion: number; route: string; w: number[]; link: number };

export function makeBars(hours: number): Bars {
  let seed = 4934;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const until = hours * HOUR, raw: Raw[] = [];
  const gaps: Bars['gaps'] = [{ module: 'PM5', from: HOUR, to: 1.1 * HOUR }, ...(hours > 7 ? [{ module: null, from: 7.4 * HOUR, to: 7.7 * HOUR }] : [])];
  let twoStopWafers = 0, reentries = 0;
  const names: string[] = [], came: number[] = [], left: number[] = [], stays: Bars['stays'] = [];
  const arrive = () => {
    const id = names.length;
    names.push(id % 500 === 499 ? names[id - 400]! : `W${String(id + 1).padStart(5, '0')}`); came.push(0); left.push(-1);
    return id;
  };
  const add = (module: string, motion: number, s: number, ms: number, w: number[], route = '') => {
    // One bar in 200 lost its wafer in the log.
    const lost = w.length > 0 && random() < 0.005;
    raw.push({ s, e: s + Math.round(ms), module, motion, route, w: lost ? [] : w, link: lost ? LINK.lost : w.length ? LINK.linked : LINK.noWafer });
    return s + Math.round(ms);
  };
  for (let c = 0; c < 4; c++) {
    const vtm = `VTM${c + 1}`, ll = `LL${c + 1}`;
    // PMs work in pairs: the second of a pair takes wafers only from the first, so a wafer visits one PM or two.
    const pms = Array.from({ length: 12 }, (_, i) => ({ id: `PM${c * 12 + i + 1}`, second: i % 2 === 1, at: i * 4800, w: null as number[] | null, since: 0 }));
    let free = 0;
    const move = (at: number, w: number[], from: string, to: string) => {
      const got = add(vtm, 0, at, 900 + random() * 300, w, `${from} - ${to}`);
      return add(vtm, 1, got + 100, 900 + random() * 300, w, `${from} - ${to}`) + 100;
    };
    const run = (pm: (typeof pms)[number], from: number, w: number[]) => {
      pm.w = w; pm.since = from;
      let t = add(pm.id, 2, from, 1800 + random() * 800, w);
      const slow = random() < 0.01 ? 1.8 : 1;
      t = add(pm.id, 3, t, (pm.second ? 24_000 : 30_000 + random() * 12_000) * slow, w);
      pm.at = t;
    };
    const purge = (pm: (typeof pms)[number], from: number) => {
      pm.w = null;
      // The purge after a wafer leaves has no wafer of its own.
      pm.at = add(pm.id, 4, from, pm.id === 'PM17' && from > HOUR ? 7000 + random() * 1000 : 2400 + random() * 1000, []);
    };
    for (;;) {
      // The VTM serves the PM that is ready first. An empty second PM waits for its partner.
      const pm = pms.filter(p => !p.second || p.w).reduce((a, b) => (b.at < a.at ? b : a));
      let t = Math.max(pm.at, free), again: number[] | null = null;
      if (t > until - 8000) break;
      if (pm.w) {
        const next = pm.second ? undefined : pms[pms.indexOf(pm) + 1];
        const on = next && next.w === null && next.at <= t && random() < 0.6 ? next : null;
        const w = pm.w;
        t = move(t, w, pm.id, on ? on.id : ll);
        for (const id of w) { stays.push({ wafer: id, module: pm.id, enter: pm.since, exit: t, exact: random() >= 0.01 }); left[id] = on ? -1 : t; }
        // One wafer in 100 goes back into the PM it just left.
        if (!on && !pm.second && random() < 0.01) { again = w; reentries += w.length; }
        if (on) { twoStopWafers += w.length; run(on, t, w); }
        purge(pm, t);
      }
      if (!pm.second) {
        // One load in 25 brings two wafers at once: their bars hold both.
        const w = again ?? (random() < 0.04 ? [arrive(), arrive()] : [arrive()]);
        const ready = Math.max(t, pm.at);
        for (const id of w) { if (!again) came[id] = ready; left[id] = -1; }
        t = move(ready, w, ll, pm.id);
        run(pm, t, w);
      }
      free = t;
    }
    for (let t = 60_000 + c * 9000; t < until - 60_000; t += 240_000 + random() * 30_000) {
      const vented = add(ll, 5, t, 28_000 + random() * 6000, []);
      // The other slot of the lock sometimes vents before the first is done: two bars of one row overlap.
      if (random() < 0.1) add(ll, 5, t + 12_000, 28_000 + random() * 6000, []);
      add(ll, 6, vented + 400, 23_600, []);
    }
  }
  const inGap = (b: Raw) => gaps.some(g => (g.module === null || g.module === b.module) && b.s >= g.from && b.s < g.to);
  const bars = raw.filter(b => b.s < until && !inGap(b)).sort((a, b) => a.s - b.s || (a.module < b.module ? -1 : 1));
  const modules = [...new Set(bars.map(b => b.module))].sort((a, b) => rank(a) - rank(b) || Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
  const key = (b: Raw) => `${b.module} ${MOTIONS[b.motion]!}${b.route ? ` (${b.route})` : ''}`;
  const rowIds = [...new Set(bars.map(key))];
  const sample = new Map(bars.map(b => [key(b), b]));
  const rows = rowIds.map(id => ({ id, module: sample.get(id)!.module, motion: sample.get(id)!.motion, route: sample.get(id)!.route }))
    .sort((a, b) => modules.indexOf(a.module) - modules.indexOf(b.module) || a.motion - b.motion || a.route.localeCompare(b.route, 'en', { numeric: true }));
  const rowOf = new Map(rows.map((r, i) => [r.id, i])), n = bars.length;
  const out: Bars = {
    hours, count: n, rows: rows.map(r => ({ id: r.id, module: r.module, motion: MOTIONS[r.motion]! })), modules, gaps, waferCount: names.length, twoStopWafers,
    waferNames: names, waferIn: Int32Array.from(came), waferOut: Int32Array.from(left), stays, reentries,
    start: new Int32Array(n), end: new Int32Array(n), row: new Uint16Array(n), module: new Uint8Array(n), motion: new Uint8Array(n), link: new Uint8Array(n),
    waferAt: new Uint32Array(n + 1), wafers: new Uint32Array(bars.reduce((sum, b) => sum + b.w.length, 0)),
  };
  let w = 0;
  bars.forEach((b, i) => {
    out.start[i] = b.s; out.end[i] = Math.min(b.e, until); out.row[i] = rowOf.get(key(b))!; out.module[i] = modules.indexOf(b.module);
    out.motion[i] = b.motion; out.link[i] = b.link;
    for (const id of b.w) out.wafers[w++] = id;
    out.waferAt[i + 1] = w;
  });
  return out;
}
const rank = (module: string) => module.startsWith('LL') ? 0 : module.startsWith('VTM') ? 1 : 2;

/** FNV-1a over the columns: the same number means the same bars on every machine. */
export function checksum(bars: Bars): string {
  let h = 2166136261;
  for (const column of [bars.start, bars.end, bars.row, bars.motion, bars.link, bars.waferAt, bars.wafers]) for (const v of column) h = Math.imul(h ^ v, 16777619);
  return (h >>> 0).toString(16);
}

export const T0 = Date.UTC(2026, 10, 16, 0, 0, 0);
export const DAY = 24 * HOUR;
export type EvenBars = { rowCount: number; count: number; start: Float64Array; end: Float64Array; row: Uint32Array; color: Uint8Array };

export function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 56-row 24 h timeline with 378,112 evenly spaced mixed-color bars. */
export function makeEvenBars(): EvenBars {
  const r = mulberry32(4934), rowCount = 56, barsPerRow = 6752, count = rowCount * barsPerRow, step = DAY / barsPerRow;
  const start = new Float64Array(count), end = new Float64Array(count), row = new Uint32Array(count), color = new Uint8Array(count);
  const entries: { s: number; e: number; r: number; c: number }[] = [];
  for (let i = 0; i < rowCount; i++) {
    for (let j = 0; j < barsPerRow; j++) {
      const s = T0 + j * step + r() * step * 0.15, dur = step * (0.25 + r() * 0.65), roll = r();
      const c = roll < 0.015 ? 4 : roll < 0.15 ? 3 : roll < 0.4 ? 2 : roll < 0.7 ? 1 : 0;
      entries.push({ s, e: Math.min(T0 + DAY, s + dur), r: i, c });
    }
  }
  entries.sort((a, b) => a.s - b.s);
  for (let i = 0; i < count; i++) { const item = entries[i]!; start[i] = item.s; end[i] = item.e; row[i] = item.r; color[i] = item.c; }
  return { rowCount, count, start, end, row, color };
}

/** FNV-1a over the raw typed-array words of `even` so any generator drift is caught. */
export function evenChecksum(bars: EvenBars): string {
  let h = 2166136261;
  for (const column of [new Uint32Array(bars.start.buffer), new Uint32Array(bars.end.buffer), bars.row, bars.color])
    for (const v of column) h = Math.imul(h ^ v, 16777619);
  return (h >>> 0).toString(16);
}
