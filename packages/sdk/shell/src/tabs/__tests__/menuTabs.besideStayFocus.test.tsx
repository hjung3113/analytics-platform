import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { StrictMode, useState, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { AnalysisChartFrame, AnalysisSelectionChipZone, PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { resetLiveTabsForTests } from '../liveTabsSession';

await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

const output = { panelId: 'trend', key: 'days' };
const ADDRESS = '/mars/a?v=1&from=2026-09-20T00%3A00%3A00&to=2026-09-30T00%3A00%3A00&days=09-24%2F09-25';

let hideChartControls = () => {};

function Page({ name }: { name: string }) {
  const [note, setNote] = useState('');
  const [showChart, setShowChart] = useState(true);
  useUnsavedGuard(note !== '');
  if (name === 'a') hideChartControls = () => setShowChart(false);
  return <PlatformPage>
    <input aria-label={`${name} note`} value={note} onChange={event => { setNote(event.target.value); }} />
    {name === 'a' && <>
      <AnalysisSelectionChipZone />
      {showChart && <AnalysisChartFrame
        chartId="c" title="C" unit="s" xType="category" nextAnalysis
        analysisSelectionOutput={output}
        series={[{ id: 's', name: 'S', color: 'chart-blue', kind: 'bar', points: [['09-24', 1], ['09-25', 2]] }]}
      />}
    </>}
  </PlatformPage>;
}

const menu = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'),
  label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House,
  component: (() => <Page name={id} />) as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false,
  context: contextCapabilities({ time: 'apply' }), pageType: 'analysis' as const, query: { mode: 'live' as const },
  features: { export: false, savedView: false, annotate: false, compare: false, board: true },
  pageKeys: [output.key], contextResetKeys: [output.key], ...extra,
});

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [
    menu('a', {
      primary: true,
      panels: [{
        id: output.panelId, title: { ko: '추세', en: 'Trend' }, queryInputs: {}, displayInputs: {}, grain: 'day', endpoints: [],
        outputs: [{ key: output.key, action: 'select' as const, selection: { shape: 'range' as const, dimension: 'date' } }],
      }],
    }),
    menu('b'),
    menu('c'),
  ],
});

const session = testSession(['platform:view']);
const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 20); }); });

async function startWithDirtySide() {
  window.history.replaceState(null, '', ADDRESS);
  render(<StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider></StrictMode>);
  const user = userEvent.setup();
  const besideButton = await screen.findByRole('button', { name: '옆에 열기' });
  await user.click(besideButton);
  await user.click(await screen.findByRole('menuitem', { name: '메뉴 b' }));
  const sideInput = await screen.findByRole('textbox', { name: 'b note' });
  await user.type(sideInput, 'keep me');
  await settle();
  return { user, besideButton, sideInput };
}

beforeEach(() => {
  hideChartControls = () => {};
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('innerWidth', 1440);
});

afterEach(() => {
  cleanup();
  resetLiveTabsForTests();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('stay focus after cancelling a move from a menu (#5011)', () => {
  it.each(['머무르기', 'Escape'] as const)('chart «옆에 열기» menu: %s keeps side input and URL and returns focus to the button', async action => {
    const { user, besideButton, sideInput } = await startWithDirtySide();
    const beforeUrl = window.location.href;
    await user.click(besideButton);
    await user.click(await screen.findByRole('menuitem', { name: '메뉴 c' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: '머무르기' })).toHaveFocus();
    if (action === '머무르기') await user.click(within(dialog).getByRole('button', { name: '머무르기' }));
    else await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(sideInput).toHaveValue('keep me');
    expect(window.location.href).toBe(beforeUrl);
    expect(besideButton).toHaveFocus();
  });

  it.each(['머무르기', 'Escape'] as const)('selection chip «⋯» submenu: %s keeps side input and URL and returns focus to the chip button', async action => {
    const { user, sideInput } = await startWithDirtySide();
    const beforeUrl = window.location.href;
    const chipButton = screen.getByRole('button', { name: 'date 09-24 – 09-25 동작' });
    await user.click(chipButton);
    const subTrigger = await screen.findByRole('menuitem', { name: '옆에 열기' });
    act(() => { subTrigger.focus(); });
    await user.keyboard('{ArrowRight}');
    const targetItem = await screen.findByRole('menuitem', { name: '메뉴 c' });
    act(() => { targetItem.focus(); });
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: '머무르기' })).toHaveFocus();
    if (action === '머무르기') await user.click(within(dialog).getByRole('button', { name: '머무르기' }));
    else await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(sideInput).toHaveValue('keep me');
    expect(window.location.href).toBe(beforeUrl);
    expect(chipButton).toHaveFocus();
  });

  it('falls back to main when the menu button is gone before «머무르기»', async () => {
    const { user, besideButton } = await startWithDirtySide();
    await user.click(besideButton);
    await user.click(await screen.findByRole('menuitem', { name: '메뉴 c' }));
    const dialog = await screen.findByRole('alertdialog');
    act(() => { hideChartControls(); });
    await user.click(within(dialog).getByRole('button', { name: '머무르기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('falls back to main when the menu button is disabled before «머무르기»', async () => {
    const { user, besideButton } = await startWithDirtySide();
    await user.click(besideButton);
    await user.click(await screen.findByRole('menuitem', { name: '메뉴 c' }));
    const dialog = await screen.findByRole('alertdialog');
    act(() => { (besideButton as HTMLButtonElement).disabled = true; });
    await user.click(within(dialog).getByRole('button', { name: '머무르기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('confirmed leave moves the side screen and leaves focus on the side screen as before', async () => {
    const { user, besideButton } = await startWithDirtySide();
    await user.click(besideButton);
    await user.click(await screen.findByRole('menuitem', { name: '메뉴 c' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '변경 버리고 이동' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await screen.findByRole('textbox', { name: 'c note' });
    await settle();
    expect(document.activeElement).toBe(document.querySelector('[data-side-screen]'));
  });
});
