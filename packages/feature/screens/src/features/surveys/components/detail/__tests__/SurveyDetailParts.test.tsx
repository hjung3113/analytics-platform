// useSurveyDetailParts under a test host seam (#764 l): loading / not-found / blocked / full, and the close-survey confirmation.

import {
  DENIED_ID,
  S1,
  S1_ID,
  STALE_ID,
  installSurveysFetch,
} from '../../../__tests__/surveys-seam-fixtures';
import { type HostSeam, HostSeamProvider } from '../../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSurveyDetailParts } from '../SurveyDetailParts';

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

function mount(surveyId: string, onClose = vi.fn()) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <HostSeamProvider value={seam}>
        <Parts surveyId={surveyId} onClose={onClose} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
  return onClose;
}

beforeEach(installSurveysFetch);
afterEach(cleanup);

describe('useSurveyDetailParts', () => {
  it('shows the loading skeleton first, then the full detail with the display id and title', async () => {
    mount(S1_ID);
    expect(screen.getByTestId('view')).toHaveTextContent('loading');
    expect(screen.getByLabelText('설문 상세 불러오는 중')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('full'));
    expect(screen.getByTestId('title')).toHaveTextContent('SRV-1 · 온보딩 설문');
    expect(screen.getByText('질문이 없습니다.')).toBeInTheDocument();
  });

  it('renders not-found with a way back to the list', async () => {
    const onClose = mount(STALE_ID);
    await waitFor(() => expect(screen.getByTestId('view')).toHaveTextContent('not-found'));
    fireEvent.click(screen.getByRole('button', { name: '설문 목록으로' }));
    expect(onClose).toHaveBeenCalledTimes(1);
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

  function mountSummary(status: 'draft' | 'open' | 'closed', identityProtected: boolean, responseState?: 'none' | 'below_threshold' | 'visible') {
    installSurveysFetch();
    const baseFetch = globalThis.fetch, resultsCalls: string[] = [];
    const jsonRes = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === `/surveys/${S1_ID}`) return jsonRes({ ...S1, status, responses_identity_protected: identityProtected });
      if (path === `/surveys/${S1_ID}/results`) { resultsCalls.push(path); return jsonRes({ survey_id: S1_ID, status: status === 'closed' ? 'closed' : 'open', identity_protected: identityProtected, response_state: responseState ?? 'none', anonymity_threshold: 5, questions: [], next_actions: [] }); }
      return baseFetch(input, init);
    }) as typeof globalThis.fetch;
    mount(S1_ID);
    return resultsCalls;
  }
  const readSummaryCopy = () => screen.getByRole('heading', { name: '결과 요약' }).closest('section')?.querySelector('p')?.textContent ?? '';
  it.each(['open', 'closed'] as const)('keeps protected %s surveys with few responses indistinguishable from none and hides counts', async (status) => {
    mountSummary(status, true, 'none');
    await waitFor(() => expect(readSummaryCopy()).toMatch(/익명 보호 기준 이상/));
    const noneCopy = readSummaryCopy();
    expect(noneCopy).not.toMatch(/\d/);
    cleanup();
    mountSummary(status, true, 'below_threshold');
    await waitFor(() => expect(readSummaryCopy()).toBe(noneCopy));
  });
  it('distinguishes collected responses from none on an unprotected survey and matches draft state', async () => {
    mountSummary('open', false, 'visible');
    await waitFor(() => expect(readSummaryCopy()).toMatch(/응답이 수집되었습니다/));
    cleanup();
    mountSummary('open', false, 'none');
    await waitFor(() => expect(readSummaryCopy()).toMatch(/아직 수집된 응답이 없습니다/));
    cleanup();
    const draftCalls = mountSummary('draft', true);
    await waitFor(() => expect(readSummaryCopy()).toMatch(/설문을 시작하면/));
    expect(draftCalls).toHaveLength(0);
  });
});
