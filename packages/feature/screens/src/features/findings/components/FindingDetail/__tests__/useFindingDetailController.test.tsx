import type { ReadResult } from '../../../../../lib/query/use-read';
// useFindingDetailController.test.tsx — #399 step B controller coverage.
//
// renderHook + QueryClientProvider; cross-system hooks and @/lib/api are
// mocked with the same conventions as FindingDetailPanel.test.tsx. Negative
// assertions are paired with positive twins so a broken mock or query wiring
// cannot pass vacuously.

import { useVocClusterDetail } from '../../../../voc-cluster/hooks/useVocClusterDetail';
import * as api from '../../../../../lib/api';
import type { PermissionCheckResponse } from '../../../../../lib/api';
import { apiClient, getTask } from '../../../../../lib/api';
import { configureApiClient } from '../../../../../lib/api/client';
import type { MeResponse } from '../../../../../lib/auth/useMe';
import { useMe } from '../../../../../lib/auth/useMe';
import { usePermissionCheck } from '../../../../../lib/cross-system/usePermissionCheck';
import type { VocDetailResult } from '../../../../../lib/cross-system/useVocDetail';
import { useVocDetail } from '../../../../../lib/cross-system/useVocDetail';
import type { FindingDto, TaskDetailDto, VocClusterDto } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { UseQueryResult } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { noticeHost, registerNoticeHost } from '../../../../../test/notice-host';
import { useFindingDetailController } from '../useFindingDetailController';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const IDS = vi.hoisted(() => ({
  finding: '10000000-0000-0000-0000-000000000001',
  workspace: '90000000-0000-0000-0000-000000000009',
  managedSystem: '30000000-0000-0000-0000-000000000003',
  task: '20000000-0000-0000-0000-000000000002',
  actor: '40000000-0000-0000-0000-000000000004',
  voc: '50000000-0000-0000-0000-000000000005',
  cluster: '70000000-0000-7000-8000-000000000007',
}));

vi.mock('../../../../../lib/api', () => ({
  errorMapper: () => ({ message: 'mapped error' }),
  getTask: vi.fn(),
  apiClient: vi.fn(),
  useIdempotencyKey: () => ({ key: 'idem-key', markConsumed: vi.fn() }),
}));

vi.mock('../../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/client')>()),
  apiClient: (...args: Parameters<typeof api.apiClient>) => api.apiClient(...args),
  // The Finding PATCH is a parsed request now; the controller test keeps answering it through the same fixture.
  apiRequest: (method: string, path: string, _schema: unknown, options?: unknown) => (api.apiClient as unknown as (...a: unknown[]) => unknown)(method, path, options),
}));

vi.mock('../../../../../lib/api/registry-reads', () => ({
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [], total: 0 })),
  fetchManagedSystems: vi.fn(async () => ({
    items: [{ id: IDS.managedSystem, name: 'Billing Ops', archived_at: null }],
  })),
}));

vi.mock('../../../../../lib/auth/useMe', () => ({ useMe: vi.fn() }));

vi.mock('../../../../../lib/cross-system/usePermissionCheck', () => ({ usePermissionCheck: vi.fn() }));

vi.mock('../../../../../lib/api/tasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/tasks')>()),
  getTask: (...args: Parameters<typeof api.getTask>) => api.getTask(...args),
}));
vi.mock('../../../../../lib/api/errorMapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/errorMapper')>()),
  errorMapper: () => ({ message: 'mapped error' }),
}));
vi.mock('../../../../../lib/api/useIdempotencyKey', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/useIdempotencyKey')>()),
  useIdempotencyKey: () => ({ key: 'idem-key', markConsumed: vi.fn() }),
}));
vi.mock('../../../../../lib/api/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/me')>()),
  useMeBridge: (...args: Parameters<typeof useMe>) => {
    const me = useMe(...args);
    return { ...me, confirmed: me.data };
  },
}));
vi.mock('../../../../../lib/cross-system/usePermissionCheckBridge', () => ({
  usePermissionCheckBridge: (...args: Parameters<typeof usePermissionCheck>) =>
    usePermissionCheck(...args),
}));

vi.mock('../../../../../lib/cross-system/useVocDetail', () => ({ useVocDetail: vi.fn() }));

vi.mock('../../../../voc-cluster/hooks/useVocClusterDetail', () => ({
  useVocClusterDetail: vi.fn(),
}));

vi.mock('../../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: vi.fn(() => ({
    actors: [{ id: IDS.actor, display_name: '분석가' }],
  })),
}));

const FINDING_LINKED: FindingDto = {
  id: IDS.finding,
  workspace_id: IDS.workspace,
  display_id: 'FIN-179',
  primary_managed_system_id: IDS.managedSystem,
  title: '리포트 속도 저하',
  summary: '쿼리 플랜 개선 필요',
  source_type: 'manual',
  source_id: null,
  owner_actor_id: null,
  owner_team_id: null,
  evidence_count: 0,
  severity: 'high',
  confidence: 'medium',
  status: 'active',
  analytics_area_id: null,
  linked_task_id: IDS.task,
  linked_milestone_id: null,
  created_by: IDS.actor,
  created_at: '2026-07-10T00:00:00.000Z',
  updated_at: '2026-07-10T00:00:00.000Z',
  source: null,
};

const FINDING_UNLINKED: FindingDto = { ...FINDING_LINKED, linked_task_id: null };

const FINDING_FROM_VOC: FindingDto = {
  ...FINDING_LINKED,
  source_type: 'voc',
  source_id: IDS.voc,
};

const TASK_DETAIL = {
  id: IDS.task,
  title: '매출 리포트 쿼리 플랜 개선',
  display_id: 'TASK-901',
} as TaskDetailDto;

function mockPermissionGate(opts: {
  role: 'admin' | 'user';
  state: 'approved' | 'denied';
}): void {
  vi.mocked(useMe).mockReturnValue({
    data: { actor: { role_level: opts.role } },
  } as unknown as UseQueryResult<MeResponse>);
  vi.mocked(usePermissionCheck).mockReturnValue({
    data: { state: opts.state },
    isSuccess: true,
  } as unknown as UseQueryResult<PermissionCheckResponse>);
}

function renderController(finding: FindingDto) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
  const setDataSpy = vi.spyOn(client, 'setQueryData');
  const view = renderHook(() => useFindingDetailController(finding, finding), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { ...view, invalidateSpy, setDataSpy };
}

describe('useFindingDetailController', () => {
  beforeEach(async () => {
    await registerNoticeHost();
    noticeHost.notify.mockClear();
    noticeHost.dismiss.mockClear();
    vi.mocked(getTask).mockReset();
    vi.mocked(getTask).mockResolvedValue(TASK_DETAIL);
    vi.mocked(apiClient).mockReset();
    vi.mocked(apiClient).mockResolvedValue({ data: FINDING_LINKED } as never);
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    vi.mocked(useVocDetail).mockReturnValue({
      data: null,
    } as unknown as UseQueryResult<VocDetailResult>);
    vi.mocked(useVocClusterDetail).mockClear();
    vi.mocked(useVocClusterDetail).mockReturnValue({
      data: undefined,
    } as unknown as ReadResult<VocClusterDto>);
    mockPermissionGate({ role: 'user', state: 'approved' });
  });

  it('permission allowed: non-admin actor with an approved check passes the manage gate', () => {
    const { result } = renderController(FINDING_LINKED);
    expect(result.current.canManage).toBe(true);
    expect(result.current.markNotActionableDisabled).toBe(false);
    // #377: the progress-note section is the last detail section.
    expect(result.current.sections).toHaveLength(8);
    expect(result.current.sections[1]).toEqual({ id: 'metadata', label: '소스 / 심각도 / 신뢰도' });
    expect(result.current.sections[2]).toEqual({ id: 'execution', label: '실행' });
    expect(result.current.sections[7]).toEqual({ id: 'notes', label: '진행 메모' });
  });

  it('permission denied: gated action flags go false (positive twin above proves the gate)', () => {
    mockPermissionGate({ role: 'user', state: 'denied' });
    const { result } = renderController(FINDING_LINKED);
    expect(result.current.canManage).toBe(false);
    expect(result.current.markNotActionableDisabled).toBe(true);
  });

  it('admin short-circuit grants the manage gate even when the check is denied', () => {
    mockPermissionGate({ role: 'admin', state: 'denied' });
    const { result } = renderController(FINDING_LINKED);
    expect(result.current.canManage).toBe(true); // admin short-circuit, as before
  });

  it('no linked-task query is issued when linked_task_id is null (twin test proves the spy fires)', async () => {
    const { result } = renderController(FINDING_UNLINKED);
    await waitFor(() =>
      expect(result.current.managedSystemsById.get(IDS.managedSystem)).toBe('Billing Ops'),
    );
    expect(getTask).not.toHaveBeenCalled();
    expect(result.current.linkedTaskQuery.shown).toBeUndefined();
  });

  it('linked-task query is issued once and fills display data when linked_task_id is set', async () => {
    const { result } = renderController(FINDING_LINKED);
    await waitFor(() =>
      expect(result.current.linkedTaskQuery.shown?.title).toBe('매출 리포트 쿼리 플랜 개선'),
    );
    expect(getTask).toHaveBeenCalledTimes(1);
    expect(getTask).toHaveBeenCalledWith(IDS.task, expect.anything());
    expect(result.current.linkedTaskQuery.shown?.display_id).toBe('TASK-901');
  });

  it('linked-task fetch is id-gated, not permission-gated (preserved semantics)', async () => {
    mockPermissionGate({ role: 'user', state: 'denied' });
    const { result } = renderController(FINDING_LINKED);
    await waitFor(() => expect(getTask).toHaveBeenCalledTimes(1));
    expect(result.current.canManage).toBe(false);
  });

  it('linked VOC title/display fall through from the shared voc query', async () => {
    vi.mocked(useVocDetail).mockReturnValue({
      data: { id: IDS.voc, title: '연관 VOC', display_id: 'VOC-77' },
    } as unknown as UseQueryResult<VocDetailResult>);
    const { result } = renderController(FINDING_FROM_VOC);
    await waitFor(() => expect(result.current.linkedVocQuery.data).toMatchObject({ title: '연관 VOC' }));
    expect(result.current.linkedVocQuery.data).toHaveProperty('display_id', 'VOC-77');
    expect(useVocDetail).toHaveBeenCalledWith(IDS.voc);
  });

  it('linked Cluster title/display fall through from the cluster query, id-gated (#1174b)', async () => {
    vi.mocked(useVocClusterDetail).mockReturnValue({
      // #1174 FIX1: the controller projects identity only from a successful
      // read, so the fixture models the query state it represents.
      shown: { id: IDS.cluster, title: '결제 실패 클러스터', display_id: 'CLU-9001' },
    } as unknown as ReadResult<VocClusterDto>);
    const { result } = renderController({
      ...FINDING_LINKED,
      source_type: 'voc_cluster',
      source_id: IDS.cluster,
    });
    await waitFor(() => expect(result.current.linkedClusterQuery.shown?.title).toBe('결제 실패 클러스터'));
    expect(result.current.linkedClusterQuery.shown?.display_id ?? null).toBe('CLU-9001');
    expect(useVocClusterDetail).toHaveBeenCalledWith(IDS.cluster);
  });

  it('issues no cluster read for a VOC-sourced Finding and leaves cluster fields null', () => {
    const { result } = renderController(FINDING_FROM_VOC);
    expect(useVocClusterDetail).toHaveBeenCalledWith(null);
    expect(result.current.linkedClusterQuery.shown?.title ?? null).toBeNull();
    expect(result.current.linkedClusterQuery.shown?.display_id ?? null).toBeNull();
  });

  it.each([
    ['addEvidenceOpen', 'setAddEvidenceOpen'],
    ['linkEvidenceOpen', 'setLinkEvidenceOpen'],
    ['linkTaskOpen', 'setLinkTaskOpen'],
  ] as const)('%s toggles open and closed', (openKey, setKey) => {
    const { result } = renderController(FINDING_LINKED);
    expect(result.current[openKey]).toBe(false);
    act(() => {
      result.current[setKey](true);
    });
    expect(result.current[openKey]).toBe(true);
    act(() => {
      result.current[setKey](false);
    });
    expect(result.current[openKey]).toBe(false);
  });

  it('marks not actionable, notifies with an undo action, and restores active status through the status command', async () => {
    const { result, invalidateSpy, setDataSpy } = renderController(FINDING_LINKED);
    act(() => {
      result.current.handleMarkNotActionable();
    });
    await waitFor(() =>
      expect(noticeHost.notify).toHaveBeenCalledWith(expect.objectContaining({
        tone: 'success',
        variant: 'undo',
        message: '조치 불필요로 표시했습니다.',
        action: expect.objectContaining({ label: '실행 취소' }),
      })),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['nav-counts'] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['findings'] });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ['finding', IDS.finding],
    });
    expect(setDataSpy).not.toHaveBeenCalledWith(
      ['finding', IDS.finding],
      expect.objectContaining({ id: IDS.finding }),
    );
    expect(toast.error).not.toHaveBeenCalled();

    const notice = noticeHost.notify.mock.calls[0]?.[0];
    act(() => notice?.action?.onAction());
    await waitFor(() => {
      const patches = vi.mocked(apiClient).mock.calls.filter(([method, path]) =>
        method === 'PATCH' && path === `/findings/${IDS.finding}`,
      );
      expect(patches).toHaveLength(2);
      expect(patches.map(([, , options]) => options?.body)).toEqual([
        { status: 'not_actionable' },
        { status: 'active' },
      ]);
    });
    expect(noticeHost.dismiss).toHaveBeenCalledWith('notice-id');
  });

  it.each(['mark', 'restore'])('suppresses a late %s confirmation when the initiating session retires', async (command) => {
    let current = true;
    configureApiClient({ basePath: '/api/features', isSessionCurrent: () => current });
    const { result } = renderController(FINDING_LINKED);
    let completeWrite!: (response: { data: FindingDto }) => void;
    const write = new Promise<{ data: FindingDto }>(resolve => { completeWrite = resolve; });
    const holdWrite = () => {
      vi.mocked(apiClient).mockImplementation((method) =>
        (method === 'PATCH' ? write : Promise.resolve({ data: FINDING_LINKED })) as ReturnType<typeof apiClient>,
      );
    };
    try {
      if (command === 'mark') holdWrite();
      act(() => result.current.handleMarkNotActionable());
      if (command === 'restore') {
        await waitFor(() => expect(noticeHost.notify).toHaveBeenCalledOnce());
        const notice = noticeHost.notify.mock.calls[0]?.[0];
        noticeHost.notify.mockClear();
        holdWrite();
        act(() => notice?.action?.onAction());
      }
      await waitFor(() => expect(result.current.markNotActionableDisabled).toBe(true));

      current = false;
      await act(async () => {
        completeWrite({ data: FINDING_LINKED });
      });
      await waitFor(() => expect(result.current.markNotActionableDisabled).toBe(false));
      expect(noticeHost.notify).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    } finally {
      configureApiClient({ basePath: '' });
    }
  });
});
