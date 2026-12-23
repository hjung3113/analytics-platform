import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterAll, afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { PaneScreenProvider } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testMenu, testSpace } from '@ap/kernel/testing';
import { Dialog, DialogContent, DialogTitle, InfoTip, RadioGroup, RadioGroupItem, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ap/ui';
import { PlatformPage } from '../PlatformPage';
import { WorkspaceQueryBarRow } from '../WorkspaceQueryBar';
import { PageFilterBar } from '../../filters/PageFilterBar';
import { useReportQueryBarStatus } from '../../filters/QueryBarStatus';
import { PanelWorkspace } from '../../workspace/PanelWorkspace';
import { installResizeObserver } from '../../dock/__tests__/harness';

const observer = installResizeObserver();
afterAll(() => observer.restore());

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  observer.resize(1200, 600);
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, path: '/',
    label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House,
    permission: 'platform:view', requiresScope: false,
    context: { ...noContext, time: 'apply' }, query: { mode: 'apply' },
    features: { export: false, savedView: false, annotate: false, compare: false },
    pageType: 'analysis', pageKeys: [],
  }],
});

function MockQueryBar({ folded = true }: { folded?: boolean }) {
  useReportQueryBarStatus({ folded, editing: false, reasonKeys: [] });
  const [pinTarget, setPinTarget] = useState<HTMLDivElement | null>(null);
  return <>
    <section aria-label="조회 조건">
      <WorkspaceQueryBarRow render={active => active
        ? <WorkspaceQueryBarRow line={{
            query: [], queryOpen: false, queryEditorId: 'q', onQueryChip: () => {}, queryHandle: <button type="button">조회</button>,
            actions: null, pinnedTarget: pinTarget, chip: { query: '', page: '' },
          }} />
        : <WorkspaceQueryBarRow />} />
    </section>
    <div ref={setPinTarget} />
  </>;
}

function StatefulExtension() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  return <div>
    <label>
      메모
      <input type="text" value={draft} onChange={event => setDraft(event.target.value)} />
    </label>
    <button type="button" onClick={() => setOpen(true)}>페이지 모달 열기</button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>페이지 조건 모달</DialogTitle>
        <button type="button" onClick={() => setOpen(false)}>모달 닫기</button>
      </DialogContent>
    </Dialog>
  </div>;
}

function Workspace() {
  return <PanelWorkspace persistKey="ext-stability" label={{ ko: '작업 영역', en: 'Workspace' }} initialPreset="default" initialMode="fit"
    panels={[{ id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>chart</p> }]}
    presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['chart'] } }]} />;
}

function renderLateWorkspacePage({ folded = true }: { folded?: boolean } = {}) {
  const adapter = testAdapter();
  const slots = { contextBar: <MockQueryBar folded={folded} /> };
  const page = (show: boolean) =>
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter} slots={slots}>
        <PlatformPage layout="fill" contextExtension={<StatefulExtension />}
          queryBarExtension={{ appliedPageSummary: [{ key: 'grain', label: '집계', value: '시간' }] }}>
          {show ? <Workspace /> : <div role="status">loading</div>}
        </PlatformPage>
      </PlatformProvider>
    </I18nProvider>;
  const { rerender } = render(page(false));
  return { mountWorkspace: (show: boolean) => rerender(page(show)) };
}

it('keeps the same page-conditions modal and restores its opener across both toolbar swaps', async () => {
  vi.useFakeTimers();
  const { mountWorkspace } = renderLateWorkspacePage();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /페이지 조건/ })); });
  const modalTrigger = screen.getByRole('button', { name: '페이지 모달 열기' });
  for (const show of [true, false]) {
    modalTrigger.focus();
    await act(async () => {
      fireEvent.click(modalTrigger);
      await vi.advanceTimersByTimeAsync(0);
    });
    const modal = screen.getByRole('dialog', { name: '페이지 조건 모달' });
    const close = within(modal).getByRole('button', { name: '모달 닫기' });
    expect(close).toHaveFocus();

    await act(async () => {
      mountWorkspace(show);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(Boolean(document.querySelector('[data-workspace-toolbar]'))).toBe(show);
    expect(modalTrigger.isConnected).toBe(true);
    expect(screen.getByRole('dialog', { name: '페이지 조건 모달' })).toBe(modal);
    expect(close).toHaveFocus();
    expect(screen.queryByRole('dialog', { name: '페이지 조건' })).toBeNull();

    // Escape belongs to the modal. Once it closes, the incoming editor restores the opener.
    await act(async () => {
      fireEvent.keyDown(close, { key: 'Escape' });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByRole('dialog', { name: '페이지 조건 모달' })).toBeNull();
    const pageEditor = screen.getByRole('region', { name: '페이지 조건' });
    expect(within(pageEditor).getByRole('button', { name: '페이지 모달 열기' })).toBe(modalTrigger);
    expect(modalTrigger).toHaveFocus();
  }
});

it('keeps contextExtension DOM node, typed input state and focus across registration and unregistration', async () => {
  vi.useFakeTimers();
  const { mountWorkspace } = renderLateWorkspacePage();

  // Open the legacy page-condition popover, type into the input, and keep focus on it.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /페이지 조건/ })); });
  const input = screen.getByRole('textbox', { name: '메모' });
  input.focus();
  await act(async () => {
    fireEvent.change(input, { target: { value: '교체 전 입력' } });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(input).toHaveValue('교체 전 입력');
  expect(input).toHaveFocus();

  // Workspace registers late: the inline editor retains the input without pinning.
  await act(async () => {
    mountWorkspace(true);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(input.isConnected).toBe(true);
  const lineEditor = screen.getByRole('region', { name: '페이지 조건' });
  expect.soft(within(lineEditor).queryByRole('button', { name: '편집기 고정' })).toBeInTheDocument();
  expect(lineEditor).toBeVisible();
  expect(within(lineEditor).getByRole('textbox', { name: '메모' })).toBe(input);
  expect(input).toHaveValue('교체 전 입력');
  expect(input).toHaveFocus();

  // Edit again inside LineEditor, then unregister the workspace: same node, value, and focus survive back to PageContextHead.
  await act(async () => {
    fireEvent.change(input, { target: { value: '교체 후 입력' } });
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    mountWorkspace(false);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();
  const headEditor = screen.getByRole('region', { name: '페이지 조건' });
  expect.soft(within(headEditor).queryByRole('button', { name: '편집기 고정' })).toBeInTheDocument();
  expect(headEditor).toBeVisible();
  expect(within(headEditor).getByRole('textbox', { name: '메모' })).toBe(input);
  expect(input).toHaveValue('교체 후 입력');
  expect(input).toHaveFocus();
});

const pageEditorName = '페이지 조건';
const openPageEditor = () => fireEvent.click(screen.getByRole('button', { name: /^페이지 조건/ }));

function renderExtensionPage(initialExtension: ReactNode, {
  workspace, folded = true, contextBar = <MockQueryBar folded={folded} />,
}: { workspace: boolean; folded?: boolean; contextBar?: ReactNode }) {
  const adapter = testAdapter();
  const slots = { contextBar };
  const page = (show: boolean, extension: ReactNode) => <I18nProvider>
    <PlatformProvider registry={registry} adapter={adapter} slots={slots}>
      <PlatformPage layout="fill" contextExtension={extension} contextNotes={['페이지 안내']}
        queryBarExtension={{ appliedPageSummary: [{ key: 'grain', label: '집계', value: '시간' }] }}>
        {show ? <Workspace /> : <div role="status">loading</div>}
      </PlatformPage>
    </PlatformProvider>
  </I18nProvider>;
  const { rerender } = render(page(workspace, initialExtension));
  return (show: boolean, extension = initialExtension) => rerender(page(show, extension));
}

it('keeps an open Select above the page editor when the toolbar unregisters', async () => {
  if (typeof HTMLElement.prototype.scrollIntoView !== 'function') {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'); });
  }
  const user = userEvent.setup();
  const update = renderExtensionPage(<Select defaultValue="hour">
    <SelectTrigger aria-label="집계 단위"><SelectValue /></SelectTrigger>
    <SelectContent><SelectItem value="hour">시간</SelectItem></SelectContent>
  </Select>, { workspace: true });
  openPageEditor();
  const select = screen.getByRole('combobox', { name: '집계 단위' });
  select.focus();
  await user.keyboard('{ArrowDown}');
  const list = screen.getByRole('listbox');
  const option = within(list).getByRole('option', { name: '시간' });
  expect(option).toHaveFocus();

  update(false);
  expect(screen.getByRole('listbox')).toBe(list);
  expect(screen.queryByRole('dialog', { name: pageEditorName, hidden: true })).toBeNull();
  expect(option).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(select).toBeVisible();
  expect(select).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(select).not.toBeVisible();
  expect(screen.getByRole('button', { name: /^페이지 조건/ })).toHaveFocus();
});

function HideableDialogExtension() {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>대화상자 열기</button>
    {createPortal(<div role="dialog" aria-label="숨길 수 있는 대화상자" hidden={!open}>
      <button ref={node => { if (open) node?.focus(); }} type="button" onClick={() => setOpen(false)}>숨기기</button>
    </div>, document.body)}
  </>;
}

it('keeps the editor visible when an owned dialog closes by becoming hidden', () => {
  const update = renderExtensionPage(<HideableDialogExtension />, { workspace: false });
  openPageEditor();
  const opener = screen.getByRole('button', { name: '대화상자 열기' });
  fireEvent.pointerDown(opener);
  fireEvent.click(opener);
  const dialog = screen.getByRole('dialog', { name: '숨길 수 있는 대화상자' });
  const hide = within(dialog).getByRole('button', { name: '숨기기' });
  expect(hide).toHaveFocus();

  update(true);
  expect(hide).toHaveFocus();
  fireEvent.click(hide);
  expect(dialog).not.toBeVisible();
  expect(opener).toBeVisible();
  expect(screen.queryByRole('dialog', { name: pageEditorName })).toBeNull();
});

it.each([true, false])('keeps the editor closed after Escape and the next flip (workspace initially %s)', async workspace => {
  const user = userEvent.setup();
  const update = renderExtensionPage(<StatefulExtension />, { workspace });
  openPageEditor();
  const input = screen.getByRole('textbox', { name: '메모' });
  input.focus();
  await user.keyboard('{Escape}');
  expect(input).not.toBeVisible();

  update(!workspace);
  expect(input).not.toBeVisible();
  expect(screen.queryByRole('dialog', { name: pageEditorName })).toBeNull();
});

it('starts a replacement extension closed when notes keep the conditions line mounted', () => {
  const update = renderExtensionPage(<StatefulExtension />, { workspace: true });
  openPageEditor();
  expect(screen.getByRole('textbox', { name: '메모' })).toBeVisible();
  update(true, null);
  update(true, <button type="button">새 페이지 조건</button>);
  expect(screen.queryByRole('button', { name: '새 페이지 조건' })).toBeNull();
  openPageEditor();
  expect(screen.getByRole('button', { name: '새 페이지 조건' })).toBeVisible();
});

it.each([true, false])('keeps a pointer-only interaction in an owned portal (workspace initially %s)', async workspace => {
  const user = userEvent.setup();
  const update = renderExtensionPage(<>
    <p>페이지 조건 내용</p>
    {createPortal(<div>포털 내용</div>, document.body)}
  </>, { workspace });
  await user.click(screen.getByRole('button', { name: /^페이지 조건/ }));
  const editor = screen.getByRole('dialog', { name: pageEditorName });
  expect(within(editor).getByText('페이지 조건 내용')).toBeVisible();

  await user.click(screen.getByText('포털 내용'));
  expect(editor).toBeVisible();
  update(!workspace);
  expect(screen.queryByRole('dialog', { name: pageEditorName })).toBeNull();
  expect(within(screen.getByRole('region', { name: pageEditorName })).getByText('페이지 조건 내용')).toBeVisible();
});

it('keeps the focused filter expanded when the workspace falls back to an inline head and closes with Escape after unpinning', async () => {
  const user = userEvent.setup();
  const update = renderExtensionPage(<PageFilterBar collapsible defaultCollapsed preferenceKey="test" label="필터" summaryItems={[]}
    fields={[{ key: 'note', kind: 'text', label: '메모', value: '입력', onValueChange: () => {} }]} />,
  { workspace: true, folded: false });
  openPageEditor();
  const input = screen.getByRole('textbox', { name: '메모' });
  input.focus();
  update(false);
  expect(input).toBeVisible();
  expect(input).toHaveFocus();

  const inline = screen.getByRole('region', { name: pageEditorName });
  await user.click(within(inline).getByRole('button', { name: '편집기 고정' }));
  const unpin = within(inline).getByRole('button', { name: '편집기 고정 해제' });
  await user.click(unpin);
  expect.soft(within(inline).queryByRole('button', { name: '편집기 고정' })).toHaveFocus();

  await user.keyboard('{Escape}');
  expect.soft(screen.queryByRole('button', { name: '페이지 머리 접기' })).not.toBeInTheDocument();
  expect.soft(screen.queryByRole('button', { name: '페이지 머리 펼치기' })).toHaveFocus();
});

function QueryBarWithoutPinnedTarget() {
  useReportQueryBarStatus({ folded: true, editing: false, reasonKeys: [] });
  return <section aria-label="조회 조건">
    <WorkspaceQueryBarRow render={active => active
      ? <WorkspaceQueryBarRow line={{
          query: [], queryOpen: false, queryEditorId: 'q', onQueryChip: () => {}, queryHandle: <button type="button">조회</button>,
          actions: null, chip: { query: '', page: '' },
        }} />
      : <WorkspaceQueryBarRow />} />
  </section>;
}

it('retains the unpinned editor below the chip row when the host omits pinnedTarget', async () => {
  const user = userEvent.setup();
  const update = renderExtensionPage(<StatefulExtension />, { workspace: false, contextBar: <QueryBarWithoutPinnedTarget /> });
  openPageEditor();
  const input = within(screen.getByRole('dialog', { name: pageEditorName })).getByRole('textbox', { name: '메모' });
  await user.type(input, 'draft');
  expect(input).toHaveFocus();

  update(true);
  const chipRow = screen.getByRole('region', { name: '조회 조건' }).querySelector('[data-workspace-query-row]');
  const inline = screen.getByRole('region', { name: pageEditorName });
  expect.soft(within(inline).queryByRole('button', { name: '편집기 고정' })).toBeInTheDocument();
  expect(chipRow).toBeInTheDocument();
  expect(chipRow).not.toContainElement(inline);
  expect(chipRow?.nextElementSibling).toContainElement(inline);
  expect(within(inline).getByRole('textbox', { name: '메모' })).toBe(input);
  expect(input).toHaveValue('draft');
  expect(input).toHaveFocus();
});

it.each([true, false])('pins a retained editor only on request (workspace initially %s)', async workspace => {
  const user = userEvent.setup();
  const update = renderExtensionPage(<StatefulExtension />, { workspace });
  openPageEditor();
  const input = within(screen.getByRole('dialog', { name: pageEditorName })).getByRole('textbox', { name: '메모' });
  await user.type(input, 'draft');
  update(!workspace);

  const inline = screen.getByRole('region', { name: pageEditorName });
  const pin = within(inline).getByRole('button', { name: '편집기 고정' });
  const disclosure = screen.getByRole('button', { name: /^페이지 조건/ });
  expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  expect(disclosure).toHaveAttribute('aria-haspopup', 'false');
  expect(input).toHaveFocus();

  fireEvent.click(pin);
  expect(within(inline).getByRole('button', { name: '편집기 고정 해제' })).toBe(pin);
  expect(within(inline).getByRole('textbox', { name: '메모' })).toBe(input);
  expect(input).toHaveValue('draft');
  expect(input).toHaveFocus();

  await user.keyboard('{Escape}');
  expect(disclosure).toHaveFocus();
  expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  expect(disclosure).toHaveAttribute('aria-haspopup', 'dialog');
  openPageEditor();
  expect(within(screen.getByRole('dialog', { name: pageEditorName })).getByRole('textbox', { name: '메모' })).toBe(input);
});

it.each([
  { surface: 'page head', workspace: false },
  { surface: 'workspace line', workspace: true },
])('marks the retained and pinned inline editors exclusively on the $surface', async ({ workspace }) => {
  const user = userEvent.setup();
  const update = renderExtensionPage(<StatefulExtension />, { workspace: !workspace });
  openPageEditor();
  await user.type(within(screen.getByRole('dialog', { name: pageEditorName })).getByRole('textbox', { name: '메모' }), 'draft');
  update(workspace);

  expect(Boolean(document.querySelector('[data-workspace-toolbar]'))).toBe(workspace);
  const retained = screen.getByRole('region', { name: pageEditorName });
  expect(retained).toHaveAttribute('data-context-editor-retained');
  expect(retained).not.toHaveAttribute('data-context-editor-pinned');

  fireEvent.click(within(retained).getByRole('button', { name: '편집기 고정' }));
  const pinned = screen.getByRole('region', { name: pageEditorName });
  expect(pinned).toHaveAttribute('data-context-editor-pinned');
  expect(pinned).not.toHaveAttribute('data-context-editor-retained');
});

it('closes the retained workspace editor with its close control and reopens a popover', async () => {
  const user = userEvent.setup();
  const update = renderExtensionPage(<StatefulExtension />, { workspace: false });
  openPageEditor();
  const input = screen.getByRole('textbox', { name: '메모' });
  await user.type(input, 'draft');
  update(true);

  const inline = screen.getByRole('region', { name: pageEditorName });
  await user.click(within(inline).getByRole('button', { name: '닫기' }));
  expect(input).not.toBeVisible();
  expect(screen.getByRole('button', { name: /^페이지 조건/ })).toHaveFocus();
  openPageEditor();
  expect(within(screen.getByRole('dialog', { name: pageEditorName })).getByRole('textbox', { name: '메모' })).toBe(input);
});

it('advertises a dialog only when the head disclosure can open a popover', async () => {
  const user = userEvent.setup();
  const update = renderExtensionPage(<StatefulExtension />, { workspace: true });
  openPageEditor();
  const input = screen.getByRole('textbox', { name: '메모' });
  input.focus();

  update(false);
  const disclosure = screen.getByRole('button', { name: /^페이지 조건/ });
  expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  expect(disclosure).toHaveAttribute('aria-haspopup', 'false');
  await user.keyboard('{Escape}');
  expect(disclosure).toHaveAttribute('aria-haspopup', 'dialog');
});

it.each([
  ['Scope', '/analysis/first?v=1&scopeId=S2'],
  ['route params', '/analysis/second?v=1&scopeId=S1'],
])('discards the temporary page editor when %s changes on the same menu', async (_change, address) => {
  const menu = testMenu({
    id: 'analysis', primary: false, path: '/analysis/:id', pageType: 'analysis',
    context: { ...noContext, time: 'apply' }, query: { mode: 'apply' },
  });
  const screenRegistry = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: groupId('overview'), label: menu.label, icon: House, space: spaceId('mars') }],
    menus: [testMenu(), menu],
  });
  window.history.replaceState(null, '', '/analysis/first?v=1&scopeId=S1');
  render(<I18nProvider>
    <PlatformProvider registry={screenRegistry} adapter={testAdapter()} slots={{ contextBar: <MockQueryBar /> }}>
      <PlatformPage layout="fill" contextExtension={<StatefulExtension />}
        queryBarExtension={{ appliedPageSummary: [{ key: 'grain', label: '집계', value: '시간' }] }}>
        <p>Analysis results</p>
      </PlatformPage>
    </PlatformProvider>
  </I18nProvider>);

  openPageEditor();
  const previous = screen.getByRole('textbox', { name: '메모' });
  fireEvent.change(previous, { target: { value: 'previous screen' } });
  expect(previous).toHaveValue('previous screen');

  await act(async () => {
    window.history.pushState(null, '', address);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(screen.queryByRole('textbox', { name: '메모' })).toBeNull();
  expect(previous.isConnected).toBe(false);
  openPageEditor();
  expect(screen.getByRole('textbox', { name: '메모' })).toHaveValue('');
});

it('closes the keyboard-opened workspace page editor on the first Escape when its content starts with an info tip', async () => {
  const user = userEvent.setup();
  renderExtensionPage(<div>
    <span>집계 단위 <InfoTip label="설명">이 화면의 집계 단위입니다.</InfoTip></span>
    <RadioGroup aria-label="집계 단위" defaultValue="day">
      <label><RadioGroupItem value="hour" />시</label>
      <label><RadioGroupItem value="day" />일</label>
    </RadioGroup>
  </div>, { workspace: true });
  const disclosure = screen.getByRole('button', { name: /^페이지 조건/ });
  disclosure.focus();
  await user.keyboard('{Enter}');
  await screen.findByRole('dialog', { name: pageEditorName });
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: pageEditorName })).toBeNull();
  expect(disclosure).toHaveFocus();
});

it('sends the click of a press on the page head button while the workspace registers (#4611)', async () => {
  vi.useFakeTimers();
  const { mountWorkspace } = renderLateWorkspacePage({ folded: false });
  const expand = screen.getByRole('button', { name: '페이지 머리 펼치기' });
  const clicked = vi.fn();
  expand.addEventListener('click', clicked);
  fireEvent(expand, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  await act(async () => { mountWorkspace(true); await vi.advanceTimersByTimeAsync(0); });
  // A browser sends the click only to a button that is still there at the release.
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(expand.isConnected).toBe(true);
  fireEvent(expand, new MouseEvent('pointerup', { bubbles: true, button: 0 }));
  expect(expand.isConnected).toBe(true);
  fireEvent.click(expand);
  expect(clicked).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(document.querySelector('[data-page-head]')).toBeNull();
  expect(screen.getByRole('button', { name: /^페이지 조건/ })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('button', { name: '닫기' })).toHaveFocus();
});

const headKey = 'platform:page-head-collapsed:v1:u1:home';
const lineTrigger = () => screen.getByRole('button', { name: /^페이지 조건/ });

/** An Apply page whose unfolded query bar leaves the page head in the page until the workspace registers. */
function renderHeadPage({ issues, screens = registry }: { issues?: { key: string; label: string; reason: string }[]; screens?: typeof registry } = {}) {
  const adapter = testAdapter();
  const page = (show: boolean, folded: boolean) => <>
    <I18nProvider><PlatformProvider registry={screens} adapter={adapter} slots={{ contextBar: <MockQueryBar folded={folded} /> }}>
      <PlatformPage layout="fill" contextExtension={<StatefulExtension />}
        queryBarExtension={{ appliedPageSummary: [{ key: 'grain', label: '집계', value: '시간' }], issues }}>
        {show ? <Workspace /> : <div role="status">loading</div>}
      </PlatformPage>
    </PlatformProvider></I18nProvider>
    <button type="button">화면 밖 버튼</button>
  </>;
  const { rerender } = render(page(false, false));
  return (show: boolean, { folded = false }: { folded?: boolean } = {}) => {
    rerender(page(show, folded));
    expect(Boolean(document.querySelector('[data-workspace-toolbar]'))).toBe(show);
  };
}

it.each([
  { focus: '페이지 머리 접기', next: '닫기' },
  { focus: '페이지 모달 열기', next: '페이지 모달 열기' },
  { focus: '화면 밖 버튼', next: '화면 밖 버튼' },
])('keeps a page head the person opened open when the workspace registers, with focus from «$focus» on «$next» (#4615)', async ({ focus, next }) => {
  const user = userEvent.setup();
  const register = renderHeadPage();
  await user.click(screen.getByRole('button', { name: '페이지 머리 펼치기' }));
  const input = screen.getByRole('textbox', { name: '메모' });
  screen.getByRole('button', { name: focus }).focus();
  const stored = JSON.stringify(Object.entries(localStorage));

  register(true);
  const editor = screen.getByRole('region', { name: pageEditorName });
  expect(editor).toHaveAttribute('data-context-editor-retained');
  expect(within(editor).getByRole('textbox', { name: '메모' })).toBe(input);
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('button', { name: next })).toHaveFocus();
  expect(JSON.stringify(Object.entries(localStorage))).toBe(stored);
});

it.each([
  { from: 'no stored preference', stored: null, issues: undefined, control: '페이지 머리 펼치기' },
  { from: 'a stored open preference', stored: 'false', issues: undefined, control: '페이지 머리 접기' },
  { from: 'an invalid page key', stored: null, issues: [{ key: 'grain', label: '집계', reason: '잘못된 값' }], control: '페이지 머리 접기' },
])('starts the conditions line closed when the person did not open the head: $from (#4615)', ({ stored, issues, control }) => {
  if (stored !== null) localStorage.setItem(headKey, stored);
  const register = renderHeadPage({ issues });
  screen.getByRole('button', { name: control }).focus();

  register(true);
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('region', { name: pageEditorName })).toBeNull();
  expect(lineTrigger()).toHaveFocus();
  expect(localStorage.getItem(headKey)).toBe(stored);
});

it('does not carry a page head the person opened and closed again (#4615)', async () => {
  const user = userEvent.setup();
  const register = renderHeadPage();
  await user.click(screen.getByRole('button', { name: '페이지 머리 펼치기' }));
  await user.click(screen.getByRole('button', { name: '페이지 머리 접기' }));
  register(true);
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'false');
});

it('does not carry an opened page head to another page of the menu (#4615)', async () => {
  const menu = testMenu({
    id: 'analysis', primary: false, path: '/analysis/:id', pageType: 'analysis',
    context: { ...noContext, time: 'apply' }, query: { mode: 'apply' },
  });
  const user = userEvent.setup();
  window.history.replaceState(null, '', '/analysis/first?v=1&scopeId=S1');
  const register = renderHeadPage({ screens: createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [testMenu(), menu] }) });
  await user.click(await screen.findByRole('button', { name: '페이지 머리 펼치기' }));
  await act(async () => {
    window.history.pushState(null, '', '/analysis/second?v=1&scopeId=S1');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  register(true);
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'false');
});

it('does not reopen a closed conditions line when the workspace leaves and comes back (#4615)', async () => {
  const user = userEvent.setup();
  const register = renderHeadPage();
  await user.click(screen.getByRole('button', { name: '페이지 머리 펼치기' }));
  register(true);
  await user.click(screen.getByRole('button', { name: '닫기' }));
  register(false);
  // The person's stored choice opens the head again; nobody opened it this time.
  expect(screen.getByRole('button', { name: '페이지 머리 접기' })).toBeVisible();
  register(true);
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'false');
});

it('keeps an opened page head open while the workspace leaves and comes back, until it is closed (#4615)', async () => {
  const user = userEvent.setup();
  const register = renderHeadPage();
  await user.click(screen.getByRole('button', { name: '페이지 머리 펼치기' }));
  const input = screen.getByRole('textbox', { name: '메모' });
  for (const show of [true, false, true]) {
    register(show);
    expect(within(screen.getByRole('region', { name: pageEditorName })).getByRole('textbox', { name: '메모' })).toBe(input);
    expect(input).toBeVisible();
  }
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'true');
});

it.each([
  { by: '«페이지 머리 접기»', pinned: false, close: (user: UserEvent) => user.click(screen.getByRole('button', { name: '페이지 머리 접기' })) },
  { by: '«페이지 머리 접기» of a pinned editor', pinned: true, close: (user: UserEvent) => user.click(screen.getByRole('button', { name: '페이지 머리 접기' })) },
  { by: 'Escape', pinned: false, close: async (user: UserEvent) => { screen.getByRole('textbox', { name: '메모' }).focus(); await user.keyboard('{Escape}'); } },
  { by: 'the «페이지 조건» button', pinned: false, close: (user: UserEvent) => user.click(lineTrigger()) },
])('keeps a page head closed with $by under a folded query bar closed when the bar unfolds (#4615)', async ({ pinned, close }) => {
  const user = userEvent.setup();
  const update = renderHeadPage();
  await user.click(screen.getByRole('button', { name: '페이지 머리 펼치기' }));
  update(false, { folded: true });
  const editor = screen.getByRole('region', { name: pageEditorName });
  expect(editor).toHaveAttribute('data-context-editor-retained');
  if (pinned) await user.click(within(editor).getByRole('button', { name: '편집기 고정' }));

  await close(user);
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'false');
  expect(lineTrigger()).toHaveFocus();
  update(false);
  expect(screen.queryByRole('button', { name: '페이지 머리 접기' })).toBeNull();
  expect(screen.getByRole('button', { name: '페이지 머리 펼치기' })).toBeVisible();
});

const pressEscape = (user: UserEvent) => user.keyboard('{Escape}');
const pressOutside = (user: UserEvent) => user.click(screen.getByRole('button', { name: '화면 밖 버튼' }));
const pressRowButton = (user: UserEvent) => user.click(lineTrigger());
const pressCollapse = (user: UserEvent) => user.click(screen.getByRole('button', { name: '페이지 머리 접기' }));
type UpdatePage = ReturnType<typeof renderHeadPage>;

it.each([
  { by: 'Escape', close: pressEscape },
  { by: 'an outside click', close: pressOutside },
  { by: 'the «페이지 조건» button', close: pressRowButton },
])('folds a page head that was pinned and unpinned into a popover and closed with $by (#4615)', async ({ close }) => {
  const user = userEvent.setup();
  const update = renderHeadPage();
  await user.click(screen.getByRole('button', { name: '페이지 머리 펼치기' }));
  update(false, { folded: true });
  await user.click(screen.getByRole('button', { name: '편집기 고정' }));
  await user.click(screen.getByRole('button', { name: '편집기 고정 해제' }));
  expect(await screen.findByRole('dialog', { name: pageEditorName })).toBeVisible();

  await close(user);
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'false');
  expect(localStorage.getItem(headKey)).toBe('true');
  update(false);
  expect(screen.getByRole('button', { name: '페이지 머리 펼치기' })).toBeVisible();
});

/** Each ends on the folded row with the editor open, without the person having opened the head. */
const openPinnedOnLine = async (user: UserEvent, update: UpdatePage) => {
  update(true, { folded: true });
  await user.click(lineTrigger());
  await user.click(screen.getByRole('button', { name: '편집기 고정' }));
  update(false, { folded: true });
  screen.getByRole('textbox', { name: '메모' }).focus();
};
const openPopoverOnLine = async (user: UserEvent, update: UpdatePage) => {
  update(true, { folded: true });
  await user.click(lineTrigger());
  update(false, { folded: true });
};
const openPopoverOnRow = async (user: UserEvent, update: UpdatePage) => {
  update(false, { folded: true });
  await user.click(lineTrigger());
};
const openRetainedFromRow = async (user: UserEvent, update: UpdatePage) => {
  await openPopoverOnRow(user, update);
  await user.type(screen.getByRole('textbox', { name: '메모' }), 'x');
  update(true, { folded: true });
  update(false, { folded: true });
};
/** The head's mark ends with its own editor: the next editor comes from the line. */
const openPinnedOnLineAfterClosingHead = async (user: UserEvent, update: UpdatePage) => {
  await user.click(screen.getByRole('button', { name: '페이지 머리 접기' }));
  await user.click(screen.getByRole('button', { name: '페이지 머리 펼치기' }));
  update(true, { folded: true });
  await user.click(screen.getByRole('button', { name: '닫기' }));
  await openPinnedOnLine(user, update);
};
it.each([
  { origin: 'the line, pinned', open: openPinnedOnLine, by: 'Escape', close: pressEscape },
  { origin: 'the line, pinned', open: openPinnedOnLine, by: 'the «페이지 조건» button', close: pressRowButton },
  { origin: 'the line, pinned', open: openPinnedOnLine, by: '«페이지 머리 접기»', close: pressCollapse },
  { origin: 'the line, pinned after the head was closed there', open: openPinnedOnLineAfterClosingHead, by: 'Escape', close: pressEscape },
  { origin: 'the line, as a popover', open: openPopoverOnLine, by: 'Escape', close: pressEscape },
  { origin: 'the folded row, as a popover', open: openPopoverOnRow, by: 'Escape', close: pressEscape },
  { origin: 'the folded row, as a popover', open: openPopoverOnRow, by: 'an outside click', close: pressOutside },
  { origin: 'the folded row, as a popover', open: openPopoverOnRow, by: 'the «페이지 조건» button', close: pressRowButton },
  { origin: 'the folded row, retained', open: openRetainedFromRow, by: 'Escape', close: pressEscape },
  { origin: 'the folded row, retained', open: openRetainedFromRow, by: 'the «페이지 조건» button', close: pressRowButton },
  { origin: 'the folded row, retained', open: openRetainedFromRow, by: '«페이지 머리 접기»', close: pressCollapse },
])('leaves the stored open choice alone when an editor from $origin closes with $by on the folded row (#4615)', async ({ open, close }) => {
  localStorage.setItem(headKey, 'false');
  const user = userEvent.setup();
  const update = renderHeadPage();
  await open(user, update);
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'true');

  await close(user);
  expect(lineTrigger()).toHaveAttribute('aria-expanded', 'false');
  expect(localStorage.getItem(headKey)).toBe('false');
  update(false);
  expect(screen.getByRole('button', { name: '페이지 머리 접기' })).toBeVisible();
});

it('moves focus from the pin of a pinned page head to the pin of the conditions line (#4615)', async () => {
  const user = userEvent.setup();
  const update = renderHeadPage();
  await user.click(screen.getByRole('button', { name: '페이지 머리 펼치기' }));
  update(false, { folded: true });
  await user.click(screen.getByRole('button', { name: '편집기 고정' }));
  expect(screen.getByRole('button', { name: '편집기 고정 해제' })).toHaveFocus();

  update(true, { folded: true });
  const editor = screen.getByRole('region', { name: pageEditorName });
  expect(editor).toHaveAttribute('data-context-editor-pinned');
  expect(within(editor).getByRole('button', { name: '편집기 고정 해제' })).toHaveFocus();
});

const [applyMenu] = registry.menus;
const liveRegistry = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{ ...applyMenu!, query: { mode: 'live' } }] });
it.each([
  { place: 'a menu without an Apply query', menus: liveRegistry, pane: false, watched: false },
  { place: 'a Board pane', menus: registry, pane: true, watched: false },
  { place: 'an Apply page before its workspace', menus: registry, pane: false, watched: true },
])('watches presses only where a workspace line can still come: $place (#4611)', async ({ menus, pane, watched }) => {
  const add = vi.spyOn(document, 'addEventListener');
  onTestFinished(() => add.mockRestore());
  const page = <PlatformPage layout="fill"><p>body</p></PlatformPage>;
  render(<I18nProvider><PlatformProvider registry={menus} adapter={testAdapter()} slots={{ contextBar: <MockQueryBar /> }}>
    {pane ? <PaneScreenProvider paneId="p1" screen={{ menuId: 'home', params: {}, query: '' }} onChange={() => {}} onLeave={() => {}}>{page}</PaneScreenProvider> : page}
  </PlatformProvider></I18nProvider>);
  expect(await screen.findByText('body')).toBeVisible();
  expect(add.mock.calls.some(([type, , capture]) => type === 'pointerdown' && capture === true)).toBe(watched);
});
