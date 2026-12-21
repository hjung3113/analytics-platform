import fc from 'fast-check';
import { expect, it } from 'vitest';
import { followStatus } from '../follow';
import { normalizeWorkspace, readWorkspace } from '../read';
import { standaloneWorkspaceKeys } from '../storage';
import { readWorkspaceRecord } from '../store';
import { readBackedRecord } from './backedRecord';
import { writeThroughStore } from './storeTestHelper';
import type { Ctx, PlacementMemory, WorkspaceState } from '../types';

const primary = { type: 'group' as const, panels: ['primary'], active: 'primary' };
const detail = { type: 'group' as const, panels: ['detail'], active: 'detail' };
const root = { type: 'branch' as const, dir: 'row' as const, children: [primary, detail], sizes: [30, 70] };
const spec = {
  panelIds: ['primary', 'detail'],
  primaryId: 'primary',
  initialPreset: 'base',
  presets: [{ id: 'base', layout: root }],
};
const keys = standaloneWorkspaceKeys('workspace-round-trip');
const departure = {
  panelId: 'away',
  slot: { panels: ['away'], path: [], index: 1, remaining: primary, tab: { group: ['primary', 'away'], at: 1 } },
};
const memory = fc.record({
  marked: fc.subarray(['primary', 'detail']),
  receivers: fc.dictionary(fc.constantFrom('primary', 'detail'), fc.subarray(['primary', 'detail']), { noNullPrototype: true }),
  departures: fc.subarray([departure]),
}, { requiredKeys: [], noNullPrototype: true });

it('normalizes live and persisted workspaces to the same state', () => {
  fc.assert(fc.property(fc.record({
    mode: fc.constantFrom('fit' as const, 'stack' as const),
    px: fc.integer({ min: 300, max: 800 }),
    measured: fc.boolean(),
    memory: fc.option<PlacementMemory>(memory, { nil: undefined }),
  }), sample => {
    const ctx: Ctx = { spec, viewport: sample.measured ? { visible: 900, fitBaseline: 900, oneRow: 900 } : null };
    const state: WorkspaceState = {
      version: 2,
      preset: 'base',
      layout: sample.mode === 'fit' ? { mode: 'fit', root } : {
        mode: 'stack', rows: [{ node: primary, px: sample.px }, { node: detail }],
      },
      ...(sample.memory ? { memory: sample.memory } : {}),
    };
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };

    writeThroughStore(keys, state, null, storage, spec.panelIds);
    const live = normalizeWorkspace(state, ctx);
    const expected = typeof live.arranged === 'boolean'
      ? live
      : { ...live, arranged: followStatus(live, spec) === 'arranged' };
    // Reload from the backing storage: the write above was released, so only its bytes may answer.
    expect(readBackedRecord(storage, keys).raw).not.toBeNull();
    expect(expected).toStrictEqual(readWorkspace(readBackedRecord(storage, keys).input, spec, ctx));
  }), { seed: 3548, numRuns: 300 });
});
