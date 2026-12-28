// #4988: the empty reply field follows the conversation tab the person chooses. Real timeline, composers and mutations;
// only the editor (TipTap takes no text in jsdom), the panel controller and the sections around the conversation are stand-ins.
import type { TipTapDoc } from '@ap/ui';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const panel = vi.hoisted(() => ({ canTriage: true, scroll: { current: null } }));
vi.mock('../useVocDetailPanelController', () => ({
  useVocDetailPanelController: () => ({
    scrollRef: panel.scroll,
    ...makeEmptyActorDirectory(),
    ownerTeamName: null,
    analyticsAreasById: new Map(),
    canTriage: panel.canTriage,
    canCreateFinding: false,
    canRequestTask: false,
    pendingReviewCount: 0,
    showsSimilarVocSection: false,
    isReporterArm: false,
    noFollowUpScope: 'scope',
  }),
}));
vi.mock('../IdentitySection', () => ({
  IdentitySection: () => null,
  IdentityMetadataStrip: () => null,
}));
vi.mock('../DescriptionSection', () => ({ DescriptionSection: () => null }));
vi.mock('../TriageBlock', () => ({ TriageBlock: () => null }));
vi.mock('../NoFollowUpSection', () => ({ NoFollowUpSection: () => null }));
vi.mock('../LinkedExecutionSection', () => ({ LinkedExecutionSection: () => null }));
vi.mock('../LinkedEntityTrailSection', () => ({
  LinkedEntityTrailSection: () => null,
  hasVisibleFollowUp: () => false,
}));
vi.mock('../NextActionFooter', () => ({ NextActionFooter: () => null }));
vi.mock('../PublicUpdateReviewModal', () => ({ PublicUpdateReviewModal: () => null }));
vi.mock('../../../../cross-system/create-finding/CreateFindingModal', () => ({
  CreateFindingModal: () => null,
}));
vi.mock('../../../hooks/useVocConversation', () => ({ useVocConversation: vi.fn() }));
vi.mock('../../../../../lib/api/attachments', () => ({ uploadAttachment: vi.fn() }));
vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn(), custom: vi.fn(), dismiss: vi.fn() },
}));
vi.mock('@ap/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ap/ui')>()),
  RichEditor: ({
    surface,
    value,
    onChange,
  }: {
    surface: string;
    value?: TipTapDoc | null;
    onChange?: (doc: TipTapDoc) => void;
  }) => (
    <textarea
      data-testid={`editor-${surface}`}
      value={value ? textOf(value) : ''}
      onChange={(event) =>
        onChange?.({
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              ...(event.target.value ? { content: [{ type: 'text', text: event.target.value }] } : {}),
            },
          ],
        } as TipTapDoc)
      }
    />
  ),
}));

import { uploadAttachment } from '../../../../../lib/api/attachments';
import { ApiError } from '../../../../../lib/api/types';
import { jsonResponse } from '../../../../../test/json-response';
import { makeQueryWrapper } from '../../../../../test/query-wrapper';
import { useVocConversation } from '../../../hooks/useVocConversation';
import { VocDetailBody } from '../VocDetailBody';
import type { DetailCloseGuard } from '../useDetailCloseGuard';
import {
  DETAIL_ENVELOPE,
  ME_RESPONSE,
  OTHER_ACTOR_ID,
  makeConversationQuery,
  makeEmptyActorDirectory,
  makeInternalCommentReceipt,
  makePublicUpdateReceipt,
  makeReporterReplyReceipt,
} from './_fixtures';

function textOf(doc: TipTapDoc): string {
  const paragraph = doc.content?.[0] as { content?: { text?: string }[] } | undefined;
  return paragraph?.content?.[0]?.text ?? '';
}

/** The signed-in actor is staff and this VOC's reporter, so all three surfaces show. */
const OWN_VOC = DETAIL_ENVELOPE;
const OTHERS_VOC = { ...DETAIL_ENVELOPE, reporter_id: OTHER_ACTOR_ID };
const NEXT_VOC = { ...OTHERS_VOC, id: '00000000-0000-4000-8000-000000000012', display_id: 'VOC-0002' };

const PUBLIC = '담당자 답변';
const REPLY = '신고자 답글';
const INTERNAL = '내부 코멘트';

type Voc = typeof DETAIL_ENVELOPE;
const guard = {
  setComposerDirty: () => {},
  setDiscardHandler: () => {},
  dirtyConfirmOpen: false,
  confirmClose: () => {},
  cancelClose: () => {},
} as unknown as DetailCloseGuard;

function body(voc: Voc, key: string, me = ME_RESPONSE) {
  return (
    <VocDetailBody
      key={key}
      voc={voc}
      vocId={voc.id}
      me={me}
      closeGuard={guard}
      isReporterOnOwnVoc={false}
      canRenderAllowedTask
    />
  );
}
function mount(voc: Voc = OTHERS_VOC, me = ME_RESPONSE) {
  return render(body(voc, 'detail', me), { wrapper: makeQueryWrapper() });
}

const conversationTab = (name: '신고자 대화' | '내부') => screen.getByRole('tab', { name });
/** `TabsTrigger` chooses on mouse down (docs/traps.md). */
const chooseConversation = (name: '신고자 대화' | '내부') =>
  fireEvent.mouseDown(conversationTab(name), { button: 0 });
const composerTab = (name: string) =>
  within(screen.getByRole('tablist', { name: '작성 탭' })).getByRole('tab', { name });
const chooseComposer = (name: string) => fireEvent.click(composerTab(name));
const type = (surface: string, value: string) =>
  fireEvent.change(screen.getByTestId(`editor-${surface}`), { target: { value } });
const attach = (surface: string) =>
  fireEvent.change(screen.getByTestId(`${surface}-attachment-dropzone-input`), {
    target: { files: [new File(['x'], 'note.txt', { type: 'text/plain' })] },
  });

function expectComposer(name: string) {
  expect(composerTab(name)).toHaveAttribute('aria-selected', 'true');
}
function expectConversation(name: '신고자 대화' | '내부') {
  expect(conversationTab(name)).toHaveAttribute('aria-selected', 'true');
}

const originalFetch = globalThis.fetch;
/** Answers a POST when the test says so; reads settle at once. */
function holdPost(receipt: unknown) {
  let answer: () => void = () => {};
  const posted = vi.fn();
  globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'POST') return Promise.resolve(jsonResponse({}));
    posted();
    return new Promise<Response>((resolve) => {
      answer = () => resolve(jsonResponse(receipt, 201));
    });
  }) as typeof globalThis.fetch;
  return { posted, answer: () => act(async () => answer()) };
}

beforeEach(() => {
  panel.canTriage = true;
  vi.mocked(useVocConversation).mockReturnValue(makeConversationQuery());
  vi.mocked(uploadAttachment).mockReset();
  globalThis.fetch = vi.fn(async () => jsonResponse({})) as typeof globalThis.fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

describe('the empty reply field follows the chosen conversation tab', () => {
  it('goes to 내부 코멘트 with 내부, and back to 담당자 답변 with 신고자 대화', () => {
    mount();
    expectComposer(PUBLIC);
    chooseConversation('내부');
    expectConversation('내부');
    expectComposer(INTERNAL);
    expect(screen.getByTestId('internal-comment-composer')).toBeVisible();
    chooseConversation('신고자 대화');
    expectConversation('신고자 대화');
    expectComposer(PUBLIC);
  });

  it('goes to 신고자 답글 when 담당자 답변 is not offered', () => {
    mount(OWN_VOC, { ...ME_RESPONSE, actor: { ...ME_RESPONSE.actor, role_level: 'user' } });
    expect(screen.queryByRole('tab', { name: PUBLIC })).not.toBeInTheDocument();
    chooseConversation('내부');
    expectComposer(INTERNAL);
    chooseConversation('신고자 대화');
    expectComposer(REPLY);
  });

  it('leaves 신고자 답글 selected when 신고자 대화 is chosen', async () => {
    const post = holdPost(makeInternalCommentReceipt(OWN_VOC));
    mount(OWN_VOC);
    // Conversation on 내부 with the field on 신고자 답글, by a direct choice of the reply tab.
    chooseConversation('내부');
    chooseComposer(REPLY);
    chooseConversation('신고자 대화');
    expectComposer(REPLY);
    expect(post.posted).not.toHaveBeenCalled();
  });

  it('counts an arrow key as a choice and leaves focus on the conversation tab', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    mount();
    act(() => conversationTab('신고자 대화').focus());
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expectConversation('내부'));
    expectComposer(INTERNAL);
    expect(document.activeElement === conversationTab('내부')).toBe(true);
    await userEvent.keyboard('{ArrowLeft}');
    await waitFor(() => expectConversation('신고자 대화'));
    expectComposer(PUBLIC);
    expect(document.activeElement === conversationTab('신고자 대화')).toBe(true);
    expect(scrolled).not.toHaveBeenCalled();
    scrolled.mockRestore();
  });

  it('leaves focus on the conversation tab after a click', async () => {
    mount();
    await userEvent.click(conversationTab('내부'));
    expectComposer(INTERNAL);
    expect(document.activeElement === conversationTab('내부')).toBe(true);
  });
});

describe('the reply field stays while the surface shown holds something unsent', () => {
  it.each([
    { from: PUBLIC, surface: 'public-update', choose: '내부' as const },
    { from: REPLY, surface: 'reporter-reply', choose: '내부' as const },
    { from: INTERNAL, surface: 'internal-comment', choose: '신고자 대화' as const },
  ])('text on $from', ({ from, surface, choose }) => {
    mount(OWN_VOC);
    if (choose === '신고자 대화') chooseConversation('내부');
    chooseComposer(from);
    type(surface, '보내지 않은 글');
    chooseConversation(choose);
    expectConversation(choose);
    expectComposer(from);
    expect(screen.getByTestId(`editor-${surface}`)).toHaveValue('보내지 않은 글');
  });

  it.each([
    { from: PUBLIC, surface: 'public-update' },
    { from: REPLY, surface: 'reporter-reply' },
    { from: INTERNAL, surface: 'internal-comment' },
  ])('a file on $from: uploading, uploaded and failed', async ({ from, surface }) => {
    let settle: { ok: () => void; fail: () => void } = { ok: () => {}, fail: () => {} };
    vi.mocked(uploadAttachment).mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          settle = {
            ok: () =>
              resolve({ id: '00000000-0000-4000-8000-000000000071' } as Awaited<
                ReturnType<typeof uploadAttachment>
              >),
            fail: () =>
              reject(new ApiError(415, { code: 'attachment.unsupported_type', message: 'x' })),
          };
        }),
    );
    mount(OWN_VOC);
    // Alternate the conversation tab so every check is a new choice toward the other side.
    const away = from === INTERNAL ? ('신고자 대화' as const) : ('내부' as const);
    const home = from === INTERNAL ? ('내부' as const) : ('신고자 대화' as const);
    if (from === INTERNAL) chooseConversation('내부');
    chooseComposer(from);
    const row = () => within(screen.getByTestId(`${surface}-attachment-dropzone`)).getByTestId('attachment-row');

    const staysWith = (state: string) => {
      expect(row()).toHaveAttribute('data-state', state);
      chooseConversation(away);
      expectConversation(away);
      expectComposer(from);
      expect(row()).toHaveAttribute('data-state', state);
      chooseConversation(home);
    };

    attach(surface);
    staysWith('uploading');
    await act(async () => settle.ok());
    staysWith('uploaded');
    fireEvent.click(within(row()).getByRole('button', { name: '첨부 제거' }));
    attach(surface);
    await act(async () => settle.fail());
    staysWith('error');

    fireEvent.click(within(row()).getByRole('button', { name: '첨부 제거' }));
    chooseConversation(away);
    expectComposer(from === INTERNAL ? PUBLIC : INTERNAL);
  });

  it('a picked status', async () => {
    mount();
    fireEvent.click(screen.getByRole('combobox', { name: '다음 공개 상태 선택' }));
    fireEvent.click(await screen.findByRole('option', { name: '검토 중' }));
    chooseConversation('내부');
    expectConversation('내부');
    expectComposer(PUBLIC);
    expect(screen.getByRole('combobox', { name: '다음 공개 상태 선택' })).toHaveTextContent('검토 중');
  });

  it.each([
    { from: PUBLIC, surface: 'public-update', submit: '답변 공개', receipt: makePublicUpdateReceipt(OWN_VOC) },
    { from: REPLY, surface: 'reporter-reply', submit: '답글 보내기', receipt: makeReporterReplyReceipt(OWN_VOC) },
    { from: INTERNAL, surface: 'internal-comment', submit: '내부 코멘트 추가', receipt: makeInternalCommentReceipt(OWN_VOC) },
  ])('a send in flight on $from, also after its text was removed', async ({ from, surface, submit, receipt }) => {
    const post = holdPost(receipt);
    mount(OWN_VOC);
    if (from === INTERNAL) chooseConversation('내부');
    chooseComposer(from);
    type(surface, '보낸 글');
    fireEvent.click(screen.getByRole('button', { name: submit }));
    await waitFor(() => expect(post.posted).toHaveBeenCalledTimes(1));
    type(surface, '');
    chooseConversation(from === INTERNAL ? '신고자 대화' : '내부');
    expectComposer(from);
    await post.answer();
    await waitFor(() => expectConversation(from === INTERNAL ? '내부' : '신고자 대화'));
    expectComposer(from);
    // Nothing is held after the answer: the next choice moves the field again.
    chooseConversation(from === INTERNAL ? '신고자 대화' : '내부');
    expectComposer(from === INTERNAL ? PUBLIC : INTERNAL);
  });

  it('moves past a draft on a hidden surface and keeps that draft', () => {
    mount();
    type('public-update', '답변 초안');
    chooseComposer(INTERNAL);
    chooseConversation('내부');
    chooseConversation('신고자 대화');
    expectComposer(PUBLIC);
    expect(screen.getByTestId('editor-public-update')).toHaveValue('답변 초안');
  });
});

describe('only the chosen conversation tab moves the field', () => {
  it('leaves the conversation tab where it is when a reply tab is chosen', () => {
    mount();
    chooseComposer(INTERNAL);
    expectComposer(INTERNAL);
    expectConversation('신고자 대화');
  });

  it('keeps 신고자 답글 after the reporter among the staff sends a reply', async () => {
    const post = holdPost(makeReporterReplyReceipt(OWN_VOC));
    mount(OWN_VOC);
    chooseConversation('내부');
    chooseComposer(REPLY);
    type('reporter-reply', '답글');
    fireEvent.click(screen.getByRole('button', { name: '답글 보내기' }));
    await waitFor(() => expect(post.posted).toHaveBeenCalledTimes(1));
    await post.answer();
    await waitFor(() => expectConversation('신고자 대화'));
    expect(screen.getByTestId('editor-reporter-reply')).toHaveValue('');
    expectComposer(REPLY);
  });

  it('keeps the surface chosen while a comment was being sent when its answer moves the conversation', async () => {
    const post = holdPost(makeInternalCommentReceipt(OTHERS_VOC));
    mount();
    chooseComposer(INTERNAL);
    type('internal-comment', '메모');
    fireEvent.click(screen.getByRole('button', { name: '내부 코멘트 추가' }));
    await waitFor(() => expect(post.posted).toHaveBeenCalledTimes(1));
    chooseComposer(PUBLIC);
    await post.answer();
    await waitFor(() => expectConversation('내부'));
    expectComposer(PUBLIC);
  });

  it('does not count the fallback at the end of triage access as a choice', () => {
    const { rerender } = mount(OWN_VOC);
    chooseConversation('내부');
    chooseComposer(REPLY);
    panel.canTriage = false;
    rerender(body(OWN_VOC, 'detail'));
    expect(screen.queryByRole('tab', { name: '내부' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: INTERNAL })).not.toBeInTheDocument();
    expectConversation('신고자 대화');
    expectComposer(REPLY);
  });

  it.each([
    ['a new body, as the panel mounts it', 'next'],
    ['the same body', 'detail'],
  ])('starts the next VOC on its first surface and does not repeat the old choice (%s)', (_name, key) => {
    const { rerender } = mount();
    chooseConversation('내부');
    expectComposer(INTERNAL);
    rerender(body(NEXT_VOC, key));
    expectComposer(PUBLIC);
    chooseComposer(INTERNAL);
    expectComposer(INTERNAL);
  });
});

describe('a send holds the field until its outcome is known or its draft is discarded', () => {
  const SURFACES = [
    { from: PUBLIC, surface: 'public-update', submit: '답변 공개', receipt: makePublicUpdateReceipt(OWN_VOC) },
    { from: REPLY, surface: 'reporter-reply', submit: '답글 보내기', receipt: makeReporterReplyReceipt(OWN_VOC) },
    { from: INTERNAL, surface: 'internal-comment', submit: '내부 코멘트 추가', receipt: makeInternalCommentReceipt(OWN_VOC) },
  ];
  type Surface = (typeof SURFACES)[number];
  const sides = (from: string) =>
    from === INTERNAL
      ? ({ home: '내부', away: '신고자 대화', moved: PUBLIC } as const)
      : ({ home: '신고자 대화', away: '내부', moved: INTERNAL } as const);

  /** Every POST waits; the test settles each one by its order. */
  function holdPosts() {
    const posts: { answer: (body: unknown, status: number) => void; lose: () => void }[] = [];
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return Promise.resolve(jsonResponse({}));
      return new Promise<Response>((resolve, reject) => {
        posts.push({
          answer: (answerBody, status) => resolve(jsonResponse(answerBody, status)),
          lose: () => reject(new TypeError('Failed to fetch')),
        });
      });
    }) as typeof globalThis.fetch;
    return posts;
  }

  function open({ from }: Surface) {
    mount(OWN_VOC);
    if (from === INTERNAL) chooseConversation('내부');
    chooseComposer(from);
  }
  /** Sends `text` as the post number `nth`, then empties the editor while the post is open. */
  async function sendAndClear({ surface, submit }: Surface, posts: unknown[], nth: number, text = '보낸 글') {
    type(surface, text);
    await waitFor(() => expect(screen.getByRole('button', { name: submit })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: submit }));
    await waitFor(() => expect(posts).toHaveLength(nth));
    type(surface, '');
  }
  /** Settles a post and waits until the composer has processed it: `다시` can be sent again. */
  async function settle({ surface, submit }: Surface, run: () => void) {
    await act(async () => run());
    type(surface, '다시');
    await waitFor(() => expect(screen.getByRole('button', { name: submit })).toBeEnabled());
    type(surface, '');
  }
  function chooseAway({ from }: Surface) {
    chooseConversation(sides(from).home);
    chooseConversation(sides(from).away);
    expectConversation(sides(from).away);
  }

  let discardDrafts: (() => void) | null = null;
  const originalRegister = guard.setDiscardHandler;
  beforeEach(() => {
    guard.setDiscardHandler = (handler) => {
      discardDrafts = handler;
    };
  });
  afterEach(() => {
    guard.setDiscardHandler = originalRegister;
    discardDrafts = null;
  });
  const discard = () => act(() => discardDrafts?.());

  it.each(SURFACES)('stays on $from after a lost answer until a retry is answered', async (row) => {
    const posts = holdPosts();
    open(row);
    await sendAndClear(row, posts, 1);
    await settle(row, () => posts[0]?.lose());
    chooseAway(row);
    expectComposer(row.from);

    // Being told to slow down says nothing about the first send.
    await sendAndClear(row, posts, 2);
    await settle(row, () => posts[1]?.answer({ code: 'rate_limit.exceeded', message: 'x' }, 429));
    chooseAway(row);
    expectComposer(row.from);

    await sendAndClear(row, posts, 3);
    await settle(row, () => posts[2]?.answer(row.receipt, 201));
    chooseAway(row);
    expectComposer(sides(row.from).moved);
  });

  it.each(SURFACES)('stays on $from when the retry of a lost send is refused, until it is discarded', async (row) => {
    const posts = holdPosts();
    open(row);
    await sendAndClear(row, posts, 1);
    await settle(row, () => posts[0]?.lose());
    // The system was archived in between: the refusal does not say whether the first send was saved.
    await sendAndClear(row, posts, 2);
    await settle(row, () => posts[1]?.answer({ code: 'conflict.parent_archived', message: 'x' }, 409));
    chooseAway(row);
    expectComposer(row.from);

    discard();
    chooseAway(row);
    expectComposer(sides(row.from).moved);
  });

  it.each(SURFACES)('sends one request for two presses in one turn on $from, and can send again after every end', async (row) => {
    const posts = holdPosts();
    open(row);
    const pressTwice = async (nth: number) => {
      type(row.surface, `글 ${nth}`);
      await waitFor(() => expect(screen.getByRole('button', { name: row.submit })).toBeEnabled());
      const button = screen.getByRole('button', { name: row.submit });
      await act(async () => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      await waitFor(() => expect(posts.length).toBeGreaterThanOrEqual(nth));
      expect(posts).toHaveLength(nth);
    };
    await pressTwice(1);
    await settle(row, () => posts[0]?.answer({ code: 'validation.failed', message: 'x' }, 422));
    await pressTwice(2);
    await settle(row, () => posts[1]?.answer(row.receipt, 201));
    await pressTwice(3);
    discard();
    await settle(row, () => posts[2]?.lose());
    await pressTwice(4);
  });

  it.each(SURFACES)('leaves an empty $from after a definite refusal', async (row) => {
    const posts = holdPosts();
    open(row);
    await sendAndClear(row, posts, 1);
    await settle(row, () => posts[0]?.answer({ code: 'validation.failed', message: 'x' }, 422));
    chooseAway(row);
    expectComposer(sides(row.from).moved);
  });

  it.each(SURFACES)('leaves $from once its draft is discarded, though the send is open', async (row) => {
    const posts = holdPosts();
    open(row);
    await sendAndClear(row, posts, 1);
    discard();
    chooseAway(row);
    expectComposer(sides(row.from).moved);

    // The discarded send losing its answer later holds nothing either.
    chooseComposer(row.from);
    await settle(row, () => posts[0]?.lose());
    chooseAway(row);
    expectComposer(sides(row.from).moved);
  });

  it.each(SURFACES)('stays on $from for a send started after the discard', async (row) => {
    const posts = holdPosts();
    open(row);
    await sendAndClear(row, posts, 1);
    discard();
    await settle(row, () => posts[0]?.lose());
    await sendAndClear(row, posts, 2, '새로 쓴 글');
    chooseAway(row);
    expectComposer(row.from);
  });
});
