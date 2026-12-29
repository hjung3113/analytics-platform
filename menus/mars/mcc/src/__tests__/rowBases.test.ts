import { TIMELINE_NO_ROW, placeTimelineBars, sumTimelineRange, type TimelineChunk, type TimelineColumns, type TimelinePlacement } from '@ap/components';
import { describe, expect, it } from 'vitest';
import {
  mccRowBasis,
  type MccKind,
  type MccModule,
  type MccRowBasisId,
  type MccWafer,
} from '../rowBases';

const MODULES: readonly MccModule[] = [
  { id: 'm-pm1', name: 'PM1', type: 'PM' },
  { id: 'm-pm2', name: 'PM2', type: 'PM' },
  { id: 'm-ll1', name: 'LL1', type: 'LL' },
  { id: 'm-vtm', name: 'VTM', type: 'VTM' },
  { id: 'm-idle', name: 'IdleChamber', type: 'IDLE' },
];

const KINDS: readonly MccKind[] = [
  { moduleId: 'm-pm1', motion: 'Process' },
  { moduleId: 'm-pm1', motion: 'Purge' },
  { moduleId: 'm-pm2', motion: 'Purge' },
  { moduleId: 'm-ll1', motion: 'Pumping' },
  { moduleId: 'm-vtm', motion: 'Get', route: { fromId: 'm-ll1', toId: 'm-pm1' } },
  { moduleId: 'm-vtm', motion: 'Get', route: { fromId: 'm-pm1', toId: 'm-ll1' } },
];

const WAFERS: readonly MccWafer[] = [
  { id: 'arr-1', name: 'W01' },
  { id: 'arr-2', name: 'W02' },
  { id: 'arr-3', name: 'W01' },
];

const SAMPLE_COLUMNS: TimelineColumns = {
  kind: Uint16Array.from([1, 0, 2, 3, 4, 5]),
  members: {
    at: Uint32Array.from([0, 1, 2, 3, 4, 6, 7]),
    id: Uint32Array.from([0, 0, 1, 0, 0, 2, 2]),
  },
};

function placedRowIds(
  placement: TimelinePlacement,
  rows: readonly { id: string; label: string }[],
): string[] {
  if ('bar' in placement) {
    return Array.from(placement.row, (r, i) => `${placement.bar[i]}:${rows[r]?.id}`);
  }
  return Array.from(placement.row, r => rows[r]?.id ?? 'NONE');
}

describe('mccRowBasis', () => {
  it.each<{
    basisId: MccRowBasisId;
    expectedLabels: string[];
    expectedGroups: (string | undefined)[];
    expectedGroupDefs?: { id: string; label: string }[];
    expectedPlacedLabels: string[];
  }>([
    {
      basisId: 'module-motion',
      expectedLabels: [
        'PM1 Process',
        'PM1 Purge',
        'PM2 Purge',
        'LL1 Pumping',
        'VTM Get (PM1 - LL1)',
        'VTM Get (LL1 - PM1)',
      ],
      expectedGroups: ['m-pm1', 'm-pm1', 'm-pm2', 'm-ll1', 'm-vtm', 'm-vtm'],
      expectedGroupDefs: [
        { id: 'm-pm1', label: 'PM1' },
        { id: 'm-pm2', label: 'PM2' },
        { id: 'm-ll1', label: 'LL1' },
        { id: 'm-vtm', label: 'VTM' },
      ],
      expectedPlacedLabels: [
        'PM1 Purge',
        'PM1 Process',
        'PM2 Purge',
        'LL1 Pumping',
        'VTM Get (LL1 - PM1)',
        'VTM Get (PM1 - LL1)',
      ],
    },
    {
      basisId: 'type-motion',
      expectedLabels: [
        'PM Process',
        'PM Purge',
        'LL Pumping',
        'VTM Get (PM - LL)',
        'VTM Get (LL - PM)',
      ],
      expectedGroups: ['PM', 'PM', 'LL', 'VTM', 'VTM'],
      expectedGroupDefs: [
        { id: 'PM', label: 'PM' },
        { id: 'LL', label: 'LL' },
        { id: 'VTM', label: 'VTM' },
      ],
      expectedPlacedLabels: [
        'PM Purge',
        'PM Process',
        'PM Purge',
        'LL Pumping',
        'VTM Get (LL - PM)',
        'VTM Get (PM - LL)',
      ],
    },
    {
      basisId: 'module',
      // A Module without bars keeps its row: it can still have missing data to show.
      expectedLabels: ['PM1', 'PM2', 'LL1', 'VTM', 'IdleChamber'],
      expectedGroups: [undefined, undefined, undefined, undefined, undefined],
      expectedPlacedLabels: ['PM1', 'PM1', 'PM2', 'LL1', 'VTM', 'VTM'],
    },
    {
      basisId: 'wafer',
      expectedLabels: ['W01', 'W02', 'W01'],
      expectedGroups: [undefined, undefined, undefined],
      expectedPlacedLabels: [
        '0:arr-1:W01',
        '1:arr-1:W01',
        '2:arr-2:W02',
        '3:arr-1:W01',
        '4:arr-1:W01',
        '4:arr-3:W01',
        '5:arr-3:W01',
      ],
    },
  ])(
    'builds $basisId rows and places bars end to end through placeTimelineBars',
    ({ basisId, expectedLabels, expectedGroups, expectedGroupDefs, expectedPlacedLabels }) => {
      const result = mccRowBasis(basisId, {
        modules: MODULES,
        kinds: KINDS,
        wafers: WAFERS,
      });
      const { rows, basis } = result;

      expect(rows.map(r => r.label)).toEqual(expectedLabels);
      expect(rows.map(r => r.group)).toEqual(expectedGroups);
      if (basisId === 'module' || basisId === 'wafer') {
        expect(rows.every(r => !('group' in r))).toBe(true);
        expect('groups' in result).toBe(false);
      } else {
        expect(result.groups).toEqual(expectedGroupDefs);
      }

      const { placement, unplaced } = placeTimelineBars(SAMPLE_COLUMNS, basis);
      expect(unplaced).toBe(0);

      if ('bar' in placement) {
        const placed = Array.from(
          placement.row,
          (r, i) => `${placement.bar[i]}:${rows[r]?.id}:${rows[r]?.label}`,
        );
        expect(placed).toEqual(expectedPlacedLabels);
      } else {
        const placed = Array.from(placement.row, r => rows[r]?.label);
        expect(placed).toEqual(expectedPlacedLabels);
      }
    },
  );

  it('keeps distinct rows for modules with the same name and merges by declared type', () => {
    const modules: MccModule[] = [
      { id: 'chamber-a', name: 'PM1', type: 'Alpha' },
      { id: 'chamber-b', name: 'PM1', type: 'Alpha' },
    ];
    const kinds: MccKind[] = [
      { moduleId: 'chamber-a', motion: 'Purge' },
      { moduleId: 'chamber-b', motion: 'Purge' },
    ];

    const mm = mccRowBasis('module-motion', { modules, kinds, wafers: [] });
    expect(mm.rows.map(r => r.label)).toEqual(['PM1 Purge', 'PM1 Purge']);
    expect(new Set(mm.rows.map(r => r.id)).size).toBe(2);
    expect(Array.from(mm.basis.rowOf)).toEqual([0, 1]);

    const mod = mccRowBasis('module', { modules, kinds, wafers: [] });
    expect(mod.rows.map(r => r.label)).toEqual(['PM1', 'PM1']);
    expect(new Set(mod.rows.map(r => r.id)).size).toBe(2);

    const tm = mccRowBasis('type-motion', { modules, kinds, wafers: [] });
    expect(tm.rows).toEqual([
      { id: JSON.stringify(['type-motion', 'Alpha', 'Purge']), label: 'Alpha Purge', group: 'Alpha' },
    ]);
    expect(Array.from(tm.basis.rowOf)).toEqual([0, 0]);
  });

  it.each<{
    name: string;
    modules: readonly MccModule[];
    kinds: readonly MccKind[];
    expectedGroups: { id: string; label: string }[];
    expectedRowGroups: string[];
  }>([
    {
      name: 'separated same-name modules (PM1 / LL1 / PM1)',
      modules: [
        { id: 'm-pm1-a', name: 'PM1', type: 'PM' },
        { id: 'm-ll1', name: 'LL1', type: 'LL' },
        { id: 'm-pm1-b', name: 'PM1', type: 'PM' },
      ],
      kinds: [
        { moduleId: 'm-pm1-b', motion: 'Purge' },
        { moduleId: 'm-pm1-a', motion: 'Purge' },
        { moduleId: 'm-ll1', motion: 'Pumping' },
        { moduleId: 'm-pm1-a', motion: 'Process' },
        { moduleId: 'm-pm1-b', motion: 'Process' },
      ],
      expectedGroups: [
        { id: 'm-pm1-a', label: 'PM1' },
        { id: 'm-ll1', label: 'LL1' },
        { id: 'm-pm1-b', label: 'PM1' },
      ],
      expectedRowGroups: ['m-pm1-a', 'm-pm1-a', 'm-ll1', 'm-pm1-b', 'm-pm1-b'],
    },
    {
      name: 'adjacent same-name modules (PM1 / PM1)',
      modules: [
        { id: 'm-pm1-a', name: 'PM1', type: 'PM' },
        { id: 'm-pm1-b', name: 'PM1', type: 'PM' },
      ],
      kinds: [
        { moduleId: 'm-pm1-b', motion: 'Purge' },
        { moduleId: 'm-pm1-a', motion: 'Purge' },
        { moduleId: 'm-pm1-a', motion: 'Process' },
        { moduleId: 'm-pm1-b', motion: 'Process' },
      ],
      expectedGroups: [
        { id: 'm-pm1-a', label: 'PM1' },
        { id: 'm-pm1-b', label: 'PM1' },
      ],
      expectedRowGroups: ['m-pm1-a', 'm-pm1-a', 'm-pm1-b', 'm-pm1-b'],
    },
  ])(
    'names Module-Motion groups by module id with contiguous runs for $name',
    ({ modules, kinds, expectedGroups, expectedRowGroups }) => {
      const { rows, groups } = mccRowBasis('module-motion', { modules, kinds, wafers: [] });

      expect(groups).toEqual(expectedGroups);
      expect(rows.map(r => r.group)).toEqual(expectedRowGroups);

      const groupIds = (groups ?? []).map(g => g.id);
      expect(new Set(groupIds).size).toBe(groupIds.length);
      const groupSet = new Set(groupIds);
      const met = new Set<string>();
      let prev: string | undefined;
      for (const row of rows) {
        expect(row.group).toBeDefined();
        expect(groupSet.has(row.group!)).toBe(true);
        if (row.group !== prev) {
          expect(met.has(row.group!)).toBe(false);
          met.add(row.group!);
          prev = row.group;
        }
      }
    },
  );

  it('keeps case and symbols distinct and orders non-route before route with numeric motion order', () => {
    const modules: MccModule[] = [
      { id: 'm-1', name: 'VTM', type: 'VTM' },
      { id: 'm-2', name: 'LL1', type: 'LL' },
    ];
    const kinds: MccKind[] = [
      { moduleId: 'm-1', motion: 'Step 10' },
      { moduleId: 'm-1', motion: 'Step 2' },
      { moduleId: 'm-1', motion: 'Purge' },
      { moduleId: 'm-1', motion: 'purge' },
      { moduleId: 'm-1', motion: 'Purge_1' },
      { moduleId: 'm-1', motion: 'Purge-1' },
      { moduleId: 'm-1', motion: 'Get', route: { fromId: 'm-2', toId: 'm-1' } },
      { moduleId: 'm-1', motion: 'Get' },
    ];

    const { rows } = mccRowBasis('module-motion', { modules, kinds, wafers: [] });
    const labels = rows.map(r => r.label);

    expect(new Set(rows.map(r => r.id)).size).toBe(kinds.length);
    expect(labels.indexOf('VTM Get')).toBeLessThan(labels.indexOf('VTM Get (LL1 - VTM)'));
    expect(labels.indexOf('VTM Step 2')).toBeLessThan(labels.indexOf('VTM Step 10'));
    expect(labels).toContain('VTM Purge');
    expect(labels).toContain('VTM purge');
    expect(labels).toContain('VTM Purge_1');
    expect(labels).toContain('VTM Purge-1');
  });

  it('prevents row id collision when motion names contain quotes, parentheses, or route separators', () => {
    const modules: MccModule[] = [
      { id: 'm-vtm', name: 'VTM', type: 'VTM' },
      { id: 'm-ll1', name: 'LL1', type: 'LL' },
      { id: 'm-pm1', name: 'PM1', type: 'PM' },
    ];
    const kinds: MccKind[] = [
      { moduleId: 'm-vtm', motion: 'Get', route: { fromId: 'm-ll1', toId: 'm-pm1' } },
      { moduleId: 'm-vtm', motion: 'Get (LL1 - PM1)' },
      { moduleId: 'm-vtm', motion: 'Get", "m-ll1", "m-pm1' },
    ];

    const { rows, basis } = mccRowBasis('module-motion', { modules, kinds, wafers: [] });
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map(r => r.id)).size).toBe(3);

    const { placement } = placeTimelineBars(
      { kind: Uint16Array.from([0, 1, 2]) },
      basis,
    );
    expect(new Set(placedRowIds(placement, rows)).size).toBe(3);
  });

  it.each<MccRowBasisId>(['module-motion', 'type-motion', 'module'])(
    'produces identical rows and bar row ids when kinds are shuffled (%s)',
    basisId => {
      const permutation = [4, 2, 5, 0, 3, 1];
      const shuffledKinds = permutation.map(idx => KINDS[idx]!);
      const barKinds = [0, 1, 2, 3, 4, 5];
      const remappedBarKinds = barKinds.map(k => permutation.indexOf(k));

      const original = mccRowBasis(basisId, { modules: MODULES, kinds: KINDS, wafers: WAFERS });
      const shuffled = mccRowBasis(basisId, {
        modules: MODULES,
        kinds: shuffledKinds,
        wafers: WAFERS,
      });

      expect(shuffled.rows).toEqual(original.rows);

      const originalPlaced = placeTimelineBars(
        { kind: Uint16Array.from(barKinds) },
        original.basis,
      ).placement;
      const shuffledPlaced = placeTimelineBars(
        { kind: Uint16Array.from(remappedBarKinds) },
        shuffled.basis,
      ).placement;

      expect(placedRowIds(shuffledPlaced, shuffled.rows)).toEqual(
        placedRowIds(originalPlaced, original.rows),
      );
    },
  );

  it('orders destinations by Module and Motions that compare equal by code unit, whatever the order of kinds', () => {
    const kinds: MccKind[] = [
      { moduleId: 'm-vtm', motion: 'Get', route: { fromId: 'm-vtm', toId: 'm-ll1' } },
      { moduleId: 'm-vtm', motion: 'Get', route: { fromId: 'm-vtm', toId: 'm-pm1' } },
      { moduleId: 'm-vtm', motion: 'Step 2' },
      { moduleId: 'm-vtm', motion: 'Step 02' },
    ];
    for (const given of [kinds, [...kinds].reverse()]) {
      expect(mccRowBasis('module-motion', { modules: MODULES, kinds: given, wafers: [] }).rows.map(r => r.label))
        .toEqual(['VTM Get (VTM - PM1)', 'VTM Get (VTM - LL1)', 'VTM Step 02', 'VTM Step 2']);
    }
  });

  it.each<{ label: string; basisId: MccRowBasisId; kind: MccKind; missingId: string }>([
    {
      label: 'unknown kind moduleId in module-motion',
      basisId: 'module-motion',
      kind: { moduleId: 'm-missing', motion: 'Purge' },
      missingId: 'm-missing',
    },
    {
      label: 'unknown route fromId in type-motion',
      basisId: 'type-motion',
      kind: { moduleId: 'm-vtm', motion: 'Get', route: { fromId: 'm-bad-from', toId: 'm-pm1' } },
      missingId: 'm-bad-from',
    },
    {
      label: 'unknown kind moduleId in wafer',
      basisId: 'wafer',
      kind: { moduleId: 'm-missing', motion: 'Purge' },
      missingId: 'm-missing',
    },
    {
      label: 'unknown route toId in module',
      basisId: 'module',
      kind: { moduleId: 'm-vtm', motion: 'Get', route: { fromId: 'm-ll1', toId: 'm-bad-to' } },
      missingId: 'm-bad-to',
    },
  ])('throws an Error naming the id for $label', ({ basisId, kind, missingId }) => {
    expect(() =>
      mccRowBasis(basisId, { modules: MODULES, kinds: [kind], wafers: WAFERS }),
    ).toThrow(missingId);
  });

  it('accepts null kind entries without creating rows, needing modules, or shifting later rowOf indices', () => {
    const sparseKinds: (MccKind | null)[] = [
      null,
      { moduleId: 'm-pm1', motion: 'Process' },
      null,
      { moduleId: 'm-pm2', motion: 'Purge' },
      { moduleId: 'm-vtm', motion: 'Get', route: { fromId: 'm-ll1', toId: 'm-pm1' } },
      null,
    ];
    const denseKinds: MccKind[] = sparseKinds.filter((k): k is MccKind => k !== null);

    for (const basisId of ['module-motion', 'type-motion', 'module'] as const) {
      const sparse = mccRowBasis(basisId, { modules: MODULES, kinds: sparseKinds, wafers: WAFERS });
      const dense = mccRowBasis(basisId, { modules: MODULES, kinds: denseKinds, wafers: WAFERS });

      expect(sparse.rows).toEqual(dense.rows);
      if (basisId === 'module') {
        expect('groups' in sparse).toBe(false);
        expect('groups' in dense).toBe(false);
      } else {
        expect(sparse.groups).toEqual(dense.groups);
      }
      expect(sparse.basis.rowOf.length).toBe(sparseKinds.length);
      expect(sparse.basis.rowOf[0]).toBe(TIMELINE_NO_ROW);
      expect(sparse.basis.rowOf[2]).toBe(TIMELINE_NO_ROW);
      expect(sparse.basis.rowOf[5]).toBe(TIMELINE_NO_ROW);
      expect(sparse.basis.rowOf[1]).toBe(dense.basis.rowOf[0]);
      expect(sparse.basis.rowOf[3]).toBe(dense.basis.rowOf[1]);
      expect(sparse.basis.rowOf[4]).toBe(dense.basis.rowOf[2]);

      const cols: TimelineColumns = { kind: Uint16Array.from([1, 3, 4, 0, 2]) };
      const placed = placeTimelineBars(cols, sparse.basis);
      expect(placed.unplaced).toBe(2);
      expect(placedRowIds(placed.placement, sparse.rows)).toEqual([
        dense.rows[dense.basis.rowOf[0]!]!.id,
        dense.rows[dense.basis.rowOf[1]!]!.id,
        dense.rows[dense.basis.rowOf[2]!]!.id,
        'NONE',
        'NONE',
      ]);

      const chunk: TimelineChunk = {
        key: 'c0',
        from: 0,
        to: 1000,
        start: Float64Array.from([10, 20, 30, 40, 50]),
        end: Float64Array.from([110, 220, 330, 440, 550]),
        carried: 0,
        barId: i => `b-${i}`,
      };
      const sums = sumTimelineRange([chunk], new Map([['c0', cols]]), sparse.basis, [0, 1000]);
      const denseCols: TimelineColumns = { kind: Uint16Array.from([0, 1, 2]) };
      const denseChunk: TimelineChunk = {
        key: 'c0',
        from: 0,
        to: 1000,
        start: Float64Array.from([10, 20, 30]),
        end: Float64Array.from([110, 220, 330]),
        carried: 0,
        barId: i => `b-${i}`,
      };
      const denseSums = sumTimelineRange([denseChunk], new Map([['c0', denseCols]]), dense.basis, [0, 1000]);
      expect(Array.from(sums.started)).toEqual(Array.from(denseSums.started));
      expect(Array.from(sums.ms)).toEqual(Array.from(denseSums.ms));
    }

    // Wafer basis ignores null kinds too without requiring a module for them.
    const waferSparse = mccRowBasis('wafer', { modules: MODULES, kinds: sparseKinds, wafers: WAFERS });
    const waferDense = mccRowBasis('wafer', { modules: MODULES, kinds: denseKinds, wafers: WAFERS });
    expect(waferSparse.rows).toEqual(waferDense.rows);
    expect('groups' in waferSparse).toBe(false);
    expect('groups' in waferDense).toBe(false);
  });
});
