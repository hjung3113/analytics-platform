import { memo, useEffect, useLayoutEffect, useState } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { createRegistry } from '../../registry/registry';
import { createFakeSavedViewStore, noContext, testAdapter, testMenu, testSession, testSpace } from '../../testing';
import { PaneScreenProvider, PlatformProvider, useHostPlatform, usePlatform } from '../platform';
import { usePlatformSelector, useReadHostPlatform } from '../subscriptions';

const space = testSpace({ homeMenuId: 'synthetic-menu' });
const group = groupId('synthetic-group');
const label = { ko: 'Synthetic', en: 'Synthetic' };
const registry = createRegistry({
  spaces: [space],
  groups: [{ id: group, label, icon: House, space: space.id }],
  menus: [testMenu({
    id: 'synthetic-menu', group, path: '/synthetic-menu',
    permission: 'platform:view', context: noContext, pageKeys: ['page'],
  })],
});
const initial = testSession(['platform:view'], { user: { id: 'synthetic-first' } });
afterEach(cleanup);

it.each([
  'address',
  'run',
  'permission',
] as const)('renders menu state and %s in the same commit', (change) => {
  let session = initial;
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => session,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const renders: string[] = [];
  const commits: string[] = [];
  function Menu() {
    const [draft, setDraft] = useState('closed');
    const platform = usePlatform();
    const host = useHostPlatform();
    const value = change === 'permission' ? (platform.canOpen('synthetic-menu') ? '2' : '3') : platform.pageParam('page');
    const pair = `${draft} ${value}`;
    renders.push(pair);
    useLayoutEffect(() => { commits.push(pair); });
    function open() {
      if (change === 'address') {
        platform.setPage({ page: '3' }, { onWritten() { setDraft('open'); } });
      } else if (change === 'run') {
        host.navigate('/mars/synthetic-menu?v=1&page=3', { run() { setDraft('open'); return true; } });
      } else {
        setDraft('open');
        session = testSession([], { user: { id: 'synthetic-next' } });
        listeners.forEach(listener => listener());
      }
    }
    return <button type="button" onClick={open}>{pair}</button>;
  }
  window.history.replaceState(null, '', '/mars/synthetic-menu?v=1&page=2');
  const ui = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Menu /></PlatformProvider></I18nProvider>);
  fireEvent.click(ui.getByRole('button', { name: 'closed 2' }));
  expect(ui.getByRole('button', { name: 'open 3' })).toBeDefined();
  expect({ renders: [...new Set(renders)], commits: [...new Set(commits)] })
    .toEqual({ renders: ['closed 2', 'open 3'], commits: ['closed 2', 'open 3'] });
});

it('reads the accepted address when a local update changes the selector', () => {
  const renders: string[] = [];
  const commits: string[] = [];
  function Menu() {
    const [open, setOpen] = useState(false);
    const page = usePlatformSelector(platform => open ? platform.pageParam('page') : 'summary');
    const write = usePlatformSelector(platform => platform.setPage);
    const read = useReadHostPlatform();
    const pair = `${open ? 'open' : 'closed'} ${page}`;
    renders.push(pair);
    useLayoutEffect(() => { commits.push(`${pair}/${read().pageParam('page')}`); });
    return <button type="button" onClick={() => { setOpen(true); write({ page: '3' }); }}>{pair}</button>;
  }
  window.history.replaceState(null, '', '/mars/synthetic-menu?v=1&page=2');
  const ui = render(<I18nProvider><PlatformProvider adapter={testAdapter()} registry={registry}><Menu /></PlatformProvider></I18nProvider>);
  act(() => ui.getByRole('button', { name: 'closed summary' }).click());
  expect([...new Set(renders)]).toEqual(['closed summary', 'open 3']);
  expect([...new Set(commits)]).toEqual(['closed summary/2', 'open 3/3']);
});

const scope = 'synthetic-scope';
it('pairs the Scope verdict with local state updated by the same response', async () => {
  let validate!: (value: Awaited<ReturnType<ReturnType<typeof testAdapter>['validateScope']>>) => void;
  const validated = new Promise<Awaited<ReturnType<ReturnType<typeof testAdapter>['validateScope']>>>(resolve => { validate = resolve; });
  const adapter = testAdapter({ session: () => initial, validateScope: () => validated });
  const renders: string[] = [];
  const commits: string[] = [];
  function Menu() {
    const [ready, setReady] = useState(false);
    const status = usePlatformSelector(p => p.scope.status);
    useEffect(() => { void validated.then(() => setReady(true)); }, []);
    const pair = `${ready ? 'ready' : 'waiting'} ${status}`;
    renders.push(pair);
    useLayoutEffect(() => { commits.push(pair); });
    return <span>{pair}</span>;
  }
  window.history.replaceState(null, '', `/mars/synthetic-menu?v=1&scopeId=${scope}`);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Menu /></PlatformProvider></I18nProvider>);
  await act(async () => validate({ status: 'valid', grantedRooms: [] }));
  expect([...new Set(renders)]).toEqual(['waiting validating', 'ready valid']);
  expect([...new Set(commits)]).toEqual(['waiting validating', 'ready valid']);
});

it.each(['Back', 'Forward', 'Undo'] as const)('pairs local state and the accepted %s entry', direction => {
  const historyRegistry = createRegistry({
    spaces: [space],
    groups: registry.groups,
    menus: [testMenu({
      id: 'synthetic-menu', group, path: '/synthetic-menu', permission: 'platform:view', context: noContext,
      pageKeys: ['page', 'picked'], repeatedPageKeys: ['picked'], contextResetKeys: ['picked'],
      panels: [{
        id: 'chart', title: label, grain: 'daily', queryInputs: {}, displayInputs: {}, endpoints: [],
        outputs: [{ key: 'picked', action: 'brush', selection: { dimension: 'equipment', shape: 'set' } }],
      }],
    })],
  });
  const renders: string[] = [];
  const start = '/mars/synthetic-menu?v=1&page=2';
  const back = '/mars/synthetic-menu?v=1&page=1';
  const forward = '/mars/synthetic-menu?v=1&page=3';
  const stamp = (apIdx: number) => ({ apIdx, apSeg: 'synthetic-segment' });
  const adapter = testAdapter({ session: () => initial });
  let write!: ReturnType<typeof usePlatform>['setPage'];
  function Menu() {
    const [open, setOpen] = useState(false);
    const page = usePlatformSelector(p => p.pageParam(direction === 'Undo' ? 'picked' : 'page'));
    const setPage = usePlatformSelector(p => p.setPage);
    useLayoutEffect(() => { write = setPage; }, [setPage]);
    useEffect(() => {
      const arrived = () => setOpen(true);
      window.addEventListener('popstate', arrived);
      return () => window.removeEventListener('popstate', arrived);
    }, []);
    renders.push(`${open ? 'open' : 'closed'} ${page}`);
    return null;
  }
  window.history.replaceState(stamp(2), '', start);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={historyRegistry}><Menu /></PlatformProvider></I18nProvider>);
  if (direction === 'Undo') {
    act(() => write({ picked: 'synthetic-equipment' }));
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => {});
    try {
      fireEvent(document.body, new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true }));
      expect(go).toHaveBeenCalledWith(-1);
    } finally {
      go.mockRestore();
    }
  }
  act(() => {
    window.history.replaceState(stamp(direction === 'Back' ? 1 : direction === 'Forward' ? 3 : 2), '',
      direction === 'Back' ? back : direction === 'Forward' ? forward : start);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  });
  expect([...new Set(renders)]).toEqual(direction === 'Undo' ? ['closed null', 'closed synthetic-equipment', 'open null']
    : ['closed 2', direction === 'Back' ? 'open 1' : 'open 3']);
});

it('keeps the controlled pane settled on a main address change', () => {
  const renders: ReturnType<typeof usePlatform>[] = [];
  const adapter = testAdapter({ session: () => initial });
  const PaneMenu = memo(function PaneMenu() {
    const platform = usePlatform();
    renders.push(platform);
    return <span>{platform.pageParam('page')}</span>;
  });
  function MainMenu() {
    const setPage = usePlatformSelector(p => p.setPage);
    return <button type="button" onClick={() => setPage({ page: '3' })}>Main page 3</button>;
  }
  window.history.replaceState(null, '', '/mars/synthetic-menu?v=1&page=2');
  const ui = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <MainMenu />
    <PaneScreenProvider paneId="synthetic-pane" screen={{ menuId: 'synthetic-menu', params: {}, query: '?v=1&page=5' }}
      onChange={() => {}} onLeave={() => {}}>
      <PaneMenu />
    </PaneScreenProvider>
  </PlatformProvider></I18nProvider>);
  const count = renders.length;
  fireEvent.click(ui.getByRole('button', { name: 'Main page 3' }));
  expect(window.location.search).toContain('page=3');
  expect(renders).toHaveLength(count);
  expect(ui.getByText('5')).toBeDefined();
});

it('closes a waiting arrival when an explicit address is accepted and left in the same event', () => {
  const adapter = testAdapter({
    session: () => initial,
    validateScope: () => new Promise(() => {}),
  });
  const chosen = createRegistry({
    spaces: [space], groups: registry.groups,
    menus: [testMenu({
      id: 'synthetic-menu', group, path: '/synthetic-menu', permission: 'platform:view',
      context: { ...noContext, time: 'apply' }, pageKeys: ['page'], savedViews: 'screen',
      features: { export: false, savedView: true, annotate: false, compare: false, board: false },
      query: { mode: 'apply', autoApplyDefault: true },
    })],
  });
  const start = '/mars/synthetic-menu?v=1&scopeId=synthetic-scope';
  window.history.replaceState(null, '', start);
  function Menu() {
    const { navigate, queryPolicy } = useHostPlatform();
    return <button type="button" onClick={() => {
      navigate(start + '&page=3');
      navigate(start);
    }}>{queryPolicy.autoApplyingDefault ? 'Waiting' : 'Closed'}</button>;
  }
  const ui = render(<I18nProvider><PlatformProvider adapter={adapter} registry={chosen} savedViews={createFakeSavedViewStore()}><Menu /></PlatformProvider></I18nProvider>);
  fireEvent.click(ui.getByRole('button', { name: 'Waiting' }));
  expect(ui.getByRole('button', { name: 'Closed' })).toBeDefined();
});
