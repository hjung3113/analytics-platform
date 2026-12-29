// Design C (#4989): versioned whole-draft save (PUT /surveys/:id/draft with If-Match),
// confirmed-read gate, shared write key for Save and Start, and 3-way merge on re-read.
// Covers D14, D15 (rewritten for C) and E1-E9 from W-4989-ADVISOR10 §9.

import { MS_1, S1, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityLinkDto } from '@ap/feature-shared';
import type { Survey, SurveyQuestion } from '../../types';
import { SurveyBuilderScreen } from '../SurveyBuilderScreen';

const SURVEY_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const Q1_ID = '11111111-1111-4111-8111-111111111101';
const Q2_ID = '22222222-2222-4222-8222-222222222202';
const TASK_1_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const TASK_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const LINK_1_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const LINK_2_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function makeQuestion(id: string, prompt: string, sortOrder: number): SurveyQuestion {
  return {
    id,
    survey_id: SURVEY_ID,
    kind: 'text',
    prompt,
    is_required: false,
    options: null,
    rating_min: null,
    rating_max: null,
    rating_low_label: null,
    rating_high_label: null,
    sort_order: sortOrder,
    branch_depth: 0,
    branch_parent_question_id: null,
    branch_trigger_option_key: null,
  };
}

function makeTaskLink(linkId: string, taskId: string, displayId: string, title: string): EntityLinkDto {
  return {
    id: linkId,
    source_type: 'survey',
    source_id: SURVEY_ID,
    target_type: 'task',
    target_id: taskId,
    relation_type: 'measures_outcome_of',
    visibility: 'internal_only',
    status: 'active',
    managed_system_id: MS_1,
    created_by: S1.created_by,
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: null,
    visibility_state: 'allowed',
    target_summary: {
      type: 'task',
      id: taskId,
      display_id: displayId,
      title,
      status: 'open',
      priority: 'medium',
      primary_managed_system_id: MS_1,
      assignee_actor_id: null,
      due_date: null,
    },
  };
}

type FakeDraftBody = {
  title: string;
  description: string | null;
  questions: Array<{
    id: string;
    kind: SurveyQuestion['kind'];
    prompt: string;
    is_required?: boolean;
    options?: Array<{ key: string; label: string }> | null;
    rating_min?: number | null;
    rating_max?: number | null;
    rating_low_label?: string | null;
    rating_high_label?: string | null;
    branch_parent_question_id?: string | null;
    branch_trigger_option_key?: string | null;
  }>;
  outcome_task_id?: string | null;
};

type RecordedPut = {
  ifMatch: string | null;
  body: FakeDraftBody;
};

type RecordedOpen = {
  ifMatch: string | null;
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeSurveyServer {
  versionCounter = 1;
  survey: Survey & { outcome_task_link: EntityLinkDto | null };
  puts: RecordedPut[] = [];
  opens: RecordedOpen[] = [];
  gets = 0;
  tasks = [
    { id: TASK_1_ID, display_id: 'TSK-1', title: '첫 번째 Task', primary_managed_system_id: MS_1, status: 'open' },
    { id: TASK_2_ID, display_id: 'TSK-2', title: '두 번째 Task', primary_managed_system_id: MS_1, status: 'open' },
  ];
  onGet: (() => Promise<Response> | Response) | null = null;
  onPut: ((req: RecordedPut, apply: () => Response) => Promise<Response> | Response) | null = null;
  onOpen: ((req: RecordedOpen, apply: () => Response) => Promise<Response> | Response) | null = null;

  constructor(overrides?: Partial<Survey & { outcome_task_link: EntityLinkDto | null }>) {
    this.survey = {
      ...S1,
      id: SURVEY_ID,
      type: 'outcome',
      status: 'draft',
      title: '초안 제목',
      description: '초안 설명',
      opened_at: null,
      closed_at: null,
      updated_at: this.versionTimestamp(1),
      questions: [makeQuestion(Q1_ID, '첫 질문', 0), makeQuestion(Q2_ID, '둘째 질문', 1)],
      outcome_task_link: makeTaskLink(LINK_1_ID, TASK_1_ID, 'TSK-1', '첫 번째 Task'),
      ...overrides,
    };
  }

  versionTimestamp(n: number): string {
    return `2026-07-02T00:00:${String(n).padStart(2, '0')}.000Z`;
  }

  bumpVersion(): string {
    this.versionCounter += 1;
    this.survey.updated_at = this.versionTimestamp(this.versionCounter);
    return this.survey.updated_at;
  }

  applyPut(req: RecordedPut): Response {
    if (this.survey.status !== 'draft') {
      return json(
        { code: 'validation.failed', message: 'not draft', detail: { fields: [{ path: ['status'], code: 'not_draft' }] } },
        422,
      );
    }
    if (req.ifMatch !== this.survey.updated_at) {
      return json(
        {
          code: 'conflict.stale_write',
          message: 'stale',
          detail: { current_updated_at: this.survey.updated_at },
        },
        409,
      );
    }
    this.survey.title = req.body.title;
    this.survey.description = req.body.description;
    this.survey.questions = req.body.questions.map((q, index) => ({
      id: q.id,
      survey_id: SURVEY_ID,
      kind: q.kind,
      prompt: q.prompt,
      is_required: q.is_required ?? false,
      options: q.options ?? null,
      rating_min: q.rating_min ?? null,
      rating_max: q.rating_max ?? null,
      rating_low_label: q.rating_low_label ?? null,
      rating_high_label: q.rating_high_label ?? null,
      sort_order: index,
      branch_depth: q.branch_parent_question_id ? 1 : 0,
      branch_parent_question_id: q.branch_parent_question_id ?? null,
      branch_trigger_option_key: q.branch_trigger_option_key ?? null,
    }));
    if (req.body.outcome_task_id !== undefined) {
      if (req.body.outcome_task_id === null) {
        this.survey.outcome_task_link = null;
      } else {
        const task = this.tasks.find((t) => t.id === req.body.outcome_task_id);
        this.survey.outcome_task_link = task
          ? makeTaskLink(
              task.id === TASK_1_ID ? LINK_1_ID : LINK_2_ID,
              task.id,
              task.display_id,
              task.title,
            )
          : null;
      }
    }
    this.bumpVersion();
    return json(structuredClone(this.survey), 200);
  }

  applyOpen(req: RecordedOpen): Response {
    if (this.survey.status === 'open') {
      return json(structuredClone(this.survey), 200);
    }
    if (req.ifMatch && req.ifMatch !== this.survey.updated_at) {
      return json(
        {
          code: 'conflict.stale_write',
          message: 'stale',
          detail: { current_updated_at: this.survey.updated_at },
        },
        409,
      );
    }
    this.survey.status = 'open';
    this.survey.opened_at = this.bumpVersion();
    return json(structuredClone(this.survey), 200);
  }

  install() {
    installSurveysFetch();
    const base = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://localhost');
        const method = (init?.method ?? 'GET').toUpperCase();
        const headers = new Headers(init?.headers);

        if (method === 'GET' && url.pathname === `/surveys/${SURVEY_ID}`) {
          this.gets += 1;
          if (this.onGet) return await this.onGet();
          return json(structuredClone(this.survey), 200);
        }
        if (method === 'PUT' && url.pathname === `/surveys/${SURVEY_ID}/draft`) {
          const req: RecordedPut = {
            ifMatch: headers.get('if-match'),
            body: JSON.parse(String(init?.body ?? '{}')) as FakeDraftBody,
          };
          this.puts.push(req);
          if (this.onPut) return await this.onPut(req, () => this.applyPut(req));
          return this.applyPut(req);
        }
        if (method === 'POST' && url.pathname === `/surveys/${SURVEY_ID}/open`) {
          const req: RecordedOpen = { ifMatch: headers.get('if-match') };
          this.opens.push(req);
          if (this.onOpen) return await this.onOpen(req, () => this.applyOpen(req));
          return this.applyOpen(req);
        }
        if (method === 'GET' && url.pathname === '/tasks') {
          return json({ items: this.tasks, page: { has_more: false } }, 200);
        }
        if (method === 'GET' && url.pathname === '/entity-links') {
          throw new Error('Builder must not call /entity-links under design C');
        }
        return base(input, init);
      }),
    );
  }
}

let client: QueryClient;
let onBack: ReturnType<typeof vi.fn<() => void>>;

function mountScreen(surveyId = SURVEY_ID) {
  const seam: HostSeam = {
    canLink: () => true,
    Link: ({ to, children }) => <a href={to}>{children}</a>,
    notifyError: () => {},
    notifySuccess: () => {},
    useNavigate: () => () => {},
    useSearch: () => ({}),
    useTitle: () => {},
    useUnsavedGuard: (dirty) => {
      useEffect(() => {
        if (!dirty) return;
        return () => {};
      }, [dirty]);
    },
  };
  return render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={seam}>
        <SurveyBuilderScreen surveyId={surveyId} onBack={onBack} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  onBack = vi.fn();
  onlineManager.setOnline(true);
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  client.clear();
  vi.unstubAllGlobals();
});

describe('D14 (rewritten for C): offline save tries one PUT immediately and reconnect only reads', () => {
  it.each(['create', 'delete', 'reorder'] as const)(
    '%s: offline Save tries one PUT with the edit, keeps the draft, and reconnect only reads',
    async (kind) => {
      const server = new FakeSurveyServer();
      server.onPut = () => {
        throw new TypeError('Failed to fetch');
      };
      server.install();

      mountScreen();
      await screen.findByTestId('survey-builder');

      if (kind === 'create') {
        fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
        fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '오프라인 새 질문' } });
        fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '예' } });
        fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '아니오' } });
      } else if (kind === 'delete') {
        fireEvent.click(screen.getByRole('button', { name: 'Q2 질문 삭제' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Q2 위로 이동' }));
      }

      act(() => onlineManager.setOnline(false));
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

      await waitFor(() => expect(server.puts).toHaveLength(1));
      const put = server.puts[0];
      if (!put) throw new Error('Expected recorded PUT');
      expect(put.ifMatch).toBe(server.versionTimestamp(1));
      if (kind === 'create') {
        expect(put.body.questions).toHaveLength(3);
        expect(put.body.questions[2]?.prompt).toBe('오프라인 새 질문');
        expect(put.body.questions[2]?.id).not.toMatch(/^local-/);
      } else if (kind === 'delete') {
        expect(put.body.questions.map((q) => q.id)).toEqual([Q1_ID]);
      } else {
        expect(put.body.questions.map((q) => q.id)).toEqual([Q2_ID, Q1_ID]);
      }

      // Draft stays on screen and counts as unsaved.
      expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();

      // Reconnecting runs GET only, never replays PUT.
      const getsBeforeReconnect = server.gets;
      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(server.gets).toBeGreaterThan(getsBeforeReconnect));
      expect(server.puts).toHaveLength(1);
    },
  );
});

describe('D15 (rewritten for C): stored PUT with dropped answer settles via re-read, no replay', () => {
  it.each(['update', 'reorder'] as const)(
    '%s: dropped answer after server commit becomes clean on re-read and next edit uses new version',
    async (kind) => {
      const server = new FakeSurveyServer();
      let droppedOnce = false;
      server.onPut = (_req, apply) => {
        const res = apply();
        if (!droppedOnce) {
          droppedOnce = true;
          throw new TypeError('Failed to fetch');
        }
        return res;
      };
      server.install();

      mountScreen();
      await screen.findByTestId('survey-builder');

      if (kind === 'update') {
        fireEvent.change(screen.getByLabelText('설문 제목'), { target: { value: '저장된 새 제목' } });
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Q2 위로 이동' }));
      }
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

      await waitFor(() => expect(server.puts).toHaveLength(1));
      // Re-read shows stored value -> draft is clean and only 1 PUT was sent.
      await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());
      expect(server.puts).toHaveLength(1);

      // A further edit saves with the new version (v2).
      fireEvent.change(screen.getByLabelText('설문 제목'), { target: { value: '두 번째 편집' } });
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      await waitFor(() => expect(server.puts).toHaveLength(2));
      expect(server.puts[1]?.ifMatch).toBe(server.versionTimestamp(2));
      await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());
    },
  );

  it('recognizes last-sent value so typing the old value back after a dropped commit is kept without conflict', async () => {
    const server = new FakeSurveyServer();
    const holdGet = deferred<Response>();
    let holdGets = false;
    server.onGet = () => {
      if (holdGets) {
        return holdGet.promise.then(() => json(structuredClone(server.survey), 200));
      }
      return json(structuredClone(server.survey), 200);
    };
    server.onPut = (_req, apply) => {
      apply(); // commits title = '보낸 제목', bumps to v2
      holdGets = true;
      throw new TypeError('Failed to fetch');
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '보낸 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // User types original title back while post-write re-read is still in flight.
    await waitFor(() => expect(screen.getByText('확인하는 중')).toBeInTheDocument());
    fireEvent.change(titleInput, { target: { value: '초안 제목' } });
    holdGets = false;
    await act(async () => {
      holdGet.resolve(new Response(null, { status: 200 }));
    });

    // Wait for the re-read to settle and unlock Save before asserting the merge outcome.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '초안 저장' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    // Comparison with last-sent keeps '초안 제목' as unsaved edit, with no false conflict notice.
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
    expect(screen.getByLabelText('설문 제목')).toHaveValue('초안 제목');
    expect(screen.queryByTestId('survey-builder-conflict-notice')).toBeNull();
  });
});

describe('E1-E9: Design C schedules', () => {
  it.each(['title', 'question', 'delete', 'order', 'link', 'unlink'] as const)(
    'E1 (%s): held R1 gets 409 after a second save advances the version, and the second value stays',
    async (kind) => {
      const server = new FakeSurveyServer({
        outcome_task_link:
          kind === 'link' ? null : makeTaskLink(LINK_1_ID, TASK_1_ID, 'TSK-1', '첫 번째 Task'),
      });
      let heldR1: { req: RecordedPut; apply: () => Response } | null = null;
      server.onPut = (req, apply) => {
        if (!heldR1) {
          heldR1 = { req, apply };
          // Client loses the answer while R1 is still held on the server.
          throw new TypeError('Failed to fetch');
        }
        return apply();
      };
      server.install();

      mountScreen();
      await screen.findByTestId('survey-builder');

      // First edit -> R1 sent with v1, held on server (not yet applied).
      if (kind === 'title') {
        fireEvent.change(screen.getByLabelText('설문 제목'), { target: { value: '첫 번째 제목' } });
      } else if (kind === 'question') {
        fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '첫 번째 질문 수정' } });
      } else if (kind === 'delete') {
        fireEvent.click(screen.getByRole('button', { name: 'Q2 질문 삭제' }));
      } else if (kind === 'order') {
        fireEvent.click(screen.getByRole('button', { name: 'Q2 위로 이동' }));
      } else if (kind === 'link') {
        fireEvent.click(screen.getByRole('combobox', { name: '효과를 확인할 Task' }));
        fireEvent.click(await screen.findByRole('option', { name: 'TSK-1 · 첫 번째 Task' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Task 연결 해제' }));
      }
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      await waitFor(() => expect(heldR1).not.toBeNull());
      // Wait for re-read of v1 to settle.
      await waitFor(() => expect(server.gets).toBeGreaterThanOrEqual(2));

      // Second edit -> saved with v1, advances server to v2.
      if (kind === 'title') {
        fireEvent.change(screen.getByLabelText('설문 제목'), { target: { value: '두 번째 제목' } });
      } else if (kind === 'question') {
        fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '두 번째 질문 수정' } });
      } else if (kind === 'delete') {
        fireEvent.change(screen.getByLabelText('설문 제목'), { target: { value: '삭제와 함께 저장' } });
      } else if (kind === 'order') {
        fireEvent.change(screen.getByLabelText('설문 제목'), { target: { value: '순서와 함께 저장' } });
      } else if (kind === 'link') {
        fireEvent.click(screen.getByRole('combobox', { name: '효과를 확인할 Task' }));
        fireEvent.click(await screen.findByRole('option', { name: 'TSK-2 · 두 번째 Task' }));
      } else {
        fireEvent.click(screen.getByRole('combobox', { name: '효과를 확인할 Task' }));
        fireEvent.click(await screen.findByRole('option', { name: 'TSK-2 · 두 번째 Task' }));
      }
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      await waitFor(() => expect(server.puts).toHaveLength(2));
      await waitFor(() => expect(server.survey.updated_at).toBe(server.versionTimestamp(2)));

      // Now release R1 on the server: it must get 409 and leave the second value intact.
      const snapshotBeforeR1 = structuredClone(server.survey);
      if (!heldR1) throw new Error('Expected held R1');
      const r1Response = (heldR1 as { apply: () => Response }).apply();
      expect(r1Response.status).toBe(409);
      expect(server.survey).toEqual(snapshotBeforeR1);
    },
  );

  it('E2: taking the edit back while R1 is held keeps Save available, and saving moves version so R1 gets 409', async () => {
    const server = new FakeSurveyServer();
    let heldR1: { req: RecordedPut; apply: () => Response } | null = null;
    server.onPut = (req, apply) => {
      if (!heldR1) {
        heldR1 = { req, apply };
        throw new TypeError('Failed to fetch');
      }
      return apply();
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '바꾼 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(heldR1).not.toBeNull());
    await waitFor(() => expect(server.gets).toBeGreaterThanOrEqual(2));

    // User takes the edit back to the original title.
    fireEvent.change(titleInput, { target: { value: '초안 제목' } });
    const saveButton = screen.getByRole('button', { name: '초안 저장' });
    expect(saveButton).not.toBeDisabled();
    expect(saveButton).not.toHaveAttribute('aria-disabled', 'true');

    // Saving moves the version (v1 -> v2) even though content matches v1.
    fireEvent.click(saveButton);
    await waitFor(() => expect(server.puts).toHaveLength(2));
    await waitFor(() => expect(server.survey.updated_at).toBe(server.versionTimestamp(2)));
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());

    // Now R1 is released and must be refused with 409.
    if (!heldR1) throw new Error('Expected held R1');
    const r1Response = (heldR1 as { apply: () => Response }).apply();
    expect(r1Response.status).toBe(409);
    expect(server.survey.title).toBe('초안 제목');
  });

  it('E3: another tab changes the same title -> my text stays, notice shows theirs, nothing sent before Save', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '내 제목' } });

    // Another tab updates the title on the server.
    server.survey.title = '다른 창 제목';
    server.bumpVersion();

    // Trigger a re-read (e.g. tab return).
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    expect(screen.getByLabelText('설문 제목')).toHaveValue('내 제목');
    const notice = await screen.findByTestId('survey-builder-conflict-notice');
    expect(notice).toHaveTextContent('다른 창 제목');
    expect(server.puts).toHaveLength(0);

    // Pressing Save sends my title with the new version (v2).
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]?.ifMatch).toBe(server.versionTimestamp(2));
    expect(server.puts[0]?.body.title).toBe('내 제목');
    await waitFor(() => expect(screen.queryByTestId('survey-builder-conflict-notice')).toBeNull());
  });

  it('E4: another tab deletes the question I edit -> my question stays, and Save stores it', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '내가 고친 첫 질문' } });

    // Another tab deletes Q1 on the server.
    server.survey.questions = (server.survey.questions ?? []).filter((q) => q.id !== Q1_ID);
    server.bumpVersion();

    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    expect(screen.getByLabelText('질문 제목')).toHaveValue('내가 고친 첫 질문');
    expect(await screen.findByTestId('survey-builder-conflict-notice')).toBeInTheDocument();
    expect(server.puts).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]?.body.questions.some((q) => q.id === Q1_ID && q.prompt === '내가 고친 첫 질문')).toBe(true);
    expect(server.survey.questions?.some((q) => q.id === Q1_ID && q.prompt === '내가 고친 첫 질문')).toBe(true);
  });

  it('E5 (C32): lost link answer, reopen, hold the read -> no editor and no Unlink until read ends', async () => {
    const server = new FakeSurveyServer({ outcome_task_link: null });
    const holdReopenGet = deferred<Response>();
    let holdGets = false;
    server.onGet = () => {
      if (holdGets) {
        return holdReopenGet.promise.then(() => json(structuredClone(server.survey), 200));
      }
      return json(structuredClone(server.survey), 200);
    };
    server.onPut = (_req, apply) => {
      apply();
      holdGets = true;
      throw new TypeError('Failed to fetch');
    };
    server.install();

    const view = mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('combobox', { name: '효과를 확인할 Task' }));
    fireEvent.click(await screen.findByRole('option', { name: 'TSK-1 · 첫 번째 Task' }));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Leave and reopen while the post-write read is held.
    view.unmount();
    mountScreen();

    expect(screen.queryByTestId('survey-builder')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Task 연결 해제' })).toBeNull();

    // Release the read -> editor opens with the linked Task.
    holdGets = false;
    await act(async () => {
      holdReopenGet.resolve(new Response(null, { status: 200 }));
    });
    expect(await screen.findByTestId('survey-builder')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Task 연결 해제' })).toBeInTheDocument();
  });

  it('E6 (C33): lost unlink, another tab links T2 -> T2 stays until person sees it and saves again', async () => {
    const server = new FakeSurveyServer();
    server.onPut = (_req, apply) => {
      apply(); // unlinks T1 -> v2
      // Another tab immediately links T2 -> v3
      server.survey.outcome_task_link = makeTaskLink(LINK_2_ID, TASK_2_ID, 'TSK-2', '두 번째 Task');
      server.bumpVersion();
      throw new TypeError('Failed to fetch');
    };
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('button', { name: 'Task 연결 해제' }));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(server.puts).toHaveLength(1));
    // Re-read returns v3 with T2. Nothing else is sent; T2 stays on server; notice shows T2.
    const notice = await screen.findByTestId('survey-builder-conflict-notice');
    expect(notice).toHaveTextContent('TSK-2');
    expect(server.puts).toHaveLength(1);
    expect(
      server.survey.outcome_task_link?.visibility_state === 'allowed'
        ? server.survey.outcome_task_link.target_id
        : null,
    ).toBe(TASK_2_ID);

    // Only when the person saves again does it send with v3.
    server.onPut = null;
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]?.ifMatch).toBe(server.versionTimestamp(3));
    expect(server.puts[1]?.body.outcome_task_id).toBeNull();
    expect(server.survey.outcome_task_link).toBeNull();
  });

  it('E7 (C34): leave during Start, reopen -> no editor until Start and the subsequent read end', async () => {
    const server = new FakeSurveyServer();
    const holdOpen = deferred<Response>();
    const holdPostOpenGet = deferred<Response>();
    let holdGets = false;
    server.onOpen = (_req, apply) => {
      return holdOpen.promise.then(() => {
        holdGets = true;
        return apply();
      });
    };
    server.onGet = () => {
      if (holdGets) {
        return holdPostOpenGet.promise.then(() => json(structuredClone(server.survey), 200));
      }
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    const view = mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    fireEvent.click(
      within(await screen.findByTestId('survey-open-confirmation')).getByTestId(
        'survey-status-confirm',
      ),
    );
    await waitFor(() => expect(server.opens).toHaveLength(1));
    expect(server.opens[0]?.ifMatch).toBe(server.versionTimestamp(1));

    // Leave while Start is still in flight, then reopen.
    view.unmount();
    mountScreen();
    expect(screen.queryByTestId('survey-builder')).toBeNull();

    // Finish Start, but hold the post-Start read: editor must still not open!
    const getsBeforeResolve = server.gets;
    await act(async () => {
      holdOpen.resolve(new Response(null, { status: 200 }));
    });
    await waitFor(() => expect(server.gets).toBeGreaterThan(getsBeforeResolve));
    expect(screen.queryByTestId('survey-builder')).toBeNull();

    // Now finish the post-Start read -> editor opens in open (locked) state.
    holdGets = false;
    await act(async () => {
      holdPostOpenGet.resolve(new Response(null, { status: 200 }));
    });
    expect(await screen.findByTestId('survey-builder')).toBeInTheDocument();
    expect(screen.getByText('진행 중 상태 — 질문 변경은 잠겨 있습니다.')).toBeInTheDocument();
  });

  it('E8 (C35): request lost, Task cancelled, title changed in another tab -> other title stays', async () => {
    const server = new FakeSurveyServer();
    server.onPut = () => {
      // Request lost before reaching server; meanwhile another tab changed the title.
      server.survey.title = '다른 창에서 바꾼 제목';
      server.bumpVersion();
      throw new TypeError('Failed to fetch');
    };
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('button', { name: 'Task 연결 해제' }));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Re-read brings the other tab's title (we did not touch title), while Task unlink stays unsaved.
    await waitFor(() =>
      expect(screen.getByLabelText('설문 제목')).toHaveValue('다른 창에서 바꾼 제목'),
    );
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();

    // Saving again sends the other tab's title along with the Task unlink (does not overwrite title).
    server.onPut = null;
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]?.body.title).toBe('다른 창에서 바꾼 제목');
    expect(server.puts[1]?.body.outcome_task_id).toBeNull();
    expect(server.survey.title).toBe('다른 창에서 바꾼 제목');
  });

  it('E9: re-read fails, type more while locked, retry -> all text kept and Save returns', async () => {
    const server = new FakeSurveyServer();
    let failGet = false;
    server.onGet = () => {
      if (failGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.onPut = () => {
      failGet = true;
      throw new TypeError('Failed to fetch');
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '첫 입력' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Re-read failed -> notice appears, Save/Start/Unlink are locked via aria-disabled, typing stays open.
    const retryButton = await screen.findByRole('button', { name: '다시 시도' });
    const saveButton = screen.getByRole('button', { name: '초안 저장' });
    expect(saveButton).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: '설문 시작' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Task 연결 해제' })).toHaveAttribute('aria-disabled', 'true');

    // Clicking locked Save does not send.
    fireEvent.click(saveButton);
    expect(server.puts).toHaveLength(1);

    // Typing stays open!
    fireEvent.change(titleInput, { target: { value: '첫 입력 + 추가 입력' } });
    expect(titleInput).toHaveValue('첫 입력 + 추가 입력');

    // Retry succeeds -> all text kept, Save returns and works.
    failGet = false;
    server.onPut = null;
    fireEvent.click(retryButton);
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(titleInput).toHaveValue('첫 입력 + 추가 입력');
    expect(saveButton).not.toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(saveButton);
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]?.body.title).toBe('첫 입력 + 추가 입력');
  });

  it('keeps focus on Save button via aria-disabled during an ordinary refresh', async () => {
    const server = new FakeSurveyServer();
    const holdRefresh = deferred<Response>();
    let holdNextGet = false;
    server.onGet = () => {
      if (holdNextGet) {
        holdNextGet = false;
        return holdRefresh.promise;
      }
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '수정 중' } });
    const saveButton = screen.getByRole('button', { name: '초안 저장' });
    saveButton.focus();
    expect(saveButton).toHaveFocus();

    holdNextGet = true;
    void client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });

    await waitFor(() => expect(saveButton).toHaveAttribute('aria-disabled', 'true'));
    expect(saveButton).toHaveFocus();
    expect(screen.getByText('확인하는 중')).toBeInTheDocument();

    await act(async () => {
      holdRefresh.resolve(json(structuredClone(server.survey), 200));
    });
    await waitFor(() => expect(saveButton).not.toHaveAttribute('aria-disabled', 'true'));
    expect(saveButton).toHaveFocus();
  });

  it('another tab starts the survey while typing -> does not merge, keeps text readable and shows notDraft', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '열리기 전에 입력한 제목' } });

    // Another tab opens the survey with a different title.
    server.survey.status = 'open';
    server.survey.title = '다른 창에서 연 제목';
    server.survey.opened_at = server.bumpVersion();

    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    // Does not overwrite the user's text, keeps it readable, and shows the notDraft message.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '설문이 더 이상 초안 상태가 아닙니다. 변경 내용을 따로 보관한 뒤 설문을 다시 불러와 주세요.',
    );
    expect(screen.getByText('열리기 전에 입력한 제목')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '초안 저장' })).toBeNull();
  });
});
