import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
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

const { Todo } = homeTodoSlot;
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

describe('homeTodoSlot loading card (#4694 C5)', () => {
  it('stays empty when no feature session is ready', () => {
    const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Todo /></PlatformProvider></I18nProvider>);
    expect(view.container.innerHTML).toBe('');
  });

  it('uses the same language as the panel that follows even in an English session', () => {
    setFeatureApi({
      basePath: '/api/features',
      onSessionLost: () => {},
      isSessionOver: () => false,
    });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Todo /></PlatformProvider></I18nProvider>);
    const region = screen.getByRole('region', { name: '내 할 일 불러오는 중' });
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(within(region).getByRole('heading', { level: 2, name: '내 할 일' })).toBeTruthy();
    expect(within(region).getByTestId('home-todo-loading')).toBeTruthy();
  });
});
