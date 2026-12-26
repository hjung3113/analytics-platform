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
        id: 'pu-1',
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
        id: 'rr-1',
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
        id: 'ic-1',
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
});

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
});
