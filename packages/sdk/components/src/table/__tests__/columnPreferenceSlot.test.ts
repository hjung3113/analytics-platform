import { describe, expect, it } from 'vitest';
import { adoptStored, editSlot, openSlot, type Preferences } from '../useColumnPreferences';

const owner = { controller: null, rawKey: 'table', localKey: 'platform:columns:v1:anon:table' };
const declared: Preferences = { sizing: {}, visibility: {}, pinning: { left: ['initial'], right: [] }, order: [] };
const stored = { sizing: { a: 146, b: 30 }, visibility: { a: false } };
const storedPreferences = { ...declared, sizing: { a: 146 }, visibility: { a: false } };

describe('column preference slot transitions', () => {
  it('opens an untouched slot from the new owner’s browser value or defaults', () => {
    expect(openSlot(owner, storedPreferences)).toEqual({
      owner, tableKey: null, baseline: null, touched: false, value: storedPreferences,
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
