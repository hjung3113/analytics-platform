import { describe, expect, it } from 'vitest';
import { adoptStored, applyEdit, diffPreferences, editSlot, openSlot, type PreferencePatch, type Preferences } from '../useColumnPreferences';

const owner = { controller: null, localKey: 'platform:columns:v1:anon:table' };
const declared: Preferences = { sizing: {}, visibility: {}, pinning: { left: ['initial'], right: [] }, order: [] };
const stored = { sizing: { a: 146, b: 30 }, visibility: { a: false } };
const storedPreferences = { ...declared, sizing: { a: 146 }, visibility: { a: false } };
const storedGroups = { basis: 'B1', items: [{ id: 'G1', label: 'Saved', members: ['a', 'b'] }] };

describe('column preference slot transitions', () => {
  it('opens an untouched slot from the new owner’s browser value or defaults', () => {
    expect(openSlot(owner, storedPreferences)).toEqual({
      owner, baseline: null, touched: false, value: storedPreferences,
    });
  });

  it('sanitizes a new stored value using the declared fallback', () => {
    const slot = openSlot(owner, declared);
    const adopted = adoptStored(slot, stored, declared);
    expect(adopted.value).toEqual(storedPreferences);
    expect(adopted.baseline).toBe(JSON.stringify(stored));
    expect(slot.value).toBe(declared);
  });

  it('keeps the slot when the stored snapshot is unchanged', () => {
    const slot = adoptStored(openSlot(owner, declared), stored, declared);
    expect(adoptStored(slot, { ...stored }, declared)).toBe(slot);
  });

  it('records a later baseline while keeping an edited value', () => {
    const local = { ...declared, order: ['b', 'a'] };
    const edited = editSlot(openSlot(owner, declared), () => local);
    const adopted = adoptStored(edited, stored, declared);
    expect(adopted.baseline).toBe(JSON.stringify(stored));
    expect(adopted.value).toBe(local);
  });

  it('applies a user update to the current value and marks the slot touched', () => {
    const slot = openSlot(owner, storedPreferences);
    const edited = editSlot(slot, prev => ({ ...prev, sizing: { ...prev.sizing, b: 114 } }));
    expect(edited.value.sizing).toEqual({ a: 146, b: 114 });
    expect(edited.touched).toBe(true);
    expect(slot.touched).toBe(false);
    expect(slot.value.sizing).toEqual({ a: 146 });
  });

  it('keeps an untouched slot when the user update is a no-op', () => {
    const slot = openSlot(owner, declared);
    expect(editSlot(slot, value => value)).toBe(slot);
  });
});

describe('applyEdit and diffPreferences (C3)', () => {
  const base: Preferences = {
    sizing: { a: 100, b: 140 },
    visibility: { c: false, d: true },
    pinning: { left: ['c', 'b'], right: [] },
    order: ['c', 'b', 'a', 'd'],
    groups: storedGroups,
  };

  it('sets and removes width and visibility per column id', () => {
    const patch = diffPreferences(
      { ...declared, sizing: { a: 100, b: 140 }, visibility: { c: false } },
      { ...declared, sizing: { a: 120, e: 180 }, visibility: { d: false } },
    )!;
    expect(patch).toEqual({
      kind: 'patch',
      sizing: { a: 120, e: 180, b: null },
      visibility: { d: false, c: null },
    });
    const once = applyEdit(base, patch);
    expect(once.sizing).toEqual({ a: 120, e: 180 });
    expect(once.visibility).toEqual({ d: false });
    expect(applyEdit(once, patch)).toEqual(once);
  });

  it('adds and removes left pins while keeping stored order and putting added ids after', () => {
    const patch: PreferencePatch = { kind: 'patch', pinning: { add: ['a', 'd'], remove: ['b'], after: ['c', 'a', 'd'], reordered: false } };
    const once = applyEdit(base, patch);
    expect(once.pinning).toEqual({ left: ['c', 'a', 'd'], right: [] });
    expect(applyEdit(once, patch)).toEqual(once);
  });

  it.each([
    [['score', 'qty'], ['line', 'score', 'qty']],
    [['score', 'other', 'qty'], ['line', 'score', 'other', 'qty']],
  ])('keeps Line first when rebased over %j', (current, expected) => {
    const patch = diffPreferences(
      { ...base, pinning: { left: ['score', 'qty'], right: [] } },
      { ...base, pinning: { left: ['line', 'score', 'qty'], right: [] } },
    )!;
    const once = applyEdit({ ...base, pinning: { left: current, right: [] } }, patch);
    expect(once.pinning.left).toEqual(expected);
    expect(applyEdit(once, patch)).toEqual(once);
  });

  it('applies a pure pin reorder among the slots of the pins the person saw', () => {
    const patch = diffPreferences(
      { ...base, pinning: { left: ['score', 'qty'], right: [] } },
      { ...base, pinning: { left: ['qty', 'score'], right: [] } },
    );
    expect(patch).not.toBeNull();
    const once = applyEdit({ ...base, pinning: { left: ['score', 'other', 'qty'], right: [] } }, patch!);
    expect(once.pinning.left).toEqual(['qty', 'other', 'score']);
    expect(applyEdit(once, patch!)).toEqual(once);
  });

  it('replaces column order and groups as a whole when changed, and clears groups on null', () => {
    const nextGroups = { basis: 'B1', items: [{ id: 'G2', label: 'New', members: ['a'] }] };
    const setPatch: PreferencePatch = { kind: 'patch', order: ['a', 'b', 'c', 'd'], groups: nextGroups };
    const setOnce = applyEdit(base, setPatch);
    expect(setOnce.order).toEqual(['a', 'b', 'c', 'd']);
    expect(setOnce.groups).toEqual(nextGroups);
    expect(applyEdit(setOnce, setPatch)).toEqual(setOnce);

    const clearPatch: PreferencePatch = { kind: 'patch', groups: null };
    const cleared = applyEdit(setOnce, clearPatch);
    expect(cleared).not.toHaveProperty('groups');
    expect(applyEdit(cleared, clearPatch)).toEqual(cleared);
  });

  it.each([false, true])('applies reset patch idempotently (keepGroups=%s)', keepGroups => {
    const resetPatch: PreferencePatch = { kind: 'reset', keepGroups, fallback: declared };
    const once = applyEdit(base, resetPatch);
    expect(once).toEqual(keepGroups ? { ...declared, groups: storedGroups } : declared);
    expect(applyEdit(once, resetPatch)).toEqual(once);
  });
});
