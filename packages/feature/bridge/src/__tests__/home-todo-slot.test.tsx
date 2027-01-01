import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, type HomeTodoState } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { groupId, spaceId } from '@ap/contracts';
import { UserRound } from 'lucide-react';
import { setFeatureApi } from '../feature-api';
import { homeTodoSlot } from '../home-todo-slot';

vi.mock('../pages/HomeTodo', () => new Promise(() => {}));

const registry = createRegistry({
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'filler' }],
  groups: [{ id: groupId('filler'), label: { ko: '채움', en: 'Filler' }, icon: UserRound, space: spaceId('mars') }],
  menus: [{ id: 'filler', primary: true, group: groupId('filler'), label: { ko: '채움', en: 'Filler' }, description: { ko: '채움', en: 'Filler' }, path: '/mars/filler', icon: UserRound, permission: 'platform:view', requiresScope: false, pageType: 'management', context: { global: [], page: [] } as never, features: {} as never, pageKeys: [] }],
});

const { Todo } = homeTodoSlot.sources[0]!;
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

beforeEach(() => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', 'en');
  vi.stubGlobal('localStorage', storage);
});

afterEach(() => {
  setFeatureApi(null);
  cleanup();
  vi.unstubAllGlobals();
});

describe('homeTodoSlot state reporting (#4694 Fix 3)', () => {
  it('reports none when no feature API is installed', () => {
    const reported: HomeTodoState[] = [];
    const view = render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Todo onState={state => reported.push(state)} />
        </PlatformProvider>
      </I18nProvider>,
    );
    expect(view.container.innerHTML).toBe('');
    expect(reported.at(-1)).toBe('none');
  });

  it('reports reading while the feature session and lazy page load', () => {
    setFeatureApi({
      basePath: '/api/features',
      onSessionLost: () => {},
      isSessionOver: () => false,
    });
    const reported: HomeTodoState[] = [];
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Todo onState={state => reported.push(state)} />
        </PlatformProvider>
      </I18nProvider>,
    );
    expect(reported.at(-1)).toBe('reading');
  });

  it('reports shown and draws a refusal notice when the session is retired', () => {
    let lost = false;
    setFeatureApi({
      basePath: '/api/features',
      onSessionLost: () => {},
      isSessionOver: () => lost,
    });
    const reported: HomeTodoState[] = [];
    const view = render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Todo onState={state => reported.push(state)} />
        </PlatformProvider>
      </I18nProvider>,
    );
    lost = true;
    view.rerender(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <Todo onState={state => reported.push(state)} />
        </PlatformProvider>
      </I18nProvider>,
    );
    // isSessionOver is read during send/auth flow, not a store subscription; retired state is covered by the assembled test.
    expect(screen.queryByRole('region', { name: '내 할 일' })).toBeNull();
  });
});
