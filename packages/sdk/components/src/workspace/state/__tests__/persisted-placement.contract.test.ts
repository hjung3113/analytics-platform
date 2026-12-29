import { expect, it } from 'vitest';
import { CAP } from '../../../dock/engine/shares';
import { migrate } from '../migrate';
import { placementTarget, restorePlacement } from '../placement';
import { parseStoredWorkspace, restoreWorkspace } from '../read';
import { standaloneWorkspaceKeys } from '../storage';
import { readRawRecord, writeRawBaseRecord } from './seedStorage';
import type { Ctx, WorkspaceState } from '../types';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const base = { version: 2, preset: 'base', layout: { mode: 'fit', root: group('a') } };
const box = { x: -10, y: 25, width: 320, height: 240 };
const float = (value: unknown) => ({ place: { at: 'float', box: value } });
const edge = (value: unknown, order: unknown, open: unknown) => ({ place: { at: 'edge', edge: value, order, open } });
const hiddenWithSlot = (slot: unknown) => ({ place: { at: 'hidden' }, slot });
const readPanel = (panel: unknown) => migrate({ ...base, panels: { b: panel } })?.panels?.b;

it('keeps a valid offscreen floating box and drops boxes with an invalid coordinate or extent', () => {
  expect(readPanel(float(box))).toEqual(float(box));
  for (const invalid of [
    null, { ...box, x: '-10' }, { ...box, x: -0.5 }, { ...box, x: Infinity },
    { ...box, y: '25' }, { ...box, y: -0.5 }, { ...box, y: Infinity },
    { ...box, width: 0 }, { ...box, width: '320' },
    { ...box, height: 1.5 }, { ...box, height: Number.MAX_SAFE_INTEGER + 1 },
  ]) expect(readPanel(float(invalid))).toBeUndefined();
  expect(readPanel({ place: { at: 'popout', box, edgeOrder: -1 } })).toEqual({ place: { at: 'popout', box } });
});

it('recognizes each edge open state and rejects invalid persisted edge intent independently', () => {
  for (const open of ['closed', 'overlay', 'docked']) expect(readPanel(edge('bottom', 0, open))).toEqual(edge('bottom', 0, open));
  for (const invalid of [edge('middle', 0, 'closed'), edge('left', -1, 'overlay'), edge('top', 0.5, 'docked'), edge('right', 0, 'open')]) {
    expect(readPanel(invalid)).toBeUndefined();
  }
  expect(readPanel({ place: { at: 'hidden' }, edge: 'right', home: 'free' })).toEqual({ place: { at: 'hidden' }, edge: 'right', home: 'free' });
  expect(readPanel({ place: { at: 'hidden' }, edge: 'middle', home: 'invalid' })).toEqual({ place: { at: 'hidden' } });
});

it('keeps only compatible finite row shares and widths from persisted v2 state', () => {
  expect(migrate({
    ...base,
    sharedRows: {
      a: { share: { w: 1, of: CAP }, height: 1, widths: { a: CAP, b: CAP + 1, c: 0 } },
      b: { share: { w: 1, of: CAP + 1 }, height: 0.5 },
      c: { share: { w: 1, of: 1 } },
      d: { share: { w: 0, of: 2 } },
      e: { share: { w: 0.5, of: 3 } },
    },
  })?.sharedRows).toEqual({
    a: { share: { w: 1, of: CAP }, height: 1, widths: { a: CAP } },
    b: {}, c: {}, d: {}, e: {},
  });
});

it('keeps a full-budget collapsed slot and drops invalid branch slots without hiding the workspace', () => {
  const branch = { type: 'branch', dir: 'row', sizes: [CAP - 1, 1], children: [group('a'), group('b')] };
  const slot = {
    panels: ['b'], path: [], index: 1, share: { w: 1, of: CAP }, collapsed: branch,
    branch, survivorWeight: CAP - 1, remaining: group('a'),
  };
  expect(readPanel(hiddenWithSlot(slot))).toEqual(hiddenWithSlot(slot));
  const { survivorWeight: _width, ...withoutWidth } = slot;
  expect(readPanel(hiddenWithSlot({ ...slot, survivorWeight: CAP }))).toEqual(hiddenWithSlot(withoutWidth));
  for (const invalid of [
    { ...slot, index: 2 }, { ...slot, path: [-1] }, { ...slot, branch: group('a') },
    { ...slot, share: { w: 1, of: 1 } }, { ...slot, share: null }, { ...slot, panels: [] },
  ]) expect(readPanel(hiddenWithSlot(invalid))).toEqual({ place: { at: 'hidden' } });
  expect(readPanel(hiddenWithSlot({ ...withoutWidth, branch: undefined, collapsed: undefined, row: 1, share: { px: 375 } })))
    .toEqual(hiddenWithSlot({ panels: ['b'], path: [], index: 1, remaining: group('a'), row: 1, share: { px: 375 } }));
});

it('keeps departure witnesses only for the panel actually owned by its slot', () => {
  const slot = { panels: ['b'], path: [], index: 1, tab: { group: ['a', 'b'], at: 1 } };
  const good = { panelId: 'b', slot, outside: ['c'] };
  const mismatched = { panelId: 'd', slot };
  expect(migrate({ ...base, memory: {
    marked: ['b'],
    receivers: { b: ['a'], c: [], d: ['a', 5] },
    departures: [good, mismatched, null, { panelId: 1, slot }, { ...good, outside: [5] }],
  } })?.memory).toEqual({
    marked: ['b'], receivers: { b: ['a'] }, departures: [good, { panelId: 'b', slot }],
  });
});

it('refuses a persisted replay window that starts at the last child and overruns the split', () => {
  const live = { type: 'branch' as const, dir: 'row' as const, sizes: [60, 40], children: [group('a'), group('b')] };
  const sibling = { ...live, sizes: [1, 3], children: [group('b'), group('c')] };
  const collapsed = { type: 'branch' as const, dir: 'column' as const, sizes: [3, 7], children: [group('d'), sibling] };
  const departure = {
    panelId: 'd', slot: {
      panels: ['d'], path: [1], index: 0, remaining: live, branch: collapsed, collapsed,
      share: { w: 3, of: 10 }, flatten: { k: 1, before: [60, 40, 3, 7] }, after: [60, 10, 30], flattenAt: 1,
    },
  };
  const stored: WorkspaceState = {
    version: 2, preset: 'base', layout: { mode: 'fit', root: live }, memory: { departures: [departure] },
  };
  const ctx: Ctx = { viewport: null, spec: {
    primaryId: 'a', panelIds: ['a', 'b', 'd'], initialPreset: 'base', presets: [], features: { returnTo: 'slot' },
  } };
  const keys = standaloneWorkspaceKeys('partial-replay');
  writeRawBaseRecord(localStorage, keys, stored);
  const preference = readRawRecord(localStorage, keys);
  const saved = parseStoredWorkspace(preference, ctx);
  const record = saved?.memory?.departures?.[0];
  if (!saved || !record) throw new Error('Expected the v2 departure record to survive migration');
  expect(saved.layout).toEqual(stored.layout);
  expect(record).toEqual(departure);
  expect(placementTarget(saved.layout, record)).toMatchObject({ row: 0, path: [] });
  expect(restorePlacement(saved.layout, record)).toBeUndefined();
  const restored = restoreWorkspace(preference, ctx);
  expect(restored.hasStoredState).toBe(true);
  expect(restored.state.layout).toEqual({
    mode: 'fit', root: { ...live, children: [{ ...group('a'), panels: ['a', 'd'] }, group('b')] },
  });
});
