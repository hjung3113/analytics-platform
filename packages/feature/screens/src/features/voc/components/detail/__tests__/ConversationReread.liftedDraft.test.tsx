// @vitest-environment jsdom
import type { ConversationPage, VocDetailEnvelope } from '@ap/feature-shared';
import { FormSurfaceHost, type FormSurfaceGuardProps, type TipTapDoc } from '@ap/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichEditor: ({
      value,
      onChange,
      ariaLabel,
    }: {
      value?: TipTapDoc | null;
      onChange?: (doc: TipTapDoc) => void;
      ariaLabel?: string;
    }) => {
      const text =
        value?.content
          ?.flatMap((node) => node.content ?? [])
          .map((node) => ('text' in node ? node.text : ''))
          .join('') ?? '';
      return (
        <textarea
          aria-label={ariaLabel}
          value={text}
          onChange={(event) =>
            onChange?.({
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: event.target.value.length
                    ? [{ type: 'text', text: event.target.value }]
                    : [],
                },
              ],
            })
          }
        />
      );
    },
  };
});

vi.mock('../../../../../lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('../../../../../lib/api/client')>(
    '../../../../../lib/api/client',
  );
  return { ...actual, apiClient: vi.fn(), apiRequest: vi.fn() };
});

import { apiClient, apiRequest } from '../../../../../lib/api/client';
import { ME_QUERY_KEY, type MeResponse } from '../../../../../lib/api/me';
import { ApiError } from '../../../../../lib/api/types';
import { permissionCheckQueryKey } from '../../../../../lib/cross-system/usePermissionCheckBridge';
import { workspaceActorsQueryKey } from '../../../../../lib/cross-system/useWorkspaceActors';
import { vocConversationPrefix, vocDetailKey } from '../../../../../lib/cross-system/vocReadState';
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { VocDetailPanel } from '../../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { useVocDetailParts } from '../useVocDetailParts';
import { ReporterVocDetail } from '../../reporter/ReporterVocDetail';
import { DETAIL_ENVELOPE } from './_fixtures';

const VOC_ID = DETAIL_ENVELOPE.id;
const ME: MeResponse = {
  actor: {
    id: '10000000-0000-4000-8000-000000000099',
    external_id: 'actor-1',
    email: 'actor@example.test',
    display_name: '테스트 사용자',
    role_level: 'admin',
  },
  workspace_id: 'ws-1',
};

const HOST: HostSeam = {
  canLink: () => false,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
  notify: () => 'notice-1',
  dismiss: vi.fn(),
  useNavigate: () => () => undefined,
  useHere: () => '/vocs',
  useSearch: () => ({}),
  useTitle: () => undefined,
};

const DIRTY_CLOSE_QUESTION = { name: '변경사항이 저장되지 않았습니다' };
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDetail(title = DETAIL_ENVELOPE.title): VocDetailEnvelope {
  return {
    ...DETAIL_ENVELOPE,
    title,
    reporter_id: ME.actor.id,
    conversation_timeline: [],
    conversation_page: { has_more: false },
  };
}

function makeEmptyConversationPage(): ConversationPage {
  return { items: [], page: { has_more: false } };
}

function makeGuardCollector() {
  const liveGuards = new Map<symbol, FormSurfaceGuardProps>();
  function CaptureGuard(props: FormSurfaceGuardProps) {
    const idRef = React.useRef(Symbol());
    liveGuards.set(idRef.current, props);
    React.useEffect(() => {
      const id = idRef.current;
      return () => {
        liveGuards.delete(id);
      };
    }, []);
    return null;
  }
  const dirtyGuards = () => [...liveGuards.values()].filter((g) => g.dirty);
  return { CaptureGuard, dirtyGuards };
}

describe('Lifted composer draft across detail re-read', () => {
  let client: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    client.setQueryData(ME_QUERY_KEY, ME);
    client.setQueryData(workspaceActorsQueryKey, { items: [ME.actor] });
    client.setQueryData(
      permissionCheckQueryKey({
        capability: 'voc.triage',
        managedSystemId: DETAIL_ENVELOPE.primary_managed_system_id,
      }),
      { state: 'approved' },
    );
    client.setQueryData(vocDetailKey(client, VOC_ID), makeDetail());
  });

  afterEach(() => {
    cleanup();
    client.clear();
  });

  it.each([
    [
      'reporter reply (own detail)',
      'reporter' as const,
      null,
      '신고자 답글 내용',
      '답글 보내기',
      `/vocs/${VOC_ID}/reporter-replies`,
    ],
    [
      'internal comment (operator panel)',
      'operator' as const,
      '내부 코멘트',
      '내부 코멘트 내용',
      '내부 코멘트 추가',
      `/vocs/${VOC_ID}/internal-comments`,
    ],
    [
      'public update (operator panel)',
      'operator' as const,
      '담당자 답변',
      '담당자 답변 내용',
      '답변 공개',
      `/vocs/${VOC_ID}/public-updates`,
    ],
  ])(
    '%s: late success from an unmounted composer keeps newer edits made after remount',
    async (_label, surface, tabName, editorLabel, submitLabel, postPath) => {
      let convShouldRefuse = false;
      const heldPost = deferred<{ data: unknown }>();
      const detailReread = deferred<{ data: VocDetailEnvelope }>();

      vi.mocked(apiRequest).mockImplementation(() => {
        if (convShouldRefuse) {
          return Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' }));
        }
        return Promise.resolve({ data: makeEmptyConversationPage() }) as never;
      });

      vi.mocked(apiClient).mockImplementation((method, path) => {
        if (method === 'POST' && path === postPath) {
          return heldPost.promise as never;
        }
        if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
          return detailReread.promise as never;
        }
        if (path.startsWith('/me/permissions/check')) {
          return Promise.resolve({ data: { state: 'approved', decision: { allow: true } } }) as never;
        }
        if (path.startsWith('/analytics-areas')) {
          return Promise.resolve({ data: { items: [] } }) as never;
        }
        return Promise.resolve({ data: { items: [] } }) as never;
      });

      render(
        <QueryClientProvider client={client}>
          <HostSeamProvider value={HOST}>
            {surface === 'operator' ? (
              <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
            ) : (
              <ReporterVocDetail vocId={VOC_ID} />
            )}
          </HostSeamProvider>
        </QueryClientProvider>,
      );

      if (tabName) {
        fireEvent.click(await screen.findByRole('tab', { name: tabName }));
      }
      const editorBefore = await screen.findByRole('textbox', { name: editorLabel });
      fireEvent.change(editorBefore, { target: { value: 'first draft' } });
      fireEvent.click(screen.getByRole('button', { name: submitLabel }));

      // Trigger a conversation 403 while the POST is in flight so detail unmounts and re-reads.
      convShouldRefuse = true;
      await act(async () => {
        await client.refetchQueries({ queryKey: vocConversationPrefix(VOC_ID) });
      });

      // Body unmounted while re-read is in flight.
      await waitFor(() => expect(screen.queryByRole('textbox', { name: editorLabel })).toBeNull());

      // Detail re-read completes; body remounts with the lifted text.
      await act(async () => {
        detailReread.resolve({ data: makeDetail('다시 읽은 제목') });
      });
      const editorAfter = await screen.findByRole('textbox', { name: editorLabel });
      expect(editorAfter).toHaveValue('first draft');

      // Person writes on in the remounted composer.
      fireEvent.change(editorAfter, { target: { value: 'first draft and more' } });
      expect(editorAfter).toHaveValue('first draft and more');

      // Late success of the first send arrives from the unmounted composer.
      await act(async () => {
        heldPost.resolve({ data: { voc: makeDetail('다시 읽은 제목') } });
        await new Promise((r) => setTimeout(r, 0));
      });

      // Newer text must stay.
      expect(screen.getByRole('textbox', { name: editorLabel })).toHaveValue('first draft and more');
    },
  );

  it.each([
    [
      'reporter reply (own detail)',
      'reporter' as const,
      null,
      '신고자 답글 내용',
      '답글 보내기',
      `/vocs/${VOC_ID}/reporter-replies`,
    ],
    [
      'internal comment (operator panel)',
      'operator' as const,
      '내부 코멘트',
      '내부 코멘트 내용',
      '내부 코멘트 추가',
      `/vocs/${VOC_ID}/internal-comments`,
    ],
    [
      'public update (operator panel)',
      'operator' as const,
      '담당자 답변',
      '담당자 답변 내용',
      '답변 공개',
      `/vocs/${VOC_ID}/public-updates`,
    ],
  ])(
    '%s: late success from an unmounted composer clears the lifted draft when nothing was changed',
    async (_label, surface, tabName, editorLabel, submitLabel, postPath) => {
      let convShouldRefuse = false;
      const heldPost = deferred<{ data: unknown }>();
      const detailReread = deferred<{ data: VocDetailEnvelope }>();

      vi.mocked(apiRequest).mockImplementation(() => {
        if (convShouldRefuse) {
          return Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' }));
        }
        return Promise.resolve({ data: makeEmptyConversationPage() }) as never;
      });

      vi.mocked(apiClient).mockImplementation((method, path) => {
        if (method === 'POST' && path === postPath) {
          return heldPost.promise as never;
        }
        if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
          return detailReread.promise as never;
        }
        if (path.startsWith('/me/permissions/check')) {
          return Promise.resolve({ data: { state: 'approved', decision: { allow: true } } }) as never;
        }
        if (path.startsWith('/analytics-areas')) {
          return Promise.resolve({ data: { items: [] } }) as never;
        }
        return Promise.resolve({ data: { items: [] } }) as never;
      });

      render(
        <QueryClientProvider client={client}>
          <HostSeamProvider value={HOST}>
            {surface === 'operator' ? (
              <VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />
            ) : (
              <ReporterVocDetail vocId={VOC_ID} />
            )}
          </HostSeamProvider>
        </QueryClientProvider>,
      );

      if (tabName) {
        fireEvent.click(await screen.findByRole('tab', { name: tabName }));
      }
      const editorBefore = await screen.findByRole('textbox', { name: editorLabel });
      fireEvent.change(editorBefore, { target: { value: 'sent text' } });
      fireEvent.click(screen.getByRole('button', { name: submitLabel }));

      convShouldRefuse = true;
      await act(async () => {
        await client.refetchQueries({ queryKey: vocConversationPrefix(VOC_ID) });
      });
      await waitFor(() => expect(screen.queryByRole('textbox', { name: editorLabel })).toBeNull());

      await act(async () => {
        detailReread.resolve({ data: makeDetail('다시 읽은 제목') });
      });
      const editorAfter = await screen.findByRole('textbox', { name: editorLabel });
      expect(editorAfter).toHaveValue('sent text');

      // Nothing was changed; late success arrives and must clear the sent text.
      await act(async () => {
        heldPost.resolve({ data: { voc: makeDetail('다시 읽은 제목') } });
        await new Promise((r) => setTimeout(r, 0));
      });

      await waitFor(() =>
        expect(screen.getByRole('textbox', { name: editorLabel })).toHaveValue(''),
      );
      expect(reloadAsks()).toBe(false);
    },
  );

  it('operator panel: asks before closing or leaving while detail is re-reading with lifted text', async () => {
    let convShouldRefuse = false;
    const detailReread = deferred<{ data: VocDetailEnvelope }>();
    const onClose = vi.fn();
    const { CaptureGuard, dirtyGuards } = makeGuardCollector();

    vi.mocked(apiRequest).mockImplementation(() => {
      if (convShouldRefuse) {
        return Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' }));
      }
      return Promise.resolve({ data: makeEmptyConversationPage() }) as never;
    });

    vi.mocked(apiClient).mockImplementation((method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        return detailReread.promise as never;
      }
      if (path.startsWith('/me/permissions/check')) {
        return Promise.resolve({ data: { state: 'approved', decision: { allow: true } } }) as never;
      }
      if (path.startsWith('/analytics-areas')) {
        return Promise.resolve({ data: { items: [] } }) as never;
      }
      return Promise.resolve({ data: { items: [] } }) as never;
    });

    function FramedOperatorDetail() {
      const parts = useVocDetailParts({ vocId: VOC_ID, onClose });
      return (
        <div>
          <button type="button" onClick={parts.requestClose}>
            패널 닫기
          </button>
          {parts.body}
        </div>
      );
    }

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
            <FramedOperatorDetail />
          </FormSurfaceHost>
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    const editor = await screen.findByRole('textbox', { name: '담당자 답변 내용' });
    fireEvent.change(editor, { target: { value: 'unsent operator text' } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    convShouldRefuse = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: vocConversationPrefix(VOC_ID) });
    });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '담당자 답변 내용' })).toBeNull());

    // While loading with lifted text, route guard is still dirty and close asks first.
    expect(dirtyGuards()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: /닫기/ }));
    expect(onClose).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog', DIRTY_CLOSE_QUESTION);
    fireEvent.click(within(dialog).getByRole('button', { name: '계속 작성' }));

    // When the detail re-read finishes, the lifted text returns.
    await act(async () => {
      detailReread.resolve({ data: makeDetail('다시 읽은 제목') });
    });
    expect(await screen.findByRole('textbox', { name: '담당자 답변 내용' })).toHaveValue(
      'unsent operator text',
    );
  });

  it('reporter detail: asks before leaving while detail is re-reading with lifted text, and stops asking on 404', async () => {
    let convShouldRefuse = false;
    const detailReread = deferred<{ data: VocDetailEnvelope }>();
    const { CaptureGuard, dirtyGuards } = makeGuardCollector();

    vi.mocked(apiRequest).mockImplementation(() => {
      if (convShouldRefuse) {
        return Promise.reject(new ApiError(403, { code: 'permission.denied', message: 'denied' }));
      }
      return Promise.resolve({ data: makeEmptyConversationPage() }) as never;
    });

    vi.mocked(apiClient).mockImplementation((method, path) => {
      if (method === 'GET' && path === `/vocs/${VOC_ID}`) {
        return detailReread.promise as never;
      }
      return Promise.resolve({ data: { items: [] } }) as never;
    });

    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <FormSurfaceHost lang="ko" Guard={CaptureGuard}>
            <ReporterVocDetail vocId={VOC_ID} />
          </FormSurfaceHost>
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    const editor = await screen.findByRole('textbox', { name: '신고자 답글 내용' });
    fireEvent.change(editor, { target: { value: 'unsent reply text' } });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(1));

    convShouldRefuse = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: vocConversationPrefix(VOC_ID) });
    });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '신고자 답글 내용' })).toBeNull());

    // While loading with lifted text, route guard is still dirty.
    expect(dirtyGuards()).toHaveLength(1);

    // If the detail re-read ends in 404, lifted text is discarded and the guard stops asking.
    await act(async () => {
      detailReread.reject(new ApiError(404, { code: 'not_found.record', message: 'not found' }));
    });
    await waitFor(() => expect(dirtyGuards()).toHaveLength(0));
  });
});
