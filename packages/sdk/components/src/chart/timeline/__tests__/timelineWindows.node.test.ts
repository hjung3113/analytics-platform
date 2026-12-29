import { describe, expect, it } from 'vitest';
import { createWindows, levelFor, WINDOW_EDGE, WINDOW_STEPS, windowsIn, windowTime, type WindowGrid, type WindowPlace } from '../timelineWindows';

/** Deterministic PRNG (mulberry32) so random property tests reproduce cleanly. */
function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const keyOf = (p: WindowPlace) => `${p.level}:${p.index}`;

/** Plain reference scan of every window at `level` over the grid. */
function scanWindows(grid: WindowGrid, level: number, view: readonly [number, number]): WindowPlace[] {
  const from = Math.max(grid.domain[0], view[0]) - grid.domain[0], to = Math.min(grid.domain[1], view[1]) - grid.domain[0];
  if (to <= from) return [];
  const count = Math.ceil(2 ** level), found: WindowPlace[] = [];
  for (let index = 0; index < count; index++) {
    const place = { level, index }, { shown } = windowTime(grid, place);
    if (shown[1] > from && shown[0] < to) found.push(place);
  }
  return found;
}

describe('Rule 1: levelFor keeps steps at least 1 px and under 2 px', () => {
  it('holds over 2,000 random grids and views and never drops a step under nearest-neighbour stretch', () => {
    const next = rng(5013);
    const epoch2026 = 1_770_000_000_000;
    for (let trial = 0; trial < 2000; trial++) {
      const origin = trial % 2 === 0 ? epoch2026 + Math.floor(next() * 1e9) : Math.floor((next() - 0.5) * 1e6);
      const span = 10 ** (1 + next() * 8); // 10 ms to ~1e9 ms (~11.5 days)
      const width = 1 + Math.floor(next() * 2048);
      const grid: WindowGrid = { domain: [origin, origin + span], width };

      // Pick a view inside the domain, down to a few ms.
      const frac = 10 ** (-next() * 7);
      const viewSpan = Math.max(span * frac, Math.min(span, 2 + next() * 5));
      const v0 = origin + next() * Math.max(0, span - viewSpan);
      const v1 = Math.min(grid.domain[1], v0 + viewSpan);
      if (v1 <= v0) continue;

      const level = levelFor(grid, [v0, v1]);
      expect(Number.isInteger(level)).toBe(true);

      const actualView = v1 - v0;
      const stepPx = (grid.domain[1] - grid.domain[0]) * width / (WINDOW_STEPS * actualView * 2 ** level);
      expect(stepPx).toBeGreaterThanOrEqual(1);
      expect(stepPx).toBeLessThan(2);

      // Independent nearest-neighbour check on smaller widths so 2,000 trials stay well under 1 s.
      if (trial < 400) {
        const steps = WINDOW_STEPS * 2 ** level, step = span / steps;
        const firstWhole = Math.ceil((v0 - origin) / step);
        const lastWhole = Math.floor((v1 - origin) / step) - 1;
        if (lastWhole >= firstWhole) {
          const read = new Set<number>();
          for (let px = 0; px < width; px++) {
            const dt = (v0 - origin) + ((px + 0.5) / width) * actualView;
            read.add(Math.floor(dt / step));
          }
          for (let k = firstWhole; k <= lastWhole; k++) expect(read.has(k)).toBe(true);
        }
      }
    }
  });

  it.each([1, 1.25, 2])('keeps every whole-domain step at plot widths 176–3000 CSS px at DPR %s', dpr => {
    const domain = [0, 4096] as const;
    for (let cssWidth = 176; cssWidth <= 3000; cssWidth++) {
      const width = Math.round(cssWidth * dpr), grid = { domain, width };
      const level = levelFor(grid, domain), steps = WINDOW_STEPS * 2 ** level;
      expect(width / steps).toBeGreaterThanOrEqual(1);
      expect(width / steps).toBeLessThan(2);
    }
  });

  it('uses the same scale for views as long as or longer than the domain and at power-of-two boundaries', () => {
    const origin = 1_770_000_000_000, span = 86_400_000;
    const grid: WindowGrid = { domain: [origin, origin + span], width: 1200 };
    expect(levelFor(grid, [origin, origin + span])).toBe(0);
    expect(levelFor(grid, [origin - 10, origin + span + 10])).toBe(0);
    expect(levelFor(grid, [origin, origin + span * (1 + 1e-12)])).toBe(0);

    // Views right at and just above/below exact powers of two, at both 0 and 2026 epoch ms.
    const zeroGrid: WindowGrid = { domain: [0, span], width: 1024 };
    for (let k = 1; k <= 24; k++) {
      const exact = span / 2 ** k;
      expect(levelFor(zeroGrid, [0, exact])).toBe(k);
      for (const v1 of [origin + exact, origin + exact * (1 + 1e-15)]) {
        const lvl = levelFor(grid, [origin, v1]);
        const stepPx = span * grid.width / (WINDOW_STEPS * (v1 - origin) * 2 ** lvl);
        expect(stepPx).toBeGreaterThanOrEqual(1);
      }
    }
    // 1 ULP below 2**k makes Math.log2(span / viewSpan) round up to k, which would put stepPx < 1 without correction.
    const almostEight: WindowGrid = { domain: [0, 8 - 2 ** -50], width: 1024 };
    expect(levelFor(almostEight, [0, 1])).toBe(2);
  });
});

describe('Rule 2: windowsIn and windowTime', () => {
  it('matches a plain scan of all windows over random views of small grids', () => {
    const next = rng(2026);
    const epoch2026 = 1_770_000_000_000;
    for (let trial = 0; trial < 300; trial++) {
      const origin = trial % 2 === 0 ? epoch2026 : -5000;
      const span = 1000 + Math.floor(next() * 1_000_000);
      const width = 500 + Math.floor(next() * 2500);
      const grid: WindowGrid = { domain: [origin, origin + span], width };
      const level = Math.floor(next() * 7) - 3;

      // Include views that extend past the domain or land on window boundaries.
      let v0: number, v1: number;
      if (trial % 5 === 0) {
        const w = windowTime(grid, { level, index: Math.floor(next() * 3) });
        v0 = origin + w.shown[0];
        v1 = origin + w.shown[1];
      } else {
        const a = origin - span * 0.1 + next() * span * 1.2;
        const b = origin - span * 0.1 + next() * span * 1.2;
        v0 = Math.min(a, b);
        v1 = Math.max(a, b);
      }
      expect(windowsIn(grid, level, [v0, v1])).toEqual(scanWindows(grid, level, [v0, v1]));
    }
  });

  it('excludes windows that only meet the view at a point and cuts the view to the domain', () => {
    const grid: WindowGrid = { domain: [0, 4096], width: 2048 };
    // At level 1 there are 2 windows: [0, 2048] and [2048, 4096].
    expect(windowsIn(grid, 1, [0, 2048])).toEqual([{ level: 1, index: 0 }]);
    expect(windowsIn(grid, 1, [2048, 4096])).toEqual([{ level: 1, index: 1 }]);
    expect(windowsIn(grid, 0, [-500, 0])).toEqual([]);
    expect(windowsIn(grid, 0, [4096, 5000])).toEqual([]);
    expect(windowsIn(grid, 0, [2048, 2048])).toEqual([]);

    // Last window reaching past domain end still spans WINDOW_STEPS steps, with WINDOW_EDGE on both sides.
    const odd: WindowGrid = { domain: [100, 1100], width: 1000 };
    const { shown, made } = windowTime(odd, { level: -1, index: 0 });
    expect(shown).toEqual([0, 2000]);
    expect(made).toEqual([-WINDOW_EDGE * 2000 / WINDOW_STEPS, 2000 + WINDOW_EDGE * 2000 / WINDOW_STEPS]);
  });
});

describe('Rules 3 to 6: wanted list, next, put, showing and eviction', () => {
  it('orders wanted windows from view middle outwards, then the whole-domain coarser level, then finer and coarser view levels, then the remaining whole-domain levels', () => {
    // width = 1024 -> level 0 has 1 window, level 1 has 2, level 2 has 4, level 3 has 8.
    const grid: WindowGrid = { domain: [0, 8192], width: 1024 };
    // View [2500, 5600] has length 3100 -> levelFor = 1 (stepPx = 8192 / (3100 * 2) = 1.32).
    // Middle is 4050.
    // Level 1 windows: index 0 [0, 4096] (mid 2048, dist 2002), index 1 [4096, 8192] (mid 6144, dist 2094) -> 0, 1.
    // Level 2 windows in [2500, 5600]: index 1 [2048, 4096] (mid 3072, dist 978), index 2 [4096, 6144] (mid 5120, dist 1070) -> 1, 2.
    // Level 0 windows in [2500, 5600]: index 0 [0, 8192] -> 0.
    // Resting adds the whole-domain neighbour (-1, 0) first and fills the remaining whole-domain levels after the view neighbours.
    const view: [number, number] = [2500, 5600];
    const cache = createWindows<string>(grid, 20, () => true);
    const seen: WindowPlace[] = [];
    for (let i = 0; i < 30; i++) {
      const want = cache.next(view, true);
      if (!want) break;
      seen.push(want.place);
      cache.put(want.place, keyOf(want.place));
    }
    expect(seen).toEqual([
      { level: 1, index: 0 },
      { level: 1, index: 1 },
      { level: -1, index: 0 },
      { level: 2, index: 1 },
      { level: 2, index: 2 },
      { level: 0, index: 0 },
      { level: 2, index: 0 },
      { level: 2, index: 3 },
    ]);
  });

  it('never cuts the view own level even when most is smaller', () => {
    // The whole domain at width 4096 uses level 2, which needs all 4 windows.
    const grid: WindowGrid = { domain: [0, 4096], width: 4096 };
    const cache = createWindows<number>(grid, 2, () => true);
    const made: WindowPlace[] = [];
    for (let i = 0; i < 10; i++) {
      const want = cache.next([0, 4096], true);
      if (!want) break;
      made.push(want.place);
      cache.put(want.place, i);
    }
    expect(made).toHaveLength(4);
    expect(cache.size()).toBe(4);
    expect(cache.next([0, 4096], true)).toBeNull();
    expect(made.map(cache.get)).toEqual([0, 1, 2, 3]);
  });

  it('keeps invariants through zoom in, pan, scroll and zoom out with unfinished puts against a slow model, and settles when standing still', () => {
    const next = rng(9001);
    const grid: WindowGrid = { domain: [0, 65_536], width: 1024 };
    const most = 10;
    let sight = [0, 1, 2];
    const whole = (rows: Set<number>) => sight.every(r => rows.has(r));
    const cache = createWindows<Set<number>>(grid, most, whole);

    // Plain slow model: array + monotonic tick for LRU, independent wanted-list builder via scanWindows.
    let tick = 0;
    let modelItems: { key: string; place: WindowPlace; value: Set<number>; use: number }[] = [];
    let modelBegun: string | null = null;
    let modelPinned = new Set<string>();
    let modelAllowed = Math.max(0, most);

    const modelFromMiddle = (level: number, view: readonly [number, number]): WindowPlace[] => {
      const from = Math.max(grid.domain[0], view[0]) - grid.domain[0], to = Math.min(grid.domain[1], view[1]) - grid.domain[0];
      const mid = from + (to - from) / 2;
      const centre = (p: WindowPlace) => { const { shown } = windowTime(grid, p); return shown[0] + (shown[1] - shown[0]) / 2; };
      return scanWindows(grid, level, view).sort((a, b) => Math.abs(centre(a) - mid) - Math.abs(centre(b) - mid) || a.index - b.index);
    };
    const modelWanted = (view: readonly [number, number], resting: boolean) => {
      const own = levelFor(grid, view);
      const list = modelFromMiddle(own, view);
      const allowed = Math.max(0, most, list.length);
      const seen = new Set(list.map(keyOf));
      const push = (places: WindowPlace[]) => {
        for (const p of places) {
          if (list.length >= allowed) return;
          const k = keyOf(p);
          if (seen.has(k)) continue;
          seen.add(k);
          list.push(p);
        }
      };
      if (resting) push(scanWindows(grid, -1, grid.domain));
      push(modelFromMiddle(own + 1, view));
      push(modelFromMiddle(own - 1, view));
      if (resting) for (let l = 0; l <= 2 && list.length < allowed; l++) push(scanWindows(grid, l, grid.domain));
      modelPinned = new Set(list.map(keyOf));
      modelAllowed = allowed;
      return list;
    };
    const modelNext = (view: readonly [number, number], resting: boolean) => {
      const list = modelWanted(view, resting);
      if (modelBegun !== null) {
        const active = modelItems.find(it => it.key === modelBegun);
        if (active && !whole(active.value)) return { place: active.place, value: active.value };
        modelBegun = null;
      }
      for (const p of list) {
        const item = modelItems.find(it => it.key === keyOf(p));
        if (!item) return { place: p, value: null };
        if (!whole(item.value)) return { place: p, value: item.value };
      }
      return null;
    };
    const modelPut = (place: WindowPlace, value: Set<number>) => {
      const key = keyOf(place);
      modelItems = modelItems.filter(it => it.key !== key);
      modelItems.push({ key, place: { level: place.level, index: place.index }, value, use: ++tick });
      if (!whole(value)) modelBegun = key;
      else if (modelBegun === key) modelBegun = null;
      while (modelItems.length > modelAllowed) {
        let victimIdx = -1;
        for (let i = 0; i < modelItems.length; i++) {
          if (modelPinned.has(modelItems[i]!.key)) continue;
          if (victimIdx === -1 || modelItems[i]!.use < modelItems[victimIdx]!.use) victimIdx = i;
        }
        if (victimIdx === -1) break;
        const [removed] = modelItems.splice(victimIdx, 1);
        if (removed!.key === modelBegun) modelBegun = null;
      }
    };

    // Walk a realistic trajectory: zoom in, pan, scroll rows, zoom out.
    const views: [number, number][] = [];
    let span = 65_536, center = 32_768;
    for (let i = 0; i < 40; i++) {
      if (i < 15) span = Math.max(200, span * 0.72);
      else if (i < 28) center = Math.max(span / 2, Math.min(65_536 - span / 2, center + (next() - 0.5) * span * 0.8));
      else span = Math.min(65_536, span * 1.45);
      const v0 = Math.max(0, center - span / 2);
      const v1 = Math.min(65_536, v0 + span);
      views.push([v0, v1]);
    }

    for (const view of views) {
      // Scroll rows in sight occasionally.
      if (next() < 0.5) {
        const start = Math.floor(next() * 7);
        sight = [start, start + 1, start + 2];
      }
      const own = levelFor(grid, view);
      const ownWindows = windowsIn(grid, own, view);
      const allowed = Math.max(most, ownWindows.length);
      const resting = next() < 0.4;

      // Do 1..4 next/put steps on this view, some puts unfinished.
      const steps = 1 + Math.floor(next() * 4);
      for (let s = 0; s < steps; s++) {
        const want = cache.next(view, resting);
        const expectedWant = modelNext(view, resting);
        expect(want).toEqual(expectedWant);
        if (!want) break;
        const nextRows = new Set(want.value ?? []);
        const missing = sight.filter(r => !nextRows.has(r));
        if (missing.length > 1 && next() < 0.35) {
          // Unfinished put: add only part of the missing rows.
          nextRows.add(missing[0]!);
        } else {
          for (const r of sight) nextRows.add(r);
        }
        cache.put(want.place, nextRows);
        modelPut(want.place, nextRows);
        expect(cache.size()).toBe(modelItems.length);
        expect(cache.size()).toBeLessThanOrEqual(allowed);
      }
    }

    // Verify a window in the last wanted list is never forgotten by put.
    const pinnedView: [number, number] = [0, 8192];
    const pinCache = createWindows<string>(grid, 4, () => true);
    const first = pinCache.next(pinnedView, false)!;
    pinCache.put(first.place, 'pinned');
    // Put 10 unrelated windows while pinnedView's list stays the last next list.
    for (let i = 0; i < 10; i++) pinCache.put({ level: 5, index: 10 + i }, `u${i}`);
    expect(pinCache.size()).toBe(4);
    expect(pinCache.get(first.place)).toBe('pinned');

    // Standing still: next/put in turn ends with null after at most `most` makes and never makes one twice.
    const stillView: [number, number] = [10_000, 14_000];
    const madeHere = new Set<string>();
    for (let i = 0; i <= most + 5; i++) {
      const want = cache.next(stillView, true);
      if (!want) break;
      const k = keyOf(want.place);
      expect(madeHere.has(k)).toBe(false);
      madeHere.add(k);
      cache.put(want.place, new Set(sight));
    }
    expect(cache.next(stillView, true)).toBeNull();
    expect(madeHere.size).toBeLessThanOrEqual(most);
    expect(windowsIn(grid, levelFor(grid, stillView), stillView).every(place => {
      const value = cache.get(place);
      return value !== null && whole(value);
    })).toBe(true);
  });

  it('evicts the longest-unused window outside the wanted list, counting show and put as use', () => {
    const grid: WindowGrid = { domain: [0, 8192], width: 1024 };
    // most = 3. Put three windows at level 3 (indices 0, 1, 2).
    const cache = createWindows<string>(grid, 3, () => true);
    cache.put({ level: 3, index: 0 }, 'a');
    cache.put({ level: 3, index: 1 }, 'b');
    cache.put({ level: 3, index: 2 }, 'c');
    // Showing (3, 0) marks it recently used, so (3, 1) is oldest.
    cache.show([{ level: 3, index: 0 }]);
    const want = cache.next([5200, 6000], false);
    expect(want).toEqual({ place: { level: 3, index: 5 }, value: null });
    cache.put(want!.place, 'f');
    expect(cache.size()).toBe(3);
    expect(cache.get({ level: 3, index: 0 })).toBe('a');
    expect(cache.get({ level: 3, index: 1 })).toBeNull();
    expect(cache.get({ level: 3, index: 2 })).toBe('c');
  });
});

describe('Rule 4: a begun window stays first across view changes', () => {
  it('returns the begun window even when the view moves to another level, until put finishes it', () => {
    const grid: WindowGrid = { domain: [0, 8192], width: 1024 };
    const cache = createWindows<string>(grid, 8, v => v === 'done');
    const farView: [number, number] = [0, 8192]; // level 0
    const deepView: [number, number] = [2000, 2500]; // level 4
    const first = cache.next(farView, false);
    expect(first).toEqual({ place: { level: 0, index: 0 }, value: null });
    cache.put(first!.place, 'part');

    // Even after zooming deep, `next` still gives the begun window first.
    expect(cache.next(deepView, false)).toEqual({ place: first!.place, value: 'part' });
    expect(cache.next(deepView, true)).toEqual({ place: first!.place, value: 'part' });

    // Once put finishes it, `next` moves on to the deep view's own level.
    cache.put(first!.place, 'done');
    const after = cache.next(deepView, false);
    expect(after?.place.level).toBe(levelFor(grid, deepView));
  });
});

describe('Rule 7: dropTouching compares made time including edges and begun windows', () => {
  it('drops windows touched by edge only, at a single point, and begun windows, while keeping untouched ones', () => {
    // width = 1024, domain = [0, 4096] -> at level 2, steps = 4096 -> 1 ms per step.
    // Window (2, 1): shown = [1024, 2048], made = [1020, 2052].
    // Window (2, 2): shown = [2048, 3072], made = [2044, 3076].
    // Window (2, 3): shown = [3072, 4096], made = [3068, 4100].
    const grid: WindowGrid = { domain: [0, 4096], width: 1024 };
    const cache = createWindows<string>(grid, 10, v => v !== 'part');
    const w1: WindowPlace = { level: 2, index: 1 };
    const w2: WindowPlace = { level: 2, index: 2 };
    const w3: WindowPlace = { level: 2, index: 3 };
    cache.put(w1, 'w1');
    cache.put(w2, 'w2');
    cache.put(w3, 'w3');

    // Touch w1 by its left edge only: [1021, 1023] is outside shown [1024, 2048] but inside made [1020, 2052].
    cache.dropTouching([1021, 1023]);
    expect(cache.size()).toBe(2);
    expect(cache.get(w1)).toBeNull();
    expect(cache.get(w2)).toBe('w2');

    // Touch w2 at a single point on its right made edge: 3076 (also inside w3's shown [3072, 4096]).
    // Instead test w2's left made edge: 2044 (does not touch w3 whose made starts at 3068).
    cache.dropTouching([2040, 2044]);
    expect(cache.size()).toBe(1);
    expect(cache.get(w2)).toBeNull();
    expect(cache.get(w3)).toBe('w3');

    // Not touching w3 at all: [0, 3067.9] leaves w3 intact.
    cache.dropTouching([0, 3067.9]);
    expect(cache.size()).toBe(1);
    expect(cache.get(w3)).toBe('w3');

    // A begun window touched by dropTouching is forgotten too.
    cache.put(w1, 'part');
    expect(cache.next([3100, 3900], false)).toEqual({ place: w1, value: 'part' });
    cache.dropTouching([1020, 1020]); // single point on w1's left made edge
    expect(cache.next([3100, 3900], false)?.place).not.toEqual(w1);

    // clear() resets everything.
    cache.clear();
    expect(cache.size()).toBe(0);
  });
});

describe('Whole-value rules 1 to 5', () => {
  it('whole rule 1: next treats non-whole values as unfinished, keeping them and handing them back', () => {
    const grid: WindowGrid = { domain: [0, 8192], width: 1024 };
    const view: [number, number] = [2500, 5600]; // own level 1: (1,0), (1,1); coarser level 0: (0,0)
    let sight = [0, 1];
    const whole = (rows: Set<number>) => sight.every(r => rows.has(r));
    const cache = createWindows<Set<number>>(grid, 10, whole);

    const v00 = new Set([0, 1, 2]);
    const v10 = new Set([0, 1]);
    const v11 = new Set([0, 1, 2]);
    cache.put({ level: 0, index: 0 }, v00);
    cache.put({ level: 1, index: 0 }, v10);
    cache.put({ level: 1, index: 1 }, v11);
    expect(cache.next(view, false)?.place.level).toBe(2);

    // Row 2 scrolls in: (1,0) is no longer whole, (0,0) and (1,1) still are.
    sight = [0, 1, 2];
    expect(cache.size()).toBe(3);
    expect(cache.next(view, false)).toEqual({ place: { level: 1, index: 0 }, value: v10 });

    // Row 2 scrolls back out: whole is re-evaluated, never remembered.
    sight = [0, 1];
    expect(cache.next(view, false)?.place.level).toBe(2);
  });

  it('whole rule 2: only put-unfinished is begun; scrolled-out-of-whole waits in list; begun becoming whole finishes it', () => {
    const grid: WindowGrid = { domain: [0, 8192], width: 1024 };
    const deepView: [number, number] = [2000, 2500]; // level 4
    let sight = [0];
    const whole = (rows: Set<number>) => sight.every(r => rows.has(r));
    const cache = createWindows<Set<number>>(grid, 10, whole);

    // Whole when put, then row 1 scrolls in -> NOT begun, waits its turn in the wanted list.
    const w0: WindowPlace = { level: 0, index: 0 };
    cache.put(w0, new Set([0]));
    sight = [0, 1];
    expect(cache.next(deepView, false)?.place.level).toBe(levelFor(grid, deepView));

    // Put unfinished -> BEGUN, given first regardless of view.
    const partial = new Set([0]);
    cache.put(w0, partial);
    expect(cache.next(deepView, false)).toEqual({ place: w0, value: partial });

    // Begun value becomes whole meanwhile (row 1 scrolls out) -> finished, next goes on with list.
    sight = [0];
    expect(cache.next(deepView, false)?.place.level).toBe(levelFor(grid, deepView));

    // Scrolling row 1 back in does not resurrect w0 as begun.
    sight = [0, 1];
    expect(cache.next(deepView, false)?.place.level).toBe(levelFor(grid, deepView));
  });

  it('whole rule 3: at most one begun window; putting another unfinished replaces it while keeping the earlier value', () => {
    const grid: WindowGrid = { domain: [0, 8192], width: 1024 };
    const deepView: [number, number] = [2000, 2500]; // level 4
    const sight = [0, 1];
    const whole = (rows: Set<number>) => sight.every(r => rows.has(r));
    const cache = createWindows<Set<number>>(grid, 10, whole);

    const wA: WindowPlace = { level: 0, index: 0 };
    const wB: WindowPlace = { level: 1, index: 1 };
    const valA = new Set([0]);
    const valB = new Set([1]);
    cache.put(wA, valA);
    cache.put(wB, valB);

    // wB replaced wA as the begun window.
    expect(cache.next(deepView, false)).toEqual({ place: wB, value: valB });

    // Finishing wB does not fall back to wA as begun.
    cache.put(wB, new Set([0, 1]));
    expect(cache.next(deepView, false)?.place.level).toBe(levelFor(grid, deepView));

    // wA's earlier partial value stayed kept and is handed back when wA's turn comes in the wanted list.
    expect(cache.size()).toBe(2);
    expect(cache.next([0, 8192], false)).toEqual({ place: wA, value: valA });
  });

  it('whole rule 4: after dropTouching or clear, next never hands back the dropped value even for the same place', () => {
    const grid: WindowGrid = { domain: [0, 4096], width: 1024 };
    const w1: WindowPlace = { level: 2, index: 1 }; // shown [1024, 2048], made [1020, 2052]
    const view: [number, number] = [1100, 1900];
    const whole = (rows: Set<number>) => rows.has(0) && rows.has(1);
    const cache = createWindows<Set<number>>(grid, 10, whole);

    const val1 = new Set([0]);
    cache.put(w1, val1);
    expect(cache.next(view, false)).toEqual({ place: w1, value: val1 });

    cache.dropTouching([1021, 1023]);
    expect(cache.next(view, false)).toEqual({ place: w1, value: null });

    const val2 = new Set([0]);
    cache.put(w1, val2);
    expect(cache.next(view, false)).toEqual({ place: w1, value: val2 });

    cache.clear();
    expect(cache.next(view, false)).toEqual({ place: w1, value: null });
  });

  it('whole rule 5: limit counts unfinished values and evicts an unpinned begun window longest-unused first, ending its begun state', () => {
    const grid: WindowGrid = { domain: [0, 8192], width: 1024 };
    const whole = (rows: Set<number>) => rows.has(0) && rows.has(1);
    const cache = createWindows<Set<number>>(grid, 2, whole);

    const wBegun: WindowPlace = { level: 3, index: 0 }; // shown [0, 1024]
    const wOther: WindowPlace = { level: 3, index: 1 }; // shown [1024, 2048]
    const wNew: WindowPlace = { level: 3, index: 5 }; // shown [5120, 6144]
    const valBegun = new Set([0]);

    cache.put(wBegun, valBegun);
    cache.put(wOther, new Set([0, 1]));
    expect(cache.size()).toBe(2);

    // Move wanted list to [5200, 6000] (does not include wBegun or wOther); wBegun is still begun for now.
    const view5: [number, number] = [5200, 6000];
    expect(cache.next(view5, false)).toEqual({ place: wBegun, value: valBegun });

    // Putting wNew exceeds most=2: wBegun is longest-unused and outside view5's list, so it is evicted and no longer begun.
    cache.put(wNew, new Set([0, 1]));
    expect(cache.size()).toBe(2);
    expect(cache.next(view5, false)?.place).not.toEqual(wBegun);
    expect(cache.next([100, 900], false)).toEqual({ place: wBegun, value: null });
  });
});

it('returns to the cap as soon as a smaller picture is shown', () => {
  const grid: WindowGrid = { domain: [0, 4096], width: 4096 };
  const cache = createWindows<number>(grid, 2, () => true);
  const wide = windowsIn(grid, 2, grid.domain);
  cache.show(wide);
  wide.forEach((place, index) => cache.put(place, index));
  expect(cache.size()).toBe(4);
  cache.show(wide.slice(0, 1));
  expect(cache.size()).toBe(2);
  expect(cache.get(wide[0]!)).toBe(0);
});
