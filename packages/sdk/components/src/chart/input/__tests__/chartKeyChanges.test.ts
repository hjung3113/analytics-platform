import { describe, expect, it } from 'vitest';
import {
  changedChartKeys, chartKeymap, chooseChartKeySet, conflictsOf, hasChartKeyChoices, overlaps, readChartKeys, resetChartKeys, takeChartKey,
  turnOffChartKey, wantedBinding, type ChartKeys,
} from '../chartKeymap';
import type { ChartActionId } from '../chartActions';

const chooseChartKey = (keys: ChartKeys, id: ChartActionId, binding: string) => takeChartKey(keys, id, binding).keys;
const resetChartKey = (keys: ChartKeys, id: ChartActionId) => takeChartKey(keys, id, null).keys;

const ctrl: ChartKeys = { v: 1, set: 'ctrl' };
const letters: ChartKeys = { v: 1, set: 'letters' };
const UNKNOWN = JSON.parse('{"future.action":"Shift+KeyQ","future.off":null,"__proto__":"KeyB"}') as Record<string, string | null>;
const kept = (keys: ChartKeys) => Object.entries(keys.own ?? {});

describe('overlap', () => {
  it.each([
    ['Mod+Wheel', 'Mod+Wheel', true],
    ['KeyZ', 'KeyZ+Wheel', true],
    ['KeyZ', 'KeyZ+Drag', true],
    ['Shift+KeyZ', 'Shift+KeyZ+Wheel', true],
    ['Shift+Alt+KeyZ', 'Shift+Alt+KeyZ+Drag', true],
    ['Shift+KeyZ', 'KeyZ+Wheel', false],
    ['KeyZ', 'Alt+KeyZ+Wheel', false],
    ['KeyX', 'KeyZ+Wheel', false],
    ['Mod+KeyB', 'Mod+KeyB+Wheel', false],
    ['Mod+KeyB', 'KeyB+Wheel', false],
    ['KeyB', 'Mod+KeyB+Wheel', false],
    ['KeyZ+Wheel', 'KeyZ+Drag', false],
    ['KeyZ', 'Mod+Wheel', false],
    ['Digit1', 'KeyZ+Wheel', false],
  ])('%s and %s: %s, from both sides', (a, b, expected) => {
    expect(overlaps(a, b)).toBe(expected);
    expect(overlaps(b, a)).toBe(expected);
  });

  it('turns off the default under a key of its letter, and says which one won', () => {
    const { bindings, lost } = chartKeymap({ ...letters, own: { 'view.all': 'KeyZ' } });
    expect(bindings.get('view.all')).toBe('KeyZ');
    expect(bindings.get('both.zoom')).toBeNull();
    expect(lost.get('both.zoom')).toBe('view.all');
  });

  it('gives the letter to the earlier action between two own choices', () => {
    const { bindings, lost } = chartKeymap({ ...ctrl, own: { 'view.all': 'KeyZ', 'both.zoom': 'KeyZ+Wheel' } });
    expect(bindings.get('both.zoom')).toBe('KeyZ+Wheel');
    expect(lost.get('view.all')).toBe('both.zoom');
  });

  it('names every action a letter overlaps with, also after losing to them', () => {
    const keys: ChartKeys = { ...letters, own: { 'view.drag': 'KeyZ+Drag', 'rows.shorter': 'KeyZ', 'both.zoom': 'KeyZ+Wheel' } };
    expect(conflictsOf(keys, 'view.all', 'KeyZ')).toEqual(['both.zoom', 'view.drag']);
    expect(chartKeymap(keys).bindings.get('rows.shorter')).toBeNull();
    expect(conflictsOf(keys, 'rows.shorter', wantedBinding(keys, 'rows.shorter'))).toEqual(['both.zoom', 'view.drag']);
  });
});

describe('changing the keys', () => {
  it('stores a free binding, and removes the choice when it is the default of the set', () => {
    const changed = chooseChartKey(ctrl, 'time.zoom', 'Alt+Wheel');
    expect(changed).toEqual({ ...ctrl, own: { 'time.zoom': 'Alt+Wheel' } });
    expect(ctrl).toEqual({ v: 1, set: 'ctrl' });
    expect(chooseChartKey(changed, 'time.zoom', 'Mod+Wheel')).toEqual(ctrl);
  });

  it('leaves an action that had the binding by default unwritten, so it comes back by itself', () => {
    const taken = chooseChartKey(ctrl, 'both.zoom', 'Mod+Wheel');
    expect(taken).toEqual({ ...ctrl, own: { 'both.zoom': 'Mod+Wheel' } });
    expect(chartKeymap(taken).lost.get('time.zoom')).toBe('both.zoom');
    expect(chartKeymap(resetChartKey(taken, 'both.zoom')).bindings.get('time.zoom')).toBe('Mod+Wheel');
    expect(chartKeymap(chooseChartKey(taken, 'both.zoom', 'Alt+Wheel')).bindings.get('time.zoom')).toBe('Mod+Wheel');
  });

  it('turns off every other action that had the binding by its own choice', () => {
    const keys: ChartKeys = { ...ctrl, own: { 'rows.zoom': 'KeyB+Wheel', 'view.drag': 'KeyB+Drag' } };
    const next = chooseChartKey(keys, 'view.all', 'KeyB');
    expect(next.own).toEqual({ 'rows.zoom': null, 'view.drag': null, 'view.all': 'KeyB' });
    expect(chartKeymap(next).bindings.get('view.all')).toBe('KeyB');
  });

  it('gives the binding to the chosen action even where another own choice was waiting for it', () => {
    const keys: ChartKeys = { ...ctrl, own: { 'time.zoom': 'Alt+Wheel', 'rows.zoom': 'Alt+Wheel' } };
    const next = chooseChartKey(keys, 'both.zoom', 'Alt+Wheel');
    expect(chartKeymap(next).bindings.get('both.zoom')).toBe('Alt+Wheel');
    expect(next.own).toEqual({ 'time.zoom': null, 'rows.zoom': null, 'both.zoom': 'Alt+Wheel' });
  });

  it('names what goes off: holders by choice or by default and waiting choices, not a default that is off already', () => {
    expect(takeChartKey({ ...ctrl, own: { 'time.zoom': 'Alt+Wheel', 'rows.zoom': 'Alt+Wheel' } }, 'both.zoom', 'Alt+Wheel').off).toEqual(['time.zoom', 'rows.zoom']);
    expect(takeChartKey(ctrl, 'both.zoom', 'Mod+Wheel').off).toEqual(['time.zoom']);
    expect(takeChartKey({ ...ctrl, own: { 'both.zoom': 'Mod+Wheel' } }, 'time.pan', 'Mod+Wheel').off).toEqual(['both.zoom']);
    expect(takeChartKey(ctrl, 'both.zoom', 'Alt+Wheel').off).toEqual([]);
  });

  it('says which binding a reset takes', () => {
    expect(takeChartKey(letters, 'time.zoom', null).binding).toBe('KeyX+Wheel');
    expect(takeChartKey(ctrl, 'both.zoom', null).binding).toBeNull();
  });

  it('has choices to reset also where one equals the default, but not for an id it does not know', () => {
    expect(hasChartKeyChoices({ ...letters, own: { 'time.zoom': 'KeyX+Wheel' } })).toBe(true);
    expect(hasChartKeyChoices({ ...ctrl, own: { 'both.zoom': null } })).toBe(true);
    expect(hasChartKeyChoices({ ...ctrl, own: { 'future.off': null } })).toBe(false);
  });

  it('turns an action off, also where the set has it off', () => {
    expect(turnOffChartKey(ctrl, 'time.zoom')).toEqual({ ...ctrl, own: { 'time.zoom': null } });
    expect(turnOffChartKey({ ...ctrl, own: { 'both.zoom': 'Alt+Wheel' } }, 'both.zoom')).toEqual({ ...ctrl, own: { 'both.zoom': null } });
  });

  it('resets one action by removing its choice', () => {
    expect(resetChartKey({ ...ctrl, own: { 'time.zoom': null, 'view.all': 'KeyF' } }, 'time.zoom')).toEqual({ ...ctrl, own: { 'view.all': 'KeyF' } });
    expect(resetChartKey({ ...ctrl, own: { 'both.zoom': 'Alt+Wheel' } }, 'both.zoom')).toEqual(ctrl);
  });

  it('takes the default back from the own choice that uses it', () => {
    const keys: ChartKeys = { ...ctrl, own: { 'time.zoom': 'Alt+Wheel', 'both.zoom': 'Mod+Wheel' } };
    expect(conflictsOf(keys, 'time.zoom', 'Mod+Wheel')).toEqual(['both.zoom']);
    const next = resetChartKey(keys, 'time.zoom');
    expect(next).toEqual({ ...ctrl, own: { 'both.zoom': null } });
    expect(chartKeymap(next).bindings.get('time.zoom')).toBe('Mod+Wheel');
  });

  it('keeps the choices when the set changes, also one that is the default there', () => {
    const keys: ChartKeys = { ...ctrl, own: { 'time.zoom': 'KeyX+Wheel', 'view.all': 'KeyF' } };
    const next = chooseChartKeySet(keys, 'letters');
    expect(next).toEqual({ ...letters, own: keys.own });
    expect(changedChartKeys(next)).toEqual(['view.all']);
    expect(changedChartKeys(chooseChartKeySet(next, 'ctrl'))).toEqual(['time.zoom', 'view.all']);
  });

  it('resets all in the set that is in use', () => {
    expect(resetChartKeys({ ...letters, own: { 'time.zoom': null, 'view.all': 'KeyF' } })).toEqual(letters);
    expect(resetChartKeys({ ...letters, own: { 'time.zoom': null, 'future.off': null } })).toEqual({ ...letters, own: { 'future.off': null } });
  });

  it.each([
    ['choose', (keys: ChartKeys) => chooseChartKey(keys, 'view.all', 'KeyF')],
    ['choose the default', (keys: ChartKeys) => chooseChartKey(keys, 'time.zoom', 'Mod+Wheel')],
    ['turn off', (keys: ChartKeys) => turnOffChartKey(keys, 'time.zoom')],
    ['reset one', (keys: ChartKeys) => resetChartKey(keys, 'time.zoom')],
    ['reset all', resetChartKeys],
    ['change the set', (keys: ChartKeys) => chooseChartKeySet(keys, 'letters')],
  ])('keeps the ids this version does not know: %s', (_, change) => {
    const own = Object.fromEntries([...Object.entries(UNKNOWN), ['time.zoom', 'Alt+Wheel']]) as Record<string, string | null>;
    const next = change(readChartKeys({ v: 1, set: 'ctrl', own }));
    for (const entry of Object.entries(UNKNOWN)) expect(kept(next)).toContainEqual(entry);
  });
});
