import { expect, it, vi } from 'vitest';
import { reduceSaveShare, type SaveShareState } from '../save-share-flow';

const idle: SaveShareState = { kind: 'idle' };
const attempt = Symbol();
const pending = { unit: 'menu-view', name: 'Copy' } as const;

it.each([false, true])('settles a closed save with its completion result (%s)', saved => {
  const resolve = vi.fn();
  const opened = reduceSaveShare(idle, { type: 'open-save', attempt, resolve }).state;
  const saving = saved ? reduceSaveShare(opened, { type: 'saved', attempt }).state : opened;
  expect(reduceSaveShare(saving, { type: 'close-save', attempt })).toEqual({ state: idle, settle: { resolve, ok: saved } });
  expect(resolve).not.toHaveBeenCalled();
});

it('requires save close before handoff and keeps its pending switch waiting (#4755)', () => {
  const resolve = vi.fn();
  const opened = reduceSaveShare(idle, { type: 'open-save', attempt, resolve }).state;
  const prepared = reduceSaveShare(opened, { type: 'prepare-share', attempt, pending }).state;
  expect(reduceSaveShare(prepared, { type: 'open-share', attempt }).state).toBe(prepared);
  const closed = reduceSaveShare(prepared, { type: 'close-save', attempt });
  expect(closed).toEqual({ state: { kind: 'handing-off', attempt, resolve, pending } });
  expect(reduceSaveShare(closed.state, { type: 'open-share', attempt }).state).toMatchObject({ kind: 'sharing', resolve, pending });
});

it('retains the reread version while clearing the error for a share retry', () => {
  const resolve = vi.fn();
  const sharing = reduceSaveShare({ kind: 'handing-off', attempt, resolve, pending }, { type: 'open-share', attempt }).state;
  const created = reduceSaveShare(sharing, { type: 'created', attempt, view: { id: 'copy', version: 1 } }).state;
  const reread = reduceSaveShare(created, { type: 'created', attempt, view: { id: 'copy', version: 2 } }).state;
  const refused = reduceSaveShare(reread, { type: 'share-error', attempt, error: 'Conflict' }).state;
  expect(reduceSaveShare(refused, { type: 'share-error', attempt, error: null }).state).toEqual({
    kind: 'sharing', attempt, resolve, pending, created: { id: 'copy', version: 2 }, error: null,
  });
});

const previous = Symbol();
const saving: SaveShareState = { kind: 'saving', attempt, resolve: vi.fn(), outcome: { kind: 'unfinished' } };
const handingOff: SaveShareState = { kind: 'handing-off', attempt, resolve: vi.fn(), pending };
const sharing: SaveShareState = { kind: 'sharing', attempt, resolve: vi.fn(), pending, error: null };
const shared: SaveShareState = { kind: 'shared', attempt, resolve: vi.fn(), holdsPanels: true };

it.each([
  { state: saving, event: { type: 'saved', attempt: previous } },
  { state: saving, event: { type: 'prepare-share', attempt: previous, pending } },
  { state: saving, event: { type: 'close-save', attempt: previous } },
  { state: handingOff, event: { type: 'open-share', attempt: previous } },
  { state: sharing, event: { type: 'created', attempt: previous, view: { id: 'old', version: 1 } } },
  { state: sharing, event: { type: 'share-error', attempt: previous, error: 'Conflict' } },
  { state: sharing, event: { type: 'shared', attempt: previous } },
  { state: sharing, event: { type: 'close-share', attempt: previous } },
  { state: shared, event: { type: 'close-share', attempt: previous } },
  { state: sharing, event: { type: 'leave', attempt: previous } },
] satisfies { state: SaveShareState; event: Parameters<typeof reduceSaveShare>[1] }[])('ignores $event.type from a previous attempt while $state.kind', ({ state, event }) => {
  const result = reduceSaveShare(state, event);
  expect(result.state).toBe(state);
  expect(result.settle).toBeUndefined();
});

type Step = Parameters<typeof reduceSaveShare>[1] extends infer E ? E extends { attempt: unknown } ? Omit<E, 'attempt'> : never : never;
const toShare: Step[] = [{ type: 'prepare-share', pending }, { type: 'close-save' }, { type: 'open-share' }];
const created: Step = { type: 'created', view: { id: 'copy', version: 1 } };
const refused: Step = { type: 'share-error', error: 'Conflict' };

it.each<[string, Step[], boolean]>([
  ['the save dialog closed after a save', [{ type: 'saved' }, { type: 'close-save' }], true],
  ['the save dialog closed without a save', [{ type: 'close-save' }], false],
  ['the share step closed after the share', [...toShare, created, { type: 'shared' }, { type: 'close-share' }], true],
  ['the share step closed after a retried share', [...toShare, created, refused, { type: 'share-error', error: null }, { type: 'shared' }, { type: 'close-share' }], true],
  ['the share step closed before saving', [...toShare, { type: 'close-share' }], false],
  ['the share step closed after a refused save', [...toShare, refused, { type: 'close-share' }], false],
  ['the share step closed after a refused share', [...toShare, created, refused, { type: 'close-share' }], false],
  ['the selector left in the save dialog', [{ type: 'leave' }], false],
  ['the selector left before the share step opened', [...toShare.slice(0, 2), { type: 'leave' }], false],
  ['the selector left in the share step', [...toShare, created, { type: 'leave' }], false],
  ['the selector left after the share', [...toShare, created, { type: 'shared' }, { type: 'leave' }], false],
])('answers once, at the end of the attempt: %s', (_name, steps, ok) => {
  const resolve = vi.fn();
  const run = (from: SaveShareState, step: Step) => reduceSaveShare(from, { ...step, attempt } as Parameters<typeof reduceSaveShare>[1]);
  let state = reduceSaveShare(idle, { type: 'open-save', attempt, resolve }).state;
  const settled = steps.map(step => {
    const result = run(state, step);
    ({ state } = result);
    return result.settle;
  });
  expect(settled).toEqual([...steps.slice(1).map(() => undefined), { resolve, ok }]);
  expect(state).toEqual(idle);
  for (const step of [{ type: 'close-save' }, { type: 'close-share' }, { type: 'leave' }] satisfies Step[]) expect(run(state, step)).toEqual({ state: idle });
});

const panels = (id: string) => ({ version: 1 as const, instances: [{ id, source: { kind: 'declared' as const, panel: id }, inputs: [], outputs: [] }] });
const mine = panels('mine');
const reordered = { instances: [{ outputs: [], inputs: [], source: { panel: 'mine', kind: 'declared' as const }, id: 'mine' }], version: 1 as const };
it.each([
  ['the first save, with no reread', [mine], true],
  ['the same panels at a newer version', [mine, mine], true],
  ['the same panels in another key order', [mine, reordered], true],
  ['other panels', [mine, panels('theirs')], false],
  ['no panels any more', [mine, null], false],
  ['the same panels again at the latest reread', [mine, panels('theirs'), mine], true],
  ['other panels at the latest reread only', [mine, mine, panels('theirs')], false],
  ['panels where the first save had none', [null, panels('theirs')], true],
  ['a condition set', [undefined, undefined], true],
])('answers a finished share by whether the copy holds the panels of the first save: %s (#4755)', (_name, copies, ok) => {
  const resolve = vi.fn();
  let state: SaveShareState = { kind: 'sharing', attempt, resolve, pending, error: null };
  copies.forEach((held, at) => { ({ state } = reduceSaveShare(state, { type: 'created', attempt, view: { id: 'copy', version: at + 1, panels: held } })); });
  ({ state } = reduceSaveShare(state, { type: 'shared', attempt }));
  expect(state.kind).toBe('shared');
  expect(reduceSaveShare(state, { type: 'close-share', attempt })).toEqual({ state: idle, settle: { resolve, ok } });
});

it('refuses a second opener at once and keeps the open attempt', () => {
  const resolve = vi.fn();
  expect(reduceSaveShare(sharing, { type: 'open-save', attempt: Symbol(), resolve })).toEqual({ state: sharing, settle: { resolve, ok: false } });
});
