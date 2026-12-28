import { describe, expect, it } from 'vitest';
import { CHART_ACTIONS, CHART_KEY_SETS, chartActionById } from '../chartActions';
import { refusal } from '../chartBinding';

describe('CHART_ACTIONS', () => {
  it('declares the 12 actions from the controls design with ko/en labels and both sets', () => {
    expect(CHART_ACTIONS.map((a) => a.id)).toEqual([
      'time.zoom',
      'rows.zoom',
      'both.zoom',
      'time.pan',
      'range.pick',
      'view.drag',
      'time.zoomIn',
      'time.zoomOut',
      'rows.taller',
      'rows.shorter',
      'view.back',
      'view.all',
    ]);
    expect(CHART_KEY_SETS).toEqual(['ctrl', 'letters']);

    for (const action of CHART_ACTIONS) {
      expect(action.label.ko.length).toBeGreaterThan(0);
      expect(action.label.en.length).toBeGreaterThan(0);
      expect(chartActionById(action.id)).toBe(action);
    }
  });

  it('gives every default binding in both sets an allowed binding with no internal duplicates', () => {
    for (const set of CHART_KEY_SETS) {
      const seen = new Set<string>();
      for (const action of CHART_ACTIONS) {
        const binding = action.defaults[set];
        if (binding === null) continue;
        expect(refusal(binding, action.takes), `${set}:${action.id}:${binding}`).toBeNull();
        expect(seen.has(binding), `duplicate ${set}:${binding}`).toBe(false);
        seen.add(binding);
      }
    }
  });

  it('pins the expected defaults for ctrl and letters sets', () => {
    expect(chartActionById('time.zoom').defaults).toEqual({ ctrl: 'Mod+Wheel', letters: 'KeyX+Wheel' });
    expect(chartActionById('rows.zoom').defaults).toEqual({ ctrl: 'Mod+Shift+Wheel', letters: 'KeyY+Wheel' });
    expect(chartActionById('both.zoom').defaults).toEqual({ ctrl: null, letters: 'KeyZ+Wheel' });
    expect(chartActionById('time.pan').defaults).toEqual({ ctrl: 'Shift+Wheel', letters: 'Shift+Wheel' });
    expect(chartActionById('range.pick').defaults).toEqual({ ctrl: 'Drag', letters: 'Drag' });
    expect(chartActionById('view.drag').defaults).toEqual({ ctrl: 'Shift+Drag', letters: 'Shift+Drag' });
    expect(chartActionById('time.zoomIn').defaults).toEqual({ ctrl: 'Plus', letters: 'Plus' });
    expect(chartActionById('time.zoomOut').defaults).toEqual({ ctrl: 'Minus', letters: 'Minus' });
    expect(chartActionById('rows.taller').defaults).toEqual({ ctrl: 'Shift+ArrowUp', letters: 'Shift+ArrowUp' });
    expect(chartActionById('rows.shorter').defaults).toEqual({ ctrl: 'Shift+ArrowDown', letters: 'Shift+ArrowDown' });
    expect(chartActionById('view.back').defaults).toEqual({ ctrl: 'Shift+KeyZ', letters: 'Shift+KeyZ' });
    expect(chartActionById('view.all').defaults).toEqual({ ctrl: null, letters: null });
  });
});
