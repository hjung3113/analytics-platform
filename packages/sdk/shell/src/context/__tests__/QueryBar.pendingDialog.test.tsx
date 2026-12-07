import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { PaneQueryDraftProvider } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PanelWorkspace, PlatformPage } from '@ap/components';
import { Dialog, DialogContent, DialogTitle } from '@ap/ui';
import { useState, type ComponentProps } from 'react';
import { GlobalContextBar } from '../GlobalContextBar';
import { BoardContextBar } from '../../board/BoardContextBar';

type TargetDialogComponent = typeof import('../TargetPickerDialog').default;

let chunkReady = false;
let resolveChunk: (() => void) | null = null;
let chunkPromise: Promise<void> = Promise.resolve();
let RealTargetPickerDialog: TargetDialogComponent | null = null;

function resetPendingChunk() {
  chunkReady = false;
  chunkPromise = new Promise<void>(resolve => { resolveChunk = () => { chunkReady = true; resolve(); }; });
}

vi.mock('../TargetPickerDialog', async () => {
  const actual = await vi.importActual<{ default: TargetDialogComponent }>('../TargetPickerDialog');
  RealTargetPickerDialog = actual.default;
  return {
    default: function PendingTargetPickerDialog(props: ComponentProps<TargetDialogComponent>) {
      if (!chunkReady) throw chunkPromise;
      const Actual = RealTargetPickerDialog!;
      return <Actual {...props} />;
    },
  };
});

const RETURN_URL = '/hw-time?v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&lineNames=L2&selectedEquipmentIds=PHOTO0103';
const EQUIPMENT_FACTS = {
  version: '1',
  items: [
    { equipmentId: 'PHOTO0103', room: 'PHOTO', axes: { lineNames: ['L2'], prcGroups: ['P1'], maker: ['A'] } },
    { equipmentId: 'ETCH0201', room: 'ETCH', axes: { lineNames: ['L1'], prcGroups: ['P2'], maker: ['B'] } },
  ],
};

function makeRegistry() {
  return createRegistry({
    spaces: [testSpace({ homeMenuId: 'hw-time' })],
    groups: [{ id: groupId('hwTime'), space: spaceId('mars'), label: { ko: '동작시간분석', en: 'HW Time' }, icon: House }],
    menus: [{
      id: 'hw-time', primary: true, path: '/hw-time', group: groupId('hwTime'),
      label: { ko: 'HW Time', en: 'HW Time' }, description: { ko: '', en: '' },
      icon: House, permission: 'platform:view', requiresScope: true, pageType: 'analysis',
      context: { ...noContext, time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply' },
      query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true, required: { anyContext: ['roomNames', 'line', 'prcGroup', 'condition', 'selection'] } },
      pageKeys: [],
      features: { export: false, savedView: false, annotate: false, compare: false, board: true },
    }],
  });
}

function makeAdapter() {
  const session = testSession(['platform:view']);
  return testAdapter({
    session: () => session,
    validateScope: async () => ({ status: 'valid', grantedRooms: ['PHOTO', 'ETCH'] }),
    listEquipmentFacts: async () => EQUIPMENT_FACTS,
  });
}

beforeEach(() => {
  resetPendingChunk();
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function WorkspaceWithExternalDialog() {
  const [externalOpen, setExternalOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setExternalOpen(true)}>외부 대화상자 열기</button>
    <Dialog open={externalOpen} onOpenChange={setExternalOpen}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>외부 대화상자</DialogTitle>
        <button type="button">외부 버튼</button>
      </DialogContent>
    </Dialog>
    <PlatformPage layout="fill">
      <PanelWorkspace persistKey="hw-time" initialPreset="default" label={{ ko: '작업 영역', en: 'Workspace' }} initialMode="fit"
        presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['chart'] } }]}
        panels={[{ id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>chart</p> }]} />
    </PlatformPage>
  </>;
}

it('dismisses the workspace query popover on outside click while the lazy target dialog chunk is still pending, then protects clicks inside once mounted (C2)', async () => {
  window.history.replaceState(null, '', RETURN_URL);
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:hw-time', 'true');
  render(
    <I18nProvider>
      <PlatformProvider registry={makeRegistry()} adapter={makeAdapter()}
        equipmentAxes={[{ id: 'maker', label: { ko: '제조사', en: 'Maker' }, membershipHistory: false }]}
        slots={{ contextBar: <GlobalContextBar /> }}>
        <WorkspaceWithExternalDialog />
      </PlatformProvider>
    </I18nProvider>,
  );
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' })); });
  const queryPopover = screen.getByRole('dialog', { name: '조회 조건' });
  await act(async () => { fireEvent.click(within(queryPopover).getByRole('button', { name: '대상 고정 1대' })); });

  // Chunk has not resolved yet: no target dialog is mounted, so an outside click dismisses the query popover.
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  const outsideTarget = screen.getByRole('heading', { level: 1 });
  await act(async () => {
    fireEvent(outsideTarget, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    fireEvent.click(outsideTarget);
  });
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();

  // Reopen, click target, resolve the chunk, and verify clicks inside the mounted dialog keep the popover open.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' })); });
  const targetButton = within(screen.getByRole('dialog', { name: '조회 조건' })).getByRole('button', { name: '대상 고정 1대' });
  await act(async () => { fireEvent.click(targetButton); });
  await act(async () => {
    resolveChunk?.();
    await chunkPromise;
    await Promise.resolve();
  });
  const dialog = screen.getByRole('dialog', { name: '대상' });
  expect(dialog).toBeVisible();
  const checkbox = within(dialog).getByRole('checkbox', { name: 'PHOTO0103 선택' });
  await act(async () => {
    fireEvent(checkbox, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    fireEvent.click(checkbox);
  });
  expect(screen.getByRole('dialog', { name: '대상' })).toBeVisible();
  expect(targetButton.isConnected).toBe(true);
  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }); });
  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }); });
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  expect(screen.getByRole('dialog', { name: '조회 조건' })).toBeVisible();
});

it('dismisses the board pane query popover on outside click while the lazy target dialog chunk is pending and on focus into an unrelated external dialog (C2 sibling)', async () => {
  const pane = { menuId: 'hw-time', params: {}, query: '?scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&lineNames=L2&selectedEquipmentIds=PHOTO0103' };
  const controls = { paneId: 'p1', screen: pane, onChange: () => {}, onLeave: () => {} };
  window.history.replaceState(null, '', '/board');
  function BoardHarness() {
    const [externalOpen, setExternalOpen] = useState(false);
    return <>
      <button type="button" data-outside>보드 바깥</button>
      <button type="button" onClick={() => setExternalOpen(true)}>외부 대화상자 열기</button>
      <Dialog open={externalOpen} onOpenChange={setExternalOpen}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>외부 대화상자</DialogTitle>
          <button type="button">외부 버튼</button>
        </DialogContent>
      </Dialog>
      <PaneQueryDraftProvider screens={{ p1: pane }}>
        <BoardContextBar {...controls} number={1} />
      </PaneQueryDraftProvider>
    </>;
  }
  render(
    <I18nProvider>
      <PlatformProvider registry={makeRegistry()} adapter={makeAdapter()}
        equipmentAxes={[{ id: 'maker', label: { ko: '제조사', en: 'Maker' }, membershipHistory: false }]}>
        <BoardHarness />
      </PlatformProvider>
    </I18nProvider>,
  );
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' })); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '대상 고정 1대' })); });

  // Pending chunk: outside click dismisses the board query popover.
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  const outside = document.querySelector<HTMLButtonElement>('[data-outside]')!;
  await act(async () => {
    fireEvent(outside, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    fireEvent.click(outside);
  });
  expect(screen.queryByRole('button', { name: '대상 고정 1대' })).toBeNull();

  // Reopen and focus an unrelated external dialog: the board query popover must not protect it.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' })); });
  expect(screen.getByRole('button', { name: '대상 고정 1대' })).toBeVisible();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '외부 대화상자 열기' })); });
  const externalDialog = screen.getByRole('dialog', { name: '외부 대화상자' });
  const externalButton = within(externalDialog).getByRole('button', { name: '외부 버튼' });
  await act(async () => {
    fireEvent.focusIn(externalButton);
    externalButton.focus();
  });
  expect(screen.queryByRole('button', { name: '대상 고정 1대' })).toBeNull();
  // Close external dialog, reopen board query popover, resolve target chunk, and verify clicks inside the owned dialog stay protected.
  await act(async () => { fireEvent.keyDown(externalDialog, { key: 'Escape' }); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' })); });
  const boardTargetButton = screen.getByRole('button', { name: '대상 고정 1대' });
  await act(async () => { fireEvent.click(boardTargetButton); });
  await act(async () => {
    resolveChunk?.();
    await chunkPromise;
    await Promise.resolve();
  });
  const dialog = screen.getByRole('dialog', { name: '대상' });
  expect(dialog).toBeVisible();
  const checkbox = within(dialog).getByRole('checkbox', { name: 'PHOTO0103 선택' });
  await act(async () => {
    fireEvent(checkbox, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    fireEvent.click(checkbox);
  });
  expect(screen.getByRole('dialog', { name: '대상' })).toBeVisible();
  expect(boardTargetButton.isConnected).toBe(true);
  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }); });
  await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }); });
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();
  expect(screen.getByRole('button', { name: '대상 고정 1대' })).toBeVisible();
});
