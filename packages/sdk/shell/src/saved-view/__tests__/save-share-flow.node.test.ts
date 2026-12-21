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

it('requires save close before handoff and settles its pending switch false', () => {
  const resolve = vi.fn();
  const opened = reduceSaveShare(idle, { type: 'open-save', attempt, resolve }).state;
  const prepared = reduceSaveShare(opened, { type: 'prepare-share', attempt, pending }).state;
  expect(reduceSaveShare(prepared, { type: 'open-share', attempt }).state).toBe(prepared);
  const closed = reduceSaveShare(prepared, { type: 'close-save', attempt });
  expect(closed).toEqual({ state: { kind: 'handing-off', attempt, pending }, settle: { resolve, ok: false } });
  expect(reduceSaveShare(closed.state, { type: 'open-share', attempt }).state).toMatchObject({ kind: 'sharing', pending });
});

it('retains the reread version while clearing the error for a share retry', () => {
  const sharing = reduceSaveShare({ kind: 'handing-off', attempt, pending }, { type: 'open-share', attempt }).state;
  const created = reduceSaveShare(sharing, { type: 'created', attempt, view: { id: 'copy', version: 1 } }).state;
  const reread = reduceSaveShare(created, { type: 'created', attempt, view: { id: 'copy', version: 2 } }).state;
  const refused = reduceSaveShare(reread, { type: 'share-error', attempt, error: 'Conflict' }).state;
  expect(reduceSaveShare(refused, { type: 'share-error', attempt, error: null }).state).toEqual({
    kind: 'sharing', attempt, pending, created: { id: 'copy', version: 2 }, error: null,
  });
});

const previous = Symbol();
const saving: SaveShareState = { kind: 'saving', attempt, resolve: vi.fn(), outcome: { kind: 'unfinished' } };
const handingOff: SaveShareState = { kind: 'handing-off', attempt, pending };
const sharing: SaveShareState = { kind: 'sharing', attempt, pending, error: null };
const shared: SaveShareState = { kind: 'shared', attempt };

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
] satisfies { state: SaveShareState; event: Parameters<typeof reduceSaveShare>[1] }[])('ignores $event.type from a previous attempt while $state.kind', ({ state, event }) => {
  const result = reduceSaveShare(state, event);
  expect(result.state).toBe(state);
  expect(result.settle).toBeUndefined();
});
