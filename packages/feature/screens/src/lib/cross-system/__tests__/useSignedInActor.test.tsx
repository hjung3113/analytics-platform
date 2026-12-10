import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { configureApiClient } from '../../api/client';
import { useMeBridge } from '../../api/me';
import { useSignedInActor } from '../useSignedInActor';

afterEach(() => {
  vi.unstubAllGlobals();
  configureApiClient({ basePath: '' });
});

it('shares one prefixed /me read between feature and scope observers', async () => {
  const actor = { id: 'a', display_name: 'Admin', email: 'a@x.test', external_id: 'a', role_level: 'admin' };
  const fetch = vi.fn(async () => Response.json({ actor, workspace_id: 'w' }));
  vi.stubGlobal('fetch', fetch);
  configureApiClient({ basePath: '/api/features' });
  const client = new QueryClient();
  const wrapper = ({ children }: PropsWithChildren) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => ({ signedInActor: useSignedInActor(), me: useMeBridge() }), { wrapper });
  await waitFor(() => {
    expect(result.current.signedInActor.data).toEqual({ id: actor.id, display_name: actor.display_name });
    expect(result.current.me.data?.actor).toEqual(actor);
  });
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/features/me', expect.anything());
});
