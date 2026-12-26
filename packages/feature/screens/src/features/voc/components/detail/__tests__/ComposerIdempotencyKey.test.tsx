/// <reference types="@testing-library/jest-dom" />
// Red-first tests for #4858: one idempotency key per draft content across all
// three VOC conversation composers, plus unchanged-only conflict lock and
// conversation refresh on conflict.idempotency_key_reuse.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock('@ap/ui', async (importActual) => {
  const actual = await importActual<typeof import('@ap/ui')>();
  return {
    ...actual,
    RichEditor: ({
      value,
      onChange,
      ariaLabel,
    }: {
      value?: import('@ap/ui').TipTapDoc | null;
      onChange?: (doc: import('@ap/ui').TipTapDoc | null) => void;
      ariaLabel?: string;
    }) => {
      const text =
        (value?.content?.[0] as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]
          ?.text ?? '';
      return React.createElement('textarea', {
        'aria-label': ariaLabel ?? 'editor',
        value: text,
        onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
          const next = e.target.value;
          onChange?.(
            next.length === 0
              ? null
              : {
                  type: 'doc',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: next }] }],
                },
          );
        },
      });
    },
  };
});

import { REPORTER_STATUS_LABELS } from '../../../../../lib/copy/reporter-status-labels';
import type { MeResponse } from '../../../../../lib/api/me';
import type { VocDetailEnvelope } from '@ap/feature-shared';
import { jsonResponse } from '../../../../../test/json-response';
import { InternalCommentComposer } from '../InternalCommentComposer';
import { PublicUpdateComposer } from '../PublicUpdateComposer';
import { ReporterReplyComposer } from '../ReporterReplyComposer';

const REPORTER_ID = '00000000-0000-4000-8000-000000000001';
const ADMIN_ID = '00000000-0000-4000-8000-000000000002';

const BASE_VOC: VocDetailEnvelope = {
  id: '00000000-0000-4000-8000-000000000010',
  display_id: 'VOC-4858',
  title: 'Resend once VOC',
  primary_managed_system_id: '00000000-0000-4000-8000-000000000020',
  analytics_area_id: null,
  reporter_id: REPORTER_ID,
  owner_user_id: ADMIN_ID,
  owner_team_id: null,
  severity: 'high',
  reporter_facing_status: 'received',
  triage_state: 'triaged',
  source_context: 'direct_use',
  created_at: '2026-05-01T00:00:00.000Z',
  updated_at: '2026-05-01T00:00:00.000Z',
  similar_count: 0,
  description_rich_content: { type: 'doc', content: [] },
  next_actions: [],
  next_reporter_states: { allowed: ['reviewing'], forbidden: {} },
  linked_execution: { findingRef: null, taskRef: null },
  conversation_timeline: [],
  conversation_page: { has_more: false },
  permission_decisions: {},
  attachments: [],
  attachment_count: 0,
} as unknown as VocDetailEnvelope;

const ME_ADMIN: MeResponse = {
  actor: {
    id: ADMIN_ID,
    external_id: 'admin-1',
    email: 'admin@platform.local',
    display_name: '관리자',
    role_level: 'admin',
  },
  workspace_id: '00000000-0000-4000-8000-000000000099',
};

function readHeader(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers;
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const record = headers as Record<string, string>;
  const match = Object.keys(record).find((k) => k.toLowerCase() === name.toLowerCase());
  return match ? record[match] : undefined;
}

type SurfaceSpec = {
  name: string;
  submitLabel: RegExp;
  hasPreview: boolean;
  successPayload: () => Record<string, unknown>;
  renderComposer: (props?: { voc?: VocDetailEnvelope; discardGeneration?: number }) => React.ReactElement;
};

const SURFACES: readonly SurfaceSpec[] = [
  {
    name: 'PublicUpdateComposer',
    submitLabel: /답변 공개/,
    hasPreview: true,
    successPayload: () => ({
      public_update: {
        id: '00000000-0000-4000-8000-000000000031',
        voc_id: BASE_VOC.id,
        body_rich_content: { type: 'doc', content: [] },
        reporter_facing_status_before: 'received',
        reporter_facing_status_after: 'received',
        skip_public_update: false,
        skip_reason: null,
        created_at: '2026-05-02T00:00:00.000Z',
      },
      voc: BASE_VOC,
    }),
    renderComposer: (props) => (
      <PublicUpdateComposer
        voc={props?.voc ?? BASE_VOC}
        me={ME_ADMIN}
        discardGeneration={props?.discardGeneration ?? 0}
      />
    ),
  },
  {
    name: 'ReporterReplyComposer',
    submitLabel: /답글 보내기/,
    hasPreview: true,
    successPayload: () => ({
      reporter_reply: {
        id: '00000000-0000-4000-8000-000000000032',
        voc_id: BASE_VOC.id,
        actor_id: REPORTER_ID,
        body_rich_content: { type: 'doc', content: [] },
        created_at: '2026-05-02T00:00:00.000Z',
      },
      voc: BASE_VOC,
    }),
    renderComposer: (props) => (
      <ReporterReplyComposer
        voc={props?.voc ?? BASE_VOC}
        me={ME_ADMIN}
        discardGeneration={props?.discardGeneration ?? 0}
      />
    ),
  },
  {
    name: 'InternalCommentComposer',
    submitLabel: /내부 코멘트 추가/,
    hasPreview: false,
    successPayload: () => ({
      internal_comment: {
        id: '00000000-0000-4000-8000-000000000033',
        voc_id: BASE_VOC.id,
        actor_id: ADMIN_ID,
        body_rich_content: { type: 'doc', content: [] },
        created_at: '2026-05-02T00:00:00.000Z',
      },
      voc: BASE_VOC,
    }),
    renderComposer: (props) => (
      <InternalCommentComposer
        voc={props?.voc ?? BASE_VOC}
        me={ME_ADMIN}
        discardGeneration={props?.discardGeneration ?? 0}
      />
    ),
  },
];

function createClientWrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, Wrapper };
}

describe.each(SURFACES)('$name idempotency key per draft content (#4858)', (surface) => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('reuses the same key after a lost response, mints a new key on edit, and recovers the first key when changed back', async () => {
    const keys: string[] = [];
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const key = readHeader(init, 'Idempotency-Key');
      if (key) keys.push(key);
      throw new TypeError('Failed to fetch');
    }) as typeof globalThis.fetch;

    const { Wrapper } = createClientWrapper();
    render(surface.renderComposer(), { wrapper: Wrapper });

    const editor = screen.getByRole('textbox');
    const submitBtn = () => screen.getByRole('button', { name: surface.submitLabel });

    // 1. Send draft A -> lost response
    fireEvent.change(editor, { target: { value: 'Draft A' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(1));

    // 2. Resend draft A -> same key
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);

    // 3. Edit to draft B -> new key
    fireEvent.change(editor, { target: { value: 'Draft B' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[2]).not.toBe(keys[0]);

    // 4. Edit back to draft A -> first key again
    fireEvent.change(editor, { target: { value: 'Draft A' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(4));
    expect(keys[3]).toBe(keys[0]);
  });

  it('mints a new key for the same text after success and after confirmed discard', async () => {
    const keys: string[] = [];
    let failNext = false;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const key = readHeader(init, 'Idempotency-Key');
      if (key) keys.push(key);
      if (failNext) throw new TypeError('Failed to fetch');
      return jsonResponse(surface.successPayload(), 201);
    }) as typeof globalThis.fetch;

    const { Wrapper } = createClientWrapper();
    const view = render(surface.renderComposer({ discardGeneration: 0 }), { wrapper: Wrapper });

    const editor = screen.getByRole('textbox');
    const submitBtn = () => screen.getByRole('button', { name: surface.submitLabel });

    // 1. First send succeeds -> key ends
    fireEvent.change(editor, { target: { value: 'Same text' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(1));
    await waitFor(() => expect((editor as HTMLTextAreaElement).value).toBe(''));

    // 2. Type same text again -> new key (fails so key stays open until discard)
    failNext = true;
    fireEvent.change(editor, { target: { value: 'Same text' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).not.toBe(keys[0]);

    // 3. Confirmed discard (discardGeneration increments) -> key ends
    view.rerender(surface.renderComposer({ discardGeneration: 1 }));
    fireEvent.change(editor, { target: { value: 'Same text' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('on conflict.idempotency_key_reuse locks only unchanged content, refreshes conversation, and unlocks on edit', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        { code: 'conflict.idempotency_key_reuse', message: 'Idempotency-Key reused' },
        409,
      ),
    ) as typeof globalThis.fetch;

    const { qc, Wrapper } = createClientWrapper();
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');

    render(surface.renderComposer(), { wrapper: Wrapper });

    const editor = screen.getByRole('textbox');
    const submitBtn = () => screen.getByRole('button', { name: surface.submitLabel });
    const previewBtn = () => screen.getByRole('button', { name: /미리보기/ });

    fireEvent.change(editor, { target: { value: 'Conflicted text' } });
    fireEvent.click(submitBtn());

    await waitFor(() => {
      expect(submitBtn()).toBeDisabled();
      if (surface.hasPreview) {
        expect(previewBtn()).toBeDisabled();
      }
    });

    // Conversation queries are refreshed so the user can see whether the message landed.
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ['voc', BASE_VOC.id] }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ['voc-conversation', BASE_VOC.id] }),
    );

    // Editing the content unlocks submit (and preview on public surfaces).
    fireEvent.change(editor, { target: { value: 'Edited text' } });
    await waitFor(() => {
      expect(submitBtn()).not.toBeDisabled();
      if (surface.hasPreview) {
        expect(previewBtn()).not.toBeDisabled();
      }
    });
  });

  it.each([
    ['empty JSON object', () => jsonResponse({}, 201)],
    ['empty 201 response', () => new Response('', { status: 201 })],
    [
      'mismatched voc.id',
      () =>
        jsonResponse(
          {
            ...surface.successPayload(),
            voc: { ...BASE_VOC, id: '00000000-0000-4000-8000-000000000099' },
          },
          201,
        ),
    ],
    ['only the ids', () => jsonResponse(onlyIds(surface.successPayload()), 201)],
    ['an entry of another VOC', () => jsonResponse(entryOfAnotherVoc(surface.successPayload()), 201)],
    ['a full detail with an unreadable time', () => jsonResponse(withVoc(surface.successPayload(), { updated_at: 'unparseable' }), 201)],
    ['a full detail without its time', () => jsonResponse(withVoc(surface.successPayload(), { updated_at: undefined }), 201)],
    [
      'a full detail without its time, title and description',
      () =>
        jsonResponse(
          withVoc(surface.successPayload(), { updated_at: undefined, title: undefined, description_rich_content: undefined }),
          201,
        ),
    ],
  ])('keeps draft and reuses the same key when 201 returns %s', async (_label, makeBadResponse) => {
    const keys: string[] = [];
    let attempt = 0;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() !== 'POST') {
        return jsonResponse({ items: [] }, 200);
      }
      const key = readHeader(init, 'Idempotency-Key');
      if (key) keys.push(key);
      attempt += 1;
      if (attempt === 1) return makeBadResponse();
      return jsonResponse(surface.successPayload(), 201);
    }) as typeof globalThis.fetch;

    const { Wrapper } = createClientWrapper();
    render(surface.renderComposer(), { wrapper: Wrapper });

    const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
    const submitBtn = () => screen.getByRole('button', { name: surface.submitLabel });

    fireEvent.change(editor, { target: { value: 'Unverified receipt draft' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(1));

    // Draft must not be cleared when the receipt is unusable.
    await waitFor(() => expect(submitBtn()).not.toBeDisabled());
    expect(editor.value).toBe('Unverified receipt draft');

    // Resend carries the exact same key and clears once a valid receipt arrives.
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);
    await waitFor(() => expect(editor.value).toBe(''));
  });
});

type Receipt = Record<string, { id?: string; voc_id?: string }>;
const onlyIds = (payload: object) =>
  Object.fromEntries(Object.entries(payload as Receipt).map(([key, { id, voc_id }]) => [key, key === 'voc' ? { id } : { id, voc_id }]));
const withVoc = (payload: Record<string, unknown>, change: object) => ({
  ...payload,
  voc: { ...(payload.voc as object), ...change },
});
const entryOfAnotherVoc = (payload: object) =>
  Object.fromEntries(
    Object.entries(payload as Receipt).map(([key, part]) => [
      key,
      key === 'voc' ? part : { ...part, voc_id: '00000000-0000-4000-8000-000000000099' },
    ]),
  );

describe('PublicUpdateComposer unknown-outcome retry across status refresh', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  const REFRESHED_VOC: VocDetailEnvelope = {
    ...BASE_VOC,
    reporter_facing_status: 'reviewing',
    updated_at: '2026-05-02T00:00:00.000Z',
    next_reporter_states: {
      allowed: ['waiting_reporter', 'resolved'],
      forbidden: { received: '검토 중 상태에서 접수로 되돌릴 수 없습니다.' },
    },
  } as unknown as VocDetailEnvelope;

  it.each([
    ['unreadable', { updated_at: 'unparseable' }],
    ['missing', { updated_at: undefined }],
  ])('keeps the draft and the newer status when an older answer has an %s time, and settles on the readable one', async (_label, change) => {
    const keys: Array<string | undefined> = [];
    const payload = SURFACES[0]?.successPayload() ?? {};
    let answerFirst: (response: Response) => void = () => undefined;
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return jsonResponse({ items: [] }, 200);
      keys.push(readHeader(init, 'Idempotency-Key'));
      if (keys.length === 1) return new Promise<Response>((resolve) => { answerFirst = resolve; });
      return jsonResponse(payload, 201);
    }) as typeof globalThis.fetch;
    const { Wrapper } = createClientWrapper();
    const view = render(<PublicUpdateComposer voc={BASE_VOC} me={ME_ADMIN} />, { wrapper: Wrapper });
    const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
    const submitBtn = () => screen.getByRole('button', { name: /답변 공개/ });
    fireEvent.change(editor, { target: { value: 'Older answer' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(keys).toHaveLength(1));

    // The detail moved on to «reviewing» before the answer of the older status arrived.
    view.rerender(<PublicUpdateComposer voc={REFRESHED_VOC} me={ME_ADMIN} />);
    answerFirst(jsonResponse(withVoc(payload, change), 201));
    await waitFor(() => expect(submitBtn()).not.toBeDisabled());
    expect(editor.value).toBe('Older answer');

    fireEvent.click(submitBtn());
    await waitFor(() => expect(editor.value).toBe(''));
    expect(keys[1]).toBe(keys[0]);
    // The next draft starts from the newer status, so nothing blocks it.
    fireEvent.change(editor, { target: { value: 'Next draft' } });
    await waitFor(() => expect(submitBtn()).not.toBeDisabled());
  });

  it('allows unchanged retry with the original key and body after lost answer and status refresh; edit or 4xx restores the guard', async () => {
    const requests: Array<{ key: string | undefined; body: unknown }> = [];
    let nextResponse: 'network' | '422' | '201' = 'network';
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        key: readHeader(init, 'Idempotency-Key'),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (nextResponse === 'network') {
        throw new TypeError('Failed to fetch');
      }
      if (nextResponse === '422') {
        return jsonResponse(
          {
            code: 'reporter_facing_status.invalid_transition',
            message: 'invalid transition',
            detail: { reason: '검토 중 상태에서 접수로 되돌릴 수 없습니다.' },
          },
          422,
        );
      }
      return jsonResponse(SURFACES[0]?.successPayload() ?? {}, 201);
    }) as typeof globalThis.fetch;

    const { Wrapper } = createClientWrapper();
    const view = render(<PublicUpdateComposer voc={BASE_VOC} me={ME_ADMIN} />, {
      wrapper: Wrapper,
    });

    const editor = screen.getByRole('textbox');
    const submitBtn = () => screen.getByRole('button', { name: /답변 공개/ });

    // 1. Send draft with staged status 'received' -> lost answer (unknown outcome)
    fireEvent.change(editor, { target: { value: 'Body-only update' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(requests).toHaveLength(1));

    // 2. Detail refetches with status 'reviewing' where 'received' is now forbidden.
    view.rerender(<PublicUpdateComposer voc={REFRESHED_VOC} me={ME_ADMIN} />);

    // Unchanged draft of an unknown-outcome send is not blocked by the transition guard.
    expect(submitBtn()).not.toBeDisabled();

    // Preview's Publish button is also enabled for the unchanged retry.
    fireEvent.click(screen.getByRole('button', { name: /미리보기/ }));
    const publishButtons = screen.getAllByRole('button', { name: /답변 공개/ });
    for (const btn of publishButtons) {
      expect(btn).not.toBeDisabled();
    }
    fireEvent.click(screen.getByRole('button', { name: /이어서 편집/ }));

    // 3. Editing the draft makes it new content -> transition guard blocks Publish.
    fireEvent.change(editor, { target: { value: 'Edited update' } });
    await waitFor(() => expect(submitBtn()).toBeDisabled());

    // 4. Editing back to the unchanged draft re-enables Publish and sends original key + body.
    fireEvent.change(editor, { target: { value: 'Body-only update' } });
    await waitFor(() => expect(submitBtn()).not.toBeDisabled());

    nextResponse = '422';
    fireEvent.click(submitBtn());
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]?.key).toBe(requests[0]?.key);
    expect(requests[1]?.body).toEqual(requests[0]?.body);

    // 5. After a definite 4xx refusal, the status-transition guard applies again.
    await waitFor(() => expect(submitBtn()).toBeDisabled());
  });

  it('preserves unknown outcome across a 429 retry so Publish stays enabled and resends the original key and body', async () => {
    const requests: Array<{ key: string | undefined; body: unknown }> = [];
    let nextResponse: 'network' | '429' | '201' = 'network';
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        key: readHeader(init, 'Idempotency-Key'),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (nextResponse === 'network') {
        throw new TypeError('Failed to fetch');
      }
      if (nextResponse === '429') {
        return jsonResponse(
          {
            code: 'rate_limited.actor',
            message: 'Too many requests',
            detail: { retry_after_seconds: 5 },
          },
          429,
        );
      }
      return jsonResponse(SURFACES[0]?.successPayload() ?? {}, 201);
    }) as typeof globalThis.fetch;

    const { Wrapper } = createClientWrapper();
    const view = render(<PublicUpdateComposer voc={BASE_VOC} me={ME_ADMIN} />, {
      wrapper: Wrapper,
    });

    const editor = screen.getByRole('textbox');
    const submitBtn = () => screen.getByRole('button', { name: /답변 공개/ });

    // 1. First send loses its answer -> unknown outcome
    fireEvent.change(editor, { target: { value: 'Body-only update' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(requests).toHaveLength(1));

    // 2. Status refreshes to 'reviewing', making 'received' forbidden
    view.rerender(<PublicUpdateComposer voc={REFRESHED_VOC} me={ME_ADMIN} />);
    expect(submitBtn()).not.toBeDisabled();

    // 3. Unchanged retry hits 429 -> must NOT clear unknown outcome
    nextResponse = '429';
    fireEvent.click(submitBtn());
    await waitFor(() => expect(requests).toHaveLength(2));

    // 4. Publish remains enabled and the next click sends the original key and body
    await waitFor(() => expect(submitBtn()).not.toBeDisabled());
    nextResponse = '201';
    fireEvent.click(submitBtn());
    await waitFor(() => expect(requests).toHaveLength(3));
    expect(requests[2]?.key).toBe(requests[0]?.key);
    expect(requests[2]?.body).toEqual(requests[0]?.body);
  });

  it('settles the sent status from the receipt after replay with a newer detail status: body cleared, nothing picked, not dirty', async () => {
    const PROGRESS_VOC: VocDetailEnvelope = {
      ...BASE_VOC,
      reporter_facing_status: 'progress',
      updated_at: '2026-05-03T00:00:00.000Z',
      next_reporter_states: {
        allowed: ['prep', 'resolved'],
        forbidden: { reviewing: '진행 중 상태에서 검토 중으로 되돌릴 수 없습니다.' },
      },
    } as unknown as VocDetailEnvelope;

    let attempt = 0;
    globalThis.fetch = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new TypeError('Failed to fetch');
      return jsonResponse(
        {
          public_update: {
            id: '00000000-0000-4000-8000-000000000034',
            voc_id: BASE_VOC.id,
            body_rich_content: { type: 'doc', content: [] },
            reporter_facing_status_before: 'received',
            reporter_facing_status_after: 'reviewing',
            skip_public_update: false,
            skip_reason: null,
            created_at: '2026-05-02T00:00:00.000Z',
          },
          voc: PROGRESS_VOC,
        },
        201,
      );
    }) as typeof globalThis.fetch;

    const dirtyStates: boolean[] = [];
    const { Wrapper } = createClientWrapper();
    const view = render(
      <PublicUpdateComposer
        voc={BASE_VOC}
        me={ME_ADMIN}
        onDirtyChange={(dirty) => dirtyStates.push(dirty)}
      />,
      { wrapper: Wrapper },
    );

    const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
    const statusSelect = screen.getByRole('combobox', { name: '다음 공개 상태 선택' });
    const submitBtn = () => screen.getByRole('button', { name: /답변 공개/ });

    // Pick 'reviewing', write body, send -> lost answer
    fireEvent.click(statusSelect);
    fireEvent.click(await screen.findByRole('option', { name: REPORTER_STATUS_LABELS.reviewing }));
    fireEvent.change(editor, { target: { value: 'Moving to reviewing' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(attempt).toBe(1));

    // Another operator advances VOC to 'progress' and detail refreshes
    view.rerender(
      <PublicUpdateComposer
        voc={PROGRESS_VOC}
        me={ME_ADMIN}
        onDirtyChange={(dirty) => dirtyStates.push(dirty)}
      />,
    );

    // Retry succeeds with receipt status 'reviewing' and current detail status 'progress'
    fireEvent.click(submitBtn());
    await waitFor(() => expect(attempt).toBe(2));

    await waitFor(() => expect(editor.value).toBe(''));
    expect(statusSelect).toHaveTextContent(REPORTER_STATUS_LABELS.progress);
    expect(dirtyStates.at(-1)).toBe(false);
  });

  it('keeps a status picked while a publish request was in flight', async () => {
    const PROGRESS_VOC: VocDetailEnvelope = {
      ...BASE_VOC,
      reporter_facing_status: 'progress',
      updated_at: '2026-05-03T00:00:00.000Z',
      next_reporter_states: {
        allowed: ['prep', 'resolved'],
        forbidden: {},
      },
    } as unknown as VocDetailEnvelope;

    let resolveFetch: ((res: Response) => void) | undefined;
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    ) as typeof globalThis.fetch;

    const { Wrapper } = createClientWrapper();
    render(
      <PublicUpdateComposer
        voc={{
          ...BASE_VOC,
          next_reporter_states: { allowed: ['reviewing', 'resolved'], forbidden: {} },
        } as unknown as VocDetailEnvelope}
        me={ME_ADMIN}
      />,
      { wrapper: Wrapper },
    );

    const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
    const statusSelect = screen.getByRole('combobox', { name: '다음 공개 상태 선택' });
    const submitBtn = () => screen.getByRole('button', { name: /답변 공개/ });

    fireEvent.click(statusSelect);
    fireEvent.click(await screen.findByRole('option', { name: REPORTER_STATUS_LABELS.reviewing }));
    fireEvent.change(editor, { target: { value: 'In-flight body' } });
    fireEvent.click(submitBtn());
    await waitFor(() => expect(resolveFetch).toBeDefined());

    // User picks a newer status while the request is still running
    fireEvent.click(statusSelect);
    fireEvent.click(await screen.findByRole('option', { name: REPORTER_STATUS_LABELS.resolved }));

    resolveFetch?.(
      jsonResponse(
        {
          public_update: {
            id: 'pu-inflight-1',
            voc_id: BASE_VOC.id,
            body_rich_content: { type: 'doc', content: [] },
            reporter_facing_status_before: 'received',
            reporter_facing_status_after: 'reviewing',
            skip_public_update: false,
            skip_reason: null,
            created_at: '2026-05-02T00:00:00.000Z',
          },
          voc: PROGRESS_VOC,
        },
        201,
      ),
    );

    await waitFor(() => expect(submitBtn()).not.toBeDisabled());
    expect(statusSelect).toHaveTextContent(REPORTER_STATUS_LABELS.resolved);
    expect(editor.value).toBe('In-flight body');
  });
});
