import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { resolveCoverageThresholds } from '@ap/feature-shared';

import { WorkspaceSettingsScreen } from '../WorkspaceSettingsScreen.js';
import { workspaceSettingsQueryKey } from '../use-workspace-settings.js';

const apiClientMock = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/client')>()),
  apiClient: apiClientMock,
}));

describe('WorkspaceSettingsScreen read retry (#609)', () => {
  it('retries a failed read in place and renders the form after recovery', async () => {
    apiClientMock.mockRejectedValueOnce(new Error('temporary read failure')).mockResolvedValueOnce({
      status: 200,
      data: {
        coverage_thresholds: resolveCoverageThresholds(),
        voc_cluster_suggestions_enabled: false,
        permission_self_approval: 'allowed',
        survey_anonymity_threshold: 5,
      },
      etag: undefined,
      requestId: undefined,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceSettingsScreen />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId('workspace-settings-error')).toHaveTextContent(
      '플랫폼 설정을 불러오지 못했습니다.',
    );
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByTestId('workspace-settings-screen')).toBeInTheDocument();
    expect(screen.getByText('권한 요청 직접 승인', { exact: true })).toBeInTheDocument();
  });
});

it('keeps draft settings and closes Save until a failed settings read recovers', async () => {
  const response = {
    status: 200,
    data: {
      coverage_thresholds: resolveCoverageThresholds(),
      voc_cluster_suggestions_enabled: false,
      permission_self_approval: 'allowed',
      survey_anonymity_threshold: 5,
    },
    etag: undefined,
    requestId: undefined,
  };
  apiClientMock.mockResolvedValue(response);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><WorkspaceSettingsScreen /></QueryClientProvider>);
  const edits = await screen.findAllByRole('button', { name: '편집' });
  const anonymityEdit = edits[1];
  if (!anonymityEdit) throw new Error('Missing anonymity edit action');
  fireEvent.click(anonymityEdit);
  const threshold = screen.getByLabelText('익명성 임계값');
  fireEvent.change(threshold, { target: { value: '12' } });
  const save = screen.getByRole('button', { name: '변경사항 저장' });
  expect(save).toBeEnabled();

  apiClientMock.mockRejectedValueOnce(new Error('temporary read failure'));
  await act(() => client.invalidateQueries({ queryKey: workspaceSettingsQueryKey }));
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect(threshold).toHaveValue(12);
  expect(save).toBeDisabled();

  fireEvent.click(retry);
  await waitFor(() => expect(save).toBeEnabled());
  expect(threshold).toHaveValue(12);
});
