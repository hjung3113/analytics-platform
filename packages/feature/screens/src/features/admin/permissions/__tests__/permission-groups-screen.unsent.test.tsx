import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FormSurfaceHost, type FormSurfaceGuardProps } from '@ap/ui';
import { PermissionGroupsScreen } from '../permission-groups-screen';
import { configureApiClient } from '../../../../lib/api/client';
import { retireRefusedAnswers } from '../../../../lib/query/refused-read';
import { HostSeamProvider, type HostSeam } from '../../../../lib/host/host-seam';
import type { ClosableDetailParts } from '../../../../lib/host/detail-parts';

vi.mock('@ap/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ap/ui')>()),
  ListShell: ({ toolbar, tabs, notice, list, detailPanel }: {
    toolbar?: { title: ReactNode; actions?: ReactNode };
    tabs: ReactNode;
    notice?: ReactNode; list: ReactNode;
    detailPanel?: ReactNode;
  }) => <main><div>{toolbar?.title}{toolbar?.actions}</div>{tabs}{notice}{list}{detailPanel}</main>,
}));

const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';
const OWNER = '33333333-3333-4333-8333-333333333333';

const GROUP_1 = {
  id: ID_1,
  name: '운영 그룹 A',
  description: '설명 A',
  kind: 'operator' as const,
  owner: { actor_id: OWNER, display_name: '관리자' },
  capabilities: ['workspace.read'],
  shared_with: [],
  grant_count: 1,
  can_edit: true,
  updated_at: '2026-11-17T00:00:01.000Z',
};

const GROUP_2 = {
  ...GROUP_1,
  id: ID_2,
  name: '운영 그룹 B',
  description: '설명 B',
  updated_at: '2026-11-17T00:00:02.000Z',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function parseSearch(href: string): Record<string, string> {
  return Object.fromEntries(new URL(href, 'http://platform.local').searchParams);
}

/**
 * Mounts PermissionGroupsScreen with a real useHostSearchWriter, a host navigation guard that
 * mirrors KernelFormSurfaceHost (asks before pushed address changes when a dirty form is active),
 * and a detail drawer host exposing header X and Escape through `parts.requestClose`.
 */
function mountScreen(initialSearch: Record<string, string> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  retireRefusedAnswers(client);
  const navCalls: Array<{ href: string; options?: { replace?: boolean } }> = [];
  let routePromptCount = 0;

  type GuardEntry = {
    dirty: boolean;
    onRequest: () => void;
    onDiscard: () => void;
  };
  let activeGuard: GuardEntry | null = null;
  let pendingRoute: (() => void) | null = null;
  let setRoutePrompt: (open: boolean) => void = () => {};
  let currentSearch: Record<string, string> = initialSearch;

  function TestGuard({ dirty, onRequest, onDiscard, attachRelease }: FormSurfaceGuardProps) {
    const entryRef = useRef<GuardEntry | null>(null);
    if (dirty) {
      const entry: GuardEntry = { dirty, onRequest, onDiscard };
      entryRef.current = entry;
      activeGuard = entry;
      attachRelease(() => {
        if (activeGuard === entry) activeGuard = null;
      });
    } else {
      if (activeGuard === entryRef.current) activeGuard = null;
      entryRef.current = null;
      attachRelease(null);
    }
    return null;
  }

  function DetailDrawerHost({ parts }: { parts: ClosableDetailParts }) {
    useEffect(() => {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          parts.requestClose();
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [parts]);
    return (
      <aside aria-label={typeof parts.title === 'string' ? parts.title : undefined} tabIndex={-1}>
        <header>
          <h2>{parts.title}</h2>
          <button type="button" aria-label="상세 닫기" onClick={parts.requestClose}>×</button>
        </header>
        <div>{parts.body}</div>
        {parts.footer ? <footer>{parts.footer}</footer> : null}
      </aside>
    );
  }

  function Host() {
    const [search, setSearch] = useState<Record<string, string>>(initialSearch);
    const [routeAsking, setRouteAsking] = useState(false);
    setRoutePrompt = setRouteAsking;
    currentSearch = search;

    const navigate = (href: string, options?: { replace?: boolean }) => {
      navCalls.push({ href, ...(options ? { options } : {}) });
      const apply = () => {
        const next = parseSearch(href);
        currentSearch = next;
        setSearch(next);
      };
      if (!options?.replace && activeGuard?.dirty) {
        routePromptCount += 1;
        activeGuard.onRequest();
        pendingRoute = apply;
        setRouteAsking(true);
        return false;
      }
      apply();
      return true;
    };

    const seam = useMemo<HostSeam>(() => ({
      canLink: () => false,
      Link: ({ to, children }) => <a href={to}>{children}</a>,
      notifyError: () => {},
      notifySuccess: () => {},
      useNavigate: () => navigate as unknown as ReturnType<NonNullable<HostSeam['useNavigate']>>,
      useSearch: () => search,
    }), [search]);

    return (
      <QueryClientProvider client={client}>
        <HostSeamProvider value={seam}>
          <FormSurfaceHost lang="ko" Guard={TestGuard}>
            <PermissionGroupsScreen renderDetail={parts => <DetailDrawerHost parts={parts} />} />
            {routeAsking ? (
              <div role="alertdialog" aria-label="경로 이탈 확인">
                <button type="button" onClick={() => { pendingRoute = null; setRouteAsking(false); }}>계속 작성</button>
                <button type="button" onClick={() => {
                  const guard = activeGuard;
                  const next = pendingRoute;
                  pendingRoute = null;
                  setRouteAsking(false);
                  guard?.onDiscard();
                  activeGuard = null;
                  next?.();
                }}>버리기</button>
              </div>
            ) : null}
          </FormSurfaceHost>
        </HostSeamProvider>
      </QueryClientProvider>
    );
  }

  const view = render(<Host />);
  return {
    ...view,
    client,
    navCalls,
    getSearch: () => currentSearch,
    getRoutePromptCount: () => routePromptCount,
    isGuardDirty: () => Boolean(activeGuard?.dirty),
    isRouteAsking: () => {
      const dialog = screen.queryByRole('alertdialog', { name: '경로 이탈 확인' });
      return dialog !== null;
    },
    dismissRoutePrompt: () => setRoutePrompt(false),
  };
}

function stubDefaultFetch(overrides?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const custom = await overrides?.(url, init);
    if (custom) return custom;
    if (url.includes('declared-capabilities')) return json({ items: [] });
    if (url === '/permission-groups?scope=all') return json({ items: [GROUP_1, GROUP_2] });
    if (url === `/permission-groups/${ID_1}`) return json(GROUP_1);
    if (url === `/permission-groups/${ID_2}`) return json(GROUP_2);
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  configureApiClient({ basePath: '' });
});

describe('PermissionGroupsScreen unsent draft and drawer behavior (#4801)', () => {
  it('C2: asks once before switching from create drawer to a row (including already-selected row)', async () => {
    stubDefaultFetch();
    const host = mountScreen({ selected: ID_1 });
    await screen.findByText('설명 A');

    fireEvent.click(screen.getByRole('button', { name: '권한 그룹 생성' }));
    const nameInput = await screen.findByRole('textbox', { name: '이름' });
    fireEvent.change(nameInput, { target: { value: '작성 중인 새 그룹' } });

    // Clicking the already-selected row while creating asks once.
    fireEvent.click(screen.getByRole('button', { name: /운영 그룹 A/ }));
    const confirmSame = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirmSame).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('textbox', { name: '이름' })).toHaveValue('작성 중인 새 그룹');

    // Clicking another row while creating asks once; discarding closes create and opens the row without a second prompt.
    fireEvent.click(screen.getByRole('button', { name: /운영 그룹 B/ }));
    const confirmOther = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirmOther).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.getByText('설명 B')).toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(host.getSearch().selected).toBe(ID_2);
    expect(host.getRoutePromptCount()).toBe(0);
  });

  it('C2: asks once when clicking 그룹 만들기 or another row while editing an existing group', async () => {
    stubDefaultFetch();
    const host = mountScreen({ selected: ID_1 });
    await screen.findByText('설명 A');

    fireEvent.click(screen.getByRole('button', { name: '고치기' }));
    const descInput = screen.getByRole('textbox', { name: '설명' });
    fireEvent.change(descInput, { target: { value: '수정 중인 설명' } });

    // Clicking 그룹 만들기 while editing asks once; 계속 작성 preserves edit.
    fireEvent.click(screen.getByRole('button', { name: '권한 그룹 생성' }));
    const confirmCreate = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirmCreate).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('textbox', { name: '설명' })).toHaveValue('수정 중인 설명');

    // Clicking another row while editing asks once; 버리기 switches to row B with no second prompt.
    fireEvent.click(screen.getByRole('button', { name: /운영 그룹 B/ }));
    const confirmRow = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirmRow).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.getByText('설명 B')).toBeInTheDocument());
    expect(host.getSearch().selected).toBe(ID_2);
    expect(host.getRoutePromptCount()).toBe(0);

    // Edit group B, then confirm switching to 그룹 만들기.
    fireEvent.click(screen.getByRole('button', { name: '고치기' }));
    fireEvent.change(screen.getByRole('textbox', { name: '설명' }), { target: { value: '그룹 B 수정 중' } });
    fireEvent.click(screen.getByRole('button', { name: '권한 그룹 생성' }));
    const confirmCreate2 = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirmCreate2).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: '이름' })).toHaveValue(''));
    expect(host.getRoutePromptCount()).toBe(0);
  });

  it('C3: closes group drawer in read mode on header X and Escape, while blocking during a pending archive', async () => {
    const archiveGate = deferred<Response>();
    stubDefaultFetch((url, init) => {
      if (url === `/permission-groups/${ID_1}/archive` && init?.method === 'POST') return archiveGate.promise;
      return undefined;
    });

    const host = mountScreen({ selected: ID_1 });
    await screen.findByText('설명 A');

    // Header X closes read-mode drawer.
    fireEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
    await waitFor(() => expect(host.getSearch().selected).toBeUndefined());
    expect(screen.queryByText('설명 A')).toBeNull();

    // Reopen and press Escape to close read-mode drawer.
    fireEvent.click(screen.getByRole('button', { name: /운영 그룹 A/ }));
    await screen.findByText('설명 A');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(host.getSearch().selected).toBeUndefined());
    expect(screen.queryByText('설명 A')).toBeNull();

    // Reopen, start pending archive write -> X and Escape are blocked until settled.
    fireEvent.click(screen.getByRole('button', { name: /운영 그룹 A/ }));
    await screen.findByText('설명 A');
    fireEvent.click(screen.getByRole('button', { name: '보관' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '보관' })).toBeDisabled());

    fireEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(host.getSearch().selected).toBe(ID_1);
    expect(screen.getByText('설명 A')).toBeInTheDocument();

    await act(async () => {
      archiveGate.resolve(json({ id: ID_1, archived_at: '2026-11-17T00:00:05.000Z' }));
    });
    await waitFor(() => expect(host.getSearch().selected).toBeUndefined());
  });

  it('C7: onRouteDiscard resets local edit state and draft on tab change without writing address, asking once', async () => {
    stubDefaultFetch();
    const host = mountScreen({ selected: ID_1 });
    await screen.findByText('설명 A');

    fireEvent.click(screen.getByRole('button', { name: '고치기' }));
    fireEvent.change(screen.getByRole('textbox', { name: '설명' }), { target: { value: '탭 바꾸면 버릴 설명' } });

    const navBefore = host.navCalls.length;
    fireEvent.mouseDown(screen.getByRole('tab', { name: /운영자/ }));
    const confirm = await screen.findByRole('alertdialog', { name: '경로 이탈 확인' });
    expect(host.getRoutePromptCount()).toBe(1);

    fireEvent.click(within(confirm).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(host.getSearch().tab).toBe('operator'));
    expect(host.getSearch().selected).toBe(ID_1);
    expect(host.getRoutePromptCount()).toBe(1);
    // Only the tab navigation was written; onRouteDiscard did not write a nested close navigation.
    expect(host.navCalls.length).toBe(navBefore + 1);
    // Edit mode and edited text are gone; back in read mode with original server description.
    expect(screen.queryByRole('textbox', { name: '설명' })).toBeNull();
    expect(screen.getByText('설명 A')).toBeInTheDocument();
    expect(host.isGuardDirty()).toBe(false);
  });

  it('C11: keeps edit form, typed text, guard, and starting version across a background re-read, and removes detail on 403/404', async () => {
    let detailReadCount = 0;
    const backgroundRead = deferred<Response>();
    let failStatus: 403 | 404 | null = null;

    const fetchMock = stubDefaultFetch((url, init) => {
      if (url === `/permission-groups/${ID_1}` && init?.method === 'PATCH') {
        return json({ code: 'conflict.stale_write', message: 'stale' }, 409);
      }
      if (url === `/permission-groups/${ID_1}`) {
        detailReadCount += 1;
        if (failStatus) return json({ code: failStatus === 404 ? 'not_found.record' : 'permission.denied', message: 'err' }, failStatus);
        if (detailReadCount === 1) return json(GROUP_1);
        if (detailReadCount === 2) return backgroundRead.promise;
        return json({ ...GROUP_1, description: '서버 최신 설명', updated_at: '2026-11-17T00:00:09.000Z' });
      }
      return undefined;
    });

    const host = mountScreen({ selected: ID_1 });
    await screen.findByText('설명 A');

    fireEvent.click(screen.getByRole('button', { name: '고치기' }));
    fireEvent.change(screen.getByRole('textbox', { name: '설명' }), { target: { value: '내가 쓰는 설명' } });
    expect(host.isGuardDirty()).toBe(true);

    // Trigger a normal background re-read while editing.
    const refetchPromise = host.client.refetchQueries({ queryKey: ['permission-groups', 'detail', ID_1] });
    await waitFor(() => expect(detailReadCount).toBe(2));

    // While in flight: edit form, text, and guard stay intact.
    expect(screen.getByRole('textbox', { name: '설명' })).toHaveValue('내가 쓰는 설명');
    expect(host.isGuardDirty()).toBe(true);

    // Background re-read completes with a newer updated_at: edit form, text, and guard STILL stay intact.
    await act(async () => {
      backgroundRead.resolve(json({ ...GROUP_1, description: '배경 갱신 설명', updated_at: '2026-11-17T00:00:05.000Z' }));
      await refetchPromise;
    });
    expect(screen.getByRole('textbox', { name: '설명' })).toHaveValue('내가 쓰는 설명');
    expect(host.isGuardDirty()).toBe(true);

    // Saving uses the version the edit started from (GROUP_1.updated_at), triggering existing 409 conflict handling.
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('요청이 바뀌었습니다'));
    const patchCall = fetchMock.mock.calls.find(call => call[1]?.method === 'PATCH');
    expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({
      expected_updated_at: GROUP_1.updated_at,
    });
    expect(await screen.findByText('서버 최신 설명')).toBeInTheDocument();

    // A final 404 on background re-read removes the detail.
    failStatus = 404;
    await act(async () => {
      await host.client.refetchQueries({ queryKey: ['permission-groups', 'detail', ID_1] });
    });
    await waitFor(() => expect(screen.queryByText('서버 최신 설명')).toBeNull());
    expect(screen.getByText('권한 그룹을 불러오지 못했습니다.')).toBeInTheDocument();
  });

  it('C10: keeps edit form, typed text, and guard on temporary 500 re-read error, clears error on retry, and removes detail on 403', async () => {
    let detailResponse: () => Response = () => json(GROUP_1);
    stubDefaultFetch(url => {
      if (url === `/permission-groups/${ID_1}`) return detailResponse();
      return undefined;
    });

    const host = mountScreen({ selected: ID_1 });
    await screen.findByText('설명 A');

    fireEvent.click(screen.getByRole('button', { name: '고치기' }));
    fireEvent.change(screen.getByRole('textbox', { name: '설명' }), { target: { value: '임시 오류에도 남을 설명' } });
    expect(host.isGuardDirty()).toBe(true);

    // Background re-read answers 500: form, typed text, and guard stay; error and retry show above content.
    detailResponse = () => json({ code: 'internal.error', message: 'server error' }, 500);
    await act(async () => {
      await host.client.refetchQueries({ queryKey: ['permission-groups', 'detail', ID_1] });
    });
    const errorAlert = await screen.findByText('권한 그룹을 불러오지 못했습니다.');
    const retryButton = screen.getByRole('button', { name: '다시 시도' });
    const descInput = screen.getByRole('textbox', { name: '설명' });
    expect(descInput).toHaveValue('임시 오류에도 남을 설명');
    expect(host.isGuardDirty()).toBe(true);
    expect(errorAlert.compareDocumentPosition(descInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(retryButton.compareDocumentPosition(descInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Retry succeeds: error and retry go away, typed text and guard stay.
    detailResponse = () => json({ ...GROUP_1, description: '서버 갱신 설명', updated_at: '2026-11-17T00:00:08.000Z' });
    fireEvent.click(retryButton);
    await waitFor(() => expect(screen.queryByText('권한 그룹을 불러오지 못했습니다.')).toBeNull());
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(screen.getByRole('textbox', { name: '설명' })).toHaveValue('임시 오류에도 남을 설명');
    expect(host.isGuardDirty()).toBe(true);

    // Final 403 answer removes the detail.
    detailResponse = () => json({ code: 'permission.denied', message: 'forbidden' }, 403);
    await act(async () => {
      await host.client.refetchQueries({ queryKey: ['permission-groups', 'detail', ID_1] });
    });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '설명' })).toBeNull());
    expect(screen.getByText('권한 그룹을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });

  it('C10: keeps read mode on network error, keeps start version across retry, and keeps conflict re-read failure as full error', async () => {
    let detailMode: 'ok' | 'network' | '500' | 'updated' = 'ok';
    const fetchMock = stubDefaultFetch((url, init) => {
      if (url === `/permission-groups/${ID_1}` && init?.method === 'PATCH') {
        detailMode = '500';
        return json({ code: 'conflict.stale_write', message: 'stale' }, 409);
      }
      if (url === `/permission-groups/${ID_1}`) {
        if (detailMode === 'network') return Promise.reject(new TypeError('Failed to fetch'));
        if (detailMode === '500') return json({ code: 'internal.error', message: 'server error' }, 500);
        if (detailMode === 'updated') return json({ ...GROUP_1, description: '갱신됨', updated_at: '2026-11-17T00:00:09.000Z' });
        return json(GROUP_1);
      }
      return undefined;
    });

    const host = mountScreen({ selected: ID_1 });
    await screen.findByText('설명 A');

    // Temporary network error in read mode keeps detail mounted with error + retry above it.
    detailMode = 'network';
    await act(async () => {
      await host.client.refetchQueries({ queryKey: ['permission-groups', 'detail', ID_1] });
    });
    const readError = await screen.findByText('권한 그룹을 불러오지 못했습니다.');
    const descText = screen.getByText('설명 A');
    expect(readError.compareDocumentPosition(descText) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    detailMode = 'ok';
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByText('권한 그룹을 불러오지 못했습니다.')).toBeNull());
    expect(screen.getByText('설명 A')).toBeInTheDocument();

    // Edit mode: 500 -> retry returns newer version -> Save still sends start version (GROUP_1.updated_at).
    fireEvent.click(screen.getByRole('button', { name: '고치기' }));
    fireEvent.change(screen.getByRole('textbox', { name: '설명' }), { target: { value: '시작 버전 유지 테스트' } });
    detailMode = '500';
    await act(async () => {
      await host.client.refetchQueries({ queryKey: ['permission-groups', 'detail', ID_1] });
    });
    await screen.findByText('권한 그룹을 불러오지 못했습니다.');
    detailMode = 'updated';
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByText('권한 그룹을 불러오지 못했습니다.')).toBeNull());

    // Saving hits 409, then the conflict re-read fails with 500 -> full error view without mounting GroupDrawer.
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.getByText('권한 그룹을 불러오지 못했습니다.')).toBeInTheDocument());
    expect(screen.getByText(/요청이 바뀌었습니다/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '설명' })).toBeNull();
    expect(screen.queryByText('갱신됨')).toBeNull();
    const patchCall = fetchMock.mock.calls.find(call => call[1]?.method === 'PATCH');
    expect(JSON.parse(String(patchCall?.[1]?.body))).toMatchObject({
      expected_updated_at: GROUP_1.updated_at,
    });
  });

  it('C10: first read that fails with 500 shows only the error and retry without mounting GroupDrawer', async () => {
    stubDefaultFetch(url => {
      if (url === `/permission-groups/${ID_1}`) return json({ code: 'internal.error', message: 'server error' }, 500);
      return undefined;
    });

    mountScreen({ selected: ID_1 });
    await screen.findByText('권한 그룹을 불러오지 못했습니다.');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByText('설명 A')).toBeNull();
    expect(screen.queryByRole('button', { name: '고치기' })).toBeNull();
  });
});
