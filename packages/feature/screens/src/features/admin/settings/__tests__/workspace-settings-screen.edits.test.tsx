import { resolveCoverageThresholds } from '@ap/feature-shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
            if (patches.length === 1) return jsonResponse(saved);
            return jsonResponse(
              makeSettings({
                coverage_thresholds: {
                  ...saved.coverage_thresholds,
                  'voc-task': { good_min_percent: 85, warn_min_percent: 30 },
                },
              }),
            );
          }
          reads += 1;
          if (reads === 1) return jsonResponse(initial);
          return staleRead.promise;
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
    const patches: unknown[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)));
            if (patches.length === 1) return firstPatch.promise;
            return jsonResponse(
              makeSettings({
                coverage_thresholds: {
                  ...afterFirstSave.coverage_thresholds,
                  'voc-task': { good_min_percent: 85, warn_min_percent: 30 },
                },
                survey_anonymity_threshold: 12,
              }),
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
    expect(screen.getByLabelText('익명성 임계값')).toHaveValue(12);
    expect(screen.getByTestId('coverage-band-value-voc-task')).toHaveTextContent(
      '양호 ≥ 85% · 주의 ≥ 30%',
    );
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
    expect(screen.getByRole('button', { name: '변경사항 저장' })).toBeDisabled();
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
    const patches: unknown[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/workspace/settings')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)));
            if (patches.length === 1) return firstPatch.promise;
            return jsonResponse(
              makeSettings({
                coverage_thresholds: {
                  ...initial.coverage_thresholds,
                  'voc-task': { good_min_percent: 90, warn_min_percent: 40 },
                },
              }),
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
    await waitFor(() => expect(patches).toHaveLength(1));

    // Type 90 into the same good input before Save #1 settles.
    fireEvent.change(screen.getByLabelText('VOC → Task 연결 양호 기준'), {
      target: { value: '90' },
    });

    await act(async () => {
      firstPatch.resolve(jsonResponse(afterFirstSave));
      await Promise.resolve();
    });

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
});
