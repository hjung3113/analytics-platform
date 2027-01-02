// A refused publish takes the place of the cached check, and it is the outcome only of the draft that was open then (#5010).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { MeResponse } from '../../../../lib/api/me';
import { ME_QUERY_KEY } from '../../../../lib/api/me-query';
import { ApiError } from '../../../../lib/api/types';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { recordPublishRefusal, usePublicUpdateAccess } from '../usePublicUpdateAccess';

const MS = '33333333-3333-4333-8333-333333333333';
const ME = {
  actor: { id: '44444444-4444-4444-8444-444444444444', external_id: 'x', email: 'me@x.test', display_name: '운영자', role_level: 'developer' },
  workspace_id: 'ws',
} as MeResponse;

afterEach(() => vi.unstubAllGlobals());

it('ends the access of the open draft at once, and leaves the next opening to the check that runs then', async () => {
  const client = createFeatureQueryClient();
  client.setQueryData(ME_QUERY_KEY, ME);
  const answers: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { answers.push(resolve); })));
  const approve = (index: number) => answers[index]?.(Response.json({ state: 'approved', decision: { allow: true } }));
  const { result, rerender, unmount } = renderHook(
    ({ opening }) => usePublicUpdateAccess({ managedSystemId: MS, opening, me: ME }),
    {
      initialProps: { opening: 1 },
      wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    },
  );
  await waitFor(() => expect(answers).toHaveLength(1));
  approve(0);
  await waitFor(() => expect(result.current.state).toBe('allowed'));

  act(() => recordPublishRefusal(client, ME.actor.id, MS, new ApiError(403, { code: 'permission.denied', message: 'no' })));
  await waitFor(() => expect(result.current).toEqual({ state: 'lost', failure: null }));
  expect(answers).toHaveLength(2);

  rerender({ opening: 2 });
  expect(result.current).toEqual({ state: 'unknown', failure: null });
  approve(1);
  await waitFor(() => expect(result.current.state).toBe('allowed'));
  expect(answers).toHaveLength(2);
  unmount();
  client.clear();
});
