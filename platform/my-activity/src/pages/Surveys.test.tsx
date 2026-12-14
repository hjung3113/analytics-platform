import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { featureQueryClient } from '@ap/feature-bridge';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { contextCapabilities, groupId, NO_FEATURES, spaceId } from '@ap/contracts';
import { lazy } from 'react';
import { ID_A, ID_B, json, mountAt, registry, stubFetch, switchableAdapter, TestRoutes, type Call } from '../feature/test-support';

const origin = () => window.location.origin;
const RESPOND = `/survey/${ID_A}/respond`;

const survey = { id: ID_A, title: 'Q3 사용성 진단', type: 'discovery', identity_protected: true, description: null };
const base = { is_required: false, rating_min: null, rating_max: null, rating_low_label: null, rating_high_label: null, options: null, branch_parent_question_id: null, branch_trigger_option_key: null };
const choices = [{ key: 'a', label: '가' }, { key: 'b', label: '나' }];
const textQuestion = { ...base, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01', kind: 'text', prompt: '사용 경험을 적어주세요.', sort_order: 0, is_required: true };
const textForm = { survey, questions: [textQuestion] };
const mixedForm = {
  survey,
  questions: [
    { ...base, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02', kind: 'rating', prompt: '만족도', sort_order: 0, rating_min: 1, rating_max: 5, rating_low_label: '낮음', rating_high_label: '높음' },
    { ...base, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03', kind: 'single_choice', prompt: '하나만 고르세요', sort_order: 1, options: choices },
    { ...base, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa04', kind: 'multiple_choice', prompt: '여러 개 고르세요', sort_order: 2, options: choices },
    { ...base, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa05', kind: 'text', prompt: '자유 의견', sort_order: 3 },
  ],
};
const answerable = { items: [{ survey_id: ID_A, display_id: 'SRV-21', title: 'Q3 사용성 진단', type: 'discovery', question_count: 2, opened_at: '2026-07-20T00:00:00.000Z' }], page: { has_more: false } };
const emptyPage = { items: [], page: { has_more: false } };

/** Answers the respondent routes; `form` and `post` override the form and the submit answer. */
function surveyFetch(over: { form?: () => Response; post?: () => Response } = {}) {
  return stubFetch((path, method) => {
    if (path === '/api/features/me/answerable-surveys') return json(answerable);
    if (path === '/api/features/me/survey-responses') return json(emptyPage);
    if (path === `/api/features/surveys/${ID_A}/form`) return over.form?.() ?? json(textForm);
    if (path === `/api/features/surveys/${ID_A}/responses` && method === 'POST') return over.post?.() ?? json({ id: ID_B, survey_id: ID_A, submitted_at: '2026-07-21T00:00:00.000Z', identity_protected: true }, 201);
    return json({ code: 'internal.unexpected', message: 'not mocked' }, 500);
  });
}

const respondUrl = (returnTo?: string) => `${RESPOND}?v=1${returnTo === undefined ? '' : `&returnTo=${encodeURIComponent(returnTo)}`}`;
const posts = (calls: Call[]) => calls.filter(call => call.method !== 'GET');

/** Opens the page header's `더보기` menu when it exists; the return link lives there. */
async function openHeaderMenu() {
  const more = screen.queryByRole('button', { name: '더보기' });
  if (more) await userEvent.setup().click(more);
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});
afterEach(() => {
  cleanup();
  featureQueryClient.clear();
  setFeatureApi(null);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('Surveys without a feature API (mock preview) — S1', () => {
  it.each([
    ['/survey?v=1', '설문'],
    ['/surveys?v=1', '설문'], // legacy alias
    [`/surveys/${ID_A}/respond?v=1`, '설문 응답'], // legacy alias
    [`${RESPOND}?v=1`, '설문 응답'],
  ])('%s shows %s and 실서버 필요 and requests nothing', async (url, heading) => {
    setFeatureApi(null);
    const calls = surveyFetch();
    mountAt(switchableAdapter().adapter, url);
    expect(await screen.findByRole('heading', { name: heading })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('실서버 필요');
    expect(calls).toEqual([]);
  });
});

describe('Surveys through the feature bridge', () => {
  const onSessionLost = vi.fn();
  beforeEach(() => { onSessionLost.mockReset(); setFeatureApi({ basePath: '/api/features', onSessionLost }); });

  it('S2: lists answerable surveys, links to the platform respond page with a returnTo, and opens the form', async () => {
    const calls = surveyFetch();
    mountAt(switchableAdapter().adapter, '/survey?v=1');
    const link = (await screen.findByRole('link', { name: '응답하기' })) as HTMLAnchorElement;
    expect(calls.map(call => call.path)).toEqual(expect.arrayContaining(['/api/features/me/answerable-surveys', '/api/features/me/survey-responses']));
    expect(calls.every(call => call.credentials === 'include')).toBe(true);
    const href = new URL(link.getAttribute('href')!, origin());
    expect(href.pathname).toBe(RESPOND);
    expect(new URL(href.searchParams.get('returnTo')!, origin()).pathname).toBe('/survey');

    fireEvent.click(link);
    const heading = await screen.findByRole('heading', { name: '설문 응답' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await waitFor(() => expect(calls.map(call => `${call.method} ${call.path}`)).toContain(`GET /api/features/surveys/${ID_A}/form`));
  });

  it('S3: nothing is pre-selected', async () => {
    surveyFetch({ form: () => json(mixedForm) });
    mountAt(switchableAdapter().adapter, respondUrl());
    await screen.findByText('하나만 고르세요');
    const inputs = [...screen.queryAllByRole('radio'), ...screen.queryAllByRole('checkbox')] as HTMLInputElement[];
    expect(inputs.length).toBeGreaterThanOrEqual(8);
    expect(inputs.filter(input => input.checked)).toEqual([]);
    expect((screen.getByRole('textbox', { name: '자유 의견' }) as HTMLTextAreaElement).value).toBe('');
  });

  it('S4: a submit shows the feature success state and the header link back to the origin; no VOC is requested', async () => {
    const calls = surveyFetch();
    mountAt(switchableAdapter().adapter, respondUrl('/notifications?v=1'));
    fireEvent.change(await screen.findByRole('textbox', { name: '사용 경험을 적어주세요.' }), { target: { value: '좋았습니다' } });
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));

    const success = await screen.findByTestId('survey-response-success');
    const successHeading = within(success).getByRole('heading');
    expect(document.activeElement).toBe(successHeading);
    expect(successHeading.closest('output')).not.toBeNull();
    expect(posts(calls).map(call => `${call.method} ${call.path}`)).toEqual([`POST /api/features/surveys/${ID_A}/responses`]);
    expect(window.location.pathname).toBe(RESPOND);
    expect(screen.getByRole('list', { name: 'toasts' }).children).toHaveLength(0);
    expect(calls.filter(call => call.path.includes('/vocs'))).toEqual([]);

    await openHeaderMenu();
    const back = screen.getAllByRole('link').find(link => new URL(link.getAttribute('href')!, origin()).pathname === '/notifications')!;
    expect(back).toBeTruthy();
    fireEvent.click(back);
    const heading = await screen.findByRole('heading', { name: '알림' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it.each([
    ['an absolute URL', 'https://evil.example/x'],
    ['a protocol-relative URL', '//evil.example/x'],
    ['a navHidden path', `/survey/${ID_B}/respond?v=1`],
    ['no returnTo', undefined],
  ])('S5: %s never becomes a link outside the app or to a navHidden path', async (_name, returnTo) => {
    surveyFetch();
    mountAt(switchableAdapter().adapter, respondUrl(returnTo));
    await screen.findByRole('textbox', { name: '사용 경험을 적어주세요.' });
    await openHeaderMenu();
    for (const link of screen.queryAllByRole('link')) {
      const href = new URL(link.getAttribute('href')!, origin());
      expect(href.origin).toBe(origin());
      expect(href.pathname).not.toBe(`/survey/${ID_B}/respond`);
      expect(href.href).not.toContain('evil.example');
    }
    expect(window.location.origin).toBe(origin());
  });

  it.each(['not-a-uuid', '..%2F..%2Fme'])('S6: the invalid survey ID %s is not found and requests nothing', async surveyId => {
    const calls = surveyFetch();
    mountAt(switchableAdapter().adapter, `/survey/${surveyId}/respond?v=1`);
    expect(await screen.findByRole('heading', { name: '설문 응답' })).toBeTruthy();
    expect(screen.getByText('설문을 찾을 수 없습니다')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('S7: a 401 on submit retires the page through onSessionLost without a toast or navigation', async () => {
    surveyFetch({ post: () => json({ code: 'auth.session_invalid', message: 'no session' }, 401) });
    mountAt(switchableAdapter().adapter, respondUrl());
    fireEvent.change(await screen.findByRole('textbox', { name: '사용 경험을 적어주세요.' }), { target: { value: '좋았습니다' } });
    await userEvent.setup().click(screen.getByRole('button', { name: '제출' }));
    expect(await screen.findByText('세션이 만료되었습니다')).toBeTruthy();
    expect(onSessionLost).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('list', { name: 'toasts' }).children).toHaveLength(0);
    expect(window.location.pathname).toBe(RESPOND);
  });

  it('S8: an already-submitted form shows the feature message and a link back to 설문', async () => {
    surveyFetch({ form: () => json({ code: 'conflict.survey_response_already_submitted', message: 'survey response already submitted' }, 409) });
    mountAt(switchableAdapter().adapter, respondUrl());
    expect(await screen.findByText('이 설문에는 이미 응답을 제출했습니다.')).toBeTruthy();
    const back = screen.getByRole('link', { name: '설문 참여로 돌아가기' });
    expect(new URL(back.getAttribute('href')!, origin()).pathname).toBe('/survey');
    expect(screen.queryByTestId('survey-respondent-form')).toBeNull();
  });
});

describe('Survey management header action', () => {
  const managePath = '/flow/survey-management';
  const scopePath = '/api/features/me/permissions/scope?capability=survey.manage';
  const scopeKey = ['permission-scope', 'survey.manage'];
  const scoped = { scope: { kind: 'scoped', managed_system_ids: [ID_A] } };
  const action = () => screen.queryByRole('link', { name: '설문 관리' });
  const flow = spaceId('flow');
  const surveys = groupId('surveys');
  const managementLabel = { ko: '설문 관리', en: 'Survey management' };
  const inbox = registry.menuById('inbox');
  const registryWithManagement = createRegistry({
    groups: [...registry.groups, { id: surveys, label: managementLabel, icon: inbox.icon, space: flow }],
    spaces: [...registry.spaces, {
      id: flow, label: { ko: '업무 흐름', en: 'Workflow' },
      description: { ko: '설문 운영', en: 'Survey operations' }, homeMenuId: 'survey-management',
    }],
    menus: [...registry.menus, {
      group: surveys, primary: true, id: 'survey-management', path: managePath, label: managementLabel,
      description: { ko: '설문 생성 및 조회', en: 'Create and view surveys' },
      icon: inbox.icon, permission: 'features:access', requiresScope: false, pageType: 'management',
      context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['returnTo'],
      component: lazy(async () => ({ default: () => <h1>관리 목적지</h1> })),
    }],
  });

  function openParticipation(admission: 'allowed' | 'denied', readScope: () => Response | Promise<Response>) {
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
    const calls = stubFetch(path => {
      if (path === scopePath) return readScope();
      if (path === '/api/features/me/answerable-surveys') return json(answerable);
      if (path === '/api/features/me/survey-responses') return json(emptyPage);
      return json({ code: 'internal.unexpected', message: 'not mocked' }, 500);
    });
    const { adapter } = switchableAdapter('user-a', admission === 'allowed' ? ['platform:view', 'features:access'] : ['platform:view']);
    window.history.replaceState(null, '', '/survey?v=1');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registryWithManagement}><TestRoutes /></PlatformProvider></I18nProvider>);
    return calls;
  }

  it.each([{ scope: { kind: 'all' } }, scoped])('opens the registered management route from the header for $scope.kind access', async scope => {
    const calls = openParticipation('allowed', () => json(scope));
    const title = await screen.findByRole('heading', { name: '설문' });
    const link = await screen.findByRole('link', { name: '설문 관리' });
    expect(link.closest('header')).toBe(title.closest('header'));
    expect(screen.queryByText('설문 관리에서 새 설문을 만들 수 있습니다.')).toBeNull();
    expect(new URL(link.getAttribute('href')!, origin()).pathname).toBe(managePath);
    expect(await screen.findByRole('link', { name: '응답하기' })).toBeTruthy();
    expect(calls.filter(call => call.path === scopePath)).toHaveLength(1);
    await userEvent.setup().click(link);
    expect(await screen.findByRole('heading', { name: '관리 목적지' })).toBeTruthy();
  });

  it('keeps respondent participation available when the platform denies opening management', async () => {
    const calls = openParticipation('denied', () => json(scoped));
    expect(await screen.findByRole('link', { name: '응답하기' })).toBeTruthy();
    expect(action()).toBeNull();
    expect(calls.map(call => call.path)).not.toContain(scopePath);
  });

  it.each([
    ['empty scope', () => json({ scope: { kind: 'scoped', managed_system_ids: [] } }), 'success'],
    ['denied scope', () => json({ code: 'permission.denied', message: 'Denied' }, 403), 'error'],
  ] as const)('hides management after an initial %s', async (_label, readScope, status) => {
    openParticipation('allowed', readScope);
    await waitFor(() => expect(featureQueryClient.getQueryState(scopeKey)?.status).toBe(status));
    expect(action()).toBeNull();
  });
});
