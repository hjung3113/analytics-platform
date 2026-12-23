import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { type AccessRequestSlot } from '@ap/kernel';
import { PlatformPage } from '@ap/components';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@ap/ui';
import { ScopeSelector } from '../ScopeSelector';
import { advance, DelayedWorkspacePage, mountHwTime, openEditor, pointerDown, Workspace, WORKSPACE_DELAY_MS } from './test-support';

const DIALOG_STABILITY_MS = 1_600;
const REQUEST = '권한 요청';
const targetButton = () => screen.getByRole('button', { name: '대상 고정 2대' });
const targetDialog = () => screen.getByRole('dialog', { name: '대상' });
const queryPopover = () => screen.getByRole('dialog', { name: '조회 조건' });
const anyQueryPopover = () => screen.queryByRole('dialog', { name: '조회 조건', hidden: true });
const requestButton = () => screen.getByRole('button', { name: '공정 권한 요청' });
const requestDialog = () => screen.getByRole('dialog', { name: REQUEST });

function requestSlot({ modal }: { modal: boolean }): AccessRequestSlot {
  return {
    Pending: ({ children }) => <>{children({ pending: false, statusHref: null })}</>,
    Dialog: ({ open, onOpenChange }) => <Dialog open={open} onOpenChange={onOpenChange} modal={modal}>
      <DialogContent onOpenAutoFocus={modal ? undefined : event => event.preventDefault()}>
        <DialogTitle>{REQUEST}</DialogTitle>
        <DialogDescription>설비 조회 범위</DialogDescription>
        <label>요청 사유<input /></label>
      </DialogContent>
    </Dialog>,
  };
}

beforeEach(async () => {
  await import('../TargetPickerDialog');
  vi.useFakeTimers();
});

it.each([
  { tool: 'saved view', name: /^저장된 뷰:/ },
  { tool: 'history', name: '최근 조건' },
])('keeps the $tool button focused after late workspace registration', async ({ name }) => {
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true });
  await advance(0);
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();
  await openEditor();

  const button = screen.getByRole('button', { name });
  act(() => { button.focus(); });
  expect(button).toHaveFocus();

  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  const retained = document.querySelector('[data-context-editor-retained]');
  expect(retained).toContainElement(button);
  expect(screen.getByRole('button', { name })).toBe(button);
  expect(button).toHaveFocus();

  fireEvent.keyDown(button, { key: 'Escape' });
  expect(retained).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '조회 조건 펼치기' })).toHaveFocus();
});

it.each(['pin', 'Escape'] as const)('keeps saved views and history directly accessible after late workspace registration (%s)', async action => {
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true });
  await advance(0);
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();
  await openEditor();
  const savedView = () => screen.getByRole('button', { name: /^저장된 뷰:/ });
  const startDate = screen.getByLabelText('시작일');
  const host = startDate.closest('[id]')?.parentElement;
  expect(host).toBeInTheDocument();
  pointerDown(startDate);
  act(() => { startDate.focus(); });
  fireEvent.click(startDate);
  expect(startDate).toHaveFocus();
  expect(savedView()).toBeVisible();

  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(savedView()).toBeVisible();
  const pin = screen.getByRole('button', { name: '편집기 고정' });
  const inlineEditor = pin.closest('section');
  expect(inlineEditor).toContainElement(savedView());
  expect(inlineEditor).toContainElement(screen.getByRole('button', { name: '최근 조건' }));
  expect(document.querySelector('[data-context-editor-pinned]')).toBeNull();
  expect(anyQueryPopover()).toBeNull();
  expect(screen.getByLabelText('시작일')).toBe(startDate);
  expect(host).toContainElement(startDate);
  expect(startDate).toHaveFocus();

  if (action === 'pin') {
    fireEvent.click(pin);
    expect(screen.getByRole('button', { name: '편집기 고정 해제' })).toBeVisible();
    expect(document.querySelector('[data-context-editor-pinned]')).toContainElement(startDate);
    expect(screen.queryByRole('button', { name: /^저장된 뷰:/ })).toBeNull();
  } else {
    const viewTrigger = savedView();
    act(() => { viewTrigger.focus(); });
    fireEvent.keyDown(viewTrigger, { key: 'Escape' });
    expect(screen.getByRole('button', { name: '조회 조건 펼치기' })).toHaveFocus();
    await openEditor();
    expect(queryPopover()).toContainElement(savedView());
  }
});

it('keeps TargetPicker mounted and its dialog open past 1.5s when the workspace registers after return (#3723)', async ({ onTestFinished }) => {
  const popoverSelector = '[role="dialog"][aria-label="조회 조건"]';
  const mountedPopovers: Element[] = [];
  const observer = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(popoverSelector)) mountedPopovers.push(node);
        mountedPopovers.push(...node.querySelectorAll(popoverSelector));
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />);
  await advance(0);
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();

  await openEditor();
  const button = targetButton();
  await act(async () => { pointerDown(button); fireEvent.click(button); });
  const dialog = targetDialog();
  const facet = within(dialog).getByRole('button', { name: /^Line/ });
  expect(dialog).toBeVisible();
  expect(facet).toHaveAttribute('aria-expanded', 'true');
  expect(anyQueryPopover()).toBeNull();

  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(button.isConnected).toBe(true);
  expect(anyQueryPopover()).toBeNull();
  await advance(DIALOG_STABILITY_MS - WORKSPACE_DELAY_MS);
  expect(targetDialog()).toBe(dialog);
  expect(dialog).toBeVisible();
  expect(anyQueryPopover()).toBeNull();

  fireEvent.keyDown(facet, { key: 'Escape' });
  expect(facet).toHaveAttribute('aria-expanded', 'false');
  expect(targetDialog()).toBeVisible();
  expect(anyQueryPopover()).toBeNull();

  fireEvent.keyDown(facet, { key: 'Escape' });
  await advance(1);
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  expect(targetButton()).toBe(button);
  expect(button).toHaveFocus();
  expect(screen.getByRole('button', { name: '편집기 고정' })).toBeVisible();
  expect(anyQueryPopover()).toBeNull();

  fireEvent.keyDown(button, { key: 'Escape' });
  expect(screen.getByRole('button', { name: '조회 조건 펼치기' })).toHaveFocus();
  expect(document.querySelector('[data-context-editor-pinned]')).toBeNull();
  expect(anyQueryPopover()).toBeNull();
  await advance(0);
  expect(mountedPopovers).toHaveLength(0);
  await openEditor();
  expect(queryPopover()).toBeVisible();
});

it('keeps the room permission request and typed reason through registration and its Escape', async () => {
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { accessRequest: requestSlot({ modal: true }) });
  await advance(0);
  await openEditor();
  const button = requestButton();
  pointerDown(button);
  fireEvent.click(button);
  const reason = within(requestDialog()).getByRole('textbox', { name: '요청 사유' });
  fireEvent.change(reason, { target: { value: '설비 분석' } });

  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(within(requestDialog()).getByRole('textbox', { name: '요청 사유' })).toBe(reason);
  expect(reason).toHaveValue('설비 분석');
  expect(anyQueryPopover()).toBeNull();

  fireEvent.keyDown(reason, { key: 'Escape' });
  await advance(1);
  expect(screen.queryByRole('dialog', { name: REQUEST })).toBeNull();
  expect(requestButton()).toBe(button);
  expect(screen.getByRole('button', { name: '편집기 고정' })).toBeVisible();
});

it('keeps the query popover open for interactions in an injected overlay with no ARIA link', async () => {
  mountHwTime(<DelayedWorkspacePage delayMs={0} />, { accessRequest: requestSlot({ modal: false }) });
  await advance(0);
  await openEditor();
  const popover = queryPopover();
  const button = requestButton();
  expect(button).not.toHaveAttribute('aria-controls');
  fireEvent.click(button);
  const reason = within(requestDialog()).getByRole('textbox', { name: '요청 사유' });
  expect(popover).toBeVisible();

  pointerDown(reason);
  act(() => { reason.focus(); });
  expect(queryPopover()).toBe(popover);
  fireEvent.click(reason);
  expect(queryPopover()).toBe(popover);
  expect(reason).toHaveFocus();

  fireEvent.keyDown(reason, { key: 'Escape' });
  await advance(1);
  expect(screen.queryByRole('dialog', { name: REQUEST })).toBeNull();
  expect(queryPopover()).toBe(popover);
});

it('keeps the query editor open with Apply disabled after switching Scope following target cancel', async () => {
  mountHwTime(<><ScopeSelector /><PlatformPage layout="fill"><Workspace /></PlatformPage></>, { scopes: [
    { id: 'MEM', label: 'MEM', grantedRooms: 2, totalRooms: 3 },
    { id: 'FDRY', label: 'FDRY', grantedRooms: 1, totalRooms: 1 },
  ] });
  await advance(0);
  await openEditor();
  const button = targetButton();
  await act(async () => { pointerDown(button); fireEvent.click(button); });
  const cancel = within(targetDialog()).getByRole('button', { name: '취소' });
  await act(async () => { pointerDown(cancel); fireEvent.click(cancel); });
  await advance(1);
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  expect(queryPopover()).toBeVisible();

  const scope = screen.getByRole('button', { name: 'Scope: MEM' });
  act(() => { scope.focus(); });
  await advance(1);
  expect(queryPopover()).toBeVisible();
  // Open without a pending outside pointer-down so Radix reports the menu's autofocus in jsdom.
  fireEvent.keyDown(scope, { key: 'ArrowDown' });
  await advance(1);
  const foundry = screen.getByRole('menuitemradio', { name: /FDRY/ });
  await act(async () => { pointerDown(foundry); fireEvent.click(foundry); });
  await advance(1);

  const params = new URLSearchParams(window.location.search);
  expect(params.get('scopeId')).toBe('FDRY');
  expect(params.has('lineNames')).toBe(false);
  expect(screen.getByRole('button', { name: '적용' })).toBeDisabled();
  expect(queryPopover()).toBeVisible();

  // The Scope exception covers only the selector: an unrelated outside press still collapses the editor.
  await act(async () => { pointerDown(document.body); fireEvent.click(document.body); });
  await advance(1);
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
});

it('preserves TargetPicker and sibling controls across workspace unregister and editor pin toggles', async () => {
  function Page({ registered }: { registered: boolean }) {
    return <PlatformPage layout="fill">{registered ? <Workspace /> : null}</PlatformPage>;
  }
  const view = mountHwTime(<Page registered />);
  await advance(0);
  await openEditor();

  const button = targetButton();
  const startDate = screen.getByLabelText('시작일');
  const presetRadio = screen.getByRole('radio', { name: '설비 기준' });
  const expectSameControls = () => {
    expect(targetButton()).toBe(button);
    expect(screen.getByLabelText('시작일')).toBe(startDate);
    expect(screen.getByRole('radio', { name: '설비 기준' })).toBe(presetRadio);
  };
  fireEvent.click(within(queryPopover()).getByRole('button', { name: '편집기 고정' }));
  expect(screen.getByRole('button', { name: '편집기 고정 해제' })).toBeVisible();
  expectSameControls();

  fireEvent.click(screen.getByRole('button', { name: '편집기 고정 해제' }));
  expect(queryPopover()).toBeVisible();
  expectSameControls();

  await act(async () => { pointerDown(button); fireEvent.click(button); });
  expect(targetDialog()).toBeVisible();
  view.setPage(<Page registered={false} />);
  await advance(1);
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();
  expect(button.isConnected).toBe(true);
  expect(targetDialog()).toBeVisible();
  fireEvent.keyDown(targetDialog(), { key: 'Escape' });
  fireEvent.keyDown(targetDialog(), { key: 'Escape' });
  await advance(1);
  expectSameControls();
  expect(button).toHaveFocus();

  act(() => { startDate.focus(); });
  view.setPage(<Page registered />);
  await advance(1);
  expect(screen.getByRole('button', { name: '편집기 고정' })).toBeVisible();
  expectSameControls();
  expect(startDate).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '조회 조건 접기' }));
  expect(startDate).not.toBeInTheDocument();
  await openEditor();
  expect(queryPopover()).toBeVisible();

  fireEvent.click(within(queryPopover()).getByRole('button', { name: '편집기 고정' }));
  const unpin = screen.getByRole('button', { name: '편집기 고정 해제' });
  act(() => { unpin.focus(); });
  fireEvent.click(unpin);
  const reopened = within(queryPopover());
  expect(reopened.getByLabelText('시작일')).toHaveFocus();
  const endDate = reopened.getByLabelText('종료일 (포함)');
  act(() => { endDate.focus(); });
  expect(endDate).toHaveFocus();

  view.setPage(<Page registered={false} />);
  await advance(1);
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();
  expect(screen.getByLabelText('종료일 (포함)')).toBe(endDate);
  expect(endDate).toHaveFocus();
});

it('keeps a default-expanded editor inline when focus touches it before workspace registration', async () => {
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { defaultExpanded: true });
  await advance(0);
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();
  const startDate = screen.getByLabelText('시작일');
  act(() => { startDate.focus(); });
  expect(startDate).toHaveFocus();

  await advance(WORKSPACE_DELAY_MS);
  expect(screen.getByRole('button', { name: '편집기 고정' })).toBeVisible();
  expect(anyQueryPopover()).toBeNull();
  expect(screen.getByLabelText('시작일')).toBe(startDate);
  expect(startDate).toHaveFocus();
});

it('opens a popover when an untouched default-expanded editor gains a workspace', async () => {
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { defaultExpanded: true });
  await advance(0);
  const button = targetButton();
  expect(anyQueryPopover()).toBeNull();

  await advance(WORKSPACE_DELAY_MS);
  expect(within(queryPopover()).getByRole('button', { name: '대상 고정 2대' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '편집기 고정 해제' })).toBeNull();
  expect(button).toBe(targetButton());
});

it('keeps the folded query actions menu open and its trigger mounted across late workspace registration and unregister', async () => {
  function Page({ registered }: { registered: boolean }) {
    return <PlatformPage layout="fill">{registered ? <Workspace /> : null}</PlatformPage>;
  }
  const view = mountHwTime(<Page registered={false} />, { tools: true });
  await advance(0);
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();

  const trigger = screen.getByRole('button', { name: '조회 조건 동작' });
  await act(async () => {
    pointerDown(trigger);
    fireEvent.click(trigger);
  });
  await advance(0);
  const viewItem = screen.getByRole('menuitem', { name: '뷰 선택' });
  expect(viewItem).toBeVisible();

  view.setPage(<Page registered />);
  await advance(1);
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(screen.getByRole('button', { name: '조회 조건 동작' })).toBe(trigger);
  expect(trigger.isConnected).toBe(true);
  expect(screen.getByRole('menuitem', { name: '뷰 선택' })).toBe(viewItem);
  expect(viewItem.isConnected).toBe(true);

  view.setPage(<Page registered={false} />);
  await advance(1);
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();
  expect(screen.getByRole('button', { name: '조회 조건 동작' })).toBe(trigger);
  expect(screen.getByRole('menuitem', { name: '뷰 선택' })).toBe(viewItem);

  fireEvent.click(viewItem);
  await advance(0);
  expect(screen.getByRole('searchbox', { name: '뷰 이름 검색' })).toBeVisible();
});

it.each([
  { tool: 'view picker', menuItem: '뷰 선택', dialog: () => screen.getByRole('searchbox', { name: '뷰 이름 검색' }) },
  { tool: 'query history', menuItem: '최근 조건', dialog: () => screen.getByRole('dialog', { name: '최근 조건' }) },
])('keeps the folded $tool open across late workspace registration', async ({ menuItem, dialog }) => {
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true });
  await advance(0);
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();

  const trigger = screen.getByRole('button', { name: '조회 조건 동작' });
  await act(async () => {
    pointerDown(trigger);
    fireEvent.click(trigger);
  });
  await advance(0);
  fireEvent.click(screen.getByRole('menuitem', { name: menuItem }));
  await advance(0);
  const surface = dialog();
  expect(surface).toBeVisible();

  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(screen.getByRole('button', { name: '조회 조건 동작' })).toBe(trigger);
  expect(dialog()).toBe(surface);
  expect(surface).toBeVisible();
});

// A browser sends no click when the pressed button is detached or moves away before the release, so the layout must wait for the press (#4611).
it.each([
  { input: 'pointer', tool: 'saved view', name: /^저장된 뷰:/, opened: () => screen.getByRole('searchbox', { name: '뷰 이름 검색' }) },
  { input: 'pointer', tool: 'history', name: '최근 조건', opened: () => screen.getByRole('dialog', { name: '최근 조건' }) },
  { input: 'Space', tool: 'saved view', name: /^저장된 뷰:/, opened: () => screen.getByRole('searchbox', { name: '뷰 이름 검색' }) },
])('finishes a $input press on the $tool button before late workspace registration moves it', async ({ input, name, opened }) => {
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true });
  await advance(0);
  await openEditor();
  const button = screen.getByRole('button', { name });
  const surface = button.closest('section');
  expect(surface).not.toBeNull();
  if (input === 'pointer') pointerDown(button);
  else fireEvent.keyDown(button, { key: ' ' });

  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-query-row]')).toBeNull();
  expect(button.closest('section')).toBe(surface);

  if (input === 'pointer') fireEvent(button, new MouseEvent('pointerup', { bubbles: true, button: 0 }));
  else fireEvent.keyUp(button, { key: ' ' });
  // The browser sends the click in the task of the release: the bar must still be where it was.
  expect(button.closest('section')).toBe(surface);
  fireEvent.click(button);
  const list = opened();
  await advance(1);
  expect(document.querySelector('[data-context-editor-retained]')).toContainElement(button);
  expect(opened()).toBe(list);
  expect(list).toBeVisible();
});

it('keeps the reasons row, and so the buttons under it, in place until a press ends (#4611)', async () => {
  let finishCheck!: () => void;
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true, scopeCheck: new Promise<void>(resolve => { finishCheck = resolve; }) });
  await advance(0);
  await openEditor();
  const checking = () => screen.queryByText('Scope 권한을 확인하고 있습니다.');
  expect(checking()).toBeVisible();
  pointerDown(screen.getByRole('button', { name: /^저장된 뷰:/ }));
  finishCheck();
  await advance(1);
  expect(checking()).toBeVisible();
  fireEvent(document.body, new MouseEvent('pointerup', { bubbles: true, button: 0 }));
  await advance(1);
  expect(checking()).toBeNull();
});

it.each(['pointercancel', 'contextmenu', 'blur'])('lets the workspace layout in when %s ends a press without a release', async type => {
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true });
  await advance(0);
  await openEditor();
  pointerDown(screen.getByRole('button', { name: /^저장된 뷰:/ }));
  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-query-row]')).toBeNull();
  fireEvent(window, new Event(type));
  await advance(1);
  expect(document.querySelector('[data-context-editor-retained]')).not.toBeNull();
});
