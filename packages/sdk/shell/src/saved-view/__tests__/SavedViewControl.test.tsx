import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type GroupMember, type MenuViewPanels, type PlatformAdapter, type SavedViewStore, type SavedViewSupport, type UsageEvent } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, diagnoseSavedView, useSavedViewPanels, useSavedViewSupport, useTabWork, useUnsavedGuard, type UnsavedPanels } from '@ap/kernel';
import { PaneQueryDraftProvider, PaneScreenProvider, useHostPlatform, useLeaveRequest } from '@ap/kernel/host';
import { ToastProbe, createFakeSavedViewStore as createFakeViewStore, testAdapter, testSavedView as viewOf, testSession, testSpace, testViewCapabilities as ALL, useTestSavedViewTableSlots, useToastsForTest, type FakeSavedViewStore as FakeViewStore } from '@ap/kernel/testing';
import type { ViewSelectorProps } from '@ap/components';
import { AppSidebar } from '../../frame/AppSidebar';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { AppShell } from '../../frame/AppShell';
import { GROUPS, L1, baseSupport, gateOf, menu, mountScreen, period, pick, prepareScreen, registry, resetScreen, row, selector, session, startShare, toasts } from './test-support';

// Passes through to the real diagnosis; one test swaps in a stale view whose migration throws when applied.
vi.mock('@ap/kernel', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/kernel')>();
  return { ...actual, diagnoseSavedView: vi.fn(actual.diagnoseSavedView) };
});

// Passes through to the real selector; one test hears what a save that its switch question started answers (#4755).
const switchSave = vi.hoisted((): { heard: ((answer: void | boolean) => void) | null } => ({ heard: null }));
vi.mock('@ap/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components')>();
  const listened = (ask: NonNullable<ViewSelectorProps['onAskSwitch']>) => () => {
    const { onSaveAs, ...saves } = ask();
    return { ...saves, onSaveAs: async () => { const answer = await onSaveAs?.(); switchSave.heard?.(answer); return answer; } };
  };
  return { ...actual, ViewSelector: (props: ViewSelectorProps) => actual.ViewSelector(switchSave.heard && props.onAskSwitch ? { ...props, onAskSwitch: listened(props.onAskSwitch) } : props) };
});

let support: SavedViewSupport = baseSupport;
let platform: ReturnType<typeof useHostPlatform>;
function Conditions() { return <p>{useHostPlatform().global.roomNames?.join(',') ?? '기존 화면'}</p>; }
function usePanelsAfterOpen(options: Parameters<typeof useSavedViewPanels>[0]) {
  const [handed, setHanded] = useState<{ value: MenuViewPanels | null } | null>(null);
  useSavedViewPanels({
    ...options,
    value: handed ? handed.value : options.value,
    onOpen: (outcome, viewId) => {
      setHanded({ value: outcome === 'unreadable' || outcome?.instances?.length === 0 ? null : outcome });
      options.onOpen(outcome, viewId);
    },
  });
  useLayoutEffect(() => { if (handed) setHanded(null); }, [handed]);
}

function Probe() { useSavedViewSupport(support); platform = useHostPlatform(); return null; }
const mount = (store: FakeViewStore | undefined, url = '/', body: ReactNode = <GlobalContextBar />, screenRegistry = registry, adapter?: PlatformAdapter) =>
  mountScreen(store, url, <><Probe />{body}</>, screenRegistry, adapter);
beforeEach(() => { support = baseSupport; prepareScreen(); });
afterEach(() => { resetScreen(); switchSave.heard = null; });

describe('saved view delete Undo', () => {
  const deleted = { id: L1.id, version: 4 };
  const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  function DeleteSurface() {
    const [shown, setShown] = useState(true);
    const toasts = useToastsForTest();
    return <>
      {shown && <GlobalContextBar />}
      <button type="button" onClick={() => setShown(false)}>선택기 닫기</button>
      {toasts.map(toast => toast.action && <button type="button" key={toast.id} onClick={toast.action.onAction}>{toast.action.label}</button>)}
    </>;
  }

  async function pressDelete(user: ReturnType<typeof userEvent.setup>) {
    if (!screen.queryByRole('list', { name: '뷰 목록' })) await user.click(selector());
    await user.click(await screen.findByRole('button', { name: '포토 뷰 동작' }));
    await user.click(await screen.findByRole('menuitem', { name: '삭제' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 삭제' });
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 삭제' })).toBeNull());
  }

  function openDelete() {
    const store = createFakeViewStore([L1]);
    const remove = vi.spyOn(store, 'remove').mockImplementation(async id => {
      store.rows.delete(id);
      return { ok: true, value: deleted };
    });
    const restore = vi.fn<NonNullable<SavedViewStore['restore']>>(async () => {
      store.rows.set(L1.id, { ...L1, version: deleted.version + 1 });
      return { ok: true, value: { id: L1.id, version: deleted.version + 1, notRestored: 0 } };
    });
    mount(Object.assign(store, { restore }), `/?scopeId=MEM&${period}&roomNames=PHOTO`, <DeleteSurface />);
    return { user: userEvent.setup(), remove, restore };
  }

  async function pressUndo(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: '되돌리기' }));
  }

  it('offers Undo and restores with the deletion version and a fresh UUIDv4', async () => {
    const { user, remove, restore } = openDelete();
    await pressDelete(user);
    expect(toasts()).toContain('뷰를 삭제했습니다.');
    await pressUndo(user);
    expect(restore).toHaveBeenCalledExactlyOnceWith(L1.id, {
      expectedVersion: deleted.version, idempotencyKey: expect.stringMatching(uuidV4),
    });
    const deleteKey = remove.mock.calls[0]?.[1]?.idempotencyKey;
    expect(deleteKey).toMatch(uuidV4);
    expect(restore.mock.calls[0]?.[1].idempotencyKey).not.toBe(deleteKey);
    await waitFor(() => expect(toasts()).toContain('뷰를 되돌렸습니다.'));
  });

  it('sends only once when Delete is confirmed twice while sending', async () => {
    const { user, remove } = openDelete();
    const held = gateOf();
    remove.mockImplementationOnce(async () => {
      await held.promise;
      return { ok: true, value: deleted };
    });
    try {
      await pressDelete(user);
      expect(remove).toHaveBeenCalledTimes(1);
      await pressDelete(user);
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { held.release(); });
    }
  });

  it('warns after an unknown delete and retries with the same key', async () => {
    const { user, remove } = openDelete();
    remove.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    await pressDelete(user);
    const warning = await screen.findByText('지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.');
    expect(warning).toHaveAttribute('data-tone', 'warning');
    expect(screen.queryByRole('button', { name: '되돌리기' })).toBeNull();
    await pressDelete(user);
    expect(remove).toHaveBeenCalledTimes(2);
    const firstKey = remove.mock.calls[0]?.[1]?.idempotencyKey;
    expect(firstKey).toMatch(uuidV4);
    expect(remove.mock.calls[1]?.[1]?.idempotencyKey).toBe(firstKey);
    expect(await screen.findByRole('button', { name: '되돌리기' })).toBeVisible();
  });

  it('announces a legacy null receipt without offering Undo', async () => {
    const { user, remove } = openDelete();
    remove.mockResolvedValueOnce({ ok: true, value: null });
    await pressDelete(user);
    expect(await screen.findByText('뷰를 삭제했습니다.')).toBeVisible();
    expect(screen.queryByRole('button', { name: '되돌리기' })).toBeNull();
  });

  it.each([
    ['conflict', 'name-collision', '같은 이름의 뷰가 이미 있어 되돌리지 못했습니다.'],
    ['conflict', 'view-changed', '다른 곳에서 바뀌어 되돌리지 못했습니다.'],
    ['invalid', 'not-found', '삭제한 기록이 더 이상 없습니다.'],
    ['forbidden', undefined, '되돌릴 권한이 없습니다.'],
  ] as const)('reports an Undo refusal for %s (%s)', async (reason, detail, message) => {
    const { user, restore } = openDelete();
    restore.mockResolvedValueOnce({ ok: false, reason, detail });
    await pressDelete(user);
    await pressUndo(user);
    expect(await screen.findByText(`${message} 변경은 그대로 남아 있습니다.`)).toBeVisible();
  });

  it.each(['unavailable', 'throw'] as const)('reports unconfirmed Undo (%s)', async failure => {
    const { user, restore } = openDelete();
    if (failure === 'throw') restore.mockRejectedValueOnce(new Error('lost reply'));
    else restore.mockResolvedValueOnce({ ok: false, reason: failure });
    await pressDelete(user);
    await pressUndo(user);
    expect(await screen.findByText('되돌렸는지 확인하지 못했습니다. 화면을 새로 고쳐 확인해 주세요.')).toBeVisible();
  });

  it('announces the number of shares and defaults the restore skipped', async () => {
    const { user, restore } = openDelete();
    restore.mockResolvedValueOnce({ ok: true, value: { id: L1.id, version: 5, notRestored: 2 } });
    await pressDelete(user);
    await pressUndo(user);
    expect(await screen.findByText('뷰를 되돌렸습니다. 공유·기본값 2건은 되돌리지 못했습니다.')).toBeVisible();
  });

  it('restores after the saved-view selector unmounts', async () => {
    const { user, restore } = openDelete();
    await pressDelete(user);
    await user.click(screen.getByRole('button', { name: '선택기 닫기' }));
    expect(screen.queryByRole('button', { name: /^저장된 뷰:/ })).toBeNull();
    await pressUndo(user);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('뷰를 되돌렸습니다.')).toBeVisible();
  });
});

describe('saved view save blocks', () => {
  const reason = { ko: '패널 연결을 확인하세요.', en: 'Check the panel mapping.' };
  const otherReason = '패널 이름을 입력하세요.';
  function Draft({ initial = true }: { initial?: boolean }) {
    const [blocked, setBlocked] = useState(initial);
    usePanelsAfterOpen({ value: null, onOpen: () => {}, saveBlocked: blocked ? reason : undefined });
    return <button type="button" onClick={() => setBlocked(value => !value)}>초안 상태 전환</button>;
  }
  function TableDraft({ readReason }: { readReason: () => string | undefined }) {
    const { global } = useHostPlatform();
    const slots = useTestSavedViewTableSlots('home', global.scopeId);
    useLayoutEffect(() => slots?.register('tables', 'test-table', {
      value: {}, apply: () => {}, get blocked() { return readReason(); },
    }), [slots, readReason]);
    return null;
  }
  async function openSelected(body: ReactNode, rows = [L1]) {
    const user = userEvent.setup();
    const store = createFakeViewStore(rows);
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`, <>{body}<GlobalContextBar /></>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(selector());
    await pick(user, L1.name);
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    return { user, store };
  }

  it('keeps both blocked menu items focusable and restores both when the reason clears', async () => {
    const { user, store } = await openSelected(<Draft />);
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    const current = await screen.findByRole('menuitem', { name: '현재 뷰에 저장' });
    const copy = screen.getByRole('menuitem', { name: '새 뷰로 저장' });
    for (const action of [current, copy]) {
      expect(action).toHaveAttribute('aria-disabled', 'true');
      expect(action).toHaveAccessibleDescription(reason.ko);
      await user.click(action);
      expect(action).toHaveFocus();
      await user.keyboard('{Enter} ');
    }
    expect(screen.getByText(reason.ko)).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(store.calls).toEqual([]);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: '초안 상태 전환' }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByRole('menuitem', { name: '새 뷰로 저장' })).not.toHaveAttribute('aria-disabled', 'true');
    const enabled = screen.getByRole('menuitem', { name: '현재 뷰에 저장' });
    expect(enabled).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(enabled);
    expect(store.calls).toEqual(['update']);
  });

  it('shows the first reason and count, and describes the save action with every reason', async () => {
    const warn = vi.spyOn(console, 'warn');
    const { user } = await openSelected(<><Draft /><TableDraft readReason={() => otherReason} /></>);
    await user.click(screen.getByRole('button', { name: '저장' }));
    const action = await screen.findByRole('menuitem', { name: '새 뷰로 저장' });
    expect(screen.getByText(`${reason.ko} 외 1건`)).toBeVisible();
    expect(action).toHaveAccessibleDescription(`${reason.ko}\n${otherReason}`);
    expect(screen.getByText(`${reason.ko} 외 1건`).closest('[title]')).toHaveAttribute('title', `${reason.ko}\n${otherReason}`);
    expect(warn).not.toHaveBeenCalledWith('Saved view slot "panels" accepts one registration per screen.');
  });

  it.each([
    ['ko', '', '저장', '새 뷰로 저장', '화면의 저장 차단 사유를 확인하세요.'],
    ['en', { ko: '패널 연결을 확인하세요.', en: '  ' }, 'Save', 'Save as new view', 'Check why saving is blocked on this screen.'],
  ] as const)('announces a fallback for a blank reason in %s', async (lang, blank, saveLabel, newLabel, fallback) => {
    localStorage.setItem('platform:lang', lang);
    function BlankDraft() {
      useSavedViewPanels({ value: null, onOpen: () => {}, saveBlocked: blank });
      return null;
    }
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`, <><BlankDraft /><GlobalContextBar /></>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(await screen.findByRole('button', { name: saveLabel }));
    const action = await screen.findByRole('menuitem', { name: newLabel });
    expect(action).toHaveAttribute('aria-disabled', 'true');
    expect(action).toHaveAccessibleDescription(fallback);
    expect(screen.getByText(fallback)).toBeVisible();
    await user.click(action);
    expect(store.calls).toEqual([]);
  });

  it('blocks save-and-switch while leaving the decision open', async () => {
    const other = viewOf({ ...L1, id: 'l2', name: '둘째 뷰' } as never);
    const { user, store } = await openSelected(<Draft />, [L1, other]);
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row(other.name)));
    const save = await screen.findByRole('button', { name: '저장하고 이동' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(save).toHaveAccessibleDescription(reason.ko);
    await user.click(save);
    await user.keyboard('{Enter}');
    expect(save).toBeVisible();
    expect(store.calls).toEqual([]);
  });

  it('blocks submitting an already-open save dialog until the reason clears', async () => {
    const { user, store } = await openSelected(<Draft initial={false} />);
    const toggle = screen.getByRole('button', { name: '초안 상태 전환' });
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByLabelText('뷰 이름');
    const save = within(dialog).getByRole('button', { name: '저장' });
    await user.type(name, '복사본');
    fireEvent.click(toggle);
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(save).toHaveAccessibleDescription(reason.ko);
    await user.click(save);
    await user.type(name, '{Enter}');
    expect(store.calls).toEqual([]);
    fireEvent.click(toggle);
    await user.click(save);
    expect(store.calls).toEqual(['save']);
  });

  it('keeps the draft confirmation open while blocked and completes the same switch after clearing', async () => {
    const other = viewOf({ ...L1, id: 'l2', name: '둘째 뷰' } as never);
    const { user, store } = await openSelected(<Draft initial={false} />, [L1, other]);
    const toggle = screen.getByRole('button', { name: '초안 상태 전환' });
    act(() => platform.queryDraft.setDraftGlobal({ roomNames: ['ETCH'] }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row(other.name)));
    await user.click(await screen.findByRole('button', { name: '저장하고 이동' }));
    const dialog = await screen.findByRole('alertdialog', { name: '적용하지 않은 변경이 있습니다' });
    const save = within(dialog).getByRole('button', { name: '적용된 조건만 저장하고 이동' });
    fireEvent.click(toggle);
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(save).toHaveAccessibleDescription(reason.ko);
    await user.click(save);
    expect(save).toHaveFocus();
    expect(dialog).toBeVisible();
    await user.keyboard('{Enter}');
    expect(dialog).toBeVisible();
    expect(store.calls).toEqual([]);
    fireEvent.click(toggle);
    expect(dialog).toContainElement(save);
    expect(save).not.toHaveAttribute('aria-disabled');
    const unblockedClass = save.className;
    await user.keyboard('{Enter}');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 둘째 뷰'));
    expect(store.calls).toEqual(['update']);
    expect(unblockedClass.split(' ')).not.toContain('aria-disabled:opacity-50');
  });

  it.each(['setVisibility', 'requestOfficial'] as const)('reads the slot again before %s after creating the view', async write => {
    let currentReason: string | undefined;
    const { user, store } = await openSelected(<TableDraft readReason={() => currentReason} />);
    store.groups = GROUPS;
    const create = store.save;
    store.save = async input => {
      const result = await create(input);
      if (result.ok) currentReason = otherReason;
      return result;
    };
    const picker = await startShare(user);
    if (write === 'requestOfficial') await user.click(within(picker).getByRole('radio', { name: '공식 신청' }));
    const save = within(picker).getByRole('button', { name: '공유 대상 저장' });
    await user.click(save);
    expect(store.calls).toEqual(['save']);
    expect(picker).toBeVisible();
  });

  it('pauses sharing if a reason appears during the initial write and resumes without creating a second view', async () => {
    const { user, store } = await openSelected(<Draft initial={false} />);
    const toggle = screen.getByRole('button', { name: '초안 상태 전환' });
    store.groups = GROUPS;
    let release!: () => void;
    store.saveHold = new Promise<void>(resolve => { release = resolve; });
    const picker = await startShare(user);
    const save = within(picker).getByRole('button', { name: '공유 대상 저장' });
    await user.click(save);
    expect(store.calls).toEqual(['save']);
    fireEvent.click(toggle);
    await act(async () => release());
    expect(store.calls).toEqual(['save']);
    expect(save).toHaveAccessibleDescription(reason.ko);
    fireEvent.click(toggle);
    await user.click(save);
    expect(store.calls).toEqual(['save', 'setVisibility']);
  });
});

describe('SavedViewControl in the query tool row', () => {
  it('disables picking during the first-entry decision and applies a pick after the deadline', async () => {
    vi.useFakeTimers();
    try {
      const manual = viewOf({ ...L1, id: 'manual', name: '수동 뷰', context: { ...L1.context, roomNames: ['ETCH'] } });
      const store = createFakeViewStore([L1, manual], { 'u1:home': L1.id });
      let release = () => {};
      store.getHold.set(L1.id, new Promise<void>(resolve => { release = resolve; }));
      const chosen = createRegistry({
        spaces: registry.spaces, groups: registry.groups,
        menus: [menu('home', '/', { requiresScope: false, savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } })],
      });
      window.history.replaceState(null, '', '/');
      render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><Probe /><GlobalContextBar /></PlatformProvider></I18nProvider>);
      await act(async () => {});
      expect(store.reads).toContain('get');
      expect(screen.getByText('조건을 적용하고 있습니다.', { selector: 'p' })).toBeVisible();
      expect(selector()).toBeDisabled();

      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(selector()).toBeEnabled();
      expect(platform.global.from).toBe('2026-09-25T00:00:00');
      fireEvent.click(selector());
      fireEvent.click(screen.getByRole('button', row(manual.name)));
      const drop = screen.queryByRole('button', { name: '버리고 이동' });
      await act(async () => { if (drop) fireEvent.click(drop); });
      expect(platform.global.roomNames).toEqual(['ETCH']);

      await act(async () => release());
      expect(platform.global.roomNames).toEqual(['ETCH']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('mounts a persistent polite live region before publishing the pending query status', async () => {
    vi.useFakeTimers();
    try {
      const store = createFakeViewStore([L1], { 'u1:home': L1.id });
      let release = () => {};
      store.getHold.set(L1.id, new Promise<void>(resolve => { release = resolve; }));
      const chosen = createRegistry({
        spaces: registry.spaces, groups: registry.groups,
        menus: [menu('home', '/', { requiresScope: false, savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } })],
      });
      let regionAtMount: Element | null = null;
      let textAtMount: string | null = null;
      // The share session owns its own polite region for short-link issuing; this test pins the query status region.
      const queryRegion = () => document.querySelector('[aria-live="polite"]:not([data-share-issuing-status])');
      function MountProbe() {
        useLayoutEffect(() => {
          regionAtMount = queryRegion();
          textAtMount = regionAtMount?.textContent ?? null;
        }, []);
        return null;
      }
      window.history.replaceState(null, '', '/');
      render(<I18nProvider><PlatformProvider registry={chosen} adapter={testAdapter({ session: () => session })} savedViews={store}><Probe /><GlobalContextBar /><MountProbe /></PlatformProvider></I18nProvider>);
      expect(regionAtMount).not.toBeNull();
      expect(textAtMount).toBe('');
      await act(async () => {});
      const region = queryRegion();
      expect(region).toBe(regionAtMount);
      expect(region).toHaveTextContent('조건을 적용하고 있습니다.');
      await act(async () => release());
      expect(queryRegion()).toBe(regionAtMount);
      expect(region).toHaveTextContent('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('puts the selector in the existing tool-row group, with the save menu, and no extra row', async () => {
    mount(createFakeViewStore([L1]), `/?scopeId=MEM&${period}`);
    const actions = await screen.findByRole('group', { name: '조회 조건 동작' });
    expect(within(actions).getByRole('button', { name: /^저장된 뷰:/ })).toBeTruthy();
    expect(within(actions).getByRole('button', { name: '저장' })).toBeTruthy();
    expect(screen.getAllByRole('group', { name: '조회 조건 동작' })).toHaveLength(1);
  });

  it('opens the selector directly from the folded overflow and preserves the edited selection', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([L1]), `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(screen.getByRole('button', { name: '조회 조건 접기' }));
    const region = screen.getByRole('region', { name: '조회 조건' });
    const overflow = within(region).getByRole('button', { name: '조회 조건 동작' });
    await user.click(overflow);
    await user.click(screen.getByRole('menuitem', { name: '뷰 선택' }));
    expect(await screen.findByRole('searchbox', { name: '뷰 이름 검색' })).toHaveFocus();
    expect(screen.getByRole('button', { name: '저장' })).toBeVisible();
    await pick(user, '포토 뷰');
    await waitFor(() => expect(overflow).toHaveFocus());
    expect(region).toHaveAttribute('data-query-bar-collapsed');
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(overflow);
    await user.click(screen.getByRole('menuitem', { name: '뷰 선택' }));
    expect(await screen.findByText('수정됨')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    expect(await screen.findByLabelText('뷰 이름')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(overflow).toHaveFocus());
    await user.click(within(region).getByRole('button', { name: '조회 조건 펼치기' }));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    expect(within(region).getByText('수정됨')).toBeTruthy();
  });

  it.each([
    ['no store injected', () => mount(undefined, `/?scopeId=MEM&${period}`)],
    ['a menu that is not an Apply menu', () => mount(createFakeViewStore([L1]), `/live?scopeId=MEM&${period}`)],
    ['a board pane', () => {
      const screens = { p1: { menuId: 'home', params: {}, query: `?scopeId=MEM&${period}` } };
      return mount(createFakeViewStore([L1]), '/?scopeId=MEM', <PaneQueryDraftProvider screens={screens}><PaneScreenProvider paneId="p1" screen={screens.p1} onChange={() => {}} onLeave={() => {}}><GlobalContextBar /></PaneScreenProvider></PaneQueryDraftProvider>);
    }],
  ])('draws no selector for %s', async (_name, run) => {
    run();
    await act(async () => {});
    expect(screen.queryByRole('button', { name: /^저장된 뷰:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
  });

  it('names what each reset-like control acts on, and keeps revert-to-saved in the save menu', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([L1]), `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    expect(screen.getByRole('button', { name: '초안 되돌리기' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '조건 초기화' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '초기화' })).toBeNull();
    expect(screen.queryByRole('button', { name: '되돌리기' })).toBeNull();
    await user.click(selector());
    await pick(user, '포토 뷰');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByRole('menuitem', { name: '저장본으로 되돌리기' })).toBeTruthy();
  });

  it('keeps recent conditions apart from the saved view list', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([L1]), `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    const list = await screen.findByRole('list', { name: '뷰 목록' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(screen.getByRole('dialog')).queryByText(/최근 조건/)).toBeNull();
  });

  it('shows what a restore left out as read-only text', async () => {
    const user = userEvent.setup();
    const other = viewOf({ id: 'l2', name: '라인 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null, context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', lineNames: ['L1'] } } as never);
    mount(createFakeViewStore([L1, other]), `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '라인 뷰');
    await waitFor(() => expect(screen.getByText(/메뉴가 지원하지 않아 제외: Line/)).toBeTruthy());
    expect(screen.getByText(/메뉴가 지원하지 않아 제외: Line/).closest('button, input')).toBeNull();
  });

  it('changes nothing when the store refuses the save, and reports it', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.failSave = true;
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await user.click(await screen.findByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    await user.type(await screen.findByLabelText('뷰 이름'), '새 뷰');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(selector()).toHaveAccessibleName('저장된 뷰: 저장하지 않은 조건');
    expect(store.rows.size).toBe(0);
  });

  it('lists out-of-date views with their reason in 뷰 관리', async () => {
    const user = userEvent.setup();
    const stale = viewOf({ id: 'l3', name: '낡은 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null, context: { condition: { gone: ['x'] } } } as never);
    mount(createFakeViewStore([L1, stale]), `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 관리' });
    await user.click(within(dialog).getByRole('radio', { name: /낡음·권한 부족/ }));
    expect(within(dialog).getByText(/낡은 뷰/)).toBeTruthy();
    expect(within(dialog).queryByText(/포토 뷰/)).toBeNull();
  });

  it('closes 저장 → 공유 대상 → 새 그룹 one Escape at a time and returns focus to the save button', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const save = await screen.findByRole('button', { name: '저장' });
    await user.click(save);
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    await user.type(await screen.findByLabelText('뷰 이름'), '공유 뷰');
    await user.click(screen.getByRole('radio', { name: /공유 대상 지정/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    const picker = await screen.findByRole('dialog', { name: '공유 대상' });
    expect(store.rows.size).toBe(0);
    await user.click(within(picker).getByRole('button', { name: '새 그룹 만들기' }));
    expect(screen.getByRole('dialog', { name: '새 그룹 만들기' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '새 그룹 만들기' })).toBeNull();
    expect(screen.getByRole('dialog', { name: '공유 대상' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '새 그룹 만들기' })));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(save));
    expect(store.rows.size).toBe(0);
  });

  it('saves and shares only after 공유 대상 저장, and changes nothing before the store answers', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = [{ group: { id: 'g1', kind: 'custom', name: '야간조', memberCount: 2 }, members: [], capabilities: { canView: true, canEditMembers: true, canRename: true, canDelete: true } }];
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await user.click(await screen.findByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    await user.type(await screen.findByLabelText('뷰 이름'), '공유 뷰');
    await user.click(screen.getByRole('radio', { name: /공유 대상 지정/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    const picker = await screen.findByRole('dialog', { name: '공유 대상' });
    await user.click(await within(picker).findByRole('checkbox', { name: '야간조 (2명)' }));
    expect(store.calls).toEqual([]);
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await waitFor(() => expect(toasts().join(' ')).toContain('공유 대상을 정했습니다'));
    expect([...store.rows.values()][0]?.visibility).toEqual({ kind: 'groups', groupIds: ['g1'] });
    expect(store.calls).toEqual(['save', 'setVisibility']);
  });
});

describe('sharing keeps its input until the store answers ok (C1)', () => {
  it('holds the picker open and disabled while the save is pending, then closes on ok', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const save = store.save;
    store.save = async input => { await gate; return save(input); };
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const picker = await startShare(user);
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    expect(screen.getByRole('dialog', { name: '공유 대상' })).toBeTruthy();
    expect(within(picker).getByRole('button', { name: '공유 대상 저장' })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect([...store.rows.values()][0]?.visibility).toEqual({ kind: 'groups', groupIds: ['g1'] });
  });

  it('keeps the name and the chosen group when the share is refused, and retries without a second view', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    store.failShare = true;
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const picker = await startShare(user);
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    expect(await within(screen.getByRole('dialog', { name: '공유 대상' })).findByRole('alert')).toHaveTextContent('공유 뷰');
    expect(within(picker).getByRole('checkbox', { name: '야간조 (2명)' })).toBeChecked();
    store.failShare = false;
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(store.calls.filter(c => c === 'save')).toHaveLength(1);
    expect(store.rows.size).toBe(1);
    expect([...store.rows.values()][0]?.visibility).toEqual({ kind: 'groups', groupIds: ['g1'] });
  });

  // #2046: the share step retries at the version it created; a conflict rereads the view before the next try.
  it('a share applied whose answer was lost reads as done at once, not as a refusal', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    const real = store.setVisibility;
    let lost = true;
    store.setVisibility = async (...args) => { const result = await real(...args); if (lost) { lost = false; return { ok: false as const, reason: 'unavailable' as const }; } return result; };
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const picker = await startShare(user);
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(toasts().join(' ')).toContain('공유 대상을 정했습니다'));
    expect(store.rows.size).toBe(1);
    expect([...store.rows.values()][0]?.visibility).toEqual({ kind: 'groups', groupIds: ['g1'] });
  });
  it('a share that conflicts with a change made elsewhere rereads the version, and the retry shares it', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    const save = store.save;
    // Someone else changes the new view right after it is created.
    store.save = async input => { const result = await save(input); if (result.ok) store.rows.set(result.value.view.id, { ...result.value.view, name: 'renamed', version: 3 }); return result; };
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const picker = await startShare(user);
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    expect(await within(screen.getByRole('dialog', { name: '공유 대상' })).findByRole('alert')).toHaveTextContent('다른 곳에서 먼저 바뀌었습니다');
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(store.calls.filter(c => c === 'save')).toHaveLength(1);
    expect([...store.rows.values()][0]).toMatchObject({ version: 4, visibility: { kind: 'groups', groupIds: ['g1'] } });
  });
  // The conflict text says the latest version was loaded, so it shows only when the reread could read it.
  it.each([
    ['denied', (store: FakeViewStore, id: string) => { store.denied.add(id); }, '저장할 권한이 없습니다'],
    ['throwing', (store: FakeViewStore) => { store.failGet = true; }, '잠시 뒤 다시 시도하세요.'],
  ])('a share conflict whose reread is %s keeps the picker and says why, not that the latest version was loaded', async (_name, breakRead, text) => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    const save = store.save;
    store.save = async input => { const result = await save(input); if (result.ok) { store.rows.set(result.value.view.id, { ...result.value.view, version: 3 }); breakRead(store, result.value.view.id); } return result; };
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const picker = await startShare(user);
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    const alert = await within(screen.getByRole('dialog', { name: '공유 대상' })).findByRole('alert');
    expect(alert).toHaveTextContent(text);
    expect(alert).not.toHaveTextContent('다른 곳에서 먼저');
    expect(within(picker).getByRole('checkbox', { name: '야간조 (2명)' })).toBeChecked();
    expect(toasts().join(' ')).not.toContain('공유 대상을 정했습니다');
  });

  it('keeps the picker when the first save is refused and saves on the retry', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    store.failSave = true;
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const picker = await startShare(user);
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    expect(await within(screen.getByRole('dialog', { name: '공유 대상' })).findByRole('alert')).toBeTruthy();
    expect(store.rows.size).toBe(0);
    store.failSave = false;
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(store.rows.size).toBe(1);
  });
});

describe('menu keys are declared once (C2, C3)', () => {
  it('forwards tables through a menu-schema migration (#2492)', async () => {
    const user = userEvent.setup();
    const tables = { raw: { groups: { basis: '[]', items: [{ id: 'u:g', label: 'G', members: ['a'] }] } } };
    support = { ...baseSupport, menuSchemaVersion: 2, migrate: (_from, view) => ({ ok: true, view: { ...view, menuSchemaVersion: 2, tables }, preview: [{ key: 'menuSchemaVersion', before: 1, after: 2 }] }) };
    const store = createFakeViewStore([{ ...L1, name: '표 이전' } as never]);
    mount(store, `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 관리' });
    await user.click(within(dialog).getByRole('radio', { name: /낡음·권한 부족/ }));
    await user.click(within(dialog).getAllByRole('button', { name: /표 이전/ })[0]!);
    await user.click(await within(dialog).findByRole('button', { name: '미리 본 내용으로 갱신' }));
    await waitFor(() => expect(store.rows.get('l1')).toMatchObject({ menuSchemaVersion: 2, tables }));
  });
  it('shows a view saved with time and roomNames as up to date when only the menu keys are declared', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([L1]), `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 관리' });
    await user.click(within(dialog).getByRole('radio', { name: /낡음·권한 부족/ }));
    expect(within(dialog).queryByText(/포토 뷰/)).toBeNull();
  });

  it('raises the menu schema version with the migrated content, so the view becomes selectable', async () => {
    const user = userEvent.setup();
    support = { ...baseSupport, menuSchemaVersion: 2, migrate: (_from, view) => ({ ok: true, view: { ...view, menuSchemaVersion: 2 }, preview: [{ key: 'menuSchemaVersion', before: 1, after: 2 }] }) };
    const store = createFakeViewStore([{ ...L1, name: '이전 뷰' } as never]);
    mount(store, `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 관리' });
    await user.click(within(dialog).getByRole('radio', { name: /낡음·권한 부족/ }));
    await user.click(within(dialog).getAllByRole('button', { name: /이전 뷰/ })[0]!);
    await user.click(await within(dialog).findByRole('button', { name: '미리 본 내용으로 갱신' }));
    await waitFor(() => expect((store.rows.get('l1') as { menuSchemaVersion: number }).menuSchemaVersion).toBe(2));
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: '미리 본 내용으로 갱신' })).toBeNull());
  });
});

describe('an unapplied draft is not dropped silently (C4)', () => {
  it('says so before save-and-switch, and cancelling neither saves nor switches', async () => {
    const user = userEvent.setup();
    const L2 = viewOf({ ...L1, id: 'l2', name: '둘째 뷰' } as never);
    const store = createFakeViewStore([L1, L2]);
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '포토 뷰');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => platform.queryDraft.setDraftGlobal({ roomNames: ['ETCH'] }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row('둘째 뷰')));
    await user.click(await screen.findByRole('button', { name: '저장하고 이동' }));
    const ask = await screen.findByRole('alertdialog', { name: '적용하지 않은 변경이 있습니다' });
    expect(ask).toHaveTextContent('적용하지 않은 변경');
    expect(ask).toHaveTextContent('사라집니다');
    await user.click(within(ask).getByRole('button', { name: '취소' }));
    expect(store.calls).not.toContain('update');
    expect(selector()).toHaveAccessibleName(expect.stringContaining('포토 뷰'));
  });

  it('saves the applied conditions and switches after the user confirms', async () => {
    const user = userEvent.setup();
    const L2 = viewOf({ ...L1, id: 'l2', name: '둘째 뷰' } as never);
    const store = createFakeViewStore([L1, L2]);
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '포토 뷰');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => platform.queryDraft.setDraftGlobal({ roomNames: ['ETCH'] }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row('둘째 뷰')));
    await user.click(await screen.findByRole('button', { name: '저장하고 이동' }));
    await user.click(within(await screen.findByRole('alertdialog', { name: '적용하지 않은 변경이 있습니다' })).getByRole('button', { name: '적용된 조건만 저장하고 이동' }));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 둘째 뷰'));
    expect(store.calls).toContain('update');
  });
});

describe('a switch asks only when something would be lost (UX-1)', () => {
  it('switches at once from the conditions the screen was opened with', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([L1]), `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', row('포토 뷰')));
    expect(screen.queryByRole('dialog', { name: '변경한 내용을 어떻게 할까요?' })).toBeNull();
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
  });

  it('asks once the user applied other conditions without a view', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([L1]), `/?scopeId=MEM&${period}&roomNames=ETCH`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await screen.findByRole('button', { name: /^저장된 뷰:/ });
    act(() => platform.setGlobal({ roomNames: ['PHOTO'] }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row('포토 뷰')));
    expect(await screen.findByRole('dialog', { name: '변경한 내용을 어떻게 할까요?' })).toBeTruthy();
  });

  // #2046: a conflict rereads the list; when the selected view is gone from it, the edit is still the user's, not a fresh start.
  it.each([
    ['deleted elsewhere', (store: FakeViewStore) => { store.rows.delete('l1'); }],
    ['no longer readable', (store: FakeViewStore) => {
      const list = store.list;
      store.list = async key => (await list(key)).map(item => (!item.denied && item.view.id === L1.id ? { id: L1.id, denied: true as const, reason: 'scope' as const } : item));
    }],
  ])('a conflict whose reread no longer lists the edited view (%s) still asks before the next pick, and saving it as new keeps the input', async (_name, lose) => {
    const user = userEvent.setup();
    const L2 = viewOf({ ...L1, id: 'l2', name: '둘째 뷰' } as never);
    const store = createFakeViewStore([L1, L2]);
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '포토 뷰');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await waitFor(() => expect(screen.getByText('수정됨')).toBeTruthy());
    store.update = async () => { lose(store); return { ok: false as const, reason: 'conflict' as const }; };
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 저장하지 않은 조건'));
    expect(platform.global.roomNames).toEqual(['ETCH']);
    // The hook drops the id it can no longer show, so a reload does not try to recover it.
    // The name follows the reread at once; the id is dropped by the effect after that render, so wait for it.
    await waitFor(() => expect(Object.entries(window.sessionStorage).filter(([key, id]) => key.startsWith('platform:saved-view:main-selected:v2:') && id)).toEqual([]));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row('둘째 뷰')));
    const ask = await screen.findByRole('dialog', { name: '변경한 내용을 어떻게 할까요?' });
    await user.click(within(ask).getByRole('button', { name: '새 뷰로 저장하고 이동' }));
    await user.type(await screen.findByLabelText('뷰 이름'), '살린 뷰');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(([...store.rows.values()].find(view => view.name === '살린 뷰') as { context: { roomNames?: unknown } } | undefined)?.context.roomNames).toEqual(['ETCH']));
  });

  // The panels answer for themselves (#4638): a lost view whose panels alone had changed leaves nothing behind once they are gone, and its chart asks for itself.
  it.each([null, 'easy', 'costly'] as const)('a lost view whose panels alone had changed asks only for what they still report (%s)', async after => {
    const user = userEvent.setup();
    const L2 = viewOf({ ...L1, id: 'l2', name: '둘째 뷰' } as never);
    const graph = (id: string): MenuViewPanels => ({ version: 1, instances: [{ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] }] });
    let change!: (unsaved: UnsavedPanels | null) => void;
    function Panels() {
      const [now, update] = useState<{ value: MenuViewPanels; unsaved: UnsavedPanels | null; lifetime: object }>(() => ({ value: graph('p'), unsaved: null, lifetime: {} }));
      change = unsaved => update(last => ({ ...last, value: graph('q'), unsaved }));
      useSavedViewPanels({ ...now, onOpen: () => update({ value: graph('p'), unsaved: null, lifetime: {} }) });
      return null;
    }
    const store = createFakeViewStore([viewOf({ ...L1, panels: graph('p') } as never), L2]);
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`, <><GlobalContextBar /><Panels /></>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '포토 뷰');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => change('costly'));
    await waitFor(() => expect(screen.getByText('수정됨')).toBeTruthy());
    store.update = async () => { store.rows.delete('l1'); return { ok: false as const, reason: 'conflict' as const }; };
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 저장하지 않은 조건'));
    act(() => change(after));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row('둘째 뷰')));
    if (after) expect(await screen.findByRole('dialog', { name: '변경한 내용을 어떻게 할까요?' })).toBeTruthy();
    else await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 둘째 뷰'));
  });
});

describe('the selection survives folding the query bar (C5)', () => {
  it('keeps the edited view while folding and unfolding', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([L1]), `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '포토 뷰');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await waitFor(() => expect(screen.getByText('수정됨')).toBeTruthy());
    for (const name of ['조회 조건 접기', '조회 조건 펼치기', '조회 조건 접기']) {
      await user.click(screen.getByRole('button', { name }));
      if (name === '조회 조건 펼치기') {
        expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰');
        expect(screen.getByText('수정됨')).toBeTruthy();
      } else {
        await user.click(screen.getByRole('button', { name: '조회 조건 동작' }));
        await user.click(screen.getByRole('menuitem', { name: '뷰 선택' }));
        expect(await screen.findByRole('button', { ...row('포토 뷰'), current: true })).toBeVisible();
        await user.keyboard('{Escape}');
      }
    }
  });
});

describe('approval review', () => {
  const frame = () => screen.queryByRole('region', { name: '승인 검토' });

  function setup({ requester = 'u9', schema = 1, lookupPeople, listGroups, userName }: { requester?: string; schema?: number; lookupPeople?: PlatformAdapter['lookupPeople']; listGroups?: SavedViewStore['listGroups']; userName?: string } = {}) {
    const user = userEvent.setup();
    if (L1.kind !== 'menu-view') throw new Error('Expected menu view fixture');
    const approved = { ...L1, id: 'request', ownerId: requester, approval: 'approved' as const };
    const waiting = { ...approved, name: '공식 신청', approval: 'pending' as const, menuSchemaVersion: schema,
      context: { ...L1.context, roomNames: ['CVD'] }, version: approved.version + 1 };
    const store = createFakeViewStore([L1, waiting]);
    store.caps.set(waiting.id, { ...ALL, canApprove: requester !== 'u1' });
    store.requests = requester === 'u1' ? [] : [{ viewId: waiting.id, requestedBy: requester, requestedAt: 1, targetVersion: waiting.version, changes: [], approvedCopy: approved }];
    if (listGroups) store.listGroups = listGroups;
    const reviewRegistry = createRegistry({ spaces: registry.spaces, groups: registry.groups,
      menus: [menu('home', '/', { component: Conditions }), menu('live', '/live', { requiresScope: false })] });
    let currentSession = userName === undefined ? session : testSession(['platform:view'], { user: { id: 'u1', name: userName } });
    let notify = () => {};
    const adapter = testAdapter({
      session: () => currentSession,
      subscribe: listener => { notify = listener; return () => {}; },
      ...(lookupPeople ? { lookupPeople } : {}),
    });
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`, <AppShell><Conditions /><GlobalContextBar /></AppShell>, reviewRegistry, adapter);
    const replaceSession = () => {
      currentSession = currentSession === session ? testSession(['platform:view'], { user: { id: 'u2' } }) : session;
      notify();
    };
    async function reviewButton(filter = '승인 대기') {
      await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
      await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
      const dialog = within(await screen.findByRole('dialog', { name: '뷰 관리' }));
      await user.click(dialog.getByRole('radio', { name: filter }));
      await user.click(await dialog.findByRole('button', row(waiting.name)));
      return dialog.getByRole('button', { name: '검토 열기' });
    }
    async function open(filter?: string) {
      await user.click(await reviewButton(filter));
      return within(await screen.findByRole('region', { name: '승인 검토' }));
    }
    return { user, store, waiting, open, reviewButton, replaceSession };
  }

  // A pending row of a view that is not official reads the same whether it is the first request or one resubmitted after a
  // rejection or revocation: the wording follows the current visibility, never the request history (#3262).
  it.each([
    { request: 'publication request', visibility: 'private', approvedCopy: 'absent', label: '공식 등록 신청', heading: '신청 내용' },
    { request: 'edit with an approved copy', visibility: 'official', approvedCopy: 'available', label: '승인본 → 신청본', heading: '이전 승인본과 차이' },
    { request: 'edit without access to the approved copy', visibility: 'official', approvedCopy: 'absent', label: '공식 뷰 변경 신청', heading: '이전 승인본과 차이' },
    { request: 'edit whose approved copy cannot be restored', visibility: 'official', approvedCopy: 'stale', label: '공식 뷰 변경 신청', heading: '이전 승인본과 차이' },
  ] as const)('uses the appropriate review copy for $request', async ({ visibility, approvedCopy, label, heading }) => {
    const { store, waiting, open } = setup();
    store.rows.set(waiting.id, { ...waiting, visibility: { kind: visibility } });
    const approved = { ...waiting, visibility: { kind: 'official' as const }, approval: 'approved' as const,
      menuSchemaVersion: approvedCopy === 'stale' ? 99 : 1 };
    store.requests = [{ viewId: waiting.id, requestedBy: waiting.ownerId, requestedAt: 1, targetVersion: waiting.version,
      changes: ['조회 조건 요약'], ...(approvedCopy !== 'absent' && { approvedCopy: approved }) }];

    const review = await open();
    expect(review.getByText(label)).toBeVisible();
    expect(review.queryByText('승인본 → 신청본') !== null).toBe(approvedCopy === 'available');
    expect(screen.getByRole('heading', { name: heading })).toBeVisible();
    expect(screen.getByText('조회 조건 요약')).toBeVisible();
    expect(screen.queryByRole('button', { name: '승인본 화면 보기' }) !== null).toBe(approvedCopy === 'available');
  });

  it('previews both copies at the same address and keeps the selection and unapplied draft on close', async () => {
    const { user, open } = setup();
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(selector());
    await pick(user, L1.name);
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => platform.queryDraft.setDraftGlobal({ roomNames: ['ETCH'] }));
    const address = window.location.href;

    const review = await open();
    const body = within(screen.getByRole('region', { name: '검토 본문' }));
    expect(body.getByText('CVD')).toBeVisible();
    expect(review.getByText('현재 화면: 신청본')).toBeVisible();
    const toggle = screen.getByRole('button', { name: '승인본 화면 보기', pressed: false });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(body.getByText('PHOTO')).toBeVisible();
    expect(review.getByText('현재 화면: 승인본')).toBeVisible();
    expect(window.location.href).toBe(address);
    expect(screen.getByText('승인 후 공개 대상')).toBeVisible();
    expect(screen.getByText('공식', { exact: true })).toBeVisible();

    await user.click(review.getByRole('button', { name: '검토 닫기' }));
    expect(window.location.href).toBe(address);
    expect(platform.queryDraft.draft.global.roomNames).toEqual(['ETCH']);
    // Closing hands focus to the main region on the next frame; opening the selector before that would lose the list.
    await waitFor(() => expect(document.getElementById('platform-main')).toHaveFocus());
    await user.click(selector());
    expect(await screen.findByRole('button', { ...row(L1.name), current: true })).toBeVisible();
  });

  it.each([['반려', '승인 대기', 'u9'], ['거두기', '전체', 'u1'], ['반려', '낡음·권한 부족', 'u9']] as const)(
    'allows %s from %s when the menu schema cannot restore the proposal', async (action, filter, requester) => {
      const { user, store, waiting, open } = setup({ requester, schema: 99 });
      const review = await open(filter);
      expect(screen.getByRole('region', { name: '검토 본문' })).toHaveTextContent('메뉴 화면 버전이 달라');
      if (action === '반려') {
        expect(review.getByRole('button', { name: '승인' })).toBeDisabled();
        await user.click(review.getByRole('button', { name: '반려…' }));
        const dialog = within(screen.getByRole('dialog', { name: '반려' }));
        await user.type(dialog.getByRole('textbox', { name: '반려 이유' }), '화면 버전 갱신 필요');
        await user.click(dialog.getByRole('button', { name: '반려' }));
      } else await user.click(review.getByRole('button', { name: '신청 거두기' }));
      await waitFor(() => expect(frame()).toBeNull());
      expect(store.rows.get(waiting.id)?.approval).toBe(action === '반려' ? 'rejected' : 'none');
    },
  );

  it.each(['fresh version', 'denied', 'not readable', 'no longer pending', 'other owner', 'no withdrawal right'] as const)(
    'rechecks an owner withdrawal without queue metadata after %s', async change => {
      const { user, store, waiting, open } = setup({ requester: 'u1' });
      const withdraw = vi.spyOn(store, 'withdraw');
      const review = await open();
      expect(screen.queryByRole('heading', { name: '이전 승인본과 차이' })).not.toBeInTheDocument();
      expect(review.queryByRole('button', { name: '승인' })).not.toBeInTheDocument();
      const latest = { ...waiting, version: waiting.version + 1 };
      store.rows.set(waiting.id, change === 'no longer pending' ? { ...latest, approval: 'none' }
        : change === 'other owner' ? { ...latest, ownerId: 'u9' } : latest);
      if (change === 'denied') store.denied.add(waiting.id);
      if (change === 'not readable') store.caps.set(waiting.id, { ...ALL, canView: false });
      if (change === 'no withdrawal right') vi.spyOn(store, 'get').mockResolvedValueOnce({ view: latest, capabilities: { ...ALL, canWithdraw: false } });
      await user.click(review.getByRole('button', { name: '신청 거두기' }));
      if (change === 'fresh version') {
        await waitFor(() => expect(frame()).toBeNull());
        expect(withdraw).toHaveBeenCalledExactlyOnceWith(waiting.id, { expectedVersion: latest.version });
        expect(store.rows.get(waiting.id)?.approval).toBe('none');
      } else {
        expect(await review.findByRole('alert')).toBeVisible();
        expect(withdraw).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['menu', 'Scope', 'session'] as const)('closes review when %s changes and stays closed after returning', async change => {
    const { open, replaceSession, store } = setup();
    await open();
    const original = platform.appliedUrl;
    Object.defineProperty(document.getElementById('platform-main')!, 'scrollTo', { configurable: true, value: () => {} });
    const leave = change === 'session' ? replaceSession
      : () => { platform.navigate(change === 'menu' ? '/live' : original.replace('scopeId=MEM', 'scopeId=FDRY')); };
    act(leave);
    await waitFor(() => expect(frame()).toBeNull());
    if (change === 'session') expect(platform.user.id).toBe('u2');
    else expect(platform.appliedUrl).not.toBe(original);
    act(change === 'session' ? replaceSession : () => { platform.navigate(original); });
    await waitFor(() => {
      expect(platform.user.id).toBe('u1');
      expect(platform.appliedUrl).toBe(original);
      expect(platform.scope.status).toBe('valid');
    });
    expect(frame()).toBeNull();
    expect(store.calls).toEqual([]);
  });

  it.each(['denied', 'version mismatch'] as const)('keeps review closed and sends no write after a fresh read reports %s', async failure => {
    const { user, store, waiting, reviewButton } = setup();
    const button = await reviewButton();
    if (failure === 'denied') store.denied.add(waiting.id);
    else store.rows.set(waiting.id, { ...waiting, version: waiting.version + 1 });
    await user.click(button);
    await waitFor(() => expect(screen.getByText('뷰를 불러오지 못했습니다.', { selector: 'li' })).toBeInTheDocument());
    expect(frame()).toBeNull();
    expect(store.calls).toEqual([]);
  });

  it('keeps review closed when Back changes the address while the pending read is delayed', async () => {
    const { user, store, reviewButton } = setup();
    const button = await reviewButton();
    const original = platform.appliedUrl;
    const earlier = original.replace('roomNames=PHOTO', 'roomNames=ETCH');
    const get = store.get.bind(store);
    const gate = gateOf();
    vi.spyOn(store, 'get').mockImplementation(async id => {
      await gate.promise;
      return get(id);
    });
    await user.click(button);
    Object.defineProperty(document.getElementById('platform-main')!, 'scrollTo', { configurable: true, value: () => {} });
    act(() => {
      window.history.replaceState(null, '', earlier);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(platform.appliedUrl).toBe(earlier));
    await act(async () => {
      gate.release();
      await Promise.resolve();
    });
    await waitFor(() => expect(store.get).toHaveBeenCalled());
    expect(frame()).toBeNull();
  });

  it('shows a conflict and preserves the newer request if the version changes during review', async () => {
    const { user, store, waiting, open } = setup();
    const decide = vi.spyOn(store, 'decide');
    const review = await open();
    const newer = { ...waiting, version: waiting.version + 1 };
    store.rows.set(waiting.id, newer);
    await user.click(review.getByRole('button', { name: '승인' }));
    expect(await review.findByRole('alert')).toHaveTextContent('다른 곳에서 먼저 바뀌었습니다.');
    expect(decide).toHaveBeenCalledWith(waiting.id, 'approve', undefined, { expectedVersion: waiting.version });
    expect(store.rows.get(waiting.id)).toEqual(newer);
  });

  it.each(['resolved', 'rejected'] as const)(
    'updates the open review requester from «…» when the existing lookup %s without starting another read',
    async outcome => {
      let resolveLookup!: (members: readonly GroupMember[]) => void;
      let rejectLookup!: (reason: Error) => void;
      const pending = new Promise<readonly GroupMember[]>((resolve, reject) => {
        resolveLookup = resolve;
        rejectLookup = reject;
      });
      const lookupPeople = vi.fn(() => pending);
      const { open } = setup({ requester: 'u9', lookupPeople });

      await open();
      const panel = screen.getByRole('complementary', { name: '승인 검토' });
      expect(within(panel).getByText('…')).toBeVisible();
      expect(lookupPeople).toHaveBeenCalledTimes(1);

      if (outcome === 'resolved') resolveLookup([{ userId: 'u9', displayName: '김신청', affiliation: '' }]);
      else rejectLookup(new Error('403 forbidden'));

      const expected = outcome === 'resolved' ? '김신청' : '이름 확인 불가';
      await waitFor(() => expect(within(panel).getByText(expected)).toBeVisible());
      expect(within(panel).queryByText('…')).toBeNull();
      expect(frame()).toBeInTheDocument();
      expect(lookupPeople).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { kind: 'empty', displayName: '' },
    { kind: 'whitespace-only', displayName: '   ' },
    { kind: 'own id', displayName: 'u9' },
    { kind: 'bare UUID', displayName: '11111111-1111-4111-8111-111111111111' },
  ] as const)(
    'ignores a late group member %s in an open approval review and keeps the Kernel label without another lookup',
    async ({ kind, displayName }) => {
      let resolveLookup!: (members: readonly GroupMember[]) => void;
      const lookupPeople = vi.fn(() => new Promise<readonly GroupMember[]>(resolve => { resolveLookup = resolve; }));
      let resolveGroups!: (entries: Awaited<ReturnType<SavedViewStore['listGroups']>>) => void;
      const listGroups = vi.fn(() => new Promise<Awaited<ReturnType<SavedViewStore['listGroups']>>>(resolve => { resolveGroups = resolve; }));
      const { user, waiting, open } = setup({ requester: 'u9', lookupPeople, listGroups });

      const review = await open();
      const panel = screen.getByRole('complementary', { name: '승인 검토' });
      expect(within(panel).getByText('…')).toBeVisible();
      expect(lookupPeople).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveGroups([{
          group: { id: 'g1', kind: 'custom', name: '야간조', memberCount: 1 },
          members: [{ userId: 'u9', displayName, affiliation: '' }],
          capabilities: { canView: true, canEditMembers: false, canRename: false, canDelete: false },
        }]);
      });

      expect(within(panel).getByText('…')).toBeVisible();
      if (displayName.trim()) expect(within(panel).queryByText(displayName)).toBeNull();
      expect(lookupPeople).toHaveBeenCalledTimes(1);

      await act(async () => { resolveLookup([]); });
      await waitFor(() => expect(within(panel).getByText('이름 확인 불가')).toBeVisible());
      expect(within(panel).queryByText('…')).toBeNull();
      if (displayName.trim()) expect(within(panel).queryByText(displayName)).toBeNull();
      expect(lookupPeople).toHaveBeenCalledTimes(1);

      if (kind === 'bare UUID') {
        await user.click(review.getByRole('button', { name: '검토 닫기' }));
        await waitFor(() => expect(document.getElementById('platform-main')).toHaveFocus());
        await user.click(selector());
        const selectorRow = (await screen.findByRole('button', row(waiting.name))).closest('li')!;
        expect(within(selectorRow).getByText('이름 확인 불가')).toBeVisible();
        expect(within(selectorRow).queryByText(displayName)).toBeNull();

        await user.click(screen.getByRole('button', { name: '뷰 관리' }));
        const dialog = within(await screen.findByRole('dialog', { name: '뷰 관리' }));
        const manageRow = await dialog.findByRole('button', row(waiting.name));
        expect(manageRow).toHaveTextContent('이름 확인 불가');
        expect(manageRow).not.toHaveTextContent(displayName);
      }
    },
  );

  it.each([
    { kind: 'empty', userName: '' },
    { kind: 'whitespace-only', userName: '   ' },
    { kind: 'own id', userName: 'u1' },
    { kind: 'bare UUID', userName: '11111111-1111-4111-8111-111111111111' },
  ] as const)(
    'falls back to «나» for the signed-in owner when host.user.name is $kind',
    async ({ userName }) => {
      const { open } = setup({ requester: 'u1', userName });
      await open('전체');
      const panel = screen.getByRole('complementary', { name: '승인 검토' });
      expect(within(panel).getByText('나')).toBeVisible();
      if (userName.trim()) expect(within(panel).queryByText(userName)).toBeNull();
    },
  );

  it('keeps the owner and requester on the legacy response when the group editor can opt into presentation', async () => {
    const displayName = 'old@example.test';
    const legacy = { userId: 'u9', displayName, affiliation: '' };
    const listGroups = vi.fn<SavedViewStore['listGroups']>(async options => [{
      group: { id: 'g1', kind: 'custom', name: '야간조', memberCount: 1 },
      members: [options?.personPresentation ? { ...legacy, personDisplayName: 'Na', disambiguation: 'Na@first.test' } : legacy],
      capabilities: { canView: true, canEditMembers: true, canRename: true, canDelete: true },
    }]);
    const { user, waiting, open } = setup({ listGroups, lookupPeople: async () => [] });
    await user.click(selector());
    const selectorRow = (await screen.findByRole('button', row(waiting.name))).closest('li')!;
    expect(within(selectorRow).getByText(displayName)).toBeVisible();
    await user.keyboard('{Escape}');
    await open();
    const review = within(screen.getByRole('complementary', { name: '승인 검토' }));
    expect(review.getByText(displayName)).toBeVisible();
    expect(review.queryByText('Na')).toBeNull();
    expect(review.queryByText('Na@first.test')).toBeNull();
    expect(listGroups.mock.calls).toEqual([[]]);
  });

  it('drops stale group member names when a subsequent listGroups read fails', async () => {
    let calls = 0;
    const listGroups = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return [{
          group: { id: 'g1', kind: 'custom' as const, name: '야간조', memberCount: 1 },
          members: [{ userId: 'u9', displayName: '그룹 이전 이름', affiliation: '' }],
          capabilities: { canView: true, canEditMembers: false, canRename: false, canDelete: false },
        }];
      }
      throw new Error('groups unavailable');
    });
    const lookupPeople = vi.fn(async () => []);
    const { user, waiting } = setup({ requester: 'u9', listGroups, lookupPeople });

    await user.click(selector());
    const initialRow = (await screen.findByRole('button', row(waiting.name))).closest('li')!;
    expect(within(initialRow).getByText('그룹 이전 이름')).toBeVisible();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    await user.type(await screen.findByLabelText('뷰 이름'), '새 공유 뷰');
    await user.click(screen.getByRole('radio', { name: /공유 대상 지정/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    await screen.findByRole('dialog', { name: '공유 대상' });
    await waitFor(() => expect(listGroups).toHaveBeenCalledTimes(2));
    await user.click(within(screen.getByRole('dialog', { name: '공유 대상' })).getByRole('button', { name: '취소' }));

    await user.click(selector());
    const refreshedRow = (await screen.findByRole('button', row(waiting.name))).closest('li')!;
    expect(within(refreshedRow).getByText('이름 확인 불가')).toBeVisible();
    expect(within(refreshedRow).queryByText('그룹 이전 이름')).toBeNull();
  });
});

describe('approval detail comes from the store (C6)', () => {
  it('shows the target version, requester and change lines of a waiting request', async () => {
    const user = userEvent.setup();
    const waiting = viewOf({ id: 'p1', name: '승인 요청 뷰', kind: 'menu-view', ownerId: 'owner-u8', approval: 'pending', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null, context: { roomNames: ['PHOTO'] } } as never);
    const store = createFakeViewStore([waiting]);
    store.caps.set('p1', { ...ALL, canEdit: false, canShare: false, canApprove: true });
    store.requests = [{ viewId: 'p1', requestedBy: 'req-u9', requestedAt: Date.UTC(2026, 9, 21, 1, 0), targetVersion: 3, changes: ['기간 24시간 → 72시간'] }];
    const adapter = testAdapter({
      session: () => session,
      lookupPeople: async ids => ids.includes('owner-u8') ? [{ userId: 'owner-u8', displayName: '김소유', affiliation: '' }] : [],
    });
    mount(store, `/?scopeId=MEM&${period}`, <GlobalContextBar />, registry, adapter);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 관리' });
    await user.click(await within(dialog).findByRole('button', { name: /승인 요청 뷰/ }));
    const detail = await within(dialog).findByRole('region', { name: '승인 요청 뷰' });
    const fieldValue = (label: string) => {
      const dt = within(detail).getByText(label, { selector: 'dt' });
      return dt.nextElementSibling;
    };
    expect(fieldValue('승인 대상 버전')).toHaveTextContent('v3');
    expect(fieldValue('소유자')).toHaveTextContent('김소유');
    await waitFor(() => expect(fieldValue('신청자')).toHaveTextContent('이름 확인 불가'));
    expect(detail).toHaveTextContent('기간 24시간 → 72시간');
    expect(detail).not.toHaveTextContent('owner-u8');
    expect(detail).not.toHaveTextContent('req-u9');
  });
});

describe('group filters (C7)', () => {
  it('offers the groups the store allows as selector filters', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([L1]);
    store.groups = GROUPS;
    mount(store, `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    expect(await screen.findByRole('button', { name: '야간조' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: '포토팀' })).toBeTruthy();
  });
});

describe('selected view', () => {
  it.each([false, true])('shows the v1 panel count only for readable views (unreadable=%s)', async unreadable => {
    const user = userEvent.setup();
    const view = viewOf({
      ...L1, kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null,
      panels: unreadable ? null : {
        version: 1, instances: ['trend', 'distribution'].map(id => ({ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] })),
      },
      ...(unreadable && { panelsUnreadable: true }),
    });
    mount(createFakeViewStore([view]), `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '포토 뷰');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    if (unreadable) expect(screen.queryByText('패널 2개 포함')).not.toBeInTheDocument();
    else expect(screen.getByText('패널 2개 포함')).toBeInTheDocument();
  });

  it('is picked only after the store answers (a denied view leaves the current one)', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([L1]);
    mount(store, `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    store.caps.set('l1', { canView: false, canCopy: false, canEdit: false, canShare: false, canApprove: false, canRevoke: false });
    await pick(user, '포토 뷰');
    await waitFor(() => expect(toasts().join(' ')).toContain('권한이 없습니다'));
    expect(selector()).toHaveAccessibleName('저장된 뷰: 저장하지 않은 조건');
  });
});

describe('store writes of the shell go through the hook and never reject', () => {
  const UNAVAILABLE = '지금은 저장할 수 없습니다';
  async function openStale(user: ReturnType<typeof userEvent.setup>, store: FakeViewStore) {
    mount(store, `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 관리' });
    await user.click(within(dialog).getByRole('radio', { name: /낡음·권한 부족/ }));
    await user.click(within(dialog).getAllByRole('button', { name: /이전 뷰/ })[0]!);
    return dialog;
  }
  const migrating = { ...baseSupport, menuSchemaVersion: 2 };

  it('reports unavailable when the migrated update throws, and shows no success', async () => {
    const user = userEvent.setup();
    support = { ...migrating, migrate: (_from, view) => ({ ok: true, view: { ...view, menuSchemaVersion: 2 }, preview: [{ key: 'menuSchemaVersion', before: 1, after: 2 }] }) };
    const store = createFakeViewStore([{ ...L1, name: '이전 뷰' } as never]);
    store.update = async () => { throw new Error('offline'); };
    const dialog = await openStale(user, store);
    await user.click(await within(dialog).findByRole('button', { name: '미리 본 내용으로 갱신' }));
    await waitFor(() => expect(toasts().join(' ')).toContain(UNAVAILABLE));
    expect(toasts().join(' ')).not.toContain('새 버전으로 갱신했습니다');
  });

  it('reports unavailable when the confirmed migration cannot be derived (apply throws), and sends no update', async () => {
    const user = userEvent.setup();
    support = migrating;
    vi.mocked(diagnoseSavedView).mockImplementation(() => ({ status: 'stale', reasons: [{ code: 'migration-unavailable' }], migration: { preview: [{ key: 'menuSchemaVersion', before: 1, after: 2 }], apply: () => { throw new Error('bad preview'); } } }) as never);
    const store = createFakeViewStore([{ ...L1, name: '이전 뷰' } as never]);
    const dialog = await openStale(user, store);
    await user.click(await within(dialog).findByRole('button', { name: '미리 본 내용으로 갱신' }));
    await waitFor(() => expect(toasts().join(' ')).toContain(UNAVAILABLE));
    expect(toasts().join(' ')).not.toContain('새 버전으로 갱신했습니다');
    expect(store.calls).not.toContain('update');
    vi.mocked(diagnoseSavedView).mockRestore();
  });

  it('keeps the picker open and retries without a second view when the share call throws', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    const real = store.setVisibility;
    store.setVisibility = async () => { throw new Error('offline'); };
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const picker = await startShare(user);
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    expect(await within(screen.getByRole('dialog', { name: '공유 대상' })).findByRole('alert')).toHaveTextContent('공유 뷰');
    store.setVisibility = real;
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(store.calls.filter(c => c === 'save')).toHaveLength(1);
    expect([...store.rows.values()][0]?.visibility).toEqual({ kind: 'groups', groupIds: ['g1'] });
  });
});

describe('cancelled save attempts (#3627)', () => {
  it.each(['private', 'share'] as const)('keeps the overwrite target after a cancelled %s save answers (#3642)', async visibility => {
    const user = userEvent.setup();
    const store = createFakeViewStore([L1]);
    store.groups = GROUPS;
    const hold = gateOf();
    const realSave = store.save;
    const save = vi.spyOn(store, 'save').mockImplementationOnce(async input => { await hold.promise; return realSave(input); });
    const update = vi.spyOn(store, 'update');
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(selector());
    await pick(user, L1.name);
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${L1.name}`));

    if (visibility === 'share') {
      const picker = await startShare(user, '취소한 뷰');
      await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    } else {
      await user.click(await screen.findByRole('button', { name: '저장' }));
      await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
      await user.type(await screen.findByLabelText('뷰 이름'), '취소한 뷰');
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    }
    expect(save).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    if (visibility === 'private') await user.click(within(await screen.findByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).getByRole('button', { name: '버리기' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(await screen.findByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
    const overwriteName = `현재 뷰 갱신: ${L1.name}`;
    await user.click(dialog.getByRole('radio', { name: overwriteName }));
    await act(async () => { hold.release(); });

    expect.soft(dialog.getByRole('radio', { checked: true })).toHaveAccessibleName(overwriteName);
    expect.soft(selector()).toHaveAccessibleName(`저장된 뷰: ${L1.name}`);
    await user.click(dialog.getByRole('button', { name: '저장' }));
    expect(update.mock.calls.map(([id]) => id)).toEqual([L1.id]);
  }, 15_000); // Match the CI-load budget for the save and share flows below.

  it('shares only the view from the new attempt after a cancelled share save answers', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    const hold = gateOf();
    const realSave = store.save;
    const save = vi.spyOn(store, 'save').mockImplementationOnce(async input => { await hold.promise; return realSave(input); });
    // Use a refusal for A's original target so a stale share cannot hide the wrong-view reuse by closing B first.
    const setVisibility = store.setVisibility;
    const share = vi.spyOn(store, 'setVisibility').mockImplementation((id, visibility, options) =>
      visibility.kind === 'groups' && visibility.groupIds.includes('g1')
        ? Promise.resolve({ ok: false, reason: 'forbidden' })
        : setVisibility(id, visibility, options));
    const official = vi.spyOn(store, 'requestOfficial');
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const first = await startShare(user, '취소한 공유 뷰');
    await user.click(within(first).getByRole('button', { name: '공유 대상 저장' }));
    expect(save).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(await screen.findByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    await user.type(await screen.findByLabelText('뷰 이름'), '새 공유 뷰');
    await user.click(screen.getByRole('radio', { name: /공유 대상 지정/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    const second = await screen.findByRole('dialog', { name: '공유 대상' });
    const target = await within(second).findByRole('checkbox', { name: '포토팀 (5명)' });
    await user.click(target);
    await act(async () => { hold.release(); });
    expect(second).toBeVisible();
    expect(target).toBeChecked();
    expect(toasts().join(' ')).not.toContain('취소한 공유 뷰');

    await user.click(within(second).getByRole('button', { name: '공유 대상 저장' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const rows = [...store.rows.values()];
    const cancelled = rows.find(view => view.name === '취소한 공유 뷰');
    const shared = rows.find(view => view.name === '새 공유 뷰');
    expect(cancelled).toMatchObject({ visibility: { kind: 'private' }, approval: 'none' });
    expect(shared).toMatchObject({ visibility: { kind: 'groups', groupIds: ['g2'] } });
    expect(share.mock.calls.map(([id, visibility]) => [id, visibility])).toEqual([
      [shared?.id, { kind: 'groups', groupIds: ['g2'] }],
    ]);
    expect(official).not.toHaveBeenCalled();
  }, 15_000); // Two full save→share dialog flows with typing take about 3s alone; same CI-load headroom as the 201-row fixture (#1105).

  it('keeps the new save and its pending switch open after a cancelled private save answers', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([L1]);
    const hold = gateOf();
    const realSave = store.save;
    const save = vi.spyOn(store, 'save').mockImplementationOnce(async input => { await hold.promise; return realSave(input); });
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(await screen.findByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    await user.type(await screen.findByLabelText('뷰 이름'), '취소한 개인 뷰');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    expect(save).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    await user.click(within(await screen.findByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).getByRole('button', { name: '버리기' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    // Save and switch awaits openSave. Its destination can only be selected after B's own save.
    await user.click(selector());
    await user.click(await screen.findByRole('button', row(L1.name)));
    const ask = await screen.findByRole('dialog', { name: '변경한 내용을 어떻게 할까요?' });
    await user.click(within(ask).getByRole('button', { name: '새 뷰로 저장하고 이동' }));
    const second = await screen.findByRole('dialog', { name: '뷰 저장' });
    const name = within(second).getByLabelText('뷰 이름');
    await user.type(name, '새 개인 뷰');
    await act(async () => { hold.release(); });
    expect.soft(second).toBeVisible();
    expect.soft(selector()).not.toHaveAccessibleName(`저장된 뷰: ${L1.name}`);
    expect(within(second).queryByRole('alert')).toBeNull();
    expect(toasts().join(' ')).not.toContain('취소한 개인 뷰');

    await user.click(within(second).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${L1.name}`));
    expect([...store.rows.values()].find(view => view.name === '새 개인 뷰')).toMatchObject({ visibility: { kind: 'private' } });
  });
});

// C1 (FIX1): a write that finishes after the user, the menu or the screen changed must not reach the new surface or the surviving Provider's toast.
describe('late shell completions after the surface changed (C1)', () => {
  let hideSurface: (hidden: boolean) => void = () => {};
  function Gate({ children }: { children: ReactNode }) { const [hidden, setHidden] = useState(false); hideSurface = setHidden; return hidden ? null : <>{children}</>; }
  function mountLive(store: FakeViewStore, url: string) {
    window.history.replaceState(null, '', `/${url.replace(/^\//, '')}`);
    let current = session;
    const listeners = new Set<() => void>();
    const adapter = testAdapter({ session: () => current, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; } });
    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={store}><Probe /><Gate><GlobalContextBar /></Gate><ToastProbe /></PlatformProvider></I18nProvider>);
    const leave = {
      user: () => { current = testSession(['platform:view'], { user: { id: 'u2', name: 'u2' } }); act(() => listeners.forEach(l => l())); },
      revision: () => { act(() => listeners.forEach(l => l())); },
      menu: () => { act(() => { platform.navigate(`/live?scopeId=MEM&${period}`); }); },
      unmount: () => { act(() => hideSurface(true)); },
    };
    return leave;
  }
  const migrating = { ...baseSupport, menuSchemaVersion: 2 };

  it.each(['user', 'menu', 'unmount'] as const)('shows no migration toast of the previous view when the %s changed meanwhile', async how => {
    const user = userEvent.setup();
    support = { ...migrating, migrate: (_from, view) => ({ ok: true, view: { ...view, menuSchemaVersion: 2 }, preview: [{ key: 'menuSchemaVersion', before: 1, after: 2 }] }) };
    const store = createFakeViewStore([{ ...L1, name: '이전 뷰' } as never]);
    const hold = gateOf();
    const real = store.update;
    store.update = async (...args) => { await hold.promise; return real(...args); };
    const leave = mountLive(store, `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 관리' });
    await user.click(within(dialog).getByRole('radio', { name: /낡음·권한 부족/ }));
    await user.click(within(dialog).getAllByRole('button', { name: /이전 뷰/ })[0]!);
    await user.click(await within(dialog).findByRole('button', { name: '미리 본 내용으로 갱신' }));
    leave[how]();
    await act(async () => { hold.release(); });
    await act(async () => {});
    expect(toasts().join(' ')).not.toContain('이전 뷰');
    expect(toasts().join(' ')).not.toContain('지금은 저장할 수 없습니다');
  });

  it.each([['user', 'ok'], ['user', 'refused'], ['revision', 'refused'], ['unmount', 'ok']] as const)('keeps a late share answer after %s changed (%s) away from the new surface', async (how, outcome) => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    const hold = gateOf();
    const real = store.setVisibility;
    let sent = false;
    store.setVisibility = async (...args) => { sent = true; await hold.promise; return outcome === 'ok' ? real(...args) : { ok: false as const, reason: 'forbidden' as const }; };
    const leave = mountLive(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const picker = await startShare(user);
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await waitFor(() => expect(sent).toBe(true));
    leave[how]();
    await act(async () => { hold.release(); });
    await act(async () => {});
    expect(toasts().join(' ')).not.toContain('공유 뷰');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['user', 'revision'] as const)('does not merge a group created before the %s changed into the new surface', async how => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    const hold = gateOf();
    const real = store.createGroup;
    let sent = false;
    store.createGroup = async input => { sent = true; await hold.promise; return real(input); };
    const leave = mountLive(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const picker = await startShare(user);
    await user.click(within(picker).getByRole('button', { name: '새 그룹 만들기' }));
    await user.type(screen.getByLabelText('그룹 이름'), '이전 사용자 그룹');
    await user.click(screen.getByRole('button', { name: '그룹 만들기' }));
    await waitFor(() => expect(sent).toBe(true));
    leave[how]();
    await act(async () => { hold.release(); });
    await act(async () => {});
    expect(screen.queryByText(/이전 사용자 그룹/)).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['user', 'revision'] as const)('does not carry groups read before the %s changed into the new surface', async how => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    const leave = mountLive(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await startShare(user);
    store.groups = [];
    leave[how]();
    await act(async () => {});
    expect(screen.queryByText(/야간조/)).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('person names come from exact lookup (#1105)', () => {
  const owned = (id: string, ownerId: string, over: Record<string, unknown> = {}) => viewOf({ id, name: `뷰 ${id}`, kind: 'menu-view', ownerId, menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null, context: {}, ...over } as never);
  const withLookup = (lookup: (ids: readonly string[], signal?: AbortSignal) => Promise<readonly { userId: string; displayName: string; affiliation: string }[]>, store: FakeViewStore, as = session) => {
    window.history.replaceState(null, '', `/?scopeId=MEM&${period}`);
    return render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => as, lookupPeople: lookup })} savedViews={store}><Probe /><GlobalContextBar /><ToastProbe /></PlatformProvider></I18nProvider>);
  };
  const openManage = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    return screen.findByRole('dialog', { name: '뷰 관리' });
  };

  it('looks up only the distinct ids of visible entries and shows the owner name outside every group', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([owned('a', 'u-far'), owned('b', 'u-far'), { id: 'x', denied: true, reason: '권한 없음' } as never]);
    const lookup = vi.fn(async (ids: readonly string[]) => ids.includes('u-far') ? [{ userId: 'u-far', displayName: '먼 사람', affiliation: '' }] : []);
    withLookup(lookup, store);
    const dialog = await openManage(user);
    await within(dialog).findAllByText(/먼 사람/);
    expect(lookup.mock.calls.map(c => [...c[0]])).toEqual([['u-far']]);
  });

  // The session user is never looked up, so a self-owned view outside every group needs the session's own name.
  it('names the current user on their own views when they belong to no group (#3254)', async () => {
    const user = userEvent.setup();
    const me = testSession(['platform:view'], { user: { name: 'Mock Admin' } });
    const lookup = vi.fn(async () => []);
    withLookup(lookup, createFakeViewStore([owned('mine', me.user.id)]), me);
    const dialog = await openManage(user);
    await within(dialog).findAllByText(/Mock Admin/);
    // The row label is one text node (owner · time), so check the row's whole text for the raw id.
    expect(within(dialog).getByRole('button', { name: /뷰 mine/ })).not.toHaveTextContent(new RegExp(`\\b${me.user.id}\\b`));
  });

  // One person reads the same in the shell as on every menu screen: the Kernel label rule (`useActorLabels`), not the raw id (rq12 Q50).
  it('labels an owner the lookup does not name by the Kernel rule, never by the raw id', async () => {
    const user = userEvent.setup();
    const lookup = vi.fn(async () => []);
    withLookup(lookup, createFakeViewStore([owned('a', 'u-far-away-owner')]));
    const dialog = await openManage(user);
    await within(dialog).findAllByText(/이름 확인 불가/);
    expect(dialog).not.toHaveTextContent('u-far-away-owner');
    expect(dialog).not.toHaveTextContent('u-far-aw');
  });

  it('chunks more than 200 ids and falls back to the Kernel label when a lookup fails', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 201 }, (_, i) => owned(`v${i}`, `u-${String(i).padStart(3, '0')}`));
    const lookup = vi.fn(async (ids: readonly string[]) => {
      if (ids.length === 200) throw new Error('down');
      return ids.map(userId => ({ userId, displayName: '정상 조회 소유자', affiliation: '' }));
    });
    withLookup(lookup, createFakeViewStore(many));
    const dialog = await openManage(user);
    await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
    expect(lookup.mock.calls.map(c => c[0].length).sort()).toEqual([1, 200]);
    const healthyControl = await within(dialog).findByRole('button', { name: /뷰 v200/ });
    expect(healthyControl).toHaveTextContent('정상 조회 소유자');
    const failedEntry = within(dialog).getByRole('button', { name: /뷰 v0\b/ });
    await waitFor(() => expect(failedEntry).toHaveTextContent('이름 확인 불가'));
    expect(failedEntry).not.toHaveTextContent('u-000');
    expect(screen.queryByText(/Error|down/)).toBeNull();
  }, 15_000); // This 201-row rendering fixture exceeded 5s under CI's concurrent package suites (#1105).

  it('aborts the lookup and ignores its late answer when the surface is replaced', async () => {
    const store = createFakeViewStore([owned('a', 'u-far')]);
    let signal: AbortSignal | undefined;
    let release: () => void = () => {};
    const lookup = vi.fn((_ids: readonly string[], s?: AbortSignal) => { signal = s; return new Promise<never[]>(resolve => { release = () => resolve([]); }); });
    const view = withLookup(lookup, store);
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => { release(); });
  });
});

it('uses the shell language for sharing and the nested group editor', async () => {
  localStorage.setItem('platform:lang', 'en');
  const user = userEvent.setup();
  mount(createFakeViewStore([]), `/?scopeId=MEM&${period}&roomNames=PHOTO`);
  await user.click(await screen.findByRole('button', { name: 'Save' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Save as new view' }));
  await user.type(await screen.findByLabelText('View name'), 'Shared view');
  await user.click(screen.getByRole('radio', { name: /Choose who can see it/ }));
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
  const picker = await screen.findByRole('dialog', { name: 'Share targets' });
  await user.click(within(picker).getByRole('button', { name: 'New group' }));
  expect(screen.getByRole('dialog', { name: 'New group' })).toHaveTextContent('Group name');
});

it('KER-18 held view selection raises no failure warning and selects only after confirm', async () => {
  let request: ReturnType<typeof useLeaveRequest> = null;
  function Guard() { useUnsavedGuard(true, { leaves: 'address' }); request = useLeaveRequest(); return null; }
  const other = { ...L1, id: 'l2', name: 'ETCH 뷰', context: { ...L1.context, roomNames: ['ETCH'] } };
  window.sessionStorage.setItem('platform:saved-view:selected:u1:home', 'l1');
  mount(createFakeViewStore([L1, other]), `/?scopeId=MEM&${period}&roomNames=PHOTO`, <><Guard /><GlobalContextBar /></>);
  await waitFor(() => expect(platform.scope.status).toBe('valid'));
  await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
  const user = userEvent.setup();
  await user.click(selector());
  await pick(user, 'ETCH 뷰');
  expect(request).not.toBeNull();
  expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰');
  expect(toasts()).not.toContain('뷰를 불러오지 못했습니다.');
  act(() => request!.confirm());
  await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: ETCH 뷰'));
});

it.each(['현재 뷰에 저장', '새 뷰로 저장'].flatMap(item => (['menu-view', 'condition-set'] as const).map(kind => [item, kind] as const)))('says that a save is on its way, and saves the later change once it was answered (%s over a %s, #4523)', async (item, kind) => {
  const { from, to } = Object.fromEntries(new URLSearchParams(period)) as Record<string, string>;
  const context = { from: from!, to: to!, roomNames: ['PHOTO'] };
  const store = createFakeViewStore([kind === 'menu-view' ? { ...L1, context } : viewOf({ id: 'l1', name: '포토 뷰', kind, context } as never)] as never);
  mount(store, `/?scopeId=MEM&${period}`, <GlobalContextBar />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
  await pick(user, '포토 뷰');
  const press = async (name: string) => {
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name }));
  };
  const { update } = store;
  let answer = () => {}, sent = 0;
  const waits = new Promise<void>(resolve => { answer = resolve; });
  store.update = async (...args) => { sent += 1; await waits; return update.apply(store, args); };
  act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
  await press('현재 뷰에 저장');
  act(() => platform.setGlobal({ roomNames: ['CMP'] }));
  await press(item);
  const reason = '저장하는 중입니다. 끝난 뒤 다시 저장하세요.';
  const dialog = item === '새 뷰로 저장' ? within(await screen.findByRole('dialog')) : null;
  if (dialog) {
    await user.click(dialog.getByRole('radio', { name: /현재 뷰 갱신/ }));
    await user.click(dialog.getByRole('button', { name: '저장' }));
    expect(await dialog.findByText(new RegExp(reason))).toBeTruthy();
  } else await waitFor(() => expect(toasts()).toContain(reason));
  expect([sent, platform.global.roomNames]).toEqual([1, ['CMP']]);
  await act(async () => { answer(); });
  await waitFor(() => expect(store.rows.get('l1')).toMatchObject({ version: 2, context: { roomNames: ['ETCH'] } }));
  if (dialog) {
    await user.click(dialog.getByRole('button', { name: '저장' }));
    // Under #4745 C1, a dialog opened at v1 before the in-flight save landed at v2 asks before overwriting v2.
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '덮어쓰기' }));
  } else await press(item);
  await waitFor(() => expect(store.rows.get('l1')).toMatchObject({ version: 3, context: { roomNames: ['CMP'] } }));
});

it('refuses at once with no draft question when pressing save with an unapplied draft while an overwrite runs (#4523)', async () => {
  const { from, to } = Object.fromEntries(new URLSearchParams(period)) as Record<string, string>;
  const context = { from: from!, to: to!, roomNames: ['PHOTO'] };
  const store = createFakeViewStore([{ ...L1, context }] as never);
  mount(store, `/?scopeId=MEM&${period}`, <GlobalContextBar />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
  await pick(user, '포토 뷰');
  const press = async (name: string) => {
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name }));
  };
  const { update } = store;
  let answer = () => {}, sent = 0;
  const waits = new Promise<void>(resolve => { answer = resolve; });
  store.update = async (...args) => { sent += 1; await waits; return update.apply(store, args); };
  act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
  await press('현재 뷰에 저장');
  act(() => platform.setGlobal({ roomNames: ['CMP'] }));
  act(() => platform.queryDraft.setDraftGlobal({ roomNames: ['DIFF'] }));
  await press('현재 뷰에 저장');
  const reason = '저장하는 중입니다. 끝난 뒤 다시 저장하세요.';
  await waitFor(() => expect(toasts()).toContain(reason));
  expect(screen.queryByText('적용하지 않은 변경이 있습니다')).toBeNull();
  expect([sent, platform.global.roomNames, platform.queryDraft.draft.global.roomNames]).toEqual([1, ['CMP'], ['DIFF']]);
  await act(async () => { answer(); });
  await waitFor(() => expect(store.rows.get('l1')).toMatchObject({ version: 2, context: { roomNames: ['ETCH'] } }));
  expect([sent, platform.global.roomNames, platform.queryDraft.draft.global.roomNames]).toEqual([1, ['CMP'], ['DIFF']]);
});

it.each(['현재 뷰에 저장', '새 뷰로 저장'])('says why a view of another menu version is not saved over (%s, #4725)', async item => {
  window.sessionStorage.setItem('platform:saved-view:selected:u1:home', 'l1');
  const store = createFakeViewStore([{ ...L1, menuSchemaVersion: 2 } as never]);
  mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`, <GlobalContextBar />);
  await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
  act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '저장' }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
  const reason = '메뉴 화면 버전이 달라 적용하지 못했습니다. 뷰 관리에서 확인하세요.';
  if (item === '현재 뷰에 저장') await waitFor(() => expect(toasts()).toContain(reason));
  else {
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('radio', { name: /현재 뷰 갱신/ }));
    await user.click(dialog.getByRole('button', { name: '저장' }));
    expect(await dialog.findByText(new RegExp(reason))).toBeTruthy();
  }
  expect(store.rows.get('l1')).toMatchObject({ version: L1.version, context: L1.context });
});

describe('a view saved in another Scope (#2175)', () => {
  const MEM = viewOf({ id: 'm1', name: '포토 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null, savedScopeId: 'MEM', context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] } } as never);

  it('opens without the Site-bound values and says so in a segment apart from the menu-unsupported list', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([MEM]), `/?scopeId=FDRY&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '포토 뷰');
    const note = await screen.findByText(/다른 Scope라 제외: 공정/);
    // The test session lists no Scope, so the saved Scope is not named (no raw id of a Scope the viewer may not hold).
    expect(note.getAttribute('title')).toContain('현재와 다른 Scope에서 저장했습니다');
    expect(note.getAttribute('title')).not.toContain('MEM');
    expect(screen.queryByText(/메뉴가 지원하지 않아/)).toBeNull();
    expect(platform.global.roomNames).toBeNull();
  });

  it('asks before an overwrite across Scopes, and cancelling saves nothing', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([MEM]);
    mount(store, `/?scopeId=FDRY&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '포토 뷰');
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    expect(await screen.findByText('다른 Scope에서 저장한 뷰입니다')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(store.rows.get('m1')).toMatchObject({ savedScopeId: 'MEM', context: { roomNames: ['PHOTO'] } });
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    await user.click(await screen.findByRole('button', { name: '현재 Scope로 덮어쓰기' }));
    await waitFor(() => expect(store.rows.get('m1')).toMatchObject({ savedScopeId: 'FDRY', context: { roomNames: ['ETCH'] } }));
  });

  it('keeps the menu-unsupported reason and the Scope reason apart, both in Korean condition names, and names every dropped key in the confirmation', async () => {
    const user = userEvent.setup();
    const both = viewOf({ id: 'b1', name: '두 사유', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null, savedScopeId: 'MEM', context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'], lineNames: ['L1'], prcGroups: ['G1'], membershipBasis: 'asOf' } } as never);
    mount(createFakeViewStore([both]), `/?scopeId=FDRY&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '두 사유');
    const note = await screen.findByText(/다른 Scope라 제외: 공정/);
    expect(note.textContent).toContain('메뉴가 지원하지 않아 제외: Line, PRC 그룹, 설비 그룹 조건');
    expect(note.textContent).not.toMatch(/lineNames|prcGroups|membershipBasis/);
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('공정, Line, PRC 그룹, 설비 그룹 조건');
    expect(dialog.textContent).not.toMatch(/lineNames|prcGroups|membershipBasis/);
  });

  const heldView = (keys: string[], context: Record<string, unknown>) => viewOf({ id: 'p1', name: '선택 유지 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, savedScopeId: 'MEM',
    context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', ...context },
    panels: { version: 1, instances: [
      { id: 'src', source: { kind: 'declared', panel: 'src' }, inputs: [], outputs: keys.map(key => ({ key, dimension: key, shape: 'set' })) },
      { id: 'table', source: { kind: 'declared', panel: 'table' }, outputs: [], inputs: keys.map(key => ({ key, from: `src.${key}`, mode: 'hold', value: { shape: 'set', values: ['A'] } })) },
    ] } } as never);
  async function overwrite(user: ReturnType<typeof userEvent.setup>) {
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    return (await screen.findByRole('alertdialog')).textContent ?? '';
  }

  it('names held panel sets by their input keys, and the confirmation says Context keys take this Scope values while panels keep their inputs (#2862 R2862C C4·C5)', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([heldView(['room', 'constructor'], { roomNames: ['PHOTO'] })]), `/?scopeId=FDRY&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '선택 유지 뷰');
    expect((await screen.findByText(/다른 Scope라 제외:/)).textContent).toContain('다른 Scope라 제외: 공정, room, constructor');
    const dialog = await overwrite(user);
    expect(dialog).toContain('저장해 둔 공정 값이 지워지고');
    expect(dialog).toContain('이전 Scope에서 유지하던 패널 값(room, constructor)은 지워지고, 지금 패널의 입력 방식이 저장됩니다.');
  });

  it('names a held panel set by the label its menu declares, and the key only when none is declared (#3139)', async () => {
    const user = userEvent.setup();
    const panel = { title: { ko: '패널', en: 'Panel' }, displayInputs: {}, grain: 'daily', endpoints: [] };
    const panels = [
      { ...panel, id: 'src', queryInputs: {}, outputs: [
        { key: 'room', action: 'select', selection: { dimension: 'equipmentId', shape: 'set' as const, label: { ko: '설비', en: 'Equipment' } } },
        { key: 'constructor', action: 'select', selection: { dimension: 'maker', shape: 'set' as const } },
      ] },
      { ...panel, id: 'table', outputs: [], queryInputs: { page: [{ key: 'room', selection: 'filter' as const }, { key: 'constructor', selection: 'filter' as const }] } },
    ];
    const labelled = createRegistry({ spaces: registry.spaces, groups: registry.groups,
      menus: [menu('home', '/', { panels, pageKeys: ['room', 'constructor'], repeatedPageKeys: ['room', 'constructor'], contextResetKeys: ['room', 'constructor'] })] });
    window.history.replaceState(null, '', `/?scopeId=FDRY&${period}`);
    render(<I18nProvider><PlatformProvider registry={labelled} adapter={testAdapter({ session: () => session })} savedViews={createFakeViewStore([heldView(['room', 'constructor'], { roomNames: ['PHOTO'] })])}><Probe /><GlobalContextBar /></PlatformProvider></I18nProvider>);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '선택 유지 뷰');
    expect((await screen.findByText(/다른 Scope라 제외:/)).textContent).toContain('다른 Scope라 제외: 공정, 설비, constructor');
    const dialog = await overwrite(user);
    expect(dialog).toContain('이전 Scope에서 유지하던 패널 값(설비, constructor)은 지워지고');
    expect(dialog).not.toContain('room');
  });

  it('names a Site-bound analysis selection page key excluded across Scopes by its declared selection label (#4764)', async () => {
    const user = userEvent.setup();
    const panel = { title: { ko: '패널', en: 'Panel' }, displayInputs: {}, grain: 'daily', endpoints: [] };
    const panels = [
      { ...panel, id: 'src', queryInputs: {}, outputs: [
        { key: 'motionEquipment', action: 'select', selection: { dimension: 'equipmentId', shape: 'set' as const, label: { ko: '설비', en: 'Equipment' } } },
      ] },
      { ...panel, id: 'table', outputs: [], queryInputs: { page: [{ key: 'motionEquipment', selection: 'filter' as const }] } },
    ];
    const eqSupport: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time', 'roomNames'], pageKeys: ['motionEquipment'] };
    const labelled = createRegistry({ spaces: registry.spaces, groups: registry.groups,
      menus: [menu('home', '/', { panels, savedViews: undefined, savedViewSupport: eqSupport, pageKeys: ['motionEquipment'], repeatedPageKeys: ['motionEquipment'], contextResetKeys: ['motionEquipment'] })] });
    const view = viewOf({
      id: 'eq-mem', name: '설비 선택 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, savedScopeId: 'MEM',
      context: { from: '2026-08-01T00:00:00', to: '2026-08-02T00:00:00', roomNames: ['PHOTO'] },
      page: [['motionEquipment', 'PHOTO0105']], chartOptions: {}, layout: null, panels: null,
    } as never);
    window.history.replaceState(null, '', `/?scopeId=FDRY&${period}`);
    render(<I18nProvider><PlatformProvider registry={labelled} adapter={testAdapter({ session: () => session })} savedViews={createFakeViewStore([view])}><Probe /><GlobalContextBar /></PlatformProvider></I18nProvider>);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '설비 선택 뷰');
    const note = (await screen.findByText(/다른 Scope라 제외:/)).textContent ?? '';
    expect(note).toContain('다른 Scope라 제외: 공정, 설비');
    expect(note).not.toContain('motionEquipment');
    const dialog = await overwrite(user);
    expect(dialog).toContain('공정, 설비');
    expect(dialog).not.toContain('motionEquipment');
  });

  it('distinguishes screen equipment replacement from held panel input when both share motionEquipment (#4764 C4)', async () => {
    const user = userEvent.setup();
    const panel = { title: { ko: '패널', en: 'Panel' }, displayInputs: {}, grain: 'daily', endpoints: [] };
    const panels = [
      { ...panel, id: 'src', queryInputs: {}, outputs: [
        { key: 'motionEquipment', action: 'select', selection: { dimension: 'equipmentId', shape: 'set' as const, label: { ko: '설비', en: 'Equipment' } } },
      ] },
      { ...panel, id: 'table', outputs: [], queryInputs: { page: [{ key: 'motionEquipment', selection: 'filter' as const }] } },
    ];
    const eqSupport: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time', 'roomNames'], pageKeys: ['motionEquipment'] };
    const labelled = createRegistry({ spaces: registry.spaces, groups: registry.groups,
      menus: [menu('home', '/', { panels, savedViews: undefined, savedViewSupport: eqSupport, pageKeys: ['motionEquipment'], repeatedPageKeys: ['motionEquipment'], contextResetKeys: ['motionEquipment'] })] });
    const heldPanels = {
      version: 1 as const,
      instances: [
        { id: 'src', source: { kind: 'declared' as const, panel: 'src' }, inputs: [], outputs: [{ key: 'motionEquipment', dimension: 'equipmentId', shape: 'set' as const }] },
        { id: 'table', source: { kind: 'declared' as const, panel: 'table' }, inputs: [{ key: 'motionEquipment', from: 'src.motionEquipment', mode: 'hold' as const, value: { shape: 'set' as const, values: ['PHOTO0105'] } }], outputs: [] },
      ],
    };
    const view = viewOf({
      id: 'eq-both', name: '화면과 패널 설비 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, savedScopeId: 'MEM',
      context: { from: '2026-08-01T00:00:00', to: '2026-08-02T00:00:00' },
      page: [['motionEquipment', 'PHOTO0105']], chartOptions: {}, layout: null, panels: heldPanels,
    } as never);
    const store = createFakeViewStore([view]);
    function EqProbe() { useSavedViewSupport(eqSupport); platform = useHostPlatform(); return null; }
    window.history.replaceState(null, '', `/?scopeId=FDRY&${period}`);
    render(<I18nProvider><PlatformProvider registry={labelled} adapter={testAdapter({ session: () => session })} savedViews={store}><EqProbe /><GlobalContextBar /></PlatformProvider></I18nProvider>);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '화면과 패널 설비 뷰');
    const note = (await screen.findByText(/다른 Scope라 제외:/)).textContent ?? '';
    expect(note).toContain('다른 Scope라 제외: 설비');
    expect(note).not.toContain('설비, 설비');
    expect(note).not.toContain('motionEquipment');
    // Pick different equipment in FDRY before overwriting (without changing roomNames, which resets motionEquipment).
    await act(async () => { platform.setPage({ motionEquipment: ['FDRY0101'] }); });
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    const dialog = (await screen.findByRole('alertdialog')).textContent ?? '';
    expect(dialog).toMatch(/저장해 둔 설비 값이 지워지고, 이 뷰는 현재 Scope의 값으로 바뀝니다/);
    expect(dialog).toMatch(/유지하던 패널 값\(설비\)은 지워지고, 지금 패널의 입력 방식이 저장됩니다/);
    expect(dialog).not.toContain('motionEquipment');
    await user.click(screen.getByRole('button', { name: '현재 Scope로 덮어쓰기' }));
    await waitFor(() => expect(store.rows.get('eq-both')?.savedScopeId).toBe('FDRY'));
    const updated = store.rows.get('eq-both');
    if (updated?.kind !== 'menu-view') throw new Error('expected menu-view');
    expect(updated.page).toEqual([['motionEquipment', 'FDRY0101']]);
    expect(updated.panels?.instances[1]?.inputs[0]).toEqual({ key: 'motionEquipment', from: 'src.motionEquipment', mode: 'follow' });
  });

  it('lists a panel key that shares a Context key name once (#2862 R2862C-2 C4)', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([heldView(['roomNames'], { roomNames: ['PHOTO'] })]), `/?scopeId=FDRY&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '선택 유지 뷰');
    const note = (await screen.findByText(/다른 Scope라 제외:/)).textContent ?? '';
    expect(note.match(/roomNames/g)).toHaveLength(1);
    expect(note).not.toMatch(/공정, 공정|roomNames, roomNames/);
  });

  it('a view with only held panel sets says the panels keep their inputs, not that this Scope values replace them (#2862 R2862C-2 C5)', async () => {
    const user = userEvent.setup();
    mount(createFakeViewStore([heldView(['room'], {})]), `/?scopeId=FDRY&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '선택 유지 뷰');
    const dialog = await overwrite(user);
    expect(dialog).toContain('현재와 다른 Scope에서 저장한 뷰입니다. 현재 Scope로 저장하면 그곳에서 유지하던 패널 값(room)이 지워지고, 지금 패널의 입력 방식이 저장됩니다.');
    expect(dialog).toContain('«새 뷰로 저장»');
    expect(dialog).not.toContain('현재 Scope의 값으로 바뀝니다');
  });
});

describe('a view whose stored panels cannot be read (#4493)', () => {
  const TITLE = '저장된 패널 구성을 읽을 수 없습니다';
  const FACT = '저장하면 읽을 수 없는 패널 구성이 지워지고, 지금 화면의 패널로 바뀝니다.';
  const broken = viewOf({ id: 'u1', name: '포토 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null, panelsUnreadable: true, savedScopeId: 'MEM', context: { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] } } as never);
  const edited = { version: 1 as const, instances: [{ id: 'trend', source: { kind: 'declared' as const, panel: 'trend' }, inputs: [], outputs: [] }] };
  function Panels() {
    const [value, setValue] = useState<typeof edited | null>(null);
    useSavedViewPanels({ value, onOpen: () => setValue(null) });
    return <button type="button" onClick={() => setValue(edited)}>패널 바꾸기</button>;
  }
  async function open({ scopeId = 'MEM', change = true } = {}) {
    const user = userEvent.setup();
    const store = createFakeViewStore([broken]);
    mount(store, `/?scopeId=${scopeId}&${period}`, <><Panels /><GlobalContextBar /></>);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, '포토 뷰');
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    if (change) await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
    return { user, store, update: vi.spyOn(store, 'update') };
  }
  /** Both ways to save over the view. */
  const ROUTES = {
    menu: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('button', { name: '저장' }));
      await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    },
    dialog: async (user: ReturnType<typeof userEvent.setup>) => {
      if (!screen.queryByRole('dialog')) {
        await user.click(screen.getByRole('button', { name: '저장' }));
        await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
        await user.click(await screen.findByRole('radio', { name: /현재 뷰 갱신/ }));
      }
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    },
  };

  it.each(['menu', 'dialog'] as const)('asks before changed panels replace them, writes nothing on cancel and asks again after a refusal (%s)', async route => {
    const { user, store, update } = await open();
    await ROUTES[route](user);
    const first = await screen.findByRole('alertdialog', { name: TITLE });
    expect(first).toHaveTextContent(FACT);
    expect(first).not.toHaveTextContent('Scope');
    await user.click(within(first).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(update).not.toHaveBeenCalled();

    const [current] = [...store.rows.values()];
    store.rows.set(current!.id, { ...current!, version: current!.version + 1 });
    await ROUTES[route](user);
    await user.click(await screen.findByRole('button', { name: '패널 바꿔 저장' }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await ROUTES[route](user);
    await user.click(await screen.findByRole('button', { name: '패널 바꿔 저장' }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1]?.[1]).toMatchObject({ panels: edited });
    await waitFor(() => expect(toasts()).toContain('현재 뷰에 저장했습니다.'));

    // The stored panels are readable now.
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await ROUTES[route](user);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['menu', 'dialog'] as const)('saves the conditions without a question when no panel changed (%s)', async route => {
    const { user, update } = await open({ change: false });
    expect(selector()).not.toHaveTextContent('수정됨');
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await ROUTES[route](user);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toMatchObject({ context: { roomNames: ['ETCH'] } });
    expect(update.mock.calls[0]?.[1]).not.toHaveProperty('panels');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['menu', 'dialog'] as const)('asks once with both facts when the view was also saved in another Scope (%s)', async route => {
    const { user, update } = await open({ scopeId: 'FDRY' });
    await ROUTES[route](user);
    const dialog = await screen.findByRole('alertdialog', { name: '다른 Scope에서 저장한 뷰입니다' });
    expect(dialog).toHaveTextContent('저장해 둔 공정 값이 지워지고');
    expect(dialog).toHaveTextContent(FACT);
    await user.click(within(dialog).getByRole('button', { name: '현재 Scope로 덮어쓰기' }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('keeps them through a menu-schema migration, which never saw them', async () => {
    const user = userEvent.setup();
    support = { ...baseSupport, menuSchemaVersion: 2, migrate: (_from, view) => ({ ok: true, view: { ...view, menuSchemaVersion: 2 }, preview: [{ key: 'menuSchemaVersion', before: 1, after: 2 }] }) };
    const store = createFakeViewStore([broken]);
    const update = vi.spyOn(store, 'update');
    mount(store, `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: '뷰 관리' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 관리' });
    await user.click(within(dialog).getByRole('radio', { name: /낡음·권한 부족/ }));
    await user.click(within(dialog).getAllByRole('button', { name: /포토 뷰/ })[0]!);
    await user.click(await within(dialog).findByRole('button', { name: '미리 본 내용으로 갱신' }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[1]).toMatchObject({ menuSchemaVersion: 2 });
    expect(update.mock.calls[0]?.[1]).not.toHaveProperty('panels');
  });
});

describe('My Menus sidebar', () => {
  if (L1.kind !== 'menu-view') throw new Error('My Menus requires a menu view');
  const mine = { ...L1, myMenu: true } as const;
  const shared = viewOf({ ...L1, id: 'shared', name: '공유 뷰', ownerId: 'peer', myMenu: true, visibility: { kind: 'people', userIds: ['u1'] } });
  const section = () => screen.getByRole('region', { name: '내 메뉴' });

  it.each(['unsupported', 'empty', 'failed'] as const)('hides the section for a %s list', async kind => {
    const store = createFakeViewStore(kind === 'empty' ? [] : [mine]);
    if (kind === 'unsupported') delete store.listMyMenus;
    if (kind === 'failed') store.listMyMenus = vi.fn().mockRejectedValue(new Error('offline'));
    const list = store.listMyMenus && vi.spyOn(store, 'listMyMenus');
    mount(store, '/', <AppSidebar onToggle={() => {}} />);
    await waitFor(() => expect(platform.scope.status).not.toBe('validating'));
    if (kind !== 'unsupported') expect(list).toHaveBeenCalledWith('u1');
    expect(screen.queryByRole('region', { name: '내 메뉴' })).toBeNull();
  });

  it('counts openable views and shows collapsible groups with two-line links', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine, shared, { ...mine, id: 'missing', name: '없는 메뉴 뷰', menuId: 'missing' }]);
    mount(store, '/', <AppSidebar onToggle={() => {}} />);
    await screen.findByRole('region', { name: '내 메뉴' });
    const owned = within(section()).getByRole('button', { name: '내가 만든 것 1' });
    expect(within(section()).getByRole('button', { name: '공유받음 1' })).toBeVisible();
    const link = within(section()).getByRole('link', { name: /포토 뷰.*home/ });
    expect(within(link).getByText('포토 뷰')).toBeVisible();
    expect(within(link).getByText('home')).toBeVisible();
    expect(await within(section()).findByRole('link', { name: /공유 뷰.*이름 확인 불가/ })).toBeVisible();
    expect(within(section()).queryByText('없는 메뉴 뷰')).toBeNull();
    owned.focus();
    await user.keyboard('{Enter}');
    expect(owned).toHaveAttribute('aria-expanded', 'false');
    expect(link).not.toBeInTheDocument();
  });

  // The sidebar names the owner of a shared view as every screen does (Kernel `useActorLabels`, rq12 Q50).
  it.each([
    { found: [{ userId: 'peer-unnamed-owner', displayName: '공유한 사람', affiliation: '' }], label: '공유한 사람' },
    { found: [], label: '이름 확인 불가' },
  ])('labels the owner of a shared view as $label', async ({ found, label }) => {
    const store = createFakeViewStore([viewOf({ ...shared, ownerId: 'peer-unnamed-owner' })]);
    mount(store, '/', <AppSidebar onToggle={() => {}} />, registry, testAdapter({ session: () => session, lookupPeople: async () => found }));
    await screen.findByRole('region', { name: '내 메뉴' });
    const link = await within(section()).findByRole('link', { name: new RegExp(`공유 뷰.*${label}`) });
    expect(link).not.toHaveTextContent('peer-unnamed-owner');
  });

  it('shows an empty group as its count only, with nothing to expand', async () => {
    const store = createFakeViewStore([mine]);
    mount(store, '/', <AppSidebar onToggle={() => {}} />);
    await screen.findByRole('region', { name: '내 메뉴' });
    expect(within(section()).getByRole('button', { name: '내가 만든 것 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(section()).queryByRole('button', { name: /공유받음/ })).toBeNull();
    expect(within(section()).queryByRole('group', { name: '공유받음' })).toBeNull();
    expect(within(section()).getByText('공유받음').closest('p')).toHaveTextContent(/^공유받음0$/);
  });

  it.each([
    { clipped: null },
    { clipped: '포토 뷰' },
    { clipped: 'home' },
  ])('shows a native title only when one of the row labels is clipped ($clipped)', async ({ clipped }) => {
    using width = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return clipped !== null && this.textContent === clipped ? this.clientWidth + 1 : this.clientWidth;
    });
    mount(createFakeViewStore([mine]), '/', <AppSidebar onToggle={() => {}} />);
    const link = await screen.findByRole('link', { name: '포토 뷰 · home' });

    if (clipped === null) expect(link).not.toHaveAttribute('title');
    else expect(link).toHaveAttribute('title', '포토 뷰 · home');
  });

  it('opens the source menu and selects the view using the current Scope', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine]);
    const recordUsage = vi.fn(async () => ({ accepted: 1 }));
    const adapter = testAdapter({ session: () => session, recordUsage });
    window.history.replaceState(null, '', `/live?scopeId=MEM&${period}`);
    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} savedViews={store}>
      <Probe /><AppSidebar onToggle={() => {}} /><GlobalContextBar />
    </PlatformProvider></I18nProvider>);
    await user.click(await screen.findByRole('link', { name: /포토 뷰.*home/ }));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    expect(platform.route?.menu.id).toBe('home');
    expect(platform.global.scopeId).toBe('MEM');
    expect(platform.global.roomNames).toEqual(['PHOTO']);
    expect(new URLSearchParams(window.location.search).has('savedViewToken')).toBe(false);
    await waitFor(() => expect(recordUsage).toHaveBeenCalledWith([expect.objectContaining({ name: 'entry', menuId: 'home', via: 'my-menus' })]));
  });

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
  }

  function trackMyMenusReads(store: FakeViewStore) {
    const read = store.listMyMenus;
    if (!read) throw new Error('My Menus fixture requires a list reader');
    const list = vi.fn(read);
    store.listMyMenus = list;
    return list;
  }

  function mountMyMenus(store: FakeViewStore, url: string, options: { autoApply?: boolean } = {}) {
    const recordUsage = vi.fn(async (events: UsageEvent[]) => ({ accepted: events.length }));
    const chosenRegistry = options.autoApply ? createRegistry({
      spaces: [testSpace()], groups: [{ id: groupId('testGroup'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
      menus: [menu('home', '/', { requiresScope: false, query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true } }),
        menu('live', '/live', { requiresScope: false, savedViews: undefined, features: { export: false, savedView: false, annotate: false, compare: false } })],
    }) : registry;
    window.history.replaceState(null, '', url);
    render(<I18nProvider><PlatformProvider registry={chosenRegistry} adapter={testAdapter({ session: () => session, recordUsage })} savedViews={store}>
      <Probe /><AppSidebar onToggle={() => {}} /><GlobalContextBar /><ToastProbe />
    </PlatformProvider></I18nProvider>);
    return recordUsage;
  }

  it.each(['legacy period', 'personal default'] as const)('keeps a deferred sidebar pick through %s initialization', async kind => {
    const fallback = { ...mine, id: 'fallback', name: '개인 기본', myMenu: undefined, context: { ...mine.context, roomNames: ['ETCH'] } };
    const store = createFakeViewStore([mine, fallback]);
    store.defaults.set('u1:home', fallback.id);
    const pending = deferred<Awaited<ReturnType<FakeViewStore['get']>>>();
    const get = store.get;
    const reread = vi.spyOn(store, 'get').mockImplementation(id => id === mine.id ? pending.promise : get(id));
    const beyondDefaultDeadline = 10_000;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      mountMyMenus(store, kind === 'legacy period' ? '/live?scopeId=MEM&roomNames=ETCH' : '/live', { autoApply: true });
      // Drive the application timers without adding user-event's own delays.
      await act(async () => {});
      fireEvent.click(screen.getByRole('link', { name: /포토 뷰.*home/ }));
      await act(async () => { await vi.advanceTimersByTimeAsync(beyondDefaultDeadline); });
      await act(async () => pending.resolve(await get(mine.id)));
      expect(reread).toHaveBeenCalledWith(mine.id);
      expect(reread).not.toHaveBeenCalledWith(fallback.id);
      expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰');
      expect(platform.global.roomNames).toEqual(['PHOTO']);
      expect(toasts().join(' ')).not.toContain('개인 기본');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['presentation', 'navigation', 'Scope'] as const)('checks a deferred sidebar pick after a %s change', async change => {
    const store = createFakeViewStore([mine]);
    const hold = deferred<void>();
    store.getHold.set(mine.id, hold.promise);
    mountMyMenus(store, `/live?scopeId=MEM&${period}`);
    fireEvent.click(await screen.findByRole('link', { name: /포토 뷰.*home/ }));
    await waitFor(() => expect(store.reads).toContain('get'));
    act(() => {
      switch (change) {
        case 'presentation': platform.setDetailExpanded(true); break;
        case 'navigation': platform.setGlobal({ roomNames: ['ETCH'] }); break;
        case 'Scope': platform.setGlobal({ scopeId: 'FDRY' }); break;
      }
    });
    if (change === 'presentation') expect(platform.detailExpanded).toBe(true);
    await act(async () => hold.resolve());
    if (change === 'presentation') {
      expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰');
    } else {
      expect(selector()).not.toHaveAccessibleName('저장된 뷰: 포토 뷰');
      expect(toasts()).toEqual([]);
    }
  });

  it.each([
    ['denied', '이 뷰를 볼 권한이 없습니다.'],
    ['missing', '뷰를 불러오지 못했습니다.'],
    ['stale', '메뉴 화면 버전이 달라 적용하지 못했습니다.'],
  ] as const)('warns when a cross-menu pick is %s at click time', async (kind, message) => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine]);
    const answers = {
      denied: { denied: true, id: mine.id, reason: 'scope' } as const,
      missing: null,
      stale: { view: { ...mine, menuSchemaVersion: 99 }, capabilities: ALL },
    };
    vi.spyOn(store, 'get').mockResolvedValue(answers[kind]);
    mountMyMenus(store, `/live?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('link', { name: /포토 뷰.*home/ }));
    await waitFor(() => expect(toasts().join(' ')).toContain(message));
  });

  it.each(['cancel', 'already selected', 'refused', 'discard'] as const)('records only accepted same-menu picks and restores sidebar focus (%s)', async action => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine, shared]);
    const recordUsage = mountMyMenus(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const entries = () => recordUsage.mock.calls.flatMap(([events]) => events).filter(event => event.name === 'entry');
    await waitFor(() => expect(entries()).toHaveLength(1));
    const first = await screen.findByRole('link', { name: /포토 뷰.*home/ });
    await user.click(first);
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    await waitFor(() => expect(entries()).toHaveLength(2));
    const second = action === 'already selected' ? first : within(section()).getByRole('link', { name: /공유 뷰.*home/ });
    if (action === 'cancel' || action === 'discard') act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    if (action === 'refused') vi.spyOn(store, 'get').mockResolvedValue(null);
    await user.click(second);
    if (action === 'cancel' || action === 'discard') {
      const dialog = await screen.findByRole('dialog');
      expect.soft(entries()).toHaveLength(2);
      await user.click(within(dialog).getByRole('button', { name: action === 'cancel' ? '취소' : '버리고 이동' }));
    }
    if (action === 'refused') await waitFor(() => expect(toasts().join(' ')).toContain('뷰를 불러오지 못했습니다.'));
    if (action === 'discard') {
      await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 공유 뷰'));
      await waitFor(() => expect(entries()).toHaveLength(3));
      expect(entries()[2]).toMatchObject({ via: 'my-menus' });
    } else {
      expect.soft(entries()).toHaveLength(2);
    }
    await waitFor(() => expect(second).toHaveFocus());
  });

  it('keeps focus on another control when a clean sidebar pick waits for the view list', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine, shared], { 'u1:home': mine.id });
    const pending = deferred<void>();
    const list = store.list;
    const read = vi.spyOn(store, 'list').mockImplementation(async key => {
      await pending.promise;
      return list(key);
    });
    mountMyMenus(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const link = within(await screen.findByRole('region', { name: '내 메뉴' })).getByRole('link', { name: /공유 뷰.*home/ });
    await waitFor(() => expect(read).toHaveBeenCalled());
    // The sidebar list has its own read, so the row is usable while the picker loads.
    await user.click(link);
    await user.tab({ shift: true });
    const nextFocus = within(section()).getByRole('button', { name: '공유받음 1' });
    expect(nextFocus).toHaveFocus();
    await act(async () => pending.resolve(undefined));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 공유 뷰'));
    expect(nextFocus).toHaveFocus();
  });

  // #3249 (1): a waiting pick lands after the user clicked the page; body focus there is the user's, not the pick's.
  it('leaves body focus alone when a clean sidebar pick lands after the user clicked the page', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine, shared], { 'u1:home': mine.id });
    const pending = deferred<void>();
    const list = store.list;
    const read = vi.spyOn(store, 'list').mockImplementation(async key => {
      await pending.promise;
      return list(key);
    });
    mountMyMenus(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const link = within(await screen.findByRole('region', { name: '내 메뉴' })).getByRole('link', { name: /공유 뷰.*home/ });
    await waitFor(() => expect(read).toHaveBeenCalled());
    await user.click(link);
    await user.tab({ shift: true });
    await user.click(document.body);
    expect(document.body).toHaveFocus();
    await act(async () => pending.resolve(undefined));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 공유 뷰'));
    expect(link).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  // #3249 (2): «save and switch» finishes after the user moved to another menu; the row still in the sidebar must not take focus there.
  it('does not refocus the sidebar row when a sidebar save-and-switch completes after navigation', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine, shared]);
    const pending = deferred<void>();
    const update = store.update;
    const write = vi.spyOn(store, 'update').mockImplementation(async (...args) => {
      await pending.promise;
      return update(...args);
    });
    mountMyMenus(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await user.click(await screen.findByRole('link', { name: /포토 뷰.*home/ }));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    const second = within(section()).getByRole('link', { name: /공유 뷰.*home/ });
    await user.click(second);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '저장하고 이동' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The dialog this pick opened hands focus back to the row once.
    await waitFor(() => expect(second).toHaveFocus());
    await act(async () => { platform.navigate(`/live?scopeId=MEM&${period}`); });
    expect(platform.route?.menu.id).toBe('live');
    act(() => second.blur());
    expect(document.body).toHaveFocus();
    await act(async () => pending.resolve(undefined));
    expect(second).toBeInTheDocument();
    expect(second).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  // Sidebar focus return after a retired pick lands on the body: #3249.
  it('does not warn on the next screen when a pending picker save-and-switch completes after navigation', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine, shared]);
    const pending = deferred<void>();
    const update = store.update;
    const write = vi.spyOn(store, 'update').mockImplementation(async (...args) => {
      await pending.promise;
      return update(...args);
    });
    mountMyMenus(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    await user.click(await screen.findByRole('link', { name: /포토 뷰.*home/ }));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row(shared.name)));
    await user.click(await screen.findByRole('button', { name: '저장하고 이동' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(async () => { platform.navigate(`/live?scopeId=MEM&${period}`); });
    expect(platform.route?.menu.id).toBe('live');
    await act(async () => pending.resolve(undefined));
    expect(store.rows.get(mine.id)?.version).toBe(mine.version + 1);
    expect(toasts()).not.toContain('뷰를 불러오지 못했습니다.');
  });

  it('keeps a collapsed group mounted during refresh and hides it if the read fails', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine, shared]);
    const pending = deferred<Awaited<ReturnType<NonNullable<FakeViewStore['listMyMenus']>>>>();
    const list = trackMyMenusReads(store);
    mountMyMenus(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`);
    const owned = await screen.findByRole('button', { name: '내가 만든 것 1' });
    await user.click(owned);
    const readsBeforeWrite = list.mock.calls.length;
    list.mockReturnValue(pending.promise);
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: '포토 뷰 동작' }));
    await user.click(await screen.findByRole('menuitem', { name: '내 메뉴에서 내리기' }));
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(readsBeforeWrite));
    expect(owned).toBeInTheDocument();
    expect(owned).toHaveAttribute('aria-expanded', 'false');
    await act(async () => pending.reject(new Error('offline')));
    expect(screen.queryByRole('region', { name: '내 메뉴' })).toBeNull();
  });

  it('keeps the completed list when navigation changes only the error reporter', async () => {
    const store = createFakeViewStore([mine]);
    const list = trackMyMenusReads(store);
    mountMyMenus(store, `/?scopeId=MEM&${period}`);
    await screen.findByRole('region', { name: '내 메뉴' });
    const count = list.mock.calls.length;
    await act(async () => { platform.navigate(`/live?scopeId=MEM&${period}`); });
    expect(platform.route?.menu.id).toBe('live');
    expect(list).toHaveBeenCalledTimes(count);
  });

  it('refreshes after saving a marked view and clearing the marker from its menu', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    mount(store, `/?scopeId=MEM&${period}`, <><AppSidebar onToggle={() => {}} /><GlobalContextBar /></>);
    await user.click(await screen.findByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    await user.type(await screen.findByLabelText('뷰 이름'), '새 메뉴 뷰');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
    await screen.findByRole('link', { name: /새 메뉴 뷰.*home/ });
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: '새 메뉴 뷰 동작' }));
    await user.click(await screen.findByRole('menuitem', { name: '내 메뉴에서 내리기' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: '내 메뉴' })).toBeNull());
    expect(store.calls).toEqual(['save', 'update']);
    expect([...store.rows.values()][0]).not.toHaveProperty('myMenu');
  });

  it('uses the existing save or discard prompt for a same-menu switch', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([mine, shared]);
    mount(store, `/?scopeId=MEM&${period}&roomNames=PHOTO`, <><AppSidebar onToggle={() => {}} /><GlobalContextBar /></>);
    await user.click(await screen.findByRole('link', { name: /포토 뷰.*home/ }));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 포토 뷰'));
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(within(section()).getByRole('link', { name: /공유 뷰.*home/ }));
    await user.click(await screen.findByRole('button', { name: '버리고 이동' }));
    await waitFor(() => expect(selector()).toHaveAccessibleName('저장된 뷰: 공유 뷰'));
  });
});

describe('renaming a saved view (#3764 UX-05)', () => {
  async function openRename(rows: Parameters<typeof createFakeViewStore>[0], name: string) {
    const user = userEvent.setup();
    const store = createFakeViewStore(rows);
    mount(store, `/?scopeId=MEM&${period}`);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await user.click(await screen.findByRole('button', { name: `${name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: '이름 바꾸기' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 이름 바꾸기' });
    const field = within(dialog).getByRole('textbox', { name: '뷰 이름' });
    await user.clear(field);
    return { user, store, dialog, field };
  }

  it('renames through the store at the listed version, keeps the conditions and audience, and says so', async () => {
    const shared = { ...L1, visibility: { kind: 'groups', groupIds: ['g1'] } } as never;
    const { user, store, dialog, field } = await openRename([shared], '포토 뷰');
    await user.type(field, '포토 주간 뷰');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    await waitFor(() => expect(store.rows.get('l1')).toMatchObject({ name: '포토 주간 뷰', visibility: { kind: 'groups', groupIds: ['g1'] }, context: L1.context }));
    expect(await screen.findByRole('button', row('포토 주간 뷰'))).toBeVisible();
    await waitFor(() => expect(toasts().join(' ')).toContain('"포토 주간 뷰"로 이름을 바꿨습니다'));
  });

  it('keeps the dialog and the typed name when the view changed elsewhere first', async () => {
    const { user, store, dialog, field } = await openRename([L1], '포토 뷰');
    store.rows.set('l1', { ...store.rows.get('l1')!, version: 9 } as never);
    await user.type(field, '포토 새 이름');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('다른 곳에서 먼저 바뀌었습니다');
    expect(field).toHaveValue('포토 새 이름');
    expect(store.rows.get('l1')).toMatchObject({ name: '포토 뷰' });
  });

  // C4: the Kernel rereads the list after a conflict without waiting for it; the dialog holds the retry until a newer version is listed.
  function conflictElsewhere(store: FakeViewStore, name: string) {
    store.rows.set('l1', { ...store.rows.get('l1')!, name, version: 9 } as never);
    const sent: number[] = [];
    const update = store.update;
    store.update = async (id, patch, opts) => { sent.push(opts.expectedVersion); return update(id, patch, opts); };
    let reread: { gate: ReturnType<typeof gateOf>; fail: boolean } | null = { gate: gateOf(), fail: true };
    const list = store.list;
    store.list = async key => {
      const held = reread;
      if (held) { await held.gate.promise; if (held.fail) throw new Error('offline'); }
      return list(key);
    };
    return { sent, answerReread: async (next: null) => { const held = reread!; reread = next; await act(async () => { held.gate.release(); }); } };
  }

  it('after a conflict, holds the retry through a slow and a failed reread, then writes at the newly listed version', async () => {
    const { user, store, dialog, field } = await openRename([L1], '포토 뷰');
    const { sent, answerReread } = conflictElsewhere(store, '포토 다른 이름');
    await user.type(field, '포토 새 이름');
    const submit = within(dialog).getByRole('button', { name: '이름 바꾸기' });
    await user.click(submit);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('저장본을 다시 읽는 중');
    expect(submit).toBeDisabled();
    fireEvent.submit(field.closest('form')!);
    expect(sent).toEqual([1]);
    await answerReread(null);
    expect(await within(dialog).findByText('뷰 목록을 불러오지 못했습니다.')).toBeVisible();
    expect(submit).toBeDisabled();
    expect(field).toHaveValue('포토 새 이름');
    await user.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    expect(await within(dialog).findByText(/저장된 이름: 포토 다른 이름/)).toBeVisible();
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() => expect(store.rows.get('l1')).toMatchObject({ name: '포토 새 이름' }));
    expect(sent).toEqual([1, 9]);
    await waitFor(() => expect(toasts().join(' ')).toContain('"포토 새 이름"로 이름을 바꿨습니다'));
  });

  it('after a conflict, a reread that already holds the typed name closes without writing or announcing (C5)', async () => {
    const { user, store, dialog, field } = await openRename([L1], '포토 뷰');
    const { sent, answerReread } = conflictElsewhere(store, '포토 새 이름');
    await user.type(field, '포토 새 이름');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('저장본을 다시 읽는 중');
    await answerReread(null);
    await user.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    expect(await within(dialog).findByText(/저장된 이름: 포토 새 이름/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 이름 바꾸기' })).toBeNull());
    expect(sent).toEqual([1]);
    expect(toasts().join(' ')).not.toContain('이름을 바꿨습니다');
  });

  it('a renamed official view that still waits for approval reads as a request, not as renamed', async () => {
    const official = { ...L1, visibility: { kind: 'official' }, approval: 'pending' } as never;
    const { user, store, dialog, field } = await openRename([official], '포토 뷰');
    await user.type(field, '포토 공식 뷰');
    await user.click(within(dialog).getByRole('button', { name: '이름 바꾸기' }));
    await waitFor(() => expect(toasts().join(' ')).toContain('이름 변경 "포토 공식 뷰"을 승인 요청으로 보냈습니다'));
    expect(toasts().join(' ')).not.toContain('로 이름을 바꿨습니다');
    expect(store.rows.get('l1')).toMatchObject({ name: '포토 뷰' });
  });
});

describe('another view opens behind a save that waits for the user (#4592)', () => {
  const panelsOf = (id: string) => ({ version: 1 as const, instances: [{ id, source: { kind: 'declared' as const, panel: id }, inputs: [], outputs: [] }] });
  const B = viewOf({ ...L1, id: 'l2', name: '둘째 뷰', panels: panelsOf('second'), savedScopeId: 'MEM' } as never);
  const C = viewOf({ ...L1, id: 'l3', name: '셋째 뷰', panels: panelsOf('third'), savedScopeId: 'MEM' } as never);
  const A = {
    draft: { view: viewOf({ ...L1, panels: panelsOf('first'), savedScopeId: 'MEM' } as never), scopeId: 'MEM', title: '적용하지 않은 변경이 있습니다' },
    'other Scope': { view: viewOf({ ...L1, panels: panelsOf('first'), savedScopeId: 'MEM' } as never), scopeId: 'FDRY', title: '다른 Scope에서 저장한 뷰입니다' },
    'unreadable panels': { view: viewOf({ ...L1, panels: null, panelsUnreadable: true, savedScopeId: 'MEM' } as never), scopeId: 'MEM', title: '저장된 패널 구성을 읽을 수 없습니다' },
  };
  function Panels() {
    const [value, setValue] = useState<ReturnType<typeof panelsOf> | null>(null);
    useSavedViewPanels({ value, onOpen: outcome => setValue(outcome === 'unreadable' ? null : outcome as typeof value) });
    return <><p>패널: {value?.instances[0]?.id ?? '선언'}</p><button type="button" onClick={() => setValue(panelsOf('edited'))}>패널 바꾸기</button></>;
  }
  /** View A is open and edited, and the answer of the view picked before the edit is still held. */
  async function open({ view, scopeId }: { view: typeof L1; scopeId: string }, next: 'B' | 'saved copy' = 'B', canEdit = true) {
    const user = userEvent.setup();
    const store = createFakeViewStore([view, B, C]);
    store.caps.set(view.id, { ...ALL, canEdit });
    store.groups = GROUPS;
    const update = vi.spyOn(store, 'update');
    mount(store, `/?scopeId=${scopeId}&${period}`, <><Panels /><GlobalContextBar /></>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(selector());
    await pick(user, L1.name);
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${L1.name}`));
    const held = gateOf();
    store.getHold.set(next === 'B' ? B.id : L1.id, held.promise);
    if (next === 'B') { await user.click(selector()); await pick(user, B.name); }
    await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
    if (next !== 'B') {
      await user.click(screen.getByRole('button', { name: '저장' }));
      await user.click(await screen.findByRole('menuitem', { name: '저장본으로 되돌리기' }));
    }
    const arrive = async () => {
      await act(async () => { held.release(); });
      if (next === 'B') await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${B.name}`));
      await screen.findByText(next === 'B' ? '패널: second' : '패널: first');
    };
    return { user, store, update, arrive, release: held.release };
  }
  /** B is as the user opened it: selected, with its own panels, not modified. */
  const expectOnB = () => {
    expect(selector()).toHaveAccessibleName(`저장된 뷰: ${B.name}`);
    expect(screen.getByText('패널: second')).toBeInTheDocument();
    expect(screen.queryByText('수정됨')).toBeNull();
  };
  const named = (store: FakeViewStore, name: string) => [...store.rows.values()].find(view => view.name === name);
  const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    return within(await screen.findByRole('dialog', { name: '뷰 저장' }));
  };

  it.each([
    ['draft', 'menu'], ['other Scope', 'menu'], ['other Scope', 'dialog'], ['unreadable panels', 'menu'], ['unreadable panels', 'dialog'],
  ] as const)('the %s question confirmed after it stores the first screen over the first view (%s)', async (kind, route) => {
    const { view, title } = A[kind];
    const { user, store, update, arrive } = await open(A[kind]);
    if (kind === 'draft') act(() => platform.queryDraft.setDraftGlobal({ roomNames: ['ETCH'] }));
    if (route === 'menu') {
      await user.click(screen.getByRole('button', { name: '저장' }));
      await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    } else {
      const dialog = await openDialog(user);
      await user.click(dialog.getByRole('radio', { name: /현재 뷰 갱신/ }));
      await user.click(dialog.getByRole('button', { name: '저장' }));
    }
    const question = await screen.findByRole('alertdialog', { name: title });
    await arrive();
    expect(question).toBeInTheDocument();
    await user.click(within(question).getAllByRole('button').find(button => button.textContent !== '취소')!);
    await waitFor(() => expect(update).toHaveBeenCalledExactlyOnceWith(L1.id, expect.objectContaining({ panels: panelsOf('edited'), context: expect.objectContaining({ from: '2026-09-25T09:00:00' }) }), { expectedVersion: view.version }));
    await waitFor(() => expect(toasts()).toContain('"포토 뷰" 뷰를 저장했습니다.'));
    expect(toasts()).not.toContain('현재 뷰에 저장했습니다.');
    expect(store.rows.get(B.id)).toEqual(B);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expectOnB();
  });

  it.each([['new', 'B'], ['update', 'B'], ['new', 'saved copy']] as const)('a save dialog opened before it stores the screen it opened on (%s, %s)', async (mode, next) => {
    const { user, store, arrive } = await open(A.draft, next);
    const dialog = await openDialog(user);
    if (mode === 'update') await user.click(dialog.getByRole('radio', { name: /현재 뷰 갱신/ }));
    else await user.type(dialog.getByLabelText('뷰 이름'), '내 편집');
    await arrive();
    await user.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(store.calls).toEqual([mode === 'new' ? 'save' : 'update']));
    expect(mode === 'new' ? named(store, '내 편집') : store.rows.get(L1.id)).toMatchObject({ panels: panelsOf('edited') });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    if (next === 'B') expectOnB();
    else {
      expect(selector()).toHaveAccessibleName(`저장된 뷰: ${L1.name}`);
      expect(screen.getByText('패널: first')).toBeInTheDocument();
    }
  });

  it('a share step opened before it stores and shares the screen it was started on', async () => {
    const { user, store, arrive } = await open(A.draft);
    const picker = await startShare(user, '내 편집');
    await arrive();
    await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await waitFor(() => expect(store.calls).toEqual(['save', 'setVisibility']));
    expect(named(store, '내 편집')).toMatchObject({ panels: panelsOf('edited'), visibility: { kind: 'groups', groupIds: ['g1'] } });
    expect(store.rows.get(B.id)).toEqual(B);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expectOnB();
  });

  it('a save dialog still stores the screen when the other view could not be opened', async () => {
    const { user, store, release } = await open(A.draft);
    const dialog = await openDialog(user);
    await user.type(dialog.getByLabelText('뷰 이름'), '내 편집');
    store.rows.delete(B.id);
    await act(async () => { release(); });
    await waitFor(() => expect(selector()).not.toHaveAccessibleName(`저장된 뷰: ${L1.name}`));
    await user.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect([...store.rows.values()].find(row => row.name === '내 편집')).toMatchObject({ panels: panelsOf('edited') }));
  });

  it.each([['현재 뷰', true, '저장하고 이동'], ['내 복사본', false, null]] as const)('save-and-switch asked for the first view saves that one and moves on (%s)', async (_name, canEdit, label) => {
    const { user, store, arrive } = await open(A.draft, 'B', canEdit);
    await user.click(selector());
    await user.click(await screen.findByRole('button', row(C.name)));
    const question = await screen.findByRole('dialog');
    const save = within(question).getAllByRole('button').find(button => button.textContent?.includes('이동') && button.textContent !== '버리고 이동')!;
    if (label) expect(save).toHaveTextContent(label);
    const offered = save.textContent;
    await arrive();
    expect(save).toHaveTextContent(offered!);
    await user.click(save);
    if (!canEdit) {
      const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
      await user.type(dialog.getByLabelText('뷰 이름'), '내 편집');
      await user.click(dialog.getByRole('button', { name: '저장' }));
    }
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${C.name}`));
    expect(store.calls).toEqual([canEdit ? 'update' : 'save']);
    expect(canEdit ? store.rows.get(L1.id) : named(store, '내 편집')).toMatchObject({ panels: panelsOf('edited') });
    expect(store.rows.get(B.id)).toEqual(B);
  });
});

describe('the address changes behind a save that waits for the user (#4592)', () => {
  const CONFLICT = /다른 곳에서 먼저 바뀌었습니다/;
  const edited = { version: 1 as const, instances: [{ id: 'trend', source: { kind: 'declared' as const, panel: 'trend' }, inputs: [], outputs: [] }] };
  const unreadable = viewOf({ ...L1, panels: null, panelsUnreadable: true, savedScopeId: 'MEM' } as never);
  // Another room is another analysis: the panels start over, as on HW Time.
  function Panels() {
    const room = useHostPlatform().global.roomNames?.join();
    const [{ value, lifetime }, setState] = useState<{ value: typeof edited | null; lifetime: object }>(() => ({ value: null, lifetime: {} }));
    const [shown, setShown] = useState(room);
    if (shown !== room) { setShown(room); setState({ value: null, lifetime: {} }); }
    const setValue = (next: typeof edited | null) => setState(now => ({ ...now, value: next }));
    usePanelsAfterOpen({ value, lifetime, unsaved: value && 'easy', onOpen: () => setState({ value: null, lifetime: {} }) });
    return <button type="button" onClick={() => setValue(edited)}>패널 바꾸기</button>;
  }
  async function open(view = L1, menus = registry, others: (typeof L1)[] = []) {
    const user = userEvent.setup();
    const store = createFakeViewStore([view, ...others]);
    store.groups = GROUPS;
    mount(store, `/?scopeId=MEM&${period}`, <><Panels /><GlobalContextBar /></>, menus);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(selector());
    await pick(user, view.name);
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${view.name}`));
    return { user, store };
  }
  const back = async (done: () => void) => { act(() => window.history.back()); await waitFor(done); };
  const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
    return within(await screen.findByRole('dialog', { name: '뷰 저장' }));
  };

  const save = async (user: ReturnType<typeof userEvent.setup>, route: 'share' | 'private', name: string) => {
    if (route === 'share') return within(await startShare(user, name));
    const dialog = await openDialog(user);
    await user.type(dialog.getByLabelText('뷰 이름'), name);
    return dialog;
  };
  const confirm = (user: ReturnType<typeof userEvent.setup>, route: 'share' | 'private', surface: ReturnType<typeof within>) =>
    user.click(surface.getByRole('button', { name: route === 'share' ? '공유 대상 저장' : '저장' }));

  it.each([['share', 'Back'], ['private', 'Back'], ['share', 'Back and Forward'], ['private', 'Back and Forward']] as const)('stores what was named, not what the address shows after it (%s, %s)', async (route, move) => {
    const { user, store } = await open();
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
    const surface = await save(user, route, 'ETCH 화면');
    await back(() => expect(platform.global.roomNames).toEqual(['PHOTO']));
    if (move !== 'Back') {
      act(() => window.history.forward());
      await waitFor(() => expect(platform.global.roomNames).toEqual(['ETCH']));
    }
    await confirm(user, route, surface);
    await waitFor(() => expect(store.calls).toEqual(route === 'share' ? ['save', 'setVisibility'] : ['save']));
    expect([...store.rows.values()].find(view => view.name === 'ETCH 화면')).toMatchObject({ context: { roomNames: ['ETCH'] }, panels: edited });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(selector()).not.toHaveAccessibleName('저장된 뷰: ETCH 화면');
    expect(platform.global.roomNames).toEqual([move === 'Back' ? 'PHOTO' : 'ETCH']);
  });

  it('a period the user applied is not taken for one filled in after the save was named', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([]);
    store.groups = GROUPS;
    mount(store, '/?scopeId=MEM&roomNames=PHOTO', <><Panels /><GlobalContextBar /></>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    act(() => platform.queryDraft.apply());
    await waitFor(() => expect(platform.global.from).not.toBeNull());
    await back(() => expect(platform.global.from).toBeNull());
    await user.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
    const surface = await save(user, 'share', '기간 없음');
    act(() => window.history.forward());
    await waitFor(() => expect(platform.global.from).not.toBeNull());
    await confirm(user, 'share', surface);
    await waitFor(() => expect(store.calls).toEqual(['save', 'setVisibility']));
    expect([...store.rows.values()][0]).toMatchObject({ name: '기간 없음', context: { roomNames: ['PHOTO'] } });
    expect([...store.rows.values()][0]?.kind === 'menu-view' && [...store.rows.values()][0]).not.toHaveProperty('context.from');
  });

  it.each(['menu', 'dialog'] as const)('a newer version saved by someone else while the question is open sends nothing and asks again for the newer version (%s, #4745)', async route => {
    const { user, store } = await open(unreadable, registry, [viewOf({ ...L1, id: 'l2', name: '둘째 뷰' } as never)]);
    // The mark on another view is still being written: its answer rereads the list without opening anything.
    const marking = gateOf();
    const { update } = store;
    vi.spyOn(store, 'update').mockImplementationOnce(async (...args) => { await marking.promise; return update(...args); });
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: '둘째 뷰 동작' }));
    await user.click(await screen.findByRole('menuitem', { name: '내 메뉴에 올리기' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
    const theirs = { ...unreadable, version: unreadable.version + 1, context: { ...unreadable.context, roomNames: ['ETCH'] } } as typeof L1;
    const ask = async () => {
      if (route === 'menu') {
        await user.click(screen.getByRole('button', { name: '저장' }));
        await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
      } else await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
      return screen.findByRole('alertdialog', { name: '저장된 패널 구성을 읽을 수 없습니다' });
    };
    if (route === 'dialog') await user.click((await openDialog(user)).getByRole('radio', { name: /현재 뷰 갱신/ }));
    const question = await ask();
    store.rows.set(L1.id, theirs);
    const lists = store.reads.filter(read => read === 'list').length;
    await act(async () => { marking.release(); });
    await waitFor(() => expect(store.reads.filter(read => read === 'list').length).toBeGreaterThan(lists));
    await act(async () => {});
    // Confirming v1 after v2 became known sends nothing and immediately asks again with v2's facts.
    await user.click(within(question).getByRole('button', { name: '패널 바꿔 저장' }));
    const reasked = await screen.findByRole('alertdialog', { name: '저장된 패널 구성을 읽을 수 없습니다' });
    expect(reasked).toHaveTextContent(L1.name);
    expect(store.rows.get(L1.id)).toEqual(theirs);
    await user.click(within(reasked).getByRole('button', { name: '패널 바꿔 저장' }));
    await waitFor(() => expect(store.rows.get(L1.id)).toMatchObject({ version: theirs.version + 1, panels: edited, context: { roomNames: ['PHOTO'] } }));
  });

  /** Saves over the open view by the menu, or by one dialog that stays open through its conflicts. */
  const overwriteBy = (user: ReturnType<typeof userEvent.setup>, route: 'menu' | 'dialog') => async () => {
    if (route === 'menu') {
      await user.click(screen.getByRole('button', { name: '저장' }));
      await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
      return;
    }
    if (!screen.queryByRole('dialog')) await user.click((await openDialog(user)).getByRole('radio', { name: /현재 뷰 갱신/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
  };
  /** Holds the list reads from now on. The answer lets them go and waits for the screen to take them. */
  function holdLists(store: FakeViewStore) {
    const gate = gateOf();
    const { list } = store;
    store.list = async key => { await gate.promise; return list(key); };
    return async () => { store.list = list; await act(async () => { gate.release(); await new Promise(done => setTimeout(done, 0)); }); };
  }

  describe('a view the screen did not take again after the session was renewed (#4733)', () => {
    const first = { version: 1 as const, instances: [{ id: 'first', source: { kind: 'declared' as const, panel: 'first' }, inputs: [], outputs: [] }] };
    const stored = viewOf({ ...L1, panels: first, savedScopeId: 'MEM', myMenu: true } as never) as typeof L1;
    const other = viewOf({ ...L1, id: 'l2', name: '둘째 뷰', savedScopeId: 'MEM' } as never) as typeof L1;
    // As HW Time: a renewal starts the panels over, and `made` is work that no view holds.
    function Taken() {
      const { revision } = useHostPlatform();
      const start = (value: typeof edited | null, made: boolean) => ({ value, made, revision, lifetime: {} });
      const [state, setState] = useState(() => start(null, false));
      const [blocked, setBlocked] = useState(false);
      if (state.revision !== revision) setState(start(null, false));
      useSavedViewPanels({
        value: state.value, lifetime: state.lifetime, unsaved: state.made ? 'easy' : null, saveBlocked: blocked ? '확인 중' : undefined,
        onOpen: outcome => setState(start(outcome === 'unreadable' ? null : outcome as typeof edited | null, false)),
        onViewIdChange: (_id, saved) => { if (saved) setState(now => now.value === saved ? { ...now, made: false } : now); },
      });
      const make = (value: typeof edited) => setState(now => ({ ...now, value, made: true }));
      return <>
        <p>패널: {state.value?.instances[0]?.id ?? '선언'}</p>
        <button type="button" onClick={() => make(edited)}>패널 바꾸기</button>
        <button type="button" onClick={() => make(first)}>저장본과 같게 만들기</button>
        <button type="button" onClick={() => setBlocked(now => !now)}>저장 막기</button>
      </>;
    }
    const shows = (id: string) => screen.findByText(`패널: ${id}`);
    const QUESTION = '변경한 내용을 어떻게 할까요?';
    const REASON = /이 뷰를 다시 열지 않아 저장하지 못했습니다\. 뷰를 다시 열거나 새 뷰로 저장하세요/;
    /** The view is selected and the session renewed; the panels were made while the views were read again. */
    async function renewed(make: '패널 바꾸기' | '저장본과 같게 만들기', canCopy = true) {
      const user = userEvent.setup();
      const store = createFakeViewStore([stored, other]);
      store.caps.set(stored.id, { ...ALL, canCopy });
      const listeners = new Set<() => void>();
      // The main screen itself holds the open view, so a renewal does not mount it anew.
      const menus = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [menu('home', '/', { savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } })] });
      mount(store, `/?scopeId=MEM&${period}`, <><AppSidebar onToggle={() => {}} /><Taken /><GlobalContextBar /></>, menus,
        testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } }));
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await user.click(selector());
      await pick(user, stored.name);
      await shows('first');
      const answer = holdLists(store);
      act(() => { listeners.forEach(listener => listener()); });
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await shows('선언');
      await user.click(screen.getByRole('button', { name: make }));
      await answer();
      expect(selector()).toHaveAccessibleName(`저장된 뷰: ${stored.name}`);
      return { user, store };
    }
    const pickRow = async (user: ReturnType<typeof userEvent.setup>, from: 'selector' | '내 메뉴' = 'selector', { name } = stored) => {
      if (from === '내 메뉴') { await user.click(await screen.findByRole('link', { name: /포토 뷰.*home/ })); return; }
      await user.click(selector());
      await user.click(await screen.findByRole('button', row(name)));
    };
    const offered = async () => within(await screen.findByRole('dialog', { name: QUESTION })).getAllByRole('button').map(button => button.textContent).filter(text => text !== '닫기');
    const saveOver = async (user: ReturnType<typeof userEvent.setup>, store: FakeViewStore) => {
      await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
      await overwriteBy(user, 'menu')();
      await waitFor(() => expect(store.rows.get(stored.id)).toMatchObject({ version: stored.version + 1, panels: edited }));
    };

    it.each(['menu', 'dialog'] as const)('is not saved over, and the refusal says how to go on (%s)', async route => {
      const { user, store } = await renewed('패널 바꾸기');
      await overwriteBy(user, route)();
      if (route === 'menu') await waitFor(() => expect(toasts().join()).toMatch(REASON));
      else expect(await within(await screen.findByRole('dialog')).findByText(REASON)).toBeVisible();
      expect(store.rows.get(stored.id)).toEqual(stored);
    });

    it.each(['selector', '내 메뉴'] as const)('opens when its selected row is picked again, after the question, and is saved over from then on (%s)', async from => {
      const { user, store } = await renewed('패널 바꾸기');
      await overwriteBy(user, 'menu')();
      await waitFor(() => expect(toasts().join()).toMatch(REASON));
      await pickRow(user, from);
      expect(await offered()).toEqual(['취소', '버리고 이동', '새 뷰로 저장하고 이동']);
      await user.click(screen.getByRole('button', { name: '취소' }));
      expect(await shows('trend')).toBeInTheDocument();
      await pickRow(user, from);
      await user.click(await screen.findByRole('button', { name: '버리고 이동' }));
      await shows('first');
      expect(store.rows.get(stored.id)).toEqual(stored);
      await saveOver(user, store);
    });

    /** What the save dialog lets the user store besides a new menu view. */
    const choices = (dialog: ReturnType<typeof within>) => dialog.queryAllByRole('radio', { name: /현재 뷰 갱신|조건 세트/ }).map((radio: HTMLElement) => radio.id);
    const ALL_CHOICES = ['save-mode-update', 'save-unit-condition-set'];

    it('opens after the panels made since are saved as a new view from the question', async () => {
      const { user, store } = await renewed('패널 바꾸기');
      await pickRow(user);
      await user.click(await screen.findByRole('button', { name: '새 뷰로 저장하고 이동' }));
      const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
      expect(choices(dialog)).toEqual([]);
      await user.type(dialog.getByLabelText('뷰 이름'), '갱신 뒤 화면');
      await user.click(dialog.getByRole('button', { name: '저장' }));
      await shows('first');
      expect(selector()).toHaveAccessibleName(`저장된 뷰: ${stored.name}`);
      expect([...store.rows.values()].find(view => view.name === '갱신 뒤 화면')).toMatchObject({ panels: edited });
      expect(store.rows.get(stored.id)).toEqual(stored);
    });

    it('offers no update from the question while it was not taken again, and a condition set only where no panels are at stake', async () => {
      const { user } = await renewed('저장본과 같게 만들기');
      act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
      await pickRow(user);
      await user.click(await screen.findByRole('button', { name: '새 뷰로 저장하고 이동' }));
      expect(choices(within(await screen.findByRole('dialog', { name: '뷰 저장' })))).toEqual(['save-unit-condition-set']);
    });

    it('counts the panels at the press where no save could start when the question opened', async () => {
      const user = userEvent.setup();
      const store = createFakeViewStore([stored]);
      mount(store, `/?scopeId=MEM&${period}`, <><Taken /><GlobalContextBar /></>);
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
      const press = (name: string) => fireEvent.click(screen.getByRole('button', { name, hidden: true }));
      press('저장 막기');
      await pickRow(user);
      await screen.findByRole('dialog', { name: QUESTION });
      press('패널 바꾸기');
      press('저장 막기');
      await user.click(await screen.findByRole('button', { name: '새 뷰로 저장하고 이동' }));
      expect(choices(within(await screen.findByRole('dialog', { name: '뷰 저장' })))).toEqual([]);
    });

    /** The panels tell at once what holds them, as HW Time's do. */
    function Held() {
      const [value, setValue] = useState<typeof edited | null>(null);
      const [lifetime] = useState({});
      const live = useRef<{ heldBy: string | null; unsaved: UnsavedPanels | null }>({ heldBy: null, unsaved: null });
      useSavedViewPanels({
        value, lifetime, current: () => live.current,
        onOpen: (outcome, viewId) => { live.current = { heldBy: viewId ?? null, unsaved: null }; setValue(outcome as typeof edited | null); },
        onViewIdChange: (_id, saved) => { if (saved === null) live.current = { heldBy: null, unsaved: 'easy' }; },
      });
      return <p>패널: {value?.instances[0]?.id ?? '선언'}</p>;
    }
    /** A new default makes the screen read the list again. */
    const reread = async (user: ReturnType<typeof userEvent.setup>, { name } = stored) => {
      await user.click(selector());
      await user.click(await screen.findByRole('button', { name: `${name} 동작` }));
      await user.click(await screen.findByRole('menuitem', { name: '내 기본으로 지정' }));
    };
    /** `stored` is open and the list could not be read again, so a pick in «내 메뉴» waits for the retry. */
    async function waiting(panels: ReactNode, prepare: (user: ReturnType<typeof userEvent.setup>) => Promise<void>) {
      const user = userEvent.setup();
      const store = createFakeViewStore([stored, { ...other, myMenu: true } as typeof other]);
      store.caps.set(stored.id, { ...ALL, canEdit: false });
      mount(store, `/?scopeId=MEM&${period}`, <><AppSidebar onToggle={() => {}} />{panels}<GlobalContextBar /></>);
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await user.click(selector());
      await pick(user, stored.name);
      await shows('first');
      await prepare(user);
      const { list } = store;
      store.list = async () => { throw new Error('offline'); };
      await reread(user, stored);
      await screen.findByText('뷰 목록을 불러오지 못했습니다.');
      await user.keyboard('{Escape}');
      await user.click(await screen.findByRole('link', { name: /둘째 뷰.*home/ }));
      const retry = async () => {
        store.list = list;
        await user.click(selector());
        await user.click(await screen.findByRole('button', { name: '다시 시도' }));
        await screen.findByRole('dialog', { name: QUESTION });
      };
      return { user, store, retry };
    }

    it('a pick that waited for the list offers the condition set when the list tells that the view holds the panels', async () => {
      const { user, retry } = await waiting(<Taken />, async person => {
        // From here the list alone says what the view holds, no longer the answer of the pick.
        await reread(person, other);
        await waitFor(() => expect(screen.getByRole('button', row(other.name))).toHaveTextContent('내 기본'));
        await person.keyboard('{Escape}');
        await person.click(screen.getByRole('button', { name: '저장본과 같게 만들기' }));
        act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
      });
      await retry();
      await user.click(screen.getByRole('button', { name: '내 복사본으로 저장하고 이동' }));
      expect(choices(within(await screen.findByRole('dialog', { name: '뷰 저장' })))).toEqual(['save-unit-condition-set']);
    });

    it('a pick that waited for the list offers only a menu view when the list tells that the view of the panels is gone', async () => {
      const { user, store, retry } = await waiting(<Held />, async () => {});
      store.rows.delete(stored.id);
      await retry();
      await user.click(screen.getByRole('button', { name: '새 뷰로 저장하고 이동' }));
      const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
      expect(choices(dialog)).toEqual([]);
      await user.type(dialog.getByLabelText('뷰 이름'), '남긴 화면');
      await user.click(dialog.getByRole('button', { name: '저장' }));
      await waitFor(() => expect([...store.rows.values()].find(view => view.name === '남긴 화면')).toMatchObject({ kind: 'menu-view', panels: first }));
    });

    it('keeps every choice of the save menu, also after a save the question started was cancelled', async () => {
      const { user } = await renewed('패널 바꾸기');
      expect(choices(await openDialog(user))).toEqual(ALL_CHOICES);
      await user.click(screen.getByRole('button', { name: '취소' }));
      await pickRow(user);
      await user.click(await screen.findByRole('button', { name: '새 뷰로 저장하고 이동' }));
      await user.click(within(await screen.findByRole('dialog', { name: '뷰 저장' })).getByRole('button', { name: '취소' }));
      expect(choices(await openDialog(user))).toEqual(ALL_CHOICES);
    });

    it.each(['a condition set', 'no view'] as const)('a switch from %s with panels made on it stores them in a new menu view before the other view opens', async from => {
      const user = userEvent.setup();
      const set = viewOf({ id: 'set', name: '내 조건', kind: 'condition-set', context: L1.kind === 'menu-view' ? L1.context : {} } as never);
      const store = createFakeViewStore([stored, set]);
      mount(store, `/?scopeId=MEM&${period}`, <><Taken /><GlobalContextBar /></>);
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      if (from === 'a condition set') {
        await user.click(selector());
        await pick(user, set.name);
        await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${set.name}`));
      }
      await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
      await pickRow(user);
      await user.click(await screen.findByRole('button', { name: '새 뷰로 저장하고 이동' }));
      const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
      expect(choices(dialog)).toEqual([]);
      await user.type(dialog.getByLabelText('뷰 이름'), '만든 화면');
      await user.click(dialog.getByRole('button', { name: '저장' }));
      await shows('first');
      expect([...store.rows.values()].find(view => view.name === '만든 화면')).toMatchObject({ kind: 'menu-view', panels: edited });
      expect(store.rows.get(set.id)).toEqual(set);
    });

    describe('a switch whose new view is shared waits for the share step too (#4755)', () => {
      const set = viewOf({ id: 'set', name: '내 조건', kind: 'condition-set', context: L1.kind === 'menu-view' ? L1.context : {} } as never);
      const NAME = '만든 화면';
      const made = (store: FakeViewStore) => [...store.rows.values()].find(view => view.name === NAME);
      const sharePicker = () => within(screen.getByRole('dialog', { name: '공유 대상' }));
      const share = (user: ReturnType<typeof userEvent.setup>) => user.click(sharePicker().getByRole('button', { name: '공유 대상 저장' }));
      const cancel = (user: ReturnType<typeof userEvent.setup>) => user.click(sharePicker().getByRole('button', { name: '취소' }));
      /** Panels were made on the condition set, `stored` was picked, and the question is answered by a new view of this visibility. */
      async function asked(visibility: 'share' | 'private' = 'share') {
        const user = userEvent.setup();
        const store = createFakeViewStore([stored, set]);
        store.groups = GROUPS;
        mount(store, `/?scopeId=MEM&${period}`, <><Taken /><GlobalContextBar /></>);
        await waitFor(() => expect(platform.scope.status).toBe('valid'));
        await user.click(selector());
        await pick(user, set.name);
        await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${set.name}`));
        await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
        await pickRow(user);
        await user.click(await screen.findByRole('button', { name: '새 뷰로 저장하고 이동' }));
        const dialog = within(await screen.findByRole('dialog', { name: '뷰 저장' }));
        await user.type(dialog.getByLabelText('뷰 이름'), NAME);
        if (visibility === 'share') await user.click(dialog.getByRole('radio', { name: /공유 대상 지정/ }));
        await user.click(dialog.getByRole('button', { name: '저장' }));
        if (visibility === 'share') {
          await screen.findByRole('dialog', { name: '공유 대상' });
          await user.click(await sharePicker().findByRole('checkbox', { name: '야간조 (2명)' }));
        }
        return { user, store };
      }
      /** The step is closed, and everything a late switch could still do has run. */
      const closed = async () => {
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await act(async () => { await new Promise(done => setTimeout(done, 0)); });
      };
      const expectSwitched = async () => {
        await shows('first');
        await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${stored.name}`));
        await closed();
      };
      const expectStayed = async (current: string) => {
        await closed();
        expect(selector()).toHaveAccessibleName(`저장된 뷰: ${current}`);
        expect(screen.getByText('패널: trend')).toBeInTheDocument();
      };
      /** The question is over: panels made from here on are asked about again, and a new save opens. */
      const expectOver = async (user: ReturnType<typeof userEvent.setup>, make: '패널 바꾸기' | '저장본과 같게 만들기', next: { name: string } = stored) => {
        await user.click(screen.getByRole('button', { name: make }));
        await pickRow(user, 'selector', next as typeof stored);
        await user.click(within(await screen.findByRole('dialog', { name: QUESTION })).getByRole('button', { name: '취소' }));
        expect((await openDialog(user)).getByLabelText('뷰 이름')).toHaveValue('');
      };

      it.each(['private', 'share'] as const)('opens the picked view once the new one is stored with its visibility, and focus returns to one place (%s)', async visibility => {
        const { user, store } = await asked(visibility);
        if (visibility === 'share') {
          expect(selector()).toHaveAccessibleName(`저장된 뷰: ${set.name}`);
          await share(user);
        }
        await expectSwitched();
        expect(made(store)).toMatchObject({ kind: 'menu-view', panels: edited, visibility: visibility === 'share' ? { kind: 'groups', groupIds: ['g1'] } : { kind: 'private' } });
        expect(store.rows.get(stored.id)).toEqual(stored);
        expect(screen.getByRole('button', { name: '저장' })).toHaveFocus();
        await expectOver(user, '패널 바꾸기', set);
      });

      it.each(['나만', '공식 신청'] as const)('opens the picked view after «%s» is chosen in the share step', async mode => {
        const { user, store } = await asked();
        await user.click(sharePicker().getByRole('radio', { name: mode }));
        await share(user);
        await expectSwitched();
        expect(made(store)).toMatchObject({ panels: edited, approval: mode === '공식 신청' ? 'pending' : 'none' });
      });

      it('opens the picked view when a conflict finds the share already in place', async () => {
        const { user, store } = await asked();
        const { setVisibility } = store;
        store.setVisibility = async (...args) => { await setVisibility(...args); return { ok: false, reason: 'conflict' }; };
        await share(user);
        await expectSwitched();
        expect(made(store)).toMatchObject({ visibility: { kind: 'groups', groupIds: ['g1'] } });
      });

      it.each(['before saving', 'after a refused save'] as const)('stays when the share step is cancelled %s: nothing is stored', async when => {
        const { user, store } = await asked();
        if (when !== 'before saving') {
          store.failSave = true;
          await share(user);
          await sharePicker().findByRole('alert');
          store.failSave = false;
        }
        await cancel(user);
        await expectStayed(set.name);
        expect([...store.rows.keys()]).toEqual([stored.id, set.id]);
        await expectOver(user, '패널 바꾸기');
      });

      it('stays when the share is refused and the step cancelled: the new view is stored', async () => {
        const { user, store } = await asked();
        store.failShare = true;
        await share(user);
        await sharePicker().findByRole('alert');
        await cancel(user);
        await expectStayed(NAME);
        expect(made(store)).toMatchObject({ panels: edited, visibility: { kind: 'private' } });
        await expectOver(user, '저장본과 같게 만들기');
      });

      it('opens the picked view when the retry of a refused share succeeds', async () => {
        const { user, store } = await asked();
        store.failShare = true;
        await share(user);
        await sharePicker().findByRole('alert');
        expect(selector()).not.toHaveAccessibleName(`저장된 뷰: ${stored.name}`);
        store.failShare = false;
        await share(user);
        await expectSwitched();
        expect(store.calls.filter(call => call === 'save')).toHaveLength(1);
        expect(made(store)).toMatchObject({ visibility: { kind: 'groups', groupIds: ['g1'] } });
      });

      it('stays when panels were changed again while the share step was open', async () => {
        const { user, store } = await asked();
        fireEvent.click(screen.getByRole('button', { name: '저장본과 같게 만들기', hidden: true }));
        await share(user);
        await closed();
        expect(made(store)).toMatchObject({ panels: edited, visibility: { kind: 'groups', groupIds: ['g1'] } });
        expect(selector()).not.toHaveAccessibleName(`저장된 뷰: ${stored.name}`);
        expect(screen.getByText('패널: first')).toBeInTheDocument();
        await expectOver(user, '저장본과 같게 만들기');
      });

      describe('another tab stores the new view again before the share is done', () => {
        const theirs = { version: 1 as const, instances: [{ id: 'theirs', source: { kind: 'declared' as const, panel: 'theirs' }, inputs: [], outputs: [] }] };
        const reordered = { instances: edited.instances.map(instance => Object.fromEntries(Object.entries(instance).reverse())), version: 1 as const };
        const storeAgain = (store: FakeViewStore, change: object) => {
          const view = made(store);
          if (!view) throw new Error('the new view is not stored');
          store.rows.set(view.id, { ...view, ...change, version: view.version + 1 } as typeof view);
        };
        /** The first share is refused after the view was stored, the other tab stores it, and the retry is told of the conflict. */
        async function conflicted(change: object) {
          const { user, store } = await asked();
          store.failShare = true;
          await share(user);
          await sharePicker().findByRole('alert');
          store.failShare = false;
          storeAgain(store, change);
          await share(user);
          await waitFor(() => expect(sharePicker().getByRole('alert')).toHaveTextContent(CONFLICT));
          return { user, store };
        }
        const SHARED = { kind: 'groups', groupIds: ['g1'] };

        it('shares it and stays when it no longer holds the panels on screen', async () => {
          const { user, store } = await conflicted({ panels: theirs });
          await share(user);
          await expectStayed(NAME);
          expect(toasts()).toContain(`"${NAME}" 뷰를 저장하고 공유 대상을 정했습니다.`);
          expect(made(store)).toMatchObject({ panels: theirs, visibility: SHARED });
        });

        it('stays when the conflict finds the share in place on other panels', async () => {
          const { user, store } = await asked();
          const { setVisibility } = store;
          store.setVisibility = async (...args) => { await setVisibility(...args); storeAgain(store, { panels: theirs }); return { ok: false, reason: 'conflict' }; };
          await share(user);
          await expectStayed(NAME);
          expect(made(store)).toMatchObject({ panels: theirs, visibility: SHARED });
        });

        it.each([
          ['its conditions', { context: { roomNames: ['ETCH'] } }],
          ['the key order of its panels', { panels: reordered }],
        ])('opens the picked view when only %s changed', async (_name, change) => {
          const { user, store } = await conflicted(change);
          await share(user);
          await expectSwitched();
          expect(made(store)).toMatchObject({ ...change, panels: edited, visibility: SHARED });
        });

        /** The first share is refused for a reason other than a conflict, so no write has met the other tab's version yet; the person then keeps the view private. */
        async function keptPrivate(change?: object) {
          const { user, store } = await asked();
          store.failShare = true;
          await share(user);
          await sharePicker().findByRole('alert');
          if (change) storeAgain(store, change);
          await user.click(sharePicker().getByRole('radio', { name: '나만' }));
          return { user, store };
        }

        it('stays when «나만» ends the step and the view no longer holds the panels on screen', async () => {
          const { user, store } = await keptPrivate({ panels: theirs });
          await share(user);
          await expectStayed(NAME);
          expect(toasts()).toContain(`"${NAME}" 뷰를 저장했습니다.`);
          expect(made(store)).toMatchObject({ panels: theirs, visibility: { kind: 'private' } });
          expect(store.calls).toEqual(['save', 'setVisibility']);
        });

        it('opens the picked view when «나만» ends the step and no other tab stored the view', async () => {
          const { user, store } = await keptPrivate();
          await share(user);
          await expectSwitched();
          expect(made(store)).toMatchObject({ panels: edited, visibility: { kind: 'private' } });
          expect(store.calls).toEqual(['save', 'setVisibility']);
        });

        it.each([
          ['fails', (store: FakeViewStore, _id: string, broken: boolean) => { store.failGet = broken; }, '잠시 뒤 다시 시도하세요.'],
          ['is denied', (store: FakeViewStore, id: string, broken: boolean) => { if (broken) store.denied.add(id); else store.denied.delete(id); }, '저장할 권한이 없습니다'],
        ] as const)('keeps the step open when the read for «나만» %s, and a retry that can read ends it', async (_name, breakRead, text) => {
          const { user, store } = await keptPrivate();
          const { id } = made(store) ?? { id: '' };
          breakRead(store, id, true);
          await share(user);
          await waitFor(() => expect(sharePicker().getByRole('alert')).toHaveTextContent(text));
          expect(sharePicker().getByRole('radio', { name: '나만' })).toBeChecked();
          expect(toasts()).not.toContain(`"${NAME}" 뷰를 저장했습니다.`);
          breakRead(store, id, false);
          await share(user);
          await expectSwitched();
          expect(store.calls).toEqual(['save', 'setVisibility']);
        });

        it('reads nothing again when «나만» stores the view itself', async () => {
          const { user, store } = await asked();
          await user.click(sharePicker().getByRole('radio', { name: '나만' }));
          const { get } = store;
          const read: string[] = [];
          store.get = async id => { read.push(id); return get(id); };
          await share(user);
          await expectSwitched();
          // The switch itself reads the picked view.
          expect(read).not.toContain(made(store)?.id);
        });
      });

      describe('«나만» after a share whose answer was lost (#4799)', () => {
        const ASK = '«나만»으로 바꿀까요?';
        const GROUP_FACT = `"${NAME}" 뷰는 지금 그룹(야간조)과 공유 중입니다.`;
        const DONE = `"${NAME}" 뷰는 이제 나만 볼 수 있습니다.`;
        const SAVED = `"${NAME}" 뷰를 저장했습니다.`;
        const SHARED = { kind: 'groups', groupIds: ['g1'] };
        const change = (store: FakeViewStore, next: object) => {
          const view = made(store);
          if (!view) throw new Error('the new view is not stored');
          store.rows.set(view.id, { ...view, ...next, version: view.version + 1 } as typeof view);
        };
        /** The first share is applied (as `applied`, when given), its answer is lost and the store cannot be read then, so the step stays (#4803); the person picks «나만». */
        async function lost(applied?: object, before?: (user: ReturnType<typeof userEvent.setup>) => Promise<void>) {
          const { user, store } = await asked();
          await before?.(user);
          const { setVisibility } = store;
          store.setVisibility = async (...args) => {
            store.setVisibility = setVisibility;
            // The list that the save asked for is read before the share, so it holds «나만».
            await new Promise(done => setTimeout(done, 20));
            await setVisibility(...args);
            if (applied) change(store, applied);
            store.failGet = true;
            return { ok: false, reason: 'unavailable' };
          };
          await share(user);
          await sharePicker().findByRole('alert');
          store.failGet = false;
          await user.click(sharePicker().getByRole('radio', { name: '나만' }));
          store.calls.length = 0;
          return { user, store };
        }
        const question = async () => within(await screen.findByRole('alertdialog', { name: ASK }));
        const answer = async (user: ReturnType<typeof userEvent.setup>, name: '«나만»으로 바꾸기' | '취소') => user.click((await question()).getByRole('button', { name }));
        const said = () => sharePicker().getByRole('alert').textContent;
        const listed = async (user: ReturnType<typeof userEvent.setup>) => {
          await user.click(selector());
          return screen.findByRole('button', row(NAME));
        };

        it('names the group and writes only after the person agrees; the list shows the result', async () => {
          const { user, store } = await lost();
          await share(user);
          expect((await question()).getByText(GROUP_FACT)).toBeVisible();
          expect(store.calls).toEqual([]);
          expect(made(store)).toMatchObject({ visibility: SHARED });
          expect(toasts()).not.toContain(SAVED);
          await answer(user, '«나만»으로 바꾸기');
          await expectSwitched();
          expect(store.calls).toEqual(['setVisibility']);
          expect(made(store)).toMatchObject({ panels: edited, visibility: { kind: 'private' } });
          expect(toasts()).toContain(DONE);
          expect(toasts()).not.toContain(SAVED);
          expect(await listed(user)).toHaveTextContent('나만');
        });

        it('leaves the sharing as it is on Cancel: the picker says it, the list shows it, and closing stays on the screen', async () => {
          const { user, store } = await lost();
          // The failed read has already refreshed the list with the group. Only the look of «나만» can show this one.
          change(store, { visibility: { kind: 'people', userIds: ['u7'] } });
          const fact = `"${NAME}" 뷰는 지금 1명과 공유 중입니다.`;
          const read = gateOf();
          store.getHold.set(made(store)?.id ?? '', read.promise);
          await share(user);
          // The pressed button is off while the view is read: the picker holds the focus for it (#4968).
          await waitFor(() => expect(screen.getByRole('dialog', { name: '공유 대상' })).toHaveFocus());
          read.release();
          expect((await question()).getByText(fact)).toBeVisible();
          await answer(user, '취소');
          await waitFor(() => expect(said()).toBe(`아직 바꾸지 않았습니다. ${fact}`));
          await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
          expect(screen.getByRole('dialog', { name: '공유 대상' })).toContainElement(document.activeElement as HTMLElement);
          expect(sharePicker().getByRole('radio', { name: '나만' })).toBeChecked();
          await cancel(user);
          await expectStayed(NAME);
          expect(store.calls).toEqual([]);
          expect(made(store)).toMatchObject({ visibility: { kind: 'people', userIds: ['u7'] } });
          expect(toasts()).not.toContain(SAVED);
          const shown = await listed(user);
          expect(shown).toHaveTextContent('1명');
          expect(shown).not.toHaveTextContent('야간조');
          expect(shown).not.toHaveTextContent('나만');
        });

        const REQUESTED = `"${NAME}" 뷰는 지금 공식 등록 승인을 기다리고 있습니다. «나만»으로 바꾸면 공식 등록 신청이 취소됩니다.`;
        it.each([
          ['people', { visibility: { kind: 'people', userIds: ['u7', 'u8'] } }, `"${NAME}" 뷰는 지금 2명과 공유 중입니다.`, ['setVisibility']],
          ['a group the list does not know', { visibility: { kind: 'groups', groupIds: ['g1', 'g9'] } }, `"${NAME}" 뷰는 지금 그룹 2개와 공유 중입니다.`, ['setVisibility']],
          ['an official request', { visibility: { kind: 'private' }, approval: 'pending' }, REQUESTED, ['withdraw']],
          ['a group and an official request', { approval: 'pending' }, `${GROUP_FACT} ${REQUESTED}`, ['withdraw', 'setVisibility']],
        ] as const)('names %s and takes all of it back', async (_name, applied, text, calls) => {
          const { user, store } = await lost(applied);
          await share(user);
          expect((await question()).getByText(text)).toBeVisible();
          expect(store.calls).toEqual([]);
          await answer(user, '«나만»으로 바꾸기');
          await expectSwitched();
          expect(store.calls).toEqual(calls);
          expect(made(store)).toMatchObject({ visibility: { kind: 'private' }, approval: 'none' });
          expect(toasts()).toContain(DONE);
        });

        it('asks nothing and writes nothing over an approved view: the picker says why', async () => {
          const { user, store } = await lost({ visibility: { kind: 'official' }, approval: 'approved' });
          await share(user);
          await waitFor(() => expect(sharePicker().getByRole('alert')).toHaveTextContent('공식 뷰로 등록되어 있어 여기서 «나만»으로 바꿀 수 없습니다'));
          expect(screen.queryByRole('alertdialog')).toBeNull();
          await cancel(user);
          await expectStayed(NAME);
          expect(store.calls).toEqual([]);
          expect(toasts()).not.toContain(SAVED);
        });

        it('refuses the answer when another tab changed the sharing behind the question, and asks again about the new state', async () => {
          const { user, store } = await lost();
          await share(user);
          await question();
          change(store, { visibility: { kind: 'people', userIds: ['u7'] } });
          await answer(user, '«나만»으로 바꾸기');
          await waitFor(() => expect(sharePicker().getByRole('alert')).toHaveTextContent(CONFLICT));
          expect(made(store)).toMatchObject({ visibility: { kind: 'people', userIds: ['u7'] } });
          await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
          await share(user);
          expect((await question()).getByText(`"${NAME}" 뷰는 지금 1명과 공유 중입니다.`)).toBeVisible();
          await answer(user, '«나만»으로 바꾸기');
          await expectSwitched();
          expect(made(store)).toMatchObject({ visibility: { kind: 'private' } });
        });

        it('keeps the sharing when the withdrawal went through and the sharing could not be changed', async () => {
          const { user, store } = await lost({ approval: 'pending' });
          const { setVisibility } = store;
          store.setVisibility = async () => { store.setVisibility = setVisibility; return { ok: false, reason: 'unavailable' }; };
          await share(user);
          await answer(user, '«나만»으로 바꾸기');
          await waitFor(() => expect(sharePicker().getByRole('alert')).toHaveTextContent('«나만»으로 바꾸지 못했습니다'));
          expect(toasts()).not.toContain(DONE);
          await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
          await share(user);
          expect((await question()).getByText(GROUP_FACT)).toBeVisible();
          await answer(user, '«나만»으로 바꾸기');
          await expectSwitched();
          expect(made(store)).toMatchObject({ visibility: { kind: 'private' }, approval: 'none' });
        });

        describe('what is said after a write comes from the store', () => {
          const NOT_SAVED = '잠시 뒤 다시 시도하세요.';
          const CHANGED = '다른 곳에서 먼저 바뀌었습니다. 바뀐 저장본을 불러왔습니다. 내용을 확인하고 다시 저장하세요.';
          const FAILED = '«나만»으로 바꾸지 못했습니다.';
          const PERSON_FACT = `"${NAME}" 뷰는 지금 1명과 공유 중입니다.`;
          const REQUEST_FACT = `"${NAME}" 뷰는 지금 공식 등록 승인을 기다리고 있습니다.`;
          const WITHDRAWN = '공식 등록 신청은 취소했습니다.';
          const GONE = `"${NAME}" 뷰가 더 이상 없습니다. 다른 곳에서 삭제했을 수 있습니다.`;
          const UNREAD = `"${NAME}" 뷰를 지금 누가 볼 수 있는지 확인하지 못했습니다.`;
          const PRIVATE = { visibility: { kind: 'private' }, approval: 'none' };
          const PERSON = { visibility: { kind: 'people', userIds: ['u7'] } };
          type Write = 'withdraw' | 'setVisibility';
          const remove = (store: FakeViewStore) => { store.rows.delete(made(store)?.id ?? ''); };
          /** The next `write` meets `fault`; the ones after it are answered as usual. */
          const onNext = (store: FakeViewStore, write: Write, fault: (send: () => Promise<unknown>) => Promise<unknown>) => {
            const real = store[write] as (...args: unknown[]) => Promise<unknown>;
            Object.assign(store, { [write]: async (...args: unknown[]) => { Object.assign(store, { [write]: real }); return fault(() => real(...args)); } });
          };
          const refusal = { ok: false, reason: 'unavailable' };
          const faults = {
            'was applied but its answer was lost': async (_store: FakeViewStore, send: () => Promise<unknown>) => { await send(); return refusal; },
            'was refused and changed nothing': async (store: FakeViewStore, send: () => Promise<unknown>) => { store.failShare = true; const result = await send(); store.failShare = false; return result; },
            'met a view that another tab shares otherwise': async (store: FakeViewStore, send: () => Promise<unknown>) => { change(store, PERSON); return send(); },
            'met a view that another tab made private': async (store: FakeViewStore, send: () => Promise<unknown>) => { change(store, PRIVATE); return send(); },
            'met a view that was deleted': async (store: FakeViewStore, send: () => Promise<unknown>) => { remove(store); return send(); },
          };
          type Fault = keyof typeof faults;
          const APPLIED = 'was applied but its answer was lost';
          const REFUSED = 'was refused and changed nothing';
          const SHARED_ELSE = 'met a view that another tab shares otherwise';
          const MADE_PRIVATE = 'met a view that another tab made private';
          const DELETED = 'met a view that was deleted';
          const pending = { approval: 'pending' };
          const both = ['withdraw', 'setVisibility'];

          /** `text` is what the picker says and `row` what the list then shows; without them the step ended with the view private. */
          it.each<[string, object | undefined, Write, Fault, string[], { text: string; stored: object | null; row?: string }?]>([
            ['the change', undefined, 'setVisibility', APPLIED, ['setVisibility']],
            ['the change', undefined, 'setVisibility', REFUSED, ['setVisibility'], { text: `${FAILED} ${NOT_SAVED} ${GROUP_FACT}`, stored: { visibility: SHARED }, row: '야간조' }],
            ['the change', undefined, 'setVisibility', SHARED_ELSE, ['setVisibility'], { text: `${FAILED} ${CHANGED} ${PERSON_FACT}`, stored: PERSON, row: '1명' }],
            ['the change', undefined, 'setVisibility', MADE_PRIVATE, ['setVisibility']],
            ['the change', undefined, 'setVisibility', DELETED, ['setVisibility'], { text: GONE, stored: null }],
            ['the withdrawal', pending, 'withdraw', APPLIED, ['withdraw'], { text: `${FAILED} ${NOT_SAVED} ${GROUP_FACT}`, stored: { visibility: SHARED, approval: 'none' }, row: '야간조' }],
            ['the withdrawal', pending, 'withdraw', REFUSED, ['withdraw'], { text: `${FAILED} ${NOT_SAVED} ${GROUP_FACT} ${REQUEST_FACT}`, stored: { visibility: SHARED, approval: 'pending' }, row: '야간조' }],
            ['the withdrawal', pending, 'withdraw', SHARED_ELSE, ['withdraw'], { text: `${FAILED} ${CHANGED} ${PERSON_FACT} ${REQUEST_FACT}`, stored: { ...PERSON, approval: 'pending' }, row: '1명' }],
            ['the withdrawal', pending, 'withdraw', MADE_PRIVATE, ['withdraw']],
            ['the withdrawal', pending, 'withdraw', DELETED, ['withdraw'], { text: GONE, stored: null }],
            ['the withdrawal alone', { visibility: { kind: 'private' }, approval: 'pending' }, 'withdraw', APPLIED, ['withdraw']],
            ['the change after the withdrawal', pending, 'setVisibility', APPLIED, both],
            ['the change after the withdrawal', pending, 'setVisibility', REFUSED, both, { text: `${WITHDRAWN} ${FAILED} ${NOT_SAVED} ${GROUP_FACT}`, stored: { visibility: SHARED, approval: 'none' }, row: '야간조' }],
            ['the change after the withdrawal', pending, 'setVisibility', SHARED_ELSE, both, { text: `${WITHDRAWN} ${FAILED} ${CHANGED} ${PERSON_FACT}`, stored: { ...PERSON, approval: 'none' }, row: '1명' }],
            ['the change after the withdrawal', pending, 'setVisibility', MADE_PRIVATE, both],
            ['the change after the withdrawal', pending, 'setVisibility', DELETED, both, { text: `${WITHDRAWN} ${GONE}`, stored: null }],
          ])('%s (%o, %s) %s', async (_name, applied, write, fault, calls, open) => {
            const answers: unknown[] = [];
            switchSave.heard = heard => answers.push(heard);
            // The failed read before has already refreshed the list, so it holds two people. Only a later read can show who sees the view from here on.
            const { user, store } = await lost({ ...applied, visibility: { kind: 'people', userIds: ['u7', 'u8'] } });
            change(store, { visibility: SHARED, ...applied });
            onNext(store, write, send => faults[fault](store, send));
            await share(user);
            await answer(user, '«나만»으로 바꾸기');
            if (!open) {
              await expectSwitched();
              expect(toasts()).toContain(DONE);
              expect(made(store)).toMatchObject({ ...PRIVATE, panels: edited });
              expect(await listed(user)).toHaveTextContent('나만');
            } else {
              await waitFor(() => expect(said()).toBe(open.text));
              await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
              expect(answers).toEqual([]);
              expect(toasts()).not.toContain(DONE);
              await cancel(user);
              await closed();
              expect(screen.getByText('패널: trend')).toBeInTheDocument();
              if (open.stored) expect(made(store)).toMatchObject(open.stored);
              else expect(made(store)).toBeUndefined();
              if (open.row) expect(await listed(user)).toHaveTextContent(open.row);
              else {
                await user.click(selector());
                await screen.findByRole('button', row(stored.name));
                await waitFor(() => expect(screen.queryByRole('button', row(NAME))).toBeNull());
              }
            }
            expect(toasts()).not.toContain(SAVED);
            expect(store.calls).toEqual(calls);
            expect(answers).toEqual([!open]);
          });

          it('says that a view deleted before the question does not exist any more: no question, no write, and the list drops it', async () => {
            const { user, store } = await lost();
            remove(store);
            await share(user);
            await waitFor(() => expect(said()).toBe(GONE));
            expect(screen.queryByRole('alertdialog')).toBeNull();
            expect(store.calls).toEqual([]);
            expect(toasts()).not.toContain(SAVED);
            await cancel(user);
            await closed();
            expect(selector()).not.toHaveAccessibleName(`저장된 뷰: ${stored.name}`);
            await user.click(selector());
            await screen.findByRole('button', row(stored.name));
            await waitFor(() => expect(screen.queryByRole('button', row(NAME))).toBeNull());
          });

          it.each([
            ['fails', undefined, 'setVisibility', (store: FakeViewStore) => { store.failGet = true; }, `${UNREAD} ${NOT_SAVED}`],
            ['is denied', undefined, 'setVisibility', (store: FakeViewStore) => { store.denied.add(made(store)?.id ?? ''); }, `${UNREAD} 저장할 권한이 없습니다. 입력은 그대로입니다.`],
            ['fails after the withdrawal', pending, 'setVisibility', (store: FakeViewStore) => { store.failGet = true; }, `${WITHDRAWN} ${UNREAD} ${NOT_SAVED}`],
          ] as const)('says only that the sharing could not be checked when the read after a lost answer %s', async (_name, applied, write, breakRead, text) => {
            const { user, store } = await lost(applied);
            onNext(store, write, async send => { await send(); breakRead(store); return refusal; });
            await share(user);
            await answer(user, '«나만»으로 바꾸기');
            await waitFor(() => expect(said()).toBe(text));
            expect(toasts()).not.toContain(DONE);
            expect(made(store)).toMatchObject(PRIVATE);
          });

          it('says that the view became official behind the question, and asks no more', async () => {
            const { user, store } = await lost(pending);
            onNext(store, 'withdraw', send => { change(store, { visibility: { kind: 'official' }, approval: 'approved' }); return send(); });
            await share(user);
            await answer(user, '«나만»으로 바꾸기');
            await waitFor(() => expect(said()).toBe(`"${NAME}" 뷰는 공식 뷰로 등록되어 있어 여기서 «나만»으로 바꿀 수 없습니다.`));
            expect(store.calls).toEqual(['withdraw']);
          });

          it('ends without the switch when the tab that made the view private also stored other panels', async () => {
            const theirs = { version: 1, instances: [{ id: 'theirs', source: { kind: 'declared', panel: 'theirs' }, inputs: [], outputs: [] }] };
            const { user, store } = await lost();
            onNext(store, 'setVisibility', send => { change(store, { ...PRIVATE, panels: theirs }); return send(); });
            await share(user);
            await answer(user, '«나만»으로 바꾸기');
            await expectStayed(NAME);
            expect(toasts()).toContain(DONE);
            expect(made(store)).toMatchObject({ ...PRIVATE, panels: theirs });
          });
        });

        type User = ReturnType<typeof userEvent.setup>;
        const openSecond = async (user: User) => {
          const dialog = await openDialog(user);
          await user.type(dialog.getByLabelText('뷰 이름'), '둘째 화면');
          await user.click(dialog.getByRole('radio', { name: /공유 대상 지정/ }));
          await user.click(dialog.getByRole('button', { name: '저장' }));
          await screen.findByRole('dialog', { name: '공유 대상' });
        };
        const renameGroup = async (user: User, from: string, to: string) => {
          // The groups are read when the picker opens.
          await user.click(await sharePicker().findByRole('button', { name: `${from} 편집` }));
          const editor = within(await screen.findByRole('dialog', { name: '그룹 편집' }));
          await user.clear(editor.getByLabelText('그룹 이름'));
          await user.type(editor.getByLabelText('그룹 이름'), to);
          await user.click(editor.getByRole('button', { name: '변경 저장' }));
          await sharePicker().findByRole('checkbox', { name: new RegExp(`^${to}`) });
        };
        /** Shares the second view, whose answer is lost while the store cannot be read, and asks for «나만». */
        const expectAskedFor = async (user: User, store: FakeViewStore, group: string) => {
          await share(user);
          await sharePicker().findByRole('alert');
          store.failGet = false;
          await user.click(sharePicker().getByRole('radio', { name: '나만' }));
          await share(user);
          expect((await question()).getByText(`"둘째 화면" 뷰는 지금 그룹(${group})과 공유 중입니다.`)).toBeVisible();
        };

        it('names a group as the picker does after it was renamed there', async () => {
          const { user } = await lost(undefined, async user => {
            await user.click(await sharePicker().findByRole('button', { name: '야간조 편집' }));
            const editor = within(await screen.findByRole('dialog', { name: '그룹 편집' }));
            await user.clear(editor.getByLabelText('그룹 이름'));
            await user.type(editor.getByLabelText('그룹 이름'), '심야조');
            await user.click(editor.getByRole('button', { name: '변경 저장' }));
            await sharePicker().findByRole('checkbox', { name: '심야조 (1명)' });
          });
          await share(user);
          expect((await question()).getByText(`"${NAME}" 뷰는 지금 그룹(심야조)과 공유 중입니다.`)).toBeVisible();
        });

        it.each(['without the group', 'with its first name'] as const)('names a group made and renamed in the picker when an older list %s answers after it', async snapshot => {
          const { user, store } = await asked();
          await cancel(user);
          await closed();
          const { listGroups, setVisibility } = store;
          const [groupMade, older] = [gateOf(), gateOf()];
          store.listGroups = async (...args) => {
            store.listGroups = listGroups;
            if (snapshot === 'with its first name') await groupMade.promise;
            const read = structuredClone(await listGroups(...args));
            await older.promise;
            return read;
          };
          store.setVisibility = async (...args) => { store.setVisibility = setVisibility; await setVisibility(...args); store.failGet = true; return { ok: false, reason: 'unavailable' }; };
          await openSecond(user);
          await user.click(sharePicker().getByRole('button', { name: '새 그룹 만들기' }));
          const editor = within(await screen.findByRole('dialog', { name: '새 그룹 만들기' }));
          await user.type(editor.getByLabelText('그룹 이름'), '새 교대');
          await user.click(editor.getByRole('button', { name: '그룹 만들기' }));
          await sharePicker().findByRole('checkbox', { name: /^새 교대/ });
          await act(async () => { groupMade.release(); });
          await renameGroup(user, '새 교대', '심야 교대');
          await act(async () => { older.release(); });
          await expectAskedFor(user, store, '심야 교대');
        });

        it('keeps the names of this picker when a group write of an earlier one answers late', async () => {
          const { user, store } = await asked();
          const { createGroup, setVisibility } = store;
          const late = gateOf();
          store.createGroup = async (...args) => { store.createGroup = createGroup; const made = await createGroup(...args); await late.promise; return made; };
          await user.click(sharePicker().getByRole('button', { name: '새 그룹 만들기' }));
          const editor = within(await screen.findByRole('dialog', { name: '새 그룹 만들기' }));
          await user.type(editor.getByLabelText('그룹 이름'), '새 교대');
          await user.click(editor.getByRole('button', { name: '그룹 만들기' }));
          await user.click(editor.getByRole('button', { name: '취소' }));
          await cancel(user);
          await closed();
          store.setVisibility = async (...args) => { store.setVisibility = setVisibility; await setVisibility(...args); store.failGet = true; return { ok: false, reason: 'unavailable' }; };
          await openSecond(user);
          await renameGroup(user, '야간조', '심야조');
          await user.click(sharePicker().getByRole('checkbox', { name: /^심야조/ }));
          await act(async () => { late.release(); });
          await expectAskedFor(user, store, '심야조');
        });

        it.each([
          ['fails', (store: FakeViewStore) => { store.failGet = true; }],
          ['is denied', (store: FakeViewStore) => { store.denied.add(made(store)?.id ?? ''); }],
        ] as const)('says that the sharing could not be checked when the read %s', async (_name, breakRead) => {
          const { user, store } = await lost();
          breakRead(store);
          await share(user);
          await waitFor(() => expect(sharePicker().getByRole('alert')).toHaveTextContent('지금 누가 볼 수 있는지 확인하지 못했습니다'));
          expect(sharePicker().getByRole('alert')).not.toHaveTextContent('저장했지만');
          expect(screen.queryByRole('alertdialog')).toBeNull();
          expect(toasts()).not.toContain(SAVED);
          expect(store.calls).toEqual([]);
        });

        it('asks nothing when the stored view is private: one read ends the step', async () => {
          const { user, store } = await lost({ visibility: { kind: 'private' } });
          const { id } = made(store) ?? { id: '' };
          const get = vi.spyOn(store, 'get');
          await share(user);
          await expectSwitched();
          expect(get.mock.calls.filter(([read]) => read === id)).toHaveLength(1);
          expect(store.calls).toEqual([]);
          expect(toasts()).toContain(SAVED);
        });

        it('writes nothing when the menu is left with the question open, and the waiting switch never happens', async () => {
          const answers: unknown[] = [];
          switchSave.heard = heard => answers.push(heard);
          const { user, store } = await lost();
          await share(user);
          await question();
          await act(async () => { platform.navigate(`/live?scopeId=MEM&${period}`); });
          expect(platform.route?.menu.id).toBe('live');
          await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
          await closed();
          expect(store.calls).toEqual([]);
          expect(made(store)).toMatchObject({ visibility: SHARED });
          expect(answers).toEqual([false]);
        });
      });

      it('never switches once the menu was left with the share step open', async () => {
        const answers: unknown[] = [];
        switchSave.heard = answer => answers.push(answer);
        const { store } = await asked();
        expect(answers).toEqual([]);
        const get = vi.spyOn(store, 'get');
        await act(async () => { platform.navigate(`/live?scopeId=MEM&${period}`); });
        expect(platform.route?.menu.id).toBe('live');
        await closed();
        expect(get).not.toHaveBeenCalled();
        expect(store.calls).toEqual([]);
        expect(platform.route?.menu.id).toBe('live');
        // Not only no switch: the save that the question waits for has ended.
        expect(answers).toEqual([false]);
      });
    });

    it.each([['the same row', stored], ['another row', other]] as const)('offers no save that would be refused, and none where a copy is not allowed (%s)', async (_name, target) => {
      const { user } = await renewed('패널 바꾸기', false);
      await pickRow(user, 'selector', target);
      expect(await offered()).toEqual(['취소', '버리고 이동']);
    });

    it('opens without a question when the panels made since equal the stored ones', async () => {
      const { user, store } = await renewed('저장본과 같게 만들기');
      expect(screen.queryByText('수정됨')).toBeNull();
      await pickRow(user);
      expect(screen.queryByRole('dialog', { name: QUESTION })).toBeNull();
      await saveOver(user, store);
    });

    it.each(['selector', '내 메뉴'] as const)('does nothing once the view is open again: its row is the current one (%s)', async from => {
      const { user, store } = await renewed('저장본과 같게 만들기');
      await pickRow(user);
      await waitFor(() => expect(screen.queryByRole('button', row(stored.name))).toBeNull());
      await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
      const get = vi.spyOn(store, 'get');
      await pickRow(user, from);
      await act(async () => {});
      expect(screen.queryByRole('dialog', { name: QUESTION })).toBeNull();
      expect(get).not.toHaveBeenCalled();
      expect(await shows('trend')).toBeInTheDocument();
    });
  });

  it.each(['menu', 'dialog'] as const)('an overwrite after a conflict waits while the list is read and then asks with the newer version losses (%s, #4725, #4745)', async route => {
    const user = userEvent.setup();
    const mine = viewOf({ ...L1, panels: null, savedScopeId: 'MEM' } as never) as typeof L1;
    const store = createFakeViewStore([mine]);
    const update = vi.spyOn(store, 'update');
    mount(store, `/?scopeId=FDRY&${period}`, <><Panels /><GlobalContextBar /></>);
    await user.click(await screen.findByRole('button', { name: /^저장된 뷰:/ }));
    await pick(user, L1.name);
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    const press = overwriteBy(user, route);
    const question = () => screen.findByRole('alertdialog', { name: '다른 Scope에서 저장한 뷰입니다' });
    const answered = async (times: number) => {
      await waitFor(() => expect(update).toHaveBeenCalledTimes(times));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    };
    const theirs = { ...mine, version: mine.version + 1, context: { ...mine.context, lineNames: ['L1'] } } as typeof L1;
    store.rows.set(L1.id, theirs);
    const read = holdLists(store);

    await press();
    await user.click(within(await question()).getByRole('button', { name: '현재 Scope로 덮어쓰기' }));
    await answered(1);
    // Second press while list is being read waits for the read, sends nothing, and then asks once with v2's losses.
    await press();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(update).toHaveBeenCalledTimes(1);
    await read();
    const named = await question();
    expect(named).toHaveTextContent('저장해 둔 공정, Line 값이 지워지고');
    await user.click(within(named).getByRole('button', { name: '현재 Scope로 덮어쓰기' }));
    await waitFor(() => expect(store.rows.get(L1.id)).toMatchObject({ version: theirs.version + 1, savedScopeId: 'FDRY', context: { roomNames: ['ETCH'] } }));
    expect(store.rows.get(L1.id)).not.toHaveProperty('context.lineNames');
    expect(update.mock.calls.map(([, , { expectedVersion }]) => expectedVersion)).toEqual([mine.version, theirs.version]);
  });

  it.each(['menu', 'dialog'] as const)('with nothing to ask, a save pressed while the list is read after a conflict waits and then asks before overwriting (%s, #4725, #4745)', async route => {
    const OVERWRITE_CONFLICT = /이 화면을 연 뒤 저장본이 바뀌어 저장하지 않았습니다/;
    const { user, store } = await open(L1);
    await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
    const theirs = { ...L1, version: L1.version + 1, context: { ...L1.context, roomNames: ['ETCH'] } } as typeof L1;
    store.rows.set(L1.id, theirs);
    const { update } = store;
    const sent: number[] = [];
    vi.spyOn(store, 'update').mockImplementation(async (...args) => { sent.push(args[2].expectedVersion); return update(...args); });
    const read = holdLists(store);
    const press = overwriteBy(user, route);
    await press();
    if (route === 'menu') await waitFor(() => expect(toasts().filter(text => OVERWRITE_CONFLICT.test(text ?? ''))).toHaveLength(1));
    else expect(await within(screen.getByRole('dialog')).findByText(OVERWRITE_CONFLICT)).toBeVisible();
    await press();
    expect(sent).toEqual([L1.version]);
    await read();
    const ask = await screen.findByRole('alertdialog', { name: '저장본이 바뀌었습니다' });
    expect(store.rows.get(L1.id)).toEqual(theirs);
    await user.click(within(ask).getByRole('button', { name: '덮어쓰기' }));
    await waitFor(() => expect(store.rows.get(L1.id)).toMatchObject({ version: theirs.version + 1, panels: edited }));
    expect(sent).toEqual([L1.version, theirs.version]);
  });

  it('a conflict that answers after its dialog was closed asks on the next save before writing over the newer version (#4725, #4745)', async () => {
    const { user, store } = await open(L1);
    await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
    const dialog = await openDialog(user);
    await user.click(dialog.getByRole('radio', { name: /현재 뷰 갱신/ }));
    const theirs = { ...L1, version: L1.version + 1, context: { ...L1.context, roomNames: ['ETCH'] } } as typeof L1;
    store.rows.set(L1.id, theirs);
    const answer = gateOf();
    const { update } = store;
    vi.spyOn(store, 'update').mockImplementationOnce(async (...args) => { await answer.promise; return update(...args); });
    await user.click(dialog.getByRole('button', { name: '저장' }));
    await user.click(dialog.getByRole('button', { name: '취소' }));
    await user.click(await screen.findByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(async () => { answer.release(); });
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    const ask = await screen.findByRole('alertdialog', { name: '저장본이 바뀌었습니다' });
    expect(store.rows.get(L1.id)).toEqual(theirs);
    await user.click(within(ask).getByRole('button', { name: '덮어쓰기' }));
    await waitFor(() => expect(store.rows.get(L1.id)).toMatchObject({ version: theirs.version + 1, panels: edited }));
  });

  it('starts no save while the page that holds the panels is away: no dialog, no write, the existing failure text', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([L1]);
    function Page() {
      const [shown, setShown] = useState(true);
      return <>{shown && <Panels />}<button type="button" onClick={() => setShown(false)}>본문 내리기</button></>;
    }
    mount(store, `/?scopeId=MEM&${period}`, <><Page /><GlobalContextBar /></>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(selector());
    await pick(user, L1.name);
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(screen.getByRole('button', { name: '본문 내리기' }));
    for (const action of ['현재 뷰에 저장', '새 뷰로 저장']) {
      await user.click(screen.getByRole('button', { name: '저장' }));
      await user.click(await screen.findByRole('menuitem', { name: action }));
      await waitFor(() => expect(toasts()).toContain('지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.'));
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    expect(store.calls).toEqual([]);
  });

  it('a switch question with unsaved panels kept in tab memory reports the reason while the body is away and saves once the body returns', async () => {
    const user = userEvent.setup();
    const C = viewOf({ ...L1, id: 'l3', name: '셋째 뷰' } as never);
    const store = createFakeViewStore([L1, C]);
    const lifetime = {};
    const listeners = new Set<() => void>();
    let scopeGate: ReturnType<typeof gateOf> | null = null;
    let snap = session;
    const adapter = testAdapter({
      session: () => snap,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      validateScope: async () => {
        if (scopeGate) await scopeGate.promise;
        return { status: 'valid', grantedRooms: ['R1'] };
      },
    });
    function Body() {
      const tabWork = useTabWork<MenuViewPanels>();
      const [made, setMade] = useState(true);
      useSavedViewPanels({
        value: edited, lifetime, unsaved: made ? 'easy' : null, onOpen: () => {},
        onViewIdChange: (_id, saved) => { if (saved) setMade(false); },
      });
      useLayoutEffect(() => {
        tabWork?.keep(edited, made, undefined, { graph: edited, lifetime, heldBy: null, made: made ? 'easy' : null });
      }, [tabWork, made]);
      return null;
    }
    function Screen() {
      const { scope } = useHostPlatform();
      return <>{scope.status === 'valid' && <Body />}<GlobalContextBar /></>;
    }
    window.history.replaceState(null, '', `/?scopeId=MEM&${period}`);
    render(<I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter} savedViews={store} mainTabs>
        <Probe /><Screen /><ToastProbe />
      </PlatformProvider>
    </I18nProvider>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));

    scopeGate = gateOf();
    snap = { ...session };
    act(() => { listeners.forEach(listener => listener()); });
    await waitFor(() => expect(platform.scope.status).toBe('validating'));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row(C.name)));
    await user.click(await screen.findByRole('button', { name: '새 뷰로 저장하고 이동' }));
    await waitFor(() => expect(toasts()).toContain('지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.'));
    expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull();
    expect(store.calls).toEqual([]);

    await user.click(selector());
    await user.click(await screen.findByRole('button', row(C.name)));
    await screen.findByRole('button', { name: '새 뷰로 저장하고 이동' });
    const release = scopeGate;
    scopeGate = null;
    act(() => { release.release(); });
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(screen.getByRole('button', { name: '새 뷰로 저장하고 이동' }));
    const dialog = await screen.findByRole('dialog', { name: '뷰 저장' });
    await user.type(within(dialog).getByLabelText('뷰 이름'), '돌아온 패널 뷰');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${C.name}`));
    expect(store.calls).toEqual(['save']);
    expect([...store.rows.values()].find(v => v.name === '돌아온 패널 뷰')).toMatchObject({ kind: 'menu-view', panels: edited });
  });

  it('a switch question opened while saving is blocked saves the screen of its press once the reason clears', async () => {
    const user = userEvent.setup();
    const C = viewOf({ ...L1, id: 'l3', name: '셋째 뷰' } as never);
    const store = createFakeViewStore([L1, C]);
    let settle!: () => void;
    function Draft() {
      const [ready, setReady] = useState(false);
      settle = () => setReady(true);
      usePanelsAfterOpen({ value: ready ? edited : null, onOpen: () => {}, saveBlocked: ready ? undefined : '초안' });
      return null;
    }
    mount(store, `/?scopeId=MEM&${period}`, <><Draft /><GlobalContextBar /></>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(selector());
    await pick(user, L1.name);
    act(() => platform.setGlobal({ roomNames: ['ETCH'] }));
    await user.click(selector());
    await user.click(await screen.findByRole('button', row(C.name)));
    await screen.findByRole('button', { name: '저장하고 이동' });
    act(() => settle());
    await user.click(screen.getByRole('button', { name: '저장하고 이동' }));
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${C.name}`));
    expect(store.rows.get(L1.id)).toMatchObject({ version: 2, panels: edited, context: { roomNames: ['ETCH'] } });
  });

  it('Back that only closes a detail does not refuse the overwrite', async () => {
    const menus = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [menu('home', '/', { pageKeys: ['focus'] })] });
    const { user, store } = await open(unreadable, menus);
    act(() => platform.setPage({ focus: 'row' }));
    await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('menuitem', { name: '현재 뷰에 저장' }));
    const question = await screen.findByRole('alertdialog', { name: '저장된 패널 구성을 읽을 수 없습니다' });
    await back(() => expect(platform.pageParam('focus')).toBeNull());
    await user.click(within(question).getByRole('button', { name: '패널 바꿔 저장' }));
    await waitFor(() => expect(store.calls).toEqual(['update']));
    expect(store.rows.get(L1.id)).toMatchObject({ panels: edited });
  });

  it('a Scope checked again while the save dialog is open does not refuse the save', async () => {
    const { user, store } = await open();
    const dialog = await openDialog(user);
    await user.type(dialog.getByLabelText('뷰 이름'), '복사본');
    act(() => platform.retryScope());
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(dialog.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(store.calls).toEqual(['save']));
  });

  it('a screen that ignores handed panels asks on the first direct save, sends nothing until confirmed, and saves without asking afterwards (#4523, #4745)', async () => {
    const user = userEvent.setup();
    const store = createFakeViewStore([L1]);
    function Fixed() { useSavedViewPanels({ value: edited, onOpen: () => {} }); return null; }
    mount(store, `/?scopeId=MEM&${period}`, <><Fixed /><GlobalContextBar /></>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    await user.click(selector());
    await pick(user, L1.name);
    await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${L1.name}`));
    const calls = store.calls.length;
    const press = overwriteBy(user, 'menu');
    await press();
    const ask = await screen.findByRole('alertdialog', { name: '이 뷰를 덮어쓸까요?' });
    expect([store.calls.length, store.rows.get(L1.id)]).toEqual([calls, L1]);
    await user.click(within(ask).getByRole('button', { name: '덮어쓰기' }));
    await waitFor(() => expect(store.rows.get(L1.id)).toMatchObject({ version: L1.version + 1, panels: edited }));
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: '이 뷰를 덮어쓸까요?' })).toBeNull());
    // Next direct save asks nothing and writes the next version.
    act(() => { platform.setGlobal({ from: '2026-09-02T00:00:00', to: '2026-09-03T00:00:00' }); });
    await waitFor(() => expect(document.body.style.pointerEvents).not.toBe('none'));
    await press();
    await waitFor(() => expect(store.rows.get(L1.id)).toMatchObject({ version: L1.version + 2, panels: edited }));
    expect(screen.queryByRole('alertdialog', { name: '이 뷰를 덮어쓸까요?' })).toBeNull();
  });
});
