import fc from 'fast-check';
import { expect, it } from 'vitest';
import { drawPx } from '../../../dock/engine/draw';
import fixtures from '../../../dock/engine/__tests__/main-dockview.fixtures.json';
import { readDockShare } from '../../../dock/schema';
import { migrate } from '../migrate';
import seeds from './dockview-v2.seeds.json';
import { readWorkspace } from '../read';
import type { WorkspaceSpec, WorkspaceState } from '../types';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const saved = { version: 2, preset: 'main', layout: { mode: 'fit', root: group('a') } };
const settings = {
  seed: Number(process.env.FC_SEED ?? 3548),
  numRuns: Number(process.env.FC_NUM_RUNS ?? 1000),
};

it('keeps stored v2 row heights above the old format limit (#3539)', () => {
  const state: WorkspaceState = {
    version: 2, preset: 'main', layout: { mode: 'stack', rows: [{ node: group('a'), px: 20500 }] },
  };
  const decoded = JSON.parse(JSON.stringify(state)) as unknown;
  expect(migrate(decoded)).toBe(decoded);
});

it('drops unknown v2 fields and rejects unknown record versions', () => {
  const state = migrate({ version: 2, preset: 'main', layout: { mode: 'fit', root: { ...group('a'), extra: 1 } }, extra: {} });
  expect(state).toEqual({ version: 2, preset: 'main', layout: { mode: 'fit', root: group('a') } });
  expect(migrate({ ...saved, version: 3 })).toBeNull();
  // What a rollback relies on: an optional record a reader does not know, however deep, leaves the rest of the preference.
  const nested = { preset: 'main', layout: { mode: 'stack', rows: [{ node: group('a'), px: 480 }] }, entered: saved.layout };
  expect(migrate({ ...saved, keptLater: nested })).toEqual(saved);
});

it('keeps clean siblings by reference when sanitizing one v2 branch child', () => {
  const first = group('a');
  const last = group('c');
  const children = [first, { ...group('b'), extra: 1 }, last];
  const dirtyRoot = { type: 'branch', dir: 'row', sizes: [1, 1, 1], children };
  const state = migrate({ version: 2, preset: 'main', layout: { mode: 'fit', root: dirtyRoot } });
  const root = state?.layout.mode === 'fit' ? state.layout.root : undefined;
  expect(root).toEqual({ ...dirtyRoot, children: [first, group('b'), last] });
  if (root?.type !== 'branch') throw new Error('Expected a repaired branch');
  expect(root.children[0]).toBe(first);
  expect(root.children[2]).toBe(last);
  expect(root.sizes).toBe(dirtyRoot.sizes);
  expect(migrate(state)).toBe(state);
});

it('drops an unusable optional slot while keeping the v2 layout and hidden intent (F5)', () => {
  const root = group('a');
  const cyclic: { children: unknown[] } = { children: [] };
  Object.assign(cyclic, { type: 'branch', dir: 'row', sizes: [1, 1], children: [root, cyclic] });
  const panel = { place: { at: 'hidden' } };
  const base = { version: 2, preset: 'main', layout: { mode: 'fit', root } };
  expect(migrate({
    ...base, panels: { b: { ...panel, slot: { panels: ['b'], path: [], index: 0, remaining: cyclic, share: {} } } },
  })).toEqual({ ...base, panels: { b: panel } });
});

it('converges after decoding arbitrary v2 records', () => {
  const raw = fc.record({
    preset: fc.oneof(fc.string(), fc.jsonValue()),
    layout: fc.oneof(fc.jsonValue(), fc.constant(saved.layout)),
    panels: fc.jsonValue(),
    memory: fc.jsonValue(),
    sharedRows: fc.jsonValue(),
  });
  fc.assert(fc.property(fc.oneof(fc.jsonValue(), raw.map((value) => ({ version: 2, ...value }))), (value) => {
    const first = migrate(value);
    expect(JSON.stringify(migrate(first))).toBe(JSON.stringify(first));
  }), settings);
}, 30_000);

it('keeps the recorded released panel groups and dimensions through v2 decoding and normalization', () => {
  const mismatches: unknown[] = [];
  for (const [fixture, { tags, reads, spec }] of fixtures.workspace.entries()) {
    const baseline = reads.find((read) => read.boxes);
    if (!baseline?.boxes) throw new Error('Missing baseline viewport');
    const stored = seeds[fixture];
    const migrated = migrate(stored);
    if (!migrated) throw new Error('Missing v2 layout');
    const { layout, panels, sharedRows, preferredSeen } = migrated;
    const expected = baseline.expected;
    expect(migrated.preset).toBe(expected.preset);
    expect(Object.entries(panels ?? {}).filter(([, intent]) => intent.place.at !== 'free').map(([id]) => id))
      .toEqual(expected.hidden);
    const edges = Object.entries(panels ?? {}).flatMap(([id, intent]) => intent.edge ? [[id, intent.edge]] : []);
    expect(Object.fromEntries(edges)).toEqual('collapsed' in expected ? expected.collapsed : {});
    expect(preferredSeen ?? {}).toEqual('preferredSeen' in expected ? expected.preferredSeen : {});
    const heights = layout.mode === 'stack' ? layout.rows.map(({ px }) => px) : undefined;
    expect(heights).toEqual('rows' in expected ? expected.rows : undefined);

    const panelSplits = Object.fromEntries(Object.entries('panelSplits' in spec ? spec.panelSplits ?? {} : {}).map(([id, split]) =>
      [id, 'before' in split
        ? { before: split.before, share: readDockShare(split.share)! }
        : { below: readDockShare(split.below)! }]));
    const declared = {
      ...spec, presets: fixtures.presets, panelSplits,
    } as WorkspaceSpec;
    const read = readWorkspace(stored, declared, { spec: declared, viewport: null });
    expect(read.preset).toBe(expected.preset);
    expect(read.panels).toEqual(panels);
    expect(read.layout.mode === 'stack' ? read.layout.rows.map(({ px }) => px) : undefined).toEqual(heights);
    const expectedShares = 'sharedRowSizes' in expected ? expected.sharedRowSizes : [];
    for (const entry of expectedShares) {
      const remembered = sharedRows?.[entry.id]?.share;
      expect(remembered && remembered.w / remembered.of * 100).toBe(entry.share);
      const claimed = read.sharedRows?.[entry.id]?.share;
      expect(claimed && claimed.w / claimed.of * 100).toBe(entry.share);
    }
    for (const { box, groups } of baseline.boxes) {
      const drawn = drawPx(read.layout, { width: box[0]!, height: box[1]! }, () => ({
        width: { minimum: 240, maximum: Infinity }, height: { minimum: 160, maximum: Infinity },
      }), 6).groups;
      const main = groups.map(({ panels, active, width, height }) => ({ panels, active, width, height }));
      const candidate = drawn.map(({ group: { panels, active }, box: { width, height } }) => ({ panels, active, width, height }));
      if (JSON.stringify(main) !== JSON.stringify(candidate)) mismatches.push({ fixture, tags, box, main, candidate });
    }
  }
  expect(mismatches).toEqual([]);
});
