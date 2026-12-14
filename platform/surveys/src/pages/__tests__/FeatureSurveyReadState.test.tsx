import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { memoryStorage } from '@ap/kernel/testing';
import { mountAt } from '../../test-support';

// Warm both real routes before test clocks start.
import '../FeatureSurveyResults';
import '../FeatureSurveyFollowUp';

const surveyId = '99999999-9999-4999-8999-999999999998';
const responseId = '77777777-7777-4777-8777-777777777778';
const questionId = '33333333-3333-4333-8333-333333333338';
const timestamp = '2026-09-21T00:00:00.000Z';
const excerpt = '브리지 테스트 승인 발췌입니다.';

const survey = {
  id: surveyId,
  display_id: 'SRV-99',
  title: '브리지 권한 설문',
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

const holderFollowUp = {
  survey_id: surveyId,
  classifiable: true,
  follow_up_needed: true,
  personal_access: true,
  items: [
    {
      response_id: responseId,
      response_number: 4,
      submitted_at: timestamp,
      low_answers: [
        { question_id: questionId, question_label: '만족도', value: 2, rating_min: 1, rating_max: 5 },
      ],
      resolution: 'open',
      finding: null,
      decision: null,
      next_actions: [
        { id: 'create_finding', availability: 'allowed' },
        { id: 'mark_no_follow_up', availability: 'allowed' },
      ],
    },
  ],
};

const holderResults = {
  survey_id: surveyId,
  status: 'closed',
  identity_protected: true,
  personal_response_access: 'allowed',
  response_count: 6,
  response_state: 'visible',
  anonymity_threshold: 5,
  questions: [
    {
      question_id: questionId,
      visibility: 'visible',
      kind: 'text',
      answer_count: 6,
      distribution: null,
      excerpts: [{ id: '44444444-4444-4444-8444-444444444448', text: excerpt, response_id: responseId }],
    },
  ],
  next_actions: [{ id: 'create_finding', availability: 'allowed', intent: 'open_finding_draft' }],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function triggerTabReturn() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  window.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  window.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  cleanup();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('FeatureSurvey bridge shared Outcome read state and denial barriers', () => {
  it.each([
    ['results', 'results', 403, 'permission.denied', '설문 결과를 볼 권한이 없습니다.'],
    ['results', 'results', 404, 'not_found.record', '설문 결과를 찾을 수 없습니다.'],
    ['results', 'outcome-follow-up', 403, 'permission.denied', '설문 결과를 볼 권한이 없습니다.'],
    ['results', 'outcome-follow-up', 404, 'not_found.record', '설문 결과를 찾을 수 없습니다.'],
    ['follow-up', 'results', 403, 'permission.denied', '설문 결과를 볼 권한이 없습니다.'],
    ['follow-up', 'results', 404, 'not_found.record', '설문 결과를 찾을 수 없습니다.'],
    ['follow-up', 'outcome-follow-up', 403, 'permission.denied', '설문 결과를 볼 권한이 없습니다.'],
    ['follow-up', 'outcome-follow-up', 404, 'not_found.record', '설문 결과를 찾을 수 없습니다.'],
  ] as const)(
    'hides retained holder data on %s bridge route after %s %i (%s) on tab return and recovers on retry',
    async (route, deniedRead, status, code, expectedCopy) => {
      vi.stubGlobal('localStorage', memoryStorage());
      setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
      const surveyPath = `/api/features/surveys/${surveyId}`;
      let denyNow = false;
      vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        const path = new URL(String(input), window.location.origin).pathname;
        switch (path) {
          case '/api/features/me':
            return json({
              actor: { id: 'a1', external_id: 'a1', email: 'a@example.test', display_name: 'Admin', role_level: 'admin' },
              workspace_id: 'w1',
            });
          case '/api/features/me/permissions/check':
            return json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
          case surveyPath:
            return json(survey);
          case `${surveyPath}/results`:
            return denyNow && deniedRead === 'results' ? json({ code, message: 'denied' }, status) : json(holderResults);
          case `${surveyPath}/outcome-follow-up`:
            return denyNow && deniedRead === 'outcome-follow-up'
              ? json({ code, message: 'denied' }, status)
              : json(holderFollowUp);
          default:
            throw new Error(`Unexpected request ${path}`);
        }
      });

      const user = userEvent.setup();
      const targetUrl =
        route === 'results'
          ? `/flow/survey-results/${surveyId}`
          : `/flow/survey-follow-up/${surveyId}?focus=${responseId}`;
      mountAt(targetUrl);

      if (route === 'results') {
        expect(await screen.findByText(excerpt, {}, LAZY_MOUNT_WAIT)).toBeTruthy();
      } else {
        const drawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
        expect(await within(drawer).findByText(`“${excerpt}”`)).toBeTruthy();
      }

      // Shared query refetches both endpoints on tab return: either 403/404 hides immediately.
      denyNow = true;
      triggerTabReturn();

      expect(await screen.findByText(expectedCopy)).toBeTruthy();
      expect(screen.queryByText(excerpt)).toBeNull();
      expect(screen.queryByText(`“${excerpt}”`)).toBeNull();
      expect(screen.queryByRole('dialog', { name: '응답 #04' })).toBeNull();
      expect(screen.queryByTestId('follow-up-row-4')).toBeNull();

      // Re-authorize and click screen-level retry.
      denyNow = false;
      await user.click(screen.getByRole('button', { name: '다시 시도' }));
      if (route === 'results') {
        expect(await screen.findByText(excerpt)).toBeTruthy();
      } else {
        const recoveredDrawer = await screen.findByRole('dialog', { name: '응답 #04' });
        expect(await within(recoveredDrawer).findByText(`“${excerpt}”`)).toBeTruthy();
        expect(new URLSearchParams(window.location.search).get('focus')).toBe(responseId);
      }
    },
  );

  it('withholds the bridge drawer and portaled decision dialog on transient 500, preserves focus and reason across recovery, and clears focus on intentional close', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
    const surveyPath = `/api/features/surveys/${surveyId}`;
    let failResults = false;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const path = new URL(String(input), window.location.origin).pathname;
      switch (path) {
        case '/api/features/me':
          return json({
            actor: { id: 'a1', external_id: 'a1', email: 'a@example.test', display_name: 'Admin', role_level: 'admin' },
            workspace_id: 'w1',
          });
        case '/api/features/me/permissions/check':
          return json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
        case surveyPath:
          return json(survey);
        case `${surveyPath}/results`:
          return failResults ? json({ code: 'internal.unexpected', message: '500' }, 500) : json(holderResults);
        case `${surveyPath}/outcome-follow-up`:
          return json(holderFollowUp);
        default:
          throw new Error(`Unexpected request ${path}`);
      }
    });

    const user = userEvent.setup();
    mountAt(`/flow/survey-follow-up/${surveyId}?focus=${responseId}`);

    const drawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
    await user.click(within(drawer).getByRole('button', { name: '후속 조치 없음…' }));
    const reasonInput = await screen.findByTestId('follow-up-decision-reason');
    await user.type(reasonInput, '브리지 일시 오류 전 사유');

    // Transient Results 500 hides both the bridge drawer portal and the decision dialog portal, preserving URL focus.
    failResults = true;
    triggerTabReturn();
    expect(await screen.findByText('후속 검토를 불러오지 못했습니다.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('follow-up-decision-reason')).toBeNull();
    expect(new URLSearchParams(window.location.search).get('focus')).toBe(responseId);

    // Recovery restores the drawer, the decision dialog, and the user's reason.
    failResults = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('follow-up-mark-dialog')).toBeTruthy();
    expect((screen.getByTestId('follow-up-decision-reason') as HTMLTextAreaElement).value).toBe(
      '브리지 일시 오류 전 사유',
    );

    // Dismiss dialog, then intentionally close the bridge drawer -> URL focus clears via parts.requestClose.
    await user.click(screen.getByRole('button', { name: '취소' }));
    const recoveredDrawer = await screen.findByRole('dialog', { name: '응답 #04' });
    await user.click(within(recoveredDrawer).getByRole('button', { name: '상세 닫기' }));
    expect(screen.queryByRole('dialog', { name: '응답 #04' })).toBeNull();
    expect(new URLSearchParams(window.location.search).get('focus')).toBeNull();
  });
});
