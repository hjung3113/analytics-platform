import { resolveCoverageThresholds } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { configureApiClient } from '../../../../lib/api/client';
import { createFeatureQueryClient } from '../../../../lib/query/query-client';
import { WorkspaceSettingsScreen } from '../WorkspaceSettingsScreen';
import { type WorkspaceSettings, workspaceSettingsQueryKey } from '../use-workspace-settings';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeSettings(overrides: Partial<WorkspaceSettings> = {}): WorkspaceSettings {
  return {
    coverage_thresholds: resolveCoverageThresholds(),
    voc_cluster_suggestions_enabled: false,
    permission_self_approval: 'allowed',
    survey_anonymity_threshold: 5,
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Row order in WorkspaceSettingsForm: self-approval (0), anonymity (1),
// then the five Coverage rows in COVERAGE_METRIC_IDS order (voc-task = 2,
// finding-execution = 3).
const VOC_TASK_EDIT_INDEX = 2;
const FINDING_EXECUTION_EDIT_INDEX = 3;

function clickEdit(index: number) {
  const buttons = screen.getAllByRole('button', { name: '편집' });
  const button = buttons[index];
  if (!button) throw new Error(`Edit button ${index} missing`);
  fireEvent.click(button);
}

afterEach(() => {
  cleanup();
  configureApiClient({ basePath: '' });
  vi.unstubAllGlobals();
});

describe('WorkspaceSettingsScreen edits and re-read rules (#4989)', () => {
  it.each(['edit after refresh', 'edit before refresh'] as const)(
    'C15: keeps untouched cutoff from server refresh and sends only the edited cutoff (%s)',
    async (order) => {
      let server = makeSettings();
      let reads = 0;
      const patches: unknown[] = [];

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/workspace/settings')) {
            if (init?.method === 'PATCH') {
              const body = JSON.parse(String(init.body)) as {
                coverage_thresholds?: Record<
                  string,
                  { good_min_percent?: number; warn_min_percent?: number }
                >;
              };
              patches.push(body);
              const nextCoverage = { ...server.coverage_thresholds };
              if (body.coverage_thresholds?.['voc-task']) {
                nextCoverage['voc-task'] = {
                  ...nextCoverage['voc-task'],
                  ...body.coverage_thresholds['voc-task'],
                };
              }
              server = { ...server, coverage_thresholds: nextCoverage };
              return jsonResponse(server);
            }
            reads += 1;
            return jsonResponse(server);
          }
          if (url.includes('/me')) return jsonResponse({ actor: null });
          return jsonResponse({ items: [] });
        }),
      );

      const client = createFeatureQueryClient();
      render(
        <QueryClientProvider client={client}>
          <WorkspaceSettingsScreen />
        </QueryClientProvider>,
      );

      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
          VOC_TASK_EDIT_INDEX,
        ),
      );
      clickEdit(VOC_TASK_EDIT_INDEX);

      if (order === 'edit before refresh') {
        fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
          target: { value: '85' },
        });
      }

      // Another admin updates warn to 50 and this screen re-reads.
      server = makeSettings({
        coverage_thresholds: {
          ...server.coverage_thresholds,
          'voc-task': { good_min_percent: 75, warn_min_percent: 50 },
        },
      });
      await act(async () => {
        await client.invalidateQueries({ queryKey: workspaceSettingsQueryKey });
      });
      await waitFor(() => expect(reads).toBe(2));

      // Untouched warn must show the refreshed server value (50), not stale 40.
      expect(screen.getByLabelText('VOC → Task 연결 주의 기준')).toHaveValue(50);

      if (order === 'edit after refresh') {
        fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
          target: { value: '85' },
        });
      } else {
        expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(85);
      }

      fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

      await waitFor(() =>
        expect(patches).toEqual([
          { coverage_thresholds: { 'voc-task': { good_min_percent: 85 } } },
        ]),
      );
      expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
        '양호 ≥ 85% · 주의 ≥ 50%',
      );
    },
  );

  it('A2: cancels an in-flight settings re-read around Save so a stale answer cannot replace the saved value', async () => {
    const initial = makeSettings();
    const saved = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const staleRead = createDeferred<Response>();
    let server = initial;
    let reads = 0;
    const patches: unknown[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            const body = JSON.parse(String(init.body));
            patches.push(body);
            if (patches.length === 1) {
              server = saved;
              return jsonResponse(saved);
            }
            server = makeSettings({
              coverage_thresholds: {
                ...saved.coverage_thresholds,
                'voc-task': { good_min_percent: 85, warn_min_percent: 30 },
              },
            });
            return jsonResponse(server);
          }
          reads += 1;
          if (reads === 2) return staleRead.promise;
          return jsonResponse(server);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );

    // Start a re-read before Save.
    act(() => {
      void client.refetchQueries({ queryKey: workspaceSettingsQueryKey });
    });
    await waitFor(() => expect(reads).toBe(2));

    // Edit good to 85 and save while GET #2 is still in flight.
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );

    // Now the stale GET #2 resolves with old 75/40.
    await act(async () => {
      staleRead.resolve(jsonResponse(initial));
      await Promise.resolve();
    });

    // Saved 85 must remain; stale 75 must not overwrite it.
    expect(screen.getByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );

    // Editing warn to 30 must send only warn, never stale good 75.
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 주의 기준'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    await waitFor(() =>
      expect(patches[1]).toEqual({
        coverage_thresholds: { 'voc-task': { warn_min_percent: 30 } },
      }),
    );
  });

  it('A3: typing a cutoff back to the current server value stops being an edit', async () => {
    let server = makeSettings();
    let reads = 0;
    const patches: unknown[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            const body = JSON.parse(String(init.body));
            patches.push(body);
            return jsonResponse({
              ...server,
              coverage_thresholds: {
                ...server.coverage_thresholds,
                'voc-task': {
                  ...server.coverage_thresholds['voc-task'],
                  ...body.coverage_thresholds['voc-task'],
                },
              },
            });
          }
          reads += 1;
          return jsonResponse(server);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);

    const goodInput = screen.getByLabelText('VOC → Task 연결 양호 기준');
    fireEvent.change(goodInput, { target: { value: '85' } });
    expect(screen.getByTestId('workspace-settings-save-bar')).toBeInTheDocument();

    // Type back to the current server value 75 -> no longer an edit.
    fireEvent.change(goodInput, { target: { value: '75' } });
    expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull();

    // Another admin saves Good 80 and a re-read lands.
    server = makeSettings({
      coverage_thresholds: {
        ...server.coverage_thresholds,
        'voc-task': { good_min_percent: 80, warn_min_percent: 40 },
      },
    });
    await act(async () => {
      await client.invalidateQueries({ queryKey: workspaceSettingsQueryKey });
    });
    await waitFor(() => expect(reads).toBe(2));

    // Good input reflects the server's new 80, not the reverted 75.
    expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(80);

    // Edit warn to 30 and save -> only warn is sent.
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 주의 기준'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    await waitFor(() =>
      expect(patches).toEqual([
        { coverage_thresholds: { 'voc-task': { warn_min_percent: 30 } } },
      ]),
    );
  });

  it.each([
    { label: '500 failure', status: 500, body: { code: 'internal.unexpected', message: 'boom' } },
    { label: '401 unauthenticated', status: 401, body: { code: 'auth.unauthenticated', message: 'expired' } },
  ])('D1: keeps the form and edits on a transient re-read failure ($label) and shows the re-read notice', async ({ status, body }) => {
    const initial = makeSettings();
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          reads += 1;
          if (reads === 2) return jsonResponse(body, status);
          return jsonResponse(initial);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });

    await act(async () => {
      await client.refetchQueries({ queryKey: workspaceSettingsQueryKey });
    });

    expect(
      await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(85);

    // Retry from the notice clears the failure while preserving the edit.
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() =>
      expect(
        screen.queryByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.'),
      ).toBeNull(),
    );
    expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(85);
  });

  it('D1: replaces the form when a re-read is refused (403 withdrawsRecord)', async () => {
    const initial = makeSettings();
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          reads += 1;
          if (reads === 2) {
            return jsonResponse(
              { code: 'permission.denied', message: 'workspace.admin required' },
              403,
            );
          }
          return jsonResponse(initial);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });

    await act(async () => {
      await client.refetchQueries({ queryKey: workspaceSettingsQueryKey });
    });

    expect(await screen.findByTestId('workspace-settings-error')).toHaveTextContent(
      '플랫폼 설정을 불러오지 못했습니다.',
    );
    expect(screen.queryByTestId('workspace-settings-screen')).toBeNull();
  });

  it('D2: clears only sent values on successful Save and keeps text typed after pressing Save', async () => {
    const initial = makeSettings();
    const afterFirstSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const firstPatch = createDeferred<Response>();
    let server = initial;
    const patches: unknown[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)));
            if (patches.length === 1) {
              server = afterFirstSave;
              return firstPatch.promise;
            }
            server = makeSettings({
              coverage_thresholds: {
                ...afterFirstSave.coverage_thresholds,
                'voc-task': { good_min_percent: 85, warn_min_percent: 30 },
              },
              survey_anonymity_threshold: 12,
            });
            return jsonResponse(server);
          }
          return jsonResponse(server);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    await waitFor(() => expect(patches).toHaveLength(1));

    // While Save #1 is in flight, type in warn and also edit anonymity threshold.
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 주의 기준'), {
      target: { value: '30' },
    });
    clickEdit(1);
    fireEvent.change(screen.getByLabelText('익명성 임계값'), {
      target: { value: '12' },
    });

    await act(async () => {
      firstPatch.resolve(jsonResponse(afterFirstSave));
      await Promise.resolve();
    });

    // Both edits typed after pressing Save must survive; the save bar stays up.
    await waitFor(() =>
      expect(screen.getByTestId('coverage-band-value-voc-task')).toHaveTextContent(
        '양호 ≥ 85% · 주의 ≥ 30%',
      ),
    );
    expect(screen.getByLabelText('익명성 임계값')).toHaveValue(12);
    expect(screen.getByTestId('workspace-settings-save-bar')).toBeInTheDocument();

    // Next Save sends only the remaining unsaved edits (not good 85 again).
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() =>
      expect(patches[1]).toEqual({
        survey_anonymity_threshold: 12,
        coverage_thresholds: { 'voc-task': { warn_min_percent: 30 } },
      }),
    );
  });

  it('re-reads settings on validation.failed, shows the server values, and keeps the user input', async () => {
    let server = makeSettings();
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            server = makeSettings({
              coverage_thresholds: {
                ...server.coverage_thresholds,
                'voc-task': { good_min_percent: 75, warn_min_percent: 60 },
              },
            });
            return jsonResponse(
              { code: 'validation.failed', message: 'invalid workspace settings body' },
              422,
            );
          }
          reads += 1;
          return jsonResponse(server);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '55' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    await waitFor(() => expect(reads).toBe(2));
    // Untouched warn shows the re-read server value 60; user's good input 55 is kept.
    expect(screen.getByLabelText('VOC → Task 연결 주의 기준')).toHaveValue(60);
    expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(55);
    expect(screen.getByText('주의 기준은 양호 기준보다 작아야 합니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeDisabled();
  });

  it('validates edited text across all five rows even after closing an invalid row', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) return jsonResponse(makeSettings());
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        FINDING_EXECUTION_EDIT_INDEX,
      ),
    );
    // Enter invalid empty text in row 1 and close it.
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: '완료' }));

    // Open row 2 and enter a valid edit; Save must remain disabled because row 1 is invalid.
    clickEdit(FINDING_EXECUTION_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('실행 중인 Finding 양호 기준'), {
      target: { value: '85' },
    });
    const saveButton = screen.getByRole('button', { name: '변경사항 저장' });
    expect(saveButton).toBeDisabled();
    expect(screen.getByText('0에서 100 사이의 정수를 입력하세요.')).toBeInTheDocument();
    expect(saveButton).toHaveAccessibleDescription(
      'VOC → Task 연결: 0에서 100 사이의 정수를 입력하세요.',
    );
  });

  it('C1 (403 read): late PATCH response never restores the form or cache after a refused read', async () => {
    const initial = makeSettings();
    const patchResult = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const pendingPatch = createDeferred<Response>();
    let authorized = true;
    let patchStarted = false;
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patchStarted = true;
            return pendingPatch.promise;
          }
          reads += 1;
          if (!authorized) {
            return jsonResponse(
              { code: 'permission.denied', message: 'workspace.admin required' },
              403,
            );
          }
          return jsonResponse(initial);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(patchStarted).toBe(true));

    // Lose workspace.admin and trigger a re-read while PATCH is still pending.
    authorized = false;
    await act(async () => {
      await client.refetchQueries({ queryKey: workspaceSettingsQueryKey });
    });

    expect(await screen.findByTestId('workspace-settings-error')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-settings-screen')).toBeNull();
    expect(client.getQueryData(workspaceSettingsQueryKey)).toBeUndefined();

    // Now the earlier PATCH resolves.
    await act(async () => {
      pendingPatch.resolve(jsonResponse(patchResult));
      await Promise.resolve();
    });
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));

    // Refused state must hold: no form remount, no cached settings.
    expect(screen.getByTestId('workspace-settings-error')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-settings-screen')).toBeNull();
    expect(client.getQueryData(workspaceSettingsQueryKey)).toBeUndefined();
  });

  it('C1 (newer read): late PATCH response never overwrites a newer settled settings read', async () => {
    const initial = makeSettings();
    const olderPatchResult = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const newerServer = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 50 },
      },
    });
    const pendingPatch = createDeferred<Response>();
    let server = initial;
    let patchStarted = false;
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patchStarted = true;
            return pendingPatch.promise;
          }
          reads += 1;
          return jsonResponse(server);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(patchStarted).toBe(true));

    // A newer read settles with warn 50 while PATCH (holding warn 40) is still pending.
    server = newerServer;
    await act(async () => {
      await client.refetchQueries({ queryKey: workspaceSettingsQueryKey });
    });
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByLabelText('VOC → Task 연결 주의 기준')).toHaveValue(50);

    // Now the late PATCH resolves with older warn 40.
    await act(async () => {
      pendingPatch.resolve(jsonResponse(olderPatchResult));
      await Promise.resolve();
    });
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3));

    // Newer warn 50 must remain in both the cache and the rendered UI.
    expect(
      client.getQueryData<WorkspaceSettings>(workspaceSettingsQueryKey)?.coverage_thresholds[
        'voc-task'
      ].warn_min_percent,
    ).toBe(50);
    expect(screen.getByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 50%',
    );
  });

  it('C1 (session retirement): late PATCH response never recreates cache or triggers a read after retirement', async () => {
    const initial = makeSettings();
    const patchResult = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const pendingPatch = createDeferred<Response>();
    let session1Current = true;
    let reads = 0;

    configureApiClient({
      basePath: '',
      isSessionCurrent: () => session1Current,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') return pendingPatch.promise;
          reads += 1;
          return jsonResponse(initial);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    expect(reads).toBe(1);

    // Retire session 1: unmount screen, mark session non-current, clear feature cache.
    session1Current = false;
    view.unmount();
    client.clear();
    expect(client.getQueryData(workspaceSettingsQueryKey)).toBeUndefined();

    // Release the late PATCH response.
    await act(async () => {
      pendingPatch.resolve(jsonResponse(patchResult));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(client.getQueryData(workspaceSettingsQueryKey)).toBeUndefined();
    expect(reads).toBe(1);
  });

  it('C2: typing the pre-save cutoff value while Save is pending keeps it as a newer edit and sends only that cutoff next', async () => {
    let server = makeSettings();
    const firstPatch = createDeferred<Response>();
    const patches: unknown[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            const body = JSON.parse(String(init.body)) as {
              coverage_thresholds?: Record<
                string,
                { good_min_percent?: number; warn_min_percent?: number }
              >;
            };
            patches.push(body);
            const nextCoverage = { ...server.coverage_thresholds };
            if (body.coverage_thresholds?.['voc-task']) {
              nextCoverage['voc-task'] = {
                ...nextCoverage['voc-task'],
                ...body.coverage_thresholds['voc-task'],
              };
            }
            server = { ...server, coverage_thresholds: nextCoverage };
            if (patches.length === 1) return firstPatch.promise;
            return jsonResponse(server);
          }
          return jsonResponse(server);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(patches).toHaveLength(1));

    // While Save #1 (good 85) is pending, type the pre-save value 75 back.
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '75' },
    });

    await act(async () => {
      firstPatch.resolve(jsonResponse(server));
      await Promise.resolve();
    });

    // Good 75 must remain editable and dirty against the resulting server value 85.
    await waitFor(() => {
      expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(75);
      expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() =>
      expect(patches[1]).toEqual({
        coverage_thresholds: { 'voc-task': { good_min_percent: 75 } },
      }),
    );
  });

  it('C2 sibling: returning survey anonymity threshold to its pre-save value while Save is pending keeps it as a newer edit', async () => {
    let server = makeSettings({ survey_anonymity_threshold: 5 });
    const firstPatch = createDeferred<Response>();
    const patches: unknown[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            const body = JSON.parse(String(init.body)) as {
              survey_anonymity_threshold?: number;
            };
            patches.push(body);
            if (body.survey_anonymity_threshold !== undefined) {
              server = { ...server, survey_anonymity_threshold: body.survey_anonymity_threshold };
            }
            if (patches.length === 1) return firstPatch.promise;
            return jsonResponse(server);
          }
          return jsonResponse(server);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(1),
    );
    clickEdit(1);
    fireEvent.change(screen.getByLabelText('익명성 임계값'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(patches).toHaveLength(1));

    // Type back the pre-save value 5 while Save #1 is pending.
    fireEvent.change(screen.getByLabelText('익명성 임계값'), { target: { value: '5' } });

    await act(async () => {
      firstPatch.resolve(jsonResponse(server));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByLabelText('익명성 임계값')).toHaveValue(5);
      expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(patches[1]).toEqual({ survey_anonymity_threshold: 5 }));
  });

  it('C3: closed Coverage row with an out-of-range value names the row and the range rule', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) return jsonResponse(makeSettings());
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '101' },
    });
    fireEvent.click(screen.getByRole('button', { name: '완료' }));

    // The closed row keeps showing its range error and the Save button names row + rule.
    expect(screen.getByText('0에서 100 사이의 정수를 입력하세요.')).toBeInTheDocument();
    const saveButton = screen.getByRole('button', { name: '변경사항 저장' });
    expect(saveButton).toBeDisabled();
    expect(saveButton).toHaveAccessibleDescription(
      'VOC → Task 연결: 0에서 100 사이의 정수를 입력하세요.',
    );
    expect(saveButton).not.toHaveAccessibleDescription(/주의 기준은 양호 기준보다 작아야 합니다/);
  });

  it('D2 same-field: keeps a newer value typed into the same cutoff while Save is in flight', async () => {
    const initial = makeSettings();
    const afterFirstSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const firstPatch = createDeferred<Response>();
    let server = initial;
    const patches: unknown[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)));
            if (patches.length === 1) {
              server = afterFirstSave;
              return firstPatch.promise;
            }
            server = makeSettings({
              coverage_thresholds: {
                ...initial.coverage_thresholds,
                'voc-task': { good_min_percent: 90, warn_min_percent: 40 },
              },
            });
            return jsonResponse(server);
          }
          return jsonResponse(server);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(patches).toHaveLength(1));

    // Type 90 into the same good input before Save #1 settles.
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '90' },
    });

    await act(async () => {
      firstPatch.resolve(jsonResponse(afterFirstSave));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeEnabled(),
    );
    expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(90);
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() =>
      expect(patches[1]).toEqual({
        coverage_thresholds: { 'voc-task': { good_min_percent: 90 } },
      }),
    );
  });

  it('applies the same edit-only rule to non-coverage fields across refresh and revert', async () => {
    let server = makeSettings();
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          reads += 1;
          return jsonResponse(server);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(1),
    );
    // Edit self-approval to forbidden; leave anonymity untouched.
    clickEdit(0);
    fireEvent.click(screen.getByRole('combobox', { name: '직접 승인' }));
    fireEvent.click(await screen.findByRole('option', { name: '금지' }));

    // Server updates anonymity to 7 and a re-read lands.
    server = makeSettings({ survey_anonymity_threshold: 7 });
    await act(async () => {
      await client.invalidateQueries({ queryKey: workspaceSettingsQueryKey });
    });
    await waitFor(() => expect(reads).toBe(2));

    // Self-approval keeps user's edit; untouched anonymity shows server's 7.
    expect(screen.getByRole('combobox', { name: '직접 승인' })).toHaveTextContent('금지');
    expect(screen.getByText('응답 7건')).toBeInTheDocument();

    // Edit anonymity to 12 then back to server's 7 -> stops being an edit.
    // (Row 0 is still open so its button is '완료'; index 0 among '편집' buttons is anonymity.)
    clickEdit(0);
    fireEvent.change(screen.getByLabelText('익명성 임계값'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('익명성 임계값'), { target: { value: '7' } });

    // Server updates anonymity to 9 -> input shows 9 because 7 was not held as an edit.
    server = makeSettings({ survey_anonymity_threshold: 9 });
    await act(async () => {
      await client.invalidateQueries({ queryKey: workspaceSettingsQueryKey });
    });
    await waitFor(() => expect(reads).toBe(3));
    expect(screen.getByLabelText('익명성 임계값')).toHaveValue(9);
  });

  it('FIX2-1: keeps every saved field showing the sent value while the post-PATCH GET is held, then shows the server answer on release', async () => {
    const initial = makeSettings();
    const afterSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 45 },
      },
      survey_anonymity_threshold: 12,
    });
    const postSaveRead = createDeferred<Response>();
    let reads = 0;
    let patchResolved = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patchResolved = true;
            return jsonResponse(afterSave);
          }
          reads += 1;
          if (reads === 1) return jsonResponse(initial);
          return postSaveRead.promise;
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );

    // Edit one non-coverage field (survey_anonymity_threshold) and one coverage cutoff (voc-task good).
    clickEdit(1);
    fireEvent.change(screen.getByLabelText('익명성 임계값'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: '완료' }));

    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '완료' }));

    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    await waitFor(() => {
      expect(patchResolved).toBe(true);
      expect(reads).toBe(2);
    });

    // While the post-PATCH GET is held: cache still holds initial snapshot,
    // and every saved field keeps showing the sent value (no flash back to 75 / 5).
    expect(client.getQueryData<WorkspaceSettings>(workspaceSettingsQueryKey)).toEqual(initial);
    expect(screen.getByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
    expect(screen.getByText('응답 12건')).toBeInTheDocument();

    // Release the post-PATCH GET with the server's answer (including server warn 45).
    await act(async () => {
      postSaveRead.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByTestId('coverage-band-value-voc-task')).toHaveTextContent(
        '양호 ≥ 85% · 주의 ≥ 45%',
      ),
    );
    expect(screen.getByText('응답 12건')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull();
    expect(client.getQueryData<WorkspaceSettings>(workspaceSettingsQueryKey)).toEqual(afterSave);
  });

  it('FIX2-2 (500): keeps sent values with re-read failure notice when post-PATCH GET fails, preserves newer edits, and shows server answer after retry', async () => {
    const initial = makeSettings();
    const afterSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 50 },
      },
      survey_anonymity_threshold: 12,
    });
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            return jsonResponse(afterSave);
          }
          reads += 1;
          if (reads === 1) return jsonResponse(initial);
          if (reads === 2) {
            return jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);
          }
          return jsonResponse(afterSave);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        FINDING_EXECUTION_EDIT_INDEX,
      ),
    );

    clickEdit(1);
    fireEvent.change(screen.getByLabelText('익명성 임계값'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: '완료' }));

    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '완료' }));

    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    // Re-read after Save fails (500) -> notice appears.
    expect(
      await screen.findByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.'),
    ).toBeInTheDocument();
    expect(reads).toBe(2);

    // Nothing written into the query cache from the PATCH response.
    expect(client.getQueryData<WorkspaceSettings>(workspaceSettingsQueryKey)).toEqual(initial);

    // Form must not flash back to old values (75 / 5); it keeps showing sent values (85 / 12).
    expect(screen.getByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
    expect(screen.getByText('응답 12건')).toBeInTheDocument();

    // Type a newer edit meanwhile (on finding-execution good).
    clickEdit(FINDING_EXECUTION_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('실행 중인 Finding 양호 기준'), {
      target: { value: '90' },
    });

    // Retry the failed re-read.
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    await waitFor(() =>
      expect(
        screen.queryByText('최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.'),
      ).toBeNull(),
    );
    expect(reads).toBe(3);

    // Server answer is now shown for saved/untouched fields, and the newer edit is kept.
    expect(client.getQueryData<WorkspaceSettings>(workspaceSettingsQueryKey)).toEqual(afterSave);
    expect(screen.getByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 50%',
    );
    expect(screen.getByText('응답 12건')).toBeInTheDocument();
    expect(screen.getByLabelText('실행 중인 Finding 양호 기준')).toHaveValue(90);
    expect(screen.getByTestId('workspace-settings-save-bar')).toBeInTheDocument();
  });

  it('FIX2-2 (403): replaces the form when the post-PATCH GET is refused', async () => {
    const initial = makeSettings();
    const afterSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            return jsonResponse(afterSave);
          }
          reads += 1;
          if (reads === 1) return jsonResponse(initial);
          return jsonResponse(
            { code: 'permission.denied', message: 'workspace.admin required' },
            403,
          );
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    expect(await screen.findByTestId('workspace-settings-error')).toHaveTextContent(
      '플랫폼 설정을 불러오지 못했습니다.',
    );
    expect(screen.queryByTestId('workspace-settings-screen')).toBeNull();
    expect(client.getQueryData(workspaceSettingsQueryKey)).toBeUndefined();
  });
});
