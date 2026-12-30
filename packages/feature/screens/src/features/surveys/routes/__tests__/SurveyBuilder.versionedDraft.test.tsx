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
    if (this.survey.status === 'open') {
      return json(structuredClone(this.survey), 200);
    }
    this.survey.status = 'open';
    this.survey.opened_at = this.bumpVersion();
    return json(structuredClone(this.survey), 200);
  }

  onTaskGet: ((taskId: string) => Promise<Response> | Response) | null = null;
  onEntityLinksGet: (() => Promise<Response> | Response) | null = null;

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
        if (method === 'GET' && url.pathname.startsWith('/tasks/')) {
          const taskId = url.pathname.slice('/tasks/'.length);
          if (this.onTaskGet) return await this.onTaskGet(taskId);
          const task = this.tasks.find((t) => t.id === taskId);
          if (!task) return json({ code: 'not_found.record', message: 'not found' }, 404);
          return json(
            {
              ...task,
              description: null,
              priority: 'medium',
              assignee_actor_id: null,
              due_date: null,
              created_by: S1.created_by,
              created_at: '2026-07-01T00:00:00.000Z',
              updated_at: '2026-07-01T00:00:00.000Z',
            },
            200,
          );
        }
        if (method === 'GET' && url.pathname === '/entity-links') {
          if (this.onEntityLinksGet) return await this.onEntityLinksGet();
          throw new Error('Builder must not call /entity-links for a draft');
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

      // Draft stays on screen and reports that save confirmation failed while offline.
      expect(screen.getByText('저장됐는지 확인하지 못했습니다')).toBeInTheDocument();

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
      // Re-read shows stored value -> draft is settled clean and only 1 PUT was sent.
      await waitFor(() => {
        expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull();
        expect(screen.queryByText('확인하는 중')).toBeNull();
        expect(screen.getByRole('button', { name: '초안 저장' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
      });
      expect(server.puts).toHaveLength(1);
      expect(server.survey.updated_at).toBe(server.versionTimestamp(2));
      if (kind === 'update') {
        expect(server.survey.title).toBe('저장된 새 제목');
      } else {
        expect(server.survey.questions?.map((q) => q.id)).toEqual([Q2_ID, Q1_ID]);
      }

      // A further edit saves with the new version (v2).
      fireEvent.change(screen.getByLabelText('설문 제목'), { target: { value: '두 번째 편집' } });
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      await waitFor(() => expect(server.puts).toHaveLength(2));
      expect(server.puts[1]?.ifMatch).toBe(server.versionTimestamp(2));
      await waitFor(() => {
        expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull();
        expect(screen.queryByText('확인하는 중')).toBeNull();
        expect(screen.getByRole('button', { name: '초안 저장' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
      });
      expect(server.survey.title).toBe('두 번째 편집');
      expect(server.survey.updated_at).toBe(server.versionTimestamp(3));
    },
  );

  it('locks input during the post-save confirming read and settles clean once the read finishes', async () => {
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

    // Input is locked (readOnly) while post-write confirming read is still in flight.
    await waitFor(() => expect(screen.getByText('확인하는 중')).toBeInTheDocument());
    expect(titleInput).toHaveAttribute('readonly');
    fireEvent.change(titleInput, { target: { value: '초안 제목' } });
    expect(titleInput).toHaveValue('보낸 제목');

    holdGets = false;
    await act(async () => {
      holdGet.resolve(new Response(null, { status: 200 }));
    });

    // After the confirming read finishes, the editor unlocks clean at the saved title.
    await waitFor(() => expect(titleInput).not.toHaveAttribute('readonly'));
    expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull();
    expect(titleInput).toHaveValue('보낸 제목');
    expect(screen.queryByTestId('survey-builder-choice-notice')).toBeNull();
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

  it('E3: another tab changes the same title -> my text stays, choice is offered, nothing sent before choosing', async () => {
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
    expect(await screen.findByTestId('survey-builder-choice-notice')).toBeInTheDocument();
    expect(server.puts).toHaveLength(0);

    // Pressing Save opens the comparison dialog showing both drafts.
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    expect(dialog).toHaveTextContent('다른 창 제목');
    expect(dialog).toHaveTextContent('내 제목');
    expect(server.puts).toHaveLength(0);

    // Choosing my draft sends PUT with the new version (v2).
    fireEvent.click(within(dialog).getByRole('button', { name: '입력한 초안으로 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]?.ifMatch).toBe(server.versionTimestamp(2));
    expect(server.puts[0]?.body.title).toBe('내 제목');
    await waitFor(() => expect(screen.queryByTestId('survey-builder-choice-notice')).toBeNull());
  });

  it('E4: another tab deletes the question I edit -> my question stays, choice dialog lets me save it', async () => {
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
    expect(await screen.findByTestId('survey-builder-choice-notice')).toBeInTheDocument();
    expect(server.puts).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '입력한 초안으로 저장' }));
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
    // Re-read returns v3 with T2. Nothing else is sent; T2 stays on server; choice is owed.
    expect(await screen.findByTestId('survey-builder-choice-notice')).toBeInTheDocument();
    expect(server.puts).toHaveLength(1);
    expect(
      server.survey.outcome_task_link?.visibility_state === 'allowed'
        ? server.survey.outcome_task_link.target_id
        : null,
    ).toBe(TASK_2_ID);

    // Opening comparison shows T2 in the stored draft; only choosing my draft sends with v3.
    server.onPut = null;
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    expect(dialog).toHaveTextContent('TSK-2');
    fireEvent.click(within(dialog).getByRole('button', { name: '입력한 초안으로 저장' }));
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

    // Now finish the post-Start read -> editor opens in open (locked) state and old owner never called onBack.
    holdGets = false;
    await act(async () => {
      holdPostOpenGet.resolve(new Response(null, { status: 200 }));
    });
    expect(await screen.findByTestId('survey-builder')).toBeInTheDocument();
    expect(screen.getByText('진행 중 상태 — 질문 변경은 잠겨 있습니다.')).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();
  });

  it('E8 (C35): request lost, Task edit cancelled after another tab changed title -> other title stays', async () => {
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

    // Choice is owed: opening comparison shows the other tab's title.
    expect(await screen.findByTestId('survey-builder-choice-notice')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '비교하고 고르기' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    expect(dialog).toHaveTextContent('다른 창에서 바꾼 제목');

    // Person cancels their Task unlink by choosing the stored draft -> other tab's title stays, no second PUT.
    const useStored = within(dialog).getByRole('button', { name: '저장된 초안 쓰기' });
    expect(useStored).toHaveAccessibleDescription('저장된 초안을 쓰면 입력한 내용은 사라집니다.');
    expect(within(dialog).getByRole('button', { name: '취소' })).not.toHaveAccessibleDescription();
    fireEvent.click(useStored);
    await waitFor(() => expect(screen.queryByTestId('survey-draft-comparison-dialog')).toBeNull());
    expect(screen.getByLabelText('설문 제목')).toHaveValue('다른 창에서 바꾼 제목');
    expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull();
    expect(server.puts).toHaveLength(1);
    expect(server.survey.title).toBe('다른 창에서 바꾼 제목');
  });

  it('E9: re-read fails, text kept and locked, retry -> unlocks and Save returns', async () => {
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

    // Re-read failed -> notice appears, Save/Start are locked via aria-disabled, text is kept and readOnly.
    const retryButton = await screen.findByRole('button', { name: '다시 시도' });
    const saveButton = screen.getByRole('button', { name: '초안 저장' });
    expect(saveButton).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: '설문 시작' })).toHaveAttribute('aria-disabled', 'true');
    expect(titleInput).toHaveAttribute('readonly');
    expect(titleInput).toHaveValue('첫 입력');

    // Clicking locked Save does not send, and typing while locked is ignored.
    fireEvent.click(saveButton);
    expect(server.puts).toHaveLength(1);
    fireEvent.change(titleInput, { target: { value: '잠긴 중 입력' } });
    expect(titleInput).toHaveValue('첫 입력');

    // Retry succeeds -> unlocks, further typing works, Save returns and works.
    failGet = false;
    server.onPut = null;
    fireEvent.click(retryButton);
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
    await waitFor(() => expect(titleInput).not.toHaveAttribute('readonly'));
    fireEvent.change(titleInput, { target: { value: '첫 입력 + 추가 입력' } });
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

    // Does not overwrite the user's text, keeps it readable in a readOnly input, and offers «저장된 설문 보기».
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '설문이 더 이상 초안 상태가 아닙니다. 변경 내용을 따로 보관한 뒤 설문을 다시 불러와 주세요.',
    );
    expect(screen.getByLabelText('설문 제목')).toHaveValue('열리기 전에 입력한 제목');
    expect(screen.getByLabelText('설문 제목')).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', { name: '초안 저장' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '저장된 설문 보기' }));
    expect(await screen.findByText('다른 창에서 연 제목')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('열리기 전에 입력한 제목')).toBeNull();
  });
});

function makeHiddenTaskLink(linkId: string): EntityLinkDto {
  return {
    id: linkId,
    source_type: 'survey',
    target_type: 'task',
    relation_type: 'measures_outcome_of',
    status: 'active',
    managed_system_id: MS_1,
    created_by: S1.created_by,
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: null,
    visibility_state: 'hidden',
  };
}

function makeChoiceQuestion(
  id: string,
  prompt: string,
  sortOrder: number,
  options: Array<{ key: string; label: string }>,
): SurveyQuestion {
  return {
    id,
    survey_id: SURVEY_ID,
    kind: 'single_choice',
    prompt,
    is_required: false,
    options,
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

const Q0_ID = '00000000-0000-4000-8000-000000000000';
const Q3_ID = '33333333-3333-4333-8333-333333333303';
const Q4_ID = '44444444-4444-4444-8444-444444444404';

describe('F1-F14: no-merge redesign & C1-C11 regression tests', () => {
  it.each(['r1-wins', 'r2-wins'] as const)(
    'F1 (%s): explicit revert stays unsaved when R1 wins, or commits cleanly when R2 wins',
    async (order) => {
      const server = new FakeSurveyServer();
      let heldR1: { apply: () => Response } | null = null;
      server.onPut = (_req, apply) => {
        if (!heldR1) {
          heldR1 = { apply };
          throw new TypeError('Failed to fetch');
        }
        if (order === 'r1-wins') {
          heldR1.apply(); // R1 commits B at v2 first
          return apply(); // R2 at v1 gets 409
        }
        const r2Res = apply(); // R2 commits A at v2 first
        expect(heldR1.apply().status).toBe(409);
        return r2Res;
      };
      server.install();

      mountScreen();
      const titleInput = await screen.findByLabelText('설문 제목');
      fireEvent.change(titleInput, { target: { value: '임시 제목 B' } });
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      await waitFor(() => expect(heldR1).not.toBeNull());
      await waitFor(() => expect(server.gets).toBeGreaterThanOrEqual(2));

      // Revert back to original title A and press Save (R2).
      fireEvent.change(titleInput, { target: { value: '초안 제목' } });
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      await waitFor(() => expect(server.puts).toHaveLength(2));

      if (order === 'r1-wins') {
        await waitFor(() =>
          expect(screen.getByRole('button', { name: '초안 저장' })).not.toHaveAttribute(
            'aria-disabled',
            'true',
          ),
        );
        expect(screen.getByLabelText('설문 제목')).toHaveValue('초안 제목');
        expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
        expect(server.survey.title).toBe('임시 제목 B');
      } else {
        await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());
        expect(screen.getByLabelText('설문 제목')).toHaveValue('초안 제목');
        expect(server.survey.title).toBe('초안 제목');
      }
    },
  );

  it('F2: clearing hidden L1 while another window links hidden L2 sends no PUT until chosen', async () => {
    const server = new FakeSurveyServer({
      outcome_task_link: makeHiddenTaskLink(LINK_1_ID),
    });
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('button', { name: 'Task 연결 해제' }));

    // Another window links hidden L2 and advances version.
    server.survey.outcome_task_link = makeHiddenTaskLink(LINK_2_ID);
    server.bumpVersion();

    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    expect(
      await screen.findByText('저장된 초안이 그사이 바뀌었습니다. 입력한 내용은 그대로입니다.'),
    ).toBeInTheDocument();

    // Clicking Save opens the comparison instead of sending PUT.
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByTestId('survey-draft-comparison-dialog')).toBeInTheDocument();
    expect(server.puts).toHaveLength(0);
  });

  it('F3: reorder, save while locked, D added elsewhere -> my order stays and both drafts are shown; reorder works after unlock', async () => {
    const server = new FakeSurveyServer({
      questions: [
        makeQuestion(Q1_ID, '질문 A', 0),
        makeQuestion(Q2_ID, '질문 B', 1),
        makeQuestion(Q3_ID, '질문 C', 2),
      ],
    });
    const holdPut = deferred<Response>();
    server.onPut = (_req, apply) => {
      return holdPut.promise.then(() => {
        const res = apply();
        // Another window appends D before the post-write GET.
        server.survey.questions = [
          ...(server.survey.questions ?? []),
          makeQuestion(Q4_ID, '질문 D', 3),
        ];
        server.bumpVersion();
        return res;
      });
    };
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');

    // Reorder to B, A, C and Save.
    fireEvent.click(screen.getByRole('button', { name: 'Q2 위로 이동' }));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Reorder buttons are locked while Save is pending.
    expect(screen.getByRole('button', { name: 'Q2 위로 이동' })).toBeDisabled();

    await act(async () => {
      holdPut.resolve(new Response(null, { status: 200 }));
    });

    expect(
      await screen.findByText('저장된 초안이 그사이 바뀌었습니다. 입력한 내용은 그대로입니다.'),
    ).toBeInTheDocument();

    // After the confirming read unlocks the editor, reorder back to A, B, C.
    fireEvent.click(screen.getByRole('button', { name: 'Q2 위로 이동' }));

    const rows = screen.getAllByTestId(/^survey-question-row-/);
    expect(rows.map((el) => el.getAttribute('data-testid'))).toEqual([
      `survey-question-row-${Q1_ID}`,
      `survey-question-row-${Q2_ID}`,
      `survey-question-row-${Q3_ID}`,
    ]);

    fireEvent.click(screen.getByRole('button', { name: '비교하고 고르기' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    expect(dialog).toHaveTextContent('질문 D');
    expect(dialog).toHaveTextContent('질문 A');
  });

  it('F4: Start dialog open at v1 closes when draft moves to v2 and sends no POST', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    expect(await screen.findByTestId('survey-open-confirmation')).toBeInTheDocument();

    // Another tab changes the draft to v2.
    server.survey.title = '다른 창에서 바꾼 제목';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    await waitFor(() => expect(screen.queryByTestId('survey-open-confirmation')).toBeNull());
    expect(
      await screen.findByText(
        '저장된 초안이 바뀌어 시작하지 않았습니다. 내용을 확인한 뒤 다시 시작하세요.',
      ),
    ).toBeInTheDocument();
    expect(server.opens).toHaveLength(0);
  });

  it('F5: leaving during Start and reopening never lets the old screen call onBack', async () => {
    const server = new FakeSurveyServer();
    const holdOpen = deferred<Response>();
    server.onOpen = (_req, apply) => holdOpen.promise.then(() => apply());
    server.install();

    const firstOnBack = vi.fn();
    onBack = firstOnBack;
    const view = mountScreen();
    await screen.findByTestId('survey-builder');

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    fireEvent.click(
      within(await screen.findByTestId('survey-open-confirmation')).getByTestId(
        'survey-status-confirm',
      ),
    );
    await waitFor(() => expect(server.opens).toHaveLength(1));

    // Leave and reopen with a new onBack callback while POST is pending.
    view.unmount();
    const secondOnBack = vi.fn();
    onBack = secondOnBack;
    mountScreen();

    await act(async () => {
      holdOpen.resolve(new Response(null, { status: 200 }));
    });

    expect(await screen.findByTestId('survey-builder')).toBeInTheDocument();
    expect(screen.getByText('진행 중 상태 — 질문 변경은 잠겨 있습니다.')).toBeInTheDocument();
    expect(firstOnBack).not.toHaveBeenCalled();
    expect(secondOnBack).not.toHaveBeenCalled();
  });

  it('F6: Start stored with lost answer and failed read -> retry in page leaves once', async () => {
    const server = new FakeSurveyServer();
    let failGet = false;
    server.onGet = () => {
      if (failGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.onOpen = (_req, apply) => {
      apply(); // commits open on server
      failGet = true;
      throw new TypeError('Failed to fetch');
    };
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.opens).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('survey-open-confirmation')).toBeNull());

    // Retry button is reachable in the page.
    const checkAgainBtn = await screen.findByRole('button', { name: '다시 확인' });
    failGet = false;
    fireEvent.click(checkAgainBtn);

    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    expect(server.opens).toHaveLength(1);
  });

  it('F7: another window changes question options and order -> comparison dialog shows both versions', async () => {
    const server = new FakeSurveyServer({
      questions: [
        makeChoiceQuestion(Q1_ID, '찬반 질문', 0, [
          { key: 'yes', label: '예' },
          { key: 'no', label: '아니오' },
        ]),
        makeQuestion(Q2_ID, '둘째 질문', 1),
      ],
    });
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '내가 고친 찬반 질문' } });

    // Another window changes Q1's options and swaps order to [Q2, Q1].
    server.survey.questions = [
      makeQuestion(Q2_ID, '둘째 질문', 0),
      makeChoiceQuestion(Q1_ID, '찬반 질문', 1, [
        { key: 'yes', label: '찬성' },
        { key: 'no', label: '반대' },
      ]),
    ];
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    fireEvent.click(await screen.findByRole('button', { name: '비교하고 고르기' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    const storedCol = within(dialog).getByTestId('comparison-stored-draft');
    const mineCol = within(dialog).getByTestId('comparison-mine-draft');
    expect(storedCol).toHaveTextContent('옵션 1: 찬성');
    expect(storedCol).toHaveTextContent('옵션 2: 반대');
    expect(storedCol).toHaveTextContent('1. 둘째 질문');
    expect(storedCol).toHaveTextContent('2. 찬반 질문');
    expect(mineCol).toHaveTextContent('옵션 1: 예');
    expect(mineCol).toHaveTextContent('옵션 2: 아니오');
    expect(mineCol).toHaveTextContent('1. 내가 고친 찬반 질문');
    expect(mineCol).toHaveTextContent('2. 둘째 질문');
  });

  it('F8: choosing my draft when draft moved again gets 409 and asks again', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    fireEvent.change(await screen.findByLabelText('설문 제목'), { target: { value: '내 제목' } });

    server.survey.title = '다른 제목 1';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    fireEvent.click(await screen.findByRole('button', { name: '비교하고 고르기' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    expect(dialog).toHaveTextContent('다른 제목 1');

    // Draft moves again on server before the user confirms.
    server.survey.title = '다른 제목 2';
    server.bumpVersion();

    fireEvent.click(within(dialog).getByRole('button', { name: '입력한 초안으로 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]?.ifMatch).toBe(server.versionTimestamp(2));

    // Dialog closes and notice remains; reopening shows the newer stored draft.
    await waitFor(() => expect(screen.queryByTestId('survey-draft-comparison-dialog')).toBeNull());
    expect(
      screen.getByText('저장된 초안이 그사이 바뀌었습니다. 입력한 내용은 그대로입니다.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '비교하고 고르기' }));
    expect(await screen.findByTestId('survey-draft-comparison-dialog')).toHaveTextContent(
      '다른 제목 2',
    );
  });

  it('F9: withdrawing Task permission while choice is owed removes the Task name from screen and dialog', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    expect(screen.getAllByText('TSK-1 · 첫 번째 Task').length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('설문 제목'), { target: { value: '내 제목' } });

    // Another window edits description, and viewer's Task permission is withdrawn.
    server.survey.description = '바뀐 설명';
    server.survey.outcome_task_link = makeHiddenTaskLink(LINK_1_ID);
    server.bumpVersion();

    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    expect(
      await screen.findByText('저장된 초안이 그사이 바뀌었습니다. 입력한 내용은 그대로입니다.'),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('첫 번째 Task');
    expect(document.body.textContent).not.toContain('TSK-1');

    fireEvent.click(screen.getByRole('button', { name: '비교하고 고르기' }));
    await screen.findByTestId('survey-draft-comparison-dialog');
    expect(document.body.textContent).not.toContain('첫 번째 Task');
    expect(document.body.textContent).not.toContain('TSK-1');
  });

  it('F10: Save refused with 422, identical read, undo -> draft becomes clean', async () => {
    const server = new FakeSurveyServer();
    server.onPut = () =>
      json({ code: 'validation.failed', message: 'rejected', detail: { fields: [] } }, 422);
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '거절될 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    await waitFor(() => expect(server.gets).toBeGreaterThanOrEqual(2));

    // Undo back to original title.
    fireEvent.change(titleInput, { target: { value: '초안 제목' } });
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());
    expect(screen.getByRole('button', { name: '초안 저장' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('F11: draft without outcome_task_link fails as read error; started Outcome survey shows real Task section', async () => {
    // Part 1: draft missing outcome_task_link
    const badServer = new FakeSurveyServer();
    badServer.onGet = () => {
      const { outcome_task_link: _omitted, ...withoutLink } = structuredClone(badServer.survey);
      return json(withoutLink, 200);
    };
    badServer.install();

    const view1 = mountScreen();
    expect(await screen.findByText('설문을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-builder')).toBeNull();
    view1.unmount();
    client.clear();

    // Part 2: started Outcome survey without outcome_task_link uses SurveyOutcomeTaskSection
    const openServer = new FakeSurveyServer({
      status: 'open',
      opened_at: '2026-07-02T00:00:01.000Z',
    });
    openServer.onGet = () => {
      const { outcome_task_link: _omitted, ...openWithoutLink } = structuredClone(openServer.survey);
      return json(openWithoutLink, 200);
    };
    openServer.onEntityLinksGet = () =>
      json({ items: [makeTaskLink(LINK_1_ID, TASK_1_ID, 'TSK-1', '첫 번째 Task')] }, 200);
    openServer.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    expect(await screen.findByText('TSK-1 · 첫 번째 Task')).toBeInTheDocument();
  });

  it('F12: new question stored with lost answer -> saving again keeps the question once with same ID', async () => {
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
    fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '추가한 새 질문' } });
    fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '예' } });
    fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '아니오' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(server.puts).toHaveLength(1));
    const addedId = server.puts[0]?.body.questions[2]?.id;
    expect(addedId).toBeTruthy();

    // Post-write GET settles clean.
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());

    // Save another edit.
    fireEvent.change(screen.getByLabelText('설문 제목'), { target: { value: '추가 수정 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));

    const matching = (server.survey.questions ?? []).filter((q) => q.prompt === '추가한 새 질문');
    expect(matching).toHaveLength(1);
    expect(matching[0]?.id).toBe(addedId);
  });

  it('F13: inserting a question above during a drag still moves the dragged question, not its neighbour', async () => {
    const server = new FakeSurveyServer({
      questions: [
        makeQuestion(Q1_ID, '질문 A', 0),
        makeQuestion(Q2_ID, '질문 B', 1),
        makeQuestion(Q3_ID, '질문 C', 2),
      ],
    });
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');

    const rowB = screen.getByTestId(`survey-question-row-${Q2_ID}`);
    fireEvent.dragStart(rowB, {
      dataTransfer: { effectAllowed: '', setData: vi.fn(), dropEffect: '' },
    });

    // Server inserts Q0 before Q1 while dragging B.
    server.survey.questions = [
      makeQuestion(Q0_ID, '질문 X', 0),
      makeQuestion(Q1_ID, '질문 A', 1),
      makeQuestion(Q2_ID, '질문 B', 2),
      makeQuestion(Q3_ID, '질문 C', 3),
    ];
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    const rowC = screen.getByTestId(`survey-question-row-${Q3_ID}`);
    fireEvent.dragOver(rowC, { dataTransfer: { dropEffect: '' } });
    fireEvent.drop(rowC, { dataTransfer: {} });

    const rows = screen.getAllByTestId(/^survey-question-row-/);
    expect(rows.map((el) => el.getAttribute('data-testid'))).toEqual([
      `survey-question-row-${Q0_ID}`,
      `survey-question-row-${Q1_ID}`,
      `survey-question-row-${Q3_ID}`,
      `survey-question-row-${Q2_ID}`,
    ]);
  });

  it('F14: keyboard Save keeps focus on Save; remote deletion of focused question moves focus to builder', async () => {
    const server = new FakeSurveyServer({
      questions: [makeQuestion(Q1_ID, '유일한 질문', 0)],
    });
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '키보드로 저장할 제목' } });
    const saveButton = screen.getByRole('button', { name: '초안 저장' });
    saveButton.focus();
    expect(saveButton).toHaveFocus();

    fireEvent.click(saveButton);
    await waitFor(() => expect(server.puts).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());
    expect(saveButton).toHaveFocus();
    expect(saveButton).toHaveAttribute('aria-disabled', 'true');

    // Now focus the only question's prompt, then delete it on the server.
    const promptInput = screen.getByLabelText('질문 제목');
    promptInput.focus();
    expect(promptInput).toHaveFocus();

    server.survey.questions = [];
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    await waitFor(() => expect(screen.queryByLabelText('질문 제목')).toBeNull());
    expect(screen.getByTestId('survey-builder')).toHaveFocus();
  });
});
