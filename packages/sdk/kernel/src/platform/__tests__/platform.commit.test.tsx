import { Activity, StrictMode, useLayoutEffect } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { groupId } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { createRegistry } from '../../registry/registry';
import { noContext, testAdapter, testMenu, testSession, testSpace } from '../../testing';
import { useSavedViewPlatform } from '../mergePlatform';
import { PaneScreenProvider, PlatformProvider, usePlatform } from '../platform';
import { useHostPlatformSelector, usePageParam, usePlatformSelector, useReadHostPlatform } from '../subscriptions';

const space = testSpace({ homeMenuId: 'commit' });
const group = groupId('commit');
const registry = createRegistry({
  spaces: [space],
  groups: [{ id: group, label: { ko: 'Commit', en: 'Commit' }, icon: House, space: space.id }],
  menus: [testMenu({ id: 'commit', group, path: '/commit', primary: true, permission: 'platform:view', context: noContext,
    pageKeys: ['page', 'tab'], features: { export: false, savedView: false, annotate: false, compare: false, board: true } })],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const denied = testSession([]);
const deniedAdapter = testAdapter({ session: () => denied });
beforeEach(() => { window.history.replaceState(null, '', '/mars/commit?v=1&page=2'); });
afterEach(cleanup);

it.each(['main', 'pane'] as const)('commits one address for every %s reader and for retained event getters', mode => {
  const seen: (string | null)[][] = [];
  let latest: ReturnType<typeof useReadHostPlatform> | undefined;
  let write: ReturnType<typeof usePlatform>['setPage'] | undefined;
  function Reads() {
    const whole = usePlatform();
    const savedView = useSavedViewPlatform();
    const page = usePageParam('page');
    const read = useReadHostPlatform();
    useLayoutEffect(() => {
      latest ??= read;
      write = whole.setPage;
      seen.push([whole.pageParam('page'), savedView.pageParam('page'), page, read().pageParam('page'), latest().pageParam('page')]);
    });
    return null;
  }
  const fixture = (page: string) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    {mode === 'main' ? <Reads /> : <PaneScreenProvider paneId="synthetic-pane"
      screen={{ menuId: 'commit', params: {}, query: '?v=1&page=' + page }} onChange={() => {}} onLeave={() => {}}><Reads /></PaneScreenProvider>}
  </PlatformProvider></I18nProvider>;
  const ui = render(fixture('2'));
  if (mode === 'main') act(() => write?.({ page: '3' }));
  else ui.rerender(fixture('3'));
  expect(seen).toContainEqual(['2', '2', '2', '2', '2']);
  expect(seen).toContainEqual(['3', '3', '3', '3', '3']);
  expect(seen.filter(values => new Set(values).size !== 1)).toEqual([]);
});

it('retires the outgoing writer before descendant layout cleanup on adapter replacement', () => {
  const cleanupAuthority: boolean[] = [];
  function Writer() {
    const authority = useHostPlatformSelector(platform => platform.isCurrentGeneration);
    const write = usePlatformSelector(platform => platform.setPage);
    useLayoutEffect(() => () => {
      cleanupAuthority.push(authority());
      write({ page: 'outgoing-cleanup' });
    }, [authority, write]);
    return null;
  }
  const fixture = (hostAdapter: typeof adapter) => <I18nProvider><PlatformProvider adapter={hostAdapter} registry={registry}><Writer /></PlatformProvider></I18nProvider>;
  const ui = render(fixture(adapter));
  ui.rerender(fixture(deniedAdapter));
  expect(cleanupAuthority).toEqual([false]);
  expect(new URLSearchParams(window.location.search).get('page')).toBe('2');
});

it('keeps the render grant and layout writer valid during StrictMode replay', () => {
  const seen: boolean[][] = [];
  function Writer() {
    const whole = usePlatform();
    const can = usePlatformSelector(platform => platform.can);
    const write = usePlatformSelector(platform => platform.setPage);
    useLayoutEffect(() => {
      seen.push([whole.can('platform:view'), can('platform:view')]);
      if (seen.length === 2) write({ page: 'replayed' });
    }, [whole, can, write]);
    return null;
  }
  render(<StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Writer /></PlatformProvider></I18nProvider></StrictMode>);
  expect(seen.slice(0, 2)).toEqual([[true, true], [true, true]]);
  expect(new URLSearchParams(window.location.search).get('page')).toBe('replayed');
});

it('keeps the grant and writer for the same owner on Activity reveal', async () => {
  const seen: boolean[][] = [];
  function Writer() {
    const whole = usePlatform();
    const can = usePlatformSelector(platform => platform.can);
    const write = usePlatformSelector(platform => platform.setPage);
    useLayoutEffect(() => {
      seen.push([whole.can('platform:view'), can('platform:view')]);
      if (seen.length === 2) write({ page: 'revealed' });
    }, [whole, can, write]);
    return null;
  }
  const fixture = (mode: 'visible' | 'hidden') => <Activity mode={mode}><I18nProvider>
    <PlatformProvider adapter={adapter} registry={registry}><Writer /></PlatformProvider>
  </I18nProvider></Activity>;
  const ui = render(fixture('visible'));
  await act(async () => { ui.rerender(fixture('hidden')); });
  ui.rerender(fixture('visible'));
  expect(seen.slice(0, 2)).toEqual([[true, true], [true, true]]);
  expect(new URLSearchParams(window.location.search).get('page')).toBe('revealed');
});
