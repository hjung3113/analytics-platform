import { useEffect, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PanelWorkspace, PlatformPage } from '@ap/components';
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

function mountHwTime(page: ReactNode, { expanded = false } = {}) {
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
  const session = testSession(['platform:view']);
  const adapter = testAdapter({
    session: () => session,
    validateScope: async () => ({ status: 'valid', grantedRooms: ['PHOTO', 'ETCH'] }),
    listEquipmentFacts: async () => EQUIPMENT_FACTS,
  });
  return render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter}
        equipmentAxes={[{ id: 'maker', label: { ko: '제조사', en: 'Maker' }, membershipHistory: false }]}
        slots={{ contextBar: <GlobalContextBar /> }}>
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

  // In direct mode, the first Escape closes the expanded Line facet and the second closes only the target dialog.
  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }); });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  const queryPopover = screen.getByRole('dialog', { name: '조회 조건' });
  expect(queryPopover).toBeVisible();
  expect(within(queryPopover).getByRole('button', { name: '대상 고정 2대' })).toBe(targetButton);
  expect(targetButton).toHaveFocus();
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

  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }); });
  await act(async () => {
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  expect(screen.getByRole('dialog', { name: '조회 조건' })).toBeVisible();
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
  expect(screen.getByRole('dialog', { name: '대상' })).toBeVisible();
});
