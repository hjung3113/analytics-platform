import { describe, expect, it } from 'vitest';
import { panelOrder } from '../../dock/commands';
import type { DockNode } from '../../dock/schema';
import { rowMinimumOf, topLevelRows } from '../workspaceRows';
import {
  changeMode, collapsePanel, floatPanel, hidePanel, measureWorkspaceRows, normalizeWorkspaceState, purgePanelPlacement,
  resizeWorkspaceRows, settleRows, updateWorkspacePanels, type WorkspaceSpec, type WorkspaceState,
} from '../workspaceState';
import { readWorkspaceState, writeWorkspaceState } from '../workspaceStorage';

const primary = 'trend';
const group = (id: string): DockNode => ({ type: 'group', panels: [id], active: id });
const split = (dir: 'row' | 'column', sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir, sizes, children });
const spec = (panelIds: string[], declarations?: Partial<WorkspaceSpec>): WorkspaceSpec => ({
  panelIds, primaryId: primary, initialPreset: 'base', presets: [{ id: 'base', layout: group(primary) }], ...declarations,
});
const state = (layout: DockNode, rows?: number[]): WorkspaceState => ({
  v: 1, preset: 'base', hidden: [], layout, ...(rows && { mode: 'stack', rows }),
});
const readers = [
  { name: 'live', read: (input: WorkspaceState, next: WorkspaceSpec, previous = next) =>
    updateWorkspacePanels(input, next, previous.below ?? [], undefined, previous.sharedRows) },
  { name: 'stored', read: (input: WorkspaceState, next: WorkspaceSpec, previous = next) => {
    let wire = '';
    const storage = { getItem: () => wire, setItem: (_key: string, value: string) => { wire = value; } };
    writeWorkspaceState('workspace', input, storage, { sharedRows: Boolean(previous.sharedRows?.length) });
    return readWorkspaceState('workspace', next, storage)!;
  } },
  { name: 'compact', read: (input: WorkspaceState, next: WorkspaceSpec) => normalizeWorkspaceState(input, next) },
];

const movedVector = [0.9803921568627453, 0.9803921568627453, 98.03921568627452];
const creditVector = [1.083743842364532, 1.2807881773399015, 97.63546798029556];
const twoRows = split('column', [50, 50], group(primary), group('s'));
const minimum = rowMinimumOf(new Map([[primary, { minHeight: 260.25 }]]));
const viewport = { minimum, maximum: 800, baseline: 800, oneRow: 800, preferred: (row: DockNode) => panelOrder(row).includes(primary) ? 290 : 500 };
const sized = spec([primary, 's'], { rowMinimum: minimum });
const sharedRows = [{ id: 'first', panels: [primary] }];
const remembered = { ...state(twoRows, [400, 400]), sharedRowSizes: [{ id: 'first', height: 400 }] };

function expectRows(result: WorkspaceState, rows: number[], shares: number[]) {
  expect(result.rows).toEqual(rows);
  expect(result.layout.type === 'branch' && result.layout.sizes).toEqual(shares);
}

function generatedVectors() {
  let seed = 3451;
  const nextWeight = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed % 10000) + 1;
  };
  return Array.from({ length: 128 }, () => {
    const weights = [nextWeight(), nextWeight(), nextWeight()];
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    return weights.map(weight => (weight / total) * 100);
  });
}

const departures = ['ordinary', 'tracked', 'credit', 'below', 'shared', 'Delete', 'hide', 'collapse', 'float'] as const;

describe.each(readers)('$name', ({ read }) => {
  describe.each(['fit', 'stack'] as const)('%s', mode => {
    it.each([
      { kind: 'tracked', vector: movedVector, second: group('s'), movedPanels: { x: 's' }, panelSplits: undefined },
      { kind: 'credit', vector: creditVector, second: split('row', [70, 30], group('s'), group('x')),
        movedPanels: undefined, panelSplits: { x: { before: 's', share: 30 } } },
    ])('F12-1 keeps the exact vector after $kind departure', ({ kind, vector, second, movedPanels, panelSplits }) => {
      const intact = split('row', vector, group(primary), group('q'), group('r'));
      const layout = kind === 'tracked' ? split('column', [50, 30, 20], intact, second, group('x'))
        : split('column', [50, 30, 20], intact, second, group('u'));
      const rows = mode === 'stack' ? [460, 320, 240] : undefined;
      const next = spec([primary, 'q', 'r', 's', ...(kind === 'credit' ? ['u'] : [])], { panelSplits });
      expect(topLevelRows(read({ ...state(layout, rows), movedPanels }, next).layout)[0]).toEqual(intact);
    });

    it.each(departures)('F12-1 preserves every unaffected generated split after %s', departure => {
      const vectors = generatedVectors();
      for (const [seed, vector] of vectors.entries()) {
        const innerSizes = [vector[0]!, vector[1]! + vector[2]!];
        const first = split('row', vector, split('column', innerSizes, group(primary), group('p')), group('q'), group('r'));
        const last = split('row', vectors[vectors.length - 1 - seed]!, group('u'), group('v'), group('w'));
        const middle = split('row', [50, 30, 20], group('s'), group('t'), group('x'));
        const inMiddle = departure === 'credit' || departure === 'shared';
        const children = inMiddle ? [first, middle, last] : [first, group('s'), last, group('x')];
        const outerSizes = inMiddle ? vectors[(seed + 1) % vectors.length]! : [45, 25, 20, 10];
        const layout = split('column', outerSizes, ...children);
        const rows = mode === 'stack' ? [460, 320, 240, 210].slice(0, children.length) : undefined;
        const declarations = {
          below: departure === 'below' ? ['x'] : [],
          panelSplits: departure === 'credit' ? { x: { before: 's', share: 30 } } : undefined,
          sharedRows: departure === 'shared' ? [{ id: 'middle', panels: ['s', 't', 'x'] }] : [],
        };
        const ids = panelOrder(layout);
        const previous = spec(ids, declarations);
        let input = state(layout, rows);
        if (departure === 'tracked' || departure === 'Delete') input.movedPanels = { x: 's' };
        if (departure === 'Delete') input = purgePanelPlacement(input, 'x');
        if (departure === 'hide') input = hidePanel(input, 'x', primary);
        if (departure === 'collapse') input = collapsePanel(input, 'x', primary, 'top');
        if (departure === 'float') input = floatPanel(input, { panelId: 'x', x: 0, y: 0, width: 400, height: 300 }, primary);
        const next = input.hidden.includes('x') ? previous : spec(ids.filter(id => id !== 'x'), declarations);
        const result = read(input, next, previous);
        expect(panelOrder(result.layout), `sample ${seed}`).toEqual(ids.filter(id => id !== 'x'));
        const unchanged = topLevelRows(result.layout).filter(row => row.type === 'branch' && row.children.length === 3);
        expect(unchanged, `sample ${seed}`).toEqual([first, last]);
        if (mode === 'fit' && departure === 'credit') {
          expect(result.layout.type === 'branch' && result.layout.sizes, `sample ${seed}`).toEqual(outerSizes);
        }
      }
    });

    it('F13-2 preserves the exact split when the sole declared bottom row departs', () => {
      for (const [seed, vector] of generatedVectors().entries()) {
        const innerSizes = [vector[0]!, vector[1]! + vector[2]!];
        const intact = split('row', vector, split('column', innerSizes, group(primary), group('p')), group('q'), group('r'));
        const layout = split('column', [70, 30], intact, group('x'));
        const declarations = { below: ['x'] };
        const previous = spec(panelOrder(layout), declarations);
        const next = spec(panelOrder(intact), declarations);
        const result = read(state(layout, mode === 'stack' ? [460, 210] : undefined), next, previous);
        expect(result.layout, `sample ${seed}`).toEqual(intact);
        if (mode === 'stack' && read === readers[0]!.read) {
          expect(result.rows, `sample ${seed}`).toEqual([460]);
        }
      }
    });

    it('F12-3 drops a v1 shared height that rounds to zero on the first read', () => {
      const next = spec([primary]);
      const input = { ...state(group(primary), mode === 'stack' ? [460] : undefined), sharedRowSizes: [{ id: 'unseen', height: 0.25 }] };
      const repaired = read(input, next);
      expect(repaired.sharedRowSizes).toEqual([{ id: 'unseen' }]);
      expect(read(repaired, next)).toEqual(repaired);
    });
  });

  it('F12-2 raises a repaired row to the first whole px above its declared minimum', () => {
    expectRows(read(state(twoRows, [260.4, 500]), sized), [301, 500], [37.578, 62.422]);
  });
});

describe('F12-2 commits bounded whole row heights', () => {
  it('uses the declared minimum for a sash request of 280 px', () => {
    const input = { ...state(twoRows, [350, 500]), sharedRowSizes: [{ id: 'first', height: 350 }] };
    const result = resizeWorkspaceRows(input, 'sash', [280, 500], minimum, 800, sharedRows);
    expectRows(result, [301, 500], [37.578, 62.422]);
    expect(result.sharedRowSizes).toEqual([{ id: 'first', height: 301 }]);
  });

  it('uses the declared minimum when fit enters stack with a 290 px preference', () => {
    expectRows(changeMode(state(twoRows), 'stack', sized, viewport), [301, 500], [37.578, 62.422]);
  });

  it('uses the declared minimum when measuring unmeasured rows', () => {
    expectRows(measureWorkspaceRows({ ...state(twoRows), mode: 'stack' }, viewport), [301, 500], [37.578, 62.422]);
  });

  it('uses the declared minimum when settling a structural edit', () => {
    const input = state(split('column', [50, 50], split('row', [50, 50], group(primary), group('x')), group('s')), [280, 500]);
    expectRows(settleRows(input, hidePanel(input, 'x', primary), 'keep', viewport), [301, 500], [37.578, 62.422]);
  });

  it.each([250, 300.75])('uses the minimum when the cap of %s leaves no feasible whole px', maximum => {
    const result = resizeWorkspaceRows(state(twoRows, [350, 240]), 'clamp', [350, 240], minimum, maximum, []);
    expectRows(result, [301, 240], [55.6377, 44.3623]);
  });

  it('floors a fractional maximum at the first clamp and updates the remembered height', () => {
    const result = resizeWorkspaceRows(remembered, 'clamp', [520, 400], minimum, 499.75, sharedRows);
    expectRows(result, [499, 400], [55.5061, 44.4939]);
    expect(result.sharedRowSizes).toEqual([{ id: 'first', height: 499 }]);
  });

  it('uses the same bounded px for a stage preference raise and its shared height', () => {
    const next = spec([primary, 's'], { sharedRows, rowMinimum: minimum,
      preferredHeights: new Map([[primary, 520]]), rowPreferred: row => panelOrder(row).includes(primary) ? 520 : undefined });
    const result = updateWorkspacePanels(remembered, next, [], 499.75);
    expectRows(result, [499, 400], [55.5061, 44.4939]);
    expect(result.sharedRowSizes).toEqual([{ id: 'first', height: 499 }]);
  });

  it('keeps the sash allowance for an existing row above the viewport cap', () => {
    const result = resizeWorkspaceRows(state(twoRows, [530, 300]), 'sash', [520, 300], minimum, 499.75, []);
    expectRows(result, [520, 300], [63.4146, 36.5854]);
  });
});
