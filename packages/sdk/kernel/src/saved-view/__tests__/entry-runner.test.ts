import { afterEach, expect, it, vi } from 'vitest';
import { testSession } from '../../testing';
import type { EntryKey } from '../entry-decision';
import { createEntryRunner, type EntryIO } from '../entry-runner';

const session = testSession([]);
const key: EntryKey = {
  path: '/home', route: {}, pane: null, address: '/home', session, revision: 1,
  scope: { scopeId: null, status: 'none', validatedFor: session, grantedRooms: [] }, store: undefined,
};
const generation = {};
const deadline = 3000;

afterEach(() => vi.useRealTimers());

it('drops owned work when the live revision changes before activation', () => {
  let revision = key.revision;
  const entry = createEntryRunner(() => revision);
  expect(entry.claim(key, generation, 1)).toBe(true);
  expect(entry.owns(key, 1)).toBe(true);
  revision += 1;
  expect(entry.get().key).toBe(key);
  expect(entry.owns(key, 1)).toBe(false);
});

it('runs one deadline for the active key and clears it on key replacement', () => {
  vi.useFakeTimers();
  const toast = vi.fn();
  const io: EntryIO = { toast, readDefault: vi.fn(), readView: vi.fn() };
  const entry = createEntryRunner(() => key.revision);
  const prepare = { type: 'prepare', key, generation, support: 'read', read: {} } as const;
  entry.send({ type: 'activate', key, generation });
  entry.send(prepare, io);
  entry.send(prepare, io);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(deadline);
  expect(toast).toHaveBeenCalledTimes(1);
  expect(entry.get().phase).toEqual({ kind: 'done', outcome: 'expired' });
  expect(entry.settled()).toBe(key);

  toast.mockClear();
  entry.send({ type: 'activate', key: { ...key }, generation });
  const nextKey = entry.get().key!;
  entry.send({ ...prepare, key: nextKey }, io);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(deadline - 1);
  entry.send({ type: 'activate', key: { ...nextKey }, generation });
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(deadline);
  expect(toast).not.toHaveBeenCalled();
});
