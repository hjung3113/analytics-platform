// useSurveyDetailParts under a test host seam (#764 l): loading / not-found / blocked / full, and the close-survey confirmation.

import {
  DENIED_ID,
  S1,
  S1_ID,
  S2,
  STALE_ID,
  installSurveysFetch,
} from '../../../__tests__/surveys-seam-fixtures';
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSurveyDetailParts } from '../SurveyDetailParts';
import { useSurveyResultsController } from '../../../hooks/useSurveyResultsController';
import { surveyKeys } from '../../../hooks/useSurveys';

const seam: HostSeam = {
  canLink: () => true,
  Link: ({ to, children }) => <a href={to}>{children}</a>,
  notifyError: () => {},
  notifySuccess: () => {},
  useNavigate: () => () => {},
  useSearch: () => ({}),
  useTitle: () => {},
};

function Parts({ surveyId, onClose }: { surveyId: string; onClose: () => void }) {
  const parts = useSurveyDetailParts({ surveyId, onClose });
  return (
    <div>
      <span data-testid="view">{parts.view.kind}</span>
      <div data-testid="title">{parts.title}</div>
      <div data-testid="actions">{parts.headerActions}</div>
      <div data-testid="body">{parts.body}</div>
    </div>
  );
}

function mount(surveyId: string, onClose = vi.fn(), seamOverrides: Partial<HostSeam> = {}) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <HostSeamProvider value={{ ...seam, ...seamOverrides }}>
        <Parts surveyId={surveyId} onClose={onClose} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  return onClose;
}

beforeEach(installSurveysFetch);
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

describe('useSurveyDetailParts', () => {
  it('says that a survey first opened offline could not be read, not that it does not exist (#4801)', async () => {
    onlineManager.setOnline(false);
    mount(S1_ID);
    expect(screen.getByTestId('view')).toHaveTextContent('error');
    expect(screen.getByText('데이터를 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('설문을 찾을 수 없습니다.')).toBeNull();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('full'));
  });
  it('shows the loading skeleton first, then the full detail with the display id and title', async () => {
    mount(S1_ID);
    expect(screen.getByTestId('view')).toHaveTextContent('loading');
    expect(screen.getByLabelText('설문 상세 불러오는 중')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('full'));
    expect(screen.getByTestId('title')).toHaveTextContent('SRV-1 · 온보딩 설문');
    expect(screen.getByText('질문이 없습니다.')).toBeInTheDocument();
  });

  it.each([
    ['open', 'none', '아직 응답이 없습니다.'],
    ['closed', 'none', '응답 없이 종료된 설문입니다.'],
    ['open', 'below_threshold', '응답이 더 모이면 결과를 볼 수 있습니다.'],
    ['closed', 'below_threshold', '응답 수가 공개 기준에 미치지 않아 결과가 숨겨져 있습니다.'],
    ['open', 'visible', '지금까지 모인 응답의 결과를 볼 수 있습니다.'],
    ['closed', 'visible', '수집이 끝난 설문의 결과를 볼 수 있습니다.'],
    ['open', undefined, '결과 공개 상태를 확인할 수 없습니다.'],
    ['closed', 'future_state', '결과 공개 상태를 확인할 수 없습니다.'],
  ])('shows %s drawer copy for availability %s', async (status, result_availability, copy) => {
    const fetch = globalThis.fetch;
    const detailFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input), 'http://localhost').pathname === `/surveys/${S1_ID}`) {
        return new Response(JSON.stringify({ ...S1, status, result_availability }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return fetch(input, init);
    });
    globalThis.fetch = detailFetch;
    mount(S1_ID);
    expect(await screen.findByText(copy)).toBeInTheDocument();
    expect(detailFetch.mock.calls.map(([input]) => String(input)).join(' ')).not.toContain(
      `/surveys/${S1_ID}/results`,
    );
  });

  it('shows the draft collection notice instead of availability unknown when a draft omits result_availability', async () => {
    const fetch = globalThis.fetch;
    const detailFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(String(input), 'http://localhost').pathname === `/surveys/${S1_ID}`) {
        return new Response(JSON.stringify({ ...S1, status: 'draft', outcome_task_link: null }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return fetch(input, init);
    });
    globalThis.fetch = detailFetch;
    mount(S1_ID);
    expect(
      await screen.findByText('응답이 수집되면 요약과 패턴이 여기에 표시됩니다.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('결과 공개 상태를 확인할 수 없습니다.')).not.toBeInTheDocument();
    expect(detailFetch.mock.calls.map(([input]) => String(input)).join(' ')).not.toContain(
      `/surveys/${S1_ID}/results`,
    );
  });

  it('renders not-found with a way back to the list', async () => {
    const onClose = mount(STALE_ID);
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('not-found'));
    fireEvent.click(screen.getByRole('button', { name: '설문 목록으로' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([[403, 'permission.denied'], [404, 'not_found.record']])(
    'hides cached availability on remount after a Results %i until detail recovers',
    async (status, code) => {
      function Results() {
        useSurveyResultsController(S1_ID);
        return null;
      }
      const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
      const show = (child: React.ReactNode) => render(
        <QueryClientProvider client={queryClient}>
          <HostSeamProvider value={seam}>{child}</HostSeamProvider>
        </QueryClientProvider>,
      );
      const parts = <Parts surveyId={S1_ID} onClose={vi.fn()} />;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      let finishEarlierRead!: (response: Response) => void;
      const earlierRead = new Promise<Response>((resolve) => { finishEarlierRead = resolve; });
      let finishRecheck!: (response: Response) => void;
      const recheck = new Promise<Response>((resolve) => { finishRecheck = resolve; });
      const detail = vi.fn()
        .mockImplementationOnce(async () => json({ ...S1, result_availability: 'visible' }))
        .mockImplementationOnce(() => earlierRead)
        .mockImplementation(() => recheck);
      const fetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input, init) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === `/surveys/${S1_ID}`) return detail();
        if (path === `/surveys/${S1_ID}/results`) return json({ code }, status);
        return fetch(input, init);
      });

      const visible = '지금까지 모인 응답의 결과를 볼 수 있습니다.';
      const firstDrawer = show(parts);
      expect(await screen.findByText(visible)).toBeInTheDocument();
      firstDrawer.unmount();
      await queryClient.invalidateQueries({ queryKey: surveyKeys.detail(S1_ID), refetchType: 'none' });
      const results = show(<Results />);
      expect(detail).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(queryClient.getQueryData(surveyKeys.resultsReadDenial(S1_ID)))
        .toMatchObject({ blocked: status === 403, at: expect.any(Number) }));
      const errorUpdatedAt = queryClient.getQueryState(surveyKeys.results(S1_ID))?.errorUpdatedAt ?? 0;
      await waitFor(() => expect(Date.now()).toBeGreaterThan(errorUpdatedAt));
      await act(async () => {
        finishEarlierRead(json({ ...S1, result_availability: 'visible' }));
      });
      await waitFor(() => expect(queryClient.getQueryState(surveyKeys.detail(S1_ID))?.fetchStatus)
        .toBe('idle'));
      results.unmount();

      await queryClient.invalidateQueries({ queryKey: surveyKeys.detail(S1_ID), refetchType: 'none' });
      show(parts);
      expect(detail).toHaveBeenCalledTimes(3);
      expect(screen.getByTestId('title')).toHaveTextContent('SRV-1 · 온보딩 설문');
      expect(screen.getByText('결과 공개 상태를 확인할 수 없습니다.')).toBeInTheDocument();
      expect(screen.queryByText(visible)).not.toBeInTheDocument();

      await waitFor(() => expect(Date.now()).toBeGreaterThan(errorUpdatedAt));
      finishRecheck(json({ ...S1, result_availability: 'visible' }));
      expect(await screen.findByText(visible)).toBeInTheDocument();
    },
  );

  it('rejects detail for a different Survey ID', async () => {
    const fetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) => {
      if (new URL(String(input), 'http://localhost').pathname === `/surveys/${S1_ID}`) {
        return new Response(JSON.stringify({ ...S2, result_availability: 'visible' }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return fetch(input, init);
    });
    mount(S1_ID);
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('error'));
    expect(screen.queryByText(S2.title)).not.toBeInTheDocument();
  });

  it('renders the blocked state for a permission denial', async () => {
    mount(DENIED_ID);
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('blocked'));
    expect(screen.getByText('이 설문을 볼 권한이 없습니다.')).toBeInTheDocument();
  });

  it('keeps the close-survey action behind its confirmation', async () => {
    mount(S1_ID);
    const close = await screen.findByRole('button', { name: '설문 종료' });
    expect(screen.queryByTestId('survey-close-confirmation')).toBeNull();
    fireEvent.click(close);
    expect(await screen.findByTestId('survey-close-confirmation')).toBeInTheDocument();
  });

  it('offers an explicit respondent link copy action for open surveys using host absoluteHref (#4037 7-04)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const notifySuccess = vi.fn();
    const notifyError = vi.fn();
    const absoluteHref = vi.fn((to: string) => `https://platform.example/app${to}`);
    try {
      mount(S1_ID, vi.fn(), { absoluteHref, notifySuccess, notifyError });
      const copyButton = await screen.findByRole('button', { name: '응답 링크 복사' });
      fireEvent.click(copyButton);
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(
          `https://platform.example/app/surveys/${S1_ID}/respond`,
        ),
      );
      expect(notifySuccess).toHaveBeenCalledWith('응답 링크가 복사되었습니다.');
      expect(notifyError).not.toHaveBeenCalled();
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
      if (originalSecureContext) {
        Object.defineProperty(window, 'isSecureContext', originalSecureContext);
      }
    }
  });

  it.each(['draft', 'closed'] as const)(
    'hides respondent link copy for %s surveys (#4037 7-04)',
    async (status) => {
      const fetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (new URL(String(input), 'http://localhost').pathname === `/surveys/${S1_ID}`) {
          return new Response(
            JSON.stringify({
              ...S1,
              status,
              ...(status === 'draft' ? { outcome_task_link: null } : {}),
            }),
            {
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        return fetch(input, init);
      });
      mount(S1_ID, vi.fn(), {
        absoluteHref: (to) => `https://platform.example${to}`,
      });
      await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('full'));
      expect(screen.queryByRole('button', { name: '응답 링크 복사' })).toBeNull();
    },
  );
});
