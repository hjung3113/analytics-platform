import { ApiError } from '../../../../lib/api/types';
import { MS_1, S1, installSurveysFetch } from '../../__tests__/surveys-seam-fixtures';
import { type HostSeam, HostSeamProvider } from '../../../../lib/host/host-seam';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { retireRefusedAnswers } from '../../../../lib/query/refused-read';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityLinkDto } from '@ap/feature-shared';
import { surveyKeys } from '../../hooks/useSurveys';
import { recordSurveyReadDenialError } from '../../policy/resultsReadDenial';
import type { Survey, SurveyQuestion } from '../../types';
import { SurveyBuilderScreen } from '../SurveyBuilderScreen';

const SURVEY_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const Q1_ID = '11111111-1111-4111-8111-111111111201';
const Q2_ID = '22222222-2222-4222-8222-222222222202';
const TASK_1_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11';
const TASK_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa12';
const LINK_1_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb11';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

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

function makeTextQuestion(id: string, prompt: string, sortOrder: number): SurveyQuestion {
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

type RecordedPut = {
  ifMatch: string | null;
  body: {
    title: string;
    description: string | null;
    questions: Array<{
      id: string;
      kind: SurveyQuestion['kind'];
      prompt: string;
      is_required?: boolean;
      options?: Array<{ key: string; label: string }> | null;
    }>;
    outcome_task_id?: string | null;
  };
};

type RecordedOpen = {
  ifMatch: string | null;
};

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
  onTaskList: ((url: URL) => Promise<Response> | Response) | null = null;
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
      questions: [
        makeChoiceQuestion(Q1_ID, '첫 질문', 0, [
          { key: 'opt-1', label: '옵션 하나' },
          { key: 'opt-2', label: '옵션 둘' },
        ]),
        makeTextQuestion(Q2_ID, '둘째 질문', 1),
      ],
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
      rating_min: null,
      rating_max: null,
      rating_low_label: null,
      rating_high_label: null,
      sort_order: index,
      branch_depth: 0,
      branch_parent_question_id: null,
      branch_trigger_option_key: null,
    }));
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
            body: JSON.parse(String(init?.body ?? '{}')) as RecordedPut['body'],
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
          if (this.onTaskList) return await this.onTaskList(url);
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

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  retireRefusedAnswers(client);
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
  vi.unstubAllGlobals();
});

describe('H1-H10, H12: one-activity rule for Start, opening, C22, C23, C24, C26 (#4989)', () => {
  it('H1 (C19): confirm Start and hold POST -> dialog closes, text is readOnly and focusable, Back leaves', async () => {
    const server = new FakeSurveyServer();
    const holdOpen = deferred<Response>();
    server.onOpen = (_req, apply) => holdOpen.promise.then(() => apply());
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));

    await waitFor(() => expect(server.opens).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('survey-open-confirmation')).toBeNull());
    expect(screen.getByText('설문을 시작하는 중')).toBeInTheDocument();

    expect(titleInput).toHaveAttribute('readonly');
    expect(titleInput).not.toBeDisabled();
    titleInput.focus();
    expect(titleInput).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: '뒤로' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('H2 (C19): POST lost, read fails, Escape keeps lock, no failed text, retry with open leaves once', async () => {
    const server = new FakeSurveyServer();
    let failGet = false;
    server.onOpen = (_req, apply) => {
      apply(); // opens on server, answer lost
      failGet = true;
      throw new TypeError('Failed to fetch');
    };
    server.onGet = () => {
      if (failGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));

    await waitFor(() => expect(server.opens).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('survey-open-confirmation')).toBeNull());

    const checkAgainBtn = await screen.findByRole('button', { name: '다시 확인' });
    expect(screen.getByText('시작됐는지 확인하지 못했습니다')).toBeVisible();
    expect(within(screen.getByTestId('survey-builder-toolbar')).queryByText('시작됐는지 확인하지 못했습니다'))
      .not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('실패');
    expect(titleInput).toHaveAttribute('readonly');

    // Escape must NOT unlock.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(titleInput).toHaveAttribute('readonly');
    fireEvent.change(titleInput, { target: { value: '잠금 중 입력' } });
    expect(titleInput).toHaveValue('제목 A');

    // Retry succeeds with open -> leaves once.
    failGet = false;
    fireEvent.click(checkAgainBtn);
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('H3 (C20): warm cache reopen holds GET -> no editor during hold or 503, opens with new text on retry', async () => {
    const server = new FakeSurveyServer();
    server.install();

    const firstView = mountScreen();
    expect(await screen.findByLabelText('설문 제목')).toHaveValue('제목 A');
    firstView.unmount();

    // Another window updates title to '새 제목', and reopen GET is held then 503.
    server.survey.title = '새 제목';
    server.bumpVersion();
    const holdGet = deferred<Response>();
    let phase: 'hold' | 'ok' = 'hold';
    server.onGet = () => {
      if (phase === 'hold') return holdGet.promise;
      return json(structuredClone(server.survey), 200);
    };

    mountScreen();
    // Must not admit the editor from the warm cache while GET is held.
    expect(screen.queryByTestId('survey-builder')).toBeNull();
    expect(screen.getByText('불러오는 중…')).toBeInTheDocument();

    // Fail the held GET with 503 -> still no editor, shows load-failed + retry.
    await act(async () => {
      holdGet.resolve(json({ code: 'internal.unexpected', message: 'boom' }, 503));
    });
    const retryBtn = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.queryByTestId('survey-builder')).toBeNull();

    // Retry succeeds -> editor opens with new text.
    phase = 'ok';
    fireEvent.click(retryBtn);
    expect(await screen.findByLabelText('설문 제목')).toHaveValue('새 제목');
  });

  it('H4 (C21): unsaved Start confirmed -> open Preview -> release read -> one POST for saved version, no dialog, leaves after Preview closes', async () => {
    const server = new FakeSurveyServer();
    const holdSaveGet = deferred<Response>();
    let holdNextGet = false;
    server.onPut = (_req, apply) => {
      holdNextGet = true;
      return apply();
    };
    server.onGet = () => {
      if (holdNextGet) {
        holdNextGet = false;
        return holdSaveGet.promise.then(() => json(structuredClone(server.survey), 200));
      }
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '저장 후 시작 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));

    // Ask first -> confirm.
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('survey-open-confirmation')).toBeNull());

    // Open Preview while save confirming GET is held.
    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // Release save confirming GET -> POST fires for v2, no Start dialog opens, does not leave while Preview is open.
    const openGetFinished = deferred<undefined>();
    const prevOnGet = server.onGet;
    server.onGet = async () => {
      const res = prevOnGet ? await prevOnGet() : json(structuredClone(server.survey), 200);
      if (server.opens.length > 0 && server.survey.status === 'open') {
        openGetFinished.resolve(undefined);
      }
      return res;
    };
    await act(async () => {
      holdSaveGet.resolve(new Response(null, { status: 200 }));
    });
    await waitFor(() => expect(server.opens).toHaveLength(1));
    expect(server.opens[0]?.ifMatch).toBe(server.versionTimestamp(2));
    expect(screen.queryByTestId('survey-open-confirmation')).toBeNull();
    // Wait until the confirming open GET has actually completed while Preview is still open.
    await openGetFinished.promise;
    await waitFor(() => {
      const queryState = client.getQueryState<{ data: Survey }>(surveyKeys.detail(SURVEY_ID));
      expect(queryState?.data?.data.status).toBe('open');
      expect(queryState?.fetchStatus).toBe('idle');
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();

    // Close Preview -> leaves once.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('H5 (C21): unsaved Start confirmed -> press Back while PUT held -> leave prompt stays, no POST, notice after stay', async () => {
    const server = new FakeSurveyServer();
    const holdPut = deferred<Response>();
    server.onPut = (_req, apply) => holdPut.promise.then(() => apply());
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '뒤로 갈 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Press Back while PUT is held -> leave prompt opens.
    fireEvent.click(screen.getByRole('button', { name: '뒤로' }));
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();

    // Release PUT -> save settles clean, NO POST, leave prompt stays open.
    await act(async () => {
      holdPut.resolve(new Response(null, { status: 200 }));
    });
    await waitFor(() => expect(server.gets).toBeGreaterThanOrEqual(2));
    expect(server.opens).toHaveLength(0);
    expect(screen.getByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();

    // Stay on page -> notice explains why and says «설문은 시작하지 않았습니다».
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByText('변경사항이 저장되지 않았습니다')).toBeNull());
    expect(screen.getByText(/설문은 시작하지 않았습니다/)).toBeInTheDocument();
    expect(server.opens).toHaveLength(0);
  });

  it('H6: unsaved Start confirmed -> confirming read fails -> retry succeeds -> clean, no POST, notice shown', async () => {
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
    fireEvent.change(titleInput, { target: { value: '읽기 실패 후 재시도 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));

    const retryBtn = await screen.findByRole('button', { name: '다시 시도' });
    expect(titleInput).toHaveAttribute('readonly');

    failGet = false;
    fireEvent.click(retryBtn);
    await waitFor(() => expect(titleInput).not.toHaveAttribute('readonly'));
    expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull();
    expect(server.opens).toHaveLength(0);
    expect(screen.getByText(/설문은 시작하지 않았습니다/)).toBeInTheDocument();
  });

  it('H7: unsaved Start confirmed -> another window saves before read -> choice owed, no POST, notice shown', async () => {
    const server = new FakeSurveyServer();
    server.onPut = () => {
      server.survey.title = '다른 창 저장 제목';
      server.bumpVersion();
      return json(
        { code: 'conflict.stale_write', message: 'stale', detail: { current_updated_at: server.survey.updated_at } },
        409,
      );
    };
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '내 제목' } });
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));

    expect(await screen.findByTestId('survey-builder-choice-notice')).toBeInTheDocument();
    expect(server.opens).toHaveLength(0);
    expect(screen.getByText(/설문은 시작하지 않았습니다/)).toBeInTheDocument();
  });

  it.each([
    ['422 rejection', '422', true],
    ['409 stale_write', '409', false],
    ['lost network answer', 'lost', false],
  ] as const)(
    'H8 (C23): %s then v3 -> choice owed and rejection visible=%s',
    async (_label, mode, expectReason) => {
      const server = new FakeSurveyServer();
      server.onPut = () => {
        server.survey.title = '다른 창 v3 제목';
        server.bumpVersion();
        if (mode === '422') {
          return json({ code: 'validation.failed', message: 'Task 권한 없음' }, 422);
        }
        if (mode === '409') {
          return json(
            { code: 'conflict.stale_write', message: 'stale', detail: { current_updated_at: server.survey.updated_at } },
            409,
          );
        }
        throw new TypeError('Failed to fetch');
      };
      server.install();

      mountScreen();
      const titleInput = await screen.findByLabelText('설문 제목');
      fireEvent.change(titleInput, { target: { value: '내 제목' } });
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

      await waitFor(() => expect(server.puts).toHaveLength(1));
      expect(await screen.findByTestId('survey-builder-choice-notice')).toBeInTheDocument();

      const alerts = screen
        .getAllByRole('alert')
        .filter((el) => el.getAttribute('data-testid') !== 'survey-builder-choice-notice');
      const hasRejectionAlert = alerts.some((el) => /입력|올바르지|저장하지 못/.test(el.textContent ?? ''));
      expect(hasRejectionAlert).toBe(expectReason);
    },
  );

  it.each([403, 200, 503])('C2/C3/C4: exact Task 403 and list %i keep the saved title and report each read in the picker', async (listStatus) => {
    const server = new FakeSurveyServer();
    const denyTaskRead = () => json({
      code: 'permission.denied',
      message: 'forbidden',
      detail: { reason: 'role_required' },
    }, 403);
    server.onTaskGet = denyTaskRead;
    server.onTaskList = () => {
      if (listStatus === 403) return denyTaskRead();
      if (listStatus === 503) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json({ items: [], page: { has_more: false, total: 0 } });
    };
    server.install();

    mountScreen();
    const savedTitle = await screen.findByText('TSK-1 · 첫 번째 Task', { selector: 'aside p' });
    await waitFor(() => expect(client.getQueryState(['task', TASK_1_ID])?.status).toBe('error'));
    const combobox = screen.getByRole('combobox', { name: '효과를 확인할 Task' });
    const loadError = 'Task 연결 정보를 불러오지 못했습니다.';
    const rejected = '선택한 Task를 연결할 수 없습니다. 권한 또는 시스템을 확인하세요.';
    const savedReadRefused = '기존 연결은 그대로 유지됩니다. 이 Task를 볼 권한이 없습니다.';
    const searchError = 'Task 검색 결과를 불러오지 못했습니다.';
    expect(combobox).toHaveTextContent('TSK-1 · 첫 번째 Task');
    expect(savedTitle).toBeVisible();
    expect(screen.queryByText(loadError)).not.toBeInTheDocument();
    expect(screen.queryByText(rejected)).not.toBeInTheDocument();

    fireEvent.click(combobox);
    if (listStatus === 200) {
      expect(await screen.findByText('검색 결과가 없습니다.')).toHaveAttribute('role', 'status');
    } else {
      expect(await screen.findByText(searchError)).toHaveAttribute('role', 'alert');
    }
    expect(await screen.findByText(savedReadRefused)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(rejected)).not.toBeInTheDocument();
    expect(within(screen.getByRole('listbox')).queryByRole('option')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByPlaceholderText('Task 검색…'), { key: 'Escape' });
    expect(screen.queryByText(savedReadRefused)).not.toBeInTheDocument();
    expect(combobox).toHaveTextContent('TSK-1 · 첫 번째 Task');
    expect(savedTitle).toBeVisible();
  });

  it('H9 (C22): warm Task list -> pick T2 -> hold exact GET then 503 -> trigger never shows T2 name or 선택 안 함', async () => {
    const server = new FakeSurveyServer({ outcome_task_link: null });
    const holdTaskGet = deferred<Response>();
    server.onTaskGet = (id) => {
      if (id === TASK_2_ID) return holdTaskGet.promise;
      return json({ code: 'not_found.record', message: 'not found' }, 404);
    };
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');

    const combobox = screen.getByRole('combobox', { name: '효과를 확인할 Task' });
    fireEvent.click(combobox);
    fireEvent.click(await screen.findByText(/TSK-2 · 두 번째 Task/));

    // While exact GET is held: trigger must not show T2's name and must not say '선택 안 함'.
    expect(combobox.textContent).not.toContain('TSK-2');
    expect(combobox.textContent).not.toContain('두 번째 Task');
    expect(combobox.textContent).not.toContain('선택 안 함');

    // Exact GET fails with 503: still must not show T2's name or '선택 안 함'.
    await act(async () => {
      holdTaskGet.resolve(json({ code: 'internal.unexpected', message: 'boom' }, 503));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument());
    expect(combobox.textContent).not.toContain('TSK-2');
    expect(combobox.textContent).not.toContain('두 번째 Task');
    expect(combobox.textContent).not.toContain('선택 안 함');
  });

  it('H10 (C24): unsaved prompt and option when survey opened elsewhere stay readOnly & focusable; focus stays then moves to editor on discard', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    const promptInput = await screen.findByLabelText('질문 제목');
    const option1Input = screen.getByLabelText('옵션 1');
    fireEvent.change(promptInput, { target: { value: '미저장 질문' } });
    fireEvent.change(option1Input, { target: { value: '미저장 옵션' } });
    promptInput.focus();
    expect(promptInput).toHaveFocus();

    // Another window opens the survey.
    server.survey.status = 'open';
    server.survey.opened_at = server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['surveys', SURVEY_ID], exact: true });
    });

    await screen.findByRole('button', { name: '저장된 설문 보기' });
    // Focus stays on promptInput; both prompt and option are readOnly (not disabled) and focusable.
    expect(promptInput).toHaveFocus();
    expect(promptInput).not.toBeDisabled();
    expect(promptInput).toHaveAttribute('readonly');
    expect(option1Input).not.toBeDisabled();
    expect(option1Input).toHaveAttribute('readonly');
    option1Input.focus();
    expect(option1Input).toHaveFocus();

    // Clicking «저장된 설문 보기» moves focus to editor container.
    const viewStoredBtn = screen.getByRole('button', { name: '저장된 설문 보기' });
    viewStoredBtn.focus();
    fireEvent.click(viewStoredBtn);
    await waitFor(() => expect(screen.getByTestId('survey-builder')).toHaveFocus());
  });

  it('H12 (C26): Start answers 200 -> no survey body stored in mutation cache', async () => {
    const server = new FakeSurveyServer();
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));

    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    const writeMutations = client
      .getMutationCache()
      .findAll({ mutationKey: surveyKeys.write(SURVEY_ID) });
    expect(writeMutations.length).toBeGreaterThan(0);
    for (const mutation of writeMutations) {
      expect(mutation.state.data).toBeUndefined();
    }
  });

  it('C31: confirmation survives a refresh started by the cache success notification', async () => {
    const server = new FakeSurveyServer();
    const holdPost = deferred<Response>();
    server.onOpen = (_req, apply) => holdPost.promise.then(apply);
    server.install();
    mountScreen();
    await screen.findByTestId('survey-builder');

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    fireEvent.click(within(await screen.findByTestId('survey-open-confirmation')).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.opens).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
    await screen.findByRole('dialog');

    const key = surveyKeys.detail(SURVEY_ID);
    const refreshed = deferred<undefined>();
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (event.query !== client.getQueryCache().find({ queryKey: key, exact: true })) return;
      unsubscribe();
      server.onGet = () => json({ code: 'internal.unexpected', message: 'boom' }, 503);
      void client.refetchQueries({ queryKey: key, exact: true }).then(() => refreshed.resolve(undefined));
    });
    await act(async () => {
      holdPost.resolve(new Response(null, { status: 200 }));
      await refreshed.promise;
    });
    expect(client.getQueryState(key)?.status).toBe('error');
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('C31: a background success after failed confirmation cannot send Start', async () => {
    const server = new FakeSurveyServer();
    const answer = deferred<Response>();
    server.onPut = (_request, apply) => {
      const written = apply();
      server.onGet = () => answer.promise;
      return written;
    };
    server.install();
    mountScreen();
    fireEvent.change(await screen.findByLabelText('설문 제목'), { target: { value: '확인할 초안' } });
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    fireEvent.click(within(await screen.findByTestId('survey-open-confirmation')).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.gets).toBe(2));

    const key = surveyKeys.detail(SURVEY_ID);
    await act(async () => {
      answer.resolve(json({ code: 'internal.unexpected', message: 'boom' }, 503));
      // Let the request settle without letting React commit the failure.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      server.onGet = null;
      await client.refetchQueries({ queryKey: key, exact: true });
    });
    expect(server.opens).toHaveLength(0);
    expect(screen.getByLabelText('설문 제목')).toHaveAttribute('readonly');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.getByLabelText('설문 제목')).not.toHaveAttribute('readonly'));
    expect(server.opens).toHaveLength(0);
  });

  it('C31: a GET already running during the write cannot stand in for its confirmation', async () => {
    const server = new FakeSurveyServer();
    const holdPut = deferred<Response>();
    const olderGet = deferred<Response>();
    const confirmingGet = deferred<Response>();
    server.onPut = (_req, apply) => holdPut.promise.then(apply);
    server.install();
    mountScreen();
    fireEvent.change(await screen.findByLabelText('설문 제목'), { target: { value: '새 초안' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    const key = surveyKeys.detail(SURVEY_ID);
    const previous = structuredClone(server.survey);
    server.onGet = () => olderGet.promise;
    void client.refetchQueries({ queryKey: key, exact: true });
    await waitFor(() => expect(server.gets).toBe(2));
    server.onGet = () => confirmingGet.promise;
    await act(async () => holdPut.resolve(new Response(null, { status: 200 })));
    await waitFor(() => expect(server.gets).toBe(3));

    // Keep a second shared refresh running while the dedicated read publishes.
    const refreshGet = deferred<Response>();
    server.onGet = () => refreshGet.promise;
    const refresh = client.refetchQueries({ queryKey: key, exact: true });
    await waitFor(() => expect(server.gets).toBe(4));
    await act(async () => olderGet.resolve(json(previous, 200)));
    expect(screen.getByLabelText('설문 제목')).toHaveAttribute('readonly');

    await act(async () => confirmingGet.resolve(json(server.survey, 200)));
    await waitFor(() => expect(screen.getByLabelText('설문 제목')).not.toHaveAttribute('readonly'));
    await act(async () => {
      refreshGet.resolve(json(previous, 200));
      await refresh;
    });
    expect(client.getQueryData<{ data: Survey }>(key)?.data.title).toBe('새 초안');
  });

  it('C38: a shared open read preserves the focused draft fields until Start is confirmed', async () => {
    const server = new FakeSurveyServer();
    const confirmation = deferred<Response>();
    server.install();
    mountScreen();
    const title = await screen.findByLabelText('설문 제목');
    const description = screen.getByLabelText('설명 (선택)');
    server.onGet = () => confirmation.promise;

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    fireEvent.click(within(await screen.findByTestId('survey-open-confirmation')).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.gets).toBe(2));
    await waitFor(() => expect(screen.queryByTestId('survey-open-confirmation')).toBeNull());
    expect(title).toHaveAttribute('readonly');
    description.focus();
    expect(description).toHaveFocus();

    const queryKey = surveyKeys.detail(SURVEY_ID);
    server.onGet = null;
    await act(async () => {
      await client.refetchQueries({ queryKey, exact: true });
    });
    expect(client.getQueryData<{ data: Survey }>(queryKey)?.data.status).toBe('open');
    const toolbar = within(screen.getByTestId('survey-builder-toolbar'));
    expect(toolbar.getByText('초안', { exact: true })).toBeInTheDocument();
    expect(screen.getByLabelText('설문 제목')).toBe(title);
    expect(screen.getByLabelText('설명 (선택)')).toBe(description);
    expect(description).toHaveFocus();

    await act(async () => confirmation.resolve(json({ code: 'internal.unexpected', message: 'boom' }, 503)));
    expect(within(screen.getByRole('alert')).getByText('시작됐는지 확인하지 못했습니다')).toBeInTheDocument();
    expect(toolbar.getByText('초안', { exact: true })).toBeInTheDocument();
    expect(screen.getByLabelText('설문 제목')).toBe(title);
    expect(screen.getByLabelText('설명 (선택)')).toBe(description);
    expect(description).toHaveFocus();
    expect(onBack).not.toHaveBeenCalled();
  });

  it('C38: a shared draft is reconciled when Save returns to editing', async () => {
    const server = new FakeSurveyServer();
    const confirmation = deferred<Response>();
    server.onPut = () => json({ code: 'conflict.stale_write', message: 'stale' }, 409);
    server.install();
    mountScreen();
    const title = await screen.findByLabelText('설문 제목');
    const previous = structuredClone(server.survey);
    server.onGet = () => confirmation.promise;
    fireEvent.change(title, { target: { value: '수정한 제목' } });
    const save = screen.getByRole('button', { name: '초안 저장' });
    fireEvent.click(save);
    await waitFor(() => expect(server.gets).toBe(2));

    server.onGet = null;
    server.survey.title = '수정한 제목';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: surveyKeys.detail(SURVEY_ID), exact: true });
    });
    expect(title).toHaveAttribute('readonly');

    await act(async () => confirmation.resolve(json(previous)));
    await waitFor(() => expect(title).not.toHaveAttribute('readonly'));
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: '비교하고 고르기' })).toBeNull();
  });

  it('C38: a shared Survey refusal ends Start before its late confirmation can publish', async () => {
    const server = new FakeSurveyServer();
    const confirmation = deferred<Response>();
    server.install();
    mountScreen();
    await screen.findByTestId('survey-builder');
    server.onGet = () => confirmation.promise;
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    fireEvent.click(within(await screen.findByTestId('survey-open-confirmation')).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.gets).toBe(2));

    const queryKey = surveyKeys.detail(SURVEY_ID);
    server.onGet = () => json({ code: 'permission.denied', message: 'forbidden' }, 403);
    await act(async () => {
      await client.refetchQueries({ queryKey, exact: true });
      confirmation.resolve(json(server.survey));
    });
    expect(await screen.findByText('설문을 찾을 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-builder')).toBeNull();
    expect(client.getQueryData(queryKey)).toBeUndefined();
    expect(onBack).not.toHaveBeenCalled();
  });

  it('C38: a Results read denial does not turn a successful Start confirmation into a failure', async () => {
    const server = new FakeSurveyServer();
    const confirmation = deferred<Response>();
    server.install();
    mountScreen();
    await screen.findByTestId('survey-builder');
    server.onGet = () => confirmation.promise;
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    fireEvent.click(within(await screen.findByTestId('survey-open-confirmation')).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.gets).toBe(2));

    await act(async () => {
      recordSurveyReadDenialError(client, SURVEY_ID, new ApiError(403, {
        code: 'permission.denied',
        message: 'forbidden',
      }));
      confirmation.resolve(json(server.survey));
    });
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('C33: comparison is withheld while Save and its confirming read are held', async () => {
    const server = new FakeSurveyServer();
    const holdPut = deferred<Response>();
    const confirmation = deferred<Response>();
    server.onPut = () => holdPut.promise;
    server.install();
    mountScreen();
    fireEvent.change(await screen.findByLabelText('설문 제목'), { target: { value: '내 초안' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));

    server.survey.title = '다른 초안';
    server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: surveyKeys.detail(SURVEY_ID), exact: true });
    });
    expect(screen.queryByRole('button', { name: '비교하고 고르기' })).toBeNull();

    server.onGet = () => confirmation.promise;
    await act(async () => holdPut.resolve(json({ code: 'conflict.stale_write', message: 'stale' }, 409)));
    await waitFor(() => expect(server.gets).toBe(3));
    expect(screen.queryByRole('button', { name: '비교하고 고르기' })).toBeNull();
    await act(async () => confirmation.resolve(json(server.survey, 200)));
    expect(await screen.findByRole('button', { name: '비교하고 고르기' })).toBeEnabled();
  });

  it('C27: Start confirmed behind Preview survives a later failed refresh and leaves once when Preview closes', async () => {
    const server = new FakeSurveyServer();
    const holdPost = deferred<Response>();
    let failGet = false;
    server.onOpen = (_req, apply) => holdPost.promise.then(() => apply());
    server.onGet = () => {
      if (failGet) return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      return json(structuredClone(server.survey), 200);
    };
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.opens).toHaveLength(1));

    // Open Preview while POST is held.
    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // Release POST and wait for confirming GET to settle as open.
    await act(async () => {
      holdPost.resolve(new Response(null, { status: 200 }));
    });
    await waitFor(() => {
      const qs = client.getQueryState<{ data: Survey }>(surveyKeys.detail(SURVEY_ID));
      expect(qs?.data?.data.status).toBe('open');
      expect(qs?.fetchStatus).toBe('idle');
    });
    expect(onBack).not.toHaveBeenCalled();

    // Trigger another detail refresh that fails with 503 while Preview is still open.
    failGet = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: surveyKeys.detail(SURVEY_ID), exact: true });
    });
    await waitFor(() => {
      const qs = client.getQueryState(surveyKeys.detail(SURVEY_ID));
      expect(qs?.status).toBe('error');
    });
    expect(onBack).not.toHaveBeenCalled();

    // Close Preview -> must still leave once.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('C27 (closed): Start confirmed behind Preview survives a later closed refresh and leaves once when Preview closes', async () => {
    const server = new FakeSurveyServer();
    const holdPost = deferred<Response>();
    server.onOpen = (_req, apply) => holdPost.promise.then(() => apply());
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(server.opens).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    await act(async () => {
      holdPost.resolve(new Response(null, { status: 200 }));
    });
    await waitFor(() => {
      const qs = client.getQueryState<{ data: Survey }>(surveyKeys.detail(SURVEY_ID));
      expect(qs?.data?.data.status).toBe('open');
      expect(qs?.fetchStatus).toBe('idle');
    });

    // Survey closes while Preview is still open.
    server.survey.status = 'closed';
    server.survey.closed_at = server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: surveyKeys.detail(SURVEY_ID), exact: true });
    });
    await waitFor(() => {
      const qs = client.getQueryState<{ data: Survey }>(surveyKeys.detail(SURVEY_ID));
      expect(qs?.data?.data.status).toBe('closed');
    });
    expect(onBack).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('C28: remote Start during a pending Save does not offer discard until the write and confirming read settle', async () => {
    const server = new FakeSurveyServer();
    const holdPut = deferred<Response>();
    server.onPut = (_req, apply) => holdPut.promise.then(() => apply());
    server.install();

    mountScreen();
    const titleInput = await screen.findByLabelText('설문 제목');
    fireEvent.change(titleInput, { target: { value: '보류 중 제목' } });
    const save = screen.getByRole('button', { name: '초안 저장' });
    save.focus();
    fireEvent.click(save);
    expect(save).toHaveFocus();
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // Another window starts the survey while PUT is held; background GET reads open.
    server.survey.status = 'open';
    server.survey.opened_at = server.bumpVersion();
    await act(async () => {
      await client.refetchQueries({ queryKey: surveyKeys.detail(SURVEY_ID), exact: true });
    });
    await waitFor(() => {
      const qs = client.getQueryState<{ data: Survey }>(surveyKeys.detail(SURVEY_ID));
      expect(qs?.data?.data.status).toBe('open');
    });

    expect(save).toHaveFocus();

    // While PUT is still pending: retained title stays, «저장된 설문 보기» is NOT offered.
    expect(screen.getByLabelText('설문 제목')).toHaveValue('보류 중 제목');
    expect(screen.queryByRole('button', { name: '저장된 설문 보기' })).toBeNull();

    // Release PUT -> server rejects with not_draft -> confirming GET finishes -> reason & discard appear.
    await act(async () => {
      holdPut.resolve(new Response(null, { status: 200 }));
    });
    const viewStoredBtn = await screen.findByRole('button', { name: '저장된 설문 보기' });
    expect(screen.getByTestId('survey-builder')).toHaveFocus();
    expect(screen.getByLabelText('설문 제목')).toHaveValue('보류 중 제목');
    const [notice] = screen.getAllByText(/설문이 더 이상 초안 상태가 아닙니다/);
    expect(screen.getAllByText(/설문이 더 이상 초안 상태가 아닙니다/)).toHaveLength(1);
    expect(notice?.closest('[role="alert"]')).toContainElement(viewStoredBtn);

    fireEvent.click(viewStoredBtn);
    await waitFor(() => expect(screen.queryByLabelText('설문 제목')).toBeNull());
    expect(screen.getByRole('heading', { name: '제목 A' })).toBeInTheDocument();
  });

  it('C29: Task picker withholds old candidates when the current list read returns 503 or 403', async () => {
    const server = new FakeSurveyServer({ outcome_task_link: null });
    let listMode: 'ok' | 'fail503' | 'deny403' = 'ok';
    server.onTaskList = () => {
      if (listMode === 'fail503') {
        return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      }
      if (listMode === 'deny403') {
        return json({ code: 'permission.denied', message: 'forbidden' }, 403);
      }
      return json({
        items: server.tasks.map((t) => ({
          ...t,
          priority: 'medium',
          assignee_actor_id: null,
          due_date: null,
        })),
        page: { has_more: false },
      });
    };
    server.install();

    mountScreen();
    await screen.findByTestId('survey-builder');

    const combobox = screen.getByRole('combobox', { name: '효과를 확인할 Task' });
    fireEvent.click(combobox);
    expect(await screen.findByText(/TSK-1 · 첫 번째 Task/)).toBeInTheDocument();

    // Refresh the picker list with 503 -> stale candidate names must NOT be selectable; error text shows.
    listMode = 'fail503';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['tasks', 'survey-outcome-picker'], exact: false });
    });
    await waitFor(() => {
      expect(screen.queryByText(/TSK-1 · 첫 번째 Task/)).toBeNull();
      expect(screen.queryByText(/TSK-2 · 두 번째 Task/)).toBeNull();
    });
    expect(screen.getByText('Task 연결 정보를 불러오지 못했습니다.')).toBeInTheDocument();

    // A refused current search still offers no candidates.
    listMode = 'deny403';
    await act(async () => {
      await client.refetchQueries({ queryKey: ['tasks', 'survey-outcome-picker'], exact: false });
    });
    const listbox = screen.getByRole('listbox');
    expect(within(listbox).queryByRole('option')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Task 연결 정보를 불러오지 못했습니다.');
  });

  it('C36: only the question list drag can highlight or move a question', async () => {
    const server = new FakeSurveyServer();
    server.install();
    mountScreen();
    const editor = await screen.findByTestId('survey-builder');
    const first = within(editor).getByTestId(`survey-question-row-${Q1_ID}`);
    const second = within(editor).getByTestId(`survey-question-row-${Q2_ID}`);
    const text = within(editor).getByLabelText('설명 (선택)');
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() };
    fireEvent.dragStart(text, { dataTransfer });
    fireEvent.dragOver(second, { dataTransfer });
    fireEvent.dragEnd(text, { dataTransfer });
    expect(second).not.toHaveAttribute('data-drag-over');

    fireEvent.dragStart(first, { dataTransfer });
    fireEvent.dragOver(second, { dataTransfer });
    expect(second).toHaveAttribute('data-drag-over', 'true');
    fireEvent.dragEnd(first, { dataTransfer });
    expect(second).not.toHaveAttribute('data-drag-over');
    expect(within(editor).getAllByTestId(/^survey-question-row-/)[0]).toBe(first);
  });

  it('C30: warm-cache entry retry keeps the same focused Retry button through failure and hands focus to editor on recovery', async () => {
    const server = new FakeSurveyServer();
    server.install();

    // Warm the cache, then leave.
    const firstMount = mountScreen();
    await screen.findByTestId('survey-builder');
    firstMount.unmount();

    // Reopen with mount GET failing 503.
    const holdRetry = deferred<Response>();
    let mode: 'fail' | 'hold' | 'ok' = 'fail';
    server.onGet = () => {
      if (mode === 'fail') return json({ code: 'internal.unexpected', message: 'boom' }, 503);
      if (mode === 'hold') return holdRetry.promise;
      return json(structuredClone(server.survey), 200);
    };

    mountScreen();
    const retryBtn = await screen.findByRole('button', { name: '다시 시도' });
    retryBtn.focus();
    expect(retryBtn).toHaveFocus();

    // Click Retry and hold the response -> SAME button stays connected, busy and focused.
    mode = 'hold';
    fireEvent.click(retryBtn);
    await waitFor(() => expect(retryBtn).toHaveAttribute('aria-busy', 'true'));
    expect(retryBtn.isConnected).toBe(true);
    expect(retryBtn).toHaveFocus();
    expect(screen.queryByText('불러오는 중…')).toBeNull();

    // Retry fails again -> SAME button stays connected and focused.
    await act(async () => {
      holdRetry.resolve(json({ code: 'internal.unexpected', message: 'boom again' }, 503));
    });
    await waitFor(() => expect(retryBtn).not.toHaveAttribute('aria-busy', 'true'));
    expect(retryBtn.isConnected).toBe(true);
    expect(retryBtn).toHaveFocus();

    // Retry succeeds -> editor mounts and takes focus.
    mode = 'ok';
    fireEvent.click(retryBtn);
    const editor = await screen.findByTestId('survey-builder');
    await waitFor(() => expect(editor).toHaveFocus());
  });
});
