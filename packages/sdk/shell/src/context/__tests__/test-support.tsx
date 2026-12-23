import { useEffect, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId, type ScopeOption } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, type AccessRequestSlot } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PanelWorkspace, PlatformPage } from '@ap/components';
import { GlobalContextBar } from '../GlobalContextBar';

export const WORKSPACE_DELAY_MS = 180;
const RETURN_URL = '/hw-time?v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&lineNames=L2&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0105';
const EQUIPMENT_FACTS = {
  version: '1',
  items: [
    { equipmentId: 'PHOTO0103', room: 'PHOTO', axes: { lineNames: ['L2'], prcGroups: ['P1'], maker: ['A'] } },
    { equipmentId: 'PHOTO0105', room: 'PHOTO', axes: { lineNames: ['L2'], prcGroups: ['P1'], maker: ['A'] } },
    { equipmentId: 'ETCH0201', room: 'ETCH', axes: { lineNames: ['L1'], prcGroups: ['P2'], maker: ['B'] } },
  ],
};

export function Workspace() {
  return <PanelWorkspace persistKey="hw-time" initialPreset="default" label={{ ko: '작업 영역', en: 'Workspace' }} initialMode="fit"
    presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['chart'] } }]}
    panels={[{ id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>chart</p> }]} />;
}

export function DelayedWorkspacePage({ delayMs }: { delayMs: number }) {
  const [ready, setReady] = useState(delayMs === 0);
  useEffect(() => {
    if (delayMs === 0) return;
    const timer = setTimeout(() => setReady(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);
  return <PlatformPage layout="fill">{ready ? <Workspace /> : <div role="status">loading</div>}</PlatformPage>;
}

export function mountHwTime(page: ReactNode, { defaultExpanded = false, accessRequest, scopes, tools = false, scopeCheck, storedFold = true, period = true, otherMenu = false }: { otherMenu?: boolean; scopeCheck?: Promise<void>; storedFold?: boolean; period?: boolean; defaultExpanded?: boolean; accessRequest?: AccessRequestSlot; scopes?: readonly ScopeOption[]; tools?: boolean } = {}) {
  type Menus = Parameters<typeof createRegistry>[0]['menus'];
  const menus = (menu: Menus[number]): Menus => otherMenu
    ? [menu, { ...menu, id: 'other', primary: false, path: '/other', features: { ...menu.features, savedView: false }, savedViewSupport: undefined }]
    : [menu];
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'hw-time' })],
    groups: [{ id: groupId('hwTime'), space: spaceId('mars'), label: { ko: '동작시간분석', en: 'HW Time' }, icon: House }],
    menus: menus({
      id: 'hw-time', primary: true, path: '/hw-time', group: groupId('hwTime'),
      label: { ko: 'HW Time', en: 'HW Time' }, description: { ko: '', en: '' },
      icon: House, permission: 'platform:view', requiresScope: true, pageType: 'analysis',
      context: { ...noContext, time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply' },
      conditionPresets: [
        { id: 'eqp', label: { ko: '설비 기준', en: 'By equipment' }, axes: ['maker'] },
        { id: 'all', label: { ko: '전체', en: 'All' }, axes: ['maker'] },
      ],
      conditionPreset: { key: 'view', default: 'eqp' },
      query: { mode: 'apply', autoApplyDefault: !defaultExpanded, applyPeriodOnLegacyEntry: !defaultExpanded, required: { anyContext: ['roomNames', 'line', 'prcGroup', 'condition', 'selection'] } },
      pageKeys: ['view'],
      features: { export: false, savedView: tools, annotate: false, compare: false },
      ...(tools && { savedViewSupport: { menuId: 'hw-time', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['view'] } }),
    }),
  });
  if (defaultExpanded) {
    const url = new URL(RETURN_URL, window.location.origin);
    url.searchParams.delete('from');
    url.searchParams.delete('to');
    window.history.replaceState(null, '', url);
  } else {
    window.history.replaceState(null, '', period ? RETURN_URL : RETURN_URL.replace(/&from=[^&]*&to=[^&]*/, ''));
    if (storedFold) localStorage.setItem('platform:query-bar-collapsed:v1:u1:hw-time', 'true');
  }
  const session = accessRequest
    ? { ...testSession(['platform:view'], { scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 2, totalRooms: 3 }] }), requestableScopes: [] }
    : testSession(['platform:view'], scopes ? { scopes } : undefined);
  const adapter = testAdapter({
    session: () => session,
    validateScope: async () => { await scopeCheck; return { status: 'valid', grantedRooms: ['PHOTO', 'ETCH'] }; },
    listEquipmentFacts: async () => EQUIPMENT_FACTS,
  });
  const savedViews = tools ? createFakeSavedViewStore() : undefined;
  const queryHistory = tools ? { list: async () => [], record: async () => {}, remove: async () => {}, clear: async () => {} } : undefined;
  const tree = (body: ReactNode, withHistory = true) => (
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter} savedViews={savedViews} queryHistory={withHistory ? queryHistory : undefined}
        equipmentAxes={[{ id: 'maker', label: { ko: '제조사', en: 'Maker' }, membershipHistory: false }]}
        slots={{ contextBar: <GlobalContextBar />, ...(accessRequest && { accessRequest }) }}>
        {body}
      </PlatformProvider>
    </I18nProvider>
  );
  const view = render(tree(page));
  return { setPage: (body: ReactNode) => view.rerender(tree(body)), withdrawHistory: () => view.rerender(tree(page, false)) };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class implements ResizeObserver {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const size = { inlineSize: 1200, blockSize: 600 };
      this.callback([{
        target, contentRect: new DOMRect(0, 0, 1200, 600),
        borderBoxSize: [size], contentBoxSize: [size], devicePixelContentBoxSize: [size],
      }], this);
    }
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(360);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1100);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

export async function openEditor() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' })); });
  // Radix installs the document pointer listener on the next tick after mounting.
  await advance(0);
}

export async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

export function pointerDown(target: Element) {
  fireEvent(target, new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
}
