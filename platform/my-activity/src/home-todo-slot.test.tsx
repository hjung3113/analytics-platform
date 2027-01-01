import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { setFeatureApi } from '@ap/feature-bridge/feature-api';
import { json, listOf, registry, stubFetch, switchableAdapter } from './feature/test-support';
import { homeTodoSlot } from '@ap/feature-bridge/home-todo-slot';

const SURVEY_ID = '33333333-3333-4333-8333-333333333333';
const surveys = { items: [{ survey_id: SURVEY_ID, display_id: 'SRV-1', title: '만족도 설문', type: 'discovery', question_count: 2, opened_at: '2026-10-20T00:00:00.000Z' }], page: { has_more: false } };

function mountTodo() {
  const { Todo } = homeTodoSlot.sources[0]!;
  const reported: string[] = [];
  return {
    reported,
    ...render(
      <I18nProvider>
        <PlatformProvider adapter={switchableAdapter().adapter} registry={registry}>
          <Todo onState={state => reported.push(state)} />
        </PlatformProvider>
      </I18nProvider>,
    ),
  };
}

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); setFeatureApi(null); vi.unstubAllGlobals(); });

describe('home 내 할 일 slot', () => {
  it('C1 renders nothing and requests nothing without a feature API (mock preview)', async () => {
    setFeatureApi(null);
    const calls = stubFetch(() => json({}));
    const { container, reported } = mountTodo();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(container.innerHTML).toBe('');
    expect(reported.at(-1)).toBe('none');
    expect(screen.queryByText('실서버 필요')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('C1 shows rows in a ready session without its own card or heading', async () => {
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
    stubFetch(path => path.startsWith('/api/features/me/answerable-surveys') ? json(surveys) : path.startsWith('/api/features/notifications') ? listOf() : json({ requests: [] }));
    const { reported } = mountTodo();
    expect(await screen.findByText('만족도 설문')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '내 할 일' })).toBeNull();
    expect(reported.at(-1)).toBe('shown');
  });

  it('says what it shows when Home is opened again with its code and rows at hand (#4694)', async () => {
    setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
    stubFetch(path => path.startsWith('/api/features/me/answerable-surveys') ? json(surveys) : path.startsWith('/api/features/notifications') ? listOf() : json({ requests: [] }));
    const { Todo } = homeTodoSlot.sources[0]!;
    const reported: string[] = [];
    const onState = (state: string) => { reported.push(state); };
    const { adapter } = switchableAdapter();
    const app = (open: boolean) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{open && <Todo onState={onState} />}</PlatformProvider></I18nProvider>;
    const view = render(app(true));
    expect(await screen.findByText('만족도 설문')).toBeTruthy();
    view.rerender(app(false));
    reported.length = 0;
    view.rerender(app(true));
    expect(await screen.findByText('만족도 설문')).toBeTruthy();
    expect(reported.at(-1)).toBe('shown');
  });

  it('C2 shows refusal and reports shown once the session is retired by a 401', async () => {
    const onSessionLost = vi.fn();
    setFeatureApi({ basePath: '/api/features', onSessionLost });
    stubFetch(path => path.startsWith('/api/features/me/answerable-surveys') ? json(surveys)
      : path.startsWith('/api/features/notifications') ? json({ code: 'auth.session_invalid', message: 'no session' }, 401)
      : json({ requests: [] }));
    const { reported } = mountTodo();
    await waitFor(() => expect(onSessionLost).toHaveBeenCalled());
    expect(await screen.findByText('일부 할 일 목록을 볼 권한이 없습니다.')).toBeTruthy();
    expect(reported.at(-1)).toBe('shown');
  });
});
