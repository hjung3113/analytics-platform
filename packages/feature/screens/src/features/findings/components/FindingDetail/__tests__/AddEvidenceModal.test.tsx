import { ApiError } from '../../../../../lib/api/types';
import { createFeatureQueryClient } from '../../../../../lib/query/query-client';
import { type HostLinkProps, HostSeamProvider } from '../../../../../lib/host/host-seam';
import type { EvidenceHighlightDto, VocListItem } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UseAddEvidenceHighlightArgs } from '../../../hooks/useEvidenceMutations';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const evidenceMutation = vi.hoisted(() => ({
  mutate: vi.fn(),
  reset: vi.fn(),
  onError: vi.fn(),
  onSuccess: vi.fn(),
  isPending: false,
}));

vi.mock('../../../hooks/useEvidenceMutations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../hooks/useEvidenceMutations')>()),
  useAddEvidenceHighlightMutation: (args: UseAddEvidenceHighlightArgs) => {
    evidenceMutation.onError.mockImplementation((error) => args.onError?.(error as ApiError));
    evidenceMutation.onSuccess.mockImplementation((data: EvidenceHighlightDto) => args.onSuccess?.(data));
    return evidenceMutation;
  },
}));

import { AddEvidenceModal } from '../AddEvidenceModal';

const VOC_ID = '10000000-0000-0000-0000-000000000012';
const VOC: VocListItem = {
  id: VOC_ID,
  display_id: 'VOC-12',
  title: '로그인 오류',
  primary_managed_system_id: '30000000-0000-0000-0000-000000000003',
  analytics_area_id: null,
  reporter_id: '40000000-0000-0000-0000-000000000004',
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: 'reviewing',
  triage_state: 'triaged',
  source_context: 'direct_use',
  created_at: '2026-10-01T00:00:00.000Z',
  updated_at: '2026-10-01T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};

function installVocList(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify({ items: [VOC], page: { has_more: false } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ),
  );
}

describe('AddEvidenceModal source kind options', () => {
  beforeEach(() => {
    evidenceMutation.mutate.mockClear();
    evidenceMutation.reset.mockClear();
    evidenceMutation.onError.mockClear();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ items: [], page: { has_more: false } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('labels every evidence source kind from the shared copy map', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddEvidenceModal canSubmit
          findingId="10000000-0000-0000-0000-000000000001"
          managedSystemId="30000000-0000-0000-0000-000000000003"
          open
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId('evidence-source-type-select'));

    expect(await screen.findByRole('option', { name: '수동 메모' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'VOC' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '설문' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Note (manual)' })).not.toBeInTheDocument();
  });

  it.each([['VOC', 'VOC를 선택하세요.']])(
    'shows Korean validation when %s has no source ID and prevents submission',
    async (sourceLabel, expectedMessage) => {
      const user = userEvent.setup();
      render(
        <QueryClientProvider client={new QueryClient()}>
          <AddEvidenceModal canSubmit
            findingId="10000000-0000-0000-0000-000000000001"
            managedSystemId="30000000-0000-0000-0000-000000000003"
            open
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );

      fireEvent.click(screen.getByTestId('evidence-source-type-select'));
      fireEvent.click(await screen.findByRole('option', { name: sourceLabel }));
      await user.type(screen.getByTestId('evidence-quote-input'), '로그인 실패 요약');

      await user.click(screen.getByTestId('add-evidence-submit'));

      expect(await screen.findByRole('alert')).toHaveTextContent(expectedMessage);
      expect(screen.getByRole('alert')).not.toHaveTextContent(
        'source_id is required unless source_type is note',
      );

      expect(evidenceMutation.mutate).not.toHaveBeenCalled();
    },
  );

  it('uses the VOC picker and replaces 설문 UUID and editable quote with selection', async () => {
    const user = userEvent.setup();
    installVocList();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddEvidenceModal canSubmit
          findingId="10000000-0000-0000-0000-000000000001"
          managedSystemId="30000000-0000-0000-0000-000000000003"
          open
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId('evidence-source-type-select'));
    fireEvent.click(await screen.findByRole('option', { name: 'VOC' }));

    const picker = await screen.findByRole('combobox', { name: 'VOC 선택' });
    expect(picker).toBeInTheDocument();
    expect(screen.queryByText('소스 ID (UUID)')).not.toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText('xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('evidence-source-id-input')).not.toBeInTheDocument();

    fireEvent.click(picker);
    await user.click(await screen.findByRole('option', { name: 'VOC-12 · 로그인 오류' }));

    fireEvent.click(screen.getByTestId('evidence-source-type-select'));
    fireEvent.click(await screen.findByRole('option', { name: '설문' }));

    expect(screen.queryByTestId('evidence-source-id-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('evidence-quote-input')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '설문 선택' })).toBeInTheDocument();
    expect(screen.getByTestId('add-evidence-submit')).toBeDisabled();
  });

  it('submits the selected VOC id as source_id', async () => {
    const user = userEvent.setup();
    installVocList();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddEvidenceModal canSubmit
          findingId="10000000-0000-0000-0000-000000000001"
          managedSystemId="30000000-0000-0000-0000-000000000003"
          open
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId('evidence-source-type-select'));
    fireEvent.click(await screen.findByRole('option', { name: 'VOC' }));
    fireEvent.click(await screen.findByRole('combobox', { name: 'VOC 선택' }));
    await user.click(await screen.findByRole('option', { name: 'VOC-12 · 로그인 오류' }));
    await user.type(screen.getByTestId('evidence-quote-input'), '로그인 실패 요약');
    await user.click(screen.getByTestId('add-evidence-submit'));

    expect(evidenceMutation.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        source_type: 'voc',
        source_id: VOC_ID,
        quote_or_summary: '로그인 실패 요약',
      }),
      expect.any(Object),
    );
  });

  it.each([503, 403])('holds the Evidence draft and blocks a send after a VOC candidate reread returns %s', async (status) => {
    const user = userEvent.setup();
    const client = createFeatureQueryClient();
    let failure = 200;
    vi.stubGlobal('fetch', vi.fn(async () => failure === 200
      ? Response.json({ items: [VOC], page: { has_more: false } })
      : Response.json({ code: 'internal.unexpected' }, { status: failure })));
    render(
      <QueryClientProvider client={client}>
        <AddEvidenceModal canSubmit
          findingId="10000000-0000-0000-0000-000000000001"
          managedSystemId={VOC.primary_managed_system_id}
          open
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId('evidence-source-type-select'));
    fireEvent.click(await screen.findByRole('option', { name: 'VOC' }));
    fireEvent.click(await screen.findByRole('combobox', { name: 'VOC 선택' }));
    await user.click(await screen.findByRole('option', { name: 'VOC-12 · 로그인 오류' }));
    const draft = screen.getByTestId('evidence-quote-input');
    const submit = screen.getByTestId('add-evidence-submit');
    await user.type(draft, '보존할 초안');
    failure = status;
    const key = ['findings', 'voc-source-picker'];
    await act(() => client.invalidateQueries({ queryKey: key }));
    if (status === 503) await waitFor(() => expect(submit).toBeDisabled());
    else await waitFor(() => expect(screen.getByRole('combobox', { name: 'VOC 선택' })).not.toHaveTextContent('VOC-12'));
    await user.click(submit);
    expect(evidenceMutation.mutate).not.toHaveBeenCalled();
    expect(draft).toHaveValue('보존할 초안');
    failure = 200;
    await act(() => client.invalidateQueries({ queryKey: key }));
    if (status === 403) {
      fireEvent.click(screen.getByRole('combobox', { name: 'VOC 선택' }));
      await user.click(await screen.findByRole('option', { name: 'VOC-12 · 로그인 오류' }));
    }
    await user.click(submit);
    expect(evidenceMutation.mutate).toHaveBeenCalledWith(expect.objectContaining({ source_id: VOC_ID }), expect.anything());
  });
  it('keeps manual note submission on the existing generic evidence command', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddEvidenceModal canSubmit
          findingId="10000000-0000-0000-0000-000000000001"
          managedSystemId="30000000-0000-0000-0000-000000000003"
          open
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await user.type(screen.getByTestId('evidence-quote-input'), '수동 관찰 메모');
    await user.click(screen.getByTestId('add-evidence-submit'));
    expect(evidenceMutation.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        source_type: 'note',
        source_id: null,
        quote_or_summary: '수동 관찰 메모',
      }),
      expect.any(Object),
    );
  });

  it.each([
    { outcome: 'success', expected: '근거가 추가되었습니다.' },
    { outcome: 'error', expected: '일시적 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' },
  ] as const)('notifies the host on $outcome', async ({ outcome, expected }) => {
    const seam = {
      canLink: vi.fn(() => true),
      Link: ({ to, children, ...rest }: HostLinkProps) => (
        <a href={to} {...rest}>
          {children}
        </a>
      ),
      notifyError: vi.fn(),
      notifySuccess: vi.fn(),
    };
    evidenceMutation.mutate.mockImplementationOnce((_values, options) => {
      if (outcome === 'success') {
        evidenceMutation.onSuccess();
        options.onSuccess();
      } else {
        evidenceMutation.onError(
          new ApiError(500, { code: 'internal.unexpected', message: 'server failed' }),
        );
      }
    });
    const user = userEvent.setup();
    render(
      <HostSeamProvider value={seam}>
        <QueryClientProvider client={new QueryClient()}>
          <AddEvidenceModal canSubmit
            findingId="10000000-0000-0000-0000-000000000001"
            managedSystemId="30000000-0000-0000-0000-000000000003"
            open
            onClose={vi.fn()}
          />
        </QueryClientProvider>
      </HostSeamProvider>,
    );

    await user.type(screen.getByTestId('evidence-quote-input'), '수동 관찰 메모');
    await user.click(screen.getByTestId('add-evidence-submit'));

    if (outcome === 'success') {
      expect(seam.notifySuccess).toHaveBeenCalledWith(expected);
    } else {
      expect(seam.notifyError).toHaveBeenCalledWith(expected);
    }
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
