import { describe, expect, it } from 'vitest';
import { actionOf, chartKeymap, conflictsOf, readChartKeys, type ChartKeys } from '../chartKeymap';

describe('readChartKeys (section 5 table)', () => {
  it('round-trips the legacy undo choice without assigning it to a key', () => {
    const stored = { v: 1, set: 'letters', own: { 'view.back': 'Shift+KeyB' } };
    const loaded = readChartKeys(JSON.parse(JSON.stringify(readChartKeys(stored))));
    expect(loaded).toEqual(stored);
    expect(actionOf(chartKeymap(loaded), { kind: 'key', code: 'KeyB', shiftKey: true })).toBeNull();
  });

  it.each([undefined, null, 'ctrl', 123, []])('absent or unreadable value (%o) gives default ctrl set', (raw) => {
    expect(readChartKeys(raw)).toEqual({ v: 1, set: 'ctrl' });
  });

  it('preserves unknown action ids for write-back without using them in the keymap', () => {
    const read = readChartKeys({
      v: 1,
      set: 'ctrl',
      own: { 'future.action': 'Shift+KeyQ', 'future.off': null, 'view.all': 'Shift+KeyB' },
    });
    expect(read).toEqual({
      v: 1,
      set: 'ctrl',
      own: { 'future.action': 'Shift+KeyQ', 'future.off': null, 'view.all': 'Shift+KeyB' },
    });
    const map = chartKeymap(read);
    expect(map.bindings.get('view.all')).toBe('Shift+KeyB');
    expect(map.bindings.has('future.action' as never)).toBe(false);
  });

  it('preserves constructor, prototype and __proto__ as unknown action ids through JSON round-trip', () => {
    const input = JSON.parse(
      '{"v":1,"set":"letters","own":{"constructor":"KeyQ","prototype":null,"__proto__":"KeyB","view.all":"Shift+KeyB"}}',
    );
    const read = readChartKeys(input);
    expect(read.own).toBeDefined();
    expect(Object.getPrototypeOf(read.own)).toBe(Object.prototype);
    expect(Object.hasOwn(read.own!, 'constructor')).toBe(true);
    expect(Object.hasOwn(read.own!, 'prototype')).toBe(true);
    expect(Object.hasOwn(read.own!, '__proto__')).toBe(true);
    expect(read.own!['constructor']).toBe('KeyQ');
    expect(read.own!['prototype']).toBeNull();
    expect(Object.getOwnPropertyDescriptor(read.own!, '__proto__')?.value).toBe('KeyB');

    const roundTripped = JSON.parse(JSON.stringify(read)) as ChartKeys;
    expect(Object.hasOwn(roundTripped.own!, 'constructor')).toBe(true);
    expect(Object.hasOwn(roundTripped.own!, 'prototype')).toBe(true);
    expect(Object.hasOwn(roundTripped.own!, '__proto__')).toBe(true);
    expect(roundTripped.own!['constructor']).toBe('KeyQ');
    expect(roundTripped.own!['prototype']).toBeNull();
    expect(Object.getOwnPropertyDescriptor(roundTripped.own!, '__proto__')?.value).toBe('KeyB');
    expect(roundTripped.own!['view.all']).toBe('Shift+KeyB');

    const map = chartKeymap(read);
    expect(map.bindings.get('view.all')).toBe('Shift+KeyB');
  });

  it('drops unreadable or refused bindings per action so only those fall back to set defaults', () => {
    const read = readChartKeys({
      v: 1,
      set: 'ctrl',
      own: {
        'time.zoom': 'Wheel', // refused: plain wheel
        'rows.zoom': 'Mod+KeyK', // refused: wrong takes + platform
        'rows.taller': 'Mod+KeyZ', // refused: platform
        'view.all': 'KeyF', // valid
        'time.pan': null, // valid: explicitly disabled
        'time.zoomIn': 42, // unreadable
      },
    });
    expect(read).toEqual({
      v: 1,
      set: 'ctrl',
      own: { 'view.all': 'KeyF', 'time.pan': null },
    });
    const map = chartKeymap(read);
    expect(map.bindings.get('time.zoom')).toBe('Mod+Wheel');
    expect(map.bindings.get('rows.zoom')).toBe('Mod+Shift+Wheel');
    expect(map.bindings.get('rows.taller')).toBe('Shift+ArrowUp');
    expect(map.bindings.get('view.all')).toBe('KeyF');
    expect(map.bindings.get('time.pan')).toBeNull();
  });

  it.each(['Shift+Plus', 'Mod+Shift+Plus', 'Shift+Alt+Plus'])(
    'drops stored %s because Shift never distinguishes Plus',
    (stored) => {
      const read = readChartKeys({ v: 1, set: 'ctrl', own: { 'view.all': stored } });
      expect(read).toEqual({ v: 1, set: 'ctrl' });
    },
  );

  it.each([
    { v: 2, set: 'letters', own: { 'view.all': 'Shift+KeyB' } },
    { v: 0, set: 'letters' },
    { set: 'letters' },
    { v: 1, set: 'unknown' },
    { v: 1, set: 'letters', own: ['not-a-record'] },
  ])('a different v or bad shape (%o) gives defaults whole', (raw) => {
    expect(readChartKeys(raw)).toEqual({ v: 1, set: 'ctrl' });
  });
});

describe('chartKeymap and conflictsOf', () => {
  it('lets a person own choice win over a set default and records the lost default', () => {
    const keys: ChartKeys = { v: 1, set: 'ctrl', own: { 'both.zoom': 'Mod+Wheel' } };
    const { bindings, lost } = chartKeymap(keys);
    expect(bindings.get('both.zoom')).toBe('Mod+Wheel');
    expect(bindings.get('time.zoom')).toBeNull();
    expect(lost.get('time.zoom')).toBe('both.zoom');
    expect(lost.size).toBe(1);
  });

  it('lets the earlier action in CHART_ACTIONS win between two own choices', () => {
    const keys: ChartKeys = {
      v: 1,
      set: 'ctrl',
      own: { 'both.zoom': 'Alt+Wheel', 'rows.zoom': 'Alt+Wheel' },
    };
    const { bindings, lost } = chartKeymap(keys);
    expect(bindings.get('rows.zoom')).toBe('Alt+Wheel');
    expect(bindings.get('both.zoom')).toBeNull();
    expect(lost.get('both.zoom')).toBe('rows.zoom');
  });

  it('lists other actions currently holding a binding via conflictsOf', () => {
    const keys: ChartKeys = { v: 1, set: 'ctrl' };
    expect(conflictsOf(keys, 'both.zoom', 'Mod+Wheel')).toEqual(['time.zoom']);
    expect(conflictsOf(keys, 'time.zoom', 'Mod+Wheel')).toEqual([]);
    expect(conflictsOf(keys, 'both.zoom', 'Alt+Wheel')).toEqual([]);
    expect(conflictsOf(keys, 'both.zoom', null)).toEqual([]);
  });
});

describe('actionOf', () => {
  const ctrlMap = chartKeymap({ v: 1, set: 'ctrl' });
  const lettersMap = chartKeymap({ v: 1, set: 'letters' });

  it('reads keys by physical code, not character (Korean IME or shifted Plus)', () => {
    const koreanMap = chartKeymap({ v: 1, set: 'ctrl', own: { 'view.all': 'Shift+KeyB' } });
    expect(actionOf(koreanMap, { kind: 'key', code: 'KeyB', key: 'ㅠ', shiftKey: true })).toBe('view.all');
    // Equal with or without Shift, and NumpadAdd, all mean Plus
    expect(actionOf(ctrlMap, { kind: 'key', code: 'Equal', key: '=', shiftKey: false })).toBe('time.zoomIn');
    expect(actionOf(ctrlMap, { kind: 'key', code: 'Equal', key: '+', shiftKey: true })).toBe('time.zoomIn');
    expect(actionOf(ctrlMap, { kind: 'key', code: 'NumpadAdd', key: '+', shiftKey: false })).toBe('time.zoomIn');
    expect(actionOf(ctrlMap, { kind: 'key', code: 'NumpadAdd', key: '+', shiftKey: true })).toBe('time.zoomIn');
    // Alt+Plus matches shifted NumpadAdd and shifted Equal equally
    const altPlusMap = chartKeymap({ v: 1, set: 'ctrl', own: { 'view.all': 'Alt+Plus' } });
    expect(actionOf(altPlusMap, { kind: 'key', code: 'NumpadAdd', shiftKey: true, altKey: true })).toBe('view.all');
    expect(actionOf(altPlusMap, { kind: 'key', code: 'Equal', shiftKey: true, altKey: true })).toBe('view.all');
    // International key code dispatch
    const intlMap = chartKeymap({ v: 1, set: 'ctrl', own: { 'view.all': 'IntlBackslash' } });
    expect(actionOf(intlMap, { kind: 'key', code: 'IntlBackslash', key: '<' })).toBe('view.all');
    // Minus and NumpadSubtract both mean Minus
    expect(actionOf(ctrlMap, { kind: 'key', code: 'Minus', key: '-', shiftKey: false })).toBe('time.zoomOut');
    expect(actionOf(ctrlMap, { kind: 'key', code: 'NumpadSubtract', key: '-', shiftKey: false })).toBe('time.zoomOut');
    // Shift+ArrowUp / Shift+ArrowDown
    expect(actionOf(ctrlMap, { kind: 'key', code: 'ArrowUp', key: 'ArrowUp', shiftKey: true })).toBe('rows.taller');
    expect(actionOf(ctrlMap, { kind: 'key', code: 'ArrowDown', key: 'ArrowDown', shiftKey: true })).toBe('rows.shorter');
  });

  it('returns null for key events during IME composition', () => {
    expect(actionOf(ctrlMap, { kind: 'key', code: 'ArrowUp', shiftKey: true, isComposing: true })).toBeNull();
    expect(actionOf(ctrlMap, { kind: 'key', code: 'Equal', keyCode: 229 })).toBeNull();
  });

  it('never matches when extra modifiers are held', () => {
    expect(actionOf(ctrlMap, { kind: 'key', code: 'ArrowUp', shiftKey: true, altKey: true })).toBeNull();
    expect(actionOf(ctrlMap, { kind: 'key', code: 'Equal', ctrlKey: true })).toBeNull();
    expect(actionOf(ctrlMap, { kind: 'key', code: 'Minus', shiftKey: true })).toBeNull();
    expect(actionOf(ctrlMap, { kind: 'drag', shiftKey: true, altKey: true })).toBeNull();
    expect(actionOf(ctrlMap, { kind: 'wheel', ctrlKey: true, altKey: true })).toBeNull();
  });

  it('matches wheel and drag bindings in ctrl and letters sets including held letters', () => {
    expect(actionOf(ctrlMap, { kind: 'wheel', ctrlKey: true })).toBe('time.zoom');
    expect(actionOf(ctrlMap, { kind: 'wheel', metaKey: true })).toBe('time.zoom');
    expect(actionOf(ctrlMap, { kind: 'wheel', ctrlKey: true, shiftKey: true })).toBe('rows.zoom');
    expect(actionOf(ctrlMap, { kind: 'wheel', shiftKey: true })).toBe('time.pan');
    expect(actionOf(ctrlMap, { kind: 'wheel' })).toBeNull();

    expect(actionOf(lettersMap, { kind: 'wheel' }, 'KeyX')).toBe('time.zoom');
    expect(actionOf(lettersMap, { kind: 'wheel' }, 'KeyY')).toBe('rows.zoom');
    expect(actionOf(lettersMap, { kind: 'wheel' }, 'KeyZ')).toBe('both.zoom');
    expect(actionOf(lettersMap, { kind: 'wheel', shiftKey: true }, null)).toBe('time.pan');

    expect(actionOf(ctrlMap, { kind: 'drag' })).toBe('range.pick');
    expect(actionOf(ctrlMap, { kind: 'drag', shiftKey: true })).toBe('view.drag');
    expect(actionOf(ctrlMap, { kind: 'drag', button: 2 })).toBeNull();
  });

  it('keeps trackpad pinch (ctrlKey wheel alone) as time.zoom unless another action owns Mod+Wheel', () => {
    // In letters set, time.zoom is KeyX+Wheel, nobody owns Mod+Wheel -> pinch stays time.zoom
    expect(actionOf(lettersMap, { kind: 'wheel', ctrlKey: true })).toBe('time.zoom');
    // metaKey alone is not a trackpad pinch
    expect(actionOf(lettersMap, { kind: 'wheel', metaKey: true })).toBeNull();
    // Even if time.zoom is explicitly disabled, pinch stays time.zoom when nobody owns Mod+Wheel
    const disabledZoom = chartKeymap({ v: 1, set: 'ctrl', own: { 'time.zoom': null } });
    expect(actionOf(disabledZoom, { kind: 'wheel', ctrlKey: true })).toBe('time.zoom');
    // When another action claims Mod+Wheel, that action wins
    const reassigned = chartKeymap({ v: 1, set: 'ctrl', own: { 'both.zoom': 'Mod+Wheel' } });
    expect(actionOf(reassigned, { kind: 'wheel', ctrlKey: true })).toBe('both.zoom');
    // Holding an unrelated letter still falls back to time.zoom or the Mod+Wheel owner
    expect(actionOf(lettersMap, { kind: 'wheel', ctrlKey: true }, 'KeyQ')).toBe('time.zoom');
    expect(actionOf(reassigned, { kind: 'wheel', ctrlKey: true }, 'KeyQ')).toBe('both.zoom');
    // No letter is held with Mod, so a stored binding of both is refused and the default of the set stands
    const heldMod = chartKeymap({ v: 1, set: 'ctrl', own: { 'rows.zoom': 'Mod+KeyQ+Wheel' } });
    expect(heldMod.bindings.get('rows.zoom')).toBe('Mod+Shift+Wheel');
  });
});
