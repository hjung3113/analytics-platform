import { useEffect, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, type AccessRequestSlot } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PanelWorkspace, PlatformPage } from '@ap/components';
import { Dialog, DialogContent, DialogTitle } from '@ap/ui';
import { GlobalContextBar } from '../GlobalContextBar';

const WORKSPACE_DELAY_MS = 180;
const DIALOG_STABILITY_MS = 1_600;
const RETURN_URL = '/hw-time?v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&lineNames=L2&selectedEquipmentIds=PHOTO0103&selectedEquipmentIds=PHOTO0105';
const EQUIPMENT_FACTS = {
  version: '1',
  items: [
    { equipmentId: 'PHOTO0103', room: 'PHOTO', axes: { lineNames: ['L2'], prcGroups: ['P1'], maker: ['A'] } },
    { equipmentId: 'PHOTO0105', room: 'PHOTO', axes: { lineNames: ['L2'], prcGroups: ['P1'], maker: ['A'] } },
    { equipmentId: 'ETCH0201', room: 'ETCH', axes: { lineNames: ['L1'], prcGroups: ['P2'], maker: ['B'] } },
  ],
};

function Workspace() {
  return <PanelWorkspace persistKey="hw-time" initialPreset="default" label={{ ko: '작업 영역', en: 'Workspace' }} initialMode="fit"
    presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['chart'] } }]}
    panels={[{ id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>chart</p> }]} />;
}

function DelayedWorkspacePage({ delayMs }: { delayMs: number }) {
  const [ready, setReady] = useState(delayMs === 0);
  useEffect(() => {
    if (delayMs === 0) return;
    const timer = setTimeout(() => setReady(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);
  return <PlatformPage layout="fill">{ready ? <Workspace /> : <div role="status">loading</div>}</PlatformPage>;
}

function mountHwTime(page: ReactNode, { expanded = false, partialRooms = false, accessRequest }: { expanded?: boolean; partialRooms?: boolean; accessRequest?: AccessRequestSlot } = {}) {
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'hw-time' })],
    groups: [{ id: groupId('hwTime'), space: spaceId('mars'), label: { ko: '동작시간분석', en: 'HW Time' }, icon: House }],
    menus: [{
      id: 'hw-time', primary: true, path: '/hw-time', group: groupId('hwTime'),
      label: { ko: 'HW Time', en: 'HW Time' }, description: { ko: '', en: '' },
      icon: House, permission: 'platform:view', requiresScope: true, pageType: 'analysis',
      context: { ...noContext, time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply' },
      conditionPresets: [
        { id: 'eqp', label: { ko: '설비 기준', en: 'By equipment' }, axes: ['maker'] },
        { id: 'all', label: { ko: '전체', en: 'All' }, axes: ['maker'] },
      ],
      conditionPreset: { key: 'view', default: 'eqp' },
      query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true, required: { anyContext: ['roomNames', 'line', 'prcGroup', 'condition', 'selection'] } },
      pageKeys: ['view'],
      features: { export: false, savedView: false, annotate: false, compare: false },
    }],
  });
  window.history.replaceState(null, '', RETURN_URL);
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:hw-time', String(!expanded));
  const baseSession = testSession(['platform:view'], partialRooms ? { scopes: [{ id: 'MEM', label: 'MEM', grantedRooms: 1, totalRooms: 2 }] } : undefined);
  const session = partialRooms ? { ...baseSession, requestableScopes: [{ id: 'MEM', label: 'MEM', totalRooms: 2 }] } : baseSession;
  const adapter = testAdapter({
    session: () => session,
    validateScope: async () => ({ status: 'valid', grantedRooms: partialRooms ? ['PHOTO'] : ['PHOTO', 'ETCH'] }),
    listEquipmentFacts: async () => EQUIPMENT_FACTS,
  });
  return render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter}
        equipmentAxes={[{ id: 'maker', label: { ko: '제조사', en: 'Maker' }, membershipHistory: false }]}
        slots={{ contextBar: <GlobalContextBar />, ...(accessRequest ? { accessRequest } : {}) }}>
        {page}
      </PlatformProvider>
    </I18nProvider>,
  );
}

beforeEach(async () => {
  // Pre-warm lazy TargetPickerDialog before enabling fake timers, matching a return trip after prior visit.
  await import('../TargetPickerDialog');
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target, contentRect: { width: 1200, height: 600, top: 0, left: 0, right: 1200, bottom: 600, x: 0, y: 0 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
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

it('keeps TargetPicker mounted and its dialog open past 1.5s when the workspace registers after return (#3723)', async () => {
  vi.useFakeTimers();
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />);
  // Flush scope validation microtasks without advancing the 180ms workspace mount timer.
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  });
  const targetButton = screen.getByRole('button', { name: '대상 고정 2대' });
  await act(async () => {
    fireEvent.click(targetButton);
    await Promise.resolve();
  });
  expect(screen.getByRole('dialog', { name: '대상' })).toBeVisible();

  // Advance past the 180ms workspace toolbar mount and past 1.5s total.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DIALOG_STABILITY_MS);
  });

  // Workspace registered in the background while TargetPicker stayed mounted and its dialog stayed open.
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(targetButton.isConnected).toBe(true);
  const dialog = screen.getByRole('dialog', { name: '대상' });
  expect(dialog).toBeVisible();
  // No workspace query-bar popover was mounted on top of the open modal dialog.
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();

  // In direct mode, the first Escape closes only the expanded Line facet, the second closes only the target dialog,
  // and the third closes the query bar popover.
  expect(within(dialog).getByRole('group', { name: 'Line' })).toBeVisible();
  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }); });
  expect(within(dialog).queryByRole('group', { name: 'Line' })).toBeNull();
  expect(screen.getByRole('dialog', { name: '대상' })).toBeVisible();
  await act(async () => {
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  const queryPopover = screen.getByRole('dialog', { name: '조회 조건' });
  expect(queryPopover).toBeVisible();
  expect(within(queryPopover).getByRole('button', { name: '대상 고정 2대' })).toBe(targetButton);
  expect(targetButton).toHaveFocus();
  await act(async () => {
    fireEvent.keyDown(queryPopover, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
});

it('keeps the workspace query popover and target dialog open when interacting inside the dialog', async () => {
  vi.useFakeTimers();
  mountHwTime(<DelayedWorkspacePage delayMs={0} />);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
    await vi.advanceTimersByTimeAsync(0);
  });
  const queryPopover = screen.getByRole('dialog', { name: '조회 조건' });
  const targetButton = within(queryPopover).getByRole('button', { name: '대상 고정 2대' });
  await act(async () => {
    fireEvent.click(targetButton);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
  });

  const dialog = screen.getByRole('dialog', { name: '대상' });
  expect(dialog).toBeVisible();
  const checkbox = within(dialog).getByRole('checkbox', { name: 'PHOTO0103 선택' });
  await act(async () => {
    fireEvent(checkbox, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    fireEvent.click(checkbox);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByRole('dialog', { name: '대상' })).toBeVisible();
  expect(targetButton.isConnected).toBe(true);

  expect(within(dialog).getByRole('group', { name: 'Line' })).toBeVisible();
  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }); });
  expect(within(dialog).queryByRole('group', { name: 'Line' })).toBeNull();
  expect(screen.getByRole('dialog', { name: '대상' })).toBeVisible();
  await act(async () => {
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  const openQueryPopover = screen.getByRole('dialog', { name: '조회 조건' });
  expect(openQueryPopover).toBeVisible();
  await act(async () => {
    fireEvent.keyDown(openQueryPopover, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
});

it('preserves TargetPicker and sibling controls across workspace unregister and editor pin toggles', async () => {
  vi.useFakeTimers();
  let setMounted!: (value: boolean) => void;
  function ToggleWorkspacePage() {
    const [mounted, update] = useState(true);
    setMounted = update;
    return <PlatformPage layout="fill">{mounted ? <Workspace /> : <div role="status">empty</div>}</PlatformPage>;
  }
  mountHwTime(<ToggleWorkspacePage />);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  });
  const queryPopover = screen.getByRole('dialog', { name: '조회 조건' });
  const targetButton = within(queryPopover).getByRole('button', { name: '대상 고정 2대' });
  const startDate = within(queryPopover).getByLabelText('시작일');
  const presetRadio = within(queryPopover).getByRole('radio', { name: '설비 기준' });

  // Pinning and unpinning moves the editor DOM without remounting TargetPicker, PeriodFields, or ConditionPresetSelector.
  await act(async () => {
    fireEvent.click(within(queryPopover).getByRole('button', { name: '편집기 고정' }));
  });
  const pinned = document.querySelector<HTMLElement>('[data-context-editor-pinned]')!;
  expect(within(pinned).getByRole('button', { name: '대상 고정 2대' })).toBe(targetButton);
  expect(within(pinned).getByLabelText('시작일')).toBe(startDate);
  expect(within(pinned).getByRole('radio', { name: '설비 기준' })).toBe(presetRadio);

  // Escape while focused inside a portal-adopted control in the pinned editor still collapses the pinned editor.
  await act(async () => {
    startDate.focus();
    fireEvent.keyDown(startDate, { key: 'Escape' });
  });
  expect(document.querySelector('[data-context-editor-pinned]')).toBeNull();

  // Reopen, open TargetPicker dialog, then unmount the workspace (workspace: true -> false): dialog stays open.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  });
  const reopenedTarget = within(screen.getByRole('dialog', { name: '조회 조건' })).getByRole('button', { name: '대상 고정 2대' });
  await act(async () => {
    fireEvent.click(reopenedTarget);
    await Promise.resolve();
  });
  expect(screen.getByRole('dialog', { name: '대상' })).toBeVisible();

  await act(async () => {
    setMounted(false);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(document.querySelector('[data-workspace-toolbar]')).toBeNull();
  expect(reopenedTarget.isConnected).toBe(true);
  const legacyDialog = screen.getByRole('dialog', { name: '대상' });
  expect(legacyDialog).toBeVisible();

  // Closing the target dialog after workspace unregisters returns focus to the still-connected opener.
  await act(async () => { fireEvent.keyDown(legacyDialog, { key: 'Escape' }); });
  expect(screen.getByRole('dialog', { name: '대상' })).toBeVisible();
  await act(async () => {
    fireEvent.keyDown(legacyDialog, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  expect(reopenedTarget).toHaveFocus();
});

const modalAccessRequestSlot: AccessRequestSlot = {
  Pending: ({ children }) => <>{children({ pending: false, statusHref: null })}</>,
  Dialog: ({ open, onOpenChange }) => (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>방 권한 요청</DialogTitle>
        <button type="button" onClick={() => onOpenChange(false)}>닫기</button>
      </DialogContent>
    </Dialog>
  ),
};

it('defers the workspace popover while an AccessRequestEntry modal is open so Escape closes only the modal first (C1)', async () => {
  vi.useFakeTimers();
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { partialRooms: true, accessRequest: modalAccessRequestSlot });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  });
  const requestButton = screen.getByRole('button', { name: '공정 권한 요청' });
  requestButton.focus();
  await act(async () => {
    fireEvent.click(requestButton);
    await vi.advanceTimersByTimeAsync(0);
  });
  const requestDialog = screen.getByRole('dialog', { name: '방 권한 요청' });
  expect(requestDialog).toBeVisible();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(DIALOG_STABILITY_MS);
  });
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(requestDialog).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
  // Deferred editor host stays out of flow and inert rather than rendering a pinned region.
  expect(document.querySelector('[data-context-editor-pinned]')).toBeNull();
  const deferredHost = document.querySelector<HTMLElement>('[data-context-editor-deferred]');
  expect(deferredHost).not.toBeNull();
  expect(deferredHost).toHaveAttribute('hidden');
  expect(deferredHost).toHaveAttribute('inert');

  // First Escape closes only the access-request modal; the query bar popover then mounts with the opener focused.
  await act(async () => {
    fireEvent.keyDown(requestDialog, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '방 권한 요청' })).toBeNull();
  const queryPopover = screen.getByRole('dialog', { name: '조회 조건' });
  expect(queryPopover).toBeVisible();
  expect(within(queryPopover).getByRole('button', { name: '공정 권한 요청' })).toBe(requestButton);
  expect(requestButton).toHaveFocus();

  // Second Escape closes the query bar popover and returns focus to the query handle.
  await act(async () => {
    fireEvent.keyDown(queryPopover, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
  expect(screen.getByRole('button', { name: '조회 조건 펼치기' })).toHaveFocus();
});

it('defers mounting the popover when unpinning while an owned modal is open (C1)', async () => {
  vi.useFakeTimers();
  mountHwTime(<DelayedWorkspacePage delayMs={0} />, { partialRooms: true, accessRequest: modalAccessRequestSlot });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    fireEvent.click(within(screen.getByRole('dialog', { name: '조회 조건' })).getByRole('button', { name: '편집기 고정' }));
  });
  const pinned = document.querySelector<HTMLElement>('[data-context-editor-pinned]')!;
  const unpinButton = within(pinned).getByRole('button', { name: '편집기 고정 해제' });
  const requestButton = within(pinned).getByRole('button', { name: '공정 권한 요청' });
  requestButton.focus();
  await act(async () => {
    fireEvent.click(requestButton);
    await vi.advanceTimersByTimeAsync(0);
  });
  const requestDialog = screen.getByRole('dialog', { name: '방 권한 요청' });
  expect(requestDialog).toBeVisible();

  await act(async () => {
    fireEvent.click(unpinButton);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(document.querySelector('[data-context-editor-pinned]')).toBeNull();
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
  expect(requestDialog).toBeVisible();
  const deferredHost = document.querySelector<HTMLElement>('[data-context-editor-deferred]');
  expect(deferredHost).not.toBeNull();
  expect(deferredHost).toHaveAttribute('hidden');
  expect(deferredHost).toHaveAttribute('inert');

  // First Escape closes only the modal; the query bar popover opens afterward with focus on the opener.
  await act(async () => {
    fireEvent.keyDown(requestDialog, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '방 권한 요청' })).toBeNull();
  const queryPopover = screen.getByRole('dialog', { name: '조회 조건' });
  expect(queryPopover).toBeVisible();
  expect(requestButton).toHaveFocus();

  // Second Escape closes the query bar popover.
  await act(async () => {
    fireEvent.keyDown(queryPopover, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
});

it('returns focus to the query handle when collapsing while deferred (C3)', async () => {
  vi.useFakeTimers();
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { partialRooms: true, accessRequest: modalAccessRequestSlot });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
  });
  const requestButton = screen.getByRole('button', { name: '공정 권한 요청' });
  requestButton.focus();
  await act(async () => {
    fireEvent.click(requestButton);
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DIALOG_STABILITY_MS);
  });
  expect(document.querySelector('[data-context-editor-deferred]')).not.toBeNull();

  const collapseHandle = screen.getByRole('button', { name: '조회 조건 접기', hidden: true });
  await act(async () => {
    fireEvent.click(collapseHandle);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '방 권한 요청' })).toBeNull();
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
  expect(screen.getByRole('button', { name: '조회 조건 펼치기' })).toHaveFocus();
});

it('returns focus to the query handle when deferral ends and the modal opener is gone (C3)', async () => {
  vi.useFakeTimers();
  let setPending!: (value: boolean) => void;
  const replacingSlot: AccessRequestSlot = {
    Pending: ({ children }) => {
      const [pending, update] = useState(false);
      setPending = update;
      return <>{children({ pending, statusHref: null })}</>;
    },
    Dialog: ({ open, onOpenChange }) => (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>방 권한 요청</DialogTitle>
          <button type="button" onClick={() => { setPending(true); onOpenChange(false); }}>제출 후 닫기</button>
        </DialogContent>
      </Dialog>
    ),
  };
  mountHwTime(<DelayedWorkspacePage delayMs={WORKSPACE_DELAY_MS} />, { partialRooms: true, accessRequest: replacingSlot });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' })); });
  const requestButton = screen.getByRole('button', { name: '공정 권한 요청' });
  requestButton.focus();
  await act(async () => {
    fireEvent.click(requestButton);
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DIALOG_STABILITY_MS);
  });
  expect(document.querySelector('[data-context-editor-deferred]')).not.toBeNull();

  // Submitting replaces the request button with a non-focusable pending badge, then closes the modal.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '제출 후 닫기' }));
    await vi.advanceTimersByTimeAsync(10);
  });
  expect(screen.queryByRole('dialog', { name: '방 권한 요청' })).toBeNull();
  expect(requestButton.isConnected).toBe(false);
  expect(screen.getByRole('dialog', { name: '조회 조건' })).toBeVisible();
  expect(screen.getByRole('button', { name: '조회 조건 접기' })).toHaveFocus();
});
