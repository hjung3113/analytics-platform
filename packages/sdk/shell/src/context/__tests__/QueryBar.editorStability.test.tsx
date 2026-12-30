import { Profiler } from 'react';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { type AccessRequestSlot } from '@ap/kernel';
import { PlatformPage } from '@ap/components';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@ap/ui';
import { PaneQueryDraftProvider, PaneScreenProvider } from '@ap/kernel/host';
import { GlobalContextBar } from '../GlobalContextBar';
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

// jsdom has no PointerEvent.
const pointer = (type: string, pointerId: number, buttons: number) => Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons }), { pointerId });
const pressDown = (target: Element, pointerId: number) => fireEvent(target, pointer('pointerdown', pointerId, 1));
const pressUp = (target: Element, pointerId: number, type = 'pointerup') => fireEvent(target, pointer(type, pointerId, 0));
const viewButton = () => screen.getByRole('button', { name: /^저장된 뷰:/ });
const lateWorkspace = async () => {
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true });
  await advance(0);
};

/** jsdom has no layout: a row of reasons is 40px high while it says something and 0px otherwise. */
function measureReasons() {
  const original = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (!this.matches('[data-query-reasons] > *')) return original.call(this);
    return new DOMRect(0, 0, 100, this.querySelector('[role="status"]')?.textContent ? 40 : 0);
  });
  return () => {
    const row = document.querySelector<HTMLElement>('[data-query-reasons]');
    return row?.style.getPropertyValue('--query-reasons-height') || 'auto';
  };
}

it('keeps the room of the reasons row, and so the buttons under it, until a press ends (#4611)', async () => {
  let finishCheck!: () => void;
  const reservedHeight = measureReasons();
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true, scopeCheck: new Promise<void>(resolve => { finishCheck = resolve; }) });
  await advance(0);
  await openEditor();
  const checking = () => screen.queryByText('Scope 권한을 확인하고 있습니다.');
  expect(checking()).toBeVisible();
  pointerDown(viewButton());
  finishCheck();
  await advance(1);
  expect(checking()).toBeNull();
  expect(reservedHeight()).toBe('40px');
  fireEvent(document.body, new MouseEvent('pointerup', { bubbles: true, button: 0 }));
  await advance(1);
  expect(reservedHeight()).toBe('auto');
});

it('says the current reason during a press, and links it to Apply (#4611)', async () => {
  let failCheck!: (error: Error) => void;
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true, scopeCheck: new Promise<void>((_, reject) => { failCheck = reject; }) });
  await advance(0);
  await openEditor();
  const apply = screen.getByRole('button', { name: '적용' });
  expect(apply).toHaveAccessibleDescription('Scope 권한을 확인하고 있습니다.');
  pointerDown(viewButton());
  failCheck(new Error('down'));
  await advance(1);
  expect(screen.queryByText('Scope 권한을 확인하고 있습니다.')).toBeNull();
  expect(apply.getAttribute('aria-describedby')).toBeTruthy();
  expect(apply).toHaveAccessibleDescription('Scope를 선택하고 권한 확인을 완료하세요.');
});

it.each(['pointercancel', 'contextmenu', 'blur', 'visibilitychange'])('lets the workspace layout in when %s ends a press without a release', async type => {
  await lateWorkspace();
  await openEditor();
  pointerDown(viewButton());
  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-query-row]')).toBeNull();
  if (type === 'visibilitychange') vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const target = type === 'blur' ? window : type === 'visibilitychange' ? document : viewButton();
  fireEvent(target, new MouseEvent(type, { bubbles: true }));
  await advance(1);
  expect(document.querySelector('[data-context-editor-retained]')).not.toBeNull();
});

it('keeps the layout while Space is down when another key is released (#4611)', async () => {
  await lateWorkspace();
  await openEditor();
  const button = viewButton();
  const surface = button.closest('section');
  fireEvent.keyDown(button, { key: ' ' });
  await advance(WORKSPACE_DELAY_MS);
  fireEvent.keyUp(button, { key: 'Shift' });
  fireEvent.click(document.body);
  await advance(1);
  expect(button.closest('section')).toBe(surface);
  fireEvent.keyUp(button, { key: ' ' });
  await advance(1);
  expect(button.closest('section')).not.toBe(surface);
});

it.each(['pointerup', 'pointercancel'])('keeps the layout while one pointer is down when another sends %s (#4611)', async type => {
  await lateWorkspace();
  await openEditor();
  const button = viewButton();
  const surface = button.closest('section');
  pressDown(button, 1);
  pressDown(document.body, 2);
  await advance(WORKSPACE_DELAY_MS);
  pressUp(document.body, 2, type);
  await advance(1);
  expect(button.closest('section')).toBe(surface);
  pressUp(button, 1);
  await advance(1);
  expect(button.closest('section')).not.toBe(surface);
});

it.each([
  { missed: 'pointer', press: (button: Element) => pressDown(button, 1), notice: (button: Element) => pressUp(button, 1, 'pointermove') },
  { missed: 'key', press: (button: Element) => fireEvent.keyDown(button, { key: ' ' }), notice: (button: Element) => { fireEvent.keyDown(button, { key: ' ' }); fireEvent.keyUp(button, { key: ' ' }); } },
])('ends a $missed press whose release never arrived (#4611)', async ({ press, notice }) => {
  await lateWorkspace();
  await openEditor();
  const button = viewButton();
  press(button);
  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-query-row]')).toBeNull();
  notice(button);
  await advance(1);
  expect(document.querySelector('[data-workspace-query-row]')).not.toBeNull();
});

it('finishes a press on an item of the open folded actions menu before the bar changes (#4611)', async () => {
  await lateWorkspace();
  const opener = screen.getByRole('button', { name: '조회 조건 동작' });
  const line = opener.closest('section');
  await act(async () => { fireEvent.keyDown(opener, { key: 'ArrowDown' }); });
  const item = screen.getByRole('menuitem', { name: '최근 조건' });
  pointerDown(item);
  await advance(WORKSPACE_DELAY_MS);
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(opener.closest('section')).toBe(line);
  expect(document.querySelector('[data-context-chip-lane]')).toBeNull();
  fireEvent(item, new MouseEvent('pointerup', { bubbles: true, button: 0 }));
  fireEvent.click(item);
  await advance(1);
  expect(document.querySelector('[data-context-chip-lane]')).not.toBeNull();
  expect(screen.getByRole('dialog', { name: '최근 조건' })).toBeVisible();
});

it('opens the list when Command is pressed and released while Space is held (#4611)', async () => {
  await lateWorkspace();
  await openEditor();
  const button = viewButton();
  const surface = button.closest('section');
  fireEvent.keyDown(button, { key: ' ' });
  await advance(WORKSPACE_DELAY_MS);
  fireEvent.keyDown(button, { key: 'Meta' });
  fireEvent.keyUp(button, { key: 'Meta' });
  await advance(1);
  expect(button.closest('section')).toBe(surface);
  fireEvent.keyUp(button, { key: ' ' });
  fireEvent.click(button);
  await advance(1);
  expect(document.querySelector('[data-context-editor-retained]')).toContainElement(button);
  expect(screen.getByRole('searchbox', { name: '뷰 이름 검색' })).toBeVisible();
});

/** No stored fold choice: the bar starts folded from the period in the address, and a rejected Scope check unfolds it. */
const undecidedBar = async (options: { otherMenu?: boolean } = {}) => {
  let rejectCheck!: (error: Error) => void;
  const { withdrawHistory } = mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { ...options, tools: true, storedFold: false, scopeCheck: new Promise<void>((_, reject) => { rejectCheck = reject; }) });
  await advance(0);
  return { reject: async () => { rejectCheck(new Error('down')); await advance(1); }, withdrawHistory };
};
const unfolded = () => screen.queryByRole('button', { name: '조회 조건 접기' });

const FOLD_REASON = 'Scope를 선택하고 권한 확인을 완료하세요.';
const actionsButton = () => screen.getByRole('button', { name: '조회 조건 동작' });
const openActions = async () => {
  await act(async () => { fireEvent.keyDown(actionsButton(), { key: 'ArrowDown' }); });
  return screen.getByRole('menuitem', { name: '최근 조건' });
};
const unfoldByHand = () => { fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' })); };

it.each([
  { input: 'mouse', press: pointerDown, release: (item: Element) => { fireEvent(item, new MouseEvent('pointerup', { bubbles: true, button: 0 })); fireEvent.click(item); } },
  { input: 'Space', press: (item: Element) => { fireEvent.keyDown(item, { key: ' ' }); }, release: () => { fireEvent.keyUp(document.activeElement ?? document.body, { key: ' ' }); } },
])('stays folded under a tool opened from the folded menu by $input, and returns focus to the menu button (#4611)', async ({ press, release }) => {
  const { reject } = await undecidedBar();
  const opener = actionsButton();
  const item = await openActions();
  press(item);
  await reject();
  release(item);
  await advance(1);
  const history = screen.getByRole('dialog', { name: '최근 조건' });
  expect(history).toBeVisible();
  fireEvent.keyDown(history, { key: 'Escape' });
  await advance(1);
  expect(history).not.toBeInTheDocument();
  expect(actionsButton()).toBe(opener);
  expect(opener).toHaveFocus();
  expect(unfolded()).toBeNull();
  expect(screen.getByText(FOLD_REASON)).toBeVisible();
  unfoldByHand();
  expect(unfolded()).not.toBeNull();
});

it('keeps the open folded menu when the Scope check is rejected, and stores no fold (#4611)', async () => {
  const { reject } = await undecidedBar();
  const item = await openActions();
  await reject();
  await advance(WORKSPACE_DELAY_MS);
  expect(screen.getByRole('menuitem', { name: '최근 조건' })).toBe(item);
  expect(screen.getByRole('menuitem', { name: '뷰 선택' })).toBeVisible();
  expect(unfolded()).toBeNull();
  expect(localStorage.getItem('platform:query-bar-collapsed:v1:u1:hw-time')).toBeNull();
});

it('leaves the bar usable when the history store is withdrawn while the history is open (#4611)', async () => {
  const { reject, withdrawHistory } = await undecidedBar();
  fireEvent.click(await openActions());
  await advance(1);
  expect(screen.getByRole('dialog', { name: '최근 조건' })).toBeVisible();
  await reject();
  withdrawHistory();
  await advance(1);
  expect(screen.queryByRole('dialog', { name: '최근 조건' })).toBeNull();
  unfoldByHand();
  expect(unfolded()).not.toBeNull();
  fireEvent.click(unfolded()!);
  expect(unfolded()).toBeNull();
});

it('unfolds by itself when the Scope check is rejected and nothing was opened (#4611)', async () => {
  const { reject } = await undecidedBar();
  expect(unfolded()).toBeNull();
  await reject();
  expect(unfolded()).not.toBeNull();
});

it('lets a new menu make its own fold decision after the folded menu was opened (#4611)', async () => {
  const { reject } = await undecidedBar({ otherMenu: true });
  await openActions();
  await act(async () => {
    window.history.pushState(null, '', window.location.href.replace('/hw-time?', '/other?'));
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await advance(1);
  expect(unfolded()).toBeNull();
  await reject();
  expect(unfolded()).not.toBeNull();
});

it('unfolds at once for the person, also while its own unfolding waits (#4611)', async () => {
  const { reject } = await undecidedBar();
  pressDown(document.body, 1);
  await reject();
  expect(unfolded()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  expect(unfolded()).not.toBeNull();
  fireEvent.click(unfolded()!);
  expect(unfolded()).toBeNull();
});

it('folds after a completed apply only when the press has ended (#4611)', async () => {
  let finishCheck!: () => void;
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { tools: true, storedFold: false, period: false, scopeCheck: new Promise<void>(resolve => { finishCheck = resolve; }) });
  await advance(0);
  const fold = unfolded()!;
  pressDown(fold, 1);
  finishCheck();
  await advance(1);
  expect(new URLSearchParams(window.location.search).get('from')).not.toBeNull();
  expect(unfolded()).toBe(fold);
  pressUp(fold, 1);
  await advance(1);
  expect(unfolded()).toBeNull();
});

it('shows exactly one query row, with its running status, through a press on the folded bar (#4611)', async () => {
  const page = (ready: boolean) => <PlatformPage layout="fill" queryResult={{ status: 'loading', completedAt: null }}>{ready && <Workspace />}</PlatformPage>;
  const { setPage } = mountHwTime(page(false), { tools: true });
  await advance(0);
  const rows = () => document.querySelectorAll('[data-workspace-query-row]');
  expect(rows()).toHaveLength(1);
  const status = within(rows()[0] as HTMLElement).getByRole('status');
  expect(status).not.toBeEmptyDOMElement();
  const fold = screen.getByRole('button', { name: '조회 조건 펼치기' });
  pointerDown(fold);
  setPage(page(true));
  await advance(1);
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toContainElement(status);
  fireEvent(fold, new MouseEvent('pointerup', { bubbles: true, button: 0 }));
  await advance(1);
  expect(rows()).toHaveLength(1);
  expect(document.querySelector('[data-context-chip-lane]')).not.toBeNull();
});

/** The capturing pointer listeners now on the document or window. React listens on its own root, so these belong to the press watch. A dock listens for keys there too. */
function countPressListeners() {
  const watching = new Set<unknown>();
  for (const target of [document, window]) {
    const { addEventListener: add, removeEventListener: remove } = target;
    vi.spyOn(target, 'addEventListener').mockImplementation(function (this: EventTarget, ...args: Parameters<typeof add>) {
      if (/^(pointer|contextmenu)/.test(args[0]) && args[2] === true) watching.add(args[1]);
      add.apply(this, args);
    });
    vi.spyOn(target, 'removeEventListener').mockImplementation(function (this: EventTarget, ...args: Parameters<typeof remove>) {
      watching.delete(args[1]);
      remove.apply(this, args);
    });
  }
  return watching;
}

it.each([
  { screenState: 'while the workspace can still come', wait: 0, watched: true },
  { screenState: 'once the workspace is there', wait: WORKSPACE_DELAY_MS, watched: false },
])('renders nothing for a press $screenState (watched: $watched) (#4611)', async ({ wait, watched }) => {
  const watching = countPressListeners();
  const rendered = vi.fn();
  mountHwTime(<Profiler id="page" onRender={rendered}><DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} /></Profiler>, { tools: true });
  await advance(wait);
  expect(document.querySelector('[data-context-chip-lane]') === null).toBe(watched);
  rendered.mockClear();
  const fold = screen.getByRole('button', { name: '조회 조건 펼치기' });
  pointerDown(fold);
  await advance(1);
  expect(rendered).not.toHaveBeenCalled();
  expect(watching.size > 0).toBe(watched);
  fireEvent(fold, new MouseEvent('pointerup', { bubbles: true, button: 0 }));
  await advance(1);
  expect(rendered).not.toHaveBeenCalled();
});

it('watches no press for the query bar of a Board pane, even while its Scope is checked (#4611)', async () => {
  const watching = countPressListeners();
  const screens = { p1: { menuId: 'hw-time', params: {}, query: '?scopeId=MEM' } };
  mountHwTime(<PaneQueryDraftProvider screens={screens}><PaneScreenProvider paneId="p1" screen={screens.p1} onChange={() => {}} onLeave={() => {}}>
    <GlobalContextBar />
  </PaneScreenProvider></PaneQueryDraftProvider>, { scopeCheck: new Promise<void>(() => {}) });
  await advance(0);
  expect(screen.getByRole('region', { name: '조회 조건' })).toHaveTextContent('Scope 권한을 확인하고 있습니다.');
  expect(watching.size).toBe(0);
});
