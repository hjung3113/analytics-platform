import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { isAdminReadDenied, readAdminList, writeAdminList } from '../admin-read-denial';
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
    expect(client.getQueryData(DENIES)).toEqual([]);

    // Recovery on grants alone does not bring back the denies snapshot from before the denial.
    await readAdminList(client, GRANTS, [], () => Promise.resolve(['grant after']));
    expect(isAdminReadDenied(client)).toBe(false);
    expect(client.getQueryData(DENIES)).toEqual([]);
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
});
