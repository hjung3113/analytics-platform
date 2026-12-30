import { describe, expect, it } from 'vitest';
import { dragMark, markStep, markText, roundMark } from '../timelineMark';
import { markKey } from '../timelineKeys';

const origin = Date.UTC(2026, 11, 30, 12);
const view = [origin + 13, origin + 2_013] as const;
const geometry = { columns: 960, ratio: 2 };
const step = 10;
const middle = origin + 1_010;

describe('the marked time grid', () => {
  it.each([
    [2_000, 176, 100], [2_000, 2_400, 10], [10_000, 200, 1_000],
    [10_000, 201, 100], [2_000, 400, 100], [2_000, 401, 10],
    [2_000, 4_000, 10], [2_000, 4_001, 1],
    [172_800_000, 176, 1_000], [172_800_000, 2_400, 1_000],
  ])('uses the grid for %d ms in %d CSS px', (span, width, expected) => {
    const visible = [origin + 13, origin + 13 + span] as const;
    const raster = { columns: width * 2, ratio: 2 };
    expect(markStep(visible, raster)).toBe(expected);
    const from = roundMark(origin + span / 2, visible, expected);
    if (from === null) throw new Error('Expected a visible grid point');
    for (const code of ['ArrowLeft', 'ArrowRight', 'Shift+ArrowLeft', 'Shift+ArrowRight']) {
      const to = key(code, from, visible, raster)?.mark;
      if (to == null) throw new Error('Expected a keyboard move');
      expect(to % expected).toBe(0);
      expect(Math.abs(to - from) * width / span).toBeGreaterThanOrEqual(1);
      expect(Date.parse(markText(to, expected).replace(' ', 'T') + 'Z')).toBe(to);
    }
  });

  it.each([
    [0, 1_000, '12:00:00'], [0, 100, '12:00:00.0'], [200, 100, '12:00:00.2'],
    [10, 10, '12:00:00.01'], [7, 1_000, '12:00:00.007'], [7, 1, '12:00:00.007'],
  ])('uses the shared wall-clock form at offset %d and step %d', (offset, grid, clock) => {
    expect(markText(origin + offset, grid)).toBe('2026-12-30 ' + clock);
  });

  it('rounds and clamps to visible whole steps, including across the epoch', () => {
    expect(roundMark(-16, [-25, 16], 10)).toBe(-20);
    expect(roundMark(-50, [-25, 16], 10)).toBe(-20);
    expect(roundMark(50, [-25, 16], 10)).toBe(10);
    expect(roundMark(15.5, [15.1, 15.9], 1)).toBeNull();
  });

  it('drags relative to the grabbed time, clamped to the visible grid', () => {
    expect(dragMark(middle, 25, view, geometry)).toBe(origin + 1_110);
    expect(dragMark(middle, -400, view, geometry)).toBe(origin + 20);
    expect(dragMark(middle, 400, view, geometry)).toBe(origin + 2_010);
  });
});

function key(code: string, mark: number | null, visible = view, raster = geometry) {
  const shiftKey = code.startsWith('Shift+');
  return markKey({ code: shiftKey ? code.slice(6) : code, shiftKey }, visible, raster, mark);
}

describe('keys on the mark slider', () => {
  it.each([
    ['ArrowLeft', -step], ['ArrowDown', -step], ['ArrowRight', step], ['ArrowUp', step],
    ['Shift+ArrowLeft', -10 * step], ['Shift+ArrowRight', 10 * step],
    ['Home', -990], ['End', 1_000], ['Escape', null], ['Delete', null], ['Backspace', null],
  ])('handles %s', (code, offset) => {
    expect(key(code, middle)).toEqual({ mark: offset === null ? null : middle + offset });
  });

  it('starts an arrow in the middle and brings an offscreen mark to the nearer end', () => {
    expect(key('ArrowLeft', null)).toEqual({ mark: middle });
    expect(key('ArrowLeft', origin)).toEqual({ mark: origin + 20 });
    expect(key('ArrowLeft', origin + 3_000)).toEqual({ mark: origin + 2_010 });
    expect(key('ArrowRight', origin + 2_010)).toEqual({ mark: origin + 2_010 });
  });

  it.each([
    { code: 'ArrowLeft', ctrlKey: true }, { code: 'Home', metaKey: true },
    { code: 'Delete', altKey: true }, { code: 'ArrowRight', isComposing: true },
    { code: 'ArrowRight', keyCode: 229 }, { code: 'ArrowUp', shiftKey: true },
    { code: 'ArrowDown', shiftKey: true }, { code: 'Home', shiftKey: true },
    { code: 'KeyZ', ctrlKey: true }, { code: 'Equal', shiftKey: true }, { code: 'Minus' },
  ])('leaves %j to the chart', event => {
    expect(markKey(event, view, geometry, middle)).toBeUndefined();
  });
});
