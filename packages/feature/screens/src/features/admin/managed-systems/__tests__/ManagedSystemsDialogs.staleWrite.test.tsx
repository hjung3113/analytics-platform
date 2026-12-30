import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ManagedSystemDto } from '../../../../lib/api/registry-reads';
import { EditDialog } from '../ManagedSystemsDialogs';

const T1 = '2026-05-17T00:00:00.000Z';
const T2 = '2026-05-17T00:01:00.000Z';
const T3 = '2026-05-17T00:02:00.000Z';
const ACTOR_A = '00000000-0000-4000-8000-0000000000a1';
const ACTOR_B = '00000000-0000-4000-8000-0000000000b2';

const baseSystem: ManagedSystemDto = {
  id: '00000000-0000-4000-8000-000000000011',
  workspace_id: '00000000-0000-4000-8000-000000000001',
  slug: 'tableau',
  name: 'Tableau',
  external_key: null,
  default_owner_actor_id: null,
  default_owner_team_id: null,
  default_reviewer_actor_id: null,
  default_reviewer_team_id: null,
  voc_create_mode: 'open',
  archived_at: null,
  archived_by_actor_id: null,
  created_at: T1,
  updated_at: T1,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ManagedSystemsDialogs stale write (#4821)', () => {
  it('sends the start updated_at even after a background re-read replaces the target prop', async () => {
    const patches: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/managed-systems/default-candidates')) {
          return json({ owners: [], reviewers: [] });
        }
        if (init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push(body);
          return json({ ...baseSystem, name: String(body.name ?? baseSystem.name), updated_at: T2 });
        }
        return json({}, 500);
      }),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const onSaved = vi.fn(async () => {});
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <EditDialog
          confirmedTarget={baseSystem}
          target={baseSystem}
          resolvedActors={[]}
          actorsPending={false}
          onOpenChange={() => {}}
          onReregister={() => {}}
          onSaved={onSaved}
        />
      </QueryClientProvider>,
    );

    const nameInput = await screen.findByTestId('name-input-tableau');
    fireEvent.change(nameInput, { target: { value: 'Tableau Renamed' } });

    // Background re-read replaces the target prop with a newer updated_at.
    rerender(
      <QueryClientProvider client={qc}>
        <EditDialog
          confirmedTarget={{ ...baseSystem, name: 'Tableau Other', updated_at: T2 }}
          target={{ ...baseSystem, name: 'Tableau Other', updated_at: T2 }}
          resolvedActors={[]}
          actorsPending={false}
          onOpenChange={() => {}}
          onReregister={() => {}}
          onSaved={onSaved}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId('save-tableau'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({
      expected_updated_at: T1,
      name: 'Tableau Renamed',
    });
  });

  it('on 409 conflict.stale_write keeps typed text, shows the message, reloads newest state, and allows retry only against the newly read state', async () => {
    const patches: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/managed-systems/default-candidates')) {
          return json({ owners: [], reviewers: [] });
        }
        if (init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          patches.push(body);
          if (patches.length === 1) {
            return json(
              {
                code: 'conflict.stale_write',
                message: 'managed_system changed',
                detail: { current_updated_at: T2 },
              },
              409,
            );
          }
          return json({ ...baseSystem, name: String(body.name), updated_at: '2026-05-17T00:02:00.000Z' });
        }
        return json({}, 500);
      }),
    );

    let resolveReload!: (value: ManagedSystemDto | undefined) => void;
    const onStale = vi.fn(
      () =>
        new Promise<ManagedSystemDto | undefined>((resolve) => {
          resolveReload = resolve;
        }),
    );
    const onSaved = vi.fn(async () => {});
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <EditDialog
          confirmedTarget={baseSystem}
          target={baseSystem}
          resolvedActors={[]}
          actorsPending={false}
          onOpenChange={() => {}}
          onReregister={() => {}}
          onSaved={onSaved}
          onStale={onStale}
        />
      </QueryClientProvider>,
    );

    const nameInput = await screen.findByTestId('name-input-tableau');
    fireEvent.change(nameInput, { target: { value: 'Tableau Mine' } });
    fireEvent.click(screen.getByTestId('save-tableau'));

    await waitFor(() => expect(screen.getByTestId('row-error-tableau')).toBeInTheDocument());
    expect(screen.getByTestId('row-error-tableau')).toHaveTextContent('다른 사용자가 먼저 변경했습니다');
    expect(nameInput).toHaveValue('Tableau Mine');
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('save-tableau')).toHaveAttribute('aria-disabled', 'true');
    // Attempting to save again before the newest state arrives does not send a stale PATCH.
    fireEvent.click(screen.getByTestId('save-tableau'));
    expect(patches).toHaveLength(1);

    // Once the newest state is loaded, saving again sends the newly read updated_at.
    resolveReload({ ...baseSystem, name: 'Tableau Other', updated_at: T2 });
    await waitFor(() =>
      expect(screen.getByTestId('save-tableau')).not.toHaveAttribute('aria-disabled', 'true'),
    );
    expect(nameInput).toHaveValue('Tableau Mine');

    fireEvent.click(screen.getByTestId('save-tableau'));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toMatchObject({
      expected_updated_at: T2,
      name: 'Tableau Mine',
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('shows the stale-write refusal sentence once and links Save via aria-describedby while blocked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/managed-systems/default-candidates')) {
          return json({ owners: [], reviewers: [] });
        }
        if (init?.method === 'PATCH') {
          return json(
            {
              code: 'conflict.stale_write',
              message: 'managed_system changed',
              detail: { current_updated_at: T2 },
            },
            409,
          );
        }
        return json({}, 500);
      }),
    );

    const onStale = vi.fn(() => new Promise<ManagedSystemDto | undefined>(() => {}));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <EditDialog
          confirmedTarget={baseSystem}
          target={baseSystem}
          resolvedActors={[]}
          actorsPending={false}
          onOpenChange={() => {}}
          onReregister={() => {}}
          onSaved={async () => {}}
          onStale={onStale}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(await screen.findByTestId('name-input-tableau'), { target: { value: 'Tableau Mine' } });
    fireEvent.click(screen.getByTestId('save-tableau'));

    const alert = await screen.findByTestId('row-error-tableau');
    expect(alert).toHaveTextContent('다른 사용자가 먼저 변경했습니다');
    // The refusal sentence must appear once, not duplicated beside Save.
    expect(screen.getAllByText(/다른 사용자가 먼저 변경했습니다/)).toHaveLength(1);

    const save = screen.getByTestId('save-tableau');
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(alert.id).toBeTruthy();
    expect(save.getAttribute('aria-describedby')?.split(/\s+/)).toContain(alert.id);

    // Clicking the blocked Save button must not erase the alert it points to.
    fireEvent.click(save);
    expect(screen.getByTestId('row-error-tableau')).toHaveTextContent('다른 사용자가 먼저 변경했습니다');
  });

  it.each([
    {
      label: 'name',
      editField: async () => {
        fireEvent.change(await screen.findByTestId('external-key-input-tableau'), { target: { value: 'ext-mine' } });
      },
      freshPatch: { name: 'Tableau From Other' },
      assertFreshShown: () => {
        expect(screen.getByTestId('name-input-tableau')).toHaveValue('Tableau From Other');
        expect(screen.getByTestId('external-key-input-tableau')).toHaveValue('ext-mine');
      },
      expectedBody: { expected_updated_at: T2, external_key: 'ext-mine' },
    },
    {
      label: 'external_key',
      editField: async () => {
        fireEvent.change(await screen.findByTestId('name-input-tableau'), { target: { value: 'Tableau Mine' } });
      },
      freshPatch: { external_key: 'ext-other' },
      assertFreshShown: () => {
        expect(screen.getByTestId('external-key-input-tableau')).toHaveValue('ext-other');
        expect(screen.getByTestId('name-input-tableau')).toHaveValue('Tableau Mine');
      },
      expectedBody: { expected_updated_at: T2, name: 'Tableau Mine' },
    },
    {
      label: 'default_owner',
      editField: async () => {
        fireEvent.change(await screen.findByTestId('name-input-tableau'), { target: { value: 'Tableau Mine' } });
      },
      freshPatch: { default_owner_actor_id: ACTOR_A },
      assertFreshShown: () => {
        expect(screen.getByTestId('edit-default-owner-tableau')).toHaveTextContent('김담당');
        expect(screen.getByTestId('name-input-tableau')).toHaveValue('Tableau Mine');
      },
      expectedBody: { expected_updated_at: T2, name: 'Tableau Mine' },
    },
    {
      label: 'default_reviewer',
      editField: async () => {
        fireEvent.change(await screen.findByTestId('name-input-tableau'), { target: { value: 'Tableau Mine' } });
      },
      freshPatch: { default_reviewer_actor_id: ACTOR_B },
      assertFreshShown: () => {
        expect(screen.getByTestId('edit-default-reviewer-tableau')).toHaveTextContent('이검토');
        expect(screen.getByTestId('name-input-tableau')).toHaveValue('Tableau Mine');
      },
      expectedBody: { expected_updated_at: T2, name: 'Tableau Mine' },
    },
  ])(
    'untouched $label follows the fresh record after stale_write and is not overwritten on retry',
    async ({ editField, freshPatch, assertFreshShown, expectedBody }) => {
      const patches: Record<string, unknown>[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/managed-systems/default-candidates')) {
            return json({
              owners: [{ id: ACTOR_A, display_name: '김담당', email: 'a@example.com', eligible: true }],
              reviewers: [{ id: ACTOR_B, display_name: '이검토', email: 'b@example.com', eligible: true }],
            });
          }
          if (init?.method === 'PATCH') {
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            patches.push(body);
            if (patches.length === 1) {
              return json(
                { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
                409,
              );
            }
            return json({ ...baseSystem, ...freshPatch, ...body, updated_at: T3 });
          }
          return json({}, 500);
        }),
      );

      const onStale = vi.fn(async () => ({ ...baseSystem, ...freshPatch, updated_at: T2 }));
      const onSaved = vi.fn(async () => {});
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

      render(
        <QueryClientProvider client={qc}>
          <EditDialog
            confirmedTarget={baseSystem}
            target={baseSystem}
            resolvedActors={[
              { id: ACTOR_A, display_name: '김담당', email: 'a@example.com' },
              { id: ACTOR_B, display_name: '이검토', email: 'b@example.com' },
            ]}
            actorsPending={false}
            onOpenChange={() => {}}
            onReregister={() => {}}
            onSaved={onSaved}
            onStale={onStale}
          />
        </QueryClientProvider>,
      );

      await editField();
      fireEvent.click(screen.getByTestId('save-tableau'));
      await screen.findByTestId('row-error-tableau');
      await waitFor(() =>
        expect(screen.getByTestId('save-tableau')).not.toHaveAttribute('aria-disabled', 'true'),
      );

      assertFreshShown();

      fireEvent.click(screen.getByTestId('save-tableau'));
      await waitFor(() => expect(patches).toHaveLength(2));
      expect(patches[1]).toEqual(expectedBody);
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    },
  );

  it('becomes clean when nothing the person typed differs from the fresh record', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/managed-systems/default-candidates')) return json({ owners: [], reviewers: [] });
        if (init?.method === 'PATCH') {
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        return json({}, 500);
      }),
    );

    const onOpenChange = vi.fn();
    const onStale = vi.fn(async () => ({ ...baseSystem, name: 'Tableau Shared', updated_at: T2 }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <EditDialog
          confirmedTarget={baseSystem}
          target={baseSystem}
          resolvedActors={[]}
          actorsPending={false}
          onOpenChange={onOpenChange}
          onReregister={() => {}}
          onSaved={async () => {}}
          onStale={onStale}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(await screen.findByTestId('name-input-tableau'), { target: { value: 'Tableau Shared' } });
    fireEvent.click(screen.getByTestId('save-tableau'));
    await screen.findByTestId('row-error-tableau');
    await waitFor(() =>
      expect(screen.getByTestId('save-tableau')).not.toHaveAttribute('aria-disabled', 'true'),
    );

    // Closing the clean form calls onOpenChange(false) directly without a dirty confirmation dialog.
    fireEvent.keyDown(screen.getByTestId('ms-edit-dialog'), { key: 'Escape' });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('switches to archived read-only state when the fresh record is archived', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/managed-systems/default-candidates')) return json({ owners: [], reviewers: [] });
        if (init?.method === 'PATCH') {
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        return json({}, 500);
      }),
    );

    const onOpenChange = vi.fn();
    const onStale = vi.fn(async () => ({
      ...baseSystem,
      external_key: 'ext-archived',
      archived_at: T2,
      archived_by_actor_id: ACTOR_A,
      updated_at: T2,
    }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <EditDialog
          confirmedTarget={baseSystem}
          target={baseSystem}
          resolvedActors={[]}
          actorsPending={false}
          onOpenChange={onOpenChange}
          onReregister={() => {}}
          onSaved={async () => {}}
          onStale={onStale}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(await screen.findByTestId('name-input-tableau'), { target: { value: 'Tableau Mine' } });
    fireEvent.click(screen.getByTestId('save-tableau'));

    await waitFor(() =>
      expect(screen.getByTestId('archived-immutable-note-tableau')).toBeInTheDocument(),
    );
    expect(screen.queryByTestId('save-tableau')).not.toBeInTheDocument();
    expect(screen.getByTestId('reregister-tableau')).toBeInTheDocument();
    expect(screen.getByTestId('name-input-tableau')).toHaveAttribute('readonly');
    expect(screen.getByTestId('external-key-input-tableau')).toHaveValue('ext-archived');

    // Closing with unsaved input still asks before discarding even after the record becomes archived (C4).
    fireEvent.keyDown(screen.getByTestId('ms-edit-dialog'), { key: 'Escape' });
    const discard = await screen.findByRole('button', { name: '버리기' });
    fireEvent.click(discard);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it.each(['reject', 'missing'] as const)(
    'does not lock the form when re-read after stale_write fails (%s); retry reloads in place and keeps typed text',
    async (failureMode) => {
      const patches: Record<string, unknown>[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/managed-systems/default-candidates')) return json({ owners: [], reviewers: [] });
          if (init?.method === 'PATCH') {
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            patches.push(body);
            if (patches.length === 1) {
              return json(
                { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
                409,
              );
            }
            return json({ ...baseSystem, name: String(body.name), updated_at: T3 });
          }
          return json({}, 500);
        }),
      );

      let attempt = 0;
      const onStale = vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          if (failureMode === 'reject') throw new Error('network failed');
          return undefined;
        }
        return { ...baseSystem, external_key: 'ext-fresh', updated_at: T2 };
      });
      const onSaved = vi.fn(async () => {});
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

      render(
        <QueryClientProvider client={qc}>
          <EditDialog
            confirmedTarget={baseSystem}
            target={baseSystem}
            resolvedActors={[]}
            actorsPending={false}
            onOpenChange={() => {}}
            onReregister={() => {}}
            onSaved={onSaved}
            onStale={onStale}
          />
        </QueryClientProvider>,
      );

      const nameInput = await screen.findByTestId('name-input-tableau');
      fireEvent.change(nameInput, { target: { value: 'Tableau Kept' } });
      fireEvent.click(screen.getByTestId('save-tableau'));

      const retryButton = await screen.findByRole('button', { name: '다시 시도' });
      expect(nameInput).toHaveValue('Tableau Kept');
      expect(screen.getByTestId('save-tableau')).toHaveAttribute('aria-disabled', 'true');

      fireEvent.click(retryButton);
      await waitFor(() =>
        expect(screen.getByTestId('save-tableau')).not.toHaveAttribute('aria-disabled', 'true'),
      );
      expect(onStale).toHaveBeenCalledTimes(2);
      expect(nameInput).toHaveValue('Tableau Kept');
      expect(screen.getByTestId('external-key-input-tableau')).toHaveValue('ext-fresh');

      fireEvent.click(screen.getByTestId('save-tableau'));
      await waitFor(() => expect(patches).toHaveLength(2));
      expect(patches[1]).toEqual({ expected_updated_at: T2, name: 'Tableau Kept' });
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    },
  );

  it('retry button keeps focus and busy state while reading, keeps focus on failure, and moves focus to Save with status announcement on success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/managed-systems/default-candidates')) return json({ owners: [], reviewers: [] });
        if (init?.method === 'PATCH') {
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        return json({}, 500);
      }),
    );

    let attempt = 0;
    let resolveAttempt!: (value: ManagedSystemDto | undefined) => void;
    const onStale = vi.fn(() => {
      attempt += 1;
      if (attempt === 1) return Promise.resolve(undefined);
      return new Promise<ManagedSystemDto | undefined>((resolve) => {
        resolveAttempt = resolve;
      });
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <EditDialog
          confirmedTarget={baseSystem}
          target={baseSystem}
          resolvedActors={[]}
          actorsPending={false}
          onOpenChange={() => {}}
          onReregister={() => {}}
          onSaved={async () => {}}
          onStale={onStale}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(await screen.findByTestId('name-input-tableau'), { target: { value: 'Tableau Mine' } });
    fireEvent.click(screen.getByTestId('save-tableau'));

    const retryButton = await screen.findByRole('button', { name: '다시 시도' });
    retryButton.focus();
    expect(document.activeElement).toBe(retryButton);

    // Trigger retry 1 (will fail): button stays in place with busy state and focus.
    fireEvent.click(retryButton);
    expect(retryButton).toBeInTheDocument();
    expect(retryButton).toHaveAttribute('aria-busy', 'true');
    expect(retryButton).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(retryButton);

    // Fail retry 1: button keeps focus and status announces failure.
    resolveAttempt(undefined);
    await waitFor(() => expect(retryButton).not.toHaveAttribute('aria-busy', 'true'));
    expect(document.activeElement).toBe(retryButton);
    expect(screen.getByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.')).toHaveAttribute('role', 'status');

    // Trigger retry 2 (will succeed): button stays busy with focus, then moves focus to Save and announces success.
    fireEvent.click(retryButton);
    expect(retryButton).toHaveAttribute('aria-busy', 'true');
    expect(document.activeElement).toBe(retryButton);

    resolveAttempt({ ...baseSystem, external_key: 'ext-fresh', updated_at: T2 });
    await waitFor(() =>
      expect(screen.getByTestId('save-tableau')).not.toHaveAttribute('aria-disabled', 'true'),
    );
    expect(document.activeElement).toBe(screen.getByTestId('save-tableau'));
    expect(screen.getByText('최신 내용을 불러왔습니다.')).toHaveAttribute('role', 'status');
  });

  it('conflict.stale_write shows only the statement without the question across loading, failed, and loaded states', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/managed-systems/default-candidates')) return json({ owners: [], reviewers: [] });
        if (init?.method === 'PATCH') {
          return json(
            { code: 'conflict.stale_write', message: 'managed_system changed', detail: { current_updated_at: T2 } },
            409,
          );
        }
        return json({}, 500);
      }),
    );

    let resolveReload!: (value: ManagedSystemDto | undefined) => void;
    const onStale = vi.fn(
      () =>
        new Promise<ManagedSystemDto | undefined>((resolve) => {
          resolveReload = resolve;
        }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <EditDialog
          confirmedTarget={baseSystem}
          target={baseSystem}
          resolvedActors={[]}
          actorsPending={false}
          onOpenChange={() => {}}
          onReregister={() => {}}
          onSaved={async () => {}}
          onStale={onStale}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(await screen.findByTestId('name-input-tableau'), { target: { value: 'Tableau Mine' } });
    fireEvent.click(screen.getByTestId('save-tableau'));

    // Loading state
    const alert = await screen.findByTestId('row-error-tableau');
    expect(alert).toHaveTextContent('다른 사용자가 먼저 변경했습니다.');
    expect(alert).not.toHaveTextContent('최신 내용을 불러올까요?');

    // Failed state
    resolveReload(undefined);
    const retryButton = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.getByTestId('row-error-tableau')).toHaveTextContent('다른 사용자가 먼저 변경했습니다.');
    expect(screen.getByTestId('row-error-tableau')).not.toHaveTextContent('최신 내용을 불러올까요?');

    // Loaded state
    fireEvent.click(retryButton);
    resolveReload({ ...baseSystem, external_key: 'ext-fresh', updated_at: T2 });
    await waitFor(() =>
      expect(screen.getByTestId('save-tableau')).not.toHaveAttribute('aria-disabled', 'true'),
    );
    expect(screen.getByTestId('row-error-tableau')).toHaveTextContent('다른 사용자가 먼저 변경했습니다.');
    expect(screen.getByTestId('row-error-tableau')).not.toHaveTextContent('최신 내용을 불러올까요?');
    expect(screen.getByText('최신 내용을 불러왔습니다.')).toHaveAttribute('role', 'status');
  });
});
