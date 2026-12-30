import { MS_1, S1, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

function makeTaskLink(
  linkId: string,
  taskId: string,
  displayId: string,
  title: string,
): EntityLinkDto {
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

function makeHiddenLink(linkId: string): EntityLinkDto {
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
  signal?: AbortSignal | null | undefined;
};

type RecordedOpen = {
  ifMatch: string | null;
  signal?: AbortSignal | null | undefined;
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
  onTaskGet: ((taskId: string) => Promise<Response> | Response) | null = null;

  constructor(overrides?: Partial<Survey & { outcome_task_link: EntityLinkDto | null }>) {
    this.survey = {
      ...S1,
      id: SURVEY_ID,
      type: 'outcome',
      status: 'draft',
      title: '제목 A',
      description: '설명 A',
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
        { code: 'conflict.stale_write', message: 'stale', detail: { current_updated_at: this.survey.updated_at } },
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
        { code: 'conflict.stale_write', message: 'stale', detail: { current_updated_at: this.survey.updated_at } },
        409,
      );
    }
    if (this.survey.status === 'open') return json(structuredClone(this.survey), 200);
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
            signal: init?.signal,
          };
          this.puts.push(req);
          if (this.onPut) return await this.onPut(req, () => this.applyPut(req));
          return this.applyPut(req);
        }
        if (method === 'POST' && url.pathname === `/surveys/${SURVEY_ID}/open`) {
          const req: RecordedOpen = {
            ifMatch: headers.get('if-match'),
            signal: init?.signal,
          };
          this.opens.push(req);
          if (this.onOpen) return await this.onOpen(req, () => this.applyOpen(req));
          return this.applyOpen(req);
        }
        if (method === 'GET' && url.pathname === '/tasks') {
          return json({
            items: this.tasks.map((t) => ({
              ...t,
              priority: 'medium',
              assignee_actor_id: null,
              due_date: null,
            })),
            page: { has_more: false },
          });
        }
        if (method === 'GET' && url.pathname.startsWith('/tasks/')) {
          const id = url.pathname.slice('/tasks/'.length);
          if (this.onTaskGet) return await this.onTaskGet(id);
          const task = this.tasks.find((t) => t.id === id);
          if (!task) return json({ code: 'not_found.record', message: 'not found' }, 404);
          return json({ ...task, priority: 'medium', assignee_actor_id: null, due_date: null });
        }
        return base(input, init);
      }),
    );
  }
}

let client: QueryClient;
let onBack: ReturnType<typeof vi.fn<() => void>>;
let hostSeam: HostSeam;

function mountScreen() {
  return render(
    <QueryClientProvider client={client}>
      <HostSeamProvider value={hostSeam}>
        <SurveyBuilderScreen surveyId={SURVEY_ID} onBack={onBack} />
      </HostSeamProvider>
    </QueryClientProvider>,
  );
}

function provideTaskDetail(server: FakeSurveyServer) {
  server.onTaskGet = (id) => {
    const task = server.tasks.find((item) => item.id === id);
    if (!task) return json({ code: 'not_found.record', message: 'not found' }, 404);
    return json({
      ...task,
      workspace_id: S1.workspace_id,
      status: 'todo',
      priority: 'medium',
      assignee_actor_id: null,
      assignee_team_id: null,
      due_date: null,
      source: null,
      milestone_id: null,
      analytics_area_id: null,
      source_task_request_id: null,
      created_by: S1.created_by,
      created_at: S1.created_at,
      updated_at: S1.updated_at,
    });
  };
}

async function pickSecondTask() {
  fireEvent.click(await screen.findByLabelText('효과를 확인할 Task'));
  fireEvent.click(await screen.findByRole('option', { name: /TSK-2 · 두 번째 Task/ }));
  await screen.findByText('TSK-2 · 두 번째 Task', { selector: 'aside p' });
}

async function confirmStart() {
  fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
  const dialog = await screen.findByTestId('survey-open-confirmation');
  fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
}

async function refetchSharedSurvey() {
  await act(async () => {
    await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
  });
}

describe('linked Task during Start', () => {
  it('keeps the newer hidden answer when Save confirms with an older allowed answer', async () => {
    const server = new FakeSurveyServer({ outcome_task_link: null });
    const confirmingReadStarted = deferred<undefined>();
    const finishConfirmingRead = deferred<undefined>();
    const open = deferred<Response>();
    let holdNextRead = false;
    server.onPut = (_request, apply) => {
      const response = apply();
      holdNextRead = true;
      return response;
    };
    server.onGet = async () => {
      const answer = json(structuredClone(server.survey));
      if (holdNextRead) {
        holdNextRead = false;
        confirmingReadStarted.resolve(undefined);
        await finishConfirmingRead.promise;
      }
      return answer;
    };
    server.onOpen = () => open.promise;
    provideTaskDetail(server);
    server.install();
    mountScreen();
    await pickSecondTask();
    await confirmStart();
    await confirmingReadStarted.promise;

    server.survey.outcome_task_link = makeHiddenLink(LINK_2_ID);
    await refetchSharedSurvey();
    await act(async () => finishConfirmingRead.resolve(undefined));
    await waitFor(() => expect(server.opens).toHaveLength(1));

    expect(screen.getByText('설문을 시작하는 중')).toBeInTheDocument();
    expect(screen.queryAllByText(/두 번째 Task/)).toHaveLength(0);
    expect(screen.getByText(/Task 상세 권한이 없습니다/, { selector: 'aside p' })).toBeInTheDocument();
  });

  it('shows neutral link text when a newer Survey version replaces the waiting Step’s link', async () => {
    const server = new FakeSurveyServer();
    const open = deferred<Response>();
    server.onOpen = () => open.promise;
    server.install();
    mountScreen();
    await screen.findByText('TSK-1 · 첫 번째 Task', { selector: 'aside p' });
    await confirmStart();
    await waitFor(() => expect(server.opens).toHaveLength(1));
    const taskSummary = screen.getByText('TSK-1 · 첫 번째 Task', { selector: 'aside p' });
    const title = screen.getByLabelText('설문 제목');
    title.focus();
    const clearLink = screen.getByRole('button', { name: 'Task 연결 해제' });

    server.survey.outcome_task_link = makeTaskLink(LINK_2_ID, TASK_2_ID, 'TSK-2', '두 번째 Task');
    server.bumpVersion();
    await refetchSharedSurvey();

    expect(screen.queryAllByText(/첫 번째 Task/)).toHaveLength(0);
    expect(screen.queryAllByText(/두 번째 Task/)).toHaveLength(0);
    expect(screen.queryByText(/권한이 없습니다/)).not.toBeInTheDocument();
    expect(screen.getByText('연결된 Task가 있습니다.', { selector: 'aside p' })).toBe(taskSummary);
    expect(taskSummary).toHaveAttribute('title', '연결된 Task가 있습니다.');
    expect(title).toHaveFocus();
    expect(clearLink).toBeInTheDocument();
  });

  it('shows the same link’s title again when a shared read allows it during the Start wait', async () => {
    const server = new FakeSurveyServer();
    const open = deferred<Response>();
    server.onOpen = () => open.promise;
    server.install();
    mountScreen();
    await screen.findByText('TSK-1 · 첫 번째 Task', { selector: 'aside p' });
    await confirmStart();
    await waitFor(() => expect(server.opens).toHaveLength(1));

    const allowed = server.survey.outcome_task_link;
    server.survey.outcome_task_link = makeHiddenLink(LINK_1_ID);
    await refetchSharedSurvey();
    expect(screen.queryByText(/첫 번째 Task/)).not.toBeInTheDocument();

    server.survey.outcome_task_link = allowed;
    await refetchSharedSurvey();
    expect(screen.getByText('TSK-1 · 첫 번째 Task', { selector: 'aside p' })).toBeInTheDocument();
  });

  it('keeps the picked Task title visible through Save and Start', async () => {
    const server = new FakeSurveyServer({ outcome_task_link: null });
    const open = deferred<Response>();
    server.onOpen = () => open.promise;
    provideTaskDetail(server);
    server.install();
    mountScreen();
    await pickSecondTask();
    const settings = screen.getByText('설문 설정').closest('aside');
    if (!settings) throw new Error('Missing Survey settings panel');
    const titleVisible: boolean[] = [];
    const observer = new MutationObserver(() => {
      titleVisible.push(within(settings).queryByText('TSK-2 · 두 번째 Task', { selector: 'p' }) !== null);
    });
    observer.observe(settings, { subtree: true, childList: true, characterData: true, attributes: true });
    try {
      await confirmStart();
      await waitFor(() => expect(server.opens).toHaveLength(1));
      expect(titleVisible).toContain(true);
      expect(titleVisible).not.toContain(false);
    } finally {
      observer.disconnect();
    }
  });
});

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  onBack = vi.fn<() => void>();
  hostSeam = {
    canLink: () => false,
    Link: () => null,
    notifyError: () => {},
    notifySuccess: () => {},
    useTitle: () => {},
    useUnsavedGuard: () => {},
  };
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('G1-G7, G11-G14 and timeout: one Step lock, write answer never cached (#4989)', () => {
  it('G1 (C12): comparison save locks input and closes dialog; typing/reordering/Task changes are ignored and read ends clean', async () => {
    const server = new FakeSurveyServer();
    const holdPut = deferred<Response>();
    server.onPut = (_req, apply) => holdPut.promise.then(() => apply());
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '제목 C' } });

    // Another window saves B at v2.
    server.survey.title = '제목 B';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    fireEvent.click(await screen.findByRole('button', { name: '비교하고 고르기' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '입력한 초안으로 저장' }));

    await waitFor(() => expect(server.puts).toHaveLength(1));
    // Dialog closes immediately when save starts.
    await waitFor(() => expect(screen.queryByTestId('survey-draft-comparison-dialog')).toBeNull());
    // Text input is readOnly (locked), not disabled.
    expect(titleInput).toHaveAttribute('readonly');
    expect(titleInput).not.toBeDisabled();

    // Attempt to type, reorder (button + drag-and-drop), pick Task, and clear Task while locked: nothing changes.
    fireEvent.change(titleInput, { target: { value: '제목 B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Q1 아래로 이동' }));
    const rowQ1 = screen.getByTestId(`survey-question-row-${Q1_ID}`);
    const rowQ2 = screen.getByTestId(`survey-question-row-${Q2_ID}`);
    fireEvent.dragStart(rowQ1, {
      dataTransfer: { effectAllowed: '', setData: vi.fn(), dropEffect: '' },
    });
    fireEvent.dragOver(rowQ2, { dataTransfer: { dropEffect: '' } });
    fireEvent.drop(rowQ2, { dataTransfer: {} });
    const taskCombobox = screen.getByRole('combobox', { name: '효과를 확인할 Task' });
    expect(taskCombobox).toBeDisabled();
    fireEvent.click(taskCombobox);
    fireEvent.click(screen.getByRole('button', { name: 'Task 연결 해제' }));
    expect(titleInput).toHaveValue('제목 C');

    await act(async () => {
      holdPut.resolve(new Response(null, { status: 200 }));
    });
    await waitFor(() => expect(screen.queryByText('저장 중')).toBeNull());
    await waitFor(() => expect(titleInput).not.toHaveAttribute('readonly'));
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());
    expect(titleInput).toHaveValue('제목 C');
    expect(
      screen.getAllByTestId(/^survey-question-row-/).map((el) => el.getAttribute('data-testid')),
    ).toEqual([`survey-question-row-${Q1_ID}`, `survey-question-row-${Q2_ID}`]);
    expect(screen.getAllByText(/TSK-1 · 첫 번째 Task/).length).toBeGreaterThan(0);
  });

  it('C43: the stored Task summary stays on one line after a live rename in the open comparison', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '제목 C' } });
    server.survey.title = '제목 B';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    fireEvent.click(await screen.findByRole('button', { name: '비교하고 고르기' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    const stored = within(within(dialog).getByTestId('comparison-stored-draft'));
    const taskSummary = stored.getByText('TSK-1 · 첫 번째 Task');

    const longTitle = 'A renamed Task with a long title that would wrap across multiple lines in the stored draft column';
    server.survey.outcome_task_link = makeTaskLink(LINK_1_ID, TASK_1_ID, 'TSK-1', longTitle);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    const fullLabel = `TSK-1 · ${longTitle}`;
    expect(screen.getByTestId('survey-draft-comparison-dialog')).toBe(dialog);
    expect(await stored.findByText(fullLabel)).toBe(taskSummary);
    expect(taskSummary).toHaveClass('truncate', 'leading-5');
    expect(taskSummary).toHaveAttribute('title', fullLabel);
  });

  it('G2 (C12): comparison save with question order and lost answer stays locked and settles clean after read', async () => {
    const server = new FakeSurveyServer();
    const holdPut = deferred<undefined>();
    server.onPut = async (_req, apply) => {
      await holdPut.promise;
      apply(); // commits on server, then answer is lost
      throw new TypeError('Failed to fetch');
    };
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');

    // Reorder locally: Q2 before Q1.
    fireEvent.click(screen.getByRole('button', { name: 'Q2 위로 이동' }));

    // Another window saves title B at v2.
    server.survey.title = '제목 B';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    fireEvent.click(await screen.findByRole('button', { name: '비교하고 고르기' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '입력한 초안으로 저장' }));

    await waitFor(() => expect(server.puts).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('survey-draft-comparison-dialog')).toBeNull());

    // Try to reorder back while PUT is held: ignored.
    fireEvent.click(screen.getByRole('button', { name: 'Q1 아래로 이동' }));
    const rowsBefore = screen.getAllByTestId(/^survey-question-row-/);
    expect(rowsBefore.map((el) => el.getAttribute('data-testid'))).toEqual([
      `survey-question-row-${Q2_ID}`,
      `survey-question-row-${Q1_ID}`,
    ]);

    await act(async () => {
      holdPut.resolve(undefined);
    });
    const titleInput = screen.getByLabelText('설문 제목');
    await waitFor(() => expect(titleInput).not.toHaveAttribute('readonly'));
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());
    const rowsAfter = screen.getAllByTestId(/^survey-question-row-/);
    expect(rowsAfter.map((el) => el.getAttribute('data-testid'))).toEqual([
      `survey-question-row-${Q2_ID}`,
      `survey-question-row-${Q1_ID}`,
    ]);
  });

  it('G3 (C13): hidden L1 + lost title save + L2 replaces L1 -> choice is owed and no PUT sends outcome_task_id: null', async () => {
    const server = new FakeSurveyServer({
      outcome_task_link: makeHiddenLink(LINK_1_ID),
    });
    server.onPut = (_req, apply) => {
      apply(); // commits title B with L1 at v2
      // Another operator replaces L1 with hidden L2 at v3 before our GET runs.
      server.survey.outcome_task_link = makeHiddenLink(LINK_2_ID);
      server.bumpVersion();
      throw new TypeError('Failed to fetch');
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '제목 B' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]?.body).not.toHaveProperty('outcome_task_id');
    // Read returns v3 with L2 != baseLinkId L1 -> choice is owed!
    expect(await screen.findByTestId('survey-builder-choice-notice')).toBeInTheDocument();
    expect(server.puts.some((p) => p.body.outcome_task_id === null)).toBe(false);
  });

  it('G4 (C14): late PUT response never brings back withdrawn Task name or rolls back version when follow-up read fails', async () => {
    const server = new FakeSurveyServer();
    const holdPutResponse = deferred<Response>();
    let failNextGet = false;
    server.onPut = (_req, apply) => {
      // Server commits v2 with readable Task TSK-1, then delays delivery of the PUT response.
      const committedResponse = apply();
      return holdPutResponse.promise.then(() => committedResponse);
    };
    server.onGet = () => {
      if (failNextGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    expect(screen.getAllByText(/TSK-1 · 첫 번째 Task/).length).toBeGreaterThan(0);

    fireEvent.change(titleInput, { target: { value: '제목 B' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Advance server to a newer v3 with withdrawn Task access, and let a GET finish at v3.
    server.survey.title = '제목 v3';
    server.survey.outcome_task_link = makeHiddenLink(LINK_1_ID);
    const v3 = server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });
    await waitFor(() => expect(screen.queryAllByText(/TSK-1 · 첫 번째 Task/)).toHaveLength(0));

    // Track every detail-cache write during PUT delivery to prove neither v2 nor withdrawn Task ever appears.
    const seenVersionsDuringDelivery: string[] = [];
    const seenVisibleTasksDuringDelivery: string[] = [];
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        event.query.queryKey[0] === 'surveys' &&
        event.query.queryKey[1] === SURVEY_ID &&
        event.query.queryKey.length === 2
      ) {
        const data = (
          event.query.state.data as { data?: Survey & { outcome_task_link?: EntityLinkDto | null } } | undefined
        )?.data;
        if (data) {
          seenVersionsDuringDelivery.push(data.updated_at);
          if (data.outcome_task_link?.visibility_state === 'allowed') {
            seenVisibleTasksDuringDelivery.push(data.outcome_task_link.target_id);
          }
        }
      }
    });

    // Deliver the older v2 PUT response and fail the follow-up GET.
    failNextGet = true;
    await act(async () => {
      holdPutResponse.resolve(new Response(null, { status: 200 }));
    });
    await screen.findByRole('button', { name: '다시 시도' });
    unsubscribe();

    // Neither cache (during or after delivery) nor screen may roll back to v2 or bring back the withdrawn Task name.
    expect(seenVersionsDuringDelivery.every((v) => v === v3)).toBe(true);
    expect(seenVisibleTasksDuringDelivery).toHaveLength(0);
    const cached = client.getQueryData<{ data: Survey & { outcome_task_link: EntityLinkDto | null } }>([
      'surveys',
      SURVEY_ID,
    ]);
    expect(cached?.data.updated_at).toBe(v3);
    expect(cached?.data.outcome_task_link?.visibility_state).toBe('hidden');
    expect(screen.queryAllByText(/TSK-1 · 첫 번째 Task/)).toHaveLength(0);
  });

  it('G5 (C15): pick T2, save & confirm, withdraw T2, edit description and save -> second PUT omits outcome_task_id and succeeds', async () => {
    const server = new FakeSurveyServer({ outcome_task_link: null });
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');

    // Pick T2 via combobox.
    const combobox = screen.getByLabelText('효과를 확인할 Task');
    fireEvent.click(combobox);
    fireEvent.click(await screen.findByText(/TSK-2 · 두 번째 Task/));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]?.body.outcome_task_id).toBe(TASK_2_ID);
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());

    // Withdraw T2 read access.
    server.survey.outcome_task_link = makeHiddenLink(LINK_2_ID);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });
    await waitFor(() => expect(screen.queryAllByText(/TSK-2 · 두 번째 Task/)).toHaveLength(0));

    // Edit description and save: second PUT must omit outcome_task_id.
    const descInput = screen.getByLabelText('설명 (선택)');
    fireEvent.change(descInput, { target: { value: '수정한 설명' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]?.body).not.toHaveProperty('outcome_task_id');
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());
  });

  it('G6 (C17): comparison open + read fails with newer draft -> both choices locked, retry in dialog, then notice for newer draft', async () => {
    const server = new FakeSurveyServer();
    let failGet = false;
    server.onGet = () => {
      if (failGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '내 제목' } });

    // Another window saves v2.
    server.survey.title = '저장된 제목 v2';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    fireEvent.click(await screen.findByRole('button', { name: '비교하고 고르기' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');

    // Another window saves v3 and our read fails.
    server.survey.title = '저장된 제목 v3';
    server.bumpVersion();
    failGet = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    const useStoredBtn = within(dialog).getByRole('button', { name: '저장된 초안 쓰기' });
    const saveMineBtn = within(dialog).getByRole('button', { name: '입력한 초안으로 저장' });
    expect(useStoredBtn).toHaveAttribute('aria-disabled', 'true');
    expect(saveMineBtn).toHaveAttribute('aria-disabled', 'true');

    // Clicking locked "저장된 초안 쓰기" must NOT drop local edit.
    fireEvent.click(useStoredBtn);
    expect(titleInput).toHaveValue('내 제목');

    // Retry inside the dialog brings v3, closes stale v2 dialog, and keeps choice notice.
    const retryInDialog = await within(dialog).findByRole('button', { name: '다시 시도' });
    failGet = false;
    fireEvent.click(retryInDialog);

    await waitFor(() => expect(screen.queryByTestId('survey-draft-comparison-dialog')).toBeNull());
    expect(screen.getByTestId('survey-builder-choice-notice')).toBeInTheDocument();
    expect(titleInput).toHaveValue('내 제목');
  });

  it('G7 (C17): save mine from comparison with invalid question and with 422 closes dialog and shows reason in editor', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    const promptInput = await screen.findByLabelText('질문 제목');
    fireEvent.change(promptInput, { target: { value: '   ' } });

    // Another window saves v2.
    server.survey.title = '저장된 제목 v2';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    fireEvent.click(await screen.findByRole('button', { name: '비교하고 고르기' }));
    const dialog = await screen.findByTestId('survey-draft-comparison-dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '입력한 초안으로 저장' }));

    // Dialog closes and validation error is visible in editor.
    await waitFor(() => expect(screen.queryByTestId('survey-draft-comparison-dialog')).toBeNull());
    expect(screen.getByText('질문을 입력하세요.')).toBeInTheDocument();
    expect(server.puts).toHaveLength(0);

    // Now fix prompt, but server refuses with 422.
    fireEvent.change(promptInput, { target: { value: '유효한 질문' } });
    server.onPut = () =>
      json({ code: 'validation.failed', message: '서버 검증 실패' }, 422);

    fireEvent.click(await screen.findByRole('button', { name: '비교하고 고르기' }));
    const dialog2 = await screen.findByTestId('survey-draft-comparison-dialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: '입력한 초안으로 저장' }));

    await waitFor(() => expect(screen.queryByTestId('survey-draft-comparison-dialog')).toBeNull());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(await screen.findByRole('alert')).toHaveTextContent(/입력|올바르지/);
  });

  it('G11 (C18): focus returns to editor when notice opener is removed, to Save when opened from Save, and to opener on Cancel', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '내 제목' } });

    server.survey.title = '다른 창 제목';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    // 1. Open from notice button, then Cancel -> focus returns to notice button.
    const noticeBtn = await screen.findByRole('button', { name: '비교하고 고르기' });
    noticeBtn.focus();
    fireEvent.click(noticeBtn);
    const dialog1 = await screen.findByTestId('survey-draft-comparison-dialog');
    fireEvent.click(within(dialog1).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(noticeBtn).toHaveFocus());

    // 2. Open from notice button, choose stored -> notice disappears -> focus goes to editor.
    noticeBtn.focus();
    fireEvent.click(noticeBtn);
    const dialog2 = await screen.findByTestId('survey-draft-comparison-dialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: '저장된 초안 쓰기' }));
    await waitFor(() => expect(screen.getByTestId('survey-builder')).toHaveFocus());

    // 3. Make another conflict, open from Save button, choose stored -> focus returns to Save button.
    fireEvent.change(titleInput, { target: { value: '다시 수정한 제목' } });
    server.survey.title = '또 다른 창 제목';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });
    const saveBtn = screen.getByRole('button', { name: '초안 저장' });
    saveBtn.focus();
    fireEvent.click(saveBtn);
    const dialog3 = await screen.findByTestId('survey-draft-comparison-dialog');
    fireEvent.click(within(dialog3).getByRole('button', { name: '저장된 초안 쓰기' }));
    await waitFor(() => expect(saveBtn).toHaveFocus());
  });

  it('G12: save followed by failing reads keeps text read-only and copyable, and retry unlocks it', async () => {
    const server = new FakeSurveyServer();
    let failGet = false;
    server.onPut = (_req, apply) => {
      failGet = true;
      return apply();
    };
    server.onGet = () => {
      if (failGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '저장한 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    const retryBtn = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.getByText('저장됐는지 확인하지 못했습니다')).toBeInTheDocument();
    expect(within(screen.getByRole('alert')).getByText('저장됐는지 확인하지 못했습니다')).toBeVisible();
    expect(within(screen.getByTestId('survey-builder-toolbar')).queryByText('저장됐는지 확인하지 못했습니다'))
      .not.toBeInTheDocument();
    expect(titleInput).toHaveValue('저장한 제목');
    expect(titleInput).toHaveAttribute('readonly');
    expect(titleInput).not.toBeDisabled();

    // Retry succeeds -> unlocks and settles clean.
    failGet = false;
    fireEvent.click(retryBtn);
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
    await waitFor(() => expect(titleInput).not.toHaveAttribute('readonly'));
    expect(titleInput).toHaveValue('저장한 제목');
  });

  it('G13: lost save at same version, unlock, type old value back -> stays unsaved', async () => {
    const server = new FakeSurveyServer();
    server.onPut = () => {
      throw new TypeError('Failed to fetch');
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '제목 C' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(server.puts).toHaveLength(1));
    await waitFor(() => expect(titleInput).not.toHaveAttribute('readonly'));

    // Type original value back -> must remain unsaved because earlier save may still land.
    fireEvent.change(titleInput, { target: { value: '제목 A' } });
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
  });

  it('G14: Save + Start with a lost answer that was stored sends POST only after read, for that version', async () => {
    const server = new FakeSurveyServer();
    const holdGet = deferred<Response>();
    const getStarted = deferred<undefined>();
    let holdPostPutGet = false;
    server.onPut = (_req, apply) => {
      apply(); // commits at v2
      holdPostPutGet = true;
      throw new TypeError('Failed to fetch');
    };
    server.onGet = () => {
      if (holdPostPutGet) {
        getStarted.resolve(undefined);
        return holdGet.promise.then(() => json(structuredClone(server.survey), 200));
      }
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '시작할 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));

    await waitFor(() => expect(server.puts).toHaveLength(1));
    await getStarted.promise;
    // Before the confirming read finishes: dialog is closed, input is locked, POST has NOT fired.
    expect(screen.queryByTestId('survey-open-confirmation')).toBeNull();
    expect(titleInput).toHaveAttribute('readonly');
    expect(server.opens).toHaveLength(0);

    holdPostPutGet = false;
    await act(async () => {
      holdGet.resolve(new Response(null, { status: 200 }));
    });

    await waitFor(() => expect(server.opens).toHaveLength(1));
    expect(server.opens[0]?.ifMatch).toBe(server.versionTimestamp(2));
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('aborts a hanging Save after timeout, enters confirming read path, recovers on retry, and allows full exit via Back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const server = new FakeSurveyServer();
    let failNextGet = false;
    server.onPut = (req) =>
      new Promise<Response>((_resolve, reject) => {
        failNextGet = true;
        req.signal?.addEventListener('abort', () => {
          reject(req.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        });
      });
    server.onGet = () => {
      if (failNextGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    const titleInput = screen.getByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '응답 없는 저장' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(server.puts).toHaveLength(1);
    expect(titleInput).toHaveAttribute('readonly');
    expect(titleInput).not.toBeDisabled();

    // Advance past the write timeout -> PUT aborts, enters confirming read, read fails -> retry shown.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    const retryBtn = screen.getByRole('button', { name: '다시 시도' });
    expect(screen.getByText('저장됐는지 확인하지 못했습니다')).toBeInTheDocument();

    // Retry recovers and unlocks.
    failNextGet = false;
    fireEvent.click(retryBtn);
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    expect(titleInput).not.toHaveAttribute('readonly');
    expect(titleInput).toHaveValue('응답 없는 저장');

    // Person can also leave completely via Back while dirty.
    fireEvent.click(screen.getByRole('button', { name: '뒤로' }));
    expect(screen.getByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '이동' }));
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('aborts a hanging Start after timeout, keeps lock/copy in page, and leaves once when Back unmounts the owner', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const server = new FakeSurveyServer();
    let failNextGet = false;
    server.onOpen = (req) =>
      new Promise<Response>((_resolve, reject) => {
        failNextGet = true;
        req.signal?.addEventListener('abort', () => {
          reject(req.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        });
      });
    server.onGet = () => {
      if (failNextGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    let rendered: ReturnType<typeof mountScreen> | null = null;
    onBack.mockImplementation(() => {
      rendered?.unmount();
    });
    rendered = mountScreen();
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    const titleInput = screen.getByLabelText('설문 제목');
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = screen.getByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(server.opens).toHaveLength(1);
    expect(screen.queryByTestId('survey-open-confirmation')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(screen.getByRole('button', { name: '다시 확인' })).toBeInTheDocument();
    expect(screen.getAllByText('시작됐는지 확인하지 못했습니다').length).toBeGreaterThan(0);
    expect(titleInput).toHaveAttribute('readonly');
    expect(titleInput).not.toBeDisabled();
    titleInput.focus();
    expect(titleInput).toHaveFocus();

    const retry = deferred<Response>();
    const getsBeforeRetry = server.gets;
    server.onGet = () => retry.promise;
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    expect(server.gets).toBe(getsBeforeRetry + 1);

    // Leave with a retry already in flight, then deliver its successful answer.
    fireEvent.click(screen.getByRole('button', { name: '뒤로' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    server.survey.status = 'open';
    server.survey.opened_at = server.bumpVersion();
    const lateAnswer = json(server.survey, 200);
    const readBody = vi.spyOn(lateAnswer, 'text');
    const publishedOpen = vi.fn();
    const key = ['surveys', SURVEY_ID];
    const unsubscribe = client.getQueryCache().subscribe(() => {
      if (client.getQueryData<{ data: Survey }>(key)?.data.status === 'open') publishedOpen();
    });
    await act(async () => {
      retry.resolve(lateAnswer);
      await vi.runOnlyPendingTimersAsync();
    });
    unsubscribe();
    expect(readBody).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(publishedOpen).not.toHaveBeenCalled();
  });

  it('aborts a hanging Start after timeout and recovers once on Retry when staying in the owner', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const server = new FakeSurveyServer();
    let failNextGet = false;
    server.onOpen = (req) =>
      new Promise<Response>((_resolve, reject) => {
        failNextGet = true;
        req.signal?.addEventListener('abort', () => {
          reject(req.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        });
      });
    server.onGet = () => {
      if (failNextGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = screen.getByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(server.opens).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    const checkAgainBtn = screen.getByRole('button', { name: '다시 확인' });
    expect(onBack).not.toHaveBeenCalled();

    // Staying in the owner and retrying recovers with exactly one return on confirmation.
    server.survey.status = 'open';
    server.survey.opened_at = server.bumpVersion();
    failNextGet = false;
    fireEvent.click(checkAgainBtn);
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('Start ignores its POST answer and returns to the list only after confirming read shows open', async () => {
    const server = new FakeSurveyServer();
    const holdPostOpenGet = deferred<Response>();
    const getStarted = deferred<undefined>();
    let holdGets = false;
    server.onOpen = (_req, apply) => {
      holdGets = true;
      return apply(); // returns 200 immediately
    };
    server.onGet = () => {
      if (holdGets) {
        getStarted.resolve(undefined);
        return holdPostOpenGet.promise.then(() => json(structuredClone(server.survey), 200));
      }
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));

    await waitFor(() => expect(server.opens).toHaveLength(1));
    await getStarted.promise;
    // Confirming GET is in flight: onBack must NOT have been called yet!
    expect(screen.getByText('시작됐는지 확인하는 중')).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();

    holdGets = false;
    await act(async () => {
      holdPostOpenGet.resolve(new Response(null, { status: 200 }));
    });
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });
});
