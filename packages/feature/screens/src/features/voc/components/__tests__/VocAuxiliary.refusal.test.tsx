import type { VocDetailEnvelope, VocListItem } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { retireRefusedAnswers } from '../../../../lib/query/refused-read';
import { act, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  type Doc = import('@ap/ui').TipTapDoc;
  return {
    ...actual,
    RichEditor: ({ surface }: { surface?: string; value?: Doc | null }) =>
      React.createElement('textarea', { 'data-testid': `editor-${surface ?? 'default'}` }),
  };
});

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { VocDetailPanel } from '../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';
import { vocRecommendationsQueryKey } from '../../hooks/useVocRecommendations';
import { PublicUpdateReviewModal } from '../detail/PublicUpdateReviewModal';
import { ClusterSectionReadOnly } from '../triage/ClusterSectionReadOnly';
import { TriagePanel } from '../triage/TriagePanel';

const VOC_ID = '11111111-1111-4111-8111-111111111111';
const CAND_VOC_ID = '22222222-2222-4222-8222-222222222222';
const MS_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';

const SESSION = {
  actor: { id: ACTOR_ID, external_id: 'u1', email: 'me@x.test', display_name: '김운영', role_level: 'admin' },
  workspace_id: MS_ID,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const HOST: HostSeam = {
  ...tanstackHost,
  useTitle: () => undefined,
  Link: ({ children }) => <a href="/">{children}</a>,
  useNavigate: () => () => undefined,
  useSearch: () => ({}),
  useHere: () => '/vocs',
};

const sampleVocItem: VocListItem = {
  id: VOC_ID,
  display_id: 'VOC-11',
  title: '테스트 VOC',
  primary_managed_system_id: MS_ID,
  analytics_area_id: null,
  reporter_id: ACTOR_ID,
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: 'received',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-22T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};

const sampleDetail = {
  ...sampleVocItem,
  description_rich_content: { type: 'doc', content: [] },
  similar: { items: [] },
  next_actions: [],
  next_reporter_states: { allowed: ['reviewing'], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null, trails: [] },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
  attachments: [],
} as unknown as VocDetailEnvelope;

let client: QueryClient;
let recommendationsAnswer: () => Response;
let reviewCandidatesAnswer: () => Response;
let ownerCandidatesAnswer: () => Response;

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <HostSeamProvider value={HOST}>{children}</HostSeamProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  retireRefusedAnswers(client);
  recommendationsAnswer = () =>
    json({
      available: true,
      items: [
        {
          voc_id: CAND_VOC_ID,
          display_id: 'VOC-22',
          title: '유사 추천 제목',
          score: 0.91,
          reporter_facing_status: 'received',
        },
      ],
    });
  reviewCandidatesAnswer = () =>
    json({
      items: [
        {
          id: 'cand-1',
          source_type: 'task',
          source_id: '55555555-5555-4555-8555-555555555555',
          summary: '이전 답변 후보',
          created_at: '2026-07-22T00:00:00.000Z',
        },
      ],
    });
  ownerCandidatesAnswer = () =>
    json({
      actors: [{ id: ACTOR_ID, display_name: '김담당', eligible: true }],
    });

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === '/me') return json(SESSION);
      if (path === '/actors?workspace=current') return json({ actors: [] });
      if (path.startsWith('/me/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
      if (path === `/vocs/${VOC_ID}/recommendations`) return recommendationsAnswer();
      if (path === `/vocs/${VOC_ID}/public-update-candidates`) return reviewCandidatesAnswer();
      if (path === `/vocs/${VOC_ID}/owner-candidates`) return ownerCandidatesAnswer();
      if (path.startsWith(`/vocs/${VOC_ID}/conversation`)) return json({ items: [], page: { has_more: false } });
      if (path === `/vocs/${VOC_ID}`) return json(sampleDetail);
      if (path === '/analytics-areas') return json({ items: [] });
      return json({ code: 'internal.unexpected', message: 'unhandled' }, 500);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  client.clear();
});

describe('VOC auxiliary queries withdraw cached data on 403/404 (#4845)', () => {
  it.each([403, 404] as const)('useVocRecommendations withdraws cached rows and count on %d', async (status) => {
    render(<ClusterSectionReadOnly vocId={VOC_ID} similarCount={0} />, { wrapper });
    await waitFor(() => {
      expect(screen.getByText('유사 추천 제목')).toBeInTheDocument();
      expect(screen.getByTestId('cluster-recommendation-list')).toBeInTheDocument();
    });

    recommendationsAnswer = () => json({ code: status === 403 ? 'permission.denied' : 'not_found.record', message: 'denied' }, status);
    await act(async () => {
      await client.refetchQueries({ queryKey: vocRecommendationsQueryKey(VOC_ID) });
    });

    await waitFor(() => {
      expect(screen.queryByText('유사 추천 제목')).not.toBeInTheDocument();
      expect(screen.queryByTestId('cluster-recommendation-list')).not.toBeInTheDocument();
    }, { timeout: 1000 });
    expect(client.getQueryData(vocRecommendationsQueryKey(VOC_ID))).toBeUndefined();
  });

  it.each([403, 404] as const)('T17: mounted VocDetailPanel withdraws visible review candidate count and modal rows on %d', async (status) => {
    render(<VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />, { wrapper });
    await waitFor(() => {
      expect(screen.getByTestId('public-update-review-button')).toHaveTextContent('1');
    });

    reviewCandidatesAnswer = () => json({ code: status === 403 ? 'permission.denied' : 'not_found.record', message: 'denied' }, status);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc-public-update-candidates', VOC_ID] });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('public-update-review-button')).not.toBeInTheDocument();
      expect(client.getQueryState(['voc-public-update-candidates', VOC_ID])?.status).toBe('error');
    }, { timeout: 1000 });
    expect(client.getQueryData(['voc-public-update-candidates', VOC_ID])).toBeUndefined();

    // Reopening modal shows no former candidate
    render(<PublicUpdateReviewModal voc={sampleDetail} open={true} onOpenChange={() => undefined} />, { wrapper });
    expect(screen.queryByText('이전 답변 후보')).not.toBeInTheDocument();
  });

  it.each([403, 404] as const)('T17: mounted TriagePanel owner picker withdraws cached owner names on %d', async (status) => {
    render(<TriagePanel voc={sampleVocItem} />, { wrapper });
    await waitFor(() => {
      expect(screen.getByText('김담당')).toBeInTheDocument();
    });

    ownerCandidatesAnswer = () => json({ code: status === 403 ? 'permission.denied' : 'not_found.record', message: 'denied' }, status);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['voc', VOC_ID, 'owner-candidates'] });
    });

    await waitFor(() => {
      expect(screen.queryByText('김담당')).not.toBeInTheDocument();
    }, { timeout: 1000 });
    expect(client.getQueryData(['voc', VOC_ID, 'owner-candidates'])).toBeUndefined();
  });
});
