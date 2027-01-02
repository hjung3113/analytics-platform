import { describe, expect, it } from 'vitest';
import { emptyGlobal, type SavedViewSupport } from '@ap/contracts';
import { testSavedView } from '../../testing';
import { judgeSelection, type SelectionArrival } from '../selection-judgement';

const entry = {};
const initialArrival = {};
const binding = {};
const scope = 'MEM';
const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: [], pageKeys: ['level', 'filter'] };
const view = testSavedView({ id: 'a', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [] });
const selected = { id: view.id, view, binding };
const applied = { global: { ...emptyGlobal, scopeId: scope }, page: [] };
const traversal = { departureMenuId: 'home', departureScopeId: scope };
const arrival: SelectionArrival = {
  state: { entry, arrival: initialArrival, traversal: { kind: 'none' } },
  entry, arrival: initialArrival, scope, traversal: null, resumed: false, list: 'ready', sidebar: 'none', drillPath: new Set(['level']), anchor: null, menu: null,
};

describe('judgeSelection', () => {
  it.each([
    ['same Scope', traversal, 'keep'],
    ['other Scope', { ...traversal, departureScopeId: 'FDRY' }, 'clear'],
    ['other menu', { ...traversal, departureMenuId: 'other' }, 'clear'],
  ] as const)('compares drill-only changes on accepted traversal from %s', (_label, from, kind) => {
    const page: [string, string][] = [['level', 'parent']];
    expect(judgeSelection(selected, { ...applied, page }, support, { ...arrival, traversal: from }).kind).toBe(kind);
  });

  it('clears on a non-drill mismatch even without the list', () => {
    expect(judgeSelection(selected, { ...applied, page: [['filter', 'different']] }, support, {
      ...arrival, list: 'unavailable', traversal,
    }).kind).toBe('clear');
  });

  it.each(['same pick', 'clear'] as const)('ends a pending comparison after a %s', action => {
    const pending = judgeSelection({ ...selected, view: null }, applied, support, { ...arrival, list: 'unavailable', traversal });
    expect(pending.kind).toBe('wait');
    const next = action === 'clear' ? { id: null, view: null, binding: {} } : { ...selected, binding: {} };
    expect(judgeSelection(next, { ...applied, page: [['filter', 'different']] }, support, {
      ...arrival, state: pending.state, traversal,
    }).kind).toBe('keep');
  });

  it('hands a ready entry to a sidebar pick', () => {
    expect(judgeSelection({ ...selected, view: null }, applied, support, {
      ...arrival, entry: {}, sidebar: 'arrival',
    })).toMatchObject({ kind: 'keep', delivery: 'none' });
  });

  it.each([['Scope change', { scope: 'FDRY', arrival: {} }], ['a renewed session (#4733)', { arrival: {} }]])('restores on %s after the list revalidates, once', (_name, change) => {
    const next = { ...arrival, ...change };
    const waiting = judgeSelection(selected, applied, support, { ...next, list: 'unavailable' });
    expect(waiting.kind).toBe('wait');
    const restored = judgeSelection(selected, applied, support, { ...next, state: waiting.state });
    expect(restored).toMatchObject({ kind: 'keep', delivery: 'restore' });
    expect(judgeSelection(selected, applied, support, { ...next, state: restored.state })).toMatchObject({ kind: 'keep', delivery: 'none' });
  });

  it('Scope A, B (list unread), A hands over once on return (#4868)', () => {
    const visitB = { ...arrival, scope: 'FDRY', arrival: {}, list: 'unavailable' as const };
    const away = judgeSelection(selected, applied, support, visitB);
    expect(away.kind).toBe('wait');
    const visitA2 = { ...arrival, scope: 'MEM', arrival: {}, state: away.state };
    const restored = judgeSelection(selected, applied, support, visitA2);
    expect(restored).toMatchObject({ kind: 'keep', delivery: 'restore' });
    expect(judgeSelection(selected, applied, support, { ...visitA2, state: restored.state })).toMatchObject({ kind: 'keep', delivery: 'none' });
  });

  it('keeps a changed view on a tab brought back, also when the list comes after another change, but not on Back there', () => {
    const changed = { ...applied, page: [['filter', 'different']] as [string, string][] }, back = { ...arrival, entry: {} };
    expect(judgeSelection(selected, changed, support, back).kind).toBe('clear');
    expect(judgeSelection(selected, changed, support, { ...back, resumed: true })).toMatchObject({ kind: 'keep', delivery: 'restore' });
    const { state } = judgeSelection(selected, changed, support, { ...back, resumed: true, list: 'unavailable' });
    expect(judgeSelection(selected, changed, support, { ...back, state }).kind).toBe('keep');
    expect(judgeSelection(selected, changed, support, { ...back, state, traversal }).kind).toBe('clear');
    expect(judgeSelection(selected, changed, support, { ...back, entry: {}, state }).kind).toBe('clear');
  });

  it('skips the first comparison while the accepted arrival is picked, spends entry on ready handoff, and not for an ordinary question', () => {
    const changed = { ...applied, page: [['filter', 'different']] as [string, string][] };
    const pickedEntry = { ...arrival, entry: {}, arrival: {} };
    // List unavailable while pick is active -> pick ends without address change (picked stays true) -> list ready: X is kept and restored.
    const waiting = judgeSelection({ ...selected, view: null }, changed, support, { ...pickedEntry, list: 'unavailable', sidebar: 'arrival', picked: true });
    expect(waiting.kind).toBe('wait');
    expect(judgeSelection(selected, changed, support, { ...pickedEntry, state: waiting.state, sidebar: 'none', picked: true }))
      .toMatchObject({ kind: 'keep', delivery: 'restore' });
    // If a write to a new address ends `picked` before the list answers, X is compared and cleared.
    expect(judgeSelection(selected, changed, support, { ...pickedEntry, state: waiting.state, sidebar: 'none', picked: false }))
      .toMatchObject({ kind: 'clear', delivery: 'consider-default' });
    // A ready list that finds the pick still asking spends the entry, so a later address change (`picked: false`) does not compare.
    const listFirst = judgeSelection({ ...selected, view: null }, changed, support, { ...pickedEntry, sidebar: 'arrival', picked: true });
    expect(listFirst).toMatchObject({ kind: 'keep', delivery: 'none' });
    expect(judgeSelection(selected, changed, support, { ...pickedEntry, state: listFirst.state, sidebar: 'none', picked: false }))
      .toMatchObject({ kind: 'keep', delivery: 'restore' });
    // With X gone from the list, both list-first and list-after-pick clear with delivery 'none' (no consider-default).
    expect(judgeSelection({ ...selected, view: null }, changed, support, { ...pickedEntry, state: listFirst.state, sidebar: 'none', picked: false }))
      .toMatchObject({ kind: 'clear', delivery: 'none' });
    expect(judgeSelection({ ...selected, view: null }, changed, support, { ...pickedEntry, state: waiting.state, sidebar: 'none', picked: true }))
      .toMatchObject({ kind: 'clear', delivery: 'none' });

    // An open question alone (no pick) must not spend the comparison, whether list answers before or after.
    const heldEntry = { ...arrival, entry: {}, arrival: {} };
    const heldReady = judgeSelection(selected, changed, support, { ...heldEntry, sidebar: 'arrival', picked: false });
    expect(heldReady).toMatchObject({ kind: 'keep', delivery: 'none' });
    expect(judgeSelection(selected, changed, support, { ...heldEntry, state: heldReady.state, sidebar: 'none', picked: false }))
      .toMatchObject({ kind: 'clear', delivery: 'consider-default' });
  });
});
