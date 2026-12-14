import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { memoryStorage } from '@ap/kernel/testing';
import { mountAt } from '../../test-support';

// Load the real route before the test clock starts. A cold import can consume the test budget on CI.
import '../FeatureSurveyFollowUp';

const surveyId = '99999999-9999-4999-8999-999999999999';
const responseId = '77777777-7777-4777-8777-777777777777';
const questionId = '33333333-3333-4333-8333-333333333333';
const timestamp = '2026-09-21T00:00:00.000Z';
const excerpt = '승인된 응답 발췌입니다.';

const survey = {
  id: surveyId,
  display_id: 'SRV-1',
  title: '사용성 설문',
  type: 'outcome',
  status: 'closed',
  description: null,
  primary_managed_system_id: '22222222-2222-4222-8222-222222222222',
  analytics_area_id: null,
  operator_actor_id: null,
  responses_identity_protected: true,
  created_by: '11111111-1111-4111-8111-111111111111',
  opened_at: timestamp,
  closed_at: timestamp,
  created_at: timestamp,
  updated_at: timestamp,
  questions: [],
};

const followUp = {
  survey_id: surveyId,
  classifiable: true,
  follow_up_needed: true,
  personal_access: true,
  items: [{
    response_id: responseId,
    response_number: 4,
    submitted_at: timestamp,
    low_answers: [{ question_id: questionId, question_label: '만족도', value: 2, rating_min: 1, rating_max: 5 }],
    resolution: 'open',
    finding: null,
    decision: null,
    next_actions: [{ id: 'create_finding', availability: 'allowed' }],
  }],
};

const results = {
  survey_id: surveyId,
  status: 'closed',
  identity_protected: true,
  personal_response_access: 'allowed',
  response_state: 'visible',
  anonymity_threshold: 5,
  questions: [{
    question_id: questionId,
    visibility: 'visible',
    kind: 'text',
    answer_count: 5,
    distribution: null,
    excerpts: [{ id: '44444444-4444-4444-8444-444444444444', text: excerpt, response_id: responseId }],
  }],
  next_actions: [],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  cleanup();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('withholds protected detail on initial Results 500, recovers via screen-level paired retry, and preserves URL focus and expand behavior', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const surveyPath = `/api/features/surveys/${surveyId}`;
  const readResults = vi.fn(() => json(results))
    .mockImplementationOnce(() => json({ code: 'internal', message: 'Unavailable' }, 500));
  const readFollowUp = vi.fn(() => json(followUp));
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input), window.location.origin).pathname;
    switch (path) {
      case '/api/features/me':
        return json({ actor: { id: 'a1', external_id: 'a1', email: 'a@example.test', display_name: 'Admin', role_level: 'admin' }, workspace_id: 'w1' });
      case '/api/features/me/permissions/check':
        return json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
      case surveyPath:
        return json(survey);
      case `${surveyPath}/outcome-follow-up`:
        return readFollowUp();
      case `${surveyPath}/results`:
        return readResults();
      default:
        throw new Error(`Unexpected request ${path}`);
    }
  });

  const user = userEvent.setup();
  mountAt(`/flow/survey-follow-up/${surveyId}?focus=${responseId}`);

  expect(await screen.findByText('후속 검토를 불러오지 못했습니다.', {}, LAZY_MOUNT_WAIT)).toBeTruthy();
  expect(screen.queryByRole('dialog', { name: '응답 #04' })).toBeNull();
  expect(screen.queryByTestId('follow-up-row-4')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Finding 생성' })).toBeNull();
  expect(new URLSearchParams(window.location.search).get('focus')).toBe(responseId);
  expect(readResults).toHaveBeenCalledTimes(1);
  expect(readFollowUp).toHaveBeenCalledTimes(1);

  await user.click(screen.getByRole('button', { name: '다시 시도' }));

  const drawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
  const detail = within(drawer);
  expect(await detail.findByText(`“${excerpt}”`)).toBeTruthy();
  expect(detail.queryByRole('alert')).toBeNull();
  expect(new URLSearchParams(window.location.search).get('focus')).toBe(responseId);
  expect(readResults).toHaveBeenCalledTimes(2);
  expect(readFollowUp).toHaveBeenCalledTimes(2);

  await user.click(detail.getByRole('button', { name: '크게 보기' }));
  expect(detail.getByRole('button', { name: '원래 크기로' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('follow-up-row-4').closest('[inert]')).not.toBeNull();
});
