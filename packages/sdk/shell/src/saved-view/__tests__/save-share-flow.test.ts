import { expect, it, vi } from 'vitest';
import { reduceSaveShare, type SaveShareState } from '../save-share-flow';

const idle: SaveShareState = { kind: 'idle' };
const pending = { unit: 'menu-view', name: 'Copy' } as const;

it.each([false, true])('settles a closed save with its completion result (%s)', saved => {
  const resolve = vi.fn();
  const opened = reduceSaveShare(idle, { type: 'open-save', resolve }).state;
  const saving = saved ? reduceSaveShare(opened, { type: 'saved' }).state : opened;
  expect(reduceSaveShare(saving, { type: 'close-save' })).toEqual({ state: idle, settle: { resolve, ok: saved } });
  expect(resolve).not.toHaveBeenCalled();
});

it('requires save close before handoff and settles its pending switch false', () => {
  const resolve = vi.fn();
  const opened = reduceSaveShare(idle, { type: 'open-save', resolve }).state;
  const prepared = reduceSaveShare(opened, { type: 'prepare-share', pending }).state;
  expect(reduceSaveShare(prepared, { type: 'open-share' }).state).toBe(prepared);
  const closed = reduceSaveShare(prepared, { type: 'close-save' });
  expect(closed).toEqual({ state: { kind: 'handing-off', pending }, settle: { resolve, ok: false } });
  expect(reduceSaveShare(closed.state, { type: 'open-share' }).state).toMatchObject({ kind: 'sharing', pending });
});

it('retains the reread version while clearing the error for a share retry', () => {
  const sharing = reduceSaveShare({ kind: 'handing-off', pending }, { type: 'open-share' }).state;
  const created = reduceSaveShare(sharing, { type: 'created', view: { id: 'copy', version: 1 } }).state;
  const reread = reduceSaveShare(created, { type: 'created', view: { id: 'copy', version: 2 } }).state;
  const refused = reduceSaveShare(reread, { type: 'share-error', error: 'Conflict' }).state;
  expect(reduceSaveShare(refused, { type: 'share-error', error: null }).state).toEqual({
    kind: 'sharing', pending, created: { id: 'copy', version: 2 }, error: null,
  });
});
