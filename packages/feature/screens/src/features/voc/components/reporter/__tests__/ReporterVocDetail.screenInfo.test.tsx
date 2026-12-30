// #4694 — the reporter reads the screen the VOC was filed from below the body, in both reading orders; another reader's
// detail of the same VOC never shows it, even if the answer carried it.
import type { PublicVocView } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PublicVocDetail } from '../../public/PublicVocDetail';
import { ReporterVocDetail } from '../ReporterVocDetail';

const VOC_ID = '11111111-1111-4111-8111-111111111111';
const ME = '44444444-4444-4444-8444-444444444444';
const MS = '33333333-3333-4333-8333-333333333333';
const TRACE = 'client-sample-0001';
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

const ANSWER = {
  id: '00000000-0000-4000-8000-000000000004',
  kind: 'public_update',
  actor_id: '55555555-5555-4555-8555-555555555555',
  body_rich_content: doc('담당자 글'),
  created_at: '2026-07-22T00:04:00.000Z',
  visibility: 'public',
  attachments: [],
};
const SCREEN_CONTEXT = {
  screen: '검증 결과',
  items: [
    ...Array.from({ length: 8 }, (_, i) => ({ label: `조건 ${i}`, value: `값 ${i}` })),
    { label: '추적 번호', value: TRACE },
  ],
  path: '/logs/validation',
};
const shared = {
  id: VOC_ID,
  display_id: 'VOC-0042',
  title: '로그인이 안 됩니다',
  reporter_facing_status: 'reviewing',
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-22T00:00:00.000Z',
  description_rich_content: doc('본문 글'),
  attachments: [],
};

async function openOwn(over: Record<string, unknown>, answered = false) {
  const envelope = {
    ...shared,
    primary_managed_system_id: MS,
    reporter_id: ME,
    triage_state: 'triaged',
    source_context: 'direct_use',
    trace_id: TRACE,
    next_actions: [],
    next_reporter_states: { allowed: [], forbidden: {} },
    linked_execution: { findingRef: null, taskRef: null, trails: [] },
    conversation_timeline: answered ? [ANSWER] : [],
    conversation_page: { has_more: false },
    permission_decisions: {},
    attachment_count: 0,
    ...over,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === '/me')
      return json({
        actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김제출', role_level: 'user' },
        workspace_id: MS,
      });
    if (path === `/vocs/${VOC_ID}`) return json(envelope);
    if (path.startsWith(`/vocs/${VOC_ID}/conversation`))
      return json({ items: envelope.conversation_timeline, page: { has_more: false } });
    if (path === '/actors?workspace=current') return json({ actors: [] });
    return json({ code: 'internal.unexpected', message: 'not mocked' }, 500);
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ReporterVocDetail vocId={VOC_ID} variant="embedded" />
    </QueryClientProvider>,
  );
  const detail = await screen.findByTestId('reporter-voc-detail');
  return [...detail.querySelectorAll('h3')].map((node) => node.textContent);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('<ReporterVocDetail> screen info', () => {
  it.each([
    ['before an answer', false, ['본문', '화면 정보', '대화', '연결된 실행']],
    ['after an answer', true, ['대화', '본문', '화면 정보', '연결된 실행']],
  ])('follows the body %s, with the Trace ID visible', async (_name, answered, order) => {
    expect(await openOwn({ screen_context: SCREEN_CONTEXT }, answered)).toEqual(order);
    expect(screen.getByText('검증 결과')).toBeInTheDocument();
    expect(screen.getByText(TRACE)).toBeInTheDocument();
    expect(screen.queryByText('값 7')).toBeNull();
    expect(screen.getByRole('link', { name: '화면 열기' })).toHaveAttribute('href', '/logs/validation');
  });

  it.each([
    ['null', { screen_context: null }],
    ['missing', {}],
    ['empty', { screen_context: { screen: null, items: [], path: null } }],
  ])('leaves the detail as before when it is %s', async (_name, over) => {
    expect(await openOwn(over)).toEqual(['본문', '대화', '연결된 실행']);
    // The body and the conversation: nothing empty takes a gap between them.
    expect(screen.getByRole('heading', { name: '본문' }).closest('section')?.parentElement?.childElementCount).toBe(2);
  });
});

it.each([['before an answer', []], ['after an answer', [ANSWER]]])(
  '<PublicVocDetail> shows nothing of it and does not mention it (%s)',
  (_name, entries) => {
    const leaked = {
      ...shared,
      managed_system: { id: MS, name: '플랫폼' },
      mine: false,
      entries,
      trace_id: TRACE,
      screen_context: SCREEN_CONTEXT,
    } as unknown as PublicVocView;
    render(<PublicVocDetail voc={leaked} />);
    const detail = screen.getByTestId('public-voc-detail');
    expect(detail).toHaveTextContent('본문 글');
    expect(detail).not.toHaveTextContent(/화면|검증 결과|조건|client-sample/);
    expect(screen.queryByRole('link')).toBeNull();
  },
);
