import { resolveCoverageThresholds } from '@ap/feature-shared';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

function expectNoSettingsValuesOrControls(form: HTMLElement) {
  expect(within(form).queryAllByRole('button')).toHaveLength(0);
  expect(within(form).queryAllByRole('spinbutton')).toHaveLength(0);
  expect(within(form).queryAllByRole('textbox')).toHaveLength(0);
  expect(within(form).queryAllByRole('combobox')).toHaveLength(0);
  expect(form.querySelectorAll('input')).toHaveLength(0);
  expect(within(form).queryByText(/양호 ≥/)).toBeNull();
  expect(within(form).queryByText(/응답 \d+건/)).toBeNull();
  expect(within(form).queryByText('허용')).toBeNull();
  expect(within(form).queryByText('금지')).toBeNull();
  expect(within(form).queryByText('차단 (요청만 가능)')).toBeNull();
  expect(within(form).queryByText('0일')).toBeNull();
  expect(within(form).queryByText('내 담당 시스템만')).toBeNull();
  expect(within(form).queryByText('관리자만')).toBeNull();
  expect(within(form).queryByText('잠김')).toBeNull();
  expect(within(form).queryByTestId('workspace-settings-save-bar')).toBeNull();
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

  it('D2: disables inputs and other-row edit controls while Save is in flight, then renders the fresh server values', async () => {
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
            server = afterFirstSave;
            return firstPatch.promise;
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

    // While Save #1 is in flight, inputs and row controls are disabled (no typing during Save).
    expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toBeDisabled();
    expect(screen.getByLabelText('VOC → Task 연결 주의 기준')).toBeDisabled();
    expect(screen.getByRole('button', { name: '완료' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '버리기' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeDisabled();
    for (const editButton of screen.getAllByRole('button', { name: '편집' })) {
      expect(editButton).toBeDisabled();
    }

    await act(async () => {
      firstPatch.resolve(jsonResponse(afterFirstSave));
      await Promise.resolve();
    });

    // After Save + fresh GET, server values render cleanly with no save bar.
    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
    expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull();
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

  it('C2: disables cutoff inputs while Save is pending so typing back the pre-save value is blocked', async () => {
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
            return firstPatch.promise;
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

    // While Save #1 (good 85) is pending, cutoff inputs and Save are disabled.
    const goodInput = screen.getByLabelText('VOC → Task 연결 양호 기준');
    expect(goodInput).toBeDisabled();
    expect(screen.getByLabelText('VOC → Task 연결 주의 기준')).toBeDisabled();
    expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeDisabled();

    await act(async () => {
      firstPatch.resolve(jsonResponse(server));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
    expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull();
  });

  it('C2 sibling: disables survey anonymity threshold input while Save is pending', async () => {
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
            return firstPatch.promise;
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

    // While Save #1 is pending, the anonymity threshold input and Save are disabled.
    expect(screen.getByLabelText('익명성 임계값')).toBeDisabled();
    expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeDisabled();

    await act(async () => {
      firstPatch.resolve(jsonResponse(server));
      await Promise.resolve();
    });

    expect(await screen.findByText('응답 12건')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull();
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

  it('D2 same-field: disables the edited cutoff input while Save is in flight and ignores synthetic changes', async () => {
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
            server = afterFirstSave;
            return firstPatch.promise;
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

    // The input is disabled while Save #1 is in flight; even a synthetic change event is ignored.
    const goodInput = screen.getByLabelText('VOC → Task 연결 양호 기준');
    expect(goodInput).toBeDisabled();
    fireEvent.change(goodInput, { target: { value: '90' } });
    expect(goodInput).toHaveValue(85);

    await act(async () => {
      firstPatch.resolve(jsonResponse(afterFirstSave));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
    expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull();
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

  it('FIX2-1: discards cached settings on Save success, shows loading + success notice while post-PATCH GET is held, then shows the server answer on release', async () => {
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

    // While the post-PATCH GET is held: cached settings are discarded (never populated from PATCH),
    // the layout keeps no value text or controls, and loading + save-success notice are shown.
    expect(client.getQueryData<WorkspaceSettings>(workspaceSettingsQueryKey)).toBeUndefined();
    expect(screen.getByTestId('workspace-settings-loading')).toBeInTheDocument();
    expectNoSettingsValuesOrControls(screen.getByTestId('workspace-settings-screen'));
    expect(screen.getByTestId('workspace-settings-saved')).toHaveTextContent(
      '플랫폼 설정을 저장했습니다.',
    );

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

  it('FIX2-2 (500): shows load error with retry and independent save-success notice when post-PATCH GET fails, then shows server answer after retry', async () => {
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

    // Post-PATCH GET fails (500) -> cached settings stay discarded, normal load error + retry
    // and the independent save-success notice are shown, with no editable form.
    expect(await screen.findByTestId('workspace-settings-error')).toHaveTextContent(
      '플랫폼 설정을 불러오지 못했습니다.',
    );
    expect(reads).toBe(2);
    expect(client.getQueryData<WorkspaceSettings>(workspaceSettingsQueryKey)).toBeUndefined();
    expectNoSettingsValuesOrControls(screen.getByTestId('workspace-settings-screen'));
    expect(screen.getByTestId('workspace-settings-saved')).toHaveTextContent(
      '플랫폼 설정을 저장했습니다.',
    );

    // Retry the failed re-read.
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 50%',
    );
    expect(reads).toBe(3);

    // Server answer is now shown cleanly from the fresh GET.
    expect(client.getQueryData<WorkspaceSettings>(workspaceSettingsQueryKey)).toEqual(afterSave);
    expect(screen.getByText('응답 12건')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull();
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

  it('C2 (FIX3): disables all inputs and actions while Save is in flight so omitted fields cannot be edited before fresh read', async () => {
    const initial = makeSettings();
    const afterSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 50 },
      },
    });
    const pendingPatch = createDeferred<Response>();
    const postSaveRead = createDeferred<Response>();
    const patches: unknown[] = [];
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)));
            return pendingPatch.promise;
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
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    await waitFor(() => expect(patches).toEqual([{ coverage_thresholds: { 'voc-task': { good_min_percent: 85 } } }]));

    // While PATCH is in flight, both the edited and omitted inputs, Done/Edit, Discard, and Save are disabled.
    expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toBeDisabled();
    expect(screen.getByLabelText('VOC → Task 연결 주의 기준')).toBeDisabled();
    expect(screen.getByRole('button', { name: '완료' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '버리기' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeDisabled();
    for (const editButton of screen.getAllByRole('button', { name: '편집' })) {
      expect(editButton).toBeDisabled();
    }

    // Release PATCH -> cached settings are discarded, form unmounts, loading and success notice appear.
    await act(async () => {
      pendingPatch.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('workspace-settings-loading')).toBeInTheDocument();
    expectNoSettingsValuesOrControls(screen.getByTestId('workspace-settings-screen'));
    expect(client.getQueryData(workspaceSettingsQueryKey)).toBeUndefined();
    expect(screen.getByRole('status')).toHaveTextContent('플랫폼 설정을 저장했습니다.');

    // Release fresh GET -> renders server answer (Good 85 / Warn 50).
    await act(async () => {
      postSaveRead.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 50%',
    );
  });

  it('C5 (FIX3): after Save + failed re-read, no settings form remains to start a second save until a fresh read succeeds', async () => {
    const initial = makeSettings();
    const afterFirstOtherAdmin = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 95, warn_min_percent: 50 },
      },
      survey_anonymity_threshold: 5,
    });
    const afterSecondSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 95, warn_min_percent: 50 },
      },
      survey_anonymity_threshold: 12,
    });
    const patches: unknown[] = [];
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)));
            if (patches.length === 1) {
              return jsonResponse(
                makeSettings({
                  coverage_thresholds: {
                    ...initial.coverage_thresholds,
                    'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
                  },
                }),
              );
            }
            return jsonResponse(afterSecondSave);
          }
          reads += 1;
          if (reads === 1) return jsonResponse(initial);
          if (reads === 2) {
            return jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);
          }
          if (reads === 3) return jsonResponse(afterFirstOtherAdmin);
          if (reads === 4) {
            return jsonResponse({ code: 'internal.unexpected', message: 'boom2' }, 500);
          }
          return jsonResponse(afterSecondSave);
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

    // Post-PATCH GET #2 fails (500): no editable settings remain, load error + retry + success notice are shown.
    expect(await screen.findByTestId('workspace-settings-error')).toHaveTextContent(
      '플랫폼 설정을 불러오지 못했습니다.',
    );
    expectNoSettingsValuesOrControls(screen.getByTestId('workspace-settings-screen'));
    expect(screen.getByRole('status')).toHaveTextContent('플랫폼 설정을 저장했습니다.');

    // Retry GET #3 succeeds with another admin's Good 95 / Warn 50 -> no stale Good 85 overlay.
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 95% · 주의 ≥ 50%',
    );

    // Second save (anonymity 12) whose post-PATCH GET #4 fails (500).
    clickEdit(1);
    fireEvent.change(screen.getByLabelText('익명성 임계값'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

    expect(await screen.findByTestId('workspace-settings-error')).toBeInTheDocument();
    expectNoSettingsValuesOrControls(screen.getByTestId('workspace-settings-screen'));
    expect(screen.getByRole('status')).toHaveTextContent('플랫폼 설정을 저장했습니다.');

    // Retry GET #5 succeeds -> shows Good 95 / Warn 50 and anonymity 12.
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('응답 12건')).toBeInTheDocument();
    expect(screen.getByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 95% · 주의 ≥ 50%',
    );
  });

  it('C6 (FIX3): leaving and reopening settings in the same session after Save + failed GET never shows pre-save values while the returning GET is held', async () => {
    const initial = makeSettings();
    const afterSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const returningRead = createDeferred<Response>();
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') return jsonResponse(afterSave);
          reads += 1;
          if (reads === 1) return jsonResponse(initial);
          if (reads === 2) {
            return jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500);
          }
          return returningRead.promise;
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const firstMount = render(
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

    await waitFor(() => expect(reads).toBe(2));

    // Switch to another menu (unmount) and return with the same feature QueryClient while GET #3 is held.
    firstMount.unmount();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(reads).toBe(3));
    expect(screen.getByTestId('workspace-settings-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-settings-screen')).toBeNull();
    expect(screen.queryByText('양호 ≥ 75% · 주의 ≥ 40%')).toBeNull();
    expect(client.getQueryData(workspaceSettingsQueryKey)).toBeUndefined();

    // Release returning GET #3 -> renders Good 85 / Warn 40.
    await act(async () => {
      returningRead.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
  });

  it('Focus handover (FIX3): keyboard focus does not drop to body after Save, failed re-read, or Retry recovery, and respects user-moved focus', async () => {
    const initial = makeSettings();
    const afterSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const postSaveRead = createDeferred<Response>();
    const retryRead = createDeferred<Response>();
    const secondPatch = createDeferred<Response>();
    const secondPostSaveRead = createDeferred<Response>();
    const secondAfterSave = makeSettings({
      coverage_thresholds: {
        ...afterSave.coverage_thresholds,
        'voc-task': { good_min_percent: 90, warn_min_percent: 40 },
      },
    });
    let reads = 0;
    let patches = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patches += 1;
            if (patches === 1) return jsonResponse(afterSave);
            return secondPatch.promise;
          }
          reads += 1;
          if (reads === 1) return jsonResponse(initial);
          if (reads === 2) return postSaveRead.promise;
          if (reads === 3) return retryRead.promise;
          return secondPostSaveRead.promise;
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <div>
          <button type="button" data-testid="outside-focus-target">
            외부 버튼
          </button>
          <WorkspaceSettingsScreen />
        </div>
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

    const saveButton = screen.getByRole('button', { name: '변경사항 저장' });
    saveButton.focus();
    expect(document.activeElement).toBe(saveButton);
    fireEvent.click(saveButton);

    // During post-PATCH loading, focus must be on the settings screen container, never document.body.
    expect(await screen.findByTestId('workspace-settings-loading')).toBeInTheDocument();
    const container = screen.getByTestId('workspace-settings-container');
    expect(document.activeElement).toBe(container);
    expect(document.activeElement).not.toBe(document.body);

    // Post-PATCH GET fails (500) -> focus stays on container, not body.
    await act(async () => {
      postSaveRead.resolve(jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500));
      await Promise.resolve();
    });
    expect(await screen.findByTestId('workspace-settings-error')).toBeInTheDocument();
    expect(document.activeElement).toBe(container);

    // Focus Retry button and click it -> on recovery, focus hands over to container (not body).
    const retryButton = screen.getByRole('button', { name: '다시 시도' });
    retryButton.focus();
    expect(document.activeElement).toBe(retryButton);
    fireEvent.click(retryButton);

    await act(async () => {
      retryRead.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });
    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
    expect(document.activeElement).toBe(container);
    expect(document.activeElement).not.toBe(document.body);

    // C10: If user moves focus outside while PATCH and its follow-up GET are held,
    // focus is never stolen back when either request settles (COM-04).
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '90' },
    });
    const secondSaveButton = screen.getByRole('button', { name: '변경사항 저장' });
    secondSaveButton.focus();
    fireEvent.click(secondSaveButton);
    await waitFor(() => expect(patches).toBe(2));

    const outside = screen.getByTestId('outside-focus-target');
    outside.focus();
    expect(document.activeElement).toBe(outside);

    // Release PATCH while follow-up GET is still held -> loading renders, focus stays on outside.
    await act(async () => {
      secondPatch.resolve(jsonResponse(secondAfterSave));
      await Promise.resolve();
    });
    expect(await screen.findByTestId('workspace-settings-loading')).toBeInTheDocument();
    expect(document.activeElement).toBe(outside);

    // Release follow-up GET -> form renders updated value, focus still stays on outside.
    await act(async () => {
      secondPostSaveRead.resolve(jsonResponse(secondAfterSave));
      await Promise.resolve();
    });
    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 90% · 주의 ≥ 40%',
    );
    expect(document.activeElement).toBe(outside);
  });

  it('C7: leaving and returning during a pending PATCH keeps editors locked, sends no second PATCH, and waits for the post-write GET', async () => {
    const initial = makeSettings();
    const afterSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const pendingPatch = createDeferred<Response>();
    const postWriteRead = createDeferred<Response>();
    let patchCount = 0;
    let readsAfterPatch = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patchCount += 1;
            return pendingPatch.promise;
          }
          if (readsAfterPatch) return postWriteRead.promise;
          return jsonResponse(initial);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    const firstMount = render(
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
    await waitFor(() => expect(patchCount).toBe(1));

    // Leave settings and return while the first PATCH is still pending.
    firstMount.unmount();
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    // Every edit button on the returned screen must be locked so no draft can be started or erased and no second PATCH can fire.
    const editButtons = await screen.findAllByRole('button', { name: '편집' });
    expect(editButtons.length).toBeGreaterThan(VOC_TASK_EDIT_INDEX);
    for (const button of editButtons) {
      expect(button).toBeDisabled();
    }
    const vocTaskEdit = editButtons[VOC_TASK_EDIT_INDEX];
    if (!vocTaskEdit) throw new Error('VOC task edit button missing');
    fireEvent.click(vocTaskEdit);
    expect(screen.queryByLabelText('VOC → Task 연결 양호 기준')).toBeNull();
    expect(patchCount).toBe(1);

    // Release PATCH while post-write GET is held -> returned screen shows loading (no editors).
    readsAfterPatch = true;
    await act(async () => {
      pendingPatch.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });
    expect(await screen.findByTestId('workspace-settings-loading')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '편집' })).toBeNull();

    // Release post-write GET -> fresh settings render and edit buttons unlock.
    await act(async () => {
      postWriteRead.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });
    expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
    for (const button of screen.getAllByRole('button', { name: '편집' })) {
      expect(button).toBeEnabled();
    }
    expect(patchCount).toBe(1);
  });

  it('C7: two concurrent mounts of settings both lock during a pending PATCH and wait for the post-write GET', async () => {
    const initial = makeSettings();
    const afterSave = makeSettings({
      coverage_thresholds: {
        ...initial.coverage_thresholds,
        'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
      },
    });
    const pendingPatch = createDeferred<Response>();
    const postWriteRead = createDeferred<Response>();
    let patchCount = 0;
    let readsAfterPatch = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patchCount += 1;
            return pendingPatch.promise;
          }
          if (readsAfterPatch) return postWriteRead.promise;
          return jsonResponse(initial);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const client = createFeatureQueryClient();
    render(
      <QueryClientProvider client={client}>
        <div data-testid="mount-a">
          <WorkspaceSettingsScreen />
        </div>
        <div data-testid="mount-b">
          <WorkspaceSettingsScreen />
        </div>
      </QueryClientProvider>,
    );

    const mountA = screen.getByTestId('mount-a');
    const mountB = screen.getByTestId('mount-b');
    await waitFor(() =>
      expect(within(mountA).getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );
    await waitFor(() =>
      expect(within(mountB).getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
        VOC_TASK_EDIT_INDEX,
      ),
    );

    // Open an editor in Mount B before Mount A saves so we also verify an already-open second mount locks.
    const mountBAnonymityEdit = within(mountB).getAllByRole('button', { name: '편집' })[1];
    if (!mountBAnonymityEdit) throw new Error('Mount B anonymity edit button missing');
    fireEvent.click(mountBAnonymityEdit);
    fireEvent.change(within(mountB).getByLabelText('익명성 임계값'), {
      target: { value: '12' },
    });

    // Mount A edits Good 75 -> 85 and clicks Save.
    const mountAVocTaskEdit = within(mountA).getAllByRole('button', { name: '편집' })[
      VOC_TASK_EDIT_INDEX
    ];
    if (!mountAVocTaskEdit) throw new Error('Mount A VOC task edit button missing');
    fireEvent.click(mountAVocTaskEdit);
    fireEvent.change(within(mountA).getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '85' },
    });
    fireEvent.click(within(mountA).getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(patchCount).toBe(1));

    // Both Mount A and Mount B are locked.
    for (const button of within(mountA).getAllByRole('button', { name: '편집' })) {
      expect(button).toBeDisabled();
    }
    for (const button of within(mountB).getAllByRole('button', { name: '편집' })) {
      expect(button).toBeDisabled();
    }
    expect(within(mountB).getByLabelText('익명성 임계값')).toBeDisabled();
    expect(within(mountB).getByRole('button', { name: '변경사항 저장' })).toBeDisabled();
    expect(within(mountB).getByRole('button', { name: '버리기' })).toBeDisabled();
    fireEvent.click(within(mountB).getByRole('button', { name: '변경사항 저장' }));
    expect(patchCount).toBe(1);

    // Release PATCH while post-write GET is held -> both mounts show loading.
    readsAfterPatch = true;
    await act(async () => {
      pendingPatch.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });
    expect(await within(mountA).findByTestId('workspace-settings-loading')).toBeInTheDocument();
    expect(await within(mountB).findByTestId('workspace-settings-loading')).toBeInTheDocument();

    // Release post-write GET -> both mounts show updated settings and unlock.
    await act(async () => {
      postWriteRead.resolve(jsonResponse(afterSave));
      await Promise.resolve();
    });
    expect(await within(mountA).findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
    expect(await within(mountB).findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 40%',
    );
    expect(patchCount).toBe(1);
  });

  it('Offline save fails at once (networkMode: always) instead of holding the lock forever', async () => {
    const initial = makeSettings();
    let patchCount = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patchCount += 1;
            throw new TypeError('Failed to fetch');
          }
          return jsonResponse(initial);
        }
        if (url.includes('/me')) return jsonResponse({ actor: null });
        return jsonResponse({ items: [] });
      }),
    );

    const wasOnline = onlineManager.isOnline();
    const client = createFeatureQueryClient();
    try {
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

      onlineManager.setOnline(false);
      fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

      await waitFor(() => expect(patchCount).toBe(1));
      expect(await screen.findByRole('alert')).toHaveTextContent('플랫폼 설정 저장에 실패했습니다.');
      expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toBeEnabled();
      expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(85);
      expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeEnabled();
      expect(screen.getByRole('button', { name: '버리기' })).toBeEnabled();
    } finally {
      onlineManager.setOnline(wasOnline);
    }
  });

  it('C9: HTTP 500 after commit re-reads settings, keeps typed input while re-reading, and shows no success notice', async () => {
    let server = makeSettings();
    const reread = createDeferred<Response>();
    let reads = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            // Simulate DB connection drop after COMMIT: server committed Good 85.
            server = makeSettings({
              coverage_thresholds: {
                ...server.coverage_thresholds,
                'voc-task': { good_min_percent: 85, warn_min_percent: 50 },
              },
            });
            return jsonResponse({ code: 'internal.unexpected', message: 'db connection lost' }, 500);
          }
          reads += 1;
          if (reads === 1) return jsonResponse(server);
          return reread.promise;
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

    // Re-read starts automatically after 500; while it runs, typed input stays visible and kept.
    await waitFor(() => expect(reads).toBe(2));
    expect(await screen.findByRole('alert')).toHaveTextContent('플랫폼 설정 저장에 실패했습니다.');
    expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(85);
    expect(screen.queryByTestId('workspace-settings-saved')).toBeNull();

    // Release re-read with committed server state -> shows 85 / 50, clears now-saved diff, still no success notice.
    await act(async () => {
      reread.resolve(jsonResponse(server));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByLabelText('VOC → Task 연결 주의 기준')).toHaveValue(50),
    );
    expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(85);
    expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull();
    expect(screen.queryByTestId('workspace-settings-saved')).toBeNull();
  });

  it.each([
    {
      label: 'network drop (TypeError)',
      failPatch: () => Promise.reject(new TypeError('Failed to fetch')),
    },
    {
      label: 'timeout (504)',
      failPatch: () =>
        Promise.resolve(jsonResponse({ code: 'internal.unexpected', message: 'gateway timeout' }, 504)),
    },
  ])(
    'Unknown-result PATCH ($label) keeps typed input and re-reads settings',
    async ({ failPatch }) => {
      let server = makeSettings();
      let reads = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/workspace/settings')) {
            if (init?.method === 'PATCH') {
              // Another admin updated warn to 50 meanwhile.
              server = makeSettings({
                coverage_thresholds: {
                  ...server.coverage_thresholds,
                  'voc-task': { good_min_percent: 75, warn_min_percent: 50 },
                },
              });
              return failPatch();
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

      // Re-read runs automatically, save failure alert appears, typed good 85 is kept, untouched warn refreshes to 50.
      await waitFor(() => expect(reads).toBe(2));
      expect(await screen.findByRole('alert')).toHaveTextContent('플랫폼 설정 저장에 실패했습니다.');
      expect(screen.getByLabelText('VOC → Task 연결 양호 기준')).toHaveValue(85);
      expect(screen.getByLabelText('VOC → Task 연결 주의 기준')).toHaveValue(50);
    },
  );

  it.each(['200', '403'] as const)(
    'FIX10 (UX-1, C23): keeps the settings layout and #coverage node mounted across post-save re-read and 500 retry without replaying scrollIntoView, ending with %s',
    async (ending) => {
      const scrollSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
      const initial = makeSettings();
      const afterSave = makeSettings({
        coverage_thresholds: {
          ...initial.coverage_thresholds,
          'voc-task': { good_min_percent: 85, warn_min_percent: 40 },
        },
      });
      const postSaveRead = createDeferred<Response>();
      const retryRead = createDeferred<Response>();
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
            if (reads === 2) return postSaveRead.promise;
            return retryRead.promise;
          }
          if (url.includes('/me')) return jsonResponse({ actor: null });
          return jsonResponse({ items: [] });
        }),
      );

      try {
        const client = createFeatureQueryClient();
        render(
          <QueryClientProvider client={client}>
            <WorkspaceSettingsScreen section="coverage" />
          </QueryClientProvider>,
        );

        await waitFor(() =>
          expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(
            VOC_TASK_EDIT_INDEX,
          ),
        );

        const coverageSection = document.getElementById('coverage');
        expect(coverageSection).not.toBeNull();
        expect(scrollSpy).toHaveBeenCalledTimes(1);

        clickEdit(VOC_TASK_EDIT_INDEX);
        fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
          target: { value: '85' },
        });
        fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));

        await waitFor(() => expect(reads).toBe(2));

        // While post-save GET is held: layout stays mounted, #coverage is the same DOM node,
        // container is aria-busy, status group is sticky+opaque, and no values or controls exist.
        expect(document.getElementById('coverage')).toBe(coverageSection);
        const container = screen.getByTestId('workspace-settings-container');
        expect(container).toHaveAttribute('aria-busy', 'true');
        const form = screen.getByTestId('workspace-settings-screen');
        expectNoSettingsValuesOrControls(form);
        const statusGroup = screen.getByTestId('workspace-settings-status');
        expect(statusGroup.className).toContain('sticky');
        expect(statusGroup.className).toContain('bg-surface-canvas');
        expect(within(statusGroup).getByTestId('workspace-settings-saved')).toHaveTextContent(
          '플랫폼 설정을 저장했습니다.',
        );
        expect(within(statusGroup).getByTestId('workspace-settings-loading')).toBeInTheDocument();
        expect(scrollSpy).toHaveBeenCalledTimes(1);

        // Post-save GET fails (500): layout and #coverage stay mounted without values or controls.
        await act(async () => {
          postSaveRead.resolve(jsonResponse({ code: 'internal.unexpected', message: 'boom' }, 500));
          await Promise.resolve();
        });
        expect(await screen.findByTestId('workspace-settings-error')).toHaveTextContent(
          '플랫폼 설정을 불러오지 못했습니다.',
        );
        expect(container).not.toHaveAttribute('aria-busy', 'true');
        expect(document.getElementById('coverage')).toBe(coverageSection);
        expectNoSettingsValuesOrControls(form);
        expect(statusGroup.className).toContain('sticky');
        expect(statusGroup.className).toContain('bg-surface-canvas');

        // Retry: still mounted, same #coverage node, aria-busy while in flight.
        fireEvent.click(within(statusGroup).getByRole('button', { name: '다시 시도' }));
        await waitFor(() => expect(reads).toBe(3));
        expect(container).toHaveAttribute('aria-busy', 'true');
        expect(document.getElementById('coverage')).toBe(coverageSection);
        expectNoSettingsValuesOrControls(form);

        if (ending === '200') {
          await act(async () => {
            retryRead.resolve(jsonResponse(afterSave));
            await Promise.resolve();
          });
          expect(await screen.findByTestId('coverage-band-value-voc-task')).toHaveTextContent(
            '양호 ≥ 85% · 주의 ≥ 40%',
          );
          expect(container).not.toHaveAttribute('aria-busy', 'true');
          expect(document.getElementById('coverage')).toBe(coverageSection);
          expect(scrollSpy).toHaveBeenCalledTimes(1);
          expect(statusGroup.className).toContain('sticky');
          expect(statusGroup.className).toContain('bg-surface-canvas');
          expect(within(statusGroup).getByTestId('workspace-settings-saved')).toBeInTheDocument();
        } else {
          await act(async () => {
            retryRead.resolve(jsonResponse({ code: 'auth.forbidden', message: 'denied' }, 403));
            await Promise.resolve();
          });
          expect(await screen.findByTestId('workspace-settings-error')).toBeInTheDocument();
          expect(container).not.toHaveAttribute('aria-busy', 'true');
          expect(screen.queryByTestId('workspace-settings-screen')).toBeNull();
          expect(document.getElementById('coverage')).toBeNull();
          expect(scrollSpy).toHaveBeenCalledTimes(1);
        }
      } finally {
        scrollSpy.mockRestore();
      }
    },
  );

  it('closes the save bar with its failure when a re-read already holds the edited value (#5040)', async () => {
    let server = makeSettings();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          return init?.method === 'PATCH'
            ? jsonResponse({ code: 'internal.unexpected', message: 'save failed' }, 500)
            : jsonResponse(server);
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
      expect(screen.getAllByRole('button', { name: '편집' }).length).toBeGreaterThan(FINDING_EXECUTION_EDIT_INDEX),
    );
    clickEdit(VOC_TASK_EDIT_INDEX);
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), { target: { value: '85' } });
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('플랫폼 설정 저장에 실패했습니다.'));

    // The value is in place now, so nothing is left unsaved and the bar has nothing to say.
    server = makeSettings({
      coverage_thresholds: { ...server.coverage_thresholds, 'voc-task': { good_min_percent: 85, warn_min_percent: 40 } },
    });
    await act(async () => { await client.invalidateQueries({ queryKey: workspaceSettingsQueryKey }); });
    await waitFor(() => expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull());
    expect(screen.queryByText('플랫폼 설정 저장에 실패했습니다.')).toBeNull();

    // A later edit opens a clean bar, not the old failure.
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), { target: { value: '80' } });
    expect(screen.getByTestId('workspace-settings-save-bar')).toBeVisible();
    expect(screen.queryByText('플랫폼 설정 저장에 실패했습니다.')).toBeNull();
  });

  it('shows the save failure message once inside the save bar and clears it on the next edit or save (#5040)', async () => {
    const server = makeSettings();
    const heldPatch = createDeferred<Response>();
    let patchMode: 'fail' | 'hold' = 'fail';
    let patchCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patchCalls += 1;
            if (patchMode === 'hold') return heldPatch.promise;
            return jsonResponse({ code: 'internal.unexpected', message: 'save failed' }, 500);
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

    await waitFor(() => expect(patchCalls).toBe(1));
    const saveBar = screen.getByTestId('workspace-settings-save-bar');
    await waitFor(() =>
      expect(within(saveBar).getByRole('alert')).toHaveTextContent(
        '플랫폼 설정 저장에 실패했습니다.',
      ),
    );
    expect(screen.getAllByText('플랫폼 설정 저장에 실패했습니다.')).toHaveLength(1);

    // Next edit clears the previous save failure alert.
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '80' },
    });
    expect(screen.queryByText('플랫폼 설정 저장에 실패했습니다.')).toBeNull();

    // Another failed save shows the alert once inside the save bar again.
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(patchCalls).toBe(2));
    await waitFor(() =>
      expect(within(saveBar).getByRole('alert')).toHaveTextContent(
        '플랫폼 설정 저장에 실패했습니다.',
      ),
    );
    expect(screen.getAllByText('플랫폼 설정 저장에 실패했습니다.')).toHaveLength(1);

    // Starting the next save clears the failure alert while in flight.
    patchMode = 'hold';
    fireEvent.click(screen.getByRole('button', { name: '변경사항 저장' }));
    await waitFor(() => expect(patchCalls).toBe(3));
    expect(screen.queryByText('플랫폼 설정 저장에 실패했습니다.')).toBeNull();

    await act(async () => {
      heldPatch.resolve(
        jsonResponse(
          makeSettings({
            coverage_thresholds: {
              ...server.coverage_thresholds,
              'voc-task': { good_min_percent: 80, warn_min_percent: 40 },
            },
          }),
        ),
      );
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByTestId('workspace-settings-save-bar')).toBeNull(),
    );
  });
});
