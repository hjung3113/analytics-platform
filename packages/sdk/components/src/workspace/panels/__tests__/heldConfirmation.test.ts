import { describe, expect, it } from 'vitest';
import { DATE_SELECTION_DIMENSION, EQUIPMENT_SELECTION_DIMENSION, type MenuViewPanels, type PanelInstance } from '@ap/contracts';
import type { SelectionConfirmation } from '@ap/kernel/host';
import { apply, panelSlots, settle, unsavedOf, type PanelNow } from '../model';
import { project, settingsOf } from '../projection';
import { heldConfirmationProblem, heldEquipmentLists, narrowedHolds, needsConfirmation, withholdInstance } from '../heldConfirmation';

const RULES = panelSlots({
  source: { panel: 'chart', reserved: 'held-source' },
  keep: { depth: 'held', query: 'held' },
  panels: {
    chart: { role: true },
    table: {
      beside: 'table-2',
      inputs: {
        eq: { dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' },
        period: { dimension: DATE_SELECTION_DIMENSION, shape: 'range' },
        store: { dimension: 'storeId', shape: 'set' },
      },
    },
    multi: {
      inputs: {
        eqA: { dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' },
        eqB: { dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' },
      },
    },
  },
});

const ok = (...ids: string[]): SelectionConfirmation => ({ status: 'ok', confirmed: new Set(ids) });
const checking: SelectionConfirmation = { status: 'checking', confirmed: new Set() };
const failed: SelectionConfirmation = { status: 'failed', confirmed: new Set() };
const unconfirmed = (...confirmed: string[]): SelectionConfirmation => ({ status: 'unconfirmed', confirmed: new Set(confirmed) });

const now = (over: Partial<PanelNow> = {}): PanelNow => ({
  owner: 'user-1:1:S1',
  query: '{}',
  page: {},
  ...over,
});

const graphOf = (...instances: PanelInstance[]): MenuViewPanels => ({ version: 1, instances });

const SOURCE_EQ: PanelInstance = {
  id: 'held-source',
  source: { kind: 'declared', panel: 'chart' },
  inputs: [],
  outputs: [
    { key: 'eq', dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' },
    { key: 'period', dimension: DATE_SELECTION_DIMENSION, shape: 'range' },
    { key: 'store', dimension: 'storeId', shape: 'set' },
    { key: 'eqA', dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' },
    { key: 'eqB', dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' },
  ],
};

const HELD_TABLE: PanelInstance = {
  id: 'table',
  source: { kind: 'declared', panel: 'table' },
  inputs: [
    { key: 'eq', from: 'held-source.eq', mode: 'hold', use: 'filter', value: { shape: 'set', values: ['EQ-SECRET-1', 'EQ-SECRET-2'] } },
  ],
  outputs: [],
};

const openGraph = (panels: MenuViewPanels, at: PanelNow = now()) => {
  const opened = apply(RULES, null, at, { kind: 'open', outcome: panels, viewId: 'v1' });
  if ('refused' in opened) throw new Error(`unexpected refusal: ${opened.refused}`);
  return settle(RULES, opened.state, at);
};

describe('heldConfirmation pure module', () => {
  it('asks only equipment sets and unknown-dimension sets; skips ranges, other dimensions, and invalid held values', () => {
    const unknownChart: PanelInstance = {
      id: 'chart-unknown',
      source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'f', type: 'category' }, measures: [{ field: 'm' }] } },
      inputs: [{ key: 'mystery', from: 'missing.mystery', mode: 'hold', value: { shape: 'set', values: ['EQ-X'] } }],
      outputs: [],
    };
    const rangeAndStore: PanelInstance = {
      id: 'table',
      source: { kind: 'declared', panel: 'table' },
      inputs: [
        { key: 'period', from: 'held-source.period', mode: 'hold', value: { shape: 'range', from: '2026-11-01', to: '2026-11-02' } },
        { key: 'store', from: 'held-source.store', mode: 'hold', value: { shape: 'set', values: ['STORE-1'] } },
        { key: 'eq', from: 'held-source.eq', mode: 'hold', value: { shape: 'set', values: [] } },
      ],
      outputs: [],
    };
    const instances = [SOURCE_EQ, HELD_TABLE, unknownChart, rangeAndStore];

    expect(needsConfirmation(RULES, instances, HELD_TABLE, HELD_TABLE.inputs[0]!)).toBe(true);
    expect(needsConfirmation(RULES, instances, unknownChart, unknownChart.inputs[0]!)).toBe(true);
    expect(needsConfirmation(RULES, instances, rangeAndStore, rangeAndStore.inputs[0]!)).toBe(false);
    expect(needsConfirmation(RULES, instances, rangeAndStore, rangeAndStore.inputs[1]!)).toBe(false);
    // heldSelectionProblem refuses empty set -> not asked, keeps unreadable path
    expect(needsConfirmation(RULES, instances, rangeAndStore, rangeAndStore.inputs[2]!)).toBe(false);
    expect(heldEquipmentLists(RULES, instances)).toEqual([['EQ-SECRET-1', 'EQ-SECRET-2'], ['EQ-X']]);
  });

  it('asks by the current declaration when the stored publisher names another dimension, and when nothing declared knows it', () => {
    const stale: PanelInstance = { ...SOURCE_EQ, outputs: SOURCE_EQ.outputs.map(output => ({ ...output, dimension: 'stale-equipment' })) };
    const retired: PanelInstance = { ...HELD_TABLE, inputs: [{ key: 'gone', from: 'held-source.eq', mode: 'hold', value: { shape: 'set', values: ['EQ-X'] } }] };
    const kept: PanelInstance = { ...retired, inputs: [{ key: 'gone', from: 'held-source.store', mode: 'hold', value: { shape: 'set', values: ['STORE-1'] } }] };
    expect(needsConfirmation(RULES, [stale, HELD_TABLE], HELD_TABLE, HELD_TABLE.inputs[0]!)).toBe(true);
    expect(needsConfirmation(RULES, [stale, retired], retired, retired.inputs[0]!)).toBe(true);
    // A dimension the menu still declares, and that is not equipment, is known.
    expect(needsConfirmation(RULES, [SOURCE_EQ, kept], kept, kept.inputs[0]!)).toBe(false);
  });

  it('orders panel state unconfirmed > checkFailed > checking and computes narrowedHolds in stored order', () => {
    const multi: PanelInstance = {
      id: 'multi',
      source: { kind: 'declared', panel: 'multi' },
      inputs: [
        { key: 'eqA', from: 'held-source.eqA', mode: 'hold', value: { shape: 'set', values: ['EQ-3', 'EQ-1', 'EQ-2'] } },
        { key: 'eqB', from: 'held-source.eqB', mode: 'hold', value: { shape: 'set', values: ['EQ-4', 'EQ-5'] } },
      ],
      outputs: [],
    };
    const instances = [SOURCE_EQ, multi];

    expect(heldConfirmationProblem(RULES, instances, multi, ids => ids.includes('EQ-3') ? checking : failed)).toBe('checkFailed');
    expect(heldConfirmationProblem(RULES, instances, multi, ids => ids.includes('EQ-3') ? failed : unconfirmed('EQ-4'))).toBe('unconfirmed');
    expect(heldConfirmationProblem(RULES, instances, multi, () => checking)).toBe('checking');

    // Narrowed holds preserve stored order for every unconfirmed input.
    expect(narrowedHolds(RULES, instances, multi, ids =>
      ids.includes('EQ-3') ? unconfirmed('EQ-2', 'EQ-3') : ok('EQ-4', 'EQ-5'),
    )).toEqual({
      eqA: { shape: 'set', values: ['EQ-3', 'EQ-2'] },
    });

    // Returns null when any unconfirmed input has zero confirmed IDs.
    expect(narrowedHolds(RULES, instances, multi, ids =>
      ids.includes('EQ-3') ? unconfirmed('EQ-3') : unconfirmed(),
    )).toBeNull();

    // withhold keeps key, from, use, mode: 'hold' with empty set values
    const withheld = withholdInstance(RULES, instances, HELD_TABLE, () => unconfirmed('EQ-SECRET-1'));
    expect(withheld.inputs).toEqual([
      { key: 'eq', from: 'held-source.eq', mode: 'hold', use: 'filter', value: { shape: 'set', values: [] } },
    ]);
  });
});

describe('projection withholding and stored graph', () => {
  it.each([
    ['checking', () => checking, null],
    ['unconfirmed', () => unconfirmed('EQ-SECRET-1'), 'keepConfirmed'],
    ['unconfirmed', () => unconfirmed(), null],
    ['checkFailed', () => failed, null],
    ['checkFailed', () => ({ ...failed, retryable: true }), 'retry'],
  ] as const)('withholds every ID in %s everywhere except stored', (expectedProblem, confirm, expectedAction) => {
    const state = openGraph(graphOf(SOURCE_EQ, HELD_TABLE));
    const at = now({ confirm });
    const projected = project(RULES, state, at);
    const settings = settingsOf(RULES, state, at, 'table', { uses: () => ({ eq: 'filter' }), read: () => null });

    const panel = projected.open.find(p => p.slot === 'table');
    expect(panel?.problem).toBe(expectedProblem);
    expect(panel?.confirmAction).toBe(expectedAction);

    // None of the held IDs may appear anywhere in project (except stored) or settingsOf.
    const { stored, ...publicProjection } = projected;
    const leaked = JSON.stringify({ publicProjection, settings });
    expect(leaked).not.toContain('EQ-SECRET-1');
    expect(leaked).not.toContain('EQ-SECRET-2');

    // Raw stored graph and in-memory state remain intact.
    expect(JSON.stringify(stored)).toContain('EQ-SECRET-1');
    expect(JSON.stringify(stored)).toContain('EQ-SECRET-2');
    expect(JSON.stringify(state.entries)).toContain('EQ-SECRET-1');
  });

  it('returns graph === stored when all held equipment IDs are confirmed and leaves ranges untouched', () => {
    const withRange: PanelInstance = {
      id: 'table',
      source: { kind: 'declared', panel: 'table' },
      inputs: [
        { key: 'eq', from: 'held-source.eq', mode: 'hold', value: { shape: 'set', values: ['EQ-1'] } },
        { key: 'period', from: 'held-source.period', mode: 'hold', value: { shape: 'range', from: '2026-11-01', to: '2026-11-02' } },
      ],
      outputs: [],
    };
    const state = openGraph(graphOf(SOURCE_EQ, withRange));
    const projected = project(RULES, state, now({ confirm: () => ok('EQ-1') }));
    expect(projected.graph).toBe(projected.stored);
    expect(projected.open.find(p => p.slot === 'table')?.problem).toBeNull();
    expect(projected.open.find(p => p.slot === 'table')?.held.period?.selection).toEqual({ shape: 'range', from: '2026-11-01', to: '2026-11-02' });
  });

  it('withholds unknown-dimension sets and lets existing problems win over confirmation states', () => {
    const unknownChart: PanelInstance = {
      id: 'chart-1',
      source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'f', type: 'category' }, measures: [{ field: 'm' }] } },
      inputs: [{ key: 'unknownKey', from: 'gone.unknownKey', mode: 'hold', value: { shape: 'set', values: ['EQ-UNKNOWN'] } }],
      outputs: [],
    };
    const missingPanel: PanelInstance = {
      id: 'retired',
      source: { kind: 'declared', panel: 'retired' },
      inputs: [{ key: 'eq', from: 'held-source.eq', mode: 'hold', value: { shape: 'set', values: ['EQ-RETIRED'] } }],
      outputs: [],
    };
    const state = openGraph(graphOf(SOURCE_EQ, unknownChart, missingPanel));
    const projected = project(RULES, state, now({ confirm: () => unconfirmed() }));

    expect(projected.open.find(p => p.instance.id === 'chart-1')?.problem).toBe('unconfirmed');
    // Existing problem ('missing') wins over 'unconfirmed', and its ID is still withheld.
    expect(projected.open.find(p => p.instance.id === 'retired')?.problem).toBe('missing');
    const { stored: _stored, ...publicProjection } = projected;
    expect(JSON.stringify(publicProjection)).not.toContain('EQ-UNKNOWN');
    expect(JSON.stringify(publicProjection)).not.toContain('EQ-RETIRED');
  });
});

it('reads a long held list once, however often the panels are drawn again', () => {
  let reads = 0;
  const values = new Proxy(Array.from({ length: 50 }, (_, index) => `EQ-${index}`), { get: (list, key, self) => {
    if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
    return Reflect.get(list, key, self) as unknown;
  } });
  const table: PanelInstance = { ...HELD_TABLE, inputs: [{ key: 'eq', from: 'held-source.eq', mode: 'hold', use: 'filter', value: { shape: 'set', values } }] };
  const at = now({ confirm: () => checking }), state = openGraph(graphOf(SOURCE_EQ, table), at);
  const first = project(RULES, state, at);
  expect(first.open.find(({ slot }) => slot === 'table')?.problem).toBe('checking');
  reads = 0;
  expect(project(RULES, state, { ...at, page: { row: ['2'] } }).offers).toEqual(first.offers);
  expect(reads).toBe(0);
});

describe('a panel its step draws', () => {
  const STEPPED = panelSlots({
    source: { panel: 'chart', reserved: 'held-source' },
    keep: { depth: 'all', query: 'all' },
    panels: { chart: { role: true }, table: { role: { depth: 2, slot: 'table-role' }, inputs: { eq: { dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' } } } },
  });

  it('gives no unconfirmed ID through the fixed slot either', () => {
    const opened = apply(STEPPED, null, now({ depth: 2 }), { kind: 'open', outcome: graphOf(SOURCE_EQ, HELD_TABLE), viewId: 'v1' });
    if ('refused' in opened) throw new Error(opened.refused);
    const { stored, ...shown } = project(STEPPED, opened.state, now({ depth: 2, confirm: () => unconfirmed() }));
    expect(shown.open.map(({ slot }) => slot)).toContain('table-role');
    expect(JSON.stringify(stored)).toContain('EQ-SECRET-1');
    expect(JSON.stringify(shown)).not.toContain('EQ-SECRET');
  });
});

describe('model edit preserves withheld holds', () => {
  it('keeps the stored held value on title, use, and other-connection edits, and drops it on follow or ignore', () => {
    const baseConfig = { version: 1 as const, kind: 'bar' as const, x: { field: 'f', type: 'category' as const }, measures: [{ field: 'm' }] };
    const chartWithHold: PanelInstance = {
      id: 'chart-1',
      source: { kind: 'chart', config: baseConfig },
      inputs: [
        { key: 'eq', from: 'held-source.eq', mode: 'hold', use: 'filter', value: { shape: 'set', values: ['EQ-SECRET-1', 'EQ-SECRET-2'] } },
      ],
      outputs: [],
    };
    const state = openGraph(graphOf(SOURCE_EQ, chartWithHold));
    const at = now({ confirm: () => unconfirmed('EQ-SECRET-1') });
    const withheldChart = project(RULES, state, at).open.find(p => p.instance.id === 'chart-1')!.instance;
    expect(withheldChart.inputs[0]).toMatchObject({ mode: 'hold', value: { shape: 'set', values: [] } });

    // 1. Chart config change keeps stored value (and is not refused as invalid empty set).
    const configEdited = apply(RULES, state, at, {
      kind: 'edit',
      instance: {
        ...withheldChart,
        source: { kind: 'chart', config: { ...baseConfig, orientation: 'horizontal' } },
      },
    });
    expect('state' in configEdited).toBe(true);
    if (!('state' in configEdited)) return;
    const afterConfig = configEdited.state.entries.find(e => e.instance.id === 'chart-1')!.instance;
    expect(afterConfig.inputs[0]).toMatchObject({ mode: 'hold', value: { shape: 'set', values: ['EQ-SECRET-1', 'EQ-SECRET-2'] } });

    // 2. Filter -> highlight change keeps stored value.
    const useEdited = apply(RULES, state, at, {
      kind: 'edit',
      connections: true,
      instance: {
        ...withheldChart,
        inputs: [{ ...withheldChart.inputs[0]!, use: 'highlight' }],
      },
    });
    expect('state' in useEdited).toBe(true);
    if (!('state' in useEdited)) return;
    expect(useEdited.state.entries.find(e => e.instance.id === 'chart-1')!.instance.inputs[0]).toMatchObject({
      mode: 'hold', use: 'highlight', value: { shape: 'set', values: ['EQ-SECRET-1', 'EQ-SECRET-2'] },
    });

    // 3. Editing back to the original use makes unsavedOf judge on the restored instance (not modified).
    const revertedUse = apply(RULES, useEdited.state, at, {
      kind: 'edit',
      connections: true,
      instance: withheldChart,
    });
    expect('state' in revertedUse).toBe(true);
    if (!('state' in revertedUse)) return;
    expect(unsavedOf(RULES, revertedUse.state, at, false)).toBeNull();

    // 4. Adding another connection keeps the withheld hold.
    const otherConnEdited = apply(RULES, state, at, {
      kind: 'edit',
      connections: true,
      instance: {
        ...withheldChart,
        inputs: [
          withheldChart.inputs[0]!,
          { key: 'store', from: 'held-source.store', mode: 'follow', use: 'filter' },
        ],
      },
    });
    expect('state' in otherConnEdited).toBe(true);
    if (!('state' in otherConnEdited)) return;
    expect(otherConnEdited.state.entries.find(e => e.instance.id === 'chart-1')!.instance.inputs[0]).toMatchObject({
      mode: 'hold', value: { shape: 'set', values: ['EQ-SECRET-1', 'EQ-SECRET-2'] },
    });

    // 5. Switching to follow drops the hold.
    const followed = apply(RULES, state, at, {
      kind: 'edit',
      connections: true,
      instance: {
        ...withheldChart,
        inputs: [{ key: 'eq', from: 'held-source.eq', mode: 'follow', use: 'filter' }],
      },
    });
    expect('state' in followed).toBe(true);
    if (!('state' in followed)) return;
    expect(followed.state.entries.find(e => e.instance.id === 'chart-1')!.instance.inputs[0]).toEqual({
      key: 'eq', from: 'held-source.eq', mode: 'follow', use: 'filter',
    });

    // 6. Choosing ignore (removing the input) drops the hold.
    const ignored = apply(RULES, state, at, {
      kind: 'edit',
      connections: true,
      instance: { ...withheldChart, inputs: [] },
    });
    expect('state' in ignored).toBe(true);
    if (!('state' in ignored)) return;
    expect(ignored.state.entries.find(e => e.instance.id === 'chart-1')!.instance.inputs).toEqual([]);
  });
});
