import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSpace } from '@ap/kernel/testing';
import { Dialog, DialogContent, DialogTitle } from '@ap/ui';
import { PlatformPage } from '../PlatformPage';
import { WorkspaceQueryBarRow } from '../WorkspaceQueryBar';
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

function MockQueryBar() {
  useReportQueryBarStatus({ folded: true, editing: false, reasonKeys: [] });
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
  return <div>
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

it('keeps contextExtension mounted and its modal open across PageContextHead -> WorkspaceQueryBar owner swap', async () => {
  vi.useFakeTimers();
  let mountWorkspace!: (show: boolean) => void;
  function Page() {
    const [show, setShow] = useState(false);
    mountWorkspace = setShow;
    return <PlatformPage layout="fill" contextExtension={<StatefulExtension />}
      queryBarExtension={{ appliedPageSummary: [{ key: 'grain', label: '집계', value: '시간' }] }}>
      {show ? <Workspace /> : <div role="status">loading</div>}
    </PlatformPage>;
  }
  render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={testAdapter()} slots={{ contextBar: <MockQueryBar /> }}>
        <Page />
      </PlatformProvider>
    </I18nProvider>,
  );

  // Open the legacy page-condition disclosure and open a modal from inside contextExtension.
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /페이지 조건/ })); });
  const modalTrigger = screen.getByRole('button', { name: '페이지 모달 열기' });
  modalTrigger.focus();
  await act(async () => {
    fireEvent.click(modalTrigger);
    await vi.advanceTimersByTimeAsync(0);
  });
  const modal = screen.getByRole('dialog', { name: '페이지 조건 모달' });
  expect(modal).toBeVisible();

  // Workspace registers: contextExtension moves from PageContextHead to WorkspaceQueryBar without remounting.
  await act(async () => {
    mountWorkspace(true);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(modalTrigger.isConnected).toBe(true);
  expect(screen.getByRole('dialog', { name: '페이지 조건 모달' })).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '페이지 조건' })).toBeNull();

  // First Escape closes only the modal; then the page-conditions popover opens with the opener focused.
  await act(async () => {
    fireEvent.keyDown(modal, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '페이지 조건 모달' })).toBeNull();
  const pagePopover = screen.getByRole('dialog', { name: '페이지 조건' });
  expect(pagePopover).toBeVisible();
  expect(within(pagePopover).getByRole('button', { name: '페이지 모달 열기' })).toBe(modalTrigger);
  expect(modalTrigger).toHaveFocus();
});

it('defers the page-conditions popover when unpinning LineEditor while an owned modal is open', async () => {
  vi.useFakeTimers();
  render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={testAdapter()} slots={{ contextBar: <MockQueryBar /> }}>
        <PlatformPage layout="fill" contextExtension={<StatefulExtension />}
          queryBarExtension={{ appliedPageSummary: [{ key: 'grain', label: '집계', value: '시간' }] }}>
          <Workspace />
        </PlatformPage>
      </PlatformProvider>
    </I18nProvider>,
  );

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '집계 시간' })); });
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: '페이지 조건' })).getByRole('button', { name: '편집기 고정' })); });
  const pinned = document.querySelector<HTMLElement>('[data-context-editor-pinned]')!;
  const unpin = within(pinned).getByRole('button', { name: '편집기 고정 해제' });
  const modalTrigger = within(pinned).getByRole('button', { name: '페이지 모달 열기' });
  modalTrigger.focus();
  await act(async () => {
    fireEvent.click(modalTrigger);
    await vi.advanceTimersByTimeAsync(0);
  });
  const modal = screen.getByRole('dialog', { name: '페이지 조건 모달' });
  expect(modal).toBeVisible();

  await act(async () => {
    fireEvent.click(unpin);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(document.querySelector('[data-context-editor-pinned]')).toBeNull();
  expect(screen.queryByRole('dialog', { name: '페이지 조건' })).toBeNull();
  expect(modal).toBeVisible();

  await act(async () => {
    fireEvent.keyDown(modal, { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole('dialog', { name: '페이지 조건 모달' })).toBeNull();
  const pagePopover = screen.getByRole('dialog', { name: '페이지 조건' });
  expect(pagePopover).toBeVisible();
  expect(modalTrigger).toHaveFocus();
});
