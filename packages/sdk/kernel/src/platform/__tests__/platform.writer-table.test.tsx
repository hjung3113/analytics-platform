import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { createRegistry } from '../../registry/registry';
import { noContext, testAdapter, testMenu, testSession, testSpace } from '../../testing';
import { PlatformProvider, useHostPlatform, type HostPlatform } from '../platform';

const mars = testSpace({ id: spaceId('mars'), homeMenuId: 'menu-a' });
const beta = testSpace({ id: spaceId('beta'), homeMenuId: 'menu-c' });
const gA = groupId('group-a');
const gB = groupId('group-b');
const label = { ko: 'Synthetic', en: 'Synthetic' };
const registry = createRegistry({
  spaces: [mars, beta],
  groups: [
    { id: gA, label, icon: House, space: mars.id },
    { id: gB, label, icon: House, space: beta.id },
  ],
  menus: [
    testMenu({
      id: 'menu-a', group: gA, path: '/menu-a', primary: true, permission: 'platform:view',
      context: { ...noContext, time: 'apply', roomNames: 'apply' }, pageKeys: ['page'],
    }),
    testMenu({
      id: 'menu-b', group: gA, path: '/menu-b', primary: false, permission: 'platform:view',
      context: { ...noContext, time: 'apply', roomNames: 'apply' }, pageKeys: ['page'],
    }),
    testMenu({
      id: 'menu-c', group: gB, path: '/menu-c', primary: true, permission: 'platform:view',
      context: { ...noContext, time: 'apply', roomNames: 'apply' }, pageKeys: ['page'],
    }),
  ],
});

const session = testSession(['platform:view'], {
  scopes: [
    { id: 'scope-a', label: 'Scope A', grantedRooms: 1, totalRooms: 1 },
    { id: 'scope-b', label: 'Scope B', grantedRooms: 1, totalRooms: 1 },
  ],
});

type WriterName = 'navigate' | 'setPage' | 'setGlobal' | 'resetContext' | 'setDetailExpanded' | 'switchSpace';
type Scenario = 'menu-same-event' | 'scope-same-event' | 'after-leave-promise' | 'after-adapter-replace';

const PERIOD = 'from=2026-01-01T00:00:00&to=2026-01-02T00:00:00';
const START = `/mars/menu-a?v=1&scopeId=scope-a&${PERIOD}&page=1`;
const MENU_B = `/mars/menu-b?v=1&scopeId=scope-a&${PERIOD}`;
const MENU_TARGET = `/mars/menu-c?v=1&scopeId=scope-a&${PERIOD}`;
const currentPathAndSearch = () => window.location.pathname + window.location.search;

function invoke(host: Pick<HostPlatform, WriterName>, writer: WriterName): boolean | void {
  switch (writer) {
    case 'navigate': return host.navigate(MENU_TARGET);
    case 'setPage': host.setPage({ page: '9' }); return;
    case 'setGlobal': host.setGlobal({ roomNames: ['PHOTO'] }); return;
    case 'resetContext': host.resetContext(); return;
    case 'setDetailExpanded': host.setDetailExpanded(true); return;
    case 'switchSpace': host.switchSpace(beta.id); return;
  }
}

// Expected rows compare directly with origin/main:
// - (a), (b), (c) match origin/main identically.
// - (d) differs intentionally: origin/main had no generation check on these writers; this branch refuses writes from an earlier adapter.
const ENCODED_PERIOD = 'from=2026-01-01T00%3A00%3A00&to=2026-01-02T00%3A00%3A00';
const DEFAULT_PERIOD = 'from=2026-09-25T00%3A00%3A00&to=2026-09-26T00%3A00%3A00';
const EXPECTED: Record<Scenario, Record<WriterName, { url: string; moved?: boolean }>> = {
  'menu-same-event': {
    navigate: { url: MENU_TARGET, moved: true },
    setPage: { url: MENU_B },
    setGlobal: { url: MENU_B },
    resetContext: { url: MENU_B },
    setDetailExpanded: { url: MENU_B },
    switchSpace: { url: `/beta/menu-c?v=1&scopeId=scope-a&${ENCODED_PERIOD}` },
  },
  'scope-same-event': {
    navigate: { url: MENU_TARGET, moved: true },
    setPage: { url: `/mars/menu-a?v=1&scopeId=scope-b&${ENCODED_PERIOD}&page=9` },
    setGlobal: { url: `/mars/menu-a?v=1&scopeId=scope-b&${ENCODED_PERIOD}&roomNames=PHOTO&page=1` },
    resetContext: { url: `/mars/menu-a?v=1&scopeId=scope-b&${DEFAULT_PERIOD}&page=1` },
    setDetailExpanded: { url: `/mars/menu-a?v=1&scopeId=scope-b&${ENCODED_PERIOD}&page=1&expand=1` },
    switchSpace: { url: `/beta/menu-c?v=1&scopeId=scope-a&${ENCODED_PERIOD}` },
  },
  'after-leave-promise': {
    navigate: { url: MENU_TARGET, moved: true },
    setPage: { url: MENU_B },
    setGlobal: { url: MENU_B },
    resetContext: { url: MENU_B },
    setDetailExpanded: { url: MENU_B },
    switchSpace: { url: `/beta/menu-c?v=1&scopeId=scope-a&${ENCODED_PERIOD}` },
  },
  'after-adapter-replace': {
    navigate: { url: START, moved: false },
    setPage: { url: START },
    setGlobal: { url: START },
    resetContext: { url: START },
    setDetailExpanded: { url: START },
    switchSpace: { url: START },
  },
};

afterEach(cleanup);

describe('retained writer table across six writers', () => {
  const writers: WriterName[] = ['navigate', 'setPage', 'setGlobal', 'resetContext', 'setDetailExpanded', 'switchSpace'];
  const scenarios: Scenario[] = ['menu-same-event', 'scope-same-event', 'after-leave-promise', 'after-adapter-replace'];
  const cases = scenarios.flatMap(scenario => writers.map(writer => ({ scenario, writer })));

  it.each(cases)('$scenario / $writer', async ({ scenario, writer }) => {
    window.history.replaceState(null, '', START);
    const firstAdapter = testAdapter({ session: () => session });
    const secondAdapter = testAdapter({ session: () => session });
    let captured!: HostPlatform;
    function Probe() {
      captured = useHostPlatform();
      return null;
    }
    const ui = render(
      <I18nProvider>
        <PlatformProvider adapter={firstAdapter} registry={registry}><Probe /></PlatformProvider>
      </I18nProvider>,
    );
    const retained = {
      navigate: captured.navigate,
      setPage: captured.setPage,
      setGlobal: captured.setGlobal,
      resetContext: captured.resetContext,
      setDetailExpanded: captured.setDetailExpanded,
      switchSpace: captured.switchSpace,
    };

    let result: boolean | void = undefined;
    if (scenario === 'menu-same-event') {
      act(() => {
        retained.navigate(MENU_B);
        result = invoke(retained, writer);
      });
    } else if (scenario === 'scope-same-event') {
      act(() => {
        retained.setGlobal({ scopeId: 'scope-b' });
        result = invoke(retained, writer);
      });
    } else if (scenario === 'after-leave-promise') {
      act(() => {
        retained.navigate(MENU_B);
      });
      await act(async () => {
        await Promise.resolve();
        result = invoke(retained, writer);
      });
    } else {
      ui.rerender(
        <I18nProvider>
          <PlatformProvider adapter={secondAdapter} registry={registry}><Probe /></PlatformProvider>
        </I18nProvider>,
      );
      act(() => {
        result = invoke(retained, writer);
      });
    }

    const expected = EXPECTED[scenario][writer];
    expect(currentPathAndSearch()).toBe(expected.url);
    if (writer === 'navigate') expect(result).toBe(expected.moved);
  });
});
