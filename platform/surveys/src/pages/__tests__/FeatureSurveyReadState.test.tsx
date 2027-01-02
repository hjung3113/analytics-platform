import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { featureQueryClient } from '@ap/feature-bridge';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { LAZY_MOUNT_WAIT } from '@ap/feature-bridge/testing';
import { addressStateId, type AddressStateStore } from '@ap/contracts';
import { memoryStorage, ToastProbe } from '@ap/kernel/testing';
import { mountAt } from '../../test-support';

// Warm both real routes before test clocks start.
import '../FeatureSurveyResults';
import '../FeatureSurveyFollowUp';
import '../FeatureSurveys';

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

function stubSurveyReads(readResults: () => Response | Promise<Response>, readFollowUp: () => Response | Promise<Response>, getActorId = () => 'a1') {
  vi.stubGlobal('localStorage', memoryStorage());
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const surveyPath = `/api/features/surveys/${surveyId}`;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const path = new URL(String(input), window.location.origin).pathname;
    switch (path) {
      case '/api/features/me':
        return json({
          actor: { id: getActorId(), external_id: getActorId(), email: 'a@example.test', display_name: 'Admin', role_level: 'admin' },
          workspace_id: 'w1',
        });
      case '/api/features/me/permissions/check':
        return json({ state: 'approved', decision: { allow: true, via: 'role', requestable: null } });
      case surveyPath:
        return json(survey);
      case `${surveyPath}/results`:
        return readResults();
      case `${surveyPath}/outcome-follow-up`:
        return readFollowUp();
      default:
        throw new Error(`Unexpected request ${path}`);
    }
  });
}

const followUpPath = `/flow/survey-follow-up/${surveyId}`;
const followUpUrl = `${followUpPath}?focus=${responseId}`;
const nonHolderResults = { ...holderResults, personal_response_access: 'requestable', questions: [], next_actions: [] };
const nonHolderFollowUp = { ...holderFollowUp, personal_access: false, items: null };
const getFocus = () => new URLSearchParams(window.location.search).get('focus');
const refreshOutcome = () => featureQueryClient.invalidateQueries({ queryKey: ['surveys', surveyId, 'outcome-read'] });

function triggerTabReturn() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  window.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  window.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  cleanup();
  setFeatureApi(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('Survey management drawer focus return', () => {
  afterEach(() => { document.getElementById('platform-main')?.remove(); });

  it.each([
    { name: 'list to card', start: '목록 보기', switches: ['카드 보기'] },
    { name: 'card to list', start: '카드 보기', switches: ['목록 보기'] },
    { name: 'there and back', start: '목록 보기', switches: ['카드 보기', '목록 보기'] },
    { name: 'no switch', start: '목록 보기', switches: [] },
    { name: 'filtered out', start: '목록 보기', switches: ['카드 보기'], filtered: true },
    { name: 'focus moved outside', start: '목록 보기', switches: ['카드 보기'], focusMoved: true },
  ])('returns focus on close after $name', async ({ start, switches, filtered, focusMoved }) => {
    const otherSurveyId = '99999999-9999-4999-8999-999999999997';
    vi.stubGlobal('localStorage', memoryStorage());
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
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
        case '/api/features/actors':
          return json({ actors: [] });
        case '/api/features/managed-systems':
          return json({ items: [], total: 0 });
        case '/api/features/surveys':
          return json([survey, { ...survey, id: otherSurveyId, display_id: 'SRV-98', title: '다른 설문' }]);
        case `/api/features/surveys/${surveyId}`:
          return json(survey);
        default:
          throw new Error(`Unexpected request ${path}`);
      }
    });
    const user = userEvent.setup();
    const rowId = `survey-row-${surveyId}`;
    const { container } = mountAt('/flow/survey-management');
    // Supply the same fallback destination as the shell around the menu harness.
    const main = document.createElement('main');
    main.id = 'platform-main';
    main.tabIndex = -1;
    main.scrollTo = vi.fn();
    container.replaceWith(main);
    main.append(container);
    await screen.findByTestId(rowId, {}, LAZY_MOUNT_WAIT);
    await user.click(screen.getByRole('button', { name: start }));
    const opener = screen.getByTestId(rowId);
    await user.click(opener);
    const drawer = await screen.findByRole('dialog');
    expect(getFocus()).toBe(surveyId);

    for (const name of switches) {
      await user.click(screen.getByRole('button', { name }));
      expect(screen.getByRole('button', { name }).getAttribute('aria-pressed')).toBe('true');
    }
    expect(opener.isConnected).toBe(switches.length === 0);
    const search = screen.getByRole('textbox', { name: '설문 검색' });
    if (filtered) {
      await user.type(search, '다른 설문');
      expect(screen.queryByTestId(rowId)).toBeNull();
      expect(screen.getByTestId(`survey-row-${otherSurveyId}`).isConnected).toBe(true);
    }
    const close = within(drawer).getByRole('button', { name: '상세 닫기' });
    if (focusMoved) {
      search.focus();
      // The address may close the drawer while the user works in the list.
      window.history.replaceState(null, '', '/flow/survey-management');
      act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    } else {
      close.focus();
      await user.keyboard('{Enter}');
    }
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(getFocus()).toBeNull();
    // The drawer can defer restoration until the shell has uncovered its list.
    await act(async () => { await new Promise<void>(resolve => { setTimeout(resolve, 0); }); });
    const destination = focusMoved ? search : filtered ? main
      : screen.queryByTestId('survey-list-cards') ? screen.getByTestId(rowId)
        : within(screen.getByTestId(rowId)).getByRole('button', { name: (name) => name.startsWith(`제목 ${survey.title} `) });
    expect(document.activeElement === destination, `Actual focus: ${document.activeElement?.tagName}`).toBe(true);
  });
});

describe('FeatureSurvey bridge shared Outcome read state and denial barriers', () => {
  it.each(['Results', 'Follow-up'] as const)('hides the focused addressed response while %s settles first', async (first) => {
    let forced = false;
    let settleSibling!: (response: Response) => void;
    const sibling = new Promise<Response>(resolve => { settleSibling = resolve; });
    const results = vi.fn(() => !forced ? json(holderResults) : first === 'Results' ? json(nonHolderResults) : sibling);
    const followUp = vi.fn(() => !forced ? json(holderFollowUp) : first === 'Follow-up' ? json(nonHolderFollowUp) : sibling);
    stubSurveyReads(results, followUp);
    const user = userEvent.setup();
    mountAt(followUpUrl);
    const drawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
    await user.click(within(drawer).getByRole('button', { name: '후속 조치 없음…' }));
    const reason = await screen.findByRole('textbox', { name: '사유' });
    await user.type(reason, '권한 변경 전 사유');
    expect(document.activeElement).toBe(reason);

    forced = true;
    let refresh!: Promise<void>;
    act(() => { refresh = refreshOutcome(); });
    try {
      await waitFor(() => {
        expect(results).toHaveBeenCalledTimes(2);
        expect(followUp).toHaveBeenCalledTimes(2);
        expect(reason.isConnected).toBe(false);
      });
      expect(drawer.isConnected).toBe(false);
      expect(document.activeElement).not.toBe(reason);
      expect(screen.queryByTestId('follow-up-row-4')).toBeNull();
      expect(getFocus()).toBe(responseId);
    } finally {
      await act(async () => {
        settleSibling(json(first === 'Results' ? nonHolderFollowUp : nonHolderResults));
        await refresh;
      });
    }
    await screen.findByText('개인 응답 열람 권한이 필요합니다.');
    expect(getFocus()).toBe(responseId);
    expect(results).toHaveBeenCalledTimes(2);
    expect(followUp).toHaveBeenCalledTimes(2);

    forced = false;
    await act(refreshOutcome);
    const recovered = await screen.findByRole('dialog', { name: '응답 #04' });
    expect(window.location.pathname + window.location.search).toBe(followUpUrl);
    expect(screen.queryByRole('textbox', { name: '사유' })).toBeNull();
    await user.click(within(recovered).getByRole('button', { name: '후속 조치 없음…' }));
    expect((screen.getByRole('textbox', { name: '사유' }) as HTMLTextAreaElement).value).toBe('');
    expect(results).toHaveBeenCalledTimes(3);
    expect(followUp).toHaveBeenCalledTimes(3);
  });

  it('clears the addressed decision after early Results loss and a generic Follow-up error', async () => {
    let forced = false;
    let settleSibling!: (response: Response) => void;
    const sibling = new Promise<Response>(resolve => { settleSibling = resolve; });
    const results = vi.fn(() => json(forced ? nonHolderResults : holderResults));
    const followUp = vi.fn(() => forced ? sibling : json(holderFollowUp));
    stubSurveyReads(results, followUp);
    const user = userEvent.setup();
    mountAt(followUpUrl);
    const drawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
    await user.click(within(drawer).getByRole('button', { name: '후속 조치 없음…' }));
    await user.type(await screen.findByRole('textbox', { name: '사유' }), '복원되면 안 되는 사유');

    forced = true;
    let refresh!: Promise<void>;
    act(() => { refresh = refreshOutcome(); });
    await waitFor(() => expect(followUp).toHaveBeenCalledTimes(2));
    await act(async () => {
      settleSibling(json({ code: 'internal.unexpected', message: '500' }, 500));
      await refresh;
    });
    await screen.findByText('후속 검토를 불러오지 못했습니다.');
    expect(getFocus()).toBe(responseId);

    forced = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    const recovered = await screen.findByRole('dialog', { name: '응답 #04' });
    expect(getFocus()).toBe(responseId);
    expect(screen.queryByRole('textbox', { name: '사유' })).toBeNull();
    await user.click(within(recovered).getByRole('button', { name: '후속 조치 없음…' }));
    expect((screen.getByRole('textbox', { name: '사유' }) as HTMLTextAreaElement).value).toBe('');
    expect(results).toHaveBeenCalledTimes(3);
    expect(followUp).toHaveBeenCalledTimes(3);
  });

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
    'hides retained holder data on %s bridge route after %s %i (%s) and recovers on retry',
    async (route, deniedRead, status, code, expectedCopy) => {
      let denyNow = false;
      const deniedResponse = () => json({ code, message: 'denied' }, status);
      const readResults = vi.fn(() => denyNow && deniedRead === 'results' ? deniedResponse() : json(holderResults));
      const readFollowUp = vi.fn(() => denyNow && deniedRead === 'outcome-follow-up' ? deniedResponse() : json(holderFollowUp));
      stubSurveyReads(readResults, readFollowUp);

      const user = userEvent.setup();
      const targetUrl =
        route === 'results'
          ? `/flow/survey-results/${surveyId}`
          : followUpUrl;
      mountAt(targetUrl);

      if (route === 'results') {
        expect(await screen.findByText(excerpt, {}, LAZY_MOUNT_WAIT)).toBeTruthy();
      } else {
        const drawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
        expect(await within(drawer).findByText(`“${excerpt}”`)).toBeTruthy();
      }

      expect(readResults).toHaveBeenCalledTimes(1);
      expect(readFollowUp).toHaveBeenCalledTimes(1);
      denyNow = true;
      if (deniedRead === 'results') triggerTabReturn();
      else await act(refreshOutcome);

      expect(await screen.findByText(expectedCopy)).toBeTruthy();
      expect(screen.queryByText(excerpt)).toBeNull();
      expect(screen.queryByText(`“${excerpt}”`)).toBeNull();
      expect(screen.queryByRole('dialog', { name: '응답 #04' })).toBeNull();
      expect(screen.queryByTestId('follow-up-row-4')).toBeNull();
      expect(readResults).toHaveBeenCalledTimes(2);
      const followUpReadsAfterDenial = deniedRead === 'results' ? 1 : 2;
      expect(readFollowUp).toHaveBeenCalledTimes(followUpReadsAfterDenial);

      // Re-authorize and click screen-level retry.
      denyNow = false;
      await user.click(screen.getByRole('button', { name: '다시 시도' }));
      if (route === 'results') {
        expect(await screen.findByText(excerpt)).toBeTruthy();
      } else {
        const recoveredDrawer = await screen.findByRole('dialog', { name: '응답 #04' });
        expect(await within(recoveredDrawer).findByText(`“${excerpt}”`)).toBeTruthy();
        expect(getFocus()).toBe(responseId);
      }
      expect(readResults).toHaveBeenCalledTimes(3);
      expect(readFollowUp).toHaveBeenCalledTimes(followUpReadsAfterDenial + 1);
    },
  );

  it('returns to an already mounted holder route after 61 seconds with a Results-only probe', async () => {
    const results = vi.fn(() => json(holderResults));
    const followUp = vi.fn(() => json(holderFollowUp));
    stubSurveyReads(results, followUp);
    const now = vi.spyOn(Date, 'now');
    const startedOn = now();
    now.mockReturnValue(startedOn);
    mountAt(followUpUrl);
    await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
    expect(results).toHaveBeenCalledTimes(1);
    expect(followUp).toHaveBeenCalledTimes(1);

    now.mockReturnValue(startedOn + 61_000);
    triggerTabReturn();
    await waitFor(() => expect(featureQueryClient.isFetching({ queryKey: ['surveys', surveyId, 'outcome-read'] })).toBe(0));
    expect(results).toHaveBeenCalledTimes(2);
    expect(followUp).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: '응답 #04' })).toBeTruthy();
    expect(getFocus()).toBe(responseId);
  });

  it.each([[59_000, 1], [61_000, 2]])('uses the Follow-up answer only within its entry lifetime when navigating from Results after %i ms', async (age, followUpCount) => {
    const readResults = vi.fn(() => json(holderResults));
    const readFollowUp = vi.fn(() => json(holderFollowUp));
    stubSurveyReads(readResults, readFollowUp);
    const user = userEvent.setup();
    const now = vi.spyOn(Date, 'now');
    const initialTime = now();
    now.mockReturnValue(initialTime);
    mountAt(`/flow/survey-results/${surveyId}`);
    const tab = await screen.findByRole('link', { name: '후속 조치 · 1' }, LAZY_MOUNT_WAIT);
    expect(readResults).toHaveBeenCalledTimes(1);
    expect(readFollowUp).toHaveBeenCalledTimes(1);

    now.mockReturnValue(initialTime + age);
    await user.click(tab);
    await screen.findByTestId('follow-up-row-4');
    await waitFor(() => expect(readResults).toHaveBeenCalledTimes(2));
    expect(readFollowUp).toHaveBeenCalledTimes(followUpCount);
  });

  it.each(['revoked', 'disagreed', 'reloaded'] as const)(
    'restores a linked response with an empty decision draft after %s withholding',
    async scenario => {
      let holder = true;
      const readResults = vi.fn(() => json(holder ? holderResults : nonHolderResults));
      const readFollowUp = vi.fn(() => json(holder || scenario === 'disagreed' ? holderFollowUp : nonHolderFollowUp));
      stubSurveyReads(readResults, readFollowUp);
      const user = userEvent.setup();
      const logicalAddress = `${followUpPath}?v=1&focus=${responseId}`;
      const addressId = addressStateId(logicalAddress);
      const openAddress = vi.fn<AddressStateStore['open']>(async id => id === addressId
        ? { ok: true, value: { href: logicalAddress } }
        : { ok: false, reason: 'unavailable' });
      const addressStates: AddressStateStore = {
        open: openAddress,
        put: async href => ({ ok: true, value: { id: addressStateId(href) } }),
      };
      const reload = scenario === 'reloaded';
      const app = reload ? mountAt(`${followUpPath}?s=${addressId}`, { addressStates }) : mountAt(followUpUrl);
      const expectSelected = () => expect(new URLSearchParams(window.location.search).get(reload ? 's' : 'focus'))
        .toBe(reload ? addressId : responseId);
      const initialDrawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
      expectSelected();
      await user.click(within(initialDrawer).getByRole('button', { name: '후속 조치 없음…' }));
      const reason = await screen.findByRole('textbox', { name: '사유' });
      await user.type(reason, '권한 변경 전 작성한 사유');
      expect(document.activeElement).toBe(reason);
      expect(readResults).toHaveBeenCalledTimes(1);
      expect(readFollowUp).toHaveBeenCalledTimes(1);

      holder = false;
      triggerTabReturn();
      const withheldCopy = scenario === 'disagreed' ? '개인 응답 권한 상태를 확인하지 못했습니다.' : '개인 응답 열람 권한이 필요합니다.';
      await screen.findByText(withheldCopy);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByTestId('follow-up-row-4')).toBeNull();
      expect(screen.queryByText(`“${excerpt}”`)).toBeNull();
      expect(initialDrawer.contains(document.activeElement)).toBe(false);
      expect(document.activeElement).not.toBe(reason);
      await user.tab();
      expect(initialDrawer.contains(document.activeElement)).toBe(false);
      expectSelected();
      expect(readResults).toHaveBeenCalledTimes(scenario === 'disagreed' ? 4 : 3);
      expect(readFollowUp).toHaveBeenCalledTimes(scenario === 'disagreed' ? 3 : 2);

      if (reload) {
        const address = window.location.pathname + window.location.search;
        app.unmount();
        vi.stubGlobal('localStorage', memoryStorage());
        mountAt(address, { addressStates });
        await screen.findByText(withheldCopy);
        expect(openAddress).toHaveBeenCalledTimes(2);
        expect(readResults).toHaveBeenCalledTimes(4);
        expect(readFollowUp).toHaveBeenCalledTimes(3);
        expect(screen.queryByRole('dialog')).toBeNull();
        expectSelected();
      }

      holder = true;
      if (scenario === 'disagreed') await user.click(screen.getByRole('button', { name: '다시 시도' }));
      else triggerTabReturn();
      const recoveredDrawer = await screen.findByRole('dialog', { name: '응답 #04' });
      expect(within(recoveredDrawer).getByText(`“${excerpt}”`)).toBeTruthy();
      expectSelected();
      expect(readResults).toHaveBeenCalledTimes(5 + Number(reload));
      expect(readFollowUp).toHaveBeenCalledTimes(scenario === 'revoked' ? 3 : 4);
      expect(screen.queryByRole('textbox', { name: '사유' })).toBeNull();
      await user.click(within(recoveredDrawer).getByRole('button', { name: '후속 조치 없음…' }));
      expect((screen.getByRole('textbox', { name: '사유' }) as HTMLTextAreaElement).value).toBe('');
      await user.click(screen.getByRole('button', { name: '취소' }));
      within(recoveredDrawer).getByRole('button', { name: '상세 닫기' }).focus();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      if (reload) expect(new URLSearchParams(window.location.search).get('s')).not.toBe(addressId);
      else expect(getFocus()).toBeNull();
    },
  );

  it.each([
    ['Results', 'same'],
    ['Follow-up', 'same'],
    ['Follow-up', 'changed'],
  ] as const)('restores selection after transient %s failure with a %s actor', async (endpoint, actor) => {
    let failed = false;
    let actorId = 'a1';
    const serverError = () => json({ code: 'internal.unexpected', message: '500' }, 500);
    const readResults = vi.fn(() => failed && endpoint === 'Results' ? serverError() : json(holderResults));
    const readFollowUp = vi.fn(() => failed && endpoint === 'Follow-up' ? serverError() : json(holderFollowUp));
    stubSurveyReads(readResults, readFollowUp, () => actorId);

    const user = userEvent.setup();
    mountAt(followUpUrl);

    const drawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
    await user.click(within(drawer).getByRole('button', { name: '후속 조치 없음…' }));
    const reasonInput = await screen.findByTestId('follow-up-decision-reason');
    await user.type(reasonInput, '브리지 일시 오류 전 사유');

    failed = true;
    if (endpoint === 'Results') triggerTabReturn();
    else await act(refreshOutcome);
    expect(await screen.findByText('후속 검토를 불러오지 못했습니다.')).toBeTruthy();
    expect(screen.getByTestId('follow-up-mark-dialog')).toBeTruthy();
    expect(screen.getByTestId('follow-up-decision-reason')).toBe(reasonInput);
    expect(screen.queryByRole('dialog', { name: '응답 #04' })).toBeNull();
    expect(screen.queryByTestId('follow-up-row-4')).toBeNull();
    expect(within(screen.getByTestId('follow-up-mark-dialog')).getByRole('button', { name: '후속 조치 없음' }))
      .toHaveProperty('disabled', true);
    expect(getFocus()).toBe(responseId);
    expect(document.activeElement).toBe(reasonInput);
    const followUpReadsAfterFailure = endpoint === 'Results' ? 1 : 2;
    expect(readResults).toHaveBeenCalledTimes(2);
    expect(readFollowUp).toHaveBeenCalledTimes(followUpReadsAfterFailure);

    if (actor === 'changed') {
      actorId = 'a2';
      await act(() => featureQueryClient.invalidateQueries({ queryKey: ['me'], exact: true }));
      expect(getFocus()).toBe(responseId);
      await waitFor(() => expect(reasonInput.isConnected).toBe(false));
    }
    failed = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByTestId('follow-up-row-4');
    if (actor === 'changed') {
      expect(screen.queryByTestId('follow-up-mark-dialog')).toBeNull();
      const recoveredDrawer = await screen.findByRole('dialog', { name: '응답 #04' });
      await user.click(within(recoveredDrawer).getByRole('button', { name: '후속 조치 없음…' }));
    }
    expect(await screen.findByTestId('follow-up-mark-dialog')).toBeTruthy();
    if (actor === 'same') expect(screen.getByTestId('follow-up-decision-reason')).toBe(reasonInput);
    expect((screen.getByTestId('follow-up-decision-reason') as HTMLTextAreaElement).value).toBe(
      actor === 'same' ? '브리지 일시 오류 전 사유' : '',
    );
    expect(readResults).toHaveBeenCalledTimes(3);
    expect(readFollowUp).toHaveBeenCalledTimes(followUpReadsAfterFailure + 1);

    // Dismiss dialog, then intentionally close the bridge drawer -> URL focus clears via parts.requestClose.
    await user.click(screen.getByRole('button', { name: '취소' }));
    if (actor === 'same') await user.click(screen.getByRole('button', { name: '버리기' }));

    const recoveredDrawer = await screen.findByRole('dialog', { name: '응답 #04' });
    await user.click(within(recoveredDrawer).getByRole('button', { name: '상세 닫기' }));
    expect(screen.queryByRole('dialog', { name: '응답 #04' })).toBeNull();
    expect(getFocus()).toBeNull();
  });

  it('clears canonical focus after its portaled decision succeeds following a committed Retry read', async () => {
    let state: 'original' | 'failed' | 'committed' = 'original';
    const results = vi.fn(() => state === 'failed'
      ? json({ code: 'internal.unexpected', message: '500' }, 500) : json(holderResults));
    const followUp = vi.fn(() => json(state === 'committed' ? {
      ...holderFollowUp,
      follow_up_needed: false,
      items: holderFollowUp.items.map((item) => ({
        ...item,
        resolution: 'no_follow_up',
        decision: { state: 'no_follow_up', reason: '브리지 완료 사유', updated_at: timestamp },
        next_actions: [{ id: 'reopen_follow_up', availability: 'allowed' }],
      })),
    } : holderFollowUp));
    stubSurveyReads(results, followUp);
    const read = globalThis.fetch;
    let complete!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => { complete = resolve; });
    const post = vi.fn(() => response);
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'POST' && String(input).endsWith(`/${responseId}/mark-no-follow-up`)
        ? post() : read(input, init));
    const user = userEvent.setup();
    mountAt(followUpUrl, { extra: <ToastProbe /> });
    const drawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
    await user.click(within(drawer).getByRole('button', { name: '후속 조치 없음…' }));
    const reason = await screen.findByRole('textbox', { name: '사유' });
    await user.type(reason, '브리지 완료 사유');
    await user.click(within(screen.getByTestId('follow-up-mark-dialog')).getByRole('button', { name: '후속 조치 없음' }));
    expect(post).toHaveBeenCalledTimes(1);
    state = 'failed';
    triggerTabReturn();
    await screen.findByText('후속 검토를 불러오지 못했습니다.');
    state = 'committed';
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(followUp).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(featureQueryClient.isFetching({ queryKey: ['surveys', surveyId, 'outcome-read'] })).toBe(0));
    expect(getFocus()).toBe(responseId);
    await act(async () => complete(json({ response_id: responseId, resolution: 'no_follow_up', updated_at: timestamp })));
    await waitFor(() => expect(getFocus()).toBeNull());
    const toasts = within(screen.getByRole('list', { name: 'toasts' }));
    expect(await toasts.findAllByText('후속 조치 없음으로 기록했습니다.')).toHaveLength(1);
    expect(screen.queryByTestId('follow-up-mark-dialog')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '응답 #04' })).toBeNull();
    expect(await screen.findByRole('button', { name: '후속 없음 1' })).toBeTruthy();
    expect(results).toHaveBeenCalledTimes(4);
    expect(followUp).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenCalledTimes(1);
  });

  const withdrawalCases = ([
    {
      editor: 'mark', operation: 'mark-no-follow-up', open: '후속 조치 없음…', submit: '후속 조치 없음',
      success: '후속 조치 없음으로 기록했습니다.', resolution: 'no_follow_up',
    },
    {
      editor: 'reopen', operation: 'reopen-follow-up', open: '다시 열기…', submit: '다시 열기',
      success: '후속 조치를 다시 열었습니다.', resolution: 'open',
    },
    {
      editor: 'Follow-up Finding', operation: 'create-finding', open: 'Finding 생성',
      submit: '선택한 응답으로 Finding 생성', success: 'Finding 생성 완료: FND-77', resolution: 'finding',
    },
  ] as const).flatMap((spec) => (['one', 'last'] as const).flatMap((withdrawal) =>
    (['success', '409', 'lost'] as const).map((outcome) => ({ ...spec, withdrawal, outcome })),
  ));

  it.each(withdrawalCases)('C7 $editor · $withdrawal · $outcome', async (spec) => {
    const finding = spec.operation === 'create-finding';
    const excerptId = holderResults.questions[0]!.excerpts[0]!.id;
    const survivorId = '44444444-4444-4444-8444-444444444449';
    const survivor = '브리지에 남아 있는 승인 발췌입니다.';
    let activeExcerpts = [{ id: excerptId, text: excerpt, response_id: responseId }];
    if (spec.withdrawal === 'one') activeExcerpts.push({ id: survivorId, text: survivor, response_id: responseId });
    const results = vi.fn(() => json({
      ...holderResults,
      questions: holderResults.questions.map((question) => ({ ...question, excerpts: activeExcerpts })),
    }));
    const followUp = vi.fn(() => json(spec.editor !== 'reopen' ? holderFollowUp : {
      ...holderFollowUp,
      follow_up_needed: false,
      items: holderFollowUp.items.map((item) => ({
        ...item,
        resolution: 'no_follow_up',
        decision: { state: 'no_follow_up', reason: '기존 결정', updated_at: timestamp },
        next_actions: [{ id: 'reopen_follow_up', availability: 'allowed' }],
      })),
    }));
    stubSurveyReads(results, followUp);
    const read = globalThis.fetch;
    let complete!: (response: Response) => void;
    let lose!: (error: Error) => void;
    const response = new Promise<Response>((resolve, reject) => { complete = resolve; lose = reject; });
    const requests: { path: string; body: RequestInit['body']; key: string | null }[] = [];
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (init?.method !== 'POST' || !path.endsWith(`/${responseId}/${spec.operation}`)) {
        return read(input, init);
      }
      requests.push({ path, body: init.body, key: new Headers(init.headers).get('Idempotency-Key') });
      return requests.length === 1 ? response : Promise.reject(new TypeError('POST response lost again'));
    });
    const user = userEvent.setup();
    mountAt(followUpUrl, { extra: <ToastProbe /> });
    const drawer = await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
    expect(drawer.closest('aside[aria-label="상세 패널"]')).toBeTruthy();
    const toasts = within(screen.getByRole('list', { name: 'toasts' }));
    const editorTestId = finding ? 'survey-create-finding-draft' : 'follow-up-decision-reason';
    await user.click(within(drawer).getByRole('button', { name: spec.open }));
    const original = screen.getByTestId(editorTestId);
    const submit = () => screen.getByRole('button', { name: spec.submit });
    if (finding) await user.click(screen.getByTestId(`survey-finding-excerpt-${excerptId}`));
    else await user.type(original, '승인 철회 중 후속 검토');
    expect(within(drawer).getByText(`“${excerpt}”`)).toBeTruthy();
    await user.click(submit());
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.key).toMatch(/^[a-f\d-]{36}$/);
    expect(JSON.parse(String(requests[0]?.body))).toEqual(finding
      ? { severity: 'medium', approved_excerpt_ids: [excerptId], only_if_open: true } : { reason: '승인 철회 중 후속 검토' });

    activeExcerpts = activeExcerpts.filter((approval) => approval.id !== excerptId);
    await act(refreshOutcome);
    expect(results).toHaveBeenCalledTimes(2);
    expect(followUp).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.body.textContent).not.toContain(excerpt));
    expect(document.body.innerHTML).not.toContain(excerptId);
    expect(within(drawer).queryByText(`“${survivor}”`) !== null).toBe(spec.withdrawal === 'one');
    expect(getFocus()).toBe(responseId);
    expect(screen.getByTestId(editorTestId)).toBe(original);
    expect((submit() as HTMLButtonElement).disabled).toBe(true);
    expect(featureQueryClient.isMutating()).toBe(1);
    await user.click(submit());
    expect(requests).toHaveLength(1);

    await act(async () => {
      if (spec.outcome === 'lost') lose(new TypeError('POST response lost'));
      else if (spec.outcome === '409') complete(json({ code: 'conflict.idempotency_key_reuse', message: 'wrong key' }, 409));
      else complete(json(finding ? {
        id: '77777777-7777-4777-8777-777777777779',
        workspace_id: '55555555-5555-4555-8555-555555555555',
        display_id: 'FND-77',
        primary_managed_system_id: survey.primary_managed_system_id,
        title: '연결된 Finding',
        summary: '요약',
        owner_actor_id: null,
        owner_team_id: null,
        evidence_count: 1,
        severity: 'medium',
        confidence: null,
        status: 'active',
        analytics_area_id: null,
        linked_task_id: null,
        linked_milestone_id: null,
        created_by: survey.created_by,
        created_at: timestamp,
        updated_at: timestamp,
        source_type: 'survey_response',
      } : { response_id: responseId, resolution: spec.resolution, updated_at: timestamp }, finding ? 201 : 200));
    });
    if (spec.outcome === 'success') {
      expect(await toasts.findAllByText(spec.success)).toHaveLength(1);
      await waitFor(() => expect(getFocus()).toBeNull());
      expect(drawer.isConnected).toBe(false);
      expect(original.isConnected).toBe(false);
    } else {
      const copy = spec.outcome === '409' ? '요청 키가 만료되었습니다. 다시 시도해 주세요.'
        : finding ? 'Finding이 생성되었는지 확인하지 못했습니다. 목록의 처리 상태를 확인해 주세요.' : '요청을 처리하지 못했습니다.';
      const options = { exact: !finding || spec.outcome === '409' };
      expect(await screen.findAllByText(copy, options)).toHaveLength(1);
      expect(toasts.queryByText(spec.success)).toBeNull();
      expect(getFocus()).toBe(responseId);
      expect(drawer).toBeTruthy();
      if (finding && spec.withdrawal === 'last') {
        expect(original.isConnected).toBe(false);
        expect(screen.queryByRole('button', { name: spec.submit })).toBeNull();
        expect((within(drawer).getByRole('button', { name: spec.open }) as HTMLButtonElement).disabled).toBe(true);
      } else {
        expect(screen.getByTestId(editorTestId)).toBe(original);
        if (finding) {
          expect((submit() as HTMLButtonElement).disabled).toBe(true);
          await user.click(submit());
          expect(screen.getByText(copy, options)).toBeTruthy();
        }
      }
    }
    expect(document.body.textContent).not.toContain(excerpt);
    expect(document.body.innerHTML).not.toContain(excerptId);
    expect(requests).toHaveLength(1);
    if (!finding && spec.outcome === 'lost') {
      expect((submit() as HTMLButtonElement).disabled).toBe(false);
      await user.click(submit());
      await waitFor(() => expect(requests).toHaveLength(2));
      expect(requests[1]).toEqual(requests[0]);
    }
  });

  it('keeps an addressed response through a resolution change and clears it if a valid list omits it', async () => {
    let items = holderFollowUp.items;
    stubSurveyReads(
      () => json(holderResults),
      () => json({ ...holderFollowUp, items }),
    );
    mountAt(followUpUrl);
    await screen.findByRole('dialog', { name: '응답 #04' }, LAZY_MOUNT_WAIT);
    expect(getFocus()).toBe(responseId);

    items = holderFollowUp.items.map(item => ({ ...item, resolution: 'finding' }));
    await act(refreshOutcome);
    await waitFor(() => expect(screen.getByRole('button', { name: '해소됨 1' }).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByRole('dialog', { name: '응답 #04' })).toBeTruthy();
    expect(getFocus()).toBe(responseId);

    items = [];
    await act(refreshOutcome);
    await screen.findByText('저조한 응답이 없습니다.');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(getFocus()).toBeNull());
  });
});
