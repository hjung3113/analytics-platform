import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import type { Command, Ctx, WorkspaceState } from '../types';
import { initializedWorkspace, readWorkspace } from '../read';

// Workspace command identity
{
const ctx: Ctx = {
  spec: {
    panelIds: ['p', 'a'], primaryId: 'p', initialPreset: 'base', presets: [],
    features: { panels: { missing: { autoHide: true, popout: true } } },
  },
  viewport: null,
};
const state: WorkspaceState = {
  version: 2, preset: 'base',
  layout: { mode: 'stack', rows: [
    { node: { type: 'group', panels: ['p'], active: 'p' } },
    { node: { type: 'group', panels: ['a'], active: 'a' } },
  ] },
};

it('keeps a workspace with the same maximize snapshot', () => {
  const maximized = applyCommand(state, { type: 'maximize', panelId: 'p' }, ctx);
  expect(applyCommand(maximized, { type: 'maximize', panelId: 'p' }, ctx)).toBe(maximized);
});

it.each([
  { type: 'resizeEdge', edge: 'left', px: 300 },
  { type: 'align', edge: 'top', value: 'right' },
] satisfies Command[])('keeps a workspace when $type repeats the current value', command => {
  const changed = applyCommand(state, command, ctx);
  expect(applyCommand(changed, command, ctx)).toBe(changed);
});

const box = { x: 8, y: 9, width: 240, height: 180 };
const target = { panelId: 'p', position: 'center' } as const;

it.each([
  { type: 'move', panelId: 'missing', target },
  { type: 'split', panelId: 'missing', target },
  { type: 'dockEdge', panelId: 'missing' },
  { type: 'dismiss', panelId: 'missing' },
  { type: 'peek', panelId: 'missing' },
  { type: 'popout', panelId: 'missing' },
  { type: 'moveFloat', panelId: 'missing', box },
  { type: 'delete', panelId: 'missing' },
] satisfies Command[])('keeps a workspace when $type targets a missing panel', command => {
  expect(applyCommand(state, command, ctx)).toBe(state);
});

it('keeps a hidden panel on repeated delete while its declaration is still present', () => {
  const hidden = applyCommand(state, { type: 'delete', panelId: 'a' }, ctx);
  expect(applyCommand(hidden, { type: 'delete', panelId: 'a' }, ctx)).toBe(hidden);
});

it('keeps an unchanged fit layout for native resize and keyboard boundary at zero delta', () => {
  const first = { type: 'group', panels: ['p'], active: 'p' } as const;
  const second = { type: 'group', panels: ['a'], active: 'a' } as const;
  const fit: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root: {
    type: 'branch', dir: 'row', sizes: [37, 63],
    children: [{ ...first, panels: ['p'] }, { ...second, panels: ['a'] }],
  } } };
  const limit = { minimum: 0, maximum: Infinity };

  expect(applyCommand(fit, {
    type: 'engineEdit', edit: { kind: 'resize', path: { row: 0, path: [] }, px: [37, 63], index: 0, limits: [limit, limit] },
  }, ctx)).toBe(fit);
  expect(applyCommand(fit, {
    type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: 0, minimums: [0, 0] },
  }, ctx)).toBe(fit);
});
}


// Self-targeted moves
{
it('keeps the original state when the active panel is dropped onto itself', () => {
  const root = {
    type: 'branch', dir: 'column', sizes: [1, 100],
    children: [
      { type: 'group', panels: ['p'], active: 'p' },
      { type: 'group', panels: ['a'], active: 'a' },
    ],
  } satisfies Extract<WorkspaceState['layout'], { mode: 'fit' }>['root'];
  const state: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root } };
  const ctx: Ctx = {
    spec: { panelIds: ['p', 'a'], primaryId: 'p', initialPreset: 'base', presets: [{ id: 'base', layout: root }] },
    viewport: null,
  };

  expect(applyCommand(state, {
    type: 'move', panelId: 'p', target: { panelId: 'p', position: 'center' },
  }, ctx)).toBe(state);
});
}


// Independent changes preserve other state
{
const p = { type: 'group' as const, panels: ['p'], active: 'p' };
const a = { type: 'group' as const, panels: ['a'], active: 'a' };
const ctx: Ctx = { spec: { panelIds: ['p', 'a'], primaryId: 'p', initialPreset: 'base', presets: [] }, viewport: null };
const fit: WorkspaceState = { version: 2, preset: 'base', layout: { mode: 'fit', root: p } };
const stack: WorkspaceState = { ...fit, layout: { mode: 'stack', rows: [{ node: p }, { node: a, px: 415 }] } };

it('keeps distinct hidden intent fields until a declared delete clears each of them', () => {
  const fields = [
    { edge: 'top' as const },
    { home: 'edge' as const },
    { slot: { panels: ['a'], path: [], index: 1, share: { px: 415 } } },
  ];
  for (const intent of fields) {
    const input: WorkspaceState = { ...fit, panels: { a: { place: { at: 'hidden' }, ...intent } } };
    const cleaned = applyCommand(input, { type: 'delete', panelId: 'a' }, ctx);
    expect(cleaned).toStrictEqual({ ...fit, panels: { a: { place: { at: 'hidden' } } } });
    expect(applyCommand(cleaned, { type: 'delete', panelId: 'a' }, ctx)).toBe(cleaned);
  }
});

it('keeps unaffected deletion memory and clears an absent ID from marks, outside witnesses and receivers', () => {
  const spec = { ...ctx.spec, panelIds: ['p'] };
  const departure = { panelId: 'a', outside: ['x'], slot: {
    panels: ['a'], path: [], index: 1, remaining: p, tab: { group: ['p', 'a'], at: 1 },
  } };
  const input: WorkspaceState = { ...fit, memory: {
    marked: ['a', 'x'], departures: [departure], receivers: { a: ['x', 'p'], x: ['p'] },
  } };
  const next = applyCommand(input, { type: 'delete', panelId: 'x' }, { ...ctx, spec });
  expect(next.memory).toMatchObject({ marked: ['a'], departures: [{ ...departure, outside: [] }], receivers: { a: ['p'] } });
  expect(next.memory?.receivers).toEqual({ a: ['p'] });
  expect(applyCommand(next, { type: 'delete', panelId: 'x' }, { ...ctx, spec })).toBe(next);
});

it('deleting the only unused receiver removes its empty memory entry', () => {
  const input: WorkspaceState = { ...fit, memory: { receivers: { a: ['x'] } } };
  const next = applyCommand(input, { type: 'delete', panelId: 'x' }, { ...ctx, spec: { ...ctx.spec, panelIds: ['p'] } });
  expect(next.layout).toBe(input.layout);
  expect(next.memory?.receivers).toBeUndefined();
});

it('keeps canonical stack rows and replaces a repaired row without copying its neighbours', () => {
  const dirty: WorkspaceState = { ...fit, layout: { mode: 'stack', rows: [
    { node: { ...p, panels: ['p', 'p'] }, px: 404 },
    { node: a, px: 415 },
  ] } };
  expect(readWorkspace(stack, ctx.spec, ctx)).toBe(stack);
  const result = readWorkspace(dirty, ctx.spec, ctx);
  expect(result.layout).toEqual({ mode: 'stack', rows: [{ node: p, px: 404 }, { node: a, px: 415 }] });
  if (result.layout.mode === 'stack' && dirty.layout.mode === 'stack') {
    expect(result.layout.rows[1]).toBe(dirty.layout.rows[1]);
  }
});

it('restoring stack heights keeps existing heights while filling an unmeasured row', () => {
  const measured = { ...ctx, viewport: { oneRow: 700, visible: 650, fitBaseline: 800 } };
  const next = applyCommand(stack, { type: 'restoreRows' }, measured);
  expect(next.layout).toEqual({ mode: 'stack', rows: [{ node: p, px: 360 }, { node: a, px: 415 }] });
});

it('preserves an unchanged maximized layout only when there are no saved open edges to clear', () => {
  const input: WorkspaceState = { ...fit, maximized: { panelId: 'p', restore: { openEdges: ['top'] } } };
  const next = applyCommand(input, { type: 'maximize', panelId: 'p' }, ctx);
  expect(next.layout).toBe(fit.layout);
  expect(next.maximized).toEqual({ panelId: 'p', restore: { openEdges: [] } });
  expect(applyCommand(next, { type: 'maximize', panelId: 'p' }, ctx)).toBe(next);
});

it('retains a declared hidden intent when deleting a different absent ID does not touch any record', () => {
  const input: WorkspaceState = {
    ...fit,
    panels: { a: { place: { at: 'hidden' } } },
    memory: { marked: ['b'], receivers: { b: ['p'] }, departures: [{
      panelId: 'b', slot: { panels: ['b'], path: [], index: 1, remaining: p, tab: { group: ['p', 'b'], at: 1 } },
    }] },
  };
  expect(applyCommand(input, { type: 'delete', panelId: 'x' }, ctx)).toBe(input);
});

it('adds a shell width when another edge has already been measured', () => {
  const input: WorkspaceState = { ...fit, shell: { edges: { left: { px: 302 } } } };
  const next = applyCommand(input, { type: 'resizeEdge', edge: 'right', px: 315 }, ctx);
  expect(next.layout).toBe(input.layout);
  expect(next.shell?.edges).toEqual({ left: { px: 302 }, right: { px: 315 } });
});

it('initializes corner alignment from a shell containing only measurements', () => {
  const input: WorkspaceState = { ...fit, shell: { edges: { left: { px: 302 } } } };
  const next = applyCommand(input, { type: 'align', edge: 'top', value: 'right' }, ctx);
  expect(next.layout).toBe(input.layout);
  expect(next.shell).toEqual({ edges: { left: { px: 302 } }, align: { top: 'right' } });
});

it('restores the stored preset when an empty Fit group is pruned', () => {
  const input: WorkspaceState = { ...fit, layout: { mode: 'fit', root: { ...p, panels: [] } } };
  expect(applyCommand(input, { type: 'stage' }, ctx).layout).toEqual({
    mode: 'fit', root: { ...p, panels: ['p', 'a'] },
  });
});
}


// #3580: a preset or reset that gives the same value
{
const group = (id: string) => ({ type: 'group' as const, panels: [id], active: id });
const layout = { type: 'branch' as const, dir: 'column' as const, sizes: [60, 40], children: [group('p'), group('a')] };
const viewport = { visible: 900, fitBaseline: 850, oneRow: 800 };
const cases = (['fit', 'stack'] as const).flatMap(initialMode => [null, viewport].flatMap(measured =>
  [undefined, new Set<string>(), new Set(['away'])].map(awayIds => ({
    name: `${initialMode}, ${measured ? 'measured' : 'unmeasured'}, ${awayIds ? `${awayIds.size} away` : 'no steps'}`,
    ctx: { viewport: measured, spec: {
      panelIds: ['p', 'a'], primaryId: 'p', initialPreset: 'base', initialMode, presets: [{ id: 'base', layout }],
      preferredHeights: new Map([['a', 420]]), sharedRows: [{ id: 'row', panels: ['a'] }], ...(awayIds ? { awayIds } : {}),
    } } satisfies Ctx,
  }))));
const commands = [{ type: 'reset' }, { type: 'preset', id: 'base' }] satisfies Command[];

it.each(cases)('reset and the preset in use keep the default arrangement as it is: $name', ({ ctx }) => {
  const initial = initializedWorkspace(ctx);
  for (const command of commands) {
    const settled = applyCommand(initial, command, ctx);
    expect(settled.layout, command.type).toEqual(initial.layout);
    expect(applyCommand(settled, command, ctx), command.type).toBe(settled);
    // With steps, a reset also says so for the other steps (#4748).
    if (command.type === 'reset' && ctx.spec.awayIds) expect(settled).toStrictEqual({ ...initial, declared: initial.preset });
    else expect(settled, `${command.type} of the opened state`).toBe(initial);
  }
});

const ctx: Ctx = { viewport: null, spec: { panelIds: ['p', 'a'], primaryId: 'p', initialPreset: 'base', initialMode: 'fit', presets: [{ id: 'base', layout }] } };
const initial = initializedWorkspace(ctx);
it.each([
  ['marks', { memory: { marked: ['a'] } }],
  ['departures', { memory: { departures: [{ panelId: 'x', slot: { panels: ['x'], path: [], index: 1, branch: layout, share: { w: 1, of: 3 } } }] } }],
  ['otherMode', { otherMode: { preset: 'base', layout: initial.layout, entered: initial.layout } }],
  ['maximized', { maximized: { panelId: 'p', restore: { openEdges: [] } } }],
  ['hiddenLayout', { hiddenLayout: { base: initial.layout, hidden: ['a'] } }],
  ['wholeLayout', { wholeLayout: initial.layout }],
] satisfies [string, Partial<WorkspaceState>][])('reset and preset still clear %s beside an unchanged layout', (key, extra) => {
  for (const command of commands) {
    const next = applyCommand({ ...initial, ...extra }, command, ctx);
    expect(next, command.type).toStrictEqual(initial);
    expect(next, `${command.type} ${key}`).not.toHaveProperty(key);
  }
});

it('reset clears a remembered shared row, and a Stack reset records a preference not seen before', () => {
  expect(applyCommand({ ...initial, sharedRows: { row: { height: 500 } } }, { type: 'reset' }, ctx)).toStrictEqual(initial);
  const stack: Ctx = { ...ctx, spec: { ...ctx.spec, initialMode: 'stack', preferredHeights: new Map([['a', 420]]), rowPreferred: node => node.type === 'group' && node.panels.includes('a') ? 420 : undefined } };
  const { preferredSeen, ...unseen } = initializedWorkspace(stack);
  expect(preferredSeen).toEqual({ a: 420 });
  expect(applyCommand(unseen, { type: 'reset' }, stack).preferredSeen).toEqual({ a: 420 });
});
}
