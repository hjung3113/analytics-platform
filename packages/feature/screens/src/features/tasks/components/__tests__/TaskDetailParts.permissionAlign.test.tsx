import type { TaskDetailDto } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

configure({ asyncUtilTimeout: 2000 });

vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichContentRenderer: ({ doc }: { doc?: { content?: { content?: { text?: string }[] }[] } }) =>
      React.createElement('div', null, doc?.content?.[0]?.content?.[0]?.text ?? ''),
    RichEditor: ({
      value,
      onChange,
    }: {
      value?: { content?: { content?: { text?: string }[] }[] } | null;
      onChange?: (doc: { type: 'doc'; content: { type: 'paragraph'; content: { type: 'text'; text: string }[] }[] }) => void;
    }) =>
      React.createElement('textarea', {
        'data-testid': 'progress-note-editor',
        value: value?.content?.[0]?.content?.[0]?.text ?? '',
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }],
          }),
      }),
  };
});

import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { TASK_STATUS_CONTROL_COPY } from '../../../../lib/copy/tasks';
import { permissionCheckQueryKey } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';
import { progressNotesQueryKey } from '../../../cross-system/progress-notes/useProgressNotes';
import { useTaskDetailParts } from '../TaskDetailParts';

const TASK_ID = '11111111-1111-4111-8111-11111111111b';
const MILESTONE_ID = '22222222-2222-4222-8222-222222222222';
const MS_ID = '33333333-3333-4333-8333-333333333333';
const ME_ID = '44444444-4444-4444-8444-444444444444';

const TASK: TaskDetailDto = {
  id: TASK_ID,
  workspace_id: MS_ID,
  display_id: 'TSK-11',
  title: '권한 정렬 대상 Task',
  status: 'todo',
  priority: 'medium',
  primary_managed_system_id: MS_ID,
  assignee_actor_id: null,
  assignee_team_id: null,
  due_date: null,
  milestone_id: null,
  analytics_area_id: null,
  source_task_request_id: null,
  created_by: ME_ID,
  source: null,
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-22T00:00:00.000Z',
} as unknown as TaskDetailDto;

const NOTES_PAGE = {
  items: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
      task_id: TASK_ID,
      actor_id: ME_ID,
      kind: 'note',
      from_status: null,
      to_status: null,
      body_rich_content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '진행 메모 본문' }] }],
      },
      created_at: '2026-07-22T01:00:00.000Z',
    },
  ],
  page: { has_more: false },
};

const SESSION = {
  actor: {
    id: ME_ID,
    external_id: 'dev-1',
    email: 'dev@x.test',
    display_name: '김개발',
    role_level: 'developer',
  },
  workspace_id: MS_ID,
};

const HOST: HostSeam = {
  ...tanstackHost,
  useTitle: () => undefined,
  Link: ({ children }) => <a href="/">{children}</a>,
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useHere: () => '/tasks',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function Harness({ onView }: { onView?: (kind: string) => void } = {}) {
  const parts = useTaskDetailParts({
    taskId: TASK_ID,
    onClose: () => undefined,
    actorNamesById: new Map([[ME_ID, '김개발']]),
    managedSystemNamesById: new Map([[MS_ID, '시스템 A']]),
  });
  React.useEffect(() => {
    onView?.(parts.view.kind);
  }, [onView, parts.view.kind]);
  return <div data-view={parts.view.kind}>{parts.body}</div>;
}

describe('loaded values follow the current permission', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loaded values follow the current permission', async () => {
    let checkState: 'approved' | 'denied' = 'approved';
    let notesCalls = 0;
    const pendingOldNotes = deferred<Response>();
    const pendingFreshNotes = deferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
      if (url === '/me') return json(SESSION);
      if (url.startsWith('/managed-systems')) return json({ items: [] });
      if (url.startsWith('/entity-links')) return json({ items: [] });
      if (url.startsWith('/me/permissions/check')) {
        return checkState === 'approved'
          ? json({ state: 'approved', decision: { allow: true, reason: 'grant' } })
          : json({ state: 'request_access', decision: { allow: false, reason: 'grant_revoked' } });
      }
      if (url === `/tasks/${TASK_ID}`) return json(TASK);
      if (url.startsWith(`/tasks/${TASK_ID}/comments`)) {
        notesCalls += 1;
        if (notesCalls === 1) return json(NOTES_PAGE);
        if (notesCalls === 2) return pendingOldNotes.promise;
        return pendingFreshNotes.promise;
      }
      return json({ items: [] });
    });

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <Harness />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('진행 메모 본문')).toBeInTheDocument();

    act(() => {
      void client.invalidateQueries({ queryKey: progressNotesQueryKey({ kind: 'task', id: TASK_ID }), exact: true });
    });
    await waitFor(() => expect(notesCalls).toBe(2));

    checkState = 'denied';
    await act(async () => {
      await client.invalidateQueries({
        queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: MS_ID }),
        exact: true,
      });
    });

    expect(notesCalls).toBe(2);
    expect(screen.getByText('진행 메모 본문')).toBeInTheDocument();

    await act(async () => {
      pendingOldNotes.resolve(json(NOTES_PAGE));
      await Promise.resolve();
    });
    await waitFor(() => expect(notesCalls).toBe(3));

    await act(async () => {
      pendingFreshNotes.resolve(json({ code: 'permission.denied', message: 'denied' }, 403));
      await Promise.resolve();
    });
    expect(await screen.findByRole('heading', { level: 4, name: '진행 메모' })).toBeInTheDocument();
    expect(screen.queryByText('진행 메모 본문')).not.toBeInTheDocument();
    expect(client.getQueryData(progressNotesQueryKey({ kind: 'task', id: TASK_ID }))).toBeUndefined();
  });

  it('loaded values follow the current permission', async () => {
    const taskWithMilestone = { ...TASK, milestone_id: MILESTONE_ID } as TaskDetailDto;
    const milestone = {
      id: MILESTONE_ID,
      workspace_id: MS_ID,
      display_id: 'MS-1',
      title: '마일스톤 A',
      primary_managed_system_id: MS_ID,
      why: '이유',
      owner_actor_id: ME_ID,
      analytics_area_id: null,
      start_date: '2026-07-01',
      target_date: '2026-08-31',
      status: 'in_progress',
      created_by: ME_ID,
      created_at: '2026-07-01T00:00:00.000Z',
      updated_at: '2026-07-01T00:00:00.000Z',
      progress: { released_done: 0, in_flight: 1, queued: 0, total: 1, percent: 0 },
      source_finding: null,
    };
    let checkState: 'approved' | 'denied' = 'approved';
    let taskCalls = 0;
    const pendingOldTask = deferred<Response>();
    const pendingFreshTask = deferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
      if (url === '/me') return json(SESSION);
      if (url.startsWith('/managed-systems')) return json({ items: [] });
      if (url.startsWith('/entity-links')) return json({ items: [] });
      if (url.startsWith('/me/permissions/check')) {
        return checkState === 'approved'
          ? json({ state: 'approved', decision: { allow: true, reason: 'grant' } })
          : json({ state: 'request_access', decision: { allow: false, reason: 'grant_revoked' } });
      }
      if (url === `/tasks/${TASK_ID}`) {
        taskCalls += 1;
        if (taskCalls === 1) return json(taskWithMilestone);
        if (taskCalls === 2) return pendingOldTask.promise;
        return pendingFreshTask.promise;
      }
      if (url === `/milestones/${MILESTONE_ID}`) return json(milestone);
      if (url.startsWith(`/tasks/${TASK_ID}/comments`)) {
        return checkState === 'approved'
          ? json(NOTES_PAGE)
          : json({ code: 'permission.denied', message: 'denied' }, 403);
      }
      return json({ items: [] });
    });

    const client = createFeatureQueryClient();
    const { container } = render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <Harness />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { level: 2, name: '권한 정렬 대상 Task' })).toBeInTheDocument();
    expect(await screen.findByText('MS-1 마일스톤 A')).toBeInTheDocument();
    expect(await screen.findByText('진행 메모 본문')).toBeInTheDocument();

    act(() => {
      void client.invalidateQueries({ queryKey: ['task', TASK_ID], exact: true });
    });
    await waitFor(() => expect(taskCalls).toBe(2));

    checkState = 'denied';
    await act(async () => {
      await client.invalidateQueries({
        queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: MS_ID }),
        exact: true,
      });
    });

    expect(taskCalls).toBe(2);

    await act(async () => {
      pendingOldTask.resolve(json(taskWithMilestone));
      await Promise.resolve();
    });
    await waitFor(() => expect(taskCalls).toBe(3));

    await act(async () => {
      pendingFreshTask.resolve(json({ code: 'permission.denied', message: 'denied' }, 403));
      await Promise.resolve();
    });
    expect(await screen.findByText(PERMISSION_BLOCKED_REASONS.taskDetail)).toBeInTheDocument();
    expect(container.querySelector('[data-view="forbidden"]')).toBeTruthy();
    expect(client.getQueryData(['task', TASK_ID])).toBeUndefined();
    expect(client.getQueryData(progressNotesQueryKey({ kind: 'task', id: TASK_ID }))).toBeUndefined();
    expect(client.getQueryData(['milestone', MILESTONE_ID])).toBeUndefined();
    expect(taskCalls).toBe(3);
  });

  it('loaded values follow the current permission', async () => {
    let taskCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
      if (url === '/me') return json(SESSION);
      if (url.startsWith('/managed-systems')) return json({ items: [] });
      if (url.startsWith('/entity-links')) return json({ items: [] });
      if (url.startsWith('/me/permissions/check')) {
        return json({ state: 'request_access', decision: { allow: false, reason: 'no_grant' } });
      }
      if (url === `/tasks/${TASK_ID}`) {
        taskCalls += 1;
        return json(TASK);
      }
      if (url.startsWith(`/tasks/${TASK_ID}/comments`)) {
        return json({ code: 'permission.denied', message: 'denied' }, 403);
      }
      return json({ items: [] });
    });

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <Harness />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { level: 2, name: '권한 정렬 대상 Task' })).toBeInTheDocument();
    expect(await screen.findByText(TASK_STATUS_CONTROL_COPY.permissionRequired)).toBeInTheDocument();
    expect(client.getQueryData(['task', TASK_ID])).toBeDefined();
    expect(taskCalls).toBe(1);
  });

  it('loaded values follow the current permission', async () => {
    let taskCalls = 0;
    let checkCalls = 0;
    const pendingRecheck = deferred<Response>();
    let nextCheckResponse: 'pending' | 500 | 401 = 'pending';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
      if (url === '/me') return json(SESSION);
      if (url.startsWith('/managed-systems')) return json({ items: [] });
      if (url.startsWith('/entity-links')) return json({ items: [] });
      if (url.startsWith('/me/permissions/check')) {
        checkCalls += 1;
        if (checkCalls <= 2) {
          return json({ state: 'approved', decision: { allow: true, reason: 'grant' } });
        }
        if (nextCheckResponse === 'pending') return pendingRecheck.promise;
        if (nextCheckResponse === 500) return json({ code: 'internal.error', message: 'err' }, 500);
        return json({ code: 'auth.unauthenticated', message: 'unauth' }, 401);
      }
      if (url === `/tasks/${TASK_ID}`) {
        taskCalls += 1;
        return json(TASK);
      }
      if (url.startsWith(`/tasks/${TASK_ID}/comments`)) return json(NOTES_PAGE);
      return json({ items: [] });
    });

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <Harness />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { level: 2, name: '권한 정렬 대상 Task' })).toBeInTheDocument();

    act(() => {
      void client.invalidateQueries({
        queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: MS_ID }),
        exact: true,
      });
    });
    await waitFor(() => expect(checkCalls).toBeGreaterThanOrEqual(3));
    expect(screen.getByRole('heading', { level: 2, name: '권한 정렬 대상 Task' })).toBeInTheDocument();
    expect(client.getQueryData(['task', TASK_ID])).toBeDefined();
    expect(taskCalls).toBe(1);

    nextCheckResponse = 500;
    await act(async () => {
      pendingRecheck.resolve(json({ code: 'internal.error', message: 'err' }, 500));
      await Promise.resolve();
    });
    expect(screen.getByRole('heading', { level: 2, name: '권한 정렬 대상 Task' })).toBeInTheDocument();
    expect(client.getQueryData(['task', TASK_ID])).toBeDefined();
    expect(taskCalls).toBe(1);

    nextCheckResponse = 401;
    await act(async () => {
      await client.invalidateQueries({
        queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: MS_ID }),
        exact: true,
      });
    });
    expect(screen.getByRole('heading', { level: 2, name: '권한 정렬 대상 Task' })).toBeInTheDocument();
    expect(client.getQueryData(['task', TASK_ID])).toBeDefined();
    expect(taskCalls).toBe(1);
  });

  it.each(['prior-point', 'prior-scope'] as const)(
    'readable record stays mounted across scope updates (%s)',
    async (history) => {
      const OTHER_MS = '33333333-3333-4333-8333-333333333331';
      let scopeKind: 'all' | 'scoped-self' | 'scoped-other' =
        history === 'prior-scope' ? 'scoped-self' : 'all';
      const checkApproved = history !== 'prior-point';
      let taskCalls = 0;
      const pendingVerify = deferred<Response>();

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
        if (url === '/me') {
          return json(
            history === 'prior-point'
              ? { ...SESSION, actor: { ...SESSION.actor, role_level: 'admin' } }
              : SESSION,
          );
        }
        if (url.startsWith('/managed-systems')) return json({ items: [] });
        if (url.startsWith('/entity-links')) return json({ items: [] });
        if (url.startsWith('/me/permissions/check')) {
          return checkApproved
            ? json({ state: 'approved', decision: { allow: true, reason: 'grant' } })
            : json({ state: 'request_access', decision: { allow: false, reason: 'no_grant' } });
        }
        if (url.startsWith('/me/permissions/scope')) {
          if (scopeKind === 'all') return json({ scope: { kind: 'all' } });
          if (scopeKind === 'scoped-self') {
            return json({ scope: { kind: 'scoped', managed_system_ids: [MS_ID] } });
          }
          return json({ scope: { kind: 'scoped', managed_system_ids: [OTHER_MS] } });
        }
        if (url === `/tasks/${TASK_ID}`) {
          taskCalls += 1;
          if (taskCalls === 1) return json(TASK);
          if (taskCalls === 2) return pendingVerify.promise;
          return json(TASK);
        }
        if (url.startsWith(`/tasks/${TASK_ID}/comments`)) return json(NOTES_PAGE);
        return json({ items: [] });
      });

      const client = createFeatureQueryClient();
      const fetchScope = () =>
        client.fetchQuery({
          queryKey: ['permission-scope', 'finding.manage'] as const,
          queryFn: async () => {
            const res = await fetch('/api/v1/me/permissions/scope?capability=finding.manage');
            return res.json();
          },
          staleTime: 0,
        });

      if (history === 'prior-point') {
        await client.fetchQuery({
          queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: MS_ID }),
          queryFn: async () => {
            const res = await fetch(`/api/v1/me/permissions/check?capability=finding.manage&managed_system_id=${MS_ID}`);
            return res.json();
          },
          staleTime: 60_000,
        });
        await fetchScope();
      } else {
        await fetchScope();
        scopeKind = 'all';
        await fetchScope();
      }

      render(
        <QueryClientProvider client={client}>
          <HostSeamProvider value={HOST}>
            <Harness />
          </HostSeamProvider>
        </QueryClientProvider>,
      );

      expect(await screen.findByText('진행 메모 본문')).toBeInTheDocument();
      const editor = await screen.findByTestId('progress-note-editor') as HTMLTextAreaElement;
      editor.focus();
      fireEvent.change(editor, { target: { value: '작성 중인 메모' } });
      expect(document.activeElement).toBe(editor);
      expect(editor.value).toBe('작성 중인 메모');

      scopeKind = 'scoped-other';
      await act(async () => {
        await fetchScope();
      });

      await waitFor(() => expect(taskCalls).toBe(2));
      expect(editor.isConnected).toBe(true);
      expect(editor.value).toBe('작성 중인 메모');
      expect(document.activeElement).toBe(editor);
      expect(client.getQueryData(['task', TASK_ID])).toEqual(TASK);

      await act(async () => {
        pendingVerify.resolve(json(TASK));
        await Promise.resolve();
      });
      expect(editor.isConnected).toBe(true);
      expect(editor.value).toBe('작성 중인 메모');
      expect(document.activeElement).toBe(editor);

      for (let i = 0; i < 2; i += 1) {
        await act(async () => {
          await fetchScope();
        });
      }
      expect(taskCalls).toBe(2);
    },
  );

  it('keeps editor mounted across a late response', async () => {
    let checkCalls = 0;
    const pendingOldCheck = deferred<Response>();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
      if (url === '/me') return json(SESSION);
      if (url.startsWith('/managed-systems')) return json({ items: [] });
      if (url.startsWith('/entity-links')) return json({ items: [] });
      if (url.startsWith('/me/permissions/check')) {
        checkCalls += 1;
        if (checkCalls <= 2) {
          return json({ state: 'approved', decision: { allow: true, reason: 'grant' } });
        }
        return pendingOldCheck.promise;
      }
      if (url.startsWith('/me/permissions/scope')) {
        return json({ scope: { kind: 'all' } });
      }
      if (url === `/tasks/${TASK_ID}`) return json(TASK);
      if (url.startsWith(`/tasks/${TASK_ID}/comments`)) return json(NOTES_PAGE);
      return json({ items: [] });
    });

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <HostSeamProvider value={HOST}>
          <Harness />
        </HostSeamProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('진행 메모 본문')).toBeInTheDocument();
    const editor = await screen.findByTestId('progress-note-editor') as HTMLTextAreaElement;
    editor.focus();
    fireEvent.change(editor, { target: { value: '초안 유지 확인' } });
    expect(document.activeElement).toBe(editor);

    act(() => {
      void client.invalidateQueries({
        queryKey: permissionCheckQueryKey({ capability: 'finding.manage', managedSystemId: MS_ID }),
        exact: true,
      });
    });
    await waitFor(() => expect(checkCalls).toBeGreaterThanOrEqual(3));

    await act(async () => {
      await client.fetchQuery({
        queryKey: ['permission-scope', 'finding.manage'] as const,
        queryFn: async () => {
          const res = await fetch('/api/v1/me/permissions/scope?capability=finding.manage');
          return res.json();
        },
        staleTime: 0,
      });
    });

    await act(async () => {
      pendingOldCheck.resolve(
        json({ state: 'request_access', decision: { allow: false, reason: 'grant_revoked' } }),
      );
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByText('진행 메모 본문')).toBeInTheDocument());
    expect(editor.isConnected).toBe(true);
    expect(editor.value).toBe('초안 유지 확인');
    expect(document.activeElement).toBe(editor);
  });

  it.each(['task', 'notes', 'both'] as const)(
    'keeps content and shows reread notice on transient failure (%s)',
    async (failing) => {
      const OTHER_MS = '33333333-3333-4333-8333-333333333331';
      let scopeKind: 'all' | 'scoped-other' = 'all';
      let taskCalls = 0;
      let notesCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const url = raw.replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
        if (url === '/me') return json(SESSION);
        if (url.startsWith('/managed-systems')) return json({ items: [] });
        if (url.startsWith('/entity-links')) return json({ items: [] });
        if (url.startsWith('/me/permissions/check')) {
          return json({ state: 'approved', decision: { allow: true, reason: 'grant' } });
        }
        if (url.startsWith('/me/permissions/scope')) {
          return scopeKind === 'all'
            ? json({ scope: { kind: 'all' } })
            : json({ scope: { kind: 'scoped', managed_system_ids: [OTHER_MS] } });
        }
        if (url === `/tasks/${TASK_ID}`) {
          taskCalls += 1;
          if (taskCalls > 1 && (failing === 'task' || failing === 'both')) {
            return json({ code: 'internal.unexpected', message: 'unavailable' }, 503);
          }
          return json(TASK);
        }
        if (url.startsWith(`/tasks/${TASK_ID}/comments`)) {
          notesCalls += 1;
          if (notesCalls > 1 && (failing === 'notes' || failing === 'both')) {
            return json({ code: 'internal.unexpected', message: 'unavailable' }, 503);
          }
          return json(NOTES_PAGE);
        }
        return json({ items: [] });
      });

      const client = createFeatureQueryClient();
      client.setDefaultOptions({ queries: { retry: false } });

      const fetchScope = () =>
        client.fetchQuery({
          queryKey: ['permission-scope', 'finding.manage'] as const,
          queryFn: async () => {
            const res = await fetch('/api/v1/me/permissions/scope?capability=finding.manage');
            return res.json();
          },
          staleTime: 0,
        });

      await fetchScope();

      render(
        <QueryClientProvider client={client}>
          <HostSeamProvider value={HOST}>
            <Harness />
          </HostSeamProvider>
        </QueryClientProvider>,
      );

      expect(await screen.findByText('진행 메모 본문')).toBeInTheDocument();
      const editor = await screen.findByTestId('progress-note-editor') as HTMLTextAreaElement;
      editor.focus();
      fireEvent.change(editor, { target: { value: '실패 중 유지할 초안' } });

      scopeKind = 'scoped-other';
      await act(async () => {
        await fetchScope();
      });

      const alerts = await screen.findAllByRole('alert');
      expect(
        alerts.some((el) =>
          el.textContent?.includes('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.'),
        ),
      ).toBe(true);
      expect(screen.getByRole('heading', { level: 2, name: '권한 정렬 대상 Task' })).toBeInTheDocument();
      expect(screen.getByText('진행 메모 본문')).toBeInTheDocument();
      expect(editor.isConnected).toBe(true);
      expect(editor.value).toBe('실패 중 유지할 초안');
      expect(document.activeElement).toBe(editor);
    },
  );
});
