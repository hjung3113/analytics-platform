import type { VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TipTap does not run in jsdom: a textarea holds the text of the document the composer controls.
vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  type Doc = import('@ap/ui').TipTapDoc;
  const textOf = (doc: Doc | null | undefined) =>
    (doc as { content?: { content?: { text?: string }[] }[] } | null | undefined)?.content?.[0]?.content?.[0]?.text ?? '';
  return {
    ...actual,
    RichEditor: ({ surface, value, onChange }: { surface: string; value?: Doc | null; onChange?: (doc: Doc) => void }) =>
      React.createElement('textarea', {
        'data-testid': `editor-${surface}`,
        value: textOf(value),
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }],
          } as Doc),
      }),
  };
});

import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { VocDetailPanel } from '../../../../test/host-adapters/features/voc/components/detail/VocDetailPanel';
import { tanstackHost } from '../../../../test/host-adapters/lib/host/tanstack-host';
import { VocReadingPane } from '../public/VocReadingPane';
import { ReporterVocDetail } from '../reporter/ReporterVocDetail';
import { TriagePanel } from '../triage/TriagePanel';

const VOC_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_VOC_ID = '22222222-2222-4222-8222-222222222222';
const ME = '44444444-4444-4444-8444-444444444444';
const MS = '33333333-3333-4333-8333-333333333333';
const TITLE = '로그인이 안 됩니다';
const OTHER_TITLE = '다른 VOC 제목입니다';
const BODY_TEXT = '기존 본문 내용';
const LOAD_ERROR = '데이터를 불러오지 못했습니다.';
const REREAD_ERROR = '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.';

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

const makeEnvelope = (id: string, title: string, body = BODY_TEXT): VocDetailEnvelope =>
  ({
    id,
    display_id: id === VOC_ID ? 'VOC-0042' : 'VOC-9999',
    title,
    reporter_facing_status: 'reviewing',
    created_at: '2026-07-20T00:00:00.000Z',
    updated_at: '2026-07-22T00:00:00.000Z',
    description_rich_content: doc(body),
    attachments: [],
    primary_managed_system_id: MS,
    analytics_area_id: null,
    reporter_id: ME,
    owner_user_id: null,
    owner_team_id: null,
    severity: 'medium',
    triage_state: 'triaged',
    source_context: 'direct_use',
    similar_count: 0,
    similar: { items: [] },
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachment_count: 0,
  }) as unknown as VocDetailEnvelope;

const makeSummary = (id: string): VocSummaryEnvelope => ({
  id,
  display_id: id === VOC_ID ? 'VOC-0042' : 'VOC-9999',
  primary_managed_system_id: MS,
  reporter_facing_status: 'received',
  created_at: '2026-07-20T00:00:00.000Z',
  permission_decisions: {
    _self: {
      state: 'request_access',
      requestable_permission: {
        permission: 'voc.read',
        managed_system_id: MS,
        reason_required: false,
      },
    },
  },
});

const makePublicView = (id: string, title: string, mine: boolean) => ({
  id,
  display_id: id === VOC_ID ? 'VOC-0042' : 'VOC-9999',
  title,
  reporter_facing_status: 'reviewing',
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-22T00:00:00.000Z',
  description_rich_content: doc(BODY_TEXT),
  attachments: [],
  managed_system: { id: MS, name: '플랫폼' },
  mine,
  entries: [],
});

const VOC_LIST_ITEM: VocListItem = {
  id: VOC_ID,
  display_id: 'VOC-0042',
  title: TITLE,
  primary_managed_system_id: MS,
  analytics_area_id: null,
  reporter_id: ME,
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: 'reviewing',
  triage_state: 'untriaged',
  review_postponed_at: null,
  source_context: 'direct_use',
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-22T00:00:00.000Z',
  similar_count: 0,
  attachment_count: 0,
};

const SESSION = {
  actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김제출', role_level: 'admin' },
  workspace_id: MS,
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

const SLOW = { timeout: 5000 };

let client: QueryClient;
let detailAnswer: () => Response;
let publicAnswer: () => Response;

beforeEach(() => {
  detailAnswer = () => json(makeEnvelope(VOC_ID, TITLE));
  publicAnswer = () => json(makePublicView(VOC_ID, TITLE, false));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1 } } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === '/me') return json(SESSION);
      if (path === `/vocs/${VOC_ID}`) return detailAnswer();
      if (path === `/vocs/public/${VOC_ID}`) return publicAnswer();
      if (path.startsWith('/me/permissions/check')) return json({ state: 'approved', decision: { allow: true } });
      if (path.startsWith(`/vocs/${VOC_ID}/conversation`)) return json({ items: [], page: { has_more: false } });
      if (path.startsWith(`/vocs/${VOC_ID}/owner-candidates`)) return json({ actors: [] });
      if (path.startsWith(`/vocs/${VOC_ID}/recommendations`)) return json({ available: false, reason: 'provider_disabled', items: [] });
      if (path.startsWith('/analytics-areas')) return json({ items: [] });
      if (path === '/actors?workspace=current') return json({ actors: [] });
      return json({ code: 'internal.unexpected', message: `unmocked ${path}` }, 500);
    }),
  );
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

function mount(element: React.ReactElement) {
  return render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={HOST}>{element}</HostSeamProvider>
    </QueryClientProvider>,
  );
}

async function refetchKey(queryKey: readonly unknown[]) {
  await act(async () => {
    await client.refetchQueries({ queryKey, exact: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

const rereadNotice = () =>
  screen.queryAllByRole('alert').find((alert) => alert.textContent?.includes(REREAD_ERROR));

describe('unreadable or mismatched-id VOC detail answers', () => {
  it('reporter detail keeps content and typed reply and shows the re-read notice when GET /vocs/:id returns 200 {}', async () => {
    mount(<ReporterVocDetail vocId={VOC_ID} />);
    const replyField = await screen.findByTestId<HTMLTextAreaElement>('editor-reporter-reply');
    expect(document.body.textContent).toContain(TITLE);
    expect(document.body.textContent).toContain(BODY_TEXT);

    fireEvent.change(replyField, { target: { value: '작성 중인 답글입니다' } });
    expect(replyField).toHaveValue('작성 중인 답글입니다');

    detailAnswer = () => json({});
    await refetchKey(['voc', VOC_ID]);

    expect(document.body.textContent).toContain(TITLE);
    expect(screen.getByTestId('editor-reporter-reply')).toHaveValue('작성 중인 답글입니다');
    await waitFor(() => expect(rereadNotice()).toBeTruthy(), SLOW);
  });

  it('503 control: reporter detail keeps content and typed reply and shows the re-read notice', async () => {
    mount(<ReporterVocDetail vocId={VOC_ID} />);
    const replyField = await screen.findByTestId<HTMLTextAreaElement>('editor-reporter-reply');
    fireEvent.change(replyField, { target: { value: '작성 중인 답글입니다' } });

    detailAnswer = () => json({ code: 'internal.unexpected', message: 'service unavailable' }, 503);
    await refetchKey(['voc', VOC_ID]);

    expect(document.body.textContent).toContain(TITLE);
    expect(screen.getByTestId('editor-reporter-reply')).toHaveValue('작성 중인 답글입니다');
    await waitFor(() => expect(rereadNotice()).toBeTruthy(), SLOW);
  });

  it('operator detail panel keeps content and typed public answer and shows the re-read notice when GET /vocs/:id returns 200 {}', async () => {
    mount(<VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />);
    const publicUpdateField = await screen.findByTestId<HTMLTextAreaElement>('editor-public-update');
    fireEvent.change(publicUpdateField, { target: { value: '작성 중인 공개 업데이트' } });
    expect(document.body.textContent).toContain(TITLE);

    detailAnswer = () => json({});
    await refetchKey(['voc', VOC_ID]);

    expect(document.body.textContent).toContain(TITLE);
    expect(screen.getByTestId('editor-public-update')).toHaveValue('작성 중인 공개 업데이트');
    await waitFor(() => expect(rereadNotice()).toBeTruthy(), SLOW);
  });

  it('triage panel keeps description when GET /vocs/:id re-read returns 200 {}', async () => {
    mount(<TriagePanel voc={VOC_LIST_ITEM} />);
    await waitFor(() => expect(screen.getByTestId('triage-description-region').textContent).toContain(BODY_TEXT));

    detailAnswer = () => json({});
    await refetchKey(['voc', VOC_ID]);

    expect(screen.getByTestId('triage-description-region').textContent).toContain(BODY_TEXT);
  });

  it('GET /vocs/:id rejects another VOC id on initial read and shows load failure with retry', async () => {
    detailAnswer = () => json(makeEnvelope(OTHER_VOC_ID, OTHER_TITLE, '다른 VOC 본문'));
    mount(<ReporterVocDetail vocId={VOC_ID} />);

    expect(await screen.findByText(LOAD_ERROR, {}, SLOW)).toBeTruthy();
    expect(document.body.textContent).not.toContain(OTHER_TITLE);
    expect(document.body.textContent).not.toContain('VOC를 찾을 수 없습니다');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
  });

  it('GET /vocs/:id rejects another VOC id on re-read, keeping typed reply and showing the re-read notice', async () => {
    mount(<ReporterVocDetail vocId={VOC_ID} />);
    const replyField = await screen.findByTestId<HTMLTextAreaElement>('editor-reporter-reply');
    fireEvent.change(replyField, { target: { value: '작성 중인 답글입니다' } });

    detailAnswer = () => json(makeEnvelope(OTHER_VOC_ID, OTHER_TITLE, '다른 VOC 본문'));
    await refetchKey(['voc', VOC_ID]);

    expect(document.body.textContent).toContain(TITLE);
    expect(document.body.textContent).not.toContain(OTHER_TITLE);
    expect(screen.getByTestId('editor-reporter-reply')).toHaveValue('작성 중인 답글입니다');
    await waitFor(() => expect(rereadNotice()).toBeTruthy(), SLOW);
  });

  it('GET /vocs/public/:id rejects another VOC id on initial read and shows load failure with retry', async () => {
    publicAnswer = () => json(makePublicView(OTHER_VOC_ID, OTHER_TITLE, false));
    mount(<VocReadingPane vocId={VOC_ID} />);

    expect(await screen.findByText(LOAD_ERROR, {}, SLOW)).toBeTruthy();
    expect(document.body.textContent).not.toContain(OTHER_TITLE);
    expect(document.body.textContent).not.toContain('VOC를 찾을 수 없습니다');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeEnabled();
  });

  it('GET /vocs/public/:id rejects another VOC id on re-read, keeping content and showing the re-read notice', async () => {
    mount(<VocReadingPane vocId={VOC_ID} />);
    await waitFor(() => expect(document.body.textContent).toContain(TITLE));

    publicAnswer = () => json(makePublicView(OTHER_VOC_ID, OTHER_TITLE, false));
    await refetchKey(['voc-public', VOC_ID]);

    expect(document.body.textContent).toContain(TITLE);
    expect(document.body.textContent).not.toContain(OTHER_TITLE);
    await waitFor(() => expect(rereadNotice()).toBeTruthy(), SLOW);
  });

  it('first read unreadable (200 {}) on reporter detail shows load failure with retry and recovers on retry', async () => {
    detailAnswer = () => json({});
    mount(<ReporterVocDetail vocId={VOC_ID} />);

    expect(await screen.findByText(LOAD_ERROR, {}, SLOW)).toBeTruthy();
    expect(document.body.textContent).not.toContain('VOC를 찾을 수 없습니다');
    const retryBtn = screen.getByRole('button', { name: '다시 시도' });
    expect(retryBtn).toBeEnabled();

    detailAnswer = () => json(makeEnvelope(VOC_ID, TITLE));
    fireEvent.click(retryBtn);
    expect(await screen.findByTestId('editor-reporter-reply', {}, SLOW)).toBeTruthy();
    expect(document.body.textContent).toContain(TITLE);
  });

  it('first read unreadable (200 {}) on operator panel shows load failure, not not-found or permission denied', async () => {
    detailAnswer = () => json({});
    mount(<VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />);

    expect(await screen.findByText(LOAD_ERROR, {}, SLOW)).toBeTruthy();
    expect(document.body.textContent).not.toContain('VOC를 찾을 수 없습니다');
    expect(document.body.textContent).not.toContain('접근할 수 없습니다');
  });

  it('first read unreadable (200 {}) on triage panel shows body load failure, not permission blocked', async () => {
    detailAnswer = () => json({});
    mount(<TriagePanel voc={VOC_LIST_ITEM} />);

    await waitFor(
      () => expect(screen.getByTestId('triage-description-region').textContent).toContain('본문을 불러오지 못했습니다.'),
      SLOW,
    );
    expect(screen.getByTestId('triage-description-region').textContent).not.toContain('권한이 없습니다');
  });

  it('first read unreadable (200 {}) on public reading pane shows load failure with retry', async () => {
    publicAnswer = () => json({});
    mount(<VocReadingPane vocId={VOC_ID} />);

    expect(await screen.findByText(LOAD_ERROR, {}, SLOW)).toBeTruthy();
    expect(document.body.textContent).not.toContain('VOC를 찾을 수 없습니다');
    expect(within(screen.getByRole('alert')).getByRole('button', { name: '다시 시도' })).toBeEnabled();
  });

  it('valid summary answer still shows the summary permission view on operator detail panel', async () => {
    detailAnswer = () => json(makeSummary(VOC_ID));
    mount(<VocDetailPanel vocId={VOC_ID} onClose={() => undefined} />);

    await waitFor(() => expect(document.body.textContent).toContain('VOC-0042'), SLOW);
    expect(document.body.textContent).not.toContain(LOAD_ERROR);
    expect(document.body.textContent).not.toContain('VOC를 찾을 수 없습니다');
  });

  it('reporter detail keeps content and typed reply when a full re-read omits title', async () => {
    mount(<ReporterVocDetail vocId={VOC_ID} />);
    const replyField = await screen.findByTestId<HTMLTextAreaElement>('editor-reporter-reply');
    fireEvent.change(replyField, { target: { value: '제목 누락 재조회 중 작성 중인 답글' } });

    const { title: _omitted, ...withoutTitle } = makeEnvelope(VOC_ID, TITLE);
    detailAnswer = () => json(withoutTitle);
    await refetchKey(['voc', VOC_ID]);

    expect(document.body.textContent).toContain(TITLE);
    expect(document.body.textContent).toContain(BODY_TEXT);
    expect(screen.getByTestId('editor-reporter-reply')).toHaveValue('제목 누락 재조회 중 작성 중인 답글');
    expect(document.body.textContent).not.toContain('VOC를 찾을 수 없습니다');
    await waitFor(() => expect(rereadNotice()).toBeTruthy(), SLOW);
  });
});
