import { useEffect, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { carrySetId, groupId, spaceId } from '@ap/contracts';
import { HostPrimaryAction, registerSessionDraft, takeSessionDraft, useHostSearch } from '@ap/feature-screens/global-screens/core';
import { setFeatureApi } from '../../feature-api';
import { FeatureScreenPage } from '../FeatureScreenPage';
import { featureQueryClient, resetFeatureSessionForTests } from '../session';
import { operatorRoute, routeHere, routeSearch } from '../operator-route';

const route = operatorRoute({ screenPath: '/vocs', screenFixed: { view: 'inbox' }, menuId: 'inbox', keys: { selected: 'focus', managedSystem: 'managedSystem' } });
const useSearch = routeSearch(route);
const useHere = routeHere(route);

const space = testSpace({ homeMenuId: 'inbox' });
const registry = createRegistry({
  carrySets: [{ id: carrySetId('features'), pageKeys: ['managedSystem', 'returnTo'] }],
  spaces: [space],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'inbox', group: groupId('overview'), primary: true, label: { ko: 'inbox', en: 'inbox' }, description: { ko: '', en: '' }, path: '/inbox', icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const,
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['focus', 'managedSystem', 'returnTo'], carrySet: carrySetId('features'),
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

const mounted = vi.fn();
/** Reads the seam's search from inside `FeatureBridge`, so it renders only where the bridge does. */
function Screen({ label }: { label: string }) {
  const search = useHostSearch();
  mounted(label);
  return <p>{label} {JSON.stringify(search)}</p>;
}
const page = (isValid: (key: string, value: string) => boolean, detail?: ReactNode) =>
  <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <FeatureScreenPage route={route} isValid={isValid} useSearch={useSearch} useHere={useHere} detail={detail}><Screen label="screen" /></FeatureScreenPage>
  </PlatformProvider></I18nProvider>;

/** A screen that draws its one primary action through the seam, as the seven operator screens do. */
function ActionScreen() {
  return <div data-testid="screen-body"><HostPrimaryAction><button type="button">생성</button></HostPrimaryAction></div>;
}
const actionPage = (withAdapter: typeof adapter) =>
  <I18nProvider><PlatformProvider adapter={withAdapter} registry={registry}>
    <FeatureScreenPage route={route} isValid={() => true} useSearch={useSearch} useHere={useHere}><ActionScreen /></FeatureScreenPage>
  </PlatformProvider></I18nProvider>;

beforeEach(() => { setFeatureApi({ basePath: '/api/features', onSessionLost: vi.fn() }); mounted.mockClear(); });
afterEach(() => { cleanup(); setFeatureApi(null); window.history.replaceState(null, '', '/'); });

describe('FeatureScreenPage', () => {
  it('draws RejectedPage for a refused value: nothing inside FeatureBridge mounts and the address is kept', async () => {
    window.history.replaceState(null, '', '/mars/inbox?v=1&focus=bad');
    const url = window.location.href;
    render(page(() => false, <Screen label="detail" />));
    expect(await screen.findByText('주소의 focus 값이 올바르지 않습니다')).toBeTruthy();
    expect(mounted).not.toHaveBeenCalled();
    expect(window.location.href).toBe(url);
  });

  it('draws the screen and the detail inside FeatureBridge for an accepted value', async () => {
    window.history.replaceState(null, '', '/inbox?v=1&focus=ok');
    render(page(() => true, <Screen label="detail" />));
    expect(await screen.findByText(/^screen/)).toBeTruthy();
    expect(screen.getByText(/^detail/)).toBeTruthy();
    expect(screen.queryByText('값 지우기')).toBeNull();
  });

  it('asks isValid with the feature key of the refused page key and its value', async () => {
    window.history.replaceState(null, '', '/inbox?v=1&focus=abc&managedSystem=ms1');
    const isValid = vi.fn((key: string) => key !== 'managedSystem');
    render(page(isValid));
    expect(await screen.findByText('주소의 managedSystem 값이 올바르지 않습니다')).toBeTruthy();
    expect(isValid).toHaveBeenCalledWith('selected', 'abc');
    expect(isValid).toHaveBeenCalledWith('managedSystem', 'ms1');
  });

  it('draws the body edge-to-edge', async () => {
    window.history.replaceState(null, '', '/inbox?v=1');
    const { container } = render(page(() => true));
    await screen.findByText(/^screen/);
    expect(container.querySelector('[data-platform-page-content]')?.getAttribute('data-body-inset')).toBe('none');
  });

  it('draws a screen primary action in the page head, once, and not in the screen body', async () => {
    window.history.replaceState(null, '', '/inbox?v=1');
    const { container } = render(actionPage(adapter));
    const button = await screen.findByRole('button', { name: '생성' });
    expect(container.querySelector('header [data-feature-primary-action]')?.contains(button)).toBe(true);
    expect(container.querySelector('[data-testid="screen-body"]')?.contains(button)).toBe(false);
    expect(screen.getAllByRole('button', { name: '생성' })).toHaveLength(1);
  });

  it('draws no head slot while the page shows a gate (a scope menu without a scope): the screen is not mounted either', async () => {
    window.history.replaceState(null, '', '/inbox?v=1');
    const scoped = createRegistry({
      carrySets: [{ id: carrySetId('features'), pageKeys: ['managedSystem', 'returnTo'] }],
      spaces: [space],
      groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [{ ...registry.menuById('inbox')!, requiresScope: true }],
    });
    const { container } = render(<I18nProvider><PlatformProvider adapter={adapter} registry={scoped}>
      <FeatureScreenPage route={route} isValid={() => true} useSearch={useSearch} useHere={useHere}><ActionScreen /></FeatureScreenPage>
    </PlatformProvider></I18nProvider>);
    await screen.findByText('Scope를 선택하세요');
    expect(container.querySelector('[data-feature-primary-action]')).toBeNull();
    expect(screen.queryByRole('button', { name: '생성' })).toBeNull();
  });
});

it('remounts once on role confirmation, restores the draft, and remounts once on the subsequent host revision', async () => {
  resetFeatureSessionForTests();
  featureQueryClient.clear();
  window.history.replaceState(null, '', '/inbox?v=1');
  const mount = vi.fn();
  let liveSession = session;
  const listeners = new Set<() => void>();
  const liveAdapter = testAdapter({
    session: () => liveSession,
    subscribe: (changed) => {
      listeners.add(changed);
      return () => { listeners.delete(changed); };
    },
  });
  function DraftScreen() {
    const [draft, setDraft] = useState('');
    useEffect(() => {
      mount();
      const saved = takeSessionDraft('role-test');
      if (typeof saved === 'string') setDraft(saved);
    }, []);
    useEffect(() => registerSessionDraft('role-test', () => draft || null), [draft]);
    return <input aria-label="Draft" value={draft} onChange={event => setDraft(event.target.value)} />;
  }
  const readRole = (role: string) => featureQueryClient.fetchQuery({
    queryKey: ['me'], meta: { sessionIdentity: true }, queryFn: async () => ({ actor: { role_level: role } }),
  });
  render(<I18nProvider><PlatformProvider adapter={liveAdapter} registry={registry}>
    <FeatureScreenPage route={route} isValid={() => true} useSearch={useSearch} useHere={useHere}><DraftScreen /></FeatureScreenPage>
  </PlatformProvider></I18nProvider>);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Draft' }), { target: { value: 'Typed draft' } });
  expect(mount).toHaveBeenCalledTimes(1);
  await act(async () => { await readRole('admin'); });
  await act(async () => { await readRole('developer'); });
  expect(mount).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('textbox', { name: 'Draft' })).toHaveProperty('value', 'Typed draft');
  await act(async () => { await readRole('developer'); });
  expect(mount).toHaveBeenCalledTimes(2);
  expect(takeSessionDraft('role-test')).toBeNull();

  act(() => {
    liveSession = testSession(['platform:view'], { user: { ...session.user, title: { ko: '개발자', en: 'Developer' } } });
    for (const listener of listeners) listener();
  });
  expect(mount).toHaveBeenCalledTimes(3);
  await act(async () => { await readRole('developer'); });
  expect(mount).toHaveBeenCalledTimes(3);
});
