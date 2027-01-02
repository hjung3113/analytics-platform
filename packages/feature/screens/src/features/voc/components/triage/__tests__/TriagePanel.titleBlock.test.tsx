import { registerNoticeHost } from '../../../../../test/notice-host';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/registry-reads')>()),
  fetchAnalyticsAreas: vi.fn(async () => ({ items: [], total: 0 })),
}));

vi.mock('../../../../../lib/cross-system/useVocDetail', () => ({ useVocDetail: vi.fn() }));

beforeAll(registerNoticeHost);

import { useVocDetail } from '../../../../../lib/cross-system/useVocDetail';
import type { VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import { TriagePanel } from '../TriagePanel';
import { makeQueryWrapper } from '../../../../../test/query-wrapper';

const TRIAGE_VOC: VocListItem = {
  id: 'voc-title-block-test',
  display_id: 'VOC-TB1',
  title: 'Looker 모델 변경 후 알림이 오지 않음',
  reporter_facing_status: 'received',
  severity: null,
  owner_user_id: null,
  owner_team_id: null,
  analytics_area_id: null,
  primary_managed_system_id: '00000000-0000-0000-0000-000000000099',
  reporter_id: '00000000-0000-0000-0000-000000000010',
  triage_state: 'untriaged',
  source_context: 'direct_use',
  created_at: '2026-05-01T00:00:00.000Z',
  updated_at: '2026-05-01T00:00:00.000Z',
  similar_count: 0,
  review_postponed_at: null,
  attachment_count: 0,
};

const DESCRIPTION = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: '구독 알림 발송이 멈췄습니다.' }] },
  ],
};

function detailEnvelope(description: unknown): VocDetailEnvelope {
  return {
    ...TRIAGE_VOC,
    description_rich_content: description,
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null },
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachments: [],
  } as unknown as VocDetailEnvelope;
}

function renderPanel(voc = TRIAGE_VOC) {
  const Wrapper = makeQueryWrapper();
  return render(
    <Wrapper>
      <TriagePanel voc={voc} />
    </Wrapper>,
  );
}

function mockDetail(result: Record<string, unknown>) {
  vi.mocked(useVocDetail).mockReturnValue(result as never);
}

describe('TriagePanel text and decision', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockDetail({ data: detailEnvelope(DESCRIPTION), isLoading: false, isError: false });
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ actors: [] })),
    ) as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('keeps the text and the decision in two named regions, without section tabs', () => {
    renderPanel();
    const text = screen.getByRole('region', { name: 'VOC 내용' });
    const decision = screen.getByRole('region', { name: '분류 결정' });
    expect(within(text).getByRole('heading', { level: 2, name: TRIAGE_VOC.title })).toBeInTheDocument();
    expect(within(text).getByTestId('triage-description-region')).toBeInTheDocument();
    // #592: the recommendation section is named for the FO ADR-0034 surface, without the peer count.
    expect(within(text).getByRole('heading', { name: '유사 VOC 추천' })).toBeInTheDocument();
    expect(within(decision).getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      '심각도 결정', '담당자 배정 (선택)', '분석 영역 연결', '요약 · 변경 사항',
    ]);
    expect(screen.queryByRole('navigation', { name: '섹션 이동' })).toBeNull();
  });

  it('shows fetched description text and renders the title only once outside the description region', () => {
    renderPanel();
    expect(screen.getByText('구독 알림 발송이 멈췄습니다.')).toBeInTheDocument();
    expect(screen.getAllByText(TRIAGE_VOC.title)).toHaveLength(1);
    expect(screen.getByTestId('triage-description-region')).not.toHaveTextContent(TRIAGE_VOC.title);
  });

  it('shows muted empty-body copy for a structurally empty description', () => {
    mockDetail({
      data: detailEnvelope({ type: 'doc', content: [{ type: 'paragraph' }] }),
      isLoading: false,
      isError: false,
    });
    renderPanel();
    expect(screen.getByText('본문 없음')).toHaveClass('text-text-muted');
    expect(screen.getByTestId('triage-description-region')).not.toHaveTextContent(TRIAGE_VOC.title);
  });

  it('shows unavailable copy for a permission-limited summary envelope', () => {
    const summary: VocSummaryEnvelope = {
      id: TRIAGE_VOC.id,
      display_id: TRIAGE_VOC.display_id,
      primary_managed_system_id: TRIAGE_VOC.primary_managed_system_id,
      reporter_facing_status: TRIAGE_VOC.reporter_facing_status,
      created_at: TRIAGE_VOC.created_at,
      permission_decisions: {},
    };
    mockDetail({ data: summary, isLoading: false, isError: false });
    renderPanel();
    expect(
      screen.getByText('본문을 표시할 수 없습니다 — 이 VOC의 상세 내용을 볼 권한이 없습니다.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('triage-description-region')).not.toHaveTextContent(TRIAGE_VOC.title);
  });

  it('shows load-failure copy when the detail query errors', () => {
    mockDetail({ isError: true, isLoading: false, error: new Error('failed') });
    renderPanel();
    expect(screen.getByText('본문을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByTestId('triage-description-region')).not.toHaveTextContent(TRIAGE_VOC.title);
  });

  it('keeps cached description visible when a background detail refetch errors', () => {
    mockDetail({
      data: detailEnvelope(DESCRIPTION),
      isError: true,
      isLoading: false,
      error: new Error('refetch failed'),
    });
    renderPanel();
    expect(screen.getByText('구독 알림 발송이 멈췄습니다.')).toBeInTheDocument();
    expect(screen.queryByText('본문을 불러오지 못했습니다.')).not.toBeInTheDocument();
  });

  it('wires reporter status and the actual baseline into the live Summary', () => {
    renderPanel();

    const status = screen.getByTestId('summary-reporter-status');
    expect(status).toHaveTextContent('접수됨');
    expect(status).toHaveTextContent('확정해도 공개 상태는 바뀌지 않습니다.');
    expect(screen.getByTestId('summary-no-changes')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '낮음' }));

    expect(screen.getAllByTestId(/^summary-diff-row-/)).toHaveLength(1);
    expect(screen.getByTestId('summary-diff-row-Severity')).toHaveTextContent('낮음');
    expect(screen.queryByTestId('summary-no-changes')).not.toBeInTheDocument();
  });

  it('shows a muted loading line without rendering title text as body', () => {
    mockDetail({ isLoading: true, isError: false, data: undefined });
    renderPanel();
    expect(screen.getByText('불러오는 중…')).toHaveClass('text-text-muted');
    expect(screen.getByTestId('triage-description-region')).not.toHaveTextContent(TRIAGE_VOC.title);
  });

  it('resets scroll position to top when switching VOC while keeping staged draft across same-VOC updates', () => {
    const Wrapper = makeQueryWrapper();
    const { rerender } = render(<Wrapper><TriagePanel voc={TRIAGE_VOC} /></Wrapper>);
    const text = screen.getByRole('region', { name: 'VOC 내용' });
    const decision = screen.getByRole('region', { name: '분류 결정' });
    // Side by side each of the two scrolls; one under the other the box around both does.
    const boxes = [text, decision, text.parentElement as HTMLElement];
    for (const box of boxes) box.scrollTop = 360;
    fireEvent.click(screen.getByRole('button', { name: '낮음' }));
    rerender(<Wrapper><TriagePanel voc={{ ...TRIAGE_VOC, updated_at: '2026-05-02T00:00:00.000Z' }} /></Wrapper>);
    expect(boxes.map((box) => box.scrollTop)).toEqual([360, 360, 360]);
    expect(screen.getByTestId('summary-diff-row-Severity')).toHaveTextContent('낮음');
    rerender(<Wrapper><TriagePanel voc={{ ...TRIAGE_VOC, id: 'voc-title-block-next', display_id: 'VOC-TB2' }} /></Wrapper>);
    expect(boxes.map((box) => box.scrollTop)).toEqual([0, 0, 0]);
  });
});
