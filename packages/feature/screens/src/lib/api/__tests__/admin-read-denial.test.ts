import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { adminSessionQuery, canReadAdminLists, readAdminList, writeAdminList } from '../admin-read-denial';
import { ApiError } from '../types';
import { WORKSPACE_ADMIN_CHECK_KEY } from '../../../test/workspace-admin';

const GRANTS = ['permission-grants', 'admin'] as const;
const DENIES = ['permission-denies', 'admin'] as const;
const DEPARTMENT_RULES = ['permission-department-rules'] as const;
const ADMIN = WORKSPACE_ADMIN_CHECK_KEY;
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
    writeAdminList<string[]>(client, DENIES, () => ['sibling row']);
    try {
      await expect(readAdminList(client, GRANTS, () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
      await vi.waitFor(() => expect(canReadAdminLists(client)).toBe(false));
      expect(client.getQueryData(GRANTS)).toBeUndefined();
      expect(client.getQueryData(DENIES)).toBeUndefined();

      await expect(readAdminList(client, DENIES, () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
      await expect(readAdminList(client, DENIES, () => Promise.resolve(['successful read']))).rejects.toThrow('CancelledError');
      writeAdminList<string[]>(client, GRANTS, () => ['late grant']);
      expect(canReadAdminLists(client)).toBe(false);
      expect(client.getQueryData(GRANTS)).toBeUndefined();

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
      await expect(readAdminList(client, GRANTS, () => Promise.reject(new ApiError(403, { code: 'permission.session_required', message: 'forbidden' })),
      )).rejects.toBeInstanceOf(ApiError);
      await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2));
      expect(client.getQueryData(ADMIN)).toEqual(blocked);
    } finally {
      unsubscribe();
      client.clear();
    }
  });

  it.each([true, false])('discards approval from an already invalidated check that started before a 403 (observed: %s)', async observed => {
    const client = new QueryClient();
    let releaseEarlier!: (answer: typeof approved) => void;
    let releaseFresh!: (answer: typeof blocked) => void;
    const earlier = new Promise<typeof approved>(resolve => { releaseEarlier = resolve; });
    const fresh = new Promise<typeof blocked>(resolve => { releaseFresh = resolve; });
    const check = vi.fn().mockReturnValueOnce(earlier).mockReturnValueOnce(fresh);
    client.setQueryDefaults(ADMIN, { queryFn: check });
    client.setQueryData(ADMIN, approved);
    const stop = observed ? observeAdmin(client, check) : undefined;
    try {
      const invalidation = client.invalidateQueries({ queryKey: ADMIN, refetchType: 'all' });
      await expect(readAdminList(client, GRANTS, () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
      releaseEarlier(approved);
      await invalidation;
      expect(canReadAdminLists(client)).toBe(false);
      expect(check).toHaveBeenCalledTimes(2);
      releaseFresh(blocked);
      await vi.waitFor(() => expect(client.getQueryData(ADMIN)).toEqual(blocked));
    } finally {
      releaseEarlier(approved);
      releaseFresh(blocked);
      stop?.();
      client.clear();
    }
  });

  it.each([true, false])('starts the point check without an existing fetcher (approval seeded: %s)', async seeded => {
    const client = new QueryClient();
    const fetchCheck = vi.fn(async () => Response.json(blocked));
    vi.stubGlobal('fetch', fetchCheck);
    if (seeded) client.setQueryData(ADMIN, approved);
    try {
      await expect(readAdminList(client, GRANTS, () => Promise.reject(denial()))).rejects.toBeInstanceOf(ApiError);
      expect(fetchCheck).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/me/permissions/check?capability=workspace.admin'), expect.anything());
      await vi.waitFor(() => expect(client.getQueryData(ADMIN)).toEqual(blocked));
    } finally {
      client.clear();
      vi.unstubAllGlobals();
    }
  });

  it.each([true, false])('drops the sibling snapshot and its held answer across denial (consumer cancels: %s)', async cancel => {
    const client = new QueryClient();
    const stopAdmin = observeAdmin(client, async () => approved);
    let release!: (items: string[]) => void;
    const held = new Promise<string[]>(resolve => { release = resolve; });
    let pending!: Promise<string[]>;
    client.setQueryData(DENIES, ['old sibling']);
    await client.fetchQuery({
      queryKey: DEPARTMENT_RULES,
      queryFn: () => readAdminList(client, DEPARTMENT_RULES, async () => ['settled rule']),
    });
    expect(client.getQueryData(DEPARTMENT_RULES)).toEqual(['settled rule']);
    const observer = new QueryObserver(client, {
      queryKey: DENIES,
      queryFn: context => {
        pending = readAdminList(client, DENIES, () => held, cancel ? { signal: context.signal } : {});
        return pending;
      },
    });
    const stopSibling = observer.subscribe(() => undefined);
    try {
      expect(client.getQueryState(DENIES)?.fetchStatus).toBe('fetching');
      client.setQueryData(ADMIN, blocked);
      expect(client.getQueryState(DEPARTMENT_RULES)).toBeUndefined();
      stopSibling();
      client.setQueryData(ADMIN, approved);
      release(['late sibling']);
      await expect(pending).rejects.toThrow('CancelledError');
      expect(client.getQueryData(DENIES)).toBeUndefined();
    } finally {
      release([]);
      stopSibling();
      stopAdmin();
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
      await expect(readAdminList(client, GRANTS, () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
      await expect(readAdminList(client, GRANTS, () => Promise.reject(denial()), { signal: cancelled.signal })).rejects.toBeInstanceOf(ApiError);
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
