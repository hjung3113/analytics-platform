import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { adminSessionQuery, canReadAdminLists, readAdminList, writeAdminList } from '../admin-read-denial';
import { ApiError } from '../types';

const GRANTS = ['permission-grants', 'admin'] as const;
const DENIES = ['permission-denies', 'admin'] as const;
const ADMIN = ['permission-check', 'workspace.admin', null] as const;
const approved = { state: 'approved', decision: { allow: true } };
const blocked = { state: 'blocked_non_requestable', decision: { allow: false } };
const denial = () => new ApiError(403, { code: 'permission.denied', message: 'workspace.admin required' });

function observeAdmin(client: QueryClient, queryFn: () => Promise<typeof approved>) {
  client.setQueryData(ADMIN, approved);
  return new QueryObserver(client, { queryKey: ADMIN, queryFn, staleTime: Infinity }).subscribe(() => undefined);
}

describe('workspace-admin list reads', () => {
  it('drops the refused list and follows the permission check through denial and recovery', async () => {
    const client = new QueryClient();
    let answer = blocked;
    const unsubscribe = observeAdmin(client, async () => answer);
    client.setQueryData(GRANTS, ['earlier row']);
    client.setQueryData(DENIES, ['sibling row']);
    try {
      await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
      await vi.waitFor(() => expect(canReadAdminLists(client)).toBe(false));
      expect(client.getQueryData(GRANTS)).toEqual([]);
      expect(client.getQueryData(DENIES)).toEqual(['sibling row']);

      await expect(readAdminList(client, DENIES, [], () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
      await readAdminList(client, DENIES, [], () => Promise.resolve(['successful read']));
      writeAdminList<string[]>(client, GRANTS, () => ['late grant']);
      expect(canReadAdminLists(client)).toBe(false);
      expect(client.getQueryData(GRANTS)).toEqual([]);

      answer = approved;
      await client.refetchQueries({ queryKey: ADMIN });
      expect(canReadAdminLists(client)).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it('starts a fresh permission check when a 403 overtakes an earlier check', async () => {
    const client = new QueryClient();
    const check = vi.fn(async () => blocked).mockImplementationOnce(() => new Promise(() => {}));
    const observer = new QueryObserver(client, { queryKey: ADMIN, queryFn: check });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      expect(check).toHaveBeenCalledTimes(1);
      await expect(readAdminList(client, GRANTS, [], () => Promise.reject(new ApiError(403, { code: 'permission.session_required', message: 'forbidden' })),
      )).rejects.toBeInstanceOf(ApiError);
      await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
      expect(client.getQueryData(ADMIN)).toEqual(blocked);
    } finally {
      unsubscribe();
      client.clear();
    }
  });

  it('ignores an ordinary failure and a 403 from a cancelled read', async () => {
    const client = new QueryClient();
    const check = vi.fn(async () => blocked);
    const unsubscribe = observeAdmin(client, check);
    client.setQueryData(GRANTS, ['earlier row']);
    const cancelled = new AbortController();
    cancelled.abort();
    try {
      await expect(readAdminList(client, GRANTS, [], () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
      await expect(readAdminList(client, GRANTS, [], () => Promise.reject(denial()), { signal: cancelled.signal })).rejects.toBeInstanceOf(ApiError);
      expect(check).not.toHaveBeenCalled();
      expect(canReadAdminLists(client)).toBe(true);
      expect(client.getQueryData(GRANTS)).toEqual(['earlier row']);
    } finally {
      unsubscribe();
    }
  });

  it('distinguishes a new session even when the next user has the same approval', () => {
    const client = new QueryClient();
    client.setQueryData(ADMIN, approved);
    const beforeReset = adminSessionQuery(client);
    client.clear();
    client.setQueryData(ADMIN, approved);
    expect(adminSessionQuery(client)).not.toBe(beforeReset);
  });
});
