// A refused publish asks the check again, and its former answer arms nothing until then (#5010).
import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { MeResponse } from '../../../../lib/api/me';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { recheckPublishAccess, usePublicUpdateAccess } from '../usePublicUpdateAccess';

const MS = '33333333-3333-4333-8333-333333333333';
const ME = {
  actor: { id: '44444444-4444-4444-8444-444444444444', external_id: 'x', email: 'me@x.test', display_name: '운영자', role_level: 'developer' },
  workspace_id: 'ws',
} as MeResponse;

const WAITING = { state: 'unknown', failure: null };
const KEY = permissionCheckQueryKey({ capability: 'voc.triage', managedSystemId: MS });

let client: QueryClient;
let answers: ((response: Response) => void)[];
const approve = (index: number) => answers[index]?.(Response.json({ state: 'approved', decision: { allow: true } }));
const mount = () => renderHook(() => usePublicUpdateAccess({ managedSystemId: MS, me: ME }), {
  wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
});

beforeEach(() => {
  client = createFeatureQueryClient();
  answers = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answers.push(resolve); })));
});
afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

async function mountAllowed() {
  const view = mount();
  await waitFor(() => expect(answers).toHaveLength(1));
  approve(0);
  await waitFor(() => expect(view.result.current.state).toBe('allowed'));
  return view;
}

it('waits without a failure from the refusal until the check approves, and keeps the answer for other readers', async () => {
  const { result } = await mountAllowed();
  act(() => recheckPublishAccess(client));
  await waitFor(() => expect(result.current).toEqual(WAITING));
  expect(answers).toHaveLength(2);
  expect(client.getQueryData(KEY)).toMatchObject({ state: 'approved' });
  approve(1);
  await waitFor(() => expect(result.current.state).toBe('allowed'));
  expect(answers).toHaveLength(2);
});

it('offers the one retry when that check fails, and stays off until an answer', async () => {
  const { result } = await mountAllowed();
  act(() => recheckPublishAccess(client));
  await waitFor(() => expect(answers).toHaveLength(2));
  answers[1]?.(Response.json({ code: 'internal.unexpected', message: 'no' }, { status: 503 }));
  await waitFor(() => expect(result.current).toMatchObject({ state: 'unknown', failure: { retrying: false } }));
  act(() => result.current.failure?.onRetry());
  await waitFor(() => expect(answers).toHaveLength(3));
  expect(result.current.state).toBe('unknown');
  approve(2);
  await waitFor(() => expect(result.current).toEqual({ state: 'allowed', failure: null }));
});

it('draws again when an answer is only marked, without a read that starts', async () => {
  const { result } = await mountAllowed();
  act(() => { void client.invalidateQueries({ queryKey: KEY, refetchType: 'none' }); });
  await waitFor(() => expect(result.current).toEqual(WAITING));
  expect(answers).toHaveLength(1);
});

it('leaves the marked answer to the next reader when the last one goes during the check', async () => {
  const first = await mountAllowed();
  act(() => recheckPublishAccess(client));
  await waitFor(() => expect(answers).toHaveLength(2));
  first.unmount();
  const next = mount();
  await waitFor(() => expect(answers).toHaveLength(3));
  expect(next.result.current).toEqual(WAITING);
  approve(1);
  await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect(next.result.current).toEqual(WAITING);
  approve(2);
  await waitFor(() => expect(next.result.current.state).toBe('allowed'));
});

it('asks again when the refusal arrives during a first check, and does not take the older approval', async () => {
  const { result } = mount();
  await waitFor(() => expect(answers).toHaveLength(1));
  act(() => recheckPublishAccess(client));
  await waitFor(() => expect(answers).toHaveLength(2));
  approve(0);
  await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  expect(result.current).toEqual(WAITING);
  approve(1);
  await waitFor(() => expect(result.current.state).toBe('allowed'));
});
