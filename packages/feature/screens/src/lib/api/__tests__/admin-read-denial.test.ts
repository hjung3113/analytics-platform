import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import {
  adminWriteFence,
  isAdminReadDenied,
  isCurrentAdminWrite,
  readAdminList,
  registerAdminCache,
  writeAdminList,
} from '../admin-read-denial';
import { ApiError } from '../types';

const GRANTS = ['permission-grants', 'admin'] as const;
const DENIES = ['permission-denies', 'admin'] as const;
const denial = () => new ApiError(403, { code: 'permission.denied', message: 'workspace.admin required' });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('admin read denial (#3323)', () => {
  it('a denial from one list empties that list and marks every admin list denied', async () => {
    const client = new QueryClient();
    client.setQueryData(GRANTS, ['earlier row']);
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    expect(client.getQueryData(GRANTS)).toEqual([]);
    expect(isAdminReadDenied(client)).toBe(true);
  });

  it('an ordinary failure neither records nor clears the denial', async () => {
    const client = new QueryClient();
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
    expect(isAdminReadDenied(client)).toBe(false);
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    await expect(readAdminList(client, DENIES, [], () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
    expect(isAdminReadDenied(client)).toBe(true);
  });

  it('only a read started after the denial clears it', async () => {
    const client = new QueryClient();
    const early = deferred<string[]>();
    const earlyRead = readAdminList(client, DENIES, [], () => early.promise);
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    early.resolve(['granted before the denial']);
    await earlyRead;
    expect(isAdminReadDenied(client)).toBe(true);

    await readAdminList(client, DENIES, [], () => Promise.resolve([]));
    expect(isAdminReadDenied(client)).toBe(false);
  });

  it('a denial empties every admin list read in this session, not only the denied one', async () => {
    const client = new QueryClient();
    await readAdminList(client, DENIES, [], () => Promise.resolve(['deny before']));
    client.setQueryData(DENIES, ['deny before']);
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    // The sibling goes back to pending, not to a confirmed empty list (#3305 R1 C4).
    expect(client.getQueryData(DENIES)).toBeUndefined();
    expect(client.getQueryState(DENIES)?.status).toBe('pending');

    // Recovery on grants alone does not bring back the denies snapshot from before the denial.
    await readAdminList(client, GRANTS, [], () => Promise.resolve(['grant after']));
    expect(isAdminReadDenied(client)).toBe(false);
    expect(client.getQueryData(DENIES)).toBeUndefined();
  });

  it('a read that started before a denial resolves to the empty value', async () => {
    const client = new QueryClient();
    const early = deferred<string[]>();
    const earlyRead = readAdminList(client, DENIES, [], () => early.promise);
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    await readAdminList(client, GRANTS, [], () => Promise.resolve([]));
    early.resolve(['granted before the denial']);
    await expect(earlyRead).resolves.toEqual([]);
  });

  it('drops local list writes while reads are denied', async () => {
    const client = new QueryClient();
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    writeAdminList<string[]>(client, GRANTS, (current) => [...(current ?? []), 'late grant']);
    expect(client.getQueryData(GRANTS)).toEqual([]);
    expect(client.getQueryState(GRANTS)?.dataUpdateCount).toBe(1);
  });

  it('a sibling read cancelled after a denial does not restore its pre-denial rows (#3305 R1 C1)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const held = deferred<string[]>();
    let calls = 0;
    const observer = new QueryObserver<string[]>(client, {
      queryKey: DENIES,
      queryFn: ({ signal }) =>
        readAdminList(client, DENIES, [], () => {
          calls += 1;
          if (calls === 1) return Promise.resolve(['deny before']);
          return new Promise<string[]>((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')));
            void held.promise.then(resolve);
          });
        }),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(client.getQueryData(DENIES)).toEqual(['deny before']));
    void observer.refetch();
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    // Leaving the screen cancels the held refetch; the purge must survive that cancellation.
    unsubscribe();
    await Promise.resolve();
    expect(client.getQueryData(DENIES)).not.toEqual(['deny before']);
    await readAdminList(client, GRANTS, [], () => Promise.resolve(['grant after']));
    await Promise.resolve();
    expect(client.getQueryData(DENIES)).toBeUndefined();
    held.resolve(['late deny']);
  });

  it('a recovery read refetches the sibling lists the denial reset', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let deniesAnswer = ['deny before'];
    const observer = new QueryObserver<string[]>(client, {
      queryKey: DENIES,
      queryFn: () => readAdminList(client, DENIES, [], () => Promise.resolve(deniesAnswer)),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(client.getQueryData(DENIES)).toEqual(['deny before']));
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    deniesAnswer = ['deny after'];
    await readAdminList(client, GRANTS, [], () => Promise.resolve([]));
    await vi.waitFor(() => expect(client.getQueryData(DENIES)).toEqual(['deny after']));
    unsubscribe();
  });

  it('a denial also clears a registered cache of returned rows (#3305 R1 C2)', async () => {
    const client = new QueryClient();
    const RETURNED = ['returned-rows'] as const;
    registerAdminCache(client, RETURNED, []);
    client.setQueryData(RETURNED, ['returned before']);
    await expect(readAdminList(client, DENIES, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    expect(client.getQueryData(RETURNED)).toBeUndefined();
  });

  it('a write fence fails after a session reset or a denial (#3305 R1 C2)', async () => {
    const client = new QueryClient();
    const beforeReset = adminWriteFence(client);
    expect(isCurrentAdminWrite(client, beforeReset)).toBe(true);
    client.clear();
    expect(isCurrentAdminWrite(client, beforeReset)).toBe(false);

    const beforeDenial = adminWriteFence(client);
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    await readAdminList(client, GRANTS, [], () => Promise.resolve([]));
    expect(isAdminReadDenied(client)).toBe(false);
    expect(isCurrentAdminWrite(client, beforeDenial)).toBe(false);
    expect(isCurrentAdminWrite(client, adminWriteFence(client))).toBe(true);
  });

  it('a cancelled read that answers late changes no shared state (#3305 R2 C8)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let siblingReads = 0;
    const observer = new QueryObserver<string[]>(client, {
      queryKey: DENIES,
      queryFn: () => readAdminList(client, DENIES, [], () => { siblingReads += 1; return Promise.resolve(['deny']); }),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(client.getQueryData(DENIES)).toEqual(['deny']));
    const readsBefore = siblingReads;

    // A cancelled 403 records no denial and resets no sibling.
    const cancelledDenial = new AbortController();
    let answer403!: () => void;
    const late403 = new Promise<string[]>((_, reject) => { answer403 = () => reject(denial()); });
    const denied = readAdminList(client, GRANTS, [], () => late403, { signal: cancelledDenial.signal });
    cancelledDenial.abort();
    answer403();
    await expect(denied).rejects.toBeInstanceOf(ApiError);
    expect(isAdminReadDenied(client)).toBe(false);
    expect(client.getQueryData(DENIES)).toEqual(['deny']);

    // A real denial, then a cancelled 200: the denial stays and no sibling read restarts.
    await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
    const cancelledRecovery = new AbortController();
    const late200 = deferred<string[]>();
    const recovered = readAdminList(client, GRANTS, [], () => late200.promise, { signal: cancelledRecovery.signal });
    cancelledRecovery.abort();
    late200.resolve(['grant']);
    await recovered;
    expect(isAdminReadDenied(client)).toBe(true);
    expect(siblingReads).toBe(readsBefore);
    unsubscribe();
  });
});
