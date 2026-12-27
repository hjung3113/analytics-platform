import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { preloadWorkspaceEngines } from '@ap/components';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { useHostPlatform, useMainTab, type PaneScreen } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, settleQueries } from '@ap/kernel/testing';
import { AppShell, GlobalContextBar, RouteOutlet } from '@ap/shell';
import { createAssembly, type Assembly } from '#platform-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

// A saved tab layout of the real menus (#4523): once both screens have settled, the tab opened from it does not read as changed.
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 10_000 });

const HW_QUERY = '?view=overview&v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=table';
const SIDES: Record<string, PaneScreen> = {
  'HW Time at its first step': { menuId: 'hw-time', params: {}, query: '?view=overview&v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO' },
  'another menu': { menuId: 'configuration', params: {}, query: '?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&trendItem=cfg-000000' },
};

let tabs: ReturnType<typeof useMainTab>;
let host: ReturnType<typeof useHostPlatform>;
function Tabs() { tabs = useMainTab(); host = useHostPlatform(); return null; }
const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await settleQueries();
    await act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => { setTimeout(resolve, 20); }); });
  }
};
const click = async (element: HTMLElement) => { fireEvent.click(element); await settle(); };
const trigger = () => screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ });
const panel = () => within(screen.getByRole('dialog', { name: '탭 배치 저장 및 열기' }));
const marks = () => [...document.querySelectorAll('[data-tab-layout]')].map(mark => mark.getAttribute('data-tab-layout'));
/** The screens of the layout saved last. */
const stored = (user: string) => (JSON.parse(localStorage.getItem(`platform:board:v2:${user}`)!) as { sheets: { panes: { screen: PaneScreen | null }[] }[] }).sheets.at(-1)!.panes.map(pane => pane.screen?.menuId);

beforeAll(async () => { await Promise.all(preloadWorkspaceEngines()); }, 30_000);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('innerWidth', 1440);
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.scrollTo ??= vi.fn() as never;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('HW Time beside another screen: saved, closed and opened from the list, the tab is as it was saved', async () => {
  const { adapter } = await createAssembly({ registry }) as Assembly;
  window.history.replaceState(null, '', `/mars/hw-time${HW_QUERY}`);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} equipmentAxes={EQUIPMENT_AXES} savedViews={createFakeSavedViewStore([])} mainTabs slots={{ contextBar: <GlobalContextBar /> }}>
    <AppShell><RouteOutlet /><Tabs /></AppShell>
  </PlatformProvider></I18nProvider>);
  await settle();
  // Another tab, to close the one with the layout from.
  await act(async () => { host.setPaletteOpen(true); });
  await click((await screen.findAllByRole('option', { name: /생산성 개요/ }))[0]!);
  const cards = () => within(screen.getByRole('tablist', { name: '열린 탭' })).getAllByRole('tab');
  await waitFor(() => { expect(cards()).toHaveLength(2); });
  await click(cards()[0]!);

  for (const [name, side] of Object.entries(SIDES)) {
    act(() => { tabs.setSide(side); });
    await settle();
    await click(trigger());
    const another = panel().queryByRole('button', { name: '새 배치로 저장' });
    if (another) await click(another);
    await click(panel().getByRole('button', { name: '배치 저장' }));
    expect(marks(), name).toEqual(['saved']);
    expect(stored(adapter.session().user.id), name).toEqual(['hw-time', side.menuId]);

    await click(cards().find(card => card.getAttribute('aria-selected') === 'true')!.parentElement!.querySelector<HTMLElement>('[data-tab-close]')!);
    await waitFor(() => { expect([screen.queryByRole('tablist', { name: '열린 탭' }), tabs.side]).toEqual([null, null]); });
    await click(trigger());
    await click(panel().getAllByRole('button', { name: /새 탭에서 열기$/ }).at(-1)!);
    await waitFor(() => { expect(tabs.side?.menuId).toBe(side.menuId); });
    await settle();
    expect(marks(), name).toEqual(['saved']);
  }
});
