import { personStates, testPersonId } from '../../../../test/person-states';
import { SURVEY_QUESTION_KIND_LABELS } from '../../../../lib/copy/enum-labels';
import { SURVEY_BUILDER_COPY } from '../../../../lib/copy/survey-builder';
import { registerAnchorLinkHost } from '../../../../test/anchor-link-host';
import { SurveyDetail } from '../../../../test/host-adapters/features/surveys/components/detail/SurveyDetail';
import { SurveyDetailRoute } from '../../../../test/surveys-host/detail';
import { CreateSurveyDialog, SurveysIndexRoute } from '../../../../test/surveys-host/screen';
import { surveyQuestionKindSchema } from '@ap/feature-shared';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import {
  type RouterHistory,
  RouterProvider,
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SurveyStatusBadge } from '../../components/SurveyStatusBadge';
import { SurveyBuilder as RawSurveyBuilder } from '../../components/builder/SurveyBuilder';
import { SurveyList } from '../../components/list/SurveyList';
import { surveyKeys, useSurvey, useSurveys } from '../../hooks/useSurveys';
import type { SurveyRead } from '../../policy/resultsReadDenial';
import type { Survey, SurveyQuestion } from '../../types';
import { useConfirmedQueryValue } from '../../../../lib/query/useConfirmedQueryValue';

const {
  apiClient,
  apiRequest,
  fetchAnalyticsAreas,
  fetchCapabilityScope,
  fetchManagedSystems,
  routeQueryStubs,
} = vi.hoisted(() => ({
  apiClient: vi.fn(),
  apiRequest: vi.fn(),
  fetchAnalyticsAreas: vi.fn(),
  fetchCapabilityScope: vi.fn(),
  fetchManagedSystems: vi.fn(),
  // Query-hook stubs for the real route components in the #706 describe.
  // Undefined = fall through to the real hook, so the existing suites that
  // wire useSurveys to the real hook keep their behaviour unchanged.
  routeQueryStubs: {
    surveys: undefined as (() => unknown) | undefined,
    survey: undefined as (() => unknown) | undefined,
    search: {} as { builder?: boolean },
    manageGate: undefined as (() => unknown) | undefined,
    navigate: undefined as ((...args: unknown[]) => Promise<unknown>) | undefined,
  },
}));
vi.mock('../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api')>()),
  apiClient,
  apiRequest,
  fetchAnalyticsAreas,
  fetchCapabilityScope,
  fetchManagedSystems,
}));
// useSurveys imports the client module directly (bridge-safe graph, #653), not the barrel mocked above.
vi.mock('../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/client')>()),
  apiClient,
  apiRequest,
}));
vi.mock('../../../../lib/api/permission-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/permission-reads')>()),
  fetchCapabilityScopeViaClient: fetchCapabilityScope,
}));
vi.mock('../../../../lib/api/registry-reads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/api/registry-reads')>()),
  fetchManagedSystems,
}));
vi.mock('../../hooks/useSurveys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useSurveys')>();
  return {
    ...actual,
    useSurveys: (managedSystemId?: string, filters?: Parameters<typeof actual.useSurveys>[1]) =>
      routeQueryStubs.surveys
        ? routeQueryStubs.surveys()
        : actual.useSurveys(managedSystemId, filters),
    useSurvey: (surveyId: string) =>
      routeQueryStubs.survey ? routeQueryStubs.survey() : actual.useSurvey(surveyId),
  };
});
vi.mock('../SurveyPermissionGate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../SurveyPermissionGate')>()),
  useSurveyManageGate: () =>
    routeQueryStubs.manageGate?.() ?? { canManage: false, gateState: 'absent' as const },
}));
vi.mock('../../../../lib/cross-system/useManagedSystemNames', () => ({
  useManagedSystemNamesResult: () => ({ namesById: new Map<string, string>(), isSuccess: true }),
}));
vi.mock('../../../../lib/cross-system/useWorkspaceActors', () => ({
  useWorkspaceActors: () => ({ actors: [], isSuccess: true }),
}));
// The route components read search/params/match through the router; the #706
// describe mounts them without a full app router, so pin those reads. The real
// createRouter/RouterProvider/createRoute stay intact for renderDetailWithRouter.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useParams: () => ({ surveyId: '00000000-0000-4000-8000-000000000001' }),
  useSearch: () => routeQueryStubs.search,
  useMatchRoute: () => () => false,
  useNavigate: () => routeQueryStubs.navigate ?? (() => Promise.resolve()),
}));

beforeAll(registerAnchorLinkHost);

const MANAGED_SYSTEM_ID = '11111111-1111-4111-8111-111111111111';
const SURVEY_ID = '00000000-0000-4000-8000-000000000001';
const QUESTION_ID_1 = '00000000-0000-4000-8000-000000000011';
const QUESTION_ID_2 = '00000000-0000-4000-8000-000000000012';
const QUESTION_ID_3 = '00000000-0000-4000-8000-000000000013';
const QUESTION_CREATED_ID = '00000000-0000-4000-8000-000000000014';

function question(id: string, prompt: string, sortOrder: number): SurveyQuestion {
  return {
    ...(survey.questions?.[0] as SurveyQuestion),
    id,
    prompt,
    sort_order: sortOrder,
  };
}

function calls(method: string, path: string) {
  return apiClient.mock.calls.filter((call) => call[0] === method && call[1] === path);
}

// Test oracle copied from surveys/routes.ts question parsing and
// surveys/authoring.ts validateQuestions. Keep this independent of frontend schemas.
const backendQuestionInputOracle = z
  .object({
    kind: surveyQuestionKindSchema,
    prompt: z.string().min(1),
    is_required: z.boolean().optional(),
    options: z
      .array(z.object({ key: z.string().min(1), label: z.string().min(1) }).strict())
      .min(2)
      .max(50)
      .optional(),
    rating_min: z.number().int().optional(),
    rating_max: z.number().int().optional(),
    rating_low_label: z.string().nullable().optional(),
    rating_high_label: z.string().nullable().optional(),
    sort_order: z.number().int().nonnegative().optional(),
    branch_parent_question_id: z.string().uuid().nullable().optional(),
    branch_trigger_option_key: z.string().min(1).nullable().optional(),
  })
  .strict();

function parseBackendQuestionInput(input: unknown) {
  const parsed = backendQuestionInputOracle.parse(input);
  const isChoice = parsed.kind === 'single_choice' || parsed.kind === 'multiple_choice';
  if (
    isChoice &&
    (!parsed.options ||
      new Set(parsed.options.map((option) => option.key)).size !== parsed.options.length ||
      parsed.options.some((option) => !option.key || !option.label))
  )
    throw new Error('422: choice questions require 2-50 unique options');
  if (
    parsed.kind === 'rating' &&
    (parsed.rating_min === undefined ||
      parsed.rating_max === undefined ||
      parsed.rating_min >= parsed.rating_max ||
      parsed.rating_min < 0 ||
      parsed.rating_max > 10)
  )
    throw new Error('422: rating range invalid');
  return parsed;
}

function installQuestionServerOracle(
  initialQuestions: SurveyQuestion[],
  options: { rejectFirstPatchFor?: string } = {},
) {
  let savedQuestions = initialQuestions.map((question) => ({ ...question }));
  const surveyId = initialQuestions[0]?.survey_id ?? SURVEY_ID;
  let version = 1;
  let rejectedOnce = false;

  const validateBranches = (questions: SurveyQuestion[]) => {
    for (const child of questions) {
      if (child.branch_depth !== 1) continue;
      const parent = questions.find(
        (candidate) => candidate.id === child.branch_parent_question_id,
      );
      if (
        !parent ||
        parent.kind !== 'single_choice' ||
        parent.branch_depth !== 0 ||
        !parent.options?.some((option) => option.key === child.branch_trigger_option_key)
      )
        throw new Error('422: invalid question branch');
    }
  };

  apiClient.mockImplementation(
    async (method: string, path: string, request?: { body?: unknown }) => {
      if (method === 'PUT' && path === `/surveys/${surveyId}/draft`) {
        if (options.rejectFirstPatchFor && !rejectedOnce) {
          rejectedOnce = true;
          throw new Error('422: rejected once');
        }
        const body = request?.body as {
          title: string;
          description: string | null;
          questions: Array<Record<string, unknown> & { id: string }>;
        };
        const nextQuestions: SurveyQuestion[] = body.questions.map((raw, sortOrder) => {
          const { id, ...rest } = raw;
          const input = parseBackendQuestionInput(rest);
          return {
            id,
            survey_id: surveyId,
            kind: input.kind,
            prompt: input.prompt,
            is_required: input.is_required ?? false,
            options: input.options ?? null,
            rating_min: input.rating_min ?? null,
            rating_max: input.rating_max ?? null,
            rating_low_label: input.rating_low_label ?? null,
            rating_high_label: input.rating_high_label ?? null,
            sort_order: sortOrder,
            branch_depth: input.branch_parent_question_id ? 1 : 0,
            branch_parent_question_id: input.branch_parent_question_id ?? null,
            branch_trigger_option_key: input.branch_trigger_option_key ?? null,
          };
        });
        validateBranches(nextQuestions);
        savedQuestions = nextQuestions;
        version += 1;
        return {
          data: {
            ...survey,
            id: surveyId,
            title: body.title,
            description: body.description,
            questions: savedQuestions,
            updated_at: `2026-07-20T00:00:${String(version).padStart(2, '0')}.000Z`,
          },
        };
      }

      return { data: { id: QUESTION_ID_1 } };
    },
  );
}

const survey: Survey = {
  id: SURVEY_ID,
  display_id: 'SRV-1',
  title: 'Q3 사용성 진단',
  type: 'discovery',
  status: 'draft',
  description: '설문 설명',
  primary_managed_system_id: 'system-1',
  analytics_area_id: null,
  operator_actor_id: null,
  responses_identity_protected: true,
  created_by: 'actor-1',
  opened_at: null,
  closed_at: null,
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-20T00:00:00.000Z',
  questions: [
    {
      id: QUESTION_ID_1,
      survey_id: SURVEY_ID,
      kind: 'single_choice',
      prompt: '도움이 되었나요?',
      is_required: true,
      options: [
        { key: 'yes', label: '예' },
        { key: 'no', label: '아니오' },
      ],
      rating_min: null,
      rating_max: null,
      rating_low_label: null,
      rating_high_label: null,
      sort_order: 0,
      branch_depth: 0,
      branch_parent_question_id: null,
      branch_trigger_option_key: null,
    },
  ],
};
let hostServerState: { survey: Survey; version: number } | null = null;

function SurveyBuilder(
  props: Omit<React.ComponentProps<typeof RawSurveyBuilder>, 'confirmedSurvey'>,
) {
  const surveyId = props.survey.id;
  const initializedRef = React.useRef<Survey | null>(null);
  if (initializedRef.current !== props.survey) {
    initializedRef.current = props.survey;
    hostServerState = {
      survey: {
        ...props.survey,
        ...(props.survey.status === 'draft' && props.survey.outcome_task_link === undefined
          ? { outcome_task_link: null }
          : {}),
      },
      version: 1,
    };
  }
  const query = useSurvey(surveyId);
  const selectSurvey = React.useCallback((read: SurveyRead<Survey>) => read.data, []);
  const confirmed = useConfirmedQueryValue<SurveyRead<Survey>, Survey>(
    surveyKeys.detail(surveyId),
    selectSurvey,
  );
  const [opened, setOpened] = React.useState(false);
  if (!opened && confirmed.state === 'known') setOpened(true);
  if (!opened || !query.data) return null;
  return (
    <RawSurveyBuilder
      {...props}
      survey={confirmed.state === 'known' ? confirmed.value : query.data}
      confirmedSurvey={confirmed}
    />
  );
}

function renderWithQuery(node: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

async function renderBuilder(node: React.ReactElement) {
  const view = renderWithQuery(node);
  await screen.findByTestId('survey-builder');
  return view;
}

function renderDetailWithRouter(
  detailSurvey: Survey,
  canManage: boolean,
  onClose?: () => void,
  managedSystemNamesById?: ReadonlyMap<string, string>,
  actorNamesById?: ReadonlyMap<string, string>,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const root = createRootRoute();
  const detail = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => (
      <SurveyDetail
        survey={detailSurvey}
        canManage={canManage}
        {...(onClose !== undefined ? { onClose } : {})}
        {...(managedSystemNamesById !== undefined ? { managedSystemNamesById } : {})}
        {...(actorNamesById !== undefined ? { actorNamesById } : {})}
      />
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([detail]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function renderBuilderRouteWithRouter(
  history: RouterHistory = createMemoryHistory({ initialEntries: ['/builder'] }),
) {
  let latestSurvey: Survey = structuredClone(survey);
  let readSeq = 1;
  let version = 1;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(['surveys', survey.id], { data: latestSurvey, readStartedAt: readSeq });
  const baseRead = apiRequest.getMockImplementation();
  apiRequest.mockImplementation(async (method: string, path: string, schema: unknown, options: unknown) => {
    if (method === 'GET' && path === `/surveys/${SURVEY_ID}`) {
      return { data: structuredClone(latestSurvey) };
    }
    return baseRead?.(method, path, schema, options);
  });
  const baseImpl = apiClient.getMockImplementation();
  apiClient.mockImplementation(async (method: string, path: string, opts?: { body?: unknown }) => {
    const result = baseImpl ? await baseImpl(method, path, opts) : { data: latestSurvey };
    if (method === 'PUT' && path === `/surveys/${SURVEY_ID}/draft`) {
      const body = (opts?.body ?? {}) as { title?: string; description?: string | null };
      latestSurvey = {
        ...latestSurvey,
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        updated_at: `2026-07-20T00:00:${String(++version).padStart(2, '0')}.000Z`,
      };
      return { data: structuredClone(latestSurvey) };
    }
    if (method === 'POST' && path === `/surveys/${SURVEY_ID}/open`) {
      latestSurvey = { ...latestSurvey, status: 'open' };
      return { data: structuredClone(latestSurvey) };
    }
    return result;
  });
  routeQueryStubs.search = { builder: true };
  routeQueryStubs.manageGate = () => ({ canManage: true });
  routeQueryStubs.surveys = () => ({ data: [], isPending: false });
  routeQueryStubs.survey = () => ({
    data: latestSurvey,
    isLoading: false,
    isError: false,
    isSuccess: true,
    isFetching: false,
    isFetchedAfterMount: true,
  });
  function SurveyCacheObserver({ children }: { children: React.ReactNode }) {
    useQuery({
      queryKey: ['surveys', survey.id],
      queryFn: async () => {
        readSeq += 1;
        return { data: structuredClone(latestSurvey), readStartedAt: readSeq };
      },
      staleTime: Number.POSITIVE_INFINITY,
    });
    return children;
  }
  const root = createRootRoute();
  const builder = createRoute({
    getParentRoute: () => root,
    path: '/builder',
    component: SurveyDetailRoute,
  });
  const away = createRoute({
    getParentRoute: () => root,
    path: '/away',
    component: () => <div data-testid="survey-builder-away">away</div>,
  });
  const router = createRouter({
    routeTree: root.addChildren([builder, away]),
    history,
  });
  routeQueryStubs.navigate = async (..._args: unknown[]) =>
    router.navigate({ to: '/away' as never });
  return {
    router,
    view: render(
      <QueryClientProvider client={client}>
        <SurveyCacheObserver>
          <RouterProvider router={router} />
        </SurveyCacheObserver>
      </QueryClientProvider>,
    ),
  };
}

describe('설문 screens', () => {
  afterEach(() => {
    routeQueryStubs.surveys = undefined;
    routeQueryStubs.survey = undefined;
    routeQueryStubs.search = {};
    routeQueryStubs.manageGate = undefined;
    routeQueryStubs.navigate = undefined;
  });

  beforeEach(() => {
    hostServerState = null;
    apiClient.mockReset();
    apiRequest.mockReset();
    fetchAnalyticsAreas.mockReset();
    fetchCapabilityScope.mockReset();
    fetchManagedSystems.mockReset();
    apiClient.mockImplementation(async (_method: string, path: string) => ({
      data: path.endsWith('/questions') ? { id: QUESTION_CREATED_ID } : { id: QUESTION_ID_1 },
    }));
    apiRequest.mockImplementation(
      async (
        method: string,
        path: string,
        _schema: unknown,
        options?: { body?: Record<string, unknown>; ifMatch?: string },
      ) => {
        if (
          method === 'GET' &&
          hostServerState &&
          path === `/surveys/${hostServerState.survey.id}`
        ) {
          return { data: structuredClone(hostServerState.survey) };
        }
        if (method === 'PUT' && path.endsWith('/draft')) {
          const result = (await apiClient('PUT', path, options)) as
            | { data?: Partial<Survey> }
            | undefined;
          if (hostServerState) {
            const state = hostServerState;
            state.version += 1;
            const returned = result?.data;
            const body = options?.body as
              | {
                  title?: string;
                  description?: string | null;
                  questions?: Array<Record<string, unknown>>;
                }
              | undefined;
            const nextSurvey: Survey =
              returned &&
              typeof returned.updated_at === 'string' &&
              Array.isArray(returned.questions)
                ? {
                    ...state.survey,
                    ...(returned as Survey),
                    outcome_task_link:
                      (returned as Survey).outcome_task_link ??
                      state.survey.outcome_task_link ??
                      null,
                  }
                : {
                    ...state.survey,
                    title: body?.title ?? state.survey.title,
                    description:
                      body?.description !== undefined
                        ? body.description
                        : state.survey.description,
                    questions: (
                      (body?.questions ?? state.survey.questions ?? []) as Array<
                        Record<string, unknown>
                      >
                    ).map(
                      (q, sort_order) => ({
                        survey_id: state.survey.id,
                        is_required: false,
                        options: null,
                        rating_min: null,
                        rating_max: null,
                        rating_low_label: null,
                        rating_high_label: null,
                        branch_depth: 0,
                        branch_parent_question_id: null,
                        branch_trigger_option_key: null,
                        ...q,
                        sort_order,
                      }),
                    ) as SurveyQuestion[],
                    updated_at: `2026-07-20T00:00:${String(state.version).padStart(2, '0')}.000Z`,
                    outcome_task_link: state.survey.outcome_task_link ?? null,
                  };
            state.survey = nextSurvey;
            return { data: structuredClone(nextSurvey) };
          }
          return result ?? { data: {} };
        }
        return { data: {} };
      },
    );
    fetchManagedSystems.mockResolvedValue({
      items: [{ id: MANAGED_SYSTEM_ID, name: 'Tableau', archived_at: null }],
      total: 1,
    });
    fetchCapabilityScope.mockResolvedValue({ scope: { kind: 'all' } });
    fetchAnalyticsAreas.mockResolvedValue({ items: [], total: 0 });
  });
  it('renders list rows, empty, loading, and error states without a Create VOC affordance', () => {
    const select = vi.fn();
    const { rerender } = render(
      <SurveyList surveys={[survey]} isLoading={false} error={null} onSelect={select} />,
    );
    expect(screen.getByText('Q3 사용성 진단')).toBeInTheDocument();
    expect(screen.queryByText('Create VOC')).not.toBeInTheDocument();
    expect(screen.queryByTestId(/create-voc/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /create voc/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Q3 사용성 진단'));
    expect(select).toHaveBeenCalledWith(SURVEY_ID);
    fireEvent.click(screen.getByRole('button', { name: '카드 보기' }));
    expect(screen.getByTestId('survey-list-cards')).toBeInTheDocument();
    const row = screen.getByTestId(`survey-row-${SURVEY_ID}`);
    expect(row).not.toHaveTextContent('Responses');
    expect(row).not.toHaveTextContent('— / —');
    rerender(<SurveyList surveys={[]} isLoading={false} error={null} onSelect={select} />);
    expect(screen.getByText('관리할 수 있는 설문이 없습니다.')).toBeInTheDocument();
    rerender(<SurveyList surveys={[]} isLoading error={null} onSelect={select} />);
    expect(screen.getByTestId('survey-list-skeleton')).toBeInTheDocument();
    rerender(
      <SurveyList
        surveys={[]}
        isLoading={false}
        error={new Error('failed')}
        onSelect={select}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByTestId('survey-list-error')).toBeInTheDocument();
  });

  it('uses localized status tabs, survey creation action, and builder labels', async () => {
    const onCreate = vi.fn();
    render(
      <SurveyList
        surveys={[survey]}
        isLoading={false}
        error={null}
        canCreate
        onCreate={onCreate}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByRole('tab', { name: /진행 중/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /초안/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /종료됨/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '설문 생성' }));
    expect(onCreate).toHaveBeenCalledOnce();
  });

  it('uses localized builder actions, option label, title field, and sync label', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    expect(screen.getByRole('button', { name: '뒤로' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '설문 시작' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '설문 제목' })).toBeInTheDocument();
    expect(screen.getByText('선택지')).toBeInTheDocument();
    expect(screen.getByText('동기화됨')).toBeInTheDocument();
    expect(screen.getByText('질문 1')).toBeInTheDocument();
  });

  it('renders the builder toolbar in the WorkbenchShell toolbar region', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    const shell = screen.getByTestId('survey-builder').closest('[data-shell="workbench"]');
    const toolbar = screen.getByTestId('survey-builder-toolbar');
    expect(shell).toBeInTheDocument();
    expect(toolbar).toHaveAttribute('data-shell-header', 'toolbar');
    // The toolbar is a canvas band (#2482 Q7): its secondary buttons keep the band surface.
    expect(toolbar).toHaveAttribute('data-canvas-band', '');
  });

  it('keeps the builder question list scrollable inside the WorkbenchShell body', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    const questionList = screen.getByTestId(`survey-question-row-${QUESTION_ID_1}`).closest('section');
    expect(questionList).toHaveClass('min-h-0', 'overflow-y-auto');
  });

  it.each(['name', 'login', 'blank', 'uuid', 'lookingUp', 'failed'] as const)(
    'renders a survey list operator in the %s state',
    (state) => {
      const { displayName, pending, label } = personStates[state];
      const names = displayName !== undefined
        ? new Map([[testPersonId, state === 'login' ? label : displayName]])
        : pending ? undefined : new Map<string, string>();
      render(<SurveyList surveys={[{ ...survey, operator_actor_id: testPersonId }]} isLoading={false}
        error={null} onSelect={vi.fn()} actorNamesById={names} />);
      expect(within(screen.getByTestId(`survey-row-${SURVEY_ID}`)).getByText(label, { exact: true })).toBeInTheDocument();
    },
  );

  it('resolves list row names and removes response placeholders and UUIDs', () => {
    const managedSystemId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const operatorId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const rowSurvey = {
      ...survey,
      primary_managed_system_id: managedSystemId,
      operator_actor_id: operatorId,
    };
    render(
      <SurveyList
        surveys={[rowSurvey]}
        isLoading={false}
        error={null}
        onSelect={vi.fn()}
        managedSystemNamesById={new Map([[managedSystemId, 'Revenue Analytics']])}
        actorNamesById={new Map([[operatorId, 'Named Operator']])}
      />,
    );

    const row = screen.getByTestId(`survey-row-${SURVEY_ID}`);
    expect(row).toHaveTextContent('Revenue Analytics');
    expect(row).toHaveTextContent('Named Operator');
    expect(row).not.toHaveTextContent(managedSystemId);
    expect(row).not.toHaveTextContent(operatorId);
    expect(row).not.toHaveTextContent('Responses');
    expect(row).not.toHaveTextContent('— / —');
  });

  it('uses safe list fallbacks for an unassigned operator and unknown lookup ids', () => {
    const unknownSystemId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const unknownActorId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const rowSurvey = {
      ...survey,
      primary_managed_system_id: unknownSystemId,
    };
    const unassignedSurvey = { ...survey, operator_actor_id: null };
    const { rerender } = render(
      <SurveyList surveys={[unassignedSurvey]} isLoading={false} error={null} onSelect={vi.fn()} />,
    );
    expect(screen.getByTestId(`survey-row-${SURVEY_ID}`)).toHaveTextContent('담당자 미지정');

    rerender(
      <SurveyList
        surveys={[{ ...rowSurvey, operator_actor_id: unknownActorId }]}
        isLoading={false}
        error={null}
        onSelect={vi.fn()}
        managedSystemNamesById={new Map()}
        actorNamesById={new Map()}
      />,
    );
    const row = screen.getByTestId(`survey-row-${SURVEY_ID}`);
    expect(row).toHaveTextContent('알 수 없는 시스템');
    expect(row).toHaveTextContent('이름 확인 불가');
    expect(row).not.toHaveTextContent(unknownSystemId);
    expect(row).not.toHaveTextContent(unknownActorId);
  });

  it('uses neutral labels while 시스템 and actor lookups are unresolved', () => {
    const rowSurvey = {
      ...survey,
      operator_actor_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    };
    render(<SurveyList surveys={[rowSurvey]} isLoading={false} error={null} onSelect={vi.fn()} />);

    const row = screen.getByTestId(`survey-row-${SURVEY_ID}`);
    expect(within(row).getByText('—', { exact: true })).toBeInTheDocument();
    expect(within(row).getByText('…', { exact: true })).toBeInTheDocument();
    expect(row).not.toHaveTextContent('알 수 없는 시스템');
    expect(row).not.toHaveTextContent('이름 확인 불가');
  });

  it.each([
    ['draft', '초안'],
    ['open', '진행 중'],
    ['closed', '종료됨'],
  ] as const)('presents survey status %s as %s', (status, label) => {
    render(<SurveyStatusBadge status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.queryByText(status, { exact: true })).not.toBeInTheDocument();
  });

  it('renders the shared 설문 detail header with its canonical close action', async () => {
    const onClose = vi.fn();
    renderDetailWithRouter(survey, false, onClose);

    const header = await screen.findByTestId('detail-panel-header-content');
    expect(header.parentElement).toHaveAttribute('data-kind', 'survey');
    expect(within(header).getByText('설문')).toBeInTheDocument();
    expect(within(header).getByText('SRV-1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '패널 닫기' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('omits the 설문 detail header close action when no callback is provided', async () => {
    renderDetailWithRouter(survey, false);

    expect(await screen.findByTestId('detail-panel-header-content')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '패널 닫기' })).not.toBeInTheDocument();
  });

  it('resolves 설문 detail and builder 시스템 and operator names', async () => {
    const managedSystemId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const operatorId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const namedSurvey = {
      ...survey,
      primary_managed_system_id: managedSystemId,
      operator_actor_id: operatorId,
    };
    const managedSystemNamesById = new Map([[managedSystemId, 'Revenue Analytics']]);
    const actorNamesById = new Map([[operatorId, 'Named Operator']]);

    const detailView = renderDetailWithRouter(
      namedSurvey,
      false,
      undefined,
      managedSystemNamesById,
      actorNamesById,
    );
    expect(await screen.findByText('Revenue Analytics')).toBeInTheDocument();
    expect(screen.getByText('담당자 · Named Operator')).toBeInTheDocument();
    expect(screen.queryByText(managedSystemId)).not.toBeInTheDocument();
    expect(screen.queryByText(operatorId)).not.toBeInTheDocument();
    detailView.unmount();

    await renderBuilder(
      <SurveyBuilder
        survey={namedSurvey}
        canManage
        managedSystemNamesById={managedSystemNamesById}
        onBack={vi.fn()}
      />,
    );
    expect(screen.getAllByText('Revenue Analytics').length).toBeGreaterThan(0);
    expect(screen.queryByText(managedSystemId)).not.toBeInTheDocument();
  });

  it('refetches the survey list from the error state', async () => {
    apiRequest
      .mockRejectedValueOnce(new Error('server failed'))
      .mockRejectedValueOnce(new Error('server failed'))
      .mockResolvedValueOnce({ data: [] });

    function RetryableSurveyList() {
      const query = useSurveys();
      return (
        <SurveyList
          surveys={query.data ?? []}
          isLoading={query.isLoading}
          error={query.error}
          onSelect={vi.fn()}
          onRetry={() => void query.refetch()}
        />
      );
    }

    renderWithQuery(<RetryableSurveyList />);

    await waitFor(
      () => expect(screen.getByText('설문 목록을 불러오지 못했습니다')).toBeInTheDocument(),
      { timeout: 4000 },
    );
    expect(apiRequest).toHaveBeenCalledTimes(2);
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('관리할 수 있는 설문이 없습니다.')).toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledTimes(3);
  });

  it.each(['open', 'closed'] as const)(
    'AC-8 keeps a %s builder read-only without save, title edit, or drag affordances',
    async (status) => {
      await renderBuilder(<SurveyBuilder survey={{ ...survey, status }} canManage onBack={vi.fn()} />);
      // The prompt renders twice — once in the question list row, once in the
      // editor pane. Both must be present before any absence assertion, or the
      // negative assertions below have nothing to beat.
      expect(screen.getByTestId('survey-builder')).toBeInTheDocument();
      expect(screen.getAllByText('도움이 되었나요?')).toHaveLength(2);
      const label = status === 'open' ? '진행 중' : '종료됨';
      expect(screen.getByText(`${label} 상태 — 질문 변경은 잠겨 있습니다.`)).toBeInTheDocument();
      expect(screen.queryByText(status, { exact: true })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '새 질문 추가' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '초안 저장' })).not.toBeInTheDocument();
      expect(screen.queryByLabelText('설문 제목')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('질문 드래그 핸들')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Q1 위로 이동' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Q1 아래로 이동' })).not.toBeInTheDocument();
    },
  );

  it('renders a canonical closed status in builder and detail lock copy', async () => {
    const closedSurvey = { ...survey, status: 'closed' as const };
    const builderView = await renderBuilder(
      <SurveyBuilder survey={closedSurvey} canManage onBack={vi.fn()} />,
    );
    expect(screen.getByText('종료됨')).toBeInTheDocument();
    expect(screen.queryByText('closed · discovery')).not.toBeInTheDocument();
    expect(screen.getByText('종료됨 상태 — 질문 변경은 잠겨 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText('closed', { exact: true })).not.toBeInTheDocument();
    builderView.unmount();
    renderDetailWithRouter(closedSurvey, true);
    expect(await screen.findByText('질문 변경은 잠겨 있습니다.')).toBeInTheDocument();
    expect(screen.getByText('종료됨')).toBeInTheDocument();
    expect(screen.queryByText('closed', { exact: true })).not.toBeInTheDocument();
  });

  it('starts an editable empty builder with question kind cards and adds the selected kind', async () => {
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
    );

    expect(screen.queryByText('질문 0')).not.toBeInTheDocument();
    expect(screen.getByText('첫 질문을 추가하세요')).toBeInTheDocument();
    expect(
      screen.getByText(
        '질문 유형을 고르면 바로 편집을 시작합니다. 나중에 유형을 바꾸거나 질문을 더 추가할 수 있습니다.',
      ),
    ).toBeInTheDocument();
    expect(
      screen
        .getAllByTestId(/^survey-question-kind-/)
        .map((card) => card.getAttribute('data-question-kind')),
    ).toEqual(['single_choice', 'multiple_choice', 'rating', 'text']);
    fireEvent.click(screen.getByTestId('survey-question-kind-rating'));

    expect(screen.getByText('질문 1')).toBeInTheDocument();
    expect(screen.getByLabelText('최소 점수')).toBeInTheDocument();
    expect(screen.queryByText('첫 질문을 추가하세요')).not.toBeInTheDocument();
  });

  // #3147: the first-question cards are `surface-detail` white and their hover was `surface-card`, the same white (tokens.css).
  it('shows hover on the white first-question cards with the shared row hover', async () => {
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
    );
    for (const card of screen.getAllByTestId(/^survey-question-kind-/)) {
      const hover = Array.from(card.classList).filter((name) => name.startsWith('hover:bg-'));
      expect(hover).toEqual(['hover:bg-surface-row-hover']);
    }
  });

  it.each(surveyQuestionKindSchema.options)(
    'shows the canonical kind label on the first-question card for %s',
    async (kind) => {
      await renderBuilder(
        <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
      );

      const card = screen.getByTestId(`survey-question-kind-${kind}`);
      expect(
        within(card).getByText(SURVEY_QUESTION_KIND_LABELS[kind], { exact: true }),
      ).toBeInTheDocument();
    },
  );

  it.each(surveyQuestionKindSchema.options)(
    'renders a display label for question kind %s',
    async (kind) => {
      await renderBuilder(
        <SurveyBuilder
          survey={{
            ...survey,
            questions: [{ ...question(QUESTION_ID_1, '도움이 되었나요?', 0), kind }],
          }}
          canManage
          onBack={vi.fn()}
        />,
      );

      const picker = screen.getByRole('combobox', { name: '질문 유형' });
      expect(picker).toHaveTextContent(SURVEY_QUESTION_KIND_LABELS[kind]);
      expect(picker).not.toHaveTextContent(kind);
    },
  );

  it('associates visible labels with the rating bounds', async () => {
    const rating = {
      ...question('rating-question', '평가해 주세요', 0),
      kind: 'rating' as const,
      options: null,
      rating_min: 1,
      rating_max: 5,
    };
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [rating] }} canManage onBack={vi.fn()} />,
    );

    const minimum = screen.getByLabelText('최소 점수');
    const maximum = screen.getByLabelText('최대 점수');
    const minimumLabel = screen.getByText('최소 점수', { exact: true });
    const maximumLabel = screen.getByText('최대 점수', { exact: true });

    expect(minimumLabel).toHaveAttribute('for', minimum.id);
    expect(maximumLabel).toHaveAttribute('for', maximum.id);
    expect(minimum).not.toHaveAttribute('aria-label');
    expect(maximum).not.toHaveAttribute('aria-label');
  });

  it('starts new questions and options empty with positional placeholders', async () => {
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId('survey-question-kind-single_choice'));

    const prompt = screen.getByLabelText('질문 제목');
    expect(prompt).toHaveValue('');
    expect(prompt).toHaveAttribute('placeholder', '질문을 입력하세요');
    expect(screen.getByText('제목 없는 질문')).toBeInTheDocument();
    expect(screen.queryByText(SURVEY_BUILDER_COPY.emptyPrompt)).not.toBeInTheDocument();
    expect(screen.queryByText(SURVEY_BUILDER_COPY.emptyOptionLabel)).not.toBeInTheDocument();

    const firstOption = screen.getByLabelText('옵션 1');
    const secondOption = screen.getByLabelText('옵션 2');
    expect(firstOption).toHaveValue('');
    expect(firstOption).toHaveAttribute('placeholder', '옵션 1');
    expect(secondOption).toHaveValue('');
    expect(secondOption).toHaveAttribute('placeholder', '옵션 2');

    fireEvent.click(screen.getByRole('button', { name: '옵션 추가' }));
    const thirdOption = screen.getByLabelText('옵션 3');
    expect(thirdOption).toHaveValue('');
    expect(thirdOption).toHaveAttribute('placeholder', '옵션 3');
  });

  it('seeds empty choice options when changing a text question to a choice kind', async () => {
    const textQuestion = {
      ...question('text-question', '자유롭게 적어 주세요', 0),
      kind: 'text' as const,
      options: null,
    };
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: [textQuestion] }}
        canManage
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: '질문 유형' }));
    fireEvent.click(
      await screen.findByRole('option', {
        name: SURVEY_QUESTION_KIND_LABELS.single_choice,
      }),
    );

    expect(screen.getByLabelText('옵션 1')).toHaveValue('');
    expect(screen.getByLabelText('옵션 1')).toHaveAttribute('placeholder', '옵션 1');
    expect(screen.getByLabelText('옵션 2')).toHaveValue('');
    expect(screen.getByLabelText('옵션 2')).toHaveAttribute('placeholder', '옵션 2');
    expect(screen.queryByText(SURVEY_BUILDER_COPY.emptyOptionLabel)).not.toBeInTheDocument();
  });

  it('shows existing inline validation and sends no request when saving a fresh question', async () => {
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId('survey-question-kind-single_choice'));

    expect(screen.queryByText(SURVEY_BUILDER_COPY.emptyPrompt)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    expect(await screen.findByText(SURVEY_BUILDER_COPY.emptyPrompt)).toBeInTheDocument();
    expect(screen.getAllByText(SURVEY_BUILDER_COPY.emptyOptionLabel)).toHaveLength(2);
    await act(async () => {
      await Promise.resolve();
    });
    expect(apiClient).not.toHaveBeenCalled();
  });

  it('creates a rating question with its default bounds from an empty builder', async () => {
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId('survey-question-kind-rating'));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '평가해 주세요' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions).toEqual([
      expect.objectContaining({ kind: 'rating', rating_min: 1, rating_max: 5 }),
    ]);
  });

  it('keeps an empty read-only builder without question cards or add actions', async () => {
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, status: 'open', questions: [] }}
        canManage
        onBack={vi.fn()}
      />,
    );

    expect(screen.queryByText('질문 0')).not.toBeInTheDocument();
    expect(screen.getByText('질문이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-question-kind-single_choice')).not.toBeInTheDocument();
    expect(screen.queryByTestId('survey-question-kind-multiple_choice')).not.toBeInTheDocument();
    expect(screen.queryByTestId('survey-question-kind-rating')).not.toBeInTheDocument();
    expect(screen.queryByTestId('survey-question-kind-text')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 질문 추가' })).not.toBeInTheDocument();
  });

  it('renders a survey detail title, type, status, and questions', async () => {
    renderDetailWithRouter(survey, false);

    expect(await screen.findByText('Q3 사용성 진단')).toBeInTheDocument();
    expect(screen.getByText('SRV-1')).toBeInTheDocument();
    expect(screen.getByText('탐색')).toBeInTheDocument();
    expect(screen.getByText('초안')).toBeInTheDocument();
    expect(screen.getByText('담당자 · 담당자 미지정')).toBeInTheDocument();
    expect(screen.getByText('Q1. 도움이 되었나요?')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '질문' })).toBeInTheDocument();
  });

  it('puts the Builder action in the header and adds a Builder action to an empty question state', async () => {
    renderDetailWithRouter({ ...survey, questions: [] }, true);

    const header = await screen.findByTestId('detail-panel-header-content');
    expect(within(header).getByRole('link', { name: '질문 편집' })).toHaveAttribute(
      'href',
      `/surveys/${SURVEY_ID}?builder=true`,
    );
    expect(screen.getAllByRole('link', { name: '질문 편집' })).toHaveLength(1);
    expect(screen.getByRole('link', { name: '새 질문 추가' })).toHaveAttribute(
      'href',
      `/surveys/${SURVEY_ID}?builder=true`,
    );
  });

  it.each([
    ['no manage permission', { ...survey, status: 'draft' as const }, false],
    ['non-draft 설문', { ...survey, status: 'open' as const }, true],
  ])('keeps the muted Builder status for %s', async (_label, item, canManage) => {
    renderDetailWithRouter(item, canManage);

    expect(
      await screen.findByText(/질문 변경은 잠겨 있습니다\.|설문 관리 권한이 없습니다\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '질문 편집' })).not.toBeInTheDocument();
  });

  it('launches a manageable draft survey and returns to detail after success', async () => {
    const onBack = vi.fn();
    apiClient.mockImplementation(async (method: string, path: string) => {
      if (method === 'POST' && path === `/surveys/${SURVEY_ID}/open` && hostServerState) {
        hostServerState.survey = { ...hostServerState.survey, status: 'open' };
      }
      return { data: { ...survey, status: 'open' } };
    });
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={onBack} />);

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    expect(await screen.findByTestId('survey-open-confirmation')).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByTestId('survey-open-confirmation')).getByTestId('survey-status-confirm'),
    );

    await waitFor(() =>
      expect(apiClient).toHaveBeenCalledWith(
        'POST',
        `/surveys/${SURVEY_ID}/open`,
        expect.objectContaining({ ifMatch: survey.updated_at }),
      ),
    );
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('saves a newly added question before starting the 설문', async () => {
    let savedQuestionCount = 0;
    apiClient.mockImplementation(async (method: string, path: string, opts?: { body?: { questions?: Array<Record<string, unknown>> } }) => {
      if (method === 'PUT' && path === `/surveys/${SURVEY_ID}/draft`) {
        const qs = opts?.body?.questions ?? [];
        savedQuestionCount = qs.length;
        return {
          data: {
            ...survey,
            updated_at: '2026-07-20T00:00:01.000Z',
            questions: qs.map((q, sortOrder) => ({
              survey_id: SURVEY_ID,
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
              ...q,
            })),
          },
        };
      }
      if (method === 'POST' && path === `/surveys/${SURVEY_ID}/open`) {
        if (savedQuestionCount === 0)
          throw {
            status: 422,
            envelope: {
              code: 'validation.failed',
              message: 'survey requires a question',
              detail: { fields: [{ path: ['questions'], code: 'required' }] },
            },
          };
        if (hostServerState) {
          hostServerState.survey = { ...hostServerState.survey, status: 'open' };
        }
        return { data: { ...survey, status: 'open' } };
      }
      return { data: {} };
    });
    const onBack = vi.fn();
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={onBack} />,
    );

    fireEvent.click(screen.getByTestId('survey-question-kind-single_choice'));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '추가 질문' } });
    fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '예' } });
    fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '아니오' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '설문 시작' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    // Asks first, then saves, reads, and opens for the saved version.
    const dialog = await screen.findByTestId('survey-open-confirmation');
    await waitFor(() =>
      expect(within(dialog).getByTestId('survey-status-confirm')).not.toBeDisabled(),
    );
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));

    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    const getsAfterSave = apiRequest.mock.calls.filter(
      ([method, path]) => method === 'GET' && path === `/surveys/${SURVEY_ID}`,
    );
    expect(getsAfterSave.length).toBeGreaterThanOrEqual(2);
    expect(savedQuestionCount).toBe(1);
    expect(calls('POST', `/surveys/${SURVEY_ID}/open`)).toHaveLength(1);
    expect(calls('POST', `/surveys/${SURVEY_ID}/open`)[0]?.[2]).toEqual(
      expect.objectContaining({
        ifMatch: '2026-07-20T00:00:01.000Z',
      }),
    );
    expect(
      screen.queryByText('설문 시작 전에 질문을 하나 이상 추가해야 합니다.'),
    ).not.toBeInTheDocument();
  });

  it('does not open the survey when saving the draft fails after confirming start', async () => {
    apiClient.mockImplementation(async (method: string, path: string) => {
      if (method === 'PUT' && path === `/surveys/${SURVEY_ID}/draft`)
        throw new Error('question save failed');
      return { data: {} };
    });
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
    );

    fireEvent.click(screen.getByTestId('survey-question-kind-single_choice'));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '추가 질문' } });
    fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '예' } });
    fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '아니오' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '설문 시작' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));

    expect(await screen.findByText('저장하지 못했습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-open-confirmation')).not.toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls('POST', `/surveys/${SURVEY_ID}/open`)).toHaveLength(0);
  });

  it('hides Launch when the builder survey is open', async () => {
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, status: 'open' }} canManage onBack={vi.fn()} />,
    );

    await screen.findByTestId('survey-builder');
    expect(screen.queryByRole('button', { name: '설문 시작' })).not.toBeInTheDocument();
  });

  it('hides Launch without survey.manage even for a draft survey', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage={false} onBack={vi.fn()} />);

    await screen.findByTestId('survey-builder');
    expect(screen.queryByRole('button', { name: '설문 시작' })).not.toBeInTheDocument();
  });

  it('disables 설문 start and explains how to proceed when there are no questions', async () => {
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
    );

    const startButton = screen.getByRole('button', { name: '설문 시작' });
    expect(startButton).toBeDisabled();
    expect(startButton).toHaveAccessibleDescription('시작하려면 질문을 하나 이상 추가하세요.');
  });

  it('keeps an untouched empty draft clean', async () => {
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
    );

    expect(screen.queryByText('저장되지 않은 변경 사항')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '초안 저장' })).toHaveAttribute('aria-disabled', 'true');
  });

  it.each(['back button', 'router navigation'] as const)(
    'asks before leaving a dirty 설문 builder through %s',
    async (departure) => {
      const { router } = renderBuilderRouteWithRouter();
      await screen.findByTestId('survey-builder');
      fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), {
        target: { value: '수정한 제목' },
      });

      const navigateAway = async () => {
        if (departure === 'back button') {
          fireEvent.click(screen.getByRole('button', { name: '뒤로' }));
        } else {
          await act(async () => {
            void router.navigate({ to: '/away' as never });
            await Promise.resolve();
          });
        }
      };
      await navigateAway();

      expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
      await waitFor(() => expect(screen.queryByText('변경사항이 저장되지 않았습니다')).toBeNull());
      expect(screen.getByTestId('survey-builder')).toBeInTheDocument();

      await navigateAway();
      expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '이동' }));
      expect(await screen.findByTestId('survey-builder-away')).toBeInTheDocument();
    },
  );

  it.each(['back button', 'router navigation'] as const)(
    'shows exactly one leave dialog for a dirty 설문 builder through %s, and none after confirming',
    async (departure) => {
      const { router } = renderBuilderRouteWithRouter();
      await screen.findByTestId('survey-builder');
      fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), {
        target: { value: '수정한 제목' },
      });
      if (departure === 'back button') {
        fireEvent.click(screen.getByRole('button', { name: '뒤로' }));
      } else {
        await act(async () => {
          void router.navigate({ to: '/away' as never });
          await Promise.resolve();
        });
      }
      await screen.findByText('변경사항이 저장되지 않았습니다');
      expect(screen.getAllByText('변경사항이 저장되지 않았습니다')).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: '이동' })).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: '이동' }));
      expect(await screen.findByTestId('survey-builder-away')).toBeInTheDocument();
      expect(screen.queryByText('변경사항이 저장되지 않았습니다')).toBeNull();
    },
  );

  it.each([
    ['clean', false],
    ['dirty', true],
  ] as const)('blocks browser unload only when the builder is %s', async (_state, isDirty) => {
    const initialUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.history.replaceState(null, '', '/builder');
    const browserHistory = createBrowserHistory();
    const { router, view } = renderBuilderRouteWithRouter(browserHistory);

    try {
      await screen.findByTestId('survey-builder');
      if (isDirty) {
        fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), {
          target: { value: '수정한 제목' },
        });
      }

      const beforeUnload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(beforeUnload);

      expect(beforeUnload.defaultPrevented).toBe(isDirty);
    } finally {
      view.unmount();
      router.history.destroy();
      window.history.replaceState(null, '', initialUrl);
    }
  });

  it.each(['saved draft', 'started 설문'] as const)(
    'leaves without a dirty warning after a successful %s',
    async (action) => {
      const { router } = renderBuilderRouteWithRouter();
      await screen.findByTestId('survey-builder');
      fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), {
        target: { value: '저장할 제목' },
      });

      if (action === 'saved draft') {
        fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
        await waitFor(() => {
          expect(screen.getByRole('textbox', { name: '설문 제목' })).not.toHaveAttribute('readonly');
          expect(screen.getByRole('button', { name: '초안 저장' })).toHaveAttribute(
            'aria-disabled',
            'true',
          );
        });
        await act(async () => {
          void router.navigate({ to: '/away' as never });
          await Promise.resolve();
        });
      } else {
        fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
        const dialog = await screen.findByTestId('survey-open-confirmation');
        await waitFor(() =>
          expect(within(dialog).getByTestId('survey-status-confirm')).not.toBeDisabled(),
        );
        fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
      }

      expect(await screen.findByTestId('survey-builder-away')).toBeInTheDocument();
      expect(screen.queryByText('변경사항이 저장되지 않았습니다')).not.toBeInTheDocument();
      expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1);
      if (action === 'started 설문')
        expect(calls('POST', `/surveys/${SURVEY_ID}/open`)).toHaveLength(1);
    },
  );

  it('shows a distinct Launch message for an invalid survey transition', async () => {
    apiClient.mockRejectedValue({
      status: 422,
      envelope: {
        code: 'validation.failed',
        message: 'invalid survey transition',
        detail: { fields: [{ path: ['status'], code: 'invalid_transition' }] },
      },
    });
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    fireEvent.click(
      within(await screen.findByTestId('survey-open-confirmation')).getByTestId(
        'survey-status-confirm',
      ),
    );

    expect(
      await screen.findByText('이 설문은 더 이상 시작할 수 없는 상태입니다.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('설문 시작 전에 질문을 하나 이상 추가해야 합니다.'),
    ).not.toBeInTheDocument();
  });

  it('closes an open survey through its detail confirmation', async () => {
    apiClient
      .mockRejectedValueOnce({
        status: 422,
        envelope: {
          code: 'validation.failed',
          message: 'invalid survey transition',
          detail: { fields: [{ path: ['status'], code: 'invalid_transition' }] },
        },
      })
      .mockResolvedValueOnce({ data: { ...survey, status: 'closed' } });
    renderDetailWithRouter({ ...survey, status: 'open' }, true);

    fireEvent.click(await screen.findByRole('button', { name: '설문 종료' }));
    fireEvent.click(
      within(await screen.findByTestId('survey-close-confirmation')).getByTestId(
        'survey-status-confirm',
      ),
    );
    expect(
      await screen.findByText('이 설문은 더 이상 종료할 수 없는 상태입니다.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('survey-close-confirmation')).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByTestId('survey-close-confirmation')).getByTestId('survey-status-confirm'),
    );

    await waitFor(() => expect(apiClient).toHaveBeenCalledWith('POST', `/surveys/${SURVEY_ID}/close`));
  });

  it('hides Close survey for a manageable draft survey', async () => {
    renderDetailWithRouter(survey, true);
    await screen.findByTestId('survey-detail');
    expect(screen.queryByRole('button', { name: '설문 종료' })).not.toBeInTheDocument();
  });

  it('hides Close survey for a manageable closed survey', async () => {
    renderDetailWithRouter({ ...survey, status: 'closed' }, true);
    await screen.findByTestId('survey-detail');
    expect(screen.queryByRole('button', { name: '설문 종료' })).not.toBeInTheDocument();
  });

  it('hides Close survey for an open survey without management permission', async () => {
    renderDetailWithRouter({ ...survey, status: 'open' }, false);
    await screen.findByTestId('survey-detail');
    expect(screen.queryByRole('button', { name: '설문 종료' })).not.toBeInTheDocument();
  });

  it('invalidates and refetches the survey list after Launch', async () => {
    const listAfterLaunch = [{ ...survey, status: 'open' as const }];
    // #398: GET /surveys is parsed at the seam by apiRequest; the Launch
    // mutation still rides apiClient.
    apiRequest.mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path === '/surveys') return { data: listAfterLaunch };
      return { data: survey };
    });
    apiClient.mockImplementation(async (method: string, path: string) => {
      if (method === 'POST' && path === `/surveys/${SURVEY_ID}/open`)
        return { data: listAfterLaunch[0] };
      return { data: survey };
    });
    function LaunchWithList() {
      const list = useSurveys();
      return (
        <>
          <SurveyList
            surveys={list.data ?? []}
            isLoading={list.isLoading}
            error={list.error}
            onSelect={vi.fn()}
          />
          <SurveyBuilder survey={survey} canManage onBack={vi.fn()} />
        </>
      );
    }
    renderWithQuery(<LaunchWithList />);

    expect(await screen.findByText('Q3 사용성 진단')).toBeInTheDocument();
    await screen.findByTestId('survey-builder');
    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    fireEvent.click(
      within(await screen.findByTestId('survey-open-confirmation')).getByTestId(
        'survey-status-confirm',
      ),
    );

    await waitFor(() =>
      expect(
        apiRequest.mock.calls.filter((call) => call[0] === 'GET' && call[1] === '/surveys'),
      ).toHaveLength(2),
    );
    expect(screen.getByTestId(`survey-row-${SURVEY_ID}`)).toHaveTextContent('진행 중');
  });

  it.each(['open', 'closed'] as const)(
    'links %s surveys to their result summary',
    async (status) => {
      renderDetailWithRouter({ ...survey, status }, true);

      const link = await screen.findByRole('link', { name: '결과 요약 보기' });
      expect(link).toHaveAttribute('href', `/surveys/${SURVEY_ID}/results`);
    },
  );

  it('does not link a draft survey to unavailable results', async () => {
    renderDetailWithRouter(survey, true);

    await screen.findByTestId('survey-detail');
    expect(screen.queryByRole('link', { name: '결과 요약 보기' })).not.toBeInTheDocument();
  });

  it('AC-1 keeps a prompt edit local until Save draft', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    fireEvent.change(screen.getByDisplayValue('도움이 되었나요?'), {
      target: { value: '저장 전 로컬 프롬프트' },
    });
    // react-query's mutate() reaches apiClient on a later microtask. Asserting
    // synchronously would pass even if the edit did fire a request, so drain
    // the queue first — otherwise this oracle has nothing to catch.
    await act(async () => {
      await Promise.resolve();
    });

    expect(apiClient).not.toHaveBeenCalled();
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '초안 저장' })).toBeEnabled();
  });

  it('keeps real builder title and question edits after opening and closing preview', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), {
      target: { value: '저장 전 제목' },
    });
    fireEvent.change(screen.getByDisplayValue('도움이 되었나요?'), {
      target: { value: '저장 전 질문' },
    });

    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
    await screen.findByRole('dialog', { name: '응답자 미리보기' });
    fireEvent.keyDown(document.body, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: '설문 제목' })).toHaveValue('저장 전 제목');
    expect(screen.getByDisplayValue('저장 전 질문')).toBeInTheDocument();
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
    expect(apiClient).not.toHaveBeenCalled();
    expect(apiRequest.mock.calls.filter(([method]) => method !== 'GET')).toHaveLength(0);
  });

  it('AC-2 saves one changed question once and marks the draft saved', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);
    fireEvent.change(screen.getByDisplayValue('도움이 되었나요?'), {
      target: { value: '저장된 질문 프롬프트' },
    });

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() =>
      expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1),
    );
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions[0]).toMatchObject({
      id: QUESTION_ID_1,
      prompt: '저장된 질문 프롬프트',
    });
    const expectedSavedAt = '2026-07-20T00:00:02.000Z';
    const stamp = await screen.findByText(`summary:${expectedSavedAt}`, { selector: 'time' });
    expect(stamp).toHaveAttribute('datetime', expectedSavedAt);
    expect(stamp.parentElement).toHaveTextContent(`저장 시각 summary:${expectedSavedAt}`);
    expect(screen.getByRole('button', { name: '초안 저장' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('locks title input during save and unlocks after confirming read so the next edit can save', async () => {
    let resolveFirstSave!: (value: { data: Survey }) => void;
    const firstSave = new Promise<{ data: Survey }>((resolve) => {
      resolveFirstSave = resolve;
    });
    let draftSaveCount = 0;
    apiClient.mockImplementation(async (method: string, path: string) => {
      if (method === 'PUT' && path === `/surveys/${SURVEY_ID}/draft`) {
        draftSaveCount += 1;
        if (draftSaveCount === 1) return firstSave;
      }
      return { data: survey };
    });
    const { router } = renderBuilderRouteWithRouter();
    await screen.findByTestId('survey-builder');

    const titleInput = screen.getByRole('textbox', { name: '설문 제목' });
    fireEvent.change(titleInput, {
      target: { value: '첫 번째 저장 제목' },
    });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.title).toBe(
      '첫 번째 저장 제목',
    );
    expect(titleInput).toHaveAttribute('readonly');

    fireEvent.change(titleInput, {
      target: { value: '저장 중 바꾼 제목' },
    });
    expect(titleInput).toHaveValue('첫 번째 저장 제목');
    await act(async () => resolveFirstSave({ data: { ...survey, title: '첫 번째 저장 제목', updated_at: '2026-07-20T00:00:01.000Z' } }));

    await waitFor(() => expect(titleInput).not.toHaveAttribute('readonly'));
    fireEvent.change(titleInput, {
      target: { value: '저장 후 바꾼 제목' },
    });
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
    await act(async () => {
      void router.navigate({ to: '/away' as never });
      await Promise.resolve();
    });
    expect(await screen.findByText('변경사항이 저장되지 않았습니다')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByText('변경사항이 저장되지 않았습니다')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(2));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[1]?.[2].body.title).toBe(
      '저장 후 바꾼 제목',
    );
    await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());

    await act(async () => {
      void router.navigate({ to: '/away' as never });
      await Promise.resolve();
    });
    expect(await screen.findByTestId('survey-builder-away')).toBeInTheDocument();
  });

  it('saves a subsequent title edit before launching after the earlier save confirms', async () => {
    let resolveFirstSave!: (value: { data: Survey }) => void;
    const firstSave = new Promise<{ data: Survey }>((resolve) => {
      resolveFirstSave = resolve;
    });
    let resolveSecondSave!: (value: { data: Survey }) => void;
    const secondSave = new Promise<{ data: Survey }>((resolve) => {
      resolveSecondSave = resolve;
    });
    let draftSaveCount = 0;
    apiClient.mockImplementation(async (method: string, path: string) => {
      if (method === 'PUT' && path === `/surveys/${SURVEY_ID}/draft`) {
        draftSaveCount += 1;
        if (draftSaveCount === 1) return firstSave;
        if (draftSaveCount === 2) return secondSave;
      }
      if (method === 'POST' && path === `/surveys/${SURVEY_ID}/open`) {
        if (hostServerState) {
          hostServerState.survey = { ...hostServerState.survey, status: 'open' };
        }
        return { data: { ...survey, status: 'open' } };
      }
      return { data: survey };
    });
    const onBack = vi.fn();
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={onBack} />);

    const titleInput = screen.getByRole('textbox', { name: '설문 제목' });
    fireEvent.change(titleInput, {
      target: { value: '시작 전 저장 제목' },
    });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    expect(titleInput).toHaveAttribute('readonly');

    await act(async () =>
      resolveFirstSave({
        data: { ...survey, title: '시작 전 저장 제목', updated_at: '2026-07-20T00:00:01.000Z' },
      }),
    );
    await waitFor(() => expect(titleInput).not.toHaveAttribute('readonly'));

    fireEvent.change(titleInput, {
      target: { value: '저장 후 수정한 제목' },
    });
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    const dialog = await screen.findByTestId('survey-open-confirmation');
    await waitFor(() =>
      expect(within(dialog).getByTestId('survey-status-confirm')).not.toBeDisabled(),
    );
    fireEvent.click(within(dialog).getByTestId('survey-status-confirm'));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(2));
    expect(calls('POST', `/surveys/${SURVEY_ID}/open`)).toHaveLength(0);
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[1]?.[2].body.title).toBe(
      '저장 후 수정한 제목',
    );
    await act(async () =>
      resolveSecondSave({
        data: { ...survey, title: '저장 후 수정한 제목', updated_at: '2026-07-20T00:00:02.000Z' },
      }),
    );
    await waitFor(() => expect(calls('POST', `/surveys/${SURVEY_ID}/open`)).toHaveLength(1));
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  it('locks question edits during a draft save and allows editing after confirming read', async () => {
    let resolveFirstSave!: (value: { data: Survey }) => void;
    const firstSave = new Promise<{ data: Survey }>((resolve) => {
      resolveFirstSave = resolve;
    });
    const secondQuestion = question(QUESTION_ID_2, '다음 질문', 1);
    let putCount = 0;
    apiClient.mockImplementation(async (method: string, path: string, opts?: { body?: { questions: SurveyQuestion[] } }) => {
      if (method === 'PUT' && path === `/surveys/${SURVEY_ID}/draft`) {
        putCount += 1;
        if (putCount === 1) return firstSave;
        return {
          data: {
            ...survey,
            updated_at: '2026-07-20T00:00:02.000Z',
            questions: (opts?.body?.questions ?? []).map((q, index) => ({
              ...secondQuestion,
              ...q,
              sort_order: index,
            })),
          },
        };
      }
      return { data: survey };
    });
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: [...(survey.questions ?? []), secondQuestion] }}
        canManage
        onBack={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByDisplayValue('도움이 되었나요?'), {
      target: { value: '첫 질문 저장 값' },
    });
    fireEvent.click(screen.getByText('Q2'));
    fireEvent.change(screen.getByDisplayValue('다음 질문'), {
      target: { value: '두 번째 질문 저장 값' },
    });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));

    // Question selection still works while locked, and prompt is readOnly.
    fireEvent.click(screen.getByText('Q1'));
    const q1Input = screen.getByDisplayValue('첫 질문 저장 값');
    expect(q1Input).toHaveAttribute('readonly');
    await act(async () =>
      resolveFirstSave({
        data: {
          ...survey,
          updated_at: '2026-07-20T00:00:01.000Z',
          questions: [
            { ...(survey.questions?.[0] as SurveyQuestion), prompt: '첫 질문 저장 값' },
            { ...secondQuestion, prompt: '두 번째 질문 저장 값' },
          ],
        },
      }),
    );

    await waitFor(() => expect(q1Input).not.toHaveAttribute('readonly'));
    fireEvent.change(q1Input, {
      target: { value: '첫 질문 저장 후 수정 값' },
    });
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(2));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[1]?.[2].body.questions[0]).toMatchObject({
      id: QUESTION_ID_1,
      prompt: '첫 질문 저장 후 수정 값',
    });
    await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());
  });

  it('adds a choice option with a unique key and saves a valid question input', async () => {
    const initialOptions = survey.questions?.[0]?.options ?? [];
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '옵션 추가' }));
    expect(screen.getByLabelText('옵션 3')).toHaveValue('');
    expect(screen.getByLabelText('옵션 3')).toHaveAttribute('placeholder', '옵션 3');
    fireEvent.change(screen.getByLabelText('옵션 3'), { target: { value: '기타' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    const firstQuestion = calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions[0];
    const { id: _id, ...sentQuestion } = firstQuestion;
    const parsed = parseBackendQuestionInput(sentQuestion);
    const options = parsed.options ?? [];

    expect(options).toHaveLength(3);
    expect(options.slice(0, 2).map((option) => option.key)).toEqual(
      initialOptions.map((option) => option.key),
    );
    expect(options[2]?.label).toBe('기타');
    expect(new Set(options.map((option) => option.key)).size).toBe(3);
  });

  it.each([
    [
      'getRandomValues only',
      {
        getRandomValues: (values: Uint32Array) => {
          values.set([1, 2, 3, 4]);
          return values;
        },
      },
    ],
  ] as const)('adds an option when %s', async (_label, cryptoValue) => {
    const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    let unmount: (() => void) | undefined;
    try {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: cryptoValue,
      });
      unmount = (
        await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />)
      ).unmount;
      fireEvent.click(screen.getByRole('button', { name: '옵션 추가' }));
      fireEvent.change(screen.getByLabelText('옵션 3'), { target: { value: '기타' } });
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

      await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
      const firstQuestion = calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions[0];
      const { id: _id, ...sentQuestion } = firstQuestion;
      const parsed = parseBackendQuestionInput(sentQuestion);
      expect(parsed.options).toHaveLength(3);
    } finally {
      unmount?.();
      if (cryptoDescriptor) Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
      else Reflect.deleteProperty(globalThis, 'crypto');
    }
  });

  it.each([
    [
      'getRandomValues only',
      {
        getRandomValues: (values: Uint32Array) => {
          values.set([1, 2, 3, 4]);
          return values;
        },
      },
    ],
  ] as const)('W-823 adds questions with unique ids when %s', async (_label, cryptoValue) => {
    const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    let unmount: (() => void) | undefined;
    try {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: cryptoValue,
      });
      unmount = (
        await renderBuilder(
          <SurveyBuilder survey={{ ...survey, questions: [] }} canManage onBack={vi.fn()} />,
        )
      ).unmount;

      fireEvent.click(screen.getByTestId('survey-question-kind-single_choice'));
      fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));

      const ids = screen
        .getAllByTestId(/^survey-question-row-/)
        .map((row) => row.getAttribute('data-testid')?.replace('survey-question-row-', ''));
      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
    } finally {
      unmount?.();
      if (cryptoDescriptor) Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
      else Reflect.deleteProperty(globalThis, 'crypto');
    }
  });

  it('removes options down to two while preserving the remaining keys', async () => {
    const parent = survey.questions?.[0] as SurveyQuestion;
    const initialOptions = [...(parent.options ?? []), { key: 'maybe', label: '잘 모르겠어요' }];
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: [{ ...parent, options: initialOptions }] }}
        canManage
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '옵션 3 삭제' }));
    expect(screen.getByLabelText('옵션 1')).toHaveValue('예');
    expect(screen.getByLabelText('옵션 2')).toHaveValue('아니오');
    expect(screen.getByRole('button', { name: '옵션 1 삭제' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '옵션 2 삭제' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    const firstQuestion = calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions[0];
    const { id: _id, ...sentQuestion } = firstQuestion;
    const parsed = parseBackendQuestionInput(sentQuestion);
    expect(parsed.options?.map((option) => option.key)).toEqual(
      initialOptions.slice(0, 2).map((option) => option.key),
    );
  });

  it('shows empty option errors and blocks saving or launching invalid questions', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '   ' } });
    expect(screen.queryByText('옵션을 입력하세요.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByText('옵션을 입력하세요.')).toBeInTheDocument();
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls('PATCH', `/surveys/${SURVEY_ID}/questions/${QUESTION_ID_1}`)).toHaveLength(0);
    expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
    expect(screen.queryByTestId('survey-open-confirmation')).toBeNull();
    expect(screen.getByText('옵션을 입력하세요.')).toBeInTheDocument();
    expect(calls('PATCH', `/surveys/${SURVEY_ID}/questions/${QUESTION_ID_1}`)).toHaveLength(0);
    expect(calls('POST', `/surveys/${SURVEY_ID}/open`)).toHaveLength(0);
  });

  it('resets question validation errors after a successful draft save', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('질문 제목'), {
      target: { value: '업데이트된 질문' },
    });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
    expect(screen.queryByText('질문을 입력하세요.')).not.toBeInTheDocument();
    expect(screen.getByLabelText('질문 제목')).toHaveAttribute('aria-invalid', 'false');

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByText('질문을 입력하세요.')).toBeInTheDocument();
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1);
  });

  it.each(['draft-save', 'launch'] as const)(
    'selects the first question with a blank option on %s',
    async (action) => {
      const parent = survey.questions?.[0] as SurveyQuestion;
      const second: SurveyQuestion = {
        ...parent,
        id: QUESTION_ID_2,
        prompt: '다음 질문',
        sort_order: 1,
      };
      await renderBuilder(
        <SurveyBuilder
          survey={{ ...survey, questions: [parent, second] }}
          canManage
          onBack={vi.fn()}
        />,
      );

      fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '   ' } });
      fireEvent.click(screen.getByText('Q2'));
      if (action === 'draft-save') {
        fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
        expect(screen.queryByTestId('survey-open-confirmation')).toBeNull();
      }

      await waitFor(() => expect(screen.getByLabelText('질문 제목')).toHaveValue(parent.prompt));
      expect(await screen.findByText('옵션을 입력하세요.')).toBeInTheDocument();
    },
  );

  it.each(['draft-save', 'launch'] as const)(
    'W-823 rejects whitespace-only prompts before %s and selects the first invalid question',
    async (action) => {
      const first = survey.questions?.[0] as SurveyQuestion;
      const second = { ...question(QUESTION_ID_2, '다음 질문', 1) };
      await renderBuilder(
        <SurveyBuilder
          survey={{ ...survey, questions: [first, second] }}
          canManage
          onBack={vi.fn()}
        />,
      );

      fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '   ' } });
      fireEvent.click(screen.getByText('Q2'));
      if (action === 'draft-save') {
        fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
        await act(async () => {
          await Promise.resolve();
        });
      } else {
        fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
        expect(screen.queryByTestId('survey-open-confirmation')).toBeNull();
      }

      const firstRow = screen.getByTestId(`survey-question-row-${QUESTION_ID_1}`);
      const secondRow = screen.getByTestId(`survey-question-row-${QUESTION_ID_2}`);
      expect(firstRow).toHaveClass('bg-surface-card');
      expect(secondRow).not.toHaveClass('bg-surface-card');
      expect(screen.getByLabelText('질문 제목')).toHaveValue('   ');
      expect(screen.getByLabelText('질문 제목')).toHaveAttribute('aria-invalid', 'true');
      expect(await screen.findByText('질문을 입력하세요.')).toBeInTheDocument();
      expect(calls('PATCH', `/surveys/${SURVEY_ID}/questions/${QUESTION_ID_1}`)).toHaveLength(0);
      expect(calls('PATCH', `/surveys/${SURVEY_ID}/questions/${QUESTION_ID_2}`)).toHaveLength(0);
      expect(calls('POST', `/surveys/${SURVEY_ID}/open`)).toHaveLength(0);
      expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
      if (action === 'launch') {
        expect(screen.queryByTestId('survey-open-confirmation')).not.toBeInTheDocument();
        expect(screen.queryByText('빈 옵션을 채운 후 다시 시작하세요.')).not.toBeInTheDocument();
      }
    },
  );

  it('W-823 blocks changing a branch parent to multiple choice and saves only backend-valid bodies', async () => {
    const parentId = '11111111-1111-4111-8111-111111111111';
    const childId = '22222222-2222-4222-8222-222222222222';
    const parent = { ...(survey.questions?.[0] as SurveyQuestion), id: parentId };
    const child: SurveyQuestion = {
      ...parent,
      id: childId,
      prompt: '추가 질문',
      branch_depth: 1,
      branch_parent_question_id: parentId,
      branch_trigger_option_key: 'no',
      sort_order: 1,
    };
    const initialQuestions = [parent, child];
    installQuestionServerOracle(initialQuestions);
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: initialQuestions }}
        canManage
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: '질문 유형' }));
    fireEvent.click(
      await screen.findByRole('option', { name: SURVEY_QUESTION_KIND_LABELS.multiple_choice }),
    );

    expect(
      await screen.findByText('분기 질문이 있으면 복수 선택으로 바꿀 수 없습니다.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '질문 유형' })).toHaveTextContent(
      SURVEY_QUESTION_KIND_LABELS.single_choice,
    );

    fireEvent.click(screen.getByText('Q2'));
    fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
    fireEvent.click(await screen.findByRole('option', { name: '분기 없음' }));
    fireEvent.click(screen.getByText('Q1'));

    expect(
      screen.queryByText('분기 질문이 있으면 복수 선택으로 바꿀 수 없습니다.'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '질문 유형' })).not.toHaveAttribute(
      'aria-invalid',
      'true',
    );

    fireEvent.click(screen.getByText('Q2'));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '수정한 추가 질문' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '초안 저장' })).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
    const savedQuestions = calls('PUT', `/surveys/${survey.id}/draft`)[0]?.[2].body.questions as Array<{ id: string; prompt: string }>;
    expect(savedQuestions.find((q) => q.id === childId)?.prompt).toBe('수정한 추가 질문');
    expect(savedQuestions.find((q) => q.id === parentId)).toBeDefined();
  });

  it('W-827 excludes in-session children from parent choices while allowing multiple children', async () => {
    const parent = survey.questions?.[0] as SurveyQuestion;
    const parentLabel = `Q${parent.sort_order + 1} · ${parent.prompt}`;
    const child: SurveyQuestion = {
      ...parent,
      id: QUESTION_ID_2,
      prompt: '첫 번째 조건부 질문',
      sort_order: 1,
    };
    const candidate = question(QUESTION_ID_3, '추가 질문', 2);
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: [parent, child, candidate] }}
        canManage
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText('Q2'));
    fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
    fireEvent.click(await screen.findByRole('option', { name: parentLabel }));

    fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
    const currentParent = await screen.findByRole('option', { name: parentLabel });
    expect(currentParent).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByRole('option', { name: parentLabel })).toHaveLength(1);
    fireEvent.keyDown(document.body, { key: 'Escape' });

    fireEvent.click(screen.getByText('Q3'));
    fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));

    expect(screen.getByRole('option', { name: parentLabel })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: child.prompt })).not.toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.click(screen.getByText('Q1'));
    expect(screen.queryByRole('combobox', { name: '분기 부모 질문' })).not.toBeInTheDocument();
  });

  it.each([
    ['changes its parent to text', 'change-kind'],
    ['removes its trigger option', 'remove-trigger'],
  ] as const)('W-827 deletes a removed branch child before it %s', async (_label, change) => {
    const parentId = '11111111-1111-4111-8111-111111111111';
    const childId = '22222222-2222-4222-8222-222222222222';
    const parent = { ...(survey.questions?.[0] as SurveyQuestion), id: parentId };
    const child: SurveyQuestion = {
      ...parent,
      id: childId,
      prompt: '조건부 질문',
      branch_depth: 1,
      branch_parent_question_id: parentId,
      branch_trigger_option_key: 'no',
      sort_order: 1,
    };
    installQuestionServerOracle([parent, child]);
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: [parent, child] }}
        canManage
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(
      within(screen.getByTestId(`survey-question-row-${childId}`)).getByLabelText('Q2 질문 삭제'),
    );
    if (change === 'change-kind') {
      fireEvent.click(screen.getByRole('combobox', { name: '질문 유형' }));
      fireEvent.click(
        await screen.findByRole('option', { name: SURVEY_QUESTION_KIND_LABELS.text }),
      );
    } else {
      fireEvent.click(screen.getByRole('button', { name: '옵션 추가' }));
      fireEvent.change(screen.getByLabelText('옵션 3'), { target: { value: '기타' } });
      fireEvent.click(screen.getByRole('button', { name: '옵션 2 삭제' }));
    }
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => {
      const saveComplete =
        screen.queryByText('저장 시각') !== null ||
        screen.queryByText('저장하지 못했습니다.') !== null;
      expect(saveComplete).toBe(true);
    });
    expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
    const savedQuestions = calls('PUT', `/surveys/${survey.id}/draft`)[0]?.[2].body.questions as Array<{ id: string }>;
    expect(savedQuestions.map((q) => q.id)).toEqual([parentId]);
  });

  it('W-827 deletes a newly saved child before deleting its parent', async () => {
    const parentId = '11111111-1111-4111-8111-111111111111';
    const parent = { ...(survey.questions?.[0] as SurveyQuestion), id: parentId };
    installQuestionServerOracle([parent]);
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [parent] }} canManage onBack={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '조건부 질문' } });
    fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '예' } });
    fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '아니오' } });
    fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
    fireEvent.click(await screen.findByRole('option', { name: `Q1 · ${parent.prompt}` }));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());

    const createdId = (calls('PUT', `/surveys/${survey.id}/draft`)[0]?.[2].body.questions as Array<{ id: string }>)[1]?.id;
    if (!createdId) throw new Error('Expected created question id');
    fireEvent.click(
      within(screen.getByTestId(`survey-question-row-${createdId}`)).getByLabelText('Q2 질문 삭제'),
    );
    fireEvent.click(
      within(screen.getByTestId(`survey-question-row-${parentId}`)).getByLabelText('Q1 질문 삭제'),
    );
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(calls('PUT', `/surveys/${survey.id}/draft`)).toHaveLength(2));
    expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
    expect(calls('PUT', `/surveys/${survey.id}/draft`)[1]?.[2].body.questions).toEqual([]);
  });

  it('W-827 confirms and detaches children before deleting their parent', async () => {
    const parentId = '11111111-1111-4111-8111-111111111111';
    const childId = '22222222-2222-4222-8222-222222222222';
    const parent = { ...(survey.questions?.[0] as SurveyQuestion), id: parentId };
    const child: SurveyQuestion = {
      ...parent,
      id: childId,
      prompt: '조건부 질문',
      branch_depth: 1,
      branch_parent_question_id: parentId,
      branch_trigger_option_key: 'no',
      sort_order: 1,
    };
    installQuestionServerOracle([parent, child]);
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: [parent, child] }}
        canManage
        onBack={vi.fn()}
      />,
    );

    const parentRow = screen.getByTestId(`survey-question-row-${parentId}`);
    fireEvent.click(within(parentRow).getByLabelText('Q1 질문 삭제'));
    const confirmation = await screen.findByRole('alertdialog');
    expect(confirmation).toHaveTextContent('1개 질문의 분기 조건이 해제됩니다.');
    fireEvent.click(within(confirmation).getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(calls('PATCH', `/surveys/${survey.id}/questions/${childId}`)).toHaveLength(0);
    expect(calls('DELETE', `/surveys/${survey.id}/questions/${parentId}`)).toHaveLength(0);
    fireEvent.click(screen.getByText('Q2'));
    expect(screen.getByRole('combobox', { name: '분기 부모 질문' })).toHaveTextContent(
      parent.prompt,
    );

    fireEvent.click(within(parentRow).getByLabelText('Q1 질문 삭제'));
    const secondConfirmation = await screen.findByRole('alertdialog');
    fireEvent.click(within(secondConfirmation).getByRole('button', { name: '삭제' }));
    expect(screen.queryByTestId(`survey-question-row-${parentId}`)).not.toBeInTheDocument();
    expect(screen.getByTestId(`survey-question-row-${childId}`)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '분기 부모 질문' })).toHaveTextContent('분기 없음');

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());

    expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
    const savedQuestions = calls('PUT', `/surveys/${survey.id}/draft`)[0]?.[2].body.questions as Array<Record<string, unknown>>;
    expect(savedQuestions).toHaveLength(1);
    expect(savedQuestions[0]?.id).toBe(childId);
    expect(savedQuestions[0]).not.toHaveProperty('branch_parent_question_id');
  });

  it.each(['draft-save', 'launch'] as const)(
    'W-827 blocks a whitespace-only 설문 title before %s',
    async (action) => {
      await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);
      const titleInput = screen.getByRole('textbox', { name: '설문 제목' });
      fireEvent.change(titleInput, { target: { value: '   ' } });

      expect(titleInput).toHaveAttribute('aria-invalid', 'true');
      expect(titleInput).toHaveAccessibleDescription('설문 제목을 입력하세요.');

      if (action === 'draft-save') {
        fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
        expect(screen.queryByTestId('survey-open-confirmation')).toBeNull();
      }

      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByText('설문 제목을 입력하세요.')).toBeInTheDocument();
      expect(calls('PATCH', `/surveys/${survey.id}`)).toHaveLength(0);
      expect(calls('PATCH', `/surveys/${survey.id}/questions/${QUESTION_ID_1}`)).toHaveLength(0);
      expect(calls('POST', `/surveys/${survey.id}/open`)).toHaveLength(0);
      expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
    },
  );

  it.each([
    ['empty minimum', '최소 점수', '', 'draft-save'],
    ['decimal minimum', '최소 점수', '1.5', 'draft-save'],
    ['minimum not below maximum', '최소 점수', '6', 'draft-save'],
    ['minimum below zero', '최소 점수', '-1', 'draft-save'],
    ['maximum above ten', '최대 점수', '11', 'draft-save'],
    ['empty minimum', '최소 점수', '', 'launch'],
    ['decimal minimum', '최소 점수', '1.5', 'launch'],
    ['minimum not below maximum', '최소 점수', '6', 'launch'],
    ['minimum below zero', '최소 점수', '-1', 'launch'],
    ['maximum above ten', '최대 점수', '11', 'launch'],
  ] as const)(
    'W-827 blocks an invalid rating range (%s) and selects that question',
    async (_label, fieldLabel, value, action) => {
      const first = survey.questions?.[0] as SurveyQuestion;
      const rating: SurveyQuestion = {
        ...first,
        id: QUESTION_ID_2,
        prompt: '만족도',
        kind: 'rating',
        options: null,
        rating_min: 1,
        rating_max: 5,
        sort_order: 1,
      };
      const third = question(QUESTION_ID_3, '추가 질문', 2);
      await renderBuilder(
        <SurveyBuilder
          survey={{ ...survey, questions: [first, rating, third] }}
          canManage
          onBack={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByText('Q2'));
      fireEvent.change(screen.getByLabelText(fieldLabel), { target: { value } });
      fireEvent.click(screen.getByText('Q3'));
      if (action === 'draft-save') {
        fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: '설문 시작' }));
        expect(screen.queryByTestId('survey-open-confirmation')).toBeNull();
      }

      expect(await screen.findByText(SURVEY_BUILDER_COPY.ratingRange)).toBeInTheDocument();
      expect(screen.getByTestId(`survey-question-row-${QUESTION_ID_2}`)).toHaveClass('bg-surface-card');
      expect(screen.getByLabelText('최소 점수')).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByLabelText('최대 점수')).toHaveAttribute('aria-invalid', 'true');
      await act(async () => {
        await Promise.resolve();
      });
      expect(apiClient).not.toHaveBeenCalled();
      expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
    },
  );

  it('W-827 saves a valid rating range and marks the builder clean', async () => {
    const ratingId = '11111111-1111-4111-8111-111111111111';
    const rating: SurveyQuestion = {
      ...(survey.questions?.[0] as SurveyQuestion),
      id: ratingId,
      prompt: '만족도',
      kind: 'rating',
      options: null,
      rating_min: 1,
      rating_max: 5,
    };
    installQuestionServerOracle([rating]);
    await renderBuilder(
      <SurveyBuilder survey={{ ...survey, questions: [rating] }} canManage onBack={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText('최소 점수'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('최대 점수'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());
    expect(calls('PUT', `/surveys/${survey.id}/draft`)).toHaveLength(1);
    expect(calls('PUT', `/surveys/${survey.id}/draft`)[0]?.[2].body.questions[0]).toMatchObject({
      id: ratingId,
      rating_min: 0,
      rating_max: 10,
    });
  });

  it.each([
    ['creates a new child branching on a newly added option', 'new-child'],
    ['moves a saved child to a newly added option', 'saved-child'],
    ['re-points a saved child after removing its trigger option', 'saved-trigger'],
    ['clears every child branch before changing its parent to text', 'clear-branch'],
  ] as const)('saves valid branch states when it %s', async (_label, flow) => {
    const parentId = '11111111-1111-4111-8111-111111111111';
    const childId = '22222222-2222-4222-8222-222222222222';
    const baseParent = {
      ...(survey.questions?.[0] as SurveyQuestion),
      id: parentId,
    };
    const child: SurveyQuestion = {
      ...baseParent,
      id: childId,
      prompt: '추가 질문',
      branch_depth: 1,
      branch_parent_question_id: parentId,
      branch_trigger_option_key: 'no',
      sort_order: 1,
    };
    const initialQuestions = flow === 'new-child' ? [baseParent] : [baseParent, child];
    installQuestionServerOracle(initialQuestions);
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: initialQuestions }}
        canManage
        onBack={vi.fn()}
      />,
    );

    if (flow === 'new-child') {
      fireEvent.click(screen.getByRole('button', { name: '옵션 추가' }));
      fireEvent.change(screen.getByLabelText('옵션 3'), { target: { value: '옵션 3' } });
      fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
      fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '새 분기 질문' } });
      fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '조건 충족' } });
      fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '조건 미충족' } });
      fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
      fireEvent.click(await screen.findByRole('option', { name: `Q1 · ${baseParent.prompt}` }));
      fireEvent.click(screen.getByRole('combobox', { name: '분기 조건 옵션' }));
      fireEvent.click(await screen.findByRole('option', { name: '옵션 3' }));
    } else if (flow === 'saved-child') {
      const branchNotice = screen.getByText(
        '분기 조건으로 사용 중인 옵션을 삭제하면 첫 번째 남은 옵션으로 변경됩니다.',
      );
      expect(branchNotice).toHaveAttribute('id');
      expect(screen.getByRole('button', { name: '옵션 2 삭제' })).toHaveAttribute(
        'aria-describedby',
        branchNotice.getAttribute('id'),
      );
      fireEvent.click(screen.getByRole('button', { name: '옵션 추가' }));
      fireEvent.change(screen.getByLabelText('옵션 3'), { target: { value: '옵션 3' } });
      fireEvent.click(screen.getByRole('button', { name: '옵션 2 삭제' }));
      fireEvent.click(screen.getByText('Q2'));
      fireEvent.click(screen.getByRole('combobox', { name: '분기 조건 옵션' }));
      fireEvent.click(await screen.findByRole('option', { name: '옵션 3' }));
    } else if (flow === 'saved-trigger') {
      fireEvent.click(screen.getByRole('button', { name: '옵션 추가' }));
      fireEvent.change(screen.getByLabelText('옵션 3'), { target: { value: '옵션 3' } });
      fireEvent.click(screen.getByRole('button', { name: '옵션 2 삭제' }));
    } else {
      fireEvent.click(screen.getByRole('combobox', { name: '질문 유형' }));
      fireEvent.click(
        await screen.findByRole('option', { name: SURVEY_QUESTION_KIND_LABELS.text }),
      );
      expect(
        screen.queryByText(
          '분기 조건으로 사용 중인 옵션을 삭제하면 첫 번째 남은 옵션으로 변경됩니다.',
        ),
      ).not.toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => {
      const saveComplete =
        screen.getByRole('button', { name: '초안 저장' }).getAttribute('aria-disabled') === 'true' ||
        screen.queryByText('저장하지 못했습니다.') !== null;
      expect(saveComplete).toBe(true);
    });

    expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
    const savedQuestions = calls('PUT', `/surveys/${survey.id}/draft`)[0]?.[2].body.questions as Array<
      Record<string, unknown> & { id: string; options?: Array<{ key: string }> }
    >;
    const savedParent = savedQuestions.find((q) => q.id === parentId);
    const savedChild = flow === 'new-child' ? savedQuestions[1] : savedQuestions.find((q) => q.id === childId);
    if (!savedParent || !savedChild) throw new Error('Expected saved parent and child');

    if (flow === 'clear-branch') {
      expect(savedChild).not.toHaveProperty('branch_parent_question_id');
    } else if (flow === 'saved-trigger') {
      expect(savedChild).toMatchObject({ branch_trigger_option_key: 'yes' });
    } else {
      const addedKey = savedParent.options?.at(-1)?.key;
      expect(savedChild).toMatchObject({
        branch_parent_question_id: parentId,
        branch_trigger_option_key: addedKey,
      });
    }
  });

  it.each([
    ['new D selects cleared C', 'new', false],
    ['saved D sorts before cleared C', 'saved', false],
    ['retry after C PATCH fails once', 'saved', true],
  ] as const)(
    'W-829 saves when %s becomes a branch parent in the same session',
    async (_label, downstreamKind, rejectFirstParentPatch) => {
      const rootParentId = '11111111-1111-4111-8111-111111111111';
      const clearedParentId = '22222222-2222-4222-8222-222222222222';
      const savedDownstreamId = '44444444-4444-4444-8444-444444444444';
      const rootParent: SurveyQuestion = {
        ...(survey.questions?.[0] as SurveyQuestion),
        id: rootParentId,
        prompt: '기준 질문',
        sort_order: downstreamKind === 'saved' ? 1 : 0,
      };
      const clearedParent: SurveyQuestion = {
        ...rootParent,
        id: clearedParentId,
        prompt: '기존 분기 질문',
        branch_depth: 1,
        branch_parent_question_id: rootParentId,
        branch_trigger_option_key: 'no',
        sort_order: downstreamKind === 'saved' ? 2 : 1,
      };
      const savedDownstream: SurveyQuestion = {
        ...rootParent,
        id: savedDownstreamId,
        prompt: '후속 질문',
        sort_order: 0,
      };
      const initialQuestions =
        downstreamKind === 'saved'
          ? [savedDownstream, rootParent, clearedParent]
          : [rootParent, clearedParent];
      installQuestionServerOracle(initialQuestions, {
        ...(rejectFirstParentPatch ? { rejectFirstPatchFor: clearedParentId } : {}),
      });
      await renderBuilder(
        <SurveyBuilder
          survey={{ ...survey, questions: initialQuestions }}
          canManage
          onBack={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByText(clearedParent.prompt));
      fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
      fireEvent.click(await screen.findByRole('option', { name: '분기 없음' }));

      if (downstreamKind === 'new') {
        fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
        // #831: new questions start blank; fill them so the draft is valid.
        fireEvent.change(screen.getByLabelText('질문 제목'), {
          target: { value: '새 하위 질문 D' },
        });
        fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '예' } });
        fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '아니오' } });
      } else {
        fireEvent.click(screen.getByText(savedDownstream.prompt));
      }
      fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
      fireEvent.click(
        await screen.findByRole('option', {
          name: (name) => name.endsWith(` · ${clearedParent.prompt}`),
        }),
      );

      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      if (rejectFirstParentPatch) {
        expect(await screen.findByText('저장하지 못했습니다.')).toBeInTheDocument();
        expect(calls('PUT', `/surveys/${survey.id}/draft`)).toHaveLength(1);

        fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      }
      await screen.findByText('저장 시각');

      expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
      const savedQuestions = calls('PUT', `/surveys/${survey.id}/draft`).at(-1)?.[2].body.questions as Array<
        Record<string, unknown> & { id: string }
      >;
      const savedClearedParent = savedQuestions.find((q) => q.id === clearedParentId);
      const savedDownstreamQ =
        downstreamKind === 'new'
          ? savedQuestions.at(-1)
          : savedQuestions.find((q) => q.id === savedDownstreamId);
      expect(savedClearedParent).not.toHaveProperty('branch_parent_question_id');
      expect(savedDownstreamQ).toMatchObject({
        branch_parent_question_id: clearedParentId,
        branch_trigger_option_key: 'yes',
      });
    },
  );

  it.each([
    ['clears Y', 'clear'],
    ['moves Y to W', 'move'],
  ] as const)('W-832 saves when X becomes a child after it %s', async (_label, childChange) => {
    const parentXId = '11111111-1111-4111-8111-111111111111';
    const childYId = '22222222-2222-4222-8222-222222222222';
    const parentWId = '44444444-4444-4444-8444-444444444444';
    const parentZId = '55555555-5555-4555-8555-555555555555';
    const questionX: SurveyQuestion = {
      ...(survey.questions?.[0] as SurveyQuestion),
      id: parentXId,
      prompt: '기존 부모 질문 X',
      sort_order: 0,
    };
    const questionY: SurveyQuestion = {
      ...questionX,
      id: childYId,
      prompt: '기존 하위 질문 Y',
      branch_depth: 1,
      branch_parent_question_id: parentXId,
      branch_trigger_option_key: 'yes',
      sort_order: 1,
    };
    const questionW: SurveyQuestion = {
      ...questionX,
      id: parentWId,
      prompt: '다른 부모 질문 W',
      sort_order: 2,
    };
    const questionZ: SurveyQuestion = {
      ...questionX,
      id: parentZId,
      prompt: '새 부모 질문 Z',
      sort_order: 3,
    };
    const initialQuestions = [questionX, questionY, questionW, questionZ];
    installQuestionServerOracle(initialQuestions);
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: initialQuestions }}
        canManage
        onBack={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText(questionY.prompt));
    fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
    fireEvent.click(
      await screen.findByRole('option', {
        name: (name) =>
          childChange === 'clear' ? name === '분기 없음' : name.endsWith(` · ${questionW.prompt}`),
      }),
    );

    fireEvent.click(screen.getByText(questionX.prompt));
    fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
    fireEvent.click(
      await screen.findByRole('option', {
        name: (name) => name.endsWith(` · ${questionZ.prompt}`),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => {
      expect(
        screen.queryByText('저장 시각') || screen.queryByText('저장하지 못했습니다.'),
      ).toBeTruthy();
    });
    await screen.findByText('저장 시각');
    expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();

    const savedQuestions = calls('PUT', `/surveys/${survey.id}/draft`).at(-1)?.[2].body.questions as Array<
      Record<string, unknown> & { id: string }
    >;
    const savedY = savedQuestions.find((q) => q.id === childYId);
    const savedX = savedQuestions.find((q) => q.id === parentXId);
    if (childChange === 'clear') {
      expect(savedY).not.toHaveProperty('branch_parent_question_id');
    } else {
      expect(savedY).toMatchObject({ branch_parent_question_id: parentWId });
    }
    expect(savedX).toMatchObject({
      branch_parent_question_id: parentZId,
      branch_trigger_option_key: 'yes',
    });
  });

  it.each(['one rejected draft save'] as const)(
    'keeps a newly created child branch through a retry after %s',
    async () => {
      const parentId = '11111111-1111-4111-8111-111111111111';
      const parent = { ...(survey.questions?.[0] as SurveyQuestion), id: parentId };
      installQuestionServerOracle([parent], { rejectFirstPatchFor: parentId });
      await renderBuilder(
        <SurveyBuilder survey={{ ...survey, questions: [parent] }} canManage onBack={vi.fn()} />,
      );

      fireEvent.click(screen.getByRole('button', { name: '옵션 추가' }));
      fireEvent.change(screen.getByLabelText('옵션 3'), { target: { value: '옵션 3' } });
      fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
      fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '새 분기 질문' } });
      fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '조건 충족' } });
      fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '조건 미충족' } });
      fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
      fireEvent.click(await screen.findByRole('option', { name: `Q1 · ${parent.prompt}` }));
      fireEvent.click(screen.getByRole('combobox', { name: '분기 조건 옵션' }));
      fireEvent.click(await screen.findByRole('option', { name: '옵션 3' }));

      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      expect(await screen.findByText('저장하지 못했습니다.')).toBeInTheDocument();
      expect(calls('PUT', `/surveys/${survey.id}/draft`)).toHaveLength(1);

      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());

      expect(screen.queryByText('저장하지 못했습니다.')).not.toBeInTheDocument();
      const savedQuestions = calls('PUT', `/surveys/${survey.id}/draft`).at(-1)?.[2].body.questions as Array<
        Record<string, unknown> & { id: string; options?: Array<{ key: string }> }
      >;
      const savedParent = savedQuestions.find((q) => q.id === parentId);
      const savedChild = savedQuestions[1];
      if (!savedParent || !savedChild) throw new Error('Expected saved parent and child');
      const addedKey = savedParent.options?.at(-1)?.key;
      expect(savedChild).toMatchObject({
        branch_parent_question_id: parentId,
        branch_trigger_option_key: addedKey,
      });
    },
  );

  it('enforces the 50 option limit', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);

    for (let index = 0; index < 48; index += 1) {
      fireEvent.click(screen.getByRole('button', { name: '옵션 추가' }));
    }

    expect(screen.getAllByLabelText(/^옵션 \d+$/)).toHaveLength(50);
    expect(screen.getByRole('button', { name: '옵션 추가' })).toBeDisabled();
  });

  it('AC-3 saves the distinct survey title with one PUT draft', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: '설문 제목' }), {
      target: { value: '제목 전용 픽스처' },
    });

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.title).toBe(
      '제목 전용 픽스처',
    );
  });

  it('AC-4 saves a dragged [3,1,2] question order exactly once', async () => {
    const questions = [
      question(QUESTION_ID_1, '첫 질문', 0),
      question(QUESTION_ID_2, '둘째 질문', 1),
      question(QUESTION_ID_3, '셋째 질문', 2),
    ];
    await renderBuilder(<SurveyBuilder survey={{ ...survey, questions }} canManage onBack={vi.fn()} />);
    const dataTransfer = {
      dropEffect: 'none',
      effectAllowed: 'none',
      getData: vi.fn(),
      setData: vi.fn(),
    };

    fireEvent.dragStart(screen.getByTestId(`survey-question-row-${QUESTION_ID_3}`), { dataTransfer });
    fireEvent.dragOver(screen.getByTestId(`survey-question-row-${QUESTION_ID_1}`), { dataTransfer });
    fireEvent.drop(screen.getByTestId(`survey-question-row-${QUESTION_ID_1}`), { dataTransfer });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    expect(
      calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions.map(
        (item: { id: string }) => item.id,
      ),
    ).toEqual([QUESTION_ID_3, QUESTION_ID_1, QUESTION_ID_2]);
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', QUESTION_ID_3);
    await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());
  });

  it('names question delete actions by dense question position', async () => {
    const questions = [
      question(QUESTION_ID_1, '첫 번째 질문', 0),
      question(QUESTION_ID_2, '두 번째 질문', 1),
    ];
    await renderBuilder(<SurveyBuilder survey={{ ...survey, questions }} canManage onBack={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Q1 질문 삭제' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Q2 질문 삭제' })).toBeInTheDocument();
  });

  it('retries deleting a question atomically in one PUT draft after a failure', async () => {
    const questions = [
      question(QUESTION_ID_1, '첫 질문', 0),
      question(QUESTION_ID_2, '둘째 질문', 1),
      question(QUESTION_ID_3, '셋째 질문', 2),
    ];
    let rejectFirstSave = true;
    apiClient.mockImplementation(async (method: string, path: string) => {
      if (method === 'PUT' && path === `/surveys/${SURVEY_ID}/draft` && rejectFirstSave) {
        rejectFirstSave = false;
        throw new Error('save failed');
      }
      return { data: { id: QUESTION_ID_1 } };
    });
    await renderBuilder(<SurveyBuilder survey={{ ...survey, questions }} canManage onBack={vi.fn()} />);

    fireEvent.click(
      within(screen.getByTestId(`survey-question-row-${QUESTION_ID_2}`)).getByLabelText('Q2 질문 삭제'),
    );
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(screen.getByText('저장하지 못했습니다.')).toBeInTheDocument());
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());

    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(2);
    expect(
      calls('PUT', `/surveys/${SURVEY_ID}/draft`)[1]?.[2].body.questions.map(
        (item: { id: string }) => item.id,
      ),
    ).toEqual([QUESTION_ID_1, QUESTION_ID_3]);
  });

  it('AC-5 saves a keyboard-only one-step move', async () => {
    const questions = [
      question(QUESTION_ID_1, '첫 질문', 0),
      question(QUESTION_ID_2, '둘째 질문', 1),
    ];
    await renderBuilder(<SurveyBuilder survey={{ ...survey, questions }} canManage onBack={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Q1 아래로 이동' }));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    expect(
      calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions.map(
        (item: { id: string }) => item.id,
      ),
    ).toEqual([QUESTION_ID_2, QUESTION_ID_1]);
  });

  it('AC-7 preserves dirty local state and retries the same body after save failure', async () => {
    apiClient
      .mockRejectedValueOnce(new Error('save failed'))
      .mockResolvedValue({ data: { id: QUESTION_ID_1 } });
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);
    fireEvent.change(screen.getByDisplayValue('도움이 되었나요?'), {
      target: { value: '재시도 보존 프롬프트' },
    });

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(screen.getByText('저장하지 못했습니다.')).toBeInTheDocument());
    expect(screen.getByDisplayValue('재시도 보존 프롬프트')).toBeInTheDocument();
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '초안 저장' })).toBeEnabled();
    const firstBody = calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body;

    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(2));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[1]?.[2].body).toEqual(firstBody);
  });

  it('AC-9 creates from the empty state with four required fields and returns the server id', async () => {
    const created = { ...survey, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
    apiRequest.mockResolvedValue({ data: created });
    const onCreated = vi.fn();
    function EmptyCreateFlow() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <SurveyList
            surveys={[]}
            isLoading={false}
            error={null}
            onSelect={vi.fn()}
            canCreate
            onCreate={() => setOpen(true)}
          />
          <CreateSurveyDialog open={open} onClose={() => setOpen(false)} onCreated={onCreated} />
        </>
      );
    }
    renderWithQuery(<EmptyCreateFlow />);

    fireEvent.click(screen.getByTestId('survey-empty-create-button'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '신규 설문 제목' } });
    fireEvent.click(screen.getByRole('combobox', { name: '설문 유형' }));
    fireEvent.click(screen.getByRole('option', { name: '검증' }));
    fireEvent.click(screen.getByRole('combobox', { name: '시스템' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Tableau' }));
    fireEvent.click(screen.getByRole('combobox', { name: '응답 익명 보호' }));
    fireEvent.click(screen.getByRole('option', { name: '보호함' }));
    fireEvent.click(screen.getByTestId('survey-create-submit'));

    await waitFor(() =>
      expect(
        apiRequest.mock.calls.filter(([method, path]) => method === 'POST' && path === '/surveys'),
      ).toHaveLength(1),
    );
    expect(
      apiRequest.mock.calls.filter(
        ([method, path]) => method === 'POST' && path === '/surveys',
      )[0]?.[3].body,
    ).toEqual({
      type: 'validation',
      title: '신규 설문 제목',
      primary_managed_system_id: MANAGED_SYSTEM_ID,
      responses_identity_protected: true,
    });
    await waitFor(() =>
      expect(onCreated).toHaveBeenCalledWith('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
    );
  });
  it('AC-10 hides creation actions when SurveyPermissionGate denies management', async () => {
    render(
      <SurveyList
        surveys={[survey]}
        isLoading={false}
        error={null}
        onSelect={vi.fn()}
        canCreate={false}
        onCreate={vi.fn()}
      />,
    );

    expect(await screen.findByText('Q3 사용성 진단')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-create-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('survey-empty-create-button')).not.toBeInTheDocument();
  });

  it.each(['single_choice', 'multiple_choice', 'rating', 'text'] as const)(
    'sends a strict PUT draft question payload when changing to %s',
    async (kind) => {
      await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);
      fireEvent.click(screen.getByRole('combobox', { name: '질문 유형' }));
      fireEvent.click(screen.getByRole('option', { name: SURVEY_QUESTION_KIND_LABELS[kind] }));
      if (kind === 'single_choice') {
        fireEvent.change(screen.getByDisplayValue('도움이 되었나요?'), {
          target: { value: '수정된 단일 선택' },
        });
      }
      fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
      await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
      const body = calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions[0];
      expect(body).not.toHaveProperty('rating_min', null);
      expect(body).not.toHaveProperty('rating_max', null);
      expect(body).not.toHaveProperty('options', null);
      expect(body).not.toHaveProperty('branch_parent_question_id', null);
    },
  );

  it('creates, edits, and deletes a question through PUT /surveys/:id/draft', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
    fireEvent.change(screen.getByLabelText('질문 제목'), {
      target: { value: '수정된 질문' },
    });
    fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '예' } });
    fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '아니오' } });
    expect(apiClient).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    const createBody = calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions[1];
    expect(createBody).toMatchObject({ kind: 'single_choice', prompt: '수정된 질문' });
    expect(createBody).not.toHaveProperty('rating_min');
    expect(createBody).not.toHaveProperty('branch_parent_question_id');
    const deleteButtons = screen.getAllByRole('button', { name: /^Q\d+ 질문 삭제$/ });
    const lastDeleteButton = deleteButtons.at(-1);
    if (!lastDeleteButton) throw new Error('Expected a question delete button');
    fireEvent.click(lastDeleteButton);
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(2));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[1]?.[2].body.questions).toHaveLength(1);
    await waitFor(() => expect(screen.getByText('저장 시각')).toBeInTheDocument());
  });

  it('locks a new question prompt during a pending draft save and allows editing after confirming read', async () => {
    let resolveSave: ((value: { data: Survey }) => void) | undefined;
    let putCount = 0;
    apiClient.mockImplementation((method: string, path: string, opts?: { body?: { questions: SurveyQuestion[] } }) => {
      if (method === 'PUT' && path.endsWith('/draft')) {
        putCount += 1;
        if (putCount === 1) {
          return new Promise((resolve) => {
            resolveSave = resolve;
          });
        }
        return Promise.resolve({
          data: {
            ...survey,
            updated_at: '2026-07-20T00:00:02.000Z',
            questions: opts?.body?.questions ?? [],
          },
        });
      }
      return Promise.resolve({ data: survey });
    });
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
    const promptInput = screen.getByLabelText('질문 제목');
    fireEvent.change(promptInput, { target: { value: '임시 질문' } });
    fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '예' } });
    fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '아니오' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(resolveSave).toBeDefined());
    const sentQuestions = calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions;
    expect(promptInput).toHaveAttribute('readonly');
    await act(async () =>
      resolveSave?.({
        data: {
          ...survey,
          updated_at: '2026-07-20T00:00:01.000Z',
          questions: sentQuestions.map((q: SurveyQuestion, idx: number) => ({
            ...(survey.questions?.[0] as SurveyQuestion),
            ...q,
            sort_order: idx,
          })),
        },
      }),
    );
    await waitFor(() => expect(promptInput).not.toHaveAttribute('readonly'));
    fireEvent.change(promptInput, { target: { value: '저장 후 수정' } });
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1);
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(2));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[1]?.[2].body.questions[1]).toMatchObject({
      prompt: '저장 후 수정',
    });
  });

  it('creates a single-choice question from the populated builder add button', async () => {
    await renderBuilder(<SurveyBuilder survey={survey} canManage onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '새 질문 추가' }));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: '새 질문' } });
    fireEvent.change(screen.getByLabelText('옵션 1'), { target: { value: '예' } });
    fireEvent.change(screen.getByLabelText('옵션 2'), { target: { value: '아니오' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions[1]).toMatchObject({
      kind: 'single_choice',
      prompt: '새 질문',
    });
  });

  it('AC-6 clears a persisted branch with one PUT draft and keeps the question id', async () => {
    const parentQuestion = survey.questions?.[0] as SurveyQuestion;
    const child: SurveyQuestion = {
      ...parentQuestion,
      id: QUESTION_ID_2,
      prompt: '추가 질문',
      branch_depth: 1,
      branch_parent_question_id: QUESTION_ID_1,
      branch_trigger_option_key: 'no',
      sort_order: 1,
    };
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: [...(survey.questions ?? []), child] }}
        canManage
        onBack={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Q2'));
    fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
    fireEvent.click(await screen.findByRole('option', { name: '분기 없음' }));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1));
    const body = calls('PUT', `/surveys/${SURVEY_ID}/draft`)[0]?.[2].body.questions[1];
    expect(body.id).toBe(QUESTION_ID_2);
    expect(body).not.toHaveProperty('branch_parent_question_id');
    expect(body).not.toHaveProperty('branch_trigger_option_key');
  });

  it('keeps prompt read-only during unbranch save and allows editing after confirming read', async () => {
    let resolveSave: ((value: { data: Survey }) => void) | undefined;
    let putCount = 0;
    const parentQuestion = survey.questions?.[0] as SurveyQuestion;
    const child: SurveyQuestion = {
      ...parentQuestion,
      id: QUESTION_ID_2,
      prompt: '추가 질문',
      branch_depth: 1,
      branch_parent_question_id: QUESTION_ID_1,
      branch_trigger_option_key: 'no',
      sort_order: 1,
    };
    apiClient.mockImplementation((method: string, path: string, opts?: { body?: { questions: SurveyQuestion[] } }) => {
      if (method === 'PUT' && path.endsWith('/draft')) {
        putCount += 1;
        if (putCount === 1) {
          return new Promise((resolve) => {
            resolveSave = resolve;
          });
        }
        return Promise.resolve({
          data: {
            ...survey,
            updated_at: '2026-07-20T00:00:02.000Z',
            questions: opts?.body?.questions ?? [],
          },
        });
      }
      return Promise.resolve({ data: survey });
    });
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: [...(survey.questions ?? []), child] }}
        canManage
        onBack={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Q2'));
    fireEvent.click(screen.getByRole('combobox', { name: '분기 부모 질문' }));
    fireEvent.click(await screen.findByRole('option', { name: '분기 없음' }));
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(resolveSave).toBeDefined());
    const title = screen.getByDisplayValue('추가 질문');
    expect(title).not.toBeDisabled();
    expect(title).toHaveAttribute('readonly');
    await act(async () =>
      resolveSave?.({
        data: {
          ...survey,
          updated_at: '2026-07-20T00:00:01.000Z',
          questions: [
            parentQuestion,
            {
              ...child,
              branch_depth: 0,
              branch_parent_question_id: null,
              branch_trigger_option_key: null,
            },
          ],
        },
      }),
    );
    await waitFor(() => expect(title).not.toHaveAttribute('readonly'));
    fireEvent.change(title, { target: { value: '언브랜치 후 수정' } });
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(1);
    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() => expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)).toHaveLength(2));
    expect(calls('PUT', `/surveys/${SURVEY_ID}/draft`)[1]?.[2].body.questions[1]).toMatchObject({
      id: QUESTION_ID_2,
      prompt: '언브랜치 후 수정',
    });
  });

  it('uses the selected parent option to reveal a branched preview question', async () => {
    const parentQuestion = survey.questions?.[0] as SurveyQuestion;
    const child: SurveyQuestion = {
      ...parentQuestion,
      id: QUESTION_ID_2,
      prompt: '추가 질문',
      branch_depth: 1,
      branch_parent_question_id: QUESTION_ID_1,
      branch_trigger_option_key: 'no',
      sort_order: 1,
    };
    await renderBuilder(
      <SurveyBuilder
        survey={{ ...survey, questions: [...(survey.questions ?? []), child] }}
        canManage
        onBack={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Q2'));
    fireEvent.click(screen.getByRole('combobox', { name: '분기 조건 옵션' }));
    fireEvent.click(await screen.findByRole('option', { name: '예' }));
    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
    const preview = screen.getByRole('dialog');
    expect(within(preview).queryByText('추가 질문')).not.toBeInTheDocument();
    fireEvent.click(within(preview).getByLabelText('예'));
    expect(within(preview).getByRole('group', { name: '추가 질문' })).toBeInTheDocument();
    expect(
      within(preview).getByText('추가 질문', { selector: 'span' }).closest('p'),
    ).toHaveTextContent('Q2. 추가 질문');
  });

  it('does not expose a Create VOC affordance in detail or builder surfaces', async () => {
    const { rerender } = renderWithQuery(<SurveyDetail survey={survey} canManage={false} />);
    expect(screen.queryByText('Create VOC')).not.toBeInTheDocument();
    expect(screen.queryByTestId(/create-voc/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /create voc/i })).not.toBeInTheDocument();
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <SurveyBuilder survey={survey} canManage onBack={vi.fn()} />
      </QueryClientProvider>,
    );
    await screen.findByTestId('survey-builder');
    expect(screen.queryByText('Create VOC')).not.toBeInTheDocument();
    expect(screen.queryByTestId(/create-voc/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /create voc/i })).not.toBeInTheDocument();
  });

  it.each(['loading', 'error', 'absent'] as const)(
    'does not expose builder mutations when survey.manage is %s',
    async (state) => {
      await renderBuilder(
        <SurveyBuilder survey={survey} canManage={false} gateState={state} onBack={vi.fn()} />,
      );
      expect(screen.queryByRole('button', { name: '새 질문 추가' })).not.toBeInTheDocument();
      expect(screen.queryByText('설문 생성')).not.toBeInTheDocument();
    },
  );

  // #706 — Survey tab counts are unknown until the list read succeeds. These
  // cases mount the REAL index and detail routes (the hook mocks above fall
  // through to the real hooks unless a stub is installed below). The routes
  // pass the list query's `isPending`, so the whole no-data window — including
  // a paused read, where isPending=true while isLoading=false — renders the
  // skeleton or the error state instead of tabs rendering 0.
  describe('설문 routes tab counts (#706)', () => {
    afterEach(() => {
      routeQueryStubs.surveys = undefined;
      routeQueryStubs.survey = undefined;
    });

    function stubListQuery(state: 'paused' | 'failed' | 'loaded-empty' | 'loaded-populated') {
      const refetch = vi.fn();
      switch (state) {
        case 'paused':
          // No data and not fetching (e.g. an offline/paused read):
          // isPending=true while isLoading=false — the one query state the old
          // `isLoading` mapping rendered as a false empty result.
          return {
            data: undefined,
            error: null,
            status: 'pending',
            fetchStatus: 'paused',
            isPending: true,
            isLoading: false,
            isFetching: false,
            isError: false,
            isSuccess: false,
            refetch,
          };
        case 'failed':
          return {
            data: undefined,
            error: new Error('read failed'),
            status: 'error',
            fetchStatus: 'idle',
            isPending: false,
            isLoading: false,
            isFetching: false,
            isError: true,
            isSuccess: false,
            refetch,
          };
        case 'loaded-empty':
          return {
            data: [],
            error: null,
            status: 'success',
            fetchStatus: 'idle',
            isPending: false,
            isLoading: false,
            isFetching: false,
            isError: false,
            isSuccess: true,
            refetch,
          };
        case 'loaded-populated':
          return {
            data: [survey],
            error: null,
            status: 'success',
            fetchStatus: 'idle',
            isPending: false,
            isLoading: false,
            isFetching: false,
            isError: false,
            isSuccess: true,
            refetch,
          };
      }
    }

    it.each([
      ['index', 'paused'],
      ['index', 'failed'],
      ['index', 'loaded-empty'],
      ['index', 'loaded-populated'],
      ['detail', 'paused'],
      ['detail', 'failed'],
      ['detail', 'loaded-empty'],
      ['detail', 'loaded-populated'],
    ] as const)(
      'real %s route shows 설문 tab counts only after the list read succeeds (%s)',
      async (route, state) => {
        routeQueryStubs.surveys = () => stubListQuery(state);
        if (route === 'detail') {
          routeQueryStubs.survey = () => ({
            data: survey,
            error: null,
            status: 'success',
            fetchStatus: 'idle',
            isPending: false,
            isLoading: false,
            isFetching: false,
            isError: false,
            isSuccess: true,
            refetch: vi.fn(),
          });
        }

        renderWithQuery(route === 'index' ? <SurveysIndexRoute /> : <SurveyDetailRoute />);

        if (state === 'paused') {
          expect(screen.getByTestId('survey-list-skeleton')).toBeInTheDocument();
          expect(screen.queryByRole('tab')).not.toBeInTheDocument();
          expect(screen.queryByText('생성된 설문이 없습니다.')).not.toBeInTheDocument();
          return;
        }
        if (state === 'failed') {
          expect(await screen.findByText('설문 목록을 불러오지 못했습니다')).toBeInTheDocument();
          expect(screen.queryByRole('tab')).not.toBeInTheDocument();
          return;
        }
        if (state === 'loaded-empty') {
          expect(await screen.findByText('생성된 설문이 없습니다.')).toBeInTheDocument();
          expect(screen.getByRole('tab', { name: /^전체\s*,\s*0$/ })).toBeInTheDocument();
          expect(screen.getByRole('tab', { name: /^초안\s*,\s*0$/ })).toBeInTheDocument();
          expect(screen.getByRole('tab', { name: /^진행 중\s*,\s*0$/ })).toBeInTheDocument();
          return;
        }
        expect(await screen.findByText('Q3 사용성 진단')).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: /^전체\s*,\s*1$/ })).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: /^초안\s*,\s*1$/ })).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: /^진행 중\s*,\s*0$/ })).toBeInTheDocument();
      },
    );

    it('real index route recovers from a failed read through a no-data refetch to real zero counts', async () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      routeQueryStubs.surveys = () => stubListQuery('failed');
      const { rerender } = render(
        <QueryClientProvider client={client}>
          <SurveysIndexRoute />
        </QueryClientProvider>,
      );
      expect(screen.getByText('설문 목록을 불러오지 못했습니다')).toBeInTheDocument();
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();

      // Post-error refetch resets to pending with no data (paused/non-fetching
      // pending): counts must stay absent while the refetch is unresolved.
      routeQueryStubs.surveys = () => stubListQuery('paused');
      rerender(
        <QueryClientProvider client={client}>
          <SurveysIndexRoute />
        </QueryClientProvider>,
      );
      expect(screen.getByTestId('survey-list-skeleton')).toBeInTheDocument();
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();

      routeQueryStubs.surveys = () => stubListQuery('loaded-empty');
      rerender(
        <QueryClientProvider client={client}>
          <SurveysIndexRoute />
        </QueryClientProvider>,
      );
      expect(await screen.findByText('생성된 설문이 없습니다.')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /^전체\s*,\s*0$/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /^초안\s*,\s*0$/ })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: /^진행 중\s*,\s*0$/ })).toBeInTheDocument();
    });
  });

  // #1075: creation entry follows the survey.manage capability SCOPE (FO ADR-0033),
  // not the workspace-wide check: Admin (all) and a scoped Developer with at
  // least one granted Managed System may open the dialog; an actor with no
  // manageable system sees no opener anywhere.
  describe('설문 create opener follows the manageable-system scope (#1075)', () => {
    function stubIndexQuery(state: 'loaded-empty' | 'loaded-populated') {
      routeQueryStubs.surveys = () => ({
        data: state === 'loaded-empty' ? [] : [survey],
        error: null,
        status: 'success',
        fetchStatus: 'idle',
        isPending: false,
        isLoading: false,
        isFetching: false,
        isError: false,
        isSuccess: true,
        refetch: vi.fn(),
      });
    }

    it('shows the openers to a scoped Developer and offers only the granted 시스템', async () => {
      fetchCapabilityScope.mockResolvedValue({
        scope: { kind: 'scoped', managed_system_ids: [MANAGED_SYSTEM_ID] },
      });
      fetchManagedSystems.mockResolvedValue({
        items: [
          { id: MANAGED_SYSTEM_ID, name: 'Tableau', archived_at: null },
          { id: '22222222-2222-4222-8222-222222222222', name: 'Power BI', archived_at: null },
        ],
      });
      stubIndexQuery('loaded-empty');

      renderWithQuery(<SurveysIndexRoute />);

      // #1167 C-3: on an empty list the empty state owns the opener; the toolbar one yields.
      expect(await screen.findByTestId('survey-empty-create-button')).toBeInTheDocument();
      expect(screen.queryByTestId('survey-create-button')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('survey-empty-create-button'));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('combobox', { name: '시스템' }));
      expect(await screen.findByRole('option', { name: 'Tableau' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: 'Power BI' })).not.toBeInTheDocument();
    });

    it('shows no opener to an actor whose scope has no 시스템', async () => {
      fetchCapabilityScope.mockResolvedValue({
        scope: { kind: 'scoped', managed_system_ids: [] },
      });
      stubIndexQuery('loaded-empty');

      renderWithQuery(<SurveysIndexRoute />);

      expect(await screen.findByText('관리할 수 있는 설문이 없습니다.')).toBeInTheDocument();
      expect(screen.queryByTestId('survey-create-button')).not.toBeInTheDocument();
      expect(screen.queryByTestId('survey-empty-create-button')).not.toBeInTheDocument();
    });

    it('keeps the opener for Admin with the all scope', async () => {
      fetchCapabilityScope.mockResolvedValue({ scope: { kind: 'all' } });
      stubIndexQuery('loaded-populated');

      renderWithQuery(<SurveysIndexRoute />);

      expect(await screen.findByText('Q3 사용성 진단')).toBeInTheDocument();
      expect(screen.getByTestId('survey-create-button')).toBeInTheDocument();
    });
  });
});
