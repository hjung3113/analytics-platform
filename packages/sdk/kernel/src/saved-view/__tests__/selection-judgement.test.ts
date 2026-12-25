import { describe, expect, it } from 'vitest';
import { emptyGlobal, type SavedViewSupport } from '@ap/contracts';
import { testSavedView } from '../../testing';
import { judgeSelection, type SelectionArrival } from '../selection-judgement';

const entry = {};
const binding = {};
const scope = 'MEM';
const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: [], pageKeys: ['level', 'filter'] };
const view = testSavedView({ id: 'a', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [] });
const selected = { id: view.id, view, binding };
const applied = { global: { ...emptyGlobal, scopeId: scope }, page: [] };
const traversal = { departureMenuId: 'home', departureScopeId: scope };
const arrival: SelectionArrival = {
  state: { entry, scope, revision: 1, traversal: { kind: 'none' } },
  entry, scope, revision: 1, traversal: null, resumed: false, list: 'ready', sidebar: 'none', drillPath: new Set(['level']), anchor: null,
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

  it.each([['Scope change', { scope: 'FDRY' }], ['a renewed session (#4733)', { revision: 2 }]])('restores on %s after the list revalidates, once', (_name, change) => {
    const next = { ...arrival, ...change };
    const waiting = judgeSelection(selected, applied, support, { ...next, list: 'unavailable' });
    expect(waiting.kind).toBe('wait');
    const restored = judgeSelection(selected, applied, support, { ...next, state: waiting.state });
    expect(restored).toMatchObject({ kind: 'keep', delivery: 'restore' });
    expect(judgeSelection(selected, applied, support, { ...next, state: restored.state })).toMatchObject({ kind: 'keep', delivery: 'none' });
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
});
