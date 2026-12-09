import { cleanup, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, type AccessRequestSlot, type AccessRequestState } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { ScreenOutlet } from '../RouteOutlet';

// A place that cannot be requested says why in its own words (`AccessRequestState.note`): the shell shows it in place of the generic
// «관리자에게 요청하세요», which would send the reader to a request that cannot succeed (#3764, inputux homeops-34).
const features = { export: false, savedView: false, annotate: false, compare: false };
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), label: { ko: '개요', en: 'Overview' }, icon: House }],
  menus: [
    { id: 'home', group: groupId('overview'), path: '/home', label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'overview' as const, features, pageKeys: [], primary: true },
    { id: 'admin', group: groupId('overview'), path: '/admin', label: { ko: '관리 화면', en: 'Admin screen' }, description: { ko: '', en: '' }, icon: House, permission: 'console:access', requiresScope: false, context: noContext, pageType: 'overview' as const, features, pageKeys: [] },
  ],
});

let answer: AccessRequestState = { pending: null, statusHref: null };
const slot: AccessRequestSlot = {
  Pending: ({ children }: { target: unknown; children: (state: AccessRequestState) => ReactNode }) => <>{children(answer)}</>,
  Dialog: () => null,
};
function mount() {
  window.history.replaceState(null, '', '/mars/admin?v=1');
  const session = testSession(['platform:view']);
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} slots={{ accessRequest: slot }}>
    <main id="platform-main" tabIndex={-1}><ScreenOutlet /></main>
  </PlatformProvider></I18nProvider>);
}
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); answer = { pending: null, statusHref: null }; });

describe('wall of a place that states its own explanation', () => {
  it('shows the note instead of the generic «관리자에게 요청하세요» and offers no request', () => {
    answer = { pending: null, statusHref: null, note: '이 화면은 관리자 역할이 있는 사람만 열 수 있습니다.' };
    mount();
    const main = within(screen.getByRole('main'));
    expect(main.getByText('이 화면은 관리자 역할이 있는 사람만 열 수 있습니다.')).toBeInTheDocument();
    expect(main.queryByText('관리자에게 요청하세요.')).toBeNull();
    expect(main.queryByRole('link', { name: /권한 요청/ })).toBeNull();
  });

  it('keeps the generic explanation when the place gives no note', () => {
    mount();
    expect(within(screen.getByRole('main')).getByText('관리자에게 요청하세요.')).toBeInTheDocument();
  });
});
