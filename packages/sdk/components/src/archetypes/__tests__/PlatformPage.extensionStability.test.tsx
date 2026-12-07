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

function renderLateWorkspacePage() {
  const adapter = testAdapter();
  const slots = { contextBar: <MockQueryBar /> };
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
    const pagePopover = screen.getByRole('dialog', { name: '페이지 조건' });
    expect(within(pagePopover).getByRole('button', { name: '페이지 모달 열기' })).toBe(modalTrigger);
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

  // Workspace registers late: same input node, typed value, and focus survive into LineEditor.
  await act(async () => {
    mountWorkspace(true);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(document.querySelector('[data-workspace-toolbar]')).not.toBeNull();
  expect(input.isConnected).toBe(true);
  const linePopover = screen.getByRole('dialog', { name: '페이지 조건' });
  expect(linePopover).toBeVisible();
  expect(within(linePopover).getByRole('textbox', { name: '메모' })).toBe(input);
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
  const headPopover = screen.getByRole('dialog', { name: '페이지 조건' });
  expect(headPopover).toBeVisible();
  expect(within(headPopover).getByRole('textbox', { name: '메모' })).toBe(input);
  expect(input).toHaveValue('교체 후 입력');
  expect(input).toHaveFocus();
});
