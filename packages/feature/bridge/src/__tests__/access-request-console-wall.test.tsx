import { cleanup, render } from '@testing-library/react';
import { House, KeyRound } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupId, menuPermission, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, type AccessRequestState } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { accessRequestSlot } from '../access-request-slot';
import { setFeatureApi } from '../feature-api';

// The operations console is gated by `console:access`, which comes with the workspace admin role and can never be asked for on the request
// page (#3764, inputux homeops-34). Its wall says how the console opens (platform administrator or granted admin access) instead of «ask someone».
const features = { export: false, savedView: false, annotate: false, compare: false };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), icon: House, label: { ko: '개요', en: 'Overview' } }],
  permissions: [menuPermission('analytics:view')],
  menus: [
    { id: 'home', group: groupId('overview'), primary: true, path: '/', icon: House, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' },
      permission: 'platform:view', requiresScope: false, pageType: 'overview', context: noContext, features, pageKeys: [] },
    { id: 'permission-requests', group: groupId('overview'), path: '/permission-requests', icon: KeyRound, label: { ko: '권한 요청', en: 'Access requests' },
      description: { ko: '', en: '' }, permission: 'platform:view', requiresScope: false, pageType: 'management', context: noContext, features, pageKeys: [] },
  ],
});

let state: AccessRequestState | null = null;
function mount(permission: string) {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', '/?v=1');
  setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() });
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  const { Pending } = accessRequestSlot;
  return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
    <Pending target={{ kind: 'permission', permission: permission as never }}>{next => { state = next; return null; }}</Pending>
  </PlatformProvider></I18nProvider>);
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); state = null; });

describe('menu wall of a permission that cannot be requested', () => {
  it('explains how the console opens and offers no request', () => {
    mount('console:access');
    expect(state?.note).toBe('이 화면은 플랫폼 관리자이거나 관리자 권한을 받은 사람만 열 수 있습니다. 이 권한은 요청으로 받을 수 없으니 플랫폼 관리자에게 문의하세요.');
    expect(state?.requiredRole).toBeUndefined();
    expect(state?.statusHref).toBeNull();
    expect(state?.requestHref).toBeNull();
  });

  it('keeps a requestable permission on its request link without a role', () => {
    mount('analytics:view');
    expect(state?.note).toBeUndefined();
    expect(state?.statusHref).toContain('/permission-requests');
    expect(state?.requestHref).toContain('/permission-requests');
  });
});
