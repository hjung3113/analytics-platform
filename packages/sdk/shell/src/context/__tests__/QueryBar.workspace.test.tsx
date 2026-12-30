import { StrictMode, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId, type MenuView } from '@ap/contracts';
import { I18nProvider, PlatformLink, PlatformProvider, createRegistry, usePlatform, useQueryDraft } from '@ap/kernel';
import { SavedViewPreview } from '@ap/kernel/host';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '@ap/kernel/testing';
import { PanelAddMenu, PanelWorkspace, PageFilterBar, PlatformPage, StatCard, type PlatformPageProps } from '@ap/components';
import { GlobalContextBar } from '../GlobalContextBar';

const period = '?from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
const summary = [{ key: 'grain', label: '집계', value: '시간' }];
const features = { export: false, savedView: false, annotate: false, compare: false };
let draft: ReturnType<typeof useQueryDraft>;
function Parameters() {
  draft = useQueryDraft();
  const [text, setText] = useState('시간');
  return <PageFilterBar collapsible defaultCollapsed preferenceKey="parameters" label="페이지 조건" fields={[{ key: 'grain', kind: 'text', label: '집계', value: text, onValueChange: value => { setText(value); draft.setDraftPage({ grain: value }); } }]} summaryItems={summary} />;
}
function Workspace() {
  return <PanelWorkspace persistKey="main" initialPreset="default" label={{ ko: '작업 영역', en: 'Workspace' }} initialMode="fit"
    toolbarActions={<PanelAddMenu items={[{ id: 'extra', title: { ko: '추가 지표', en: 'Extra metric' } }]} onAdd={() => {}} />}
    presets={[
      { id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['chart', 'stats'] } },
      { id: 'focus', label: { ko: '집중', en: 'Focus' }, layout: { type: 'group', panels: ['stats', 'chart'] } },
    ]} panels={[
      { id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>chart data</p> },
      { id: 'stats', title: { ko: '요약', en: 'Summary' }, render: () => <StatCard icon={House} label="지표" value="12" /> },
    ]} />;
}
const done = { status: 'done', completedAt: 1_800_000_000_000 } as const;
function mount({ result = done, expanded = false, pageType = 'analysis', apply = true, scopeGate = false, issues = false, notes = true, metadata = true, page, tools = false, strict = false, pageOnly }: { result?: PlatformPageProps['queryResult']; expanded?: boolean; pageType?: 'analysis' | 'overview'; apply?: boolean; scopeGate?: boolean; issues?: boolean; notes?: boolean; metadata?: boolean; page?: ReactNode; tools?: boolean; strict?: boolean; pageOnly?: 'actions' | 'carried' } = {}) {
  const menu = { id: 'home', primary: true, path: '/', group: groupId('overview'), label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view' as const, requiresScope: scopeGate, context: { ...noContext, time: 'apply' as const, condition: 'apply' as const }, conditionPresets: [{ id: 'eqp', label: { ko: '설비 기준', en: 'By equipment' }, axes: ['maker'] }, { id: 'org', label: { ko: '조직 기준', en: 'By organization' }, axes: ['team'] }], conditionPreset: { key: 'view', default: 'eqp' }, query: apply ? { mode: 'apply' as const } : { mode: 'live' as const }, pageType, pageKeys: ['grain', 'view'], features: { ...features, savedView: tools }, ...(tools ? { savedViewSupport: { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time' as const], pageKeys: ['grain'] } } : {}) };
  const menus = pageOnly ? [{ ...menu, conditionPresets: undefined, conditionPreset: undefined }]
    : page ? [menu, { ...menu, id: 'alternate', path: '/alternate', primary: false }] : [menu];
  const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), space: spaceId('mars'), label: { ko: '개요', en: 'Overview' }, icon: House }], menus });
  // Apply menus require a period in the Registry. Exercise the shell fallback after validation.
  if (pageOnly) Object.assign(registry.menuById(menu.id), { context: noContext });
  const search = { actions: '', carried: '?ppid=TEST' }[pageOnly ?? 'actions'];
  window.history.replaceState(null, '', `/${pageOnly ? search : period}`);
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', String(!expanded));
  const session = testSession(['platform:view']);
  const queryHistory = tools ? { list: async () => [], record: async () => {}, remove: async () => {}, clear: async () => {} } : undefined;
  const app = <I18nProvider><PlatformProvider registry={registry} queryHistory={queryHistory} savedViews={tools ? createFakeSavedViewStore() : undefined} equipmentAxes={[{ id: 'maker', label: { ko: '제조사', en: 'Maker' }, membershipHistory: false }, { id: 'team', label: { ko: '팀', en: 'Team' }, membershipHistory: false }]} adapter={testAdapter({ session: () => session })} slots={{ contextBar: <GlobalContextBar /> }}>
    {page ?? <PlatformPage layout="fill" contextExtension={<Parameters />} contextNotes={notes ? ['첫 안내', '둘째 안내'] : []} queryBarExtension={metadata ? { pageSummary: summary, appliedPageSummary: summary, issues: issues ? [{ key: 'grain', label: '집계', reason: '잘못된 집계' }] : [] } : undefined} queryResult={result}><Workspace /></PlatformPage>}
  </PlatformProvider></I18nProvider>;
  return render(strict ? <StrictMode>{app}</StrictMode> : app);
}
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps menu arrival focus on the title when a missing target opens the query popover', async () => {
  const configurationId = 'configuration';
  const home = {
    id: 'home', primary: true, path: '/', group: groupId('overview'),
    label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House,
    permission: 'platform:view' as const, context: noContext, features, pageType: 'overview' as const, pageKeys: [], requiresScope: false,
  };
  const registry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: home.group, space: spaceId('mars'), label: home.label, icon: House }],
    menus: [home, {
      ...home, id: configurationId, primary: false, path: '/configuration',
      label: { ko: 'Configuration', en: 'Configuration' }, pageType: 'analysis', requiresScope: true,
      context: { ...noContext, time: 'apply', roomNames: 'apply' },
      query: { mode: 'apply', required: { anyContext: ['roomNames'] } },
    }],
  });
  function RoutedPage() {
    const { route } = usePlatform();
    return route?.menu.id === configurationId
      ? <PlatformPage layout="fill" primaryAction={<PlatformLink href="/">Home</PlatformLink>}><Workspace /></PlatformPage>
      : <PlatformLink href={`/configuration${period}&scopeId=MEM`}>Configuration</PlatformLink>;
  }
  const session = testSession(['platform:view'], { scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 1 }] });
  const adapter = testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', grantedRooms: ['PHOTO'] }) });
  window.history.replaceState(null, '', '/');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} slots={{ contextBar: <GlobalContextBar /> }}>
    <RoutedPage />
  </PlatformProvider></I18nProvider>);

  fireEvent.click(screen.getByRole('link', { name: 'Configuration' }));
  const popover = await screen.findByRole('dialog', { name: '조회 조건' });
  expect(within(popover).getByLabelText('시작일')).toHaveValue('2026-09-25');
  expect(within(popover).getByRole('button', { name: '조회할 설비나 그룹이 필요합니다' })).toBeVisible();
  expect(screen.getByRole('heading', { level: 1, name: 'Configuration' })).toHaveFocus();
  await userEvent.tab();
  expect(screen.getByRole('button', { name: '화면을 즐겨찾기에 추가' })).toHaveFocus();
  expect(popover).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('link', { name: 'Home' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Configuration' }));
  const reopened = await screen.findByRole('dialog', { name: '조회 조건' });
  expect(within(reopened).getByRole('button', { name: '조회할 설비나 그룹이 필요합니다' })).toBeVisible();
  expect(screen.getByRole('heading', { level: 1, name: 'Configuration' })).toHaveFocus();
});

it.each(['click', 'keyboard'] as const)('focuses the first field when the user opens the query popover by %s', async method => {
  mount();
  const user = userEvent.setup();
  const handle = screen.getByRole('button', { name: '조회 조건 펼치기' });
  if (method === 'click') {
    fireEvent.click(handle);
  } else {
    handle.focus();
    await user.keyboard('{Enter}');
  }
  const popover = await screen.findByRole('dialog', { name: '조회 조건' });
  expect(within(popover).getByLabelText('시작일')).toHaveFocus();
});

it('puts applied query conditions, page conditions and workspace commands in one line', async () => {
  mount();
  const bar = screen.getByRole('region', { name: '조회 조건' });
  const row = bar.querySelector<HTMLElement>('[data-workspace-query-row]')!;
  expect(row).toContainElement(within(bar).getByRole('button', { name: /^기간 / }));
  expect(row).toContainElement(within(bar).getByRole('button', { name: '조건 묶음 설비 기준' }));
  expect(row).toContainElement(within(bar).getByRole('button', { name: '집계 시간' }));
  const toolbar = within(bar).getByRole('toolbar', { name: '작업 영역' });
  expect(row).toContainElement(toolbar);
  expect(row).toContainElement(within(bar).getByRole('button', { name: '패널 추가' }));
  expect(row).toContainElement(within(bar).getByRole('button', { name: '조회 조건 동작' }));
  expect(screen.queryByRole('region', { name: '적용된 조회 조건' })).toBeNull();
  expect(document.querySelector('[data-page-head]')).toBeNull();
  expect(document.querySelector('[data-panel-workspace] [data-workspace-toolbar]')).toBeNull();
  await userEvent.click(await screen.findByRole('tab', { name: '요약' }));
  expect(screen.getByText('지표').closest('div')).not.toHaveClass('border');
  await userEvent.click(within(toolbar).getByRole('button', { name: /배치/ }));
  await userEvent.click(screen.getByRole('menuitemradio', { name: '집중' }));
  expect(within(toolbar).getByRole('button', { name: /배치/ })).toHaveTextContent('집중');
});

it('reads the page summary directly from PageFilterBar when the page has no extension metadata', () => {
  mount({ metadata: false });
  const bar = screen.getByRole('region', { name: '조회 조건' });
  expect(within(bar).getByRole('button', { name: '집계 시간' })).toBeVisible();
});

it('lists completion before notices, without counting it, and restores focus on Escape', async () => {
  mount();
  const notice = screen.getByRole('button', { name: '안내 2' });
  await userEvent.click(notice);
  const dialog = await screen.findByRole('dialog', { name: '안내 2' });
  expect(dialog.firstElementChild).toHaveTextContent('요약 조회 완료');
  expect(within(dialog).getAllByRole('listitem').map(item => item.textContent)).toEqual(['첫 안내', '둘째 안내']);
  expect(notice).toHaveAttribute('aria-expanded', 'true');
  await userEvent.keyboard('{Escape}');
  expect(notice).toHaveFocus();
});

it('shows a hidden count only after hiding a panel and restores the panel from the list', async () => {
  mount();
  await userEvent.click(await screen.findByRole('tab', { name: '요약' }));
  await userEvent.click(screen.getByRole('button', { name: '요약 동작' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: '숨기기' }));
  const hidden = await screen.findByRole('button', { name: '숨긴 패널 1' });
  expect(hidden).toHaveTextContent('숨김 1');
  await userEvent.click(hidden);
  expect(hidden).toHaveAttribute('aria-expanded', 'true');
  await userEvent.keyboard('{Escape}');
  expect(hidden).toHaveFocus();
  await userEvent.click(hidden);
  await userEvent.click(await screen.findByRole('menuitem', { name: '요약 다시 보기' }));
  expect(await screen.findByRole('tab', { name: '요약' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /^숨긴 패널/ })).toBeNull();
});

it('omits zero-count handles and keeps completion beside the toolbar', () => {
  mount({ notes: false });
  const row = screen.getByRole('region', { name: '조회 조건' }).querySelector<HTMLElement>('[data-workspace-query-row]')!;
  expect(within(row).queryByRole('button', { name: /숨긴 패널|안내/ })).toBeNull();
  expect(within(row).getByRole('status')).toHaveTextContent('요약 조회 완료');
});

it('folds measured overflow and lists the full accessible chip labels', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.hasAttribute('data-context-chip-lane') ? 100
      : this.parentElement?.hasAttribute('data-context-chip-measure') ? 80 : 0;
    return { width, height: 0, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 0, toJSON: () => ({}) };
  });
  mount();
  const more = screen.getByRole('button', { name: '+3' });
  await userEvent.click(more);
  const list = await screen.findByRole('dialog', { name: /조건/ });
  expect(within(list).getByRole('group', { name: '기간 2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)' })).toBeVisible();
  expect(within(list).getByRole('group', { name: '조건 묶음 설비 기준' })).toBeVisible();
  expect(within(list).getByRole('group', { name: '집계 시간' })).toBeVisible();
  await userEvent.keyboard('{Escape}');
  expect(more).toHaveFocus();
});

it.each([
  ['조회 조건 펼치기', '조회 조건'],
  ['집계 시간', '페이지 조건'],
])('opens %s above the content and pins its editor into the page', async (name, dialogName) => {
  mount();
  const handle = screen.getByRole('button', { name });
  const page = document.querySelector('[data-platform-page]')!;
  handle.focus();
  await userEvent.keyboard('{Enter}');
  let dialog = await screen.findByRole('dialog', { name: dialogName });
  expect(handle).toHaveAttribute('aria-expanded', 'true');
  expect(page).not.toContainElement(dialog);
  await userEvent.keyboard('{Escape}');
  expect(handle).toHaveFocus();
  await userEvent.click(handle);
  dialog = await screen.findByRole('dialog', { name: dialogName });
  if (dialogName === '페이지 조건') {
    fireEvent.change(within(dialog).getByRole('textbox', { name: '집계' }), { target: { value: '일' } });
    expect(new Map(draft.draft.page).get('grain')).toBe('일');
    expect(within(dialog).queryByRole('button', { name: '페이지 조건 펼치기' })).toBeNull();
  }
  await userEvent.click(within(dialog).getByRole('button', { name: '편집기 고정' }));
  const pinned = within(page as HTMLElement).getAllByRole('region', { name: dialogName }).find(region => region.hasAttribute('data-context-editor-pinned'))!;
  expect(pinned).toBeVisible();
  expect(within(pinned).getByRole('button', { name: '편집기 고정 해제' })).toHaveFocus();
  if (dialogName === '페이지 조건') expect(within(pinned).getByRole('textbox', { name: '집계' })).toHaveValue('일');
  await userEvent.click(within(pinned).getByRole('button', { name: '편집기 고정 해제' }));
  expect(await screen.findByRole('dialog', { name: dialogName })).toBeVisible();
  expect(pinned).not.toBeInTheDocument();
  await userEvent.keyboard('{Escape}');
  expect(handle).toHaveFocus();
});

it('restores an expanded query preference as a popover with the context line still in place', async () => {
  mount({ expanded: true });
  expect(await screen.findByRole('dialog', { name: '조회 조건' })).toBeVisible();
  expect(document.querySelector('[data-workspace-query-row]')).toBeVisible();
  expect(document.querySelector('[data-context-editor-pinned]')).toBeNull();
});

it('keeps the named icon in the period and Scope row through pin, unpin and Escape', async () => {
  mount();
  const user = userEvent.setup();
  const opener = screen.getByRole('button', { name: '조회 조건 펼치기' });
  await user.click(opener);
  const floating = within(await screen.findByRole('dialog', { name: '조회 조건' }));
  const pin = floating.getByRole('button', { name: '편집기 고정' });
  const fields = floating.getByRole('group', { name: '기간과 Scope' });
  expect(fields).toContainElement(floating.getByRole('group', { name: '기간' }));
  expect(fields).toContainElement(pin);
  expect(pin).toHaveAttribute('aria-label', '편집기 고정');
  expect(pin).toHaveTextContent(/^$/);
  await user.click(pin);
  const unpin = screen.getByRole('button', { name: '편집기 고정 해제' });
  const pinned = within(unpin.closest<HTMLElement>('[data-context-editor-pinned]')!);
  expect(pinned.getByRole('group', { name: '기간과 Scope' })).toContainElement(unpin);
  expect(unpin).toHaveAttribute('aria-label', '편집기 고정 해제');
  expect(unpin).toHaveFocus();
  await user.tab({ shift: true });
  await user.tab();
  expect(unpin).toHaveFocus();
  expect(screen.getByRole('tooltip')).toHaveTextContent('편집기 고정 해제');
  await user.click(unpin);
  const reopened = within(await screen.findByRole('dialog', { name: '조회 조건' }));
  await waitFor(() => expect(reopened.getByLabelText('시작일')).toHaveFocus());
  await user.click(reopened.getByRole('button', { name: '편집기 고정' }));
  act(() => { screen.getByLabelText('시작일').focus(); });
  await user.keyboard('{Escape}');
  expect(opener).toHaveFocus();
  expect(screen.queryByRole('button', { name: '편집기 고정 해제' })).toBeNull();
});

it.each([
  ['carried', '전달된 조건'],
  ['actions', '조회 조건 동작'],
] as const)('puts the pin in the %s row when there are no global fields', async (pageOnly, rowName) => {
  mount({ pageOnly });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  const floating = within(await screen.findByRole('dialog', { name: '조회 조건' }));
  const pin = floating.getByRole('button', { name: '편집기 고정' });
  expect(floating.getByRole('group', { name: rowName })).toContainElement(pin);
  expect(floating.queryByRole('group', { name: '기간과 Scope' })).toBeNull();
  await user.click(pin);
  const unpin = screen.getByRole('button', { name: '편집기 고정 해제' });
  const pinned = within(unpin.closest<HTMLElement>('[data-context-editor-pinned]')!);
  expect(pinned.getByRole('group', { name: rowName })).toContainElement(unpin);
  expect(unpin).toHaveFocus();
});

it('puts the page editor pin and page fields in one row on both surfaces', async () => {
  mount();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '집계 시간' }));
  const floating = within(await screen.findByRole('dialog', { name: '페이지 조건' }));
  const pin = floating.getByRole('button', { name: '편집기 고정' });
  expect(pin.closest('.grid')).toContainElement(floating.getByRole('textbox', { name: '집계' }));
  const floatingRow = pin.parentElement?.parentElement;
  expect(floatingRow).toHaveClass('grid-cols-[minmax(0,1fr)_auto]');
  expect(floatingRow?.firstElementChild).toContainElement(floating.getByRole('textbox', { name: '집계' }));
  expect(floatingRow?.lastElementChild).toBe(pin.parentElement);
  await user.click(pin);
  const unpin = screen.getByRole('button', { name: '편집기 고정 해제' });
  const pinned = within(unpin.closest<HTMLElement>('[data-context-editor-pinned]')!);
  expect(unpin.closest('.grid')).toContainElement(pinned.getByRole('textbox', { name: '집계' }));
  const pinnedRow = unpin.parentElement?.parentElement;
  expect(pinnedRow).toHaveClass('grid-cols-[minmax(0,1fr)_auto]');
  expect(pinnedRow?.firstElementChild).toContainElement(pinned.getByRole('textbox', { name: '집계' }));
  expect(pinnedRow?.lastElementChild).toBe(unpin.parentElement);
});

it('closes focused page conditions on the first Escape while hovering the query pin', async () => {
  mount();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  const query = await screen.findByRole('dialog', { name: '조회 조건' });
  await user.click(within(query).getByRole('button', { name: '편집기 고정' }));
  const unpin = screen.getByRole('button', { name: '편집기 고정 해제' });
  const pageTrigger = screen.getByRole('button', { name: '집계 시간' });
  await user.click(pageTrigger);
  const pageEditor = await screen.findByRole('dialog', { name: '페이지 조건' });
  const input = within(pageEditor).getByRole('textbox', { name: '집계' });
  await user.click(input);
  await user.hover(unpin);
  const hoverTooltip = document.querySelector('[role="tooltip"]');
  expect(input).toHaveFocus();

  await user.keyboard('{Escape}');

  expect(pageEditor).not.toBeInTheDocument();
  await waitFor(() => expect(pageTrigger).toHaveFocus());
  expect(unpin).toBeVisible();
  expect(unpin).toHaveAttribute('title', '편집기 고정 해제');
  expect(hoverTooltip).toBeNull();
});

it('closes the query editor on the first Escape with its focused pin tooltip visible', async () => {
  mount();
  const user = userEvent.setup();
  const opener = screen.getByRole('button', { name: '조회 조건 펼치기' });
  act(() => { opener.focus(); });
  await user.keyboard('{Enter}');
  const editor = await screen.findByRole('dialog', { name: '조회 조건' });
  const pin = within(editor).getByRole('button', { name: '편집기 고정' });
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => { pin.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('편집기 고정');

  await user.keyboard('{Escape}');

  expect(editor).not.toBeInTheDocument();
  await waitFor(() => expect(opener).toHaveFocus());
});

it.each([
  ['loading', null, false, '불러오는 중…'],
  ['refreshing', new Date(2027, 0, 15, 17).getTime(), false, '같은 조건으로 갱신 중 1월 15일 17:00'],
  ['done', new Date(2026, 11, 31, 17).getTime(), true, '데이터를 불러오지 못했습니다 2026년 12월 31일 17:00'],
] as const)('folded summary status %s uses the local summary notation in the query region', async (status, completedAt, failed, expectedText) => {
  vi.spyOn(Date, 'now').mockReturnValue(new Date(2027, 0, 16, 12).getTime());
  mount({ result: { status, completedAt, failed }, notes: false });
  const bar = screen.getByRole('region', { name: '조회 조건' });
  await within(bar).findByRole('button', { name: '집계 시간' });
  const row = bar.querySelector<HTMLElement>('[data-workspace-query-row]')!;
  expect(within(row).getByRole('status').textContent).toBe(expectedText);
  expect(screen.queryByRole('region', { name: '적용된 조회 조건' })).toBeNull();
});

it.each([
  ['Overview', { pageType: 'overview' as const }],
  ['Scope gate', { scopeGate: true }],
])('%s keeps the existing page presentation', async (_name, options) => {
  mount(options);
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument());
  expect(document.querySelector('[data-workspace-query-row]')).toBeNull();
  expect(screen.queryByRole('button', { name: /페이지 조건/ })).toBeNull();
  if (_name === 'Overview') {
    expect(document.querySelector('[data-page-head]')).not.toBeNull();
    expect(document.querySelector('[data-panel-workspace] [data-workspace-toolbar]')).not.toBeNull();
    await userEvent.click(await screen.findByRole('tab', { name: '요약' }));
    expect(screen.getByText('지표').closest('div')).toHaveClass('border');
  }
});

it('moves live page conditions into the Context line and leaves the workspace toolbar local', async () => {
  mount({ apply: false });
  const bar = await screen.findByRole('region', { name: '전역 Context' });
  expect(within(bar).getByRole('button', { name: '집계 시간' })).toBeVisible();
  expect(document.querySelector('[data-page-head]')).toBeNull();
  expect(document.querySelector('[data-panel-workspace] [data-workspace-toolbar]')).not.toBeNull();
  await userEvent.click(await screen.findByRole('tab', { name: '요약' }));
  expect(screen.getByText('지표').closest('div')).toHaveClass('border');
});

it('keeps pending and issue indicators in the editor handle name', async () => {
  mount({ issues: true });
  const chip = await screen.findByRole('button', { name: /집계 시간.*1/ });
  await userEvent.click(chip);
  const dialog = await screen.findByRole('dialog', { name: '페이지 조건' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: '집계' }), { target: { value: '일' } });
  await userEvent.keyboard('{Escape}');
  expect(chip).toHaveAccessibleName(/집계 시간.*미적용 변경 있음.*1/);
});

it('restores the folded status and page-condition popover after the last toolbar unregisters', async () => {
  function Page() {
    const [show, setShow] = useState(true);
    return <PlatformPage layout="fill" contextExtension={<Parameters />} queryResult={done}>
      <button onClick={() => setShow(false)}>Remove workspace</button>
      {show && <Workspace />}
    </PlatformPage>;
  }
  mount({ page: <Page /> });
  expect(screen.getByRole('toolbar', { name: '작업 영역' })).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Remove workspace' }));
  const bar = screen.getByRole('region', { name: '조회 조건' });
  const row = bar.querySelector<HTMLElement>('[data-workspace-query-row]')!;
  expect(within(row).getByRole('status')).toHaveTextContent('요약 조회 완료');
  expect(within(row).queryByRole('toolbar')).toBeNull();
  expect(screen.queryByRole('region', { name: '적용된 조회 조건' })).toBeNull();
  await userEvent.click(within(row).getByRole('button', { name: '페이지 조건' }));
  expect(within(await screen.findByRole('dialog', { name: '페이지 조건' })).getByRole('textbox', { name: '집계' })).toHaveValue('시간');
});

const pinnedTools = [
  ['최근 조건', () => screen.getByRole('dialog', { name: '최근 조건' })],
  ['뷰 선택', () => screen.getByRole('searchbox', { name: '뷰 이름 검색' }).closest('[role="dialog"]')],
] as const;

it.each([
  { name: '최근 조건', key: '{Enter}', focused: () => within(screen.getByRole('dialog', { name: '최근 조건' })).getByRole('list') },
  { name: /^저장된 뷰:/, key: '{Enter}', focused: () => screen.getByRole('searchbox', { name: '뷰 이름 검색' }) },
  { name: '저장', key: '{ArrowDown}', focused: () => screen.getByRole('menuitem', { name: '새 뷰로 저장' }) },
])('keeps the unpinned query editor open when $name takes focus', async ({ name, key, focused }) => {
  mount({ tools: true });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  const editor = screen.getByRole('dialog', { name: '조회 조건' });
  const trigger = await within(editor).findByRole('button', { name });
  act(() => { trigger.focus(); });
  await user.keyboard(key);
  const autofocusTarget = await waitFor(() => {
    const target = focused();
    expect(target).toHaveFocus();
    return target;
  });
  expect(editor).toBeVisible();

  await user.keyboard('{Escape}');
  expect(autofocusTarget).not.toBeInTheDocument();
  expect(editor).toBeVisible();
  await user.click(screen.getByRole('heading', { level: 1 }));
  expect(editor).not.toBeInTheDocument();
});

it.each(pinnedTools)('opens %s from the pinned query menu and returns focus to the menu button', async (name, surface) => {
  mount({ tools: true });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  await user.click(screen.getByRole('button', { name: '편집기 고정' }));
  const pinned = document.querySelector('[data-context-editor-pinned]')!;
  const more = screen.getByRole('button', { name: '조회 조건 동작' });
  await user.click(more);
  await user.click(await screen.findByRole('menuitem', { name }));
  await waitFor(() => expect(surface()).toBeVisible());
  await user.keyboard('{Escape}');
  await waitFor(() => expect(more).toHaveFocus());
  expect(pinned).toBeVisible();
});

it.each(pinnedTools)('keeps focus on the pinned start date after dismissing %s', async (name, surface) => {
  mount({ tools: true });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  await user.click(screen.getByRole('button', { name: '편집기 고정' }));
  const pinned = document.querySelector<HTMLElement>('[data-context-editor-pinned]')!;
  const date = within(pinned).getByLabelText('시작일');
  await user.click(screen.getByRole('button', { name: '조회 조건 동작' }));
  await user.click(await screen.findByRole('menuitem', { name }));
  const dialog = await waitFor(() => {
    const opened = surface();
    expect(opened).toBeVisible();
    return opened;
  });
  await user.click(date);
  expect(dialog).not.toBeInTheDocument();
  // Radix runs close autofocus in a timer after the popover unmounts.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(date).toHaveFocus();
});

it('keeps a page draft after outside dismissal and restores focus on Escape', async () => {
  mount();
  const user = userEvent.setup();
  const handle = screen.getByRole('button', { name: '집계 시간' });
  await user.click(handle);
  const dialog = await screen.findByRole('dialog', { name: '페이지 조건' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: '집계' }), { target: { value: '일' } });
  await user.click(screen.getByRole('heading', { level: 1 }));
  expect(dialog).not.toBeInTheDocument();
  await user.click(handle);
  expect(within(await screen.findByRole('dialog', { name: '페이지 조건' })).getByRole('textbox', { name: '집계' })).toHaveValue('일');
  await user.keyboard('{Escape}');
  expect(handle).toHaveFocus();
});

function mockMeasuredLane(initialWidth: number, chipWidth: (text: string) => number) {
  let laneWidth = initialWidth;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.hasAttribute('data-context-chip-lane') ? laneWidth
      : this.parentElement?.hasAttribute('data-context-chip-measure') ? chipWidth(this.textContent ?? '') : 0;
    return { width, height: 0, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 0, toJSON: () => ({}) };
  });
  const observed = new Map<Element, Set<() => void>>();
  vi.stubGlobal('ResizeObserver', class {
    private targets = new Set<Element>();
    constructor(private callback: ResizeObserverCallback) {}
    notify = (target?: Element) => this.callback(target ? [{ target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry] : [], this as unknown as ResizeObserver);
    observe(target: Element) {
      this.targets.add(target);
      const callbacks = observed.get(target) ?? new Set();
      callbacks.add(this.notify);
      observed.set(target, callbacks);
    }
    unobserve(target: Element) { this.targets.delete(target); observed.get(target)?.delete(this.notify); }
    disconnect() { for (const target of this.targets) this.unobserve(target); }
  });
  return {
    observed,
    resize(target: Element, width = laneWidth) {
      laneWidth = width;
      act(() => { for (const notify of observed.get(target) ?? []) notify(); });
    },
  };
}

it('uses the full Apply period width in the chip and probe and folds it whole when it no longer fits', async () => {
  const measure = mockMeasuredLane(400, text => text.startsWith('기간') ? 220 : text.startsWith('+') ? 30 : 60);
  mount();
  const lane = document.querySelector<HTMLElement>('[data-context-chip-lane]')!;
  const probe = lane.querySelector('[data-context-chip-measure]')!;
  const periodValue = '2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)';
  const periodLabel = `기간 ${periodValue}`;
  const periodChip = within(lane).getByRole('button', { name: periodLabel });
  expect(periodChip).toHaveTextContent(periodLabel);
  expect(periodChip).toHaveAttribute('aria-label', periodLabel);
  expect(periodChip).toHaveAttribute('title', periodLabel);
  expect(periodChip).not.toHaveClass('max-w-48');
  expect(periodChip).toHaveClass('w-max');

  for (const label of [periodLabel, '조건 묶음 설비 기준', '집계 시간']) {
    const visible = within(lane).getByRole('button', { name: label });
    const measured = Array.from(probe.children).find(node => node.textContent === label);
    expect(measured).toHaveClass(visible.className, { exact: true });
    if (label !== periodLabel) expect(visible).toHaveClass('max-w-48');
  }

  periodChip.focus();

  measure.resize(lane, 240);

  expect(periodChip).not.toBeInTheDocument();
  const more = within(lane).getByRole('button', { name: '+3' });
  expect(more).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  const list = await screen.findByRole('dialog', { name: '나머지 조건' });
  expect(within(list).getByRole('group', { name: periodLabel })).toHaveTextContent(periodValue);

  measure.resize(lane, 400);

  expect(list).not.toBeInTheDocument();
  expect(within(lane).getByRole('button', { name: periodLabel })).toHaveFocus();
});

it('remeasures exchanged keys and surviving nodes and recovers after zero chips fit', async () => {
  let periodWidth = 60;
  const measure = mockMeasuredLane(200, text => {
    if (text.startsWith('+')) return 30;
    if (text.startsWith('기간')) return periodWidth;
    return text.includes('긴 값') ? 150 : 60;
  });
  function Page() {
    const [item, setItem] = useState({ key: 'grain', label: '집계', value: '시간' });
    return <PlatformPage layout="fill" contextExtension={<button>Parameters</button>} queryBarExtension={{ appliedPageSummary: [item] }}>
      <button onClick={() => setItem({ key: 'replacement', label: '집계', value: '아주 긴 값' })}>Replace chip</button>
      <Workspace />
    </PlatformPage>;
  }
  mount({ page: <Page /> });
  const probe = document.querySelector('[data-context-chip-measure]')!;
  const lane = document.querySelector('[data-context-chip-lane]')!;
  const oldChip = probe.children[2]!;
  expect(screen.getByRole('button', { name: '집계 시간' })).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Replace chip' }));
  expect(probe.children[2]).not.toBe(oldChip);
  expect(measure.observed.get(oldChip)?.size ?? 0).toBe(0);
  expect(measure.observed.get(probe.children[2]!)?.size).toBe(1);
  expect(screen.getByRole('button', { name: '+1' })).toBeVisible();
  periodWidth = 180;
  measure.resize(probe.children[0]!);
  expect(screen.getByRole('button', { name: '+3' })).toBeVisible();
  measure.resize(lane, 450);
  expect(screen.queryByRole('button', { name: /^\+\d+$/ })).toBeNull();
  expect(screen.getByRole('button', { name: '집계 아주 긴 값' })).toBeVisible();
});

it('moves focus from a folded chip to +n and back into the line when the list disappears', async () => {
  const measure = mockMeasuredLane(250, text => text.startsWith('+') ? 30 : 60);
  mount();
  const lane = document.querySelector('[data-context-chip-lane]')!;
  screen.getByRole('button', { name: '집계 시간' }).focus();
  measure.resize(lane, 100);
  const more = screen.getByRole('button', { name: '+2' });
  expect(more).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  const list = await screen.findByRole('dialog', { name: '나머지 조건' });
  expect(list).toHaveFocus();
  measure.resize(lane, 250);
  expect(list).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '조건 묶음 설비 기준' })).toHaveFocus();
});

function mountReadOnlyDisclosure() {
  mockMeasuredLane(100, text => text.startsWith('+') ? 30 : 60);
  const view = testSavedView({ id: 'review', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1 }) as MenuView;
  mount({ page: <>
    <button type="button">Before preview</button>
    <SavedViewPreview view={view} href={`/${period}`} readOnly>
      <PlatformPage layout="fill" queryBarExtension={{ appliedPageSummary: summary }}><Workspace /></PlatformPage>
    </SavedViewPreview>
    <button type="button">After preview</button>
  </> });
  const trigger = screen.getByRole('button', { name: /조건 \d+개 더 보기/ });
  const disclosure = () => screen.getByRole('dialog', { name: '나머지 조건' });
  return {
    trigger,
    disclosure,
    open() {
      trigger.focus();
      fireEvent.keyDown(trigger, { key: 'Enter' });
      expect(disclosure()).toHaveFocus();
    },
    dismissWithPointer() {
      fireEvent.pointerDown(screen.getByRole('heading', { name: '홈' }));
      expect(screen.queryByRole('dialog', { name: '나머지 조건' })).toBeNull();
    },
  };
}

it('exposes folded review conditions as visible labeled summaries without edit controls', () => {
  const { disclosure, trigger } = mountReadOnlyDisclosure();
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  const content = within(disclosure());
  expect(content.queryAllByRole('button')).toHaveLength(0);
  expect(content.getByRole('group', { name: '조건 묶음 설비 기준' })).toBeVisible();
  expect(content.getByRole('group', { name: '집계 시간' })).toBeVisible();
});

it('returns focus on Escape while an earlier read-only disclosure close is still pending', () => {
  vi.useFakeTimers();
  try {
    const { trigger, disclosure, open, dismissWithPointer } = mountReadOnlyDisclosure();
    const recordOutsideFocus = () => {
      // Radix treats focus on the trigger as an outside interaction without dismissing.
      trigger.focus();
      disclosure().focus();
    };
    open();
    act(() => vi.runOnlyPendingTimers());
    recordOutsideFocus();
    dismissWithPointer();
    open();
    recordOutsideFocus();
    fireEvent.keyDown(disclosure(), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '나머지 조건' })).toBeNull();
    act(() => vi.runOnlyPendingTimers());
    expect(trigger).toHaveFocus();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps read-only disclosure focus and Tab order through deferred close autofocus', () => {
  vi.useFakeTimers();
  try {
    const { trigger, disclosure, open, dismissWithPointer } = mountReadOnlyDisclosure();
    for (const shiftKey of [false, true]) {
      const destination = screen.getByRole('button', { name: shiftKey ? 'Before preview' : 'After preview' });
      open();
      act(() => vi.runOnlyPendingTimers());
      dismissWithPointer();
      open();
      act(() => vi.runOnlyPendingTimers());
      expect(disclosure()).toHaveFocus();

      const tabFromDisclosure = () => {
        // Radix waits for click after an outside press and ignores focus-out in the meantime.
        fireEvent(destination, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        expect(fireEvent.keyDown(disclosure(), { key: 'Tab', shiftKey })).toBe(true);
        expect(screen.queryByRole('dialog', { name: '나머지 조건' })).toBeNull();
        // jsdom has no default Tab action. The browser advances from this focus position.
        expect(trigger).toHaveFocus();
        destination.focus();
      };
      tabFromDisclosure();
      act(() => vi.runOnlyPendingTimers());
      expect(destination).toHaveFocus();

      // Also hand off focus before either of two successive close callbacks runs.
      open();
      act(() => vi.runOnlyPendingTimers());
      // A timeout queued inside a fake timer runs one tick later. This lets the reopened
      // layer install its pointer listener in the current tick before the first close runs.
      setTimeout(dismissWithPointer, 0);
      vi.advanceTimersByTime(0);
      open();
      // Queue the second close for the same tick, after the first close callback.
      setTimeout(tabFromDisclosure, 0);
      vi.advanceTimersByTime(0);
      act(() => vi.runOnlyPendingTimers());
      expect(destination).toHaveFocus();
    }
  } finally {
    vi.useRealTimers();
  }
});

function mountAppliedChipExchange(initialWide: boolean) {
  mockMeasuredLane(260, text => text.startsWith('+') ? 30 : text.includes('긴 값') ? 140 : 60);
  let setWide: (wide: boolean) => void;
  function Page() {
    const [wide, updateWide] = useState(initialWide);
    setWide = updateWide;
    const items = [
      wide ? { key: 'wide', label: '집계', value: '긴 값' } : { key: 'short', label: '집계', value: '시간' },
      { key: 'stable', label: '설비', value: 'A' },
    ];
    return <PlatformPage layout="fill" contextExtension={<button>Parameters</button>} queryBarExtension={{ appliedPageSummary: items }}>
      <label>Outside field <input /></label>
      <Workspace />
    </PlatformPage>;
  }
  mount({ page: <Page /> });
  return (wide: boolean) => act(() => setWide(wide));
}

it('moves focus into the line when an applied chip exchange removes overflow at the same lane width', async () => {
  const exchange = mountAppliedChipExchange(true);
  await userEvent.click(screen.getByRole('button', { name: '+2' }));
  const list = await screen.findByRole('dialog', { name: '나머지 조건' });
  expect(list).toHaveFocus();

  exchange(false);

  expect(list).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '+2' })).toBeNull();
  const lane = document.querySelector<HTMLElement>('[data-context-chip-lane]')!;
  expect(within(lane).getAllByRole('button')).toContain(document.activeElement);
});

it('moves focus to overflow when an applied chip exchange folds a surviving focused chip', () => {
  const exchange = mountAppliedChipExchange(false);
  const chip = screen.getByRole('button', { name: '설비 A' });
  chip.focus();

  exchange(true);

  expect(chip).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '+2' })).toHaveFocus();
});

const WIDE = '아주 긴 값';
/** Two query chips plus one page chip per value: 60px each (150px for `WIDE`), +n 30px. A 260px lane fits three of five. */
function mountAppliedChips(initial: string[], laneWidth = 260, strict = false) {
  const measure = mockMeasuredLane(laneWidth, text => text.startsWith('+') ? 30 : text.includes(WIDE) ? 150 : 60);
  let setValues: (values: string[]) => void;
  function Page() {
    const [values, updateValues] = useState(initial);
    setValues = updateValues;
    const items = values.map(value => ({ key: value, label: '설비', value }));
    return <PlatformPage layout="fill" contextExtension={<button>Parameters</button>} queryBarExtension={{ appliedPageSummary: items }}>
      <Workspace />
    </PlatformPage>;
  }
  mount({ page: <Page />, strict });
  return {
    setValues: (values: string[]) => act(() => setValues(values)),
    resize: (width: number) => measure.resize(document.querySelector('[data-context-chip-lane]')!, width),
  };
}
const pageConditions = () => screen.getByRole('button', { name: /^페이지 조건/ });

// #3587: a count drop removes +n in the commit that renders it, before the lane is measured again. With nothing exposed at
// +n's place the width path's fallback takes focus: the page conditions trigger.
it('moves focus to the page conditions when fewer applied chips remove a focused +n', () => {
  const { setValues } = mountAppliedChips(['A', 'B', 'C']);
  const more = screen.getByRole('button', { name: '+2' });
  more.focus();

  setValues(['A']);

  expect(more).not.toBeInTheDocument();
  expect(pageConditions()).toHaveFocus();
});

it('moves focus to the page conditions when fewer applied chips remove +n with its list focused', async () => {
  const { setValues } = mountAppliedChips(['A', 'B', 'C']);
  await userEvent.click(screen.getByRole('button', { name: '+2' }));
  const list = await screen.findByRole('dialog', { name: '나머지 조건' });
  expect(list).toHaveFocus();

  setValues(['A']);

  expect(list).not.toBeInTheDocument();
  expect(pageConditions()).toHaveFocus();
});

// #3600 (a): a menu drops a focused visible chip from the applied summary. Its keyed DOM is gone before the lane is measured again.
it.each([
  { from: ['A', 'B'], to: ['B'], left: null, target: () => pageConditions() },
  { from: ['A', 'B', 'C', 'D'], to: ['B', 'C', 'D'], left: '+2', target: () => screen.getByRole('button', { name: '+2' }) },
])('moves focus from a visible chip at $from to the line fallback when fewer applied chips become $to', ({ from, to, left, target }) => {
  const { setValues } = mountAppliedChips(from);
  const chip = screen.getByRole('button', { name: '설비 A' });
  chip.focus();

  setValues(to);

  expect(chip).not.toBeInTheDocument();
  if (left) expect(screen.getByRole('button', { name: left })).toBeInTheDocument();
  expect(document.activeElement).toBe(target());
});

// #3600 (a) under Strict Mode: another chip's development-time detach must not leave a note that claims the focus of a chip that was
// blurred before it was removed.
it('keeps focus on the body when a chip blurred earlier is removed after Strict Mode re-attached another chip', () => {
  const { setValues } = mountAppliedChips(['A', 'B'], 600, true);
  const chip = screen.getByRole('button', { name: '설비 A' });
  chip.focus();
  setValues(['A', 'C']);
  chip.blur();
  expect(document.body).toHaveFocus();

  setValues(['C']);

  expect(chip).not.toBeInTheDocument();
  expect(document.body).toHaveFocus();
});

// #3600 (b): the last notice leaves while the trigger or the open list has focus; the whole popover root unmounts.
function mountLeavingNotes() {
  let setNotes!: (notes: string[]) => void;
  function Page() {
    const [notes, update] = useState(['첫 안내']);
    setNotes = update;
    return <PlatformPage layout="fill" contextExtension={<button>Parameters</button>} contextNotes={notes}
      queryBarExtension={{ pageSummary: summary, appliedPageSummary: summary }}><Workspace /></PlatformPage>;
  }
  mount({ page: <Page /> });
  return { setNotes: (notes: string[]) => act(() => setNotes(notes)) };
}

it('moves focus to the page conditions when the last notice removes its focused trigger', () => {
  const { setNotes } = mountLeavingNotes();
  const notice = screen.getByRole('button', { name: '안내 1' });
  notice.focus();

  setNotes([]);

  expect(notice).not.toBeInTheDocument();
  expect(document.activeElement).toBe(pageConditions());
});

it('moves focus to the page conditions when the last notice removes its focused list', async () => {
  const { setNotes } = mountLeavingNotes();
  await userEvent.click(screen.getByRole('button', { name: '안내 1' }));
  const dialog = await screen.findByRole('dialog', { name: '안내 1' });
  expect(dialog).toHaveFocus();

  setNotes([]);

  expect(dialog).not.toBeInTheDocument();
  expect(document.activeElement).toBe(pageConditions());
});

it('moves focus to the new +n when fewer applied chips remove +n and then fold again after measuring', () => {
  const { setValues } = mountAppliedChips(['A', 'B', 'C']);
  screen.getByRole('button', { name: '+2' }).focus();

  setValues([WIDE]);

  expect(screen.getByRole('button', { name: '+1' })).toHaveFocus();
});

it('uses +n\'s place at removal after a resize kept +n focused', () => {
  const { setValues, resize } = mountAppliedChips(['A', 'B', 'C'], 100);
  const more = screen.getByRole('button', { name: '+4' });
  more.focus();
  resize(260);
  expect(more).toHaveTextContent('+2');
  expect(more).toHaveFocus();

  setValues(['A']);

  expect(pageConditions()).toHaveFocus();
});

it('leaves focus on the page when the list was dismissed outside before fewer applied chips remove +n', async () => {
  const { setValues } = mountAppliedChips(['A', 'B', 'C']);
  await userEvent.click(screen.getByRole('button', { name: '+2' }));
  const list = await screen.findByRole('dialog', { name: '나머지 조건' });
  expect(list).toHaveFocus();
  const outside = screen.getByRole('heading', { name: '홈' });
  fireEvent.pointerDown(outside, { button: 0, pointerType: 'mouse' });
  fireEvent.click(outside);
  await waitFor(() => expect(list).not.toBeInTheDocument());
  expect(document.activeElement).toBe(document.body);

  setValues(['A']);

  expect(document.activeElement).toBe(document.body);
});

// Strict Mode replays the ref of an item a commit inserts into the open list (development only). That replay must leave no claim on focus
// that a later dismissal and count drop could restore (R3-3587 C5).
it('leaves focus on the page in Strict Mode when an item added to the open list precedes an outside dismissal and fewer chips', async () => {
  const { setValues } = mountAppliedChips(['A', 'B', 'C'], 260, true);
  await userEvent.click(screen.getByRole('button', { name: '+2' }));
  const list = await screen.findByRole('dialog', { name: '나머지 조건' });
  expect(list).toHaveFocus();
  setValues(['A', 'B', 'C', 'D']);
  expect(screen.getByRole('button', { name: '+3' })).toBeInTheDocument();
  expect(list).toHaveFocus();
  const outside = screen.getByRole('heading', { name: '홈' });
  fireEvent.pointerDown(outside, { button: 0, pointerType: 'mouse' });
  fireEvent.click(outside);
  await waitFor(() => expect(list).not.toBeInTheDocument());
  expect(document.activeElement).toBe(document.body);

  setValues(['A']);

  expect(document.activeElement).toBe(document.body);
});

it('leaves focus on the page when +n lost it before fewer applied chips remove +n', () => {
  const { setValues } = mountAppliedChips(['A', 'B', 'C']);
  const more = screen.getByRole('button', { name: '+2' });
  more.focus();
  act(() => more.blur());

  setValues(['A']);

  expect(document.activeElement).toBe(document.body);
});

it('leaves focus on the page after a measured +n removal once the restored chip loses it', () => {
  const { setValues } = mountAppliedChips(['A', 'B', 'C']);
  screen.getByRole('button', { name: '+2' }).focus();
  setValues(['A', 'B']);
  const exposed = screen.getByRole('button', { name: '설비 B' });
  expect(exposed).toHaveFocus();
  act(() => exposed.blur());

  setValues(['A']);

  expect(document.activeElement).toBe(document.body);
});

it('moves focus from +n to the exposed chip when fewer applied chips all fit after measuring', () => {
  const { setValues } = mountAppliedChips(['A', 'B', 'C']);
  screen.getByRole('button', { name: '+2' }).focus();

  setValues(['A', 'B']);

  expect(screen.queryByRole('button', { name: /^\+/ })).toBeNull();
  expect(screen.getByRole('button', { name: '설비 B' })).toHaveFocus();
});

it('keeps focus on an external field across an applied chip exchange', async () => {
  const exchange = mountAppliedChipExchange(true);
  const field = screen.getByRole('textbox', { name: 'Outside field' });
  await userEvent.click(field);
  expect(field).toHaveFocus();

  exchange(false);

  expect(screen.queryByRole('button', { name: '+2' })).toBeNull();
  expect(field).toHaveFocus();
});

it('keeps applied page metadata through global and page drafts, Apply and a same-count route change', async () => {
  function Page() {
    const { global, pageParams } = usePlatform();
    const query = useQueryDraft();
    const items = (value: string) => [{ key: 'grain', label: '집계', value }];
    const applied = pageParams('grain')[0] ?? '시간';
    const value = new Map(query.draft.page).get('grain') ?? (query.draft.global.from === global.from ? applied : '일');
    return <PlatformPage layout="fill" contextExtension={<Parameters />} queryBarExtension={{ pageSummary: items(value), appliedPageSummary: items(applied) }}>
      <Workspace />
    </PlatformPage>;
  }
  mount({ page: <Page /> });
  const lane = () => within(document.querySelector<HTMLElement>('[data-context-chip-lane]')!);
  expect(lane().getByRole('button', { name: '집계 시간' })).toBeVisible();
  const chipCount = lane().getAllByRole('button').length;
  act(() => draft.setDraftGlobal({ from: '2026-09-24T09:00:00' }));
  expect(lane().getByRole('button', { name: '집계 시간' })).toBeVisible();
  act(() => draft.setDraftPage({ grain: '일' }));
  expect(lane().getByRole('button', { name: /^집계 시간/ })).toBeVisible();
  expect(lane().queryByRole('button', { name: /^집계 일/ })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  await userEvent.click(screen.getByRole('button', { name: '편집기 고정' }));
  const pinned = screen.getByRole('button', { name: '편집기 고정 해제' }).closest('section')!;
  await userEvent.click(within(pinned).getByRole('button', { name: '적용' }));
  expect(await lane().findByRole('button', { name: '집계 일' })).toBeVisible();
  expect(pinned).toBeVisible();
  expect(screen.queryByRole('region', { name: '적용된 조회 조건' })).toBeNull();
  act(() => {
    window.history.pushState(null, '', `/alternate${period}&grain=주`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(await lane().findByRole('button', { name: '집계 주' })).toBeVisible();
  expect(lane().queryByRole('button', { name: '집계 일' })).toBeNull();
  expect(lane().getAllByRole('button')).toHaveLength(chipCount);
  expect(pinned).not.toBeInTheDocument();
});

it('keeps the legacy page-condition disclosure for draft-only metadata', () => {
  function Page() {
    const query = useQueryDraft();
    const draftSummary = [{ key: 'grain', label: '집계', value: query.draft.global.from === '2026-09-24T09:00:00' ? '일' : '시간' }];
    return <PlatformPage layout="fill" contextExtension={<Parameters />} queryBarExtension={{ pageSummary: draftSummary }}><Workspace /></PlatformPage>;
  }
  mount({ page: <Page /> });
  act(() => draft.setDraftGlobal({ from: '2026-09-24T09:00:00' }));
  expect(screen.getByRole('button', { name: /페이지 조건.*집계 일/ })).toBeVisible();
  expect(document.querySelector('[data-context-chip-lane]')).toBeNull();
});

it('uses a draft filter bar’s applied chips when the extension has no summary', async () => {
  function Filters() {
    const query = useQueryDraft();
    const value = new Map(query.draft.page).get('grain') ?? '시간';
    return <PageFilterBar mode="draft" label="집계" collapsible preferenceKey="draft-parameters"
      summaryItems={[{ key: 'grain', label: '집계', value }]}
      appliedChips={[{ key: 'grain', label: '집계', value: '시간' }]}
      fields={[{ key: 'grain', kind: 'text', label: '집계', value, onValueChange: grain => query.setDraftPage({ grain }) }]} />;
  }
  mount({ page: <PlatformPage layout="fill" contextExtension={<Filters />}><Workspace /></PlatformPage> });
  const chip = screen.getByRole('button', { name: '집계 시간' });
  await userEvent.click(chip);
  fireEvent.change(within(screen.getByRole('dialog', { name: '페이지 조건' })).getByRole('textbox', { name: '집계' }), { target: { value: '일' } });
  await userEvent.keyboard('{Escape}');
  expect(chip).toHaveAccessibleName(/^집계 시간/);
  expect(screen.queryByRole('button', { name: /^집계 일/ })).toBeNull();
});

it('keeps focus on the query disclosure when apply switches the bar form while reading (#4819)', async () => {
  function ReloadingPage() {
    const [reading, setReading] = useState(false);
    return <PlatformPage layout="fill" queryResult={done}>
      <button type="button" onClick={() => setReading(true)}>start-read</button>
      <button type="button" onClick={() => setReading(false)}>finish-read</button>
      {reading ? <p>loading</p> : <Workspace />}
    </PlatformPage>;
  }
  mount({ page: <ReloadingPage /> });
  const user = userEvent.setup();
  const handle = screen.getByRole('button', { name: '조회 조건 펼치기' });
  handle.focus();
  await user.keyboard('{Enter}');
  const dialog = await screen.findByRole('dialog', { name: '조회 조건' });
  fireEvent.change(within(dialog).getByLabelText('시작일'), { target: { value: '2026-09-24' } });
  const applyButton = within(dialog).getByRole('button', { name: '적용' });
  applyButton.focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull());
  expect(screen.getByRole('button', { name: '조회 조건 펼치기' })).toHaveFocus();

  // Simulate the page unmounting and remounting its workspace bar while reading (workspace true -> false -> true).
  fireEvent.click(screen.getByRole('button', { name: 'start-read' }));
  fireEvent.click(screen.getByRole('button', { name: 'finish-read' }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(screen.getByRole('button', { name: '조회 조건 펼치기' })).toHaveFocus();
});

it('does not steal focus moved elsewhere when the query bar switches form (#4819)', async () => {
  function ReloadingPage() {
    const [reading, setReading] = useState(false);
    return <PlatformPage layout="fill" queryResult={done}>
      <button type="button">outside</button>
      <button type="button" onClick={() => setReading(true)}>start-read</button>
      <button type="button" onClick={() => setReading(false)}>finish-read</button>
      {reading ? <p>loading</p> : <Workspace />}
    </PlatformPage>;
  }
  mount({ page: <ReloadingPage /> });
  const outside = screen.getByRole('button', { name: 'outside' });
  outside.focus();
  fireEvent.click(screen.getByRole('button', { name: 'start-read' }));
  fireEvent.click(screen.getByRole('button', { name: 'finish-read' }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(outside).toHaveFocus();
});

it('yields delayed close autofocus when focus moves elsewhere after the workspace popover closes (#4819)', () => {
  vi.useFakeTimers();
  try {
    mount({ page: <PlatformPage layout="fill" queryResult={done}>
      <button type="button">outside</button>
      <Workspace />
    </PlatformPage> });
    const handle = screen.getByRole('button', { name: '조회 조건 펼치기' });
    fireEvent.click(handle);
    const dialog = screen.getByRole('dialog', { name: '조회 조건' });
    fireEvent.change(within(dialog).getByLabelText('시작일'), { target: { value: '2026-09-24' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '적용' }));
    expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
    const outside = screen.getByRole('button', { name: 'outside' });
    outside.focus();
    expect(outside).toHaveFocus();
    act(() => { vi.runOnlyPendingTimers(); });
    expect(outside).toHaveFocus();
  } finally {
    vi.useRealTimers();
  }
});

it('shows the short period chip when full does not fit, keeps full title/name and focus, and is stable across 1px borders (#5059)', async () => {
  const fullValue = '2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)';
  const shortValue = '09-25 09:00 ~ 09-26 09:00';
  const fullLabel = `기간 ${fullValue}`;
  const shortLabel = `기간 ${shortValue}`;
  const measure = mockMeasuredLane(290, text => {
    if (text.startsWith('+')) return 30;
    if (text.includes('2026-')) return 260;
    if (text.startsWith('기간 ')) return 160;
    return 60;
  });
  mount();
  const lane = document.querySelector<HTMLElement>('[data-context-chip-lane]')!;
  const chip = within(lane).getByRole('button', { name: fullLabel });
  expect(chip).toHaveTextContent(fullLabel);
  expect(chip).toHaveAttribute('title', fullLabel);
  expect(chip).toHaveAccessibleName(fullLabel);

  chip.focus();
  const expectAt = (width: number, state: 'full' | 'short' | 'folded') => {
    measure.resize(lane, width);
    if (state === 'folded') {
      expect(within(lane).queryByRole('button', { name: fullLabel })).toBeNull();
      expect(within(lane).getByRole('button', { name: '+3' })).toBeVisible();
    } else {
      const current = within(lane).getByRole('button', { name: fullLabel });
      expect(current).toHaveTextContent(state === 'full' ? fullLabel : shortLabel);
      expect(current).toHaveAttribute('title', fullLabel);
      expect(current).toHaveAccessibleName(fullLabel);
    }
  };

  expectAt(289, 'short');
  expect(within(lane).getByRole('button', { name: fullLabel })).toBe(chip);
  expect(chip).toHaveFocus();
  expectAt(290, 'full');
  expect(within(lane).getByRole('button', { name: fullLabel })).toBe(chip);
  expect(chip).toHaveFocus();
  expectAt(289, 'short');
  expect(within(lane).getByRole('button', { name: fullLabel })).toBe(chip);
  expect(chip).toHaveFocus();

  expectAt(190, 'short');
  expectAt(189, 'folded');
  await userEvent.click(within(lane).getByRole('button', { name: '+3' }));
  const list = await screen.findByRole('dialog', { name: '나머지 조건' });
  expect(within(list).getByRole('group', { name: fullLabel })).toHaveTextContent(fullValue);
  await userEvent.keyboard('{Escape}');

  expectAt(190, 'short');
  expectAt(289, 'short');
  expectAt(290, 'full');
});

it('folds another-year Apply period into +n instead of shortening it (#5059)', () => {
  mockMeasuredLane(250, text => {
    if (text.startsWith('+')) return 30;
    if (text.includes('2025-')) return 260;
    if (text.startsWith('기간 ')) return 160;
    return 60;
  });
  const menu = { id: 'home', primary: true, path: '/', group: groupId('overview'), label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, query: { mode: 'apply' as const }, pageType: 'analysis' as const, pageKeys: ['grain'], features };
  const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), space: spaceId('mars'), label: { ko: '개요', en: 'Overview' }, icon: House }], menus: [menu] });
  window.history.replaceState(null, '', '/?from=2025-09-25T09:00:00&to=2025-09-26T09:00:00');
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', 'true');
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} slots={{ contextBar: <GlobalContextBar /> }}>
    <PlatformPage layout="fill" contextExtension={<Parameters />} queryBarExtension={{ pageSummary: summary, appliedPageSummary: summary }} queryResult={done}><Workspace /></PlatformPage>
  </PlatformProvider></I18nProvider>);
  const lane = document.querySelector<HTMLElement>('[data-context-chip-lane]')!;
  expect(within(lane).queryByRole('button', { name: /^기간 / })).toBeNull();
  expect(within(lane).getByRole('button', { name: '+2' })).toBeVisible();
});

it.each([
  ['of the server year', '2025', '2025-12-31T00:00:00', true],
  ['of the browser year', '2026', '2025-12-31T00:00:00', false],
  ['without a server time', '2025', null, false],
  ['of the browser year without a server time', '2026', null, false],
] as const)('takes the current year of an Apply period from the server, not from the browser: a period %s (#5059)', (_case, year, reference, short) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T00:00:00') });
  onTestFinished(() => { vi.useRealTimers(); });
  mockMeasuredLane(250, text => {
    if (text.startsWith('+')) return 30;
    if (/20\d\d-/.test(text)) return 260;
    if (text.startsWith('기간 ')) return 160;
    return 60;
  });
  const menu = { id: 'home', primary: true, path: '/', group: groupId('overview'), label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House, permission: 'platform:view' as const, requiresScope: false, context: { ...noContext, time: 'apply' as const }, query: { mode: 'apply' as const }, pageType: 'analysis' as const, pageKeys: ['grain'], features };
  const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), space: spaceId('mars'), label: { ko: '개요', en: 'Overview' }, icon: House }], menus: [menu] });
  window.history.replaceState(null, '', `/?from=${year}-09-25T09:00:00&to=${year}-09-26T09:00:00`);
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', 'true');
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session, defaultRangeTo: () => reference })} slots={{ contextBar: <GlobalContextBar /> }}>
    <PlatformPage layout="fill" contextExtension={<Parameters />} queryBarExtension={{ pageSummary: summary, appliedPageSummary: summary }} queryResult={done}><Workspace /></PlatformPage>
  </PlatformProvider></I18nProvider>);
  const lane = document.querySelector<HTMLElement>('[data-context-chip-lane]')!;
  expect(within(lane).queryByRole('button', { name: /^기간 / })?.textContent ?? null).toBe(short ? '기간 09-25 09:00 ~ 09-26 09:00' : null);
});
