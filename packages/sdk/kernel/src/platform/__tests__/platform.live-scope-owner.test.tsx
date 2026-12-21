import { act, cleanup, render } from '@testing-library/react';
import { House } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { contextCapabilities, groupId, spaceId, type MenuView } from '@ap/contracts';
import { I18nProvider } from '../../i18n';
import { LentPanel, registerLentPanel, type LentPanelProps } from '../../registry/LentPanel';
import { createRegistry } from '../../registry/registry';
import { SavedViewPreview } from '../../saved-view/SavedViewPreview';
import { noContext, testAdapter, testMenu, testSavedView, testScreen, testSession, testSpace } from '../../testing';
import { PaneScreenProvider, PlatformProvider, type PaneScreen } from '../platform';
import { useReadLiveScreenScope } from '../subscriptions';

const space = testSpace({ id: spaceId('mars'), homeMenuId: 'main-menu' });
const group = groupId('owner-group');
const LENT_SOURCE = 'live-scope-source/summary';
const context = contextCapabilities({ time: 'apply', selection: 'apply' });
const registry = createRegistry({
  spaces: [space],
  groups: [{ id: group, label: { ko: 'Owner', en: 'Owner' }, icon: House, space: space.id }],
  menus: [
    testMenu({
      id: 'main-menu', group, path: '/main-menu', primary: true, permission: 'platform:view',
      requiresScope: false, context: noContext, pageKeys: ['page'],
      features: { export: false, savedView: false, annotate: false, compare: false, board: true },
    }),
    testMenu({
      id: 'outer-pane', group, path: '/outer-pane', primary: false, permission: 'platform:view',
      requiresScope: true, context, pageKeys: ['page'],
      features: { export: false, savedView: false, annotate: false, compare: false, board: true },
    }),
    testMenu({
      id: 'inner-main', group, path: '/inner-main', primary: false, permission: 'platform:view',
      requiresScope: false, context: noContext, pageKeys: ['page'],
      features: { export: false, savedView: false, annotate: false, compare: false, board: true },
      lentPanels: [{
        source: LENT_SOURCE,
        context: {},
        page: { level: { kind: 'value', key: 'level' } },
      }],
    }),
    testMenu({
      id: 'preview-menu', group, path: '/preview-menu', primary: false, permission: 'platform:view',
      requiresScope: false, context: noContext, pageKeys: ['page'],
      features: { export: false, savedView: false, annotate: false, compare: false, board: true },
    }),
    testMenu({
      id: 'live-scope-source', group, path: '/live-scope-source', primary: false, permission: 'platform:view',
      requiresScope: false, context: noContext, pageKeys: ['level'], component: testScreen,
      panels: [{
        id: 'summary', title: { ko: '요약', en: 'Summary' }, queryInputs: { page: [{ key: 'level', required: true }] },
        displayInputs: {}, outputs: [], grain: 'dailyStat', endpoints: [],
      }],
    }),
  ],
});

const session = testSession(['platform:view'], {
  user: { id: 'u1' },
  scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 }],
});
const makeAdapter = () => testAdapter({
  session: () => session,
  async validateScope() { return { status: 'valid', grantedRooms: [] }; },
});

const PERIOD = 'from=2026-01-01T00:00:00&to=2026-01-02T00:00:00';
const PANE_SCREEN: PaneScreen = { menuId: 'outer-pane', params: {}, query: `?v=1&scopeId=MEM&${PERIOD}&page=1` };
const PREVIEW_VIEW = testSavedView({
  id: 'pv-live', name: 'PV', kind: 'menu-view', menuId: 'preview-menu', menuSchemaVersion: 1,
  context: {}, page: [], chartOptions: {}, layout: null,
}) as MenuView;

const flushMicrotasks = () => new Promise<void>(resolve => queueMicrotask(() => queueMicrotask(resolve)));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('useReadLiveScreenScope nearest-owner resolution (recheck 5 finding 2)', () => {
  it('reads an inner PlatformProvider instead of an outer PaneScreenProvider and throws after inner unmount', async () => {
    window.history.replaceState(null, '', '/mars/inner-main?v=1&page=1');
    const adapter = makeAdapter();
    let readInner!: ReturnType<typeof useReadLiveScreenScope>;
    function InnerProbe() {
      const read = useReadLiveScreenScope();
      useLayoutEffect(() => { readInner = read; }, [read]);
      return null;
    }
    const tree = (showInner: boolean) => (
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <PaneScreenProvider paneId="outer" screen={PANE_SCREEN} onChange={() => {}} onLeave={() => {}}>
            {showInner && (
              <PlatformProvider adapter={adapter} registry={registry}>
                <InnerProbe />
              </PlatformProvider>
            )}
          </PaneScreenProvider>
        </PlatformProvider>
      </I18nProvider>
    );
    const ui = render(tree(true));
    await act(async () => { await flushMicrotasks(); });
    expect(readInner().route?.menu.id).toBe('inner-main');
    expect(readInner().scope.scopeId).toBeNull();

    // Unmount the inner PlatformProvider while the outer PaneScreenProvider stays mounted.
    await act(async () => { ui.rerender(tree(false)); });
    expect(() => readInner()).toThrow('Platform screen is no longer mounted');
  });

  it('reads an inner SavedViewPreview inside an outer LentPanel and hands lent actions back to the nearest receiver', async () => {
    window.history.replaceState(null, '', `/mars/inner-main?v=1&scopeId=MEM&${PERIOD}&page=1`);
    const adapter = makeAdapter();
    let readLent!: ReturnType<typeof useReadLiveScreenScope>;
    let readPreview!: ReturnType<typeof useReadLiveScreenScope>;
    let readHeader!: ReturnType<typeof useReadLiveScreenScope>;

    function PreviewProbe() {
      const read = useReadLiveScreenScope();
      useLayoutEffect(() => { readPreview = read; }, [read]);
      return null;
    }
    function HeaderProbe() {
      const read = useReadLiveScreenScope();
      useLayoutEffect(() => { readHeader = read; }, [read]);
      return null;
    }
    registerLentPanel(LENT_SOURCE, ({ actions }: LentPanelProps) => {
      const read = useReadLiveScreenScope();
      useLayoutEffect(() => { readLent = read; }, [read]);
      return (
        <div>
          {actions}
          <SavedViewPreview view={PREVIEW_VIEW} href="/mars/preview-menu?v=1&page=1">
            <PreviewProbe />
          </SavedViewPreview>
        </div>
      );
    });

    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <LentPanel source={LENT_SOURCE} values={{ level: 'lvl-1' }} actions={<HeaderProbe />} />
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => { await flushMicrotasks(); });

    expect(readLent().route).toBeNull();
    expect(readLent().scope.status).toBe('none');
    expect(readPreview().route?.menu.id).toBe('preview-menu');
    expect(readHeader().route?.menu.id).toBe('inner-main');
    expect(readHeader().scope.scopeId).toBe('MEM');
  });
});
