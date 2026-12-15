// @vitest-environment jsdom
import { lazy, Suspense } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyGlobal, groupId, menuPermission, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformLink, PlatformProvider, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { useQueryBarExtension } from '@ap/components';
import { manifests } from './index';
import HwTimePage from './HwTimePage';
vi.mock('./pages/analysis/AnalysisWorkspace', () => ({ AnalysisWorkspace: () => <p>linked analysis</p> }));
const registry = createRegistry({ permissions: [menuPermission('analytics:view')], 
  spaces: [{ id: spaceId('mars'), label: { ko: 'MARS', en: 'MARS' }, description: { ko: '분석', en: 'Analysis' }, homeMenuId: 'hw-time' }],
  groups: [{ id: groupId('hwTime'), label: { ko: 'HW Time', en: 'HW Time' }, icon: manifests[0].icon, space: spaceId('mars') }], menus: manifests });
const session = testSession(['analytics:view', 'platform:view']);
const adapter = testAdapter({ session: () => session });
function Route() {
  const { route } = usePlatform();
  const Page = route?.menu.component;
  return <Suspense>{Page && <Page params={{}} />}</Suspense>;
}
function setup(url: string, children = <Route />) {
  vi.stubGlobal('localStorage', memoryStorage());
  window.history.replaceState(null, '', url);
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{children}</PlatformProvider></I18nProvider>);
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('HW Time cross-menu return', () => {
  const hwTime = manifests[0]!;
  function Source() {
    const { resolveLink, pageParam, global } = usePlatform();
    const link = resolveLink('hw-time', { returnTo: true, global: { roomNames: ['ETCH'] } });
    return <>
      <p>{global.from} / {global.to} / {pageParam('view')}</p>
      {link.kind === 'link' && <PlatformLink href={link.href}>Open HW Time</PlatformLink>}
    </>;
  }
  const sourceGroup = groupId('overview');
  const source = testMenu({
    id: 'source', group: sourceGroup, path: '/source', label: { ko: '출발 화면', en: 'Source' },
    requiresScope: true, context: hwTime.context, pageKeys: ['view'], component: lazy(async () => ({ default: Source })),
  });
  const space = testSpace({ homeMenuId: 'source' });
  const registered = createRegistry({
    permissions: [menuPermission('analytics:view')],
    spaces: [space],
    groups: [
      { id: sourceGroup, label: source.label, icon: source.icon, space: space.id },
      { id: groupId('hwTime'), label: hwTime.label, icon: hwTime.icon, space: space.id },
    ],
    menus: [source, ...manifests],
  });

  it('HW Time returns to the explicit source with its original conditions', async () => {
    const conditions = '2026-09-24T00:00:00 / 2026-09-26T00:00:00 / details';
    const sourcePath = '/mars/source';
    vi.stubGlobal('localStorage', memoryStorage());
    window.history.replaceState(null, '', `${sourcePath}?v=1&scopeId=MEM&from=2026-09-24T00:00:00&to=2026-09-26T00:00:00&roomNames=PHOTO&view=details`);
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registered}><Route /></PlatformProvider></I18nProvider>);
    expect(await screen.findByText(conditions)).toBeTruthy();
    const original = new URL(window.location.href);
    const open = screen.getByRole('link', { name: 'Open HW Time' });
    expect.soft(new URL(open.getAttribute('href')!, original).searchParams.get('returnTo')).toBe(original.pathname + original.search);
    fireEvent.click(open);
    expect(await screen.findByText('linked analysis')).toBeTruthy();
    expect(new URLSearchParams(window.location.search).getAll('roomNames')).toEqual(['ETCH']);
    const back = await screen.findByRole('link', { name: '← 출발 화면으로 돌아가기' });
    expect(back.closest('[data-return-row]')).not.toBeNull();
    fireEvent.click(back);
    expect(await screen.findByText(conditions)).toBeTruthy();
    expect(window.location.pathname).toBe(sourcePath);
    expect(window.location.search).toBe(original.search);
  });

  it('HW Time ordinary arrival keeps its existing return behavior', async () => {
    const { container } = setup('/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO');
    expect(await screen.findByText('linked analysis')).toBeTruthy();
    expect(container.querySelector('[data-return-row]')).toBeNull();
    expect(new URLSearchParams(window.location.search).has('returnTo')).toBe(false);
  });
});
describe('HW Time obsolete keys and shell', () => {
  it.each(['overview', 'steps', 'compare', 'table', 'bogus'])('ignores obsolete view=%s and renders the same screen', async view => {
    setup(`/mars/hw-time?v=1&scopeId=MEM&view=${view}&minmax=bad&scroll=bad`, <HwTimePage params={{}} />);
    expect(await screen.findByText('linked analysis')).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
  });
  it('declares one navigation entry without a View key', () => {
    const main = manifests.find(menu => menu.id === 'hw-time')!;
    expect(main.navViews).toBeUndefined();
    expect(main.carrySet).toBeUndefined();
    expect(main.pageKeys).not.toContain('view');
  });
  it('gives query history the candidate page values and opts into the SDK drill steps (#2691, #2770)', async () => {
    vi.stubGlobal('localStorage', memoryStorage());
    window.history.replaceState(null, '', '/mars/hw-time?v=1&scopeId=MEM');
    function Summary() {
      const extension = useQueryBarExtension();
      const items = extension?.historyPageSummary?.(emptyGlobal, [['moduleType', 'TR'], ['verdict', 'under']]).map(item => `${item.label} ${item.value}`).join(' · ');
      return <p>{items === undefined ? 'missing formatter' : `${extension?.historyDrill ? 'drill · ' : ''}${items}`}</p>;
    }
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={{ contextBar: <Summary /> }}><HwTimePage params={{}} /></PlatformProvider></I18nProvider>);
    expect(await screen.findByText('drill · 판정 하한 미달')).toBeTruthy();
  });
});
