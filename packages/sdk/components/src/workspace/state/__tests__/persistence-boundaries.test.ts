import { expect, it } from 'vitest';
import { migrate } from '../migrate';
import { readWorkspace } from '../read';
import type { Ctx } from '../types';

const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const base = { version: 2, preset: 'base', layout: { mode: 'fit', root: group('a') } };

it('drops unreadable and malformed optional memories while keeping the fit tree', () => {
  const unreadable = {
    get panels(): never { throw new Error('unreadable slot'); },
  };
  const raw = {
    ...base,
    panels: {
      b: { place: { at: 'hidden' }, slot: unreadable },
      c: { place: { at: 'invalid' } },
    },
    sharedRows: { b: { height: 380, widths: { b: 1, c: 1.5 }, obsolete: 2 } },
  };
  expect(migrate(raw)).toEqual({
    ...base,
    panels: { b: { place: { at: 'hidden' } } },
    sharedRows: { b: { height: 380, widths: { b: 1 } } },
  });
});

it('preserves intent, maximized edges and corner alignment when stripping unknown persisted fields', () => {
  expect(migrate({
    ...base,
    panels: { b: { place: { at: 'popout', box: null, edgeOrder: 2, extra: true }, home: 'edge' } },
    shell: { edges: { left: { px: 400 }, bogus: { px: 200 } }, align: { top: 'right', bottom: 'invalid' }, extra: true },
    maximized: { panelId: 'a', restore: { openEdges: ['left', 'bottom'], extra: true } },
  })).toEqual({
    ...base,
    panels: { b: { place: { at: 'popout', box: null, edgeOrder: 2 }, home: 'edge' } },
    shell: { edges: { left: { px: 400 } }, align: { top: 'right' } },
    maximized: { panelId: 'a', restore: { openEdges: ['left', 'bottom'] } },
  });
  expect(migrate({ ...base, shell: { align: { bottom: 'right' } }, preferredSeen: { a: 625, b: -1 } })).toEqual({
    ...base, shell: { align: { bottom: 'right' } }, preferredSeen: { a: 625 },
  });
});

it('uses the declared default when the stored v2 preference cannot be decoded', () => {
  const primary = group('a');
  const spec: Ctx['spec'] = { panelIds: ['a'], primaryId: 'a', initialPreset: 'base', initialMode: 'fit', presets: [
    { id: 'other', layout: primary }, { id: 'base', layout: primary },
  ] };
  const ctx: Ctx = { spec: { ...spec, initialPreset: 'other' }, viewport: null };
  const unreadable = { get version(): never { throw new Error('unreadable state'); } };
  expect(migrate(unreadable)).toBeNull();
  expect(readWorkspace(unreadable, spec, ctx)).toEqual({ ...base, arranged: false });
  expect(readWorkspace({ version: 2, preset: 'other', layout: null }, spec, ctx)).toEqual({ ...base, arranged: false });
  expect(readWorkspace({ ...base, preset: 'missing' }, spec, ctx)).toEqual({ ...base, arranged: true });
});

it('repairs duplicate stack panels, projects a surviving column and clears stale maximize', () => {
  const a = group('a');
  const b = group('b');
  const c = group('c');
  const spec: Ctx['spec'] = { panelIds: ['a', 'b', 'c'], primaryId: 'a', initialPreset: 'base', presets: [] };
  const ctx: Ctx = { spec, viewport: null };
  const raw = {
    ...base,
    layout: { mode: 'stack', rows: [
      { node: a, px: 400 },
      { node: a, px: 600 },
      { node: { type: 'branch', dir: 'row', sizes: [1, 1], children: [
        a, { type: 'branch', dir: 'column', sizes: [2, 1], children: [b, c] },
      ] }, px: 700 },
    ] },
    maximized: { panelId: 'a', restore: { openEdges: [] } },
  };
  expect(readWorkspace(raw, spec, ctx)).toEqual({
    ...base,
    arranged: true,
    layout: { mode: 'stack', rows: [{ node: a, px: 400 }, { node: b }, { node: c }] },
  });
});

it('records rounded preferred heights when initializing a stale workspace', () => {
  const a = group('a');
  const spec: Ctx['spec'] = {
    panelIds: ['a'], primaryId: 'a', initialPreset: 'base', presets: [],
    preferredHeights: new Map([['a', 432.6]]),
  };
  expect(readWorkspace(null, spec, { spec, viewport: null })).toEqual({
    ...base, arranged: false, layout: { mode: 'stack', rows: [{ node: a }] }, preferredSeen: { a: 433 },
  });
});

it('repairs invalid active tabs and uses the primary when a malformed preset cannot be read', () => {
  const a = group('a');
  const broken = { id: 'broken', get layout(): never { throw new Error('unreadable preset'); } };
  const spec: Ctx['spec'] = { panelIds: ['a'], primaryId: 'a', initialMode: 'fit', initialPreset: 'broken', presets: [broken] };
  const ctx: Ctx = { spec, viewport: null };
  expect(readWorkspace(null, spec, ctx)).toEqual({ version: 2, preset: 'broken', arranged: false, layout: { mode: 'fit', root: a } });
  expect(readWorkspace({ ...base, layout: { mode: 'fit', root: { ...a, active: 'missing' } } }, spec, ctx))
    .toEqual({ version: 2, preset: 'broken', arranged: true, layout: { mode: 'fit', root: a } });
});
