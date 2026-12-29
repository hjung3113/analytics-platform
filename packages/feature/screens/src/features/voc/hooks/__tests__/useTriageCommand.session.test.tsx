import type { VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { configureApiClient } from '../../../../lib/api/client';
import { HostSeamProvider } from '../../../../lib/host/host-seam';
import type { TriageInput } from '../../lib/triage-types';
import { COMPENSATE_FAILURE_TOAST } from '../../lib/triage-error-policy';
import { useTriageCommand } from '../useTriageCommand';
import { useTriageOwnWrites } from '../useTriageOwnWrites';

const VOC_ID = '10000000-0000-4000-8000-000000000001';
const SYSTEM_ID = '10000000-0000-4000-8000-000000000002';
const ACTOR_ID = '10000000-0000-4000-8000-000000000005';
const OTHER_ACTOR_ID = '10000000-0000-4000-8000-000000000006';
const INITIAL = '2026-11-20T00:00:00.000Z';
const UPDATED = '2026-11-20T00:05:00.000Z';

const voc: VocListItem = {
  id: VOC_ID,
  display_id: 'VOC-1',
  title: '테스트 VOC',
  primary_managed_system_id: SYSTEM_ID,
  reporter_id: '10000000-0000-4000-8000-000000000003',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: INITIAL,
  updated_at: INITIAL,
  review_postponed_at: null,
  similar_count: 0,
  attachment_count: 0,
};

const input: TriageInput = {
  kind: 'confirm',
  vocId: VOC_ID,
  ifMatch: INITIAL,
  severity: null,
  ownerUserId: '10000000-0000-4000-8000-000000000004',
  ownerTeamId: null,
  analyticsAreaId: null,
};

const summary: VocSummaryEnvelope = {
  id: VOC_ID,
  display_id: voc.display_id,
  primary_managed_system_id: SYSTEM_ID,
  reporter_facing_status: 'received',
  created_at: INITIAL,
  permission_decisions: {
    _self: {
      state: 'request_access',
      requestable_permission: { permission: 'voc.read', managed_system_id: SYSTEM_ID, reason_required: false },
    },
  },
};

const detailKey = ['voc', VOC_ID] as const;
const cacheKeys = [detailKey, ['vocs', 'triage'], ['vocs', 'inbox', 'pages'], ['nav-counts'], ['recovery'], ['dashboard-summary']] as const;

function mountCommand() {
  let superseded = false;
  let sessionOver = false;
  configureApiClient({
    basePath: '/first',
    actorId: ACTOR_ID,
    isSessionCurrent: () => !superseded && !sessionOver,
    isSessionOver: () => sessionOver,
    isSuperseded: () => superseded,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const notify = vi.fn(() => 'notice');
  const processed = vi.fn();
  const restored = vi.fn();
  const dismiss = vi.fn();
  const requests: Array<{
    path: string;
    method: string | undefined;
    answer: (response: Response) => void;
  }> = [];
  vi.stubGlobal('fetch', (path: string, init: RequestInit) =>
    new Promise<Response>((answer) => {
      requests.push({ path, method: init.method, answer });
    }),
  );

  function Wrapper({ children }: PropsWithChildren) {
    return (
      <QueryClientProvider client={queryClient}>
        <HostSeamProvider value={{
          Link: () => null,
          canLink: () => true,
          notifyError: vi.fn(),
          notifySuccess: vi.fn(),
          notify,
          dismiss,
        }}>
          {children}
        </HostSeamProvider>
      </QueryClientProvider>
    );
  }

  const { result } = renderHook(() => {
    const ownWrites = useTriageOwnWrites();
    const command = useTriageCommand({
      voc,
      ownWrites,
      onProcessed: processed,
      onOptimisticRestore: restored,
    });
    return { ownWrites, command };
  }, { wrapper: Wrapper });
  const press = () => {
    act(() => {
      result.current.ownWrites.begin(input, voc);
      result.current.command.commit(input, () => dismiss());
    });
  };
  const undo = () => act(() => result.current.command.undoLast());
  const answer = async (index: number, response: Response) => {
    const request = requests[index];
    expect(request).toBeDefined();
    await act(async () => {
      request?.answer(response);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  };
  const replaceGeneration = (actorId: string) => {
    queryClient.clear();
    superseded = true;
    configureApiClient({ basePath: '/next', actorId });
  };
  const endSession = () => {
    sessionOver = true;
  };
  const expectSilence = () => {
    expect(notify).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
    expect(processed).not.toHaveBeenCalled();
    expect(restored).not.toHaveBeenCalled();
  };
  const watchEffects = () => {
    queryClient.clear();
    for (const key of cacheKeys) queryClient.setQueryData(key, { session: 'next', key });
    const writes = result.current.ownWrites;
    const submitting = result.current.command.isSubmitting;
    const states = cacheKeys.map((key) => queryClient.getQueryState(key));
    return () => {
      expect.soft(result.current.command.isSubmitting).toBe(submitting);
      expect.soft(result.current.ownWrites.saved).toBe(writes.saved);
      expect.soft(result.current.ownWrites.running).toBe(writes.running);
      expect.soft(cacheKeys.map((key) => queryClient.getQueryState(key))).toEqual(states);
      expectSilence();
    };
  };

  return {
    queryClient, requests, press, undo, answer, replaceGeneration, endSession, watchEffects,
    restored, processed, notify, expectSilence,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  configureApiClient({ basePath: '' });
});

const confirmed = () => Response.json({ ...voc, updated_at: UPDATED, triage_state: 'triaged' });
const staleWrite = () => Response.json(
  { code: 'conflict.stale_write', message: 'Version changed', detail: { current_updated_at: INITIAL } },
  { status: 409 },
);

it('retires an early undo when another user takes over before the forward answer', async () => {
  const command = mountCommand();
  command.press();
  command.undo();
  expect(command.restored).toHaveBeenCalledOnce();
  command.restored.mockClear();

  command.replaceGeneration(OTHER_ACTOR_ID);
  const unchanged = command.watchEffects();
  await command.answer(0, confirmed());

  expect(command.requests.map(({ path, method }) => [path, method])).toEqual([
    [`/first/vocs/${VOC_ID}`, 'PATCH'],
  ]);
  unchanged();
});

it('leaves settled undo silent after the session is over', async () => {
  const command = mountCommand();
  command.press();
  await command.answer(0, confirmed());
  command.processed.mockClear();

  command.endSession();
  const unchanged = command.watchEffects();
  command.undo();

  expect(command.requests).toHaveLength(1);
  unchanged();
});

it('stops settled undo after its version read when the session is over', async () => {
  const command = mountCommand();
  command.press();
  await command.answer(0, new Response(null, { status: 204 }));
  command.processed.mockClear();
  command.undo();
  // The host can end the session before the bridge has replaced its read generation.
  await waitFor(() => expect(command.requests[1]).toMatchObject({
    path: `/first/vocs/${VOC_ID}`,
    method: 'GET',
  }));
  command.endSession();
  await command.answer(1, Response.json(summary));

  expect(command.queryClient.getQueryData(detailKey)).toEqual(summary);
  expect(command.requests).toHaveLength(2);
  command.expectSilence();
});

it('leaves pending undo silent after the session is over', () => {
  const command = mountCommand();
  command.press();

  command.endSession();
  const unchanged = command.watchEffects();
  command.undo();

  expect(command.requests).toHaveLength(1);
  unchanged();
});

it('does not resume an undo version read after another user takes over', async () => {
  const command = mountCommand();
  command.press();
  await command.answer(0, new Response(null, { status: 204 }));
  command.processed.mockClear();
  command.undo();
  await waitFor(() => expect(command.requests[1]).toMatchObject({
    path: `/first/vocs/${VOC_ID}`,
    method: 'GET',
  }));

  command.replaceGeneration(OTHER_ACTOR_ID);
  await command.answer(1, Response.json(summary));

  expect(command.requests).toHaveLength(2);
  command.expectSilence();
});

it.each([
  ['forward full answer', false, confirmed],
  ['forward summary answer', false, () => Response.json(summary)],
  ['forward refusal', false, staleWrite],
  ['undo summary answer', true, () => Response.json(summary)],
  ['undo refusal', true, staleWrite],
] as const)('ignores the %s after another user takes over', async (_name, undo, response) => {
  const command = mountCommand();
  command.press();
  if (undo) {
    await command.answer(0, confirmed());
    expect(command.processed).toHaveBeenCalledWith(1);
    command.processed.mockClear();
    command.undo();
    expect(command.requests[1]).toMatchObject({ path: `/first/vocs/${VOC_ID}`, method: 'PATCH' });
  }

  command.replaceGeneration(OTHER_ACTOR_ID);
  const unchanged = command.watchEffects();
  await command.answer(undo ? 1 : 0, response());

  expect(command.requests).toHaveLength(undo ? 2 : 1);
  unchanged();
});

it('compensates early undo when the same user gets a new generation', async () => {
  const command = mountCommand();
  command.press();
  command.undo();
  command.replaceGeneration(ACTOR_ID);
  const listKey = ['vocs', 'triage'];
  const countsKey = ['nav-counts'];
  command.queryClient.setQueryData(listKey, []);
  command.queryClient.setQueryData(countsKey, {});

  await command.answer(0, confirmed());

  expect(command.requests[1]).toMatchObject({ path: `/next/vocs/${VOC_ID}`, method: 'PATCH' });
  await command.answer(1, confirmed());

  expect(command.queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
  expect(command.queryClient.getQueryState(countsKey)?.isInvalidated).toBe(true);
  expect(command.restored).toHaveBeenCalledTimes(2);
});

it('compensates settled undo after the same user gets a new generation during its version read', async () => {
  const command = mountCommand();
  command.press();
  await command.answer(0, new Response(null, { status: 204 }));
  command.undo();
  await waitFor(() => expect(command.requests[1]).toMatchObject({
    path: `/first/vocs/${VOC_ID}`,
    method: 'GET',
  }));

  command.replaceGeneration(ACTOR_ID);
  await command.answer(1, Response.json(summary));
  expect(command.requests[2]).toMatchObject({ path: `/next/vocs/${VOC_ID}`, method: 'GET' });
  await command.answer(2, Response.json(summary));

  expect(command.requests[3]).toMatchObject({ path: `/next/vocs/${VOC_ID}`, method: 'PATCH' });
  await command.answer(3, confirmed());
  expect(command.restored).toHaveBeenCalledOnce();
});

it('shows a refused compensation to the same user after the generation changes', async () => {
  const command = mountCommand();
  command.press();
  await command.answer(0, confirmed());
  command.undo();
  expect(command.requests[1]).toMatchObject({ path: `/first/vocs/${VOC_ID}`, method: 'PATCH' });

  command.replaceGeneration(ACTOR_ID);
  await command.answer(1, staleWrite());

  expect(command.notify).toHaveBeenCalledExactlyOnceWith({
    tone: 'error',
    message: COMPENSATE_FAILURE_TOAST,
  });
});

it('retires early undo when the same user logs in again before the forward answer', async () => {
  const command = mountCommand();
  command.press();
  command.undo();
  expect(command.restored).toHaveBeenCalledOnce();
  command.restored.mockClear();

  command.endSession();
  command.replaceGeneration(ACTOR_ID);
  const unchanged = command.watchEffects();
  await command.answer(0, confirmed());

  expect.soft(command.requests).toHaveLength(1);
  unchanged();
});

it('retires settled undo when the same user logs in again during its version read', async () => {
  const command = mountCommand();
  command.press();
  await command.answer(0, new Response(null, { status: 204 }));
  command.processed.mockClear();
  command.undo();
  await waitFor(() => expect(command.requests[1]).toMatchObject({
    path: `/first/vocs/${VOC_ID}`,
    method: 'GET',
  }));

  command.endSession();
  command.replaceGeneration(ACTOR_ID);
  const unchanged = command.watchEffects();
  await command.answer(1, Response.json(summary));

  expect.soft(command.requests).toHaveLength(2);
  unchanged();
});

it('reports a permission refusal for settled undo sent after the same user refreshes', async () => {
  const command = mountCommand();
  command.press();
  await command.answer(0, confirmed());
  expect(command.processed).toHaveBeenCalledExactlyOnceWith(1);

  command.replaceGeneration(ACTOR_ID);
  command.undo();
  expect(command.requests[1]).toMatchObject({ path: `/next/vocs/${VOC_ID}`, method: 'PATCH' });
  await command.answer(1, Response.json(
    { code: 'permission.denied', message: 'Triage permission revoked' },
    { status: 403 },
  ));

  expect(command.requests).toHaveLength(2);
  expect(command.notify).toHaveBeenCalledExactlyOnceWith({
    tone: 'error',
    message: COMPENSATE_FAILURE_TOAST,
  });
  expect(command.restored).not.toHaveBeenCalled();
  expect(command.processed).toHaveBeenCalledTimes(1);
});
