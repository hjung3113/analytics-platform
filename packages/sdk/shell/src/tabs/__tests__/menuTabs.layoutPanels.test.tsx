import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { StrictMode, useLayoutEffect, useState, type ComponentType } from 'react';
import { describe, expect, it } from 'vitest';
import { contextCapabilities, groupId, spaceId, type SavedViewSupport } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewSupport, useTabWork } from '@ap/kernel';
import { useHostPlatform, useMainTab } from '@ap/kernel/host';
import { createFakeSavedViewStore, testAdapter, testSavedView, testSpace } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { eachTabsApp, session, settle } from './test-support';

/** What «탭 배치» says it does not store of the shown tab (#4523): panels made or changed in either screen, and conditions not applied yet. */
eachTabsApp();

const SUPPORT: SavedViewSupport = { menuId: 'views', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: ['part'] };
const VIEW = testSavedView({ id: 'v1', name: '아침 뷰', kind: 'menu-view', menuId: 'views', menuSchemaVersion: 1, page: [['part', 'x']], chartOptions: {}, layout: null });
/** «저장된 뷰» is there only where the screen says what a view of it holds. */
function Support() { useSavedViewSupport(SUPPORT); return null; }
/** A screen that keeps its panels with its tab, as `useWorkspacePanels` does. */
function Page({ name }: { name: string }) {
  const work = useTabWork<boolean>();
  const platform = useHostPlatform();
  useLayoutEffect(() => { if (platform.paneId !== null) sideHost = platform; });
  const [made, make] = useState(work?.left ?? false);
  useLayoutEffect(() => { work?.keep(made, made); });
  return <PlatformPage>{name === 'views' && <Support />}<button type="button" onClick={() => { make(!made); }}>{`${name} 패널`}</button></PlatformPage>;
}
const entry = (id: string, savedView: boolean) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House, primary: id === 'views',
  component: (() => <Page name={id} />) as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'management' as const, query: { mode: 'apply' as const },
  features: { export: false, savedView, annotate: false, compare: false, board: true }, pageKeys: ['part'], ...(savedView && { savedViews: 'screen' as const }),
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'views' })], groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry('views', true), entry('plain', false), entry('bare', true)],
});
let host: ReturnType<typeof useHostPlatform>;
let main: ReturnType<typeof useMainTab>;
let sideHost: ReturnType<typeof useHostPlatform> | null;
function Probe() { host = useHostPlatform(); main = useMainTab(); return null; }

const MADE = '에서 만들거나 바꾼 패널은 배치에 저장되지 않고, 새로고침하면 사라집니다. ';
const BY_VIEW = `첫 화면${MADE}«저장된 뷰»에서 메뉴 뷰로 저장하세요.`;
const NO_VIEWS = `첫 화면${MADE}이 메뉴에서는 뷰를 저장할 수 없습니다.`;
const SIDE = `옆 화면${MADE}옆 화면에서는 뷰를 저장할 수 없습니다.`;
const UNAPPLIED = '첫 화면에서 아직 적용하지 않은 조건은 배치에 저장되지 않습니다.';
const UNAPPLIED_SIDE = '옆 화면에서 아직 적용하지 않은 조건은 배치에 저장되지 않습니다.';
const VIEW_OPEN = '첫 화면에 열어 둔 저장된 뷰는 배치에 함께 저장되지 않습니다. 배치를 열면 뷰 없이 조회 조건만 적용됩니다.';

/** The same words where the tab shows one screen. */
const alone = (line: string) => line.replace(/^첫 화면/, '이 화면');

const panel = () => screen.getByRole('dialog', { name: '탭 배치 저장 및 열기' });
const lines = () => [...panel().querySelectorAll('[data-not-stored]')].map(line => line.textContent);
const make = async (id: string, side = false) => {
  const place = document.querySelector<HTMLElement>(side ? '[data-side-screen]' : '#platform-main')!;
  fireEvent.click(within(place).getByRole('button', { name: `${id} 패널`, hidden: true }));
  await settle();
};
async function mount(id: string, side: string | null, views = true) {
  window.history.replaceState(null, '', `/mars/${id}?v=1`);
  render(<StrictMode><I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs slots={{ contextBar: <GlobalContextBar /> }} {...(views && { savedViews: createFakeSavedViewStore([VIEW]) })}><Probe /><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider></StrictMode>);
  await screen.findByRole('button', { name: `${id} 패널` });
  if (side) { await act(async () => { main.setSide({ menuId: side, params: {}, query: '?v=1' }); }); await settle(); }
}
const openPanel = async () => { fireEvent.click(screen.getByRole('button', { name: /^탭 배치 저장 및 열기/ })); await waitFor(() => { expect(panel()).toBeTruthy(); }); await settle(); };

describe('panels that a layout does not store', () => {
  it.each([
    { name: 'nothing made', id: 'views', side: 'plain', made: [], says: [] },
    { name: 'the first screen, with saved views', id: 'views', side: 'plain', made: ['main'], says: [BY_VIEW] },
    { name: 'the first screen, without saved views', id: 'plain', side: null, made: ['main'], says: [alone(NO_VIEWS)] },
    { name: 'the first screen, of a menu with saved views but without their control', id: 'bare', side: null, made: ['main'], says: [alone(NO_VIEWS)] },
    { name: 'the side screen, whatever its menu has', id: 'plain', side: 'views', made: ['side'], says: [SIDE] },
    { name: 'both', id: 'views', side: 'plain', made: ['main', 'side'], says: [BY_VIEW, SIDE] },
  ])('$name', async ({ id, side, made, says }) => {
    await mount(id, side);
    if (made.includes('main')) await make(id);
    if (made.includes('side')) await make(side!, true);
    await openPanel();
    expect(lines()).toEqual(says);
    for (const line of says) expect(within(panel()).getByRole('button', { name: '배치 저장' })).toHaveAccessibleDescription(expect.stringContaining(line));
  });

  it('a host without a store for views cannot save one either', async () => {
    await mount('views', null, false);
    await make('views');
    await openPanel();
    expect(lines()).toEqual([alone(NO_VIEWS)]);
  });

  it('follows the screen while it is open, and is tied to a save over and to a save as new', async () => {
    await mount('views', null);
    await openPanel();
    fireEvent.click(within(panel()).getByRole('button', { name: '배치 저장' }));
    await settle();
    await act(async () => { host.setPage({ part: 'x' }); });
    await settle();
    await openPanel();
    expect(lines()).toEqual([]);
    await make('views');
    expect(lines()).toEqual([alone(BY_VIEW)]);
    for (const name of ['배치 저장', '새 배치로 저장']) expect(within(panel()).getByRole('button', { name })).toHaveAccessibleDescription(expect.stringContaining(alone(BY_VIEW)));
    await make('views');
    expect(lines()).toEqual([]);
  });
});

it('says that an open view is not saved with the layout, only while it is open and beside what else is left out', async () => {
  await mount('views', null);
  await settle();
  await openPanel();
  expect(lines()).toEqual([]);
  fireEvent.click(await screen.findByRole('button', { name: /^저장된 뷰:/, hidden: true }));
  fireEvent.click(await screen.findByRole('button', { name: /^아침 뷰(?! 동작)/ }));
  await waitFor(() => { expect(screen.getByRole('button', { name: /^저장된 뷰: 아침 뷰/, hidden: true })).toBeTruthy(); });
  await openPanel();
  expect(lines()).toEqual([alone(VIEW_OPEN)]);
  expect(within(panel()).getByRole('button', { name: '배치 저장' })).toHaveAccessibleDescription(expect.stringContaining(alone(VIEW_OPEN)));
  await make('views');
  expect(lines()).toEqual([alone(VIEW_OPEN), alone(BY_VIEW)]);
});

describe('conditions not applied yet', () => {
  /** Typed in a screen, as its query bar does. */
  const draft = async (side: boolean, part: string | null) => { await act(async () => { (side ? sideHost! : host).queryDraft.setDraftPage({ part }); }); await settle(); };

  it('are said for each screen that has them, and no longer once they are taken back', async () => {
    await mount('views', 'plain');
    await openPanel();
    expect(lines()).toEqual([]);
    await draft(true, 'x');
    expect(lines()).toEqual([UNAPPLIED_SIDE]);
    await draft(false, 'x');
    expect(lines()).toEqual([UNAPPLIED, UNAPPLIED_SIDE]);
    await draft(true, null);
    expect(lines()).toEqual([UNAPPLIED]);
  });

  it('of a side screen go with it', async () => {
    await mount('views', 'plain');
    await draft(true, 'x');
    await act(async () => { main.setSide(null); });
    await settle();
    expect(main.side).toBeNull();
    await openPanel();
    expect(lines()).toEqual([]);
    await draft(false, 'x');
    expect(lines()).toEqual([alone(UNAPPLIED)]);
  });
});
