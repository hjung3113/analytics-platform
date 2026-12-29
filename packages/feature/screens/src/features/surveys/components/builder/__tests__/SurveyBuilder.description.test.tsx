import { ApiError } from '../../../../../lib/api/types';
import { useConfirmedQueryValue } from '../../../../../lib/query/useConfirmedQueryValue';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { surveyKeys, useSurvey } from '../../../hooks/useSurveys';
import type { SurveyRead } from '../../../policy/resultsReadDenial';
import type { Survey } from '../../../types';
import { SurveyBuilder } from '../SurveyBuilder';

const { apiRequest } = vi.hoisted(() => ({ apiRequest: vi.fn() }));

vi.mock('../../../../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api')>()),
  apiRequest,
}));

// useSurveys imports the client module directly (bridge-safe graph, #653), not the barrel mocked above.
vi.mock('../../../../../lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../lib/api/client')>()),
  apiRequest,
}));

const SURVEY_ID = '00000000-0000-4000-8000-000000000001';

const survey: Survey = {
  id: SURVEY_ID,
  display_id: 'SRV-1',
  title: 'Q3 사용성 진단',
  type: 'discovery',
  status: 'draft',
  description: '기존 설명',
  primary_managed_system_id: '11111111-1111-4111-8111-111111111111',
  analytics_area_id: null,
  operator_actor_id: null,
  responses_identity_protected: true,
  created_by: '22222222-2222-4222-8222-222222222222',
  opened_at: null,
  closed_at: null,
  created_at: '2026-07-20T00:00:00.000Z',
  updated_at: '2026-07-20T00:00:00.000Z',
  questions: [],
  outcome_task_link: null,
};

let serverSurvey: Survey = structuredClone(survey);
let putHandler: ((options: { body?: unknown; ifMatch?: string }) => Promise<{ data: Survey }>) | null =
  null;

function ReadBackedBuilder({ surveyId }: { surveyId: string }) {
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
    <SurveyBuilder
      survey={confirmed.state === 'known' ? confirmed.value : query.data}
      confirmedSurvey={confirmed}
      canManage
      onBack={vi.fn()}
    />
  );
}

async function renderBuilder(current: Survey = survey) {
  serverSurvey = structuredClone(current);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ReadBackedBuilder surveyId={current.id} />
    </QueryClientProvider>,
  );
  await screen.findByTestId('survey-builder');
  return view;
}

describe('Survey builder description', () => {
  beforeEach(() => {
    putHandler = null;
    serverSurvey = structuredClone(survey);
    apiRequest.mockReset();
    apiRequest.mockImplementation(
      async (
        method: string,
        path: string,
        _schema: unknown,
        options?: {
          body?: {
            title: string;
            description: string | null;
            questions: Array<Record<string, unknown>>;
          };
          ifMatch?: string;
        },
      ) => {
        if (method === 'GET' && path === `/surveys/${SURVEY_ID}`) {
          return { data: structuredClone(serverSurvey) };
        }
        if (method === 'PUT' && path === `/surveys/${SURVEY_ID}/draft`) {
          if (putHandler) return putHandler(options ?? {});
          serverSurvey = {
            ...serverSurvey,
            title: options?.body?.title ?? serverSurvey.title,
            description: options?.body?.description ?? null,
            questions: (options?.body?.questions ?? []).map((q, sort_order) => ({
              survey_id: SURVEY_ID,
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
            })) as Survey['questions'],
            updated_at: '2026-07-20T00:00:01.000Z',
          };
          return { data: structuredClone(serverSurvey) };
        }
        return { data: {} };
      },
    );
  });

  it('saves a description-only edit via PUT /draft with If-Match', async () => {
    await renderBuilder({ ...survey, description: null });

    fireEvent.change(screen.getByRole('textbox', { name: '설명 (선택)' }), {
      target: { value: '배포 맥락' },
    });

    expect(screen.getByText('저장되지 않은 변경 사항')).toBeInTheDocument();
    expect(apiRequest.mock.calls.filter(([m]) => m === 'PUT')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(
        'PUT',
        `/surveys/${SURVEY_ID}/draft`,
        expect.anything(),
        expect.objectContaining({
          ifMatch: survey.updated_at,
          body: { title: survey.title, description: '배포 맥락', questions: [] },
        }),
      ),
    );
    expect(apiRequest.mock.calls.filter(([m]) => m === 'PUT')).toHaveLength(1);
  });

  it('clears a saved description with null that survives reload as an empty input', async () => {
    const view = await renderBuilder();
    fireEvent.change(screen.getByRole('textbox', { name: '설명 (선택)' }), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith(
        'PUT',
        `/surveys/${SURVEY_ID}/draft`,
        expect.anything(),
        expect.objectContaining({
          ifMatch: survey.updated_at,
          body: { title: survey.title, description: null, questions: [] },
        }),
      ),
    );

    await waitFor(() =>
      expect(screen.queryByText('저장되지 않은 변경 사항')).not.toBeInTheDocument(),
    );
    view.unmount();
    await renderBuilder(serverSurvey);
    expect(screen.getByRole('textbox', { name: '설명 (선택)' })).toHaveValue('');
  });

  it('shows a published description read-only and skips an empty one', async () => {
    const published = await renderBuilder({ ...survey, status: 'open', description: '배포 맥락' });
    expect(screen.getByText('배포 맥락')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '설명 (선택)' })).not.toBeInTheDocument();
    expect(screen.getByText('진행 중 상태 — 질문 변경은 잠겨 있습니다.')).toBeInTheDocument();
    published.unmount();

    await renderBuilder({ ...survey, status: 'open', description: null });
    expect(screen.queryByRole('textbox', { name: '설명 (선택)' })).not.toBeInTheDocument();
    expect(screen.queryByText('배포 맥락')).not.toBeInTheDocument();
    expect(screen.getByText('진행 중 상태 — 질문 변경은 잠겨 있습니다.')).toBeInTheDocument();
  });

  it('shows the edited description in the respondent preview', async () => {
    await renderBuilder({ ...survey, description: null });
    fireEvent.change(screen.getByRole('textbox', { name: '설명 (선택)' }), {
      target: { value: '미리보기 설명' },
    });
    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));

    const dialog = await screen.findByRole('dialog', { name: '응답자 미리보기' });
    expect(dialog).toHaveTextContent('미리보기 설명');
  });

  it.each([
    [
      'not_draft',
      'status',
      '설문이 더 이상 초안 상태가 아닙니다. 변경 내용을 따로 보관한 뒤 설문을 다시 불러와 주세요.',
    ],
    [
      'invalid',
      'question_ids',
      '질문 목록이 변경되었습니다. 변경 내용을 따로 보관한 뒤 설문을 다시 불러와 주세요.',
    ],
  ])('keeps the draft and explains %s with reload guidance', async (code, path, message) => {
    putHandler = async () => {
      throw new ApiError(422, {
        code: 'validation.failed',
        message: 'Synthetic failure',
        detail: { fields: [{ path: [path], code }] },
      });
    };
    await renderBuilder();
    fireEvent.change(screen.getByRole('textbox', { name: '설명 (선택)' }), {
      target: { value: 'Unsaved description' },
    });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('textbox', { name: '설명 (선택)' })).toHaveValue('Unsaved description');
  });

  it('shows the mapped save failure instead of dropping its cause', async () => {
    putHandler = async () => {
      throw new ApiError(403, { code: 'permission.denied', message: 'Synthetic denial' });
    };
    await renderBuilder();
    fireEvent.change(screen.getByRole('textbox', { name: '설명 (선택)' }), {
      target: { value: 'Unsaved description' },
    });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('권한이 없습니다.');
  });

  it('allows correcting a definitively rejected draft save and keeps the client-generated question UUID', async () => {
    let rejectedOnce = false;
    putHandler = async (options) => {
      if (!rejectedOnce) {
        rejectedOnce = true;
        throw new ApiError(422, {
          code: 'validation.failed',
          message: 'Synthetic validation rejection',
        });
      }
      const body = options.body as {
        title: string;
        description: string | null;
        questions: Array<Record<string, unknown>>;
      };
      serverSurvey = {
        ...serverSurvey,
        title: body.title,
        description: body.description,
        questions: body.questions.map((q, sort_order) => ({
          survey_id: SURVEY_ID,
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
        })) as Survey['questions'],
        updated_at: '2026-07-20T00:00:01.000Z',
      };
      return { data: structuredClone(serverSurvey) };
    };

    await renderBuilder();
    fireEvent.click(screen.getByTestId('survey-question-kind-text'));
    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: 'Rejected prompt' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() =>
      expect(apiRequest.mock.calls.filter(([m]) => m === 'PUT')).toHaveLength(1),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '초안 저장' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );

    fireEvent.change(screen.getByLabelText('질문 제목'), { target: { value: 'Corrected prompt' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 저장' }));
    await waitFor(() =>
      expect(apiRequest.mock.calls.filter(([m]) => m === 'PUT')).toHaveLength(2),
    );
    await waitFor(() => expect(screen.queryByText('저장되지 않은 변경 사항')).toBeNull());

    const puts = apiRequest.mock.calls.filter(([m, p]) => m === 'PUT' && p.endsWith('/draft'));
    expect(puts).toHaveLength(2);
    expect(puts[1]?.[3].body.questions[0]?.prompt).toBe('Corrected prompt');
    expect(puts[1]?.[3].body.questions[0]?.id).toBe(puts[0]?.[3].body.questions[0]?.id);
    expect(puts[0]?.[3].body.questions[0]?.id).not.toMatch(/^local-/);
  });
});
