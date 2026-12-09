import { cleanup, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, type AccessRequestSlot, type AccessRequestState } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, spaceId, type PermissionRequestTarget, type ScopeCheck } from '@ap/contracts';
import { AccessRequestEntry } from '../AccessRequestEntry';

// The direct-grant link (#3764, owner decision): the app passes `grantHref` only to an admin who may grant the target to
// themself; the entry draws it beside the request. Without it every place renders exactly as before.
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: true, context: { ...noContext, roomNames: 'reference' }, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const target: PermissionRequestTarget = { kind: 'site', site: 'SITE-B' };
const GRANT = '/operations/permission-grants?v=1&grantCapability=scope.read&grantSite=SITE-B';
const slotFor = (state: AccessRequestState): AccessRequestSlot => ({ Pending: ({ children }) => <>{children(state)}</>, Dialog: () => null });

function renderEntry(state: AccessRequestState, kind: 'dialog' | 'link' = 'dialog') {
  const session = testSession(['platform:view']);
  return render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session, validateScope: async (): Promise<ScopeCheck> => ({ status: 'forbidden', grantedRooms: [] }) })} registry={registry}>
    <AccessRequestEntry kind={kind} slot={slotFor(state)} target={target}>
      {(_shown, action) => <div data-testid="card">{action}</div>}
    </AccessRequestEntry>
  </PlatformProvider></I18nProvider>);
}
const card = () => screen.getByTestId('card');

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const STATES: [string, AccessRequestState, 'dialog' | 'link'][] = [
  ['request', { pending: false, statusHref: null }, 'dialog'],
  ['form link', { pending: false, statusHref: null, requestHref: '/permission-requests?v=1&capability=x' }, 'link'],
  ['pending', { pending: true, statusHref: '/permission-requests?id=req-1' }, 'dialog'],
  ['checking', { pending: null, statusHref: null, read: 'checking' }, 'dialog'],
  ['error', { pending: null, statusHref: null, read: 'error', retry: vi.fn() }, 'dialog'],
];

describe('AccessRequestEntry grantHref (direct-grant link, #3764)', () => {
  it.each(STATES)('without grantHref the %s state renders what it rendered before the option', (_name, state, kind) => {
    renderEntry(state, kind);
    expect(within(card()).queryByRole('link', { name: '운영 콘솔에서 직접 부여' })).toBeNull();
    expect(card().innerHTML).toMatchSnapshot();
  });

  it.each(STATES)('with grantHref the %s state keeps its controls and adds the console link', (_name, state, kind) => {
    renderEntry(state, kind);
    const before = card().innerHTML;
    cleanup();
    renderEntry({ ...state, grantHref: GRANT }, kind);
    const link = within(card()).getByRole('link', { name: '운영 콘솔에서 직접 부여' });
    expect(link).toHaveAttribute('href', GRANT);
    link.remove();
    expect(card().innerHTML).toBe(before);
  });
});
