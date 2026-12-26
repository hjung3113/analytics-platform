// #4694 — reading order of the reporter's own VOC: the newest staff answer and the reply field stand above the body.
// The order is decided once per opening; a refetch must not move what the reporter is typing in.
import type { ConversationEntry, VocDetailEnvelope } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TipTap takes no text in jsdom: a textarea stands in for the editor.
vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  const textOf = (doc: import('@ap/ui').TipTapDoc | null | undefined): string => {
    const [paragraph] = (doc?.content ?? []) as { content?: { text?: string }[] }[];
    return paragraph?.content?.[0]?.text ?? '';
  };
  return {
    ...actual,
    RichEditor: ({ value, onChange }: import('@ap/ui').RichEditorProps) => (
      <textarea
        aria-label="reply"
        value={textOf(value as import('@ap/ui').TipTapDoc | null)}
        onChange={(event) =>
          onChange?.({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: event.target.value }] }],
          } as import('@ap/ui').TipTapDoc)
        }
      />
    ),
  };
});

import { ReporterVocDetail } from '../ReporterVocDetail';
import { makeReporterReplyReceipt } from '../../detail/__tests__/_fixtures';

const VOC_ID = '11111111-1111-4111-8111-111111111111';
const ME = '44444444-4444-4444-8444-444444444444';
const OPERATOR = '55555555-5555-4555-8555-555555555555';
const MS = '33333333-3333-4333-8333-333333333333';

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
/** Entry `n`: a larger number is a newer entry. */
const entry = (n: number, kind: ConversationEntry['kind']): ConversationEntry => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  kind,
  actor_id: kind === 'reporter_reply' ? ME : OPERATOR,
  body_rich_content: doc(`글 ${n}`),
  created_at: `2026-07-22T00:${String(n).padStart(2, '0')}:00.000Z`,
  visibility: kind === 'reporter_reply' ? 'reporter' : 'public',
  attachments: [],
});
const answer = (n: number) => entry(n, 'public_update');
const statusChange = (n: number): ConversationEntry => ({
  ...entry(n, 'public_update'),
  body_rich_content: null,
  skip_public_update: true,
  skip_reason: '상태만 변경했습니다',
  reporter_facing_status_before: 'received',
  reporter_facing_status_after: 'reviewing',
});
const reply = (n: number) => entry(n, 'reporter_reply');

let timeline: ConversationEntry[];
let hasMore: boolean;
let status: VocDetailEnvelope['reporter_facing_status'];
let conversationReads: string[];
let client: QueryClient;

const envelope = () => ({
  id: VOC_ID,
  display_id: 'VOC-0042',
  title: '로그인이 안 됩니다',
  primary_managed_system_id: MS,
  analytics_area_id: null,
  reporter_id: ME,
  owner_user_id: null,
  owner_team_id: null,
  severity: 'medium',
  reporter_facing_status: status,
  triage_state: 'triaged',
  source_context: 'direct_use',
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-22T00:00:00.000Z',
  similar_count: 0,
  description_rich_content: doc('본문 글'),
  next_actions: [],
  next_reporter_states: { allowed: [], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null, trails: [] },
  conversation_timeline: timeline,
  conversation_page: { has_more: hasMore },
  permission_decisions: {},
  attachments: [],
  attachment_count: 0,
});

const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  timeline = [];
  hasMore = false;
  status = 'reviewing';
  conversationReads = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === '/me')
        return json({
          actor: { id: ME, external_id: 'x', email: 'me@x.test', display_name: '김제출', role_level: 'user' },
          workspace_id: MS,
        });
      if (path === `/vocs/${VOC_ID}`) return json(envelope());
      if (path.startsWith(`/vocs/${VOC_ID}/conversation`)) {
        conversationReads.push(path);
        return json({ items: timeline, page: hasMore ? { cursor: 'p2', has_more: true } : { has_more: false } });
      }
      if (path === `/vocs/${VOC_ID}/reporter-replies` && init?.method === 'POST') {
        const posted = reply(50);
        timeline = [posted, ...timeline];
        return json(
          makeReporterReplyReceipt(envelope() as unknown as VocDetailEnvelope, {
            id: posted.id,
            actor_id: posted.actor_id,
            body_rich_content: posted.body_rich_content,
            created_at: posted.created_at,
          }),
          201,
        );
      }
      if (path === '/actors?workspace=current') return json({ actors: [] });
      return json({ code: 'internal.unexpected', message: 'not mocked' }, 500);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function open() {
  render(
    <QueryClientProvider client={client}>
      <ReporterVocDetail vocId={VOC_ID} variant="embedded" actions={<button type="button">동작</button>} />
    </QueryClientProvider>,
  );
  return screen.findByTestId('reporter-voc-detail');
}

/** The landmarks of the detail in document order. */
function sections(detail: HTMLElement): string[] {
  const nodes = detail.querySelectorAll('h2, h3, textarea');
  return [...nodes].map((node) => (node instanceof HTMLTextAreaElement ? 'reply' : (node.textContent ?? '')));
}
const shown = () => screen.queryAllByText(/^글 \d+$/).map((node) => Number(node.textContent?.slice(2)));
const refetch = () => act(() => client.invalidateQueries({ queryKey: ['voc', VOC_ID] }));

const ANSWER_FIRST = ['로그인이 안 됩니다', '대화', 'reply', '본문', '연결된 실행'];
const BODY_FIRST = ['로그인이 안 됩니다', '본문', '대화', 'reply', '연결된 실행'];

describe('<ReporterVocDetail> reading order', () => {
  it('puts the conversation and the reply field above the body once staff answered, starting at the newest answer', async () => {
    timeline = [reply(5), answer(4), reply(3), answer(2)];
    const detail = await open();
    expect(sections(detail)).toEqual(ANSWER_FIRST);
    expect(shown()).toEqual([4, 5]);
  });

  it('keeps body, conversation, reply field and newest first while only the reporter wrote', async () => {
    timeline = [reply(5), reply(4)];
    const detail = await open();
    expect(sections(detail)).toEqual(BODY_FIRST);
    expect(shown()).toEqual([5, 4]);
  });

  it('does not read further pages to look for an answer', async () => {
    timeline = [reply(5)];
    hasMore = true;
    const detail = await open();
    await waitFor(() => expect(conversationReads).toHaveLength(1));
    expect(sections(detail)).toEqual(BODY_FIRST);
    expect(conversationReads).toEqual([`/vocs/${VOC_ID}/conversation`]);
  });

  it('keeps field, text, focus and order when the first answer arrives by a refetch; the next opening has the new order', async () => {
    timeline = [reply(3)];
    const detail = await open();
    const field = screen.getByRole('textbox', { name: 'reply' });
    field.focus();
    fireEvent.change(field, { target: { value: '쓰던 글' } });

    timeline = [answer(4), reply(3)];
    await refetch();
    await screen.findByText('글 4');
    expect(screen.getByRole('textbox', { name: 'reply' })).toBe(field);
    expect(field).toHaveValue('쓰던 글');
    expect(field).toHaveFocus();
    expect(shown()).toEqual([4, 3]);
    expect(sections(detail)).toEqual(BODY_FIRST);

    cleanup();
    expect(sections(await open())).toEqual(ANSWER_FIRST);
    expect(shown()).toEqual([4]);
  });

  it('adds a newer answer at the end and keeps the entries the reader was looking at', async () => {
    timeline = [reply(5), answer(4)];
    await open();
    const field = screen.getByRole('textbox', { name: 'reply' });
    fireEvent.change(field, { target: { value: '쓰던 글' } });
    timeline = [answer(6), reply(5), answer(4)];
    await refetch();
    await waitFor(() => expect(shown()).toEqual([4, 5, 6]));
    expect(screen.getByRole('textbox', { name: 'reply' })).toBe(field);
    expect(field).toHaveValue('쓰던 글');
  });

  it('shows a posted reply at the end, next to the reply field', async () => {
    timeline = [answer(4)];
    await open();
    fireEvent.change(screen.getByRole('textbox', { name: 'reply' }), { target: { value: '답글' } });
    fireEvent.click(screen.getByRole('button', { name: '답글 보내기' }));
    await waitFor(() => expect(shown()).toEqual([4, 50]));
  });

  // C3: status-only changes (skip_public_update: true) are history, not staff answers.
  it('keeps body first when only a status change without text exists, while keeping it in the conversation', async () => {
    timeline = [statusChange(4), reply(3)];
    const detail = await open();
    expect(sections(detail)).toEqual(BODY_FIRST);
    expect(shown()).toEqual([3]);
    const conversation = within(detail).getByRole('heading', { name: '대화' }).parentElement as HTMLElement;
    expect(within(conversation).getByText('검토 중')).toBeInTheDocument();
  });

  it('starts at the real staff answer when a newer status change without text follows it', async () => {
    timeline = [statusChange(5), answer(4), reply(3)];
    const detail = await open();
    expect(sections(detail)).toEqual(ANSWER_FIRST);
    expect(shown()).toEqual([4]);
    expect(screen.getByRole('button', { name: '이전 항목 더보기' })).toBeInTheDocument();
  });
});

describe('<ReporterVocDetail> header', () => {
  it.each([
    ['reviewing', '검토 중', ['접수됨', '검토 중', '담당자 배정됨', '처리 중', '해결 준비 중', '해결됨', '종료됨']],
    ['reopened', '다시 처리 중', ['접수됨', '다시 처리 중', '담당자 배정됨', '처리 중', '해결 준비 중', '해결됨', '종료됨']],
  ] as const)('says the %s status once, as the badge at its stage, on the line of the ID and the actions', async (value, label, stages) => {
    status = value;
    const detail = await open();
    const list = within(detail).getByRole('list', { name: '진행 단계' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(stages);
    const current = within(list).getByRole('listitem', { current: 'step' });
    expect(current).toHaveTextContent(label);
    expect(current.querySelector('.rounded-full')).not.toBeNull();
    expect(within(detail).getAllByText(label)).toHaveLength(1);

    const line = list.parentElement?.parentElement;
    expect(line).toContainElement(within(detail).getByText('VOC-0042'));
    expect(line).toContainElement(within(detail).getByRole('button', { name: '동작' }));
  });

  it('has no tab row: the heading 대화 is followed by the entries', async () => {
    timeline = [answer(4)];
    const detail = await open();
    expect(within(detail).queryByRole('tab')).toBeNull();
    const heading = within(detail).getByRole('heading', { name: '대화' });
    expect(heading.nextElementSibling).toContainElement(screen.getByText('글 4'));
  });
});
