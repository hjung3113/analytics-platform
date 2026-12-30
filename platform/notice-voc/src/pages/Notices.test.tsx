import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { createRegistry, I18nProvider, useI18n, PlatformProvider, type MenuEntry } from '@ap/kernel';
import { settleQueries, testAdapter, testSpace, testSession, ToastProbe, useToastsForTest } from '@ap/kernel/testing';
import { contextCapabilities, groupId, NO_FEATURES, spaceId, type ActionResponse, type ApiResponse, type Notice, type NoticeListPage, type Permission } from '@ap/contracts';
import { House } from 'lucide-react';
import { manifests } from '../index';
import { NoticesScreen } from './Notices';

const NOW = '2026-11-03T12:00:00';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const notice = (id: string, until: string, over: Partial<Notice> = {}): Notice => ({ id, title: { ko: `제목 ${id}`, en: `Title ${id}` }, content: { ko: `내용 ${id}`, en: `Body ${id}` }, scopeId: null, until, version: 'v1', ...over });
const NOTICES = [notice('n-old', '2026-10-01T00:00:00'), notice('n-soon', '2026-11-05T00:00:00'), notice('n-late', '2026-12-01T00:00:00'), notice('n-edge', NOW)];

const opsHome: MenuEntry = {
  id: 'ops-home', primary: true, group: groupId('ops'), label: { ko: '운영 홈', en: 'Ops home' }, description: { ko: '', en: '' }, path: '/ops/home', icon: House,
  permission: 'notice:view', requiresScope: false, pageType: 'management', context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
};
const registry = createRegistry({
  permissions: [], spaces: [testSpace({ id: spaceId('ops'), homeMenuId: 'ops-home' })],
  groups: [{ id: groupId('noticeVoc'), label: { ko: '소통', en: 'Communication' }, icon: House, space: null }, { id: groupId('ops'), label: { ko: '운영', en: 'Ops' }, icon: House, space: spaceId('ops') }],
  // The space needs one home menu of its own; the notices menu stays in the global group.
  menus: [...manifests, opsHome],
});
const axes = [{ id: 'stgroup', label: { ko: 'StGroup', en: 'StGroup' }, membershipHistory: false }];
const list = (items: readonly Notice[]): ApiResponse<NoticeListPage> => items.length === 0
  ? { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'f' }
  : { outcome: 'ok', data: { items }, assessments: [], trust: null, correlationId: 'f' };
const action = <T,>(over: Partial<ActionResponse<T>>): ActionResponse<T> => ({ outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'f', ...over });

/** Switches the UI language through the Kernel setter (menu code never touches storage). */
function UseLang({ lang }: { lang: 'en' }) {
  const i18n = useI18n();
  useLayoutEffect(() => { const before = i18n.lang; i18n.setLang(lang); return () => i18n.setLang(before); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, on mount
  return null;
}

type Over = { lang?: 'en'; items?: readonly Notice[]; listItems?: () => readonly Notice[]; save?: (input: unknown) => Promise<ActionResponse<Notice>>; del?: (input: unknown) => Promise<ActionResponse<{ id: string }>>; restore?: false | ((input: unknown) => Promise<ActionResponse<{ id: string }>>); /** The screen behind a switch (`leave` / `enter`): the Provider and its toasts stay. */ toggle?: boolean };
/** The Notices screen behind a route-sized switch: `leave` / `enter` unmount and mount it again under the same Provider. */
const toggle: { current: { leave: () => void; enter: () => void } } = { current: { leave: () => {}, enter: () => {} } };
function Toggle({ children }: { children: React.ReactNode }) {
  const [here, setHere] = useState(true);
  toggle.current = { leave: () => setHere(false), enter: () => setHere(true) };
  return <>{here && children}<ActionProbe /></>;
}
function mount(permissions: Permission[], path = '/notices', over: Over = {}) {
  window.history.replaceState(null, '', path);
  // session() is a store snapshot: a new object (and a notification) per change.
  let session = testSession(permissions);
  const listeners = new Set<() => void>();
  const setPermissions = (next: Permission[]) => { session = testSession(next); listeners.forEach(l => l()); };
  const listNotices = vi.fn(async () => list(over.listItems?.() ?? over.items ?? NOTICES));
  const saveNotice = vi.fn(over.save ?? (async () => action<Notice>({})));
  const deleteNotice = vi.fn(over.del ?? (async () => action<{ id: string }>({})));
  const restoreNotice = over.restore === false ? undefined : vi.fn(over.restore ?? (async () => action<{ id: string }>({ data: { id: 'n-soon' }, version: 'v3' })));
  const adapter = testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, listNotices, saveNotice: saveNotice as never, deleteNotice: deleteNotice as never, restoreNotice: restoreNotice as never });
  const screenNode = <>{over.lang && <UseLang lang={over.lang} />}<NoticesScreen clock={() => NOW} /></>;
  const view = render(<I18nProvider><PlatformProvider equipmentAxes={axes} adapter={adapter} registry={registry}>{over.toggle ? <Toggle>{screenNode}</Toggle> : <>{screenNode}<ActionProbe /></>}<ToastProbe /></PlatformProvider></I18nProvider>);
  return { listNotices, saveNotice, deleteNotice, restoreNotice, setPermissions, leave: toggle.current.leave, enter: toggle.current.enter, unmount: view.unmount };
}
const toastTexts = () => [...screen.getByLabelText('toasts').children].map(li => li.textContent);
const focus = () => new URLSearchParams(window.location.search).get('focus');
const ADMIN: Permission[] = ['notice:view', 'console:access'];

/** The action button of each listed toast (the Kernel list carries it; `ToastProbe` prints text only). */
function ActionProbe() {
  const toasts = useToastsForTest();
  return <>{toasts.flatMap(t => t.action ? [<button key={t.id} type="button" onClick={t.action.onAction}>{t.action.label}</button>] : [])}</>;
}

beforeEach(() => { window.history.replaceState(null, '', '/notices'); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

describe('Notices list and reading pane', () => {
  it('lists active notices by until descending and keeps expired ones in a collapsed 종료됨 group', async () => {
    mount(['notice:view']);
    const active = await screen.findByRole('list', { name: '진행 중인 공지' });
    expect(within(active).getAllByRole('button').map(b => b.textContent)).toEqual([expect.stringContaining('제목 n-late'), expect.stringContaining('제목 n-soon')]);
    const toggle = screen.getByRole('button', { name: /종료됨 2/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/제목 n-old/)).toBeNull();
    fireEvent.click(toggle);
    const ended = screen.getByRole('list', { name: '종료된 공지' });
    // equality with now is expired; ended group is until descending too.
    expect(within(ended).getAllByRole('button').map(b => b.textContent)).toEqual([expect.stringContaining('제목 n-edge'), expect.stringContaining('제목 n-old')]);
  });

  it('shows the empty-active state and opens the expired group on demand', async () => {
    mount(['notice:view'], '/notices', { items: [notice('n-old', '2026-10-01T00:00:00')] });
    expect(await screen.findByText('진행 중인 공지가 없습니다.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /종료됨 1/ }));
    expect(screen.getByText('제목 n-old')).toBeTruthy();
  });

  it('round-trips focus through the address and renders title, content, site and period end', async () => {
    mount(['notice:view']);
    fireEvent.click(await screen.findByRole('button', { name: /제목 n-soon/ }));
    expect(focus()).toBe('n-soon');
    const pane = screen.getByRole('region', { name: '공지 내용' });
    expect(within(pane).getByText('제목 n-soon')).toBeTruthy();
    expect(within(pane).getByText('내용 n-soon')).toBeTruthy();
    expect(pane.textContent).toContain('전체');
    expect(pane.textContent).toContain('2026-11-05 00:00');
  });

  it('opens a focused notice from the address, expanding 종료됨 when it is expired', async () => {
    mount(['notice:view'], '/notices?focus=n-old');
    const pane = await screen.findByRole('region', { name: '공지 내용' });
    expect(within(pane).getByText('내용 n-old')).toBeTruthy();
    expect(screen.getByRole('button', { name: /종료됨 2/ }).getAttribute('aria-expanded')).toBe('true');
  });

  it('rejects an unknown focus value, keeps it in the address and clears only on request', async () => {
    mount(['notice:view'], '/notices?focus=nope');
    expect(await screen.findByText('찾을 수 없는 공지입니다')).toBeTruthy();
    expect(focus()).toBe('nope');
    fireEvent.click(screen.getByRole('button', { name: '값 지우기' }));
    expect(focus()).toBeNull();
  });

  it('falls back to ko when the English text is empty', async () => {
    mount(['notice:view'], '/notices?focus=n-late', { lang: 'en', items: [notice('n-late', '2026-12-01T00:00:00', { title: { ko: '한국어 제목', en: '' }, content: { ko: '한국어 내용', en: '' } })] });
    // English is really active: the English labels render, not the Korean ones.
    const pane = await screen.findByRole('region', { name: 'Notice content' });
    expect(screen.queryByRole('region', { name: '공지 내용' })).toBeNull();
    expect(within(pane).getByText('한국어 제목')).toBeTruthy();
    expect(within(pane).getByText('한국어 내용')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Active notices' })).getByText('한국어 제목')).toBeTruthy();
  });

  it('rejects an empty focus value on a populated list', async () => {
    mount(['notice:view'], '/notices?focus=');
    expect(await screen.findByText('찾을 수 없는 공지입니다')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '값 지우기' }));
    expect(focus()).toBeNull();
  });

  it('rejects an unknown focus value when the list is empty and keeps it until cleared', async () => {
    mount(['notice:view'], '/notices?focus=gone', { items: [] });
    expect(await screen.findByText('찾을 수 없는 공지입니다')).toBeTruthy();
    expect(focus()).toBe('gone');
    fireEvent.click(screen.getByRole('button', { name: '값 지우기' }));
    expect(focus()).toBeNull();
  });

  it('puts the list and the reading pane side by side from the md breakpoint', async () => {
    mount(['notice:view']);
    const pane = await screen.findByRole('region', { name: '공지 내용' });
    expect(pane.parentElement!.className).toContain('md:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]');
    expect(pane.parentElement!.className).toContain('grid-cols-1');
  });
});

describe('write controls are gated by console:access', () => {
  it('shows no write control to a viewer', async () => {
    mount(['notice:view'], '/notices?focus=n-soon');
    await screen.findByText('내용 n-soon');
    expect(screen.queryByRole('button', { name: /공지 작성/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '수정' })).toBeNull();
    expect(screen.queryByRole('button', { name: '삭제' })).toBeNull();
  });

  it('shows 공지 작성, 수정 and 삭제 to a console user', async () => {
    mount(ADMIN, '/notices?focus=n-soon');
    await screen.findByText('내용 n-soon');
    expect(screen.getByRole('button', { name: /공지 작성/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '수정' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '삭제' })).toBeTruthy();
  });
});

async function fillCreate() {
  fireEvent.click(await screen.findByRole('button', { name: /공지 작성/ }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText(/^제목 \(한국어\)/), { target: { value: '새 공지' } });
  fireEvent.change(within(dialog).getByLabelText(/^내용 \(한국어\)/), { target: { value: '새 내용' } });
  fireEvent.change(within(dialog).getByLabelText(/종료 일시/), { target: { value: '2026-12-31T09:30' } });
  return dialog;
}
const submit = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));

describe('save', () => {
  it('creates with the exact wire payload and a UUID key, then refetches and focuses the new notice', async () => {
    const saved = notice('n-new', '2026-12-31T09:30:00');
    const m = mount(ADMIN, '/notices', { save: async () => action<Notice>({ data: saved, version: 'v1' }) });
    const dialog = await fillCreate();
    submit(dialog);
    await waitFor(() => expect(m.saveNotice).toHaveBeenCalledTimes(1));
    const sent = m.saveNotice.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).toEqual({ title: { ko: '새 공지', en: '' }, content: { ko: '새 내용', en: '' }, scopeId: null, until: '2026-12-31T09:30:00', idempotencyKey: expect.stringMatching(UUID) });
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
    expect(focus()).toBe('n-new');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('treats a replayed ok as success', async () => {
    const m = mount(ADMIN, '/notices', { save: async () => action<Notice>({ data: notice('n-new', '2026-12-31T09:30:00'), replayed: true }) });
    submit(await fillCreate());
    await waitFor(() => expect(focus()).toBe('n-new'));
    expect(screen.getByLabelText('toasts').textContent).toContain('공지를 저장했습니다');
    expect(m.saveNotice).toHaveBeenCalledTimes(1);
  });

  it('sends expectedVersion on edit and, on conflict, asks to reload without overwriting', async () => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { save: async () => action<Notice>({ outcome: 'conflict', version: 'v2' }) });
    fireEvent.click(await screen.findByRole('button', { name: '수정' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/^제목 \(한국어\)/), { target: { value: '고친 제목' } });
    submit(dialog);
    expect(await within(dialog).findByText('다른 곳에서 먼저 바뀌었습니다')).toBeTruthy();
    expect(m.saveNotice.mock.calls[0]![0]).toMatchObject({ id: 'n-soon', expectedVersion: 'v1' });
    expect(m.saveNotice).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    // The edit is still unsaved: reloading asks first and «계속 작성» keeps it (#2533).
    fireEvent.click(within(dialog).getByRole('button', { name: '최신 내용 불러오기' }));
    const ask = await screen.findByRole('alertdialog');
    expect(ask.textContent).toContain('새로 불러오면 작성 중인 공지가 사라집니다');
    fireEvent.click(within(ask).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect((within(dialog).getByLabelText(/^제목 \(한국어\)/) as HTMLInputElement).value).toBe('고친 제목');
    expect(m.listNotices).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '최신 내용 불러오기' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리고 불러오기' }));
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('maps an invalid answer to the field and keeps the dialog open', async () => {
    mount(ADMIN, '/notices', { save: async () => action<Notice>({ outcome: 'invalid', fieldErrors: [{ path: ['until'], code: 'invalid' }] }) });
    const dialog = await fillCreate();
    submit(dialog);
    expect(await within(dialog).findByText('입력을 확인하세요')).toBeTruthy();
    expect(within(dialog).getByText('올바른 값이 아닙니다.')).toBeTruthy();
    // #2574: the field the server rejected takes focus, as a local check's first invalid field does.
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText(/^종료 일시/)));
    // Editing the rejected field clears its server error (#2574 R1 C2).
    const until = within(dialog).getByLabelText(/^종료 일시/);
    fireEvent.change(until, { target: { value: '2026-12-31T18:00' } });
    expect(within(dialog).queryByText('올바른 값이 아닙니다.')).toBeNull();
    expect(until.getAttribute('aria-invalid')).toBeNull();
  });

  it('shows a forbidden answer as a message and changes nothing', async () => {
    const m = mount(ADMIN, '/notices', { save: async () => action<Notice>({ outcome: 'forbidden' }) });
    const dialog = await fillCreate();
    submit(dialog);
    expect(await within(dialog).findByText('공지를 관리할 권한이 없습니다')).toBeTruthy();
    expect(m.listNotices).toHaveBeenCalledTimes(1);
  });

  it('retries an uncertain answer with the identical input and key, and a changed input gets a new key', async () => {
    let calls = 0;
    const m = mount(ADMIN, '/notices', { save: async () => (++calls < 3 ? action<Notice>({ outcome: 'unknown' }) : action<Notice>({ data: notice('n-new', '2026-12-31T09:30:00') })) });
    const dialog = await fillCreate();
    submit(dialog);
    fireEvent.click(await within(dialog).findByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(m.saveNotice).toHaveBeenCalledTimes(2));
    const [first, second] = m.saveNotice.mock.calls.map(c => c[0] as { idempotencyKey: string });
    expect(second).toEqual(first);
    // Change the input: a new operation gets a new key.
    fireEvent.change(within(dialog).getByLabelText(/^제목 \(한국어\)/), { target: { value: '다른 제목' } });
    submit(dialog);
    await waitFor(() => expect(m.saveNotice).toHaveBeenCalledTimes(3));
    const third = m.saveNotice.mock.calls[2]![0] as { idempotencyKey: string };
    expect(third.idempotencyKey).not.toBe(first!.idempotencyKey);
    expect(third.idempotencyKey).toMatch(UUID);
  });

  it('blocks an empty title client-side without calling the port', async () => {
    const m = mount(ADMIN);
    fireEvent.click(await screen.findByRole('button', { name: /공지 작성/ }));
    const dialog = await screen.findByRole('dialog');
    submit(dialog);
    expect(await within(dialog).findAllByText('필수 항목입니다.')).not.toHaveLength(0);
    expect(m.saveNotice).not.toHaveBeenCalled();
    const title = within(dialog).getByLabelText(/^제목 \(한국어\)/);
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(title.getAttribute('aria-describedby')!)!.textContent).toBe('필수 항목입니다.');
    // A field without an error carries neither attribute.
    expect(within(dialog).getByLabelText('제목 (English)').getAttribute('aria-invalid')).toBeNull();
  });

  it('marks the required fields as text and focuses the first missing one after a submit (#2574)', async () => {
    mount(ADMIN);
    fireEvent.click(await screen.findByRole('button', { name: /공지 작성/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('제목 (한국어)').closest('label')?.textContent).toContain('· 필수');
    expect(within(dialog).getByText('제목 (English)').closest('label')?.textContent).not.toContain('필수');
    fireEvent.change(within(dialog).getByLabelText(/^제목 \(한국어\)/), { target: { value: '점검 안내' } });
    submit(dialog);
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText(/^내용 \(한국어\)/)));
  });
});

describe('delete', () => {
  it('deletes at once with expectedVersion and a UUID key (no confirm dialog), then refetches and clears focus', async () => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: async () => action<{ id: string }>({ data: { id: 'n-soon' }, version: 'v2' }) });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    await waitFor(() => expect(m.deleteNotice).toHaveBeenCalledTimes(1));
    expect(m.deleteNotice.mock.calls[0]![0]).toEqual({ id: 'n-soon', expectedVersion: 'v1', idempotencyKey: expect.stringMatching(UUID) });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
    expect(focus()).toBeNull();
    expect(m.restoreNotice).not.toHaveBeenCalled();
  });

  it('reports with one toast carrying «되돌리기»; it restores once with the version the delete answered and re-reads the list', async () => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: async () => action<{ id: string }>({ data: { id: 'n-soon' }, version: 'v2' }) });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    await waitFor(() => expect(toastTexts()).toEqual(['공지를 삭제했습니다.']));
    const undo = screen.getByRole('button', { name: '되돌리기' });
    fireEvent.click(undo);
    await waitFor(() => expect(m.restoreNotice).toHaveBeenCalledTimes(1));
    expect(m.restoreNotice!.mock.calls[0]![0]).toEqual({ id: 'n-soon', expectedVersion: 'v2', idempotencyKey: expect.stringMatching(UUID) });
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(toastTexts()).toContain('공지를 되돌렸습니다.'));
    expect(screen.queryByRole('button', { name: '되돌리기' })).toBeNull();
    fireEvent.click(undo);
    expect(m.restoreNotice).toHaveBeenCalledTimes(1);
  });

  it('keeps the confirm dialog when the adapter cannot restore, and its success toast has no undo', async () => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { restore: false });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('되돌릴 수 없습니다');
    expect(m.deleteNotice).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(m.deleteNotice).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toastTexts()).toEqual(['공지를 삭제했습니다.']));
    expect(screen.queryByRole('button', { name: '되돌리기' })).toBeNull();
  });

  it.each([
    ['conflict', '다른 곳에서 먼저 바뀌었습니다'],
    ['forbidden', '공지를 관리할 권한이 없습니다'],
  ] as const)('a %s answer keeps the notice and shows the error in the reading pane, not only as a toast', async (outcome, message) => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: async () => action<{ id: string }>({ outcome, version: 'v2' }) });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    const pane = screen.getByRole('region', { name: '공지 내용' });
    expect(await within(pane).findByText(message)).toBeTruthy();
    expect(within(pane).getByText('제목 n-soon')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toastTexts()).toEqual([]);
    expect(focus()).toBe('n-soon');
    expect(m.listNotices).toHaveBeenCalledTimes(1);
    await settleQueries();
  });

  it('retries an uncertain answer from the pane with the identical key', async () => {
    let calls = 0;
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: async () => (++calls === 1 ? action<{ id: string }>({ outcome: 'unknown' }) : action<{ id: string }>({ data: { id: 'n-soon' }, version: 'v2' })) });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(m.deleteNotice).toHaveBeenCalledTimes(2));
    expect(m.deleteNotice.mock.calls[1]![0]).toEqual(m.deleteNotice.mock.calls[0]![0]);
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
  });

  it('sends one write for a double press on 삭제', async () => {
    let release!: (value: ActionResponse<{ id: string }>) => void;
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: () => new Promise<ActionResponse<{ id: string }>>(resolve => { release = resolve; }) });
    const button = await screen.findByRole('button', { name: '삭제' });
    // Both presses before React re-renders (one batch), so the `disabled` of the busy state is not there yet for the second.
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    expect(m.deleteNotice).toHaveBeenCalledTimes(1);
    expect(button).toHaveProperty('disabled', true);
    act(() => release(action<{ id: string }>({ data: { id: 'n-soon' }, version: 'v2' })));
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
  });
});

describe('delete and restore beyond the screen that sent them', () => {
  const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
  const undoButton = () => screen.findByRole('button', { name: '되돌리기' });
  const deleted = action<{ id: string }>({ data: { id: 'n-soon' }, version: 'v2' });

  it('raises the delete toast with «되돌리기» when the write succeeds after the screen was left, and leaves the address alone', async () => {
    const gate = deferred<ActionResponse<{ id: string }>>();
    const m = mount(ADMIN, '/notices?focus=n-soon', { toggle: true, del: () => gate.promise });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    await waitFor(() => expect(m.deleteNotice).toHaveBeenCalledTimes(1));
    act(() => m.leave());
    window.history.replaceState(null, '', '/elsewhere?focus=keep');
    gate.resolve(deleted);
    await waitFor(() => expect(toastTexts()).toEqual(['공지를 삭제했습니다.']));
    expect(await undoButton()).toBeTruthy();
    expect(focus()).toBe('keep');
    expect(m.listNotices).toHaveBeenCalledTimes(1);
    // The toast outlives its screen: its Undo still sends the restore.
    fireEvent.click(await undoButton());
    await waitFor(() => expect(m.restoreNotice).toHaveBeenCalledTimes(1));
  });

  it('reads the mounted list again after Undo that follows a leave and a return (another screen instance)', async () => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { toggle: true, del: async () => deleted });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(toastTexts()).toEqual(['공지를 삭제했습니다.']));
    act(() => m.leave());
    act(() => m.enter());
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(3));
    fireEvent.click(await undoButton());
    await waitFor(() => expect(m.restoreNotice).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(4));
  });

  it('reads the list again after a restore even while an older read is in flight: that one settles first, then the new read starts', async () => {
    const gate = deferred<ApiResponse<NoticeListPage>>();
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: async () => deleted });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    // The read the delete asked for is held: it started before the restore, so its answer may predate it.
    m.listNotices.mockImplementationOnce(() => gate.promise);
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
    fireEvent.click(await undoButton());
    await waitFor(() => expect(m.restoreNotice).toHaveBeenCalledTimes(1));
    // The older read still holds the list: the new one does not replace it, it follows it.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(m.listNotices).toHaveBeenCalledTimes(2);
    gate.resolve(list(NOTICES));
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(3));
  });

  it('keeps the row selected during the delete: no address change and no focus move', async () => {
    const gate = deferred<ActionResponse<{ id: string }>>();
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: () => gate.promise });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    const other = screen.getByRole('button', { name: /제목 n-late/ });
    other.focus();
    fireEvent.click(other);
    expect(focus()).toBe('n-late');
    gate.resolve(deleted);
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
    await settleQueries();
    expect(focus()).toBe('n-late');
    expect(document.activeElement).toBe(other);
  });

  it('arms no focus move for a refused delete: the reload it offers leaves focus where it is', async () => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: async () => action<{ id: string }>({ outcome: 'conflict', version: 'v2' }) });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    const pane = screen.getByRole('region', { name: '공지 내용' });
    await within(pane).findByText('다른 곳에서 먼저 바뀌었습니다');
    const edit = within(pane).getByRole('button', { name: '수정' });
    edit.focus();
    fireEvent.click(within(pane).getByRole('button', { name: '최신 내용 불러오기' }));
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
    await settleQueries();
    expect(document.activeElement).toBe(edit);
  });

  it('shows the pending delete on the button that sent it: busy, disabled, with its label', async () => {
    const gate = deferred<ActionResponse<{ id: string }>>();
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: () => gate.promise });
    const button = await screen.findByRole('button', { name: '삭제' });
    fireEvent.click(button);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button).toHaveProperty('disabled', true);
    expect(button.textContent).toContain('삭제');
    gate.resolve(deleted);
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
  });

  it.each([
    ['conflict', '다른 곳에서 먼저 바뀌어 공지를 되돌리지 못했습니다.'],
    ['forbidden', '공지를 관리할 권한이 없어 되돌리지 못했습니다.'],
    ['not_found', '삭제 기록이 없어 공지를 되돌리지 못했습니다.'],
  ] as const)('says why a confirmed %s restore was refused', async (outcome, reason) => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: async () => deleted, restore: async () => action<{ id: string }>({ outcome, data: { id: 'n-soon' } }) });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    fireEvent.click(await undoButton());
    await waitFor(() => expect(toastTexts()).toEqual([`${reason} 변경은 그대로 남아 있습니다.`]));
  });

  it('keeps an unconfirmed restore apart: the status is left open, with the refresh instruction', async () => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: async () => deleted, restore: async () => action<{ id: string }>({ outcome: 'unknown', data: { id: 'n-soon' } }) });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    fireEvent.click(await undoButton());
    await waitFor(() => expect(toastTexts()).toEqual(['되돌렸는지 확인하지 못했습니다. 화면을 새로 고쳐 확인해 주세요.']));
  });
});

describe('delete focus', () => {
  const deleteSelected = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
  };

  it('moves focus to the next list item after a delete', async () => {
    mount(ADMIN, '/notices?focus=n-late');
    await deleteSelected();
    await waitFor(() => expect(document.activeElement?.textContent).toContain('제목 n-soon'));
  });

  it('moves focus to the list region when no next item exists', async () => {
    mount(ADMIN, '/notices?focus=n-soon');
    await deleteSelected();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: '공지 목록 영역' })));
  });

  it('keeps focus on the connected list region when the last notice is deleted and the list becomes empty', async () => {
    let items: readonly Notice[] = [notice('n-only', '2026-12-01T00:00:00')];
    const m = mount(ADMIN, '/notices?focus=n-only', { items: [], listItems: () => items, del: async () => { items = []; return action<{ id: string }>({}); } });
    await deleteSelected();
    await waitFor(() => expect(m.listNotices).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('공지가 없습니다')).toBeTruthy();
    await settleQueries();
    const region = screen.getByRole('region', { name: '공지 목록 영역' });
    expect(region.isConnected).toBe(true);
    expect(document.activeElement).toBe(region);
  });
});

describe('late completion and access changes', () => {
  const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };

  it('ignores a save that finishes after the screen was left', async () => {
    const gate = deferred<ActionResponse<Notice>>();
    const m = mount(ADMIN, '/notices?focus=n-soon', { save: () => gate.promise });
    fireEvent.click(await screen.findByRole('button', { name: '수정' }));
    submit(await screen.findByRole('dialog'));
    await waitFor(() => expect(m.saveNotice).toHaveBeenCalledTimes(1));
    m.unmount();
    window.history.replaceState(null, '', '/elsewhere');
    gate.resolve(action<Notice>({ data: notice('n-new', '2026-12-31T09:30:00') }));
    await settleQueries();
    expect(window.location.pathname).toBe('/elsewhere');
    expect(focus()).toBeNull();
    expect(m.listNotices).toHaveBeenCalledTimes(1);
  });

  it('ignores a delete that finishes after the screen was left', async () => {
    const gate = deferred<ActionResponse<{ id: string }>>();
    const m = mount(ADMIN, '/notices?focus=n-soon', { del: () => gate.promise });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    await waitFor(() => expect(m.deleteNotice).toHaveBeenCalledTimes(1));
    m.unmount();
    window.history.replaceState(null, '', '/elsewhere?focus=keep');
    gate.resolve(action<{ id: string }>({}));
    await settleQueries();
    expect(focus()).toBe('keep');
    expect(m.listNotices).toHaveBeenCalledTimes(1);
  });

  it('closes an open form dialog when write access is revoked and ignores its late save', async () => {
    const gate = deferred<ActionResponse<Notice>>();
    const m = mount(ADMIN, '/notices?focus=n-soon', { save: () => gate.promise });
    fireEvent.click(await screen.findByRole('button', { name: '수정' }));
    submit(await screen.findByRole('dialog'));
    await waitFor(() => expect(m.saveNotice).toHaveBeenCalledTimes(1));
    act(() => m.setPermissions(['notice:view']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: '수정' })).toBeNull();
    gate.resolve(action<Notice>({ data: notice('n-new', '2026-12-31T09:30:00') }));
    await settleQueries();
    expect(focus()).toBe('n-soon');
  });

  it('closes an open delete dialog when write access is revoked (confirm dialog: the adapter cannot restore)', async () => {
    const m = mount(ADMIN, '/notices?focus=n-soon', { restore: false });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    await screen.findByRole('dialog');
    act(() => m.setPermissions(['notice:view']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(m.deleteNotice).not.toHaveBeenCalled();
  });
});

describe('empty list', () => {
  it('says there are no notices and does not point at query conditions', async () => {
    mount(['notice:view'], '/notices', { items: [] });
    expect(await screen.findByText('공지가 없습니다')).toBeTruthy();
    expect(screen.queryByText(/조건/)).toBeNull();
  });

  it('offers the write action to writers on the empty list', async () => {
    mount(ADMIN, '/notices', { items: [] });
    expect(await screen.findByText('공지가 없습니다')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '공지 작성' }).length).toBeGreaterThan(0);
  });
});

describe('unsaved compose (#2533)', () => {
  it('asks before Escape discards a typed draft, keeps it on «계속 작성» and closes on discard', async () => {
    mount(ADMIN, '/notices');
    const dialog = await fillCreate();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    const ask = await screen.findByRole('alertdialog');
    expect(ask.textContent).toContain('작성 중인 공지가 사라집니다');
    fireEvent.click(within(ask).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect((within(screen.getByRole('dialog')).getByLabelText(/^제목 \(한국어\)/) as HTMLInputElement).value).toBe('새 공지');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('asks on Escape over the alert only to close the alert, and on the close button and an outside click', async () => {
    mount(ADMIN, '/notices');
    const dialog = await fillCreate();
    fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }));
    const ask = await screen.findByRole('alertdialog');
    fireEvent.keyDown(ask, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect((within(screen.getByRole('dialog')).getByLabelText(/^제목 \(한국어\)/) as HTMLInputElement).value).toBe('새 공지');
    fireEvent.pointerDown(document.body, { button: 0, pointerType: 'mouse' });
    fireEvent.click(document.body);
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    // The compose dialog stays mounted under the alert (Radix hides it from the accessibility tree meanwhile).
    expect(screen.getByRole('dialog', { hidden: true })).toBeTruthy();
  });

  it('keeps leaving guarded while a save is pending, and treats a restored end time as untouched', async () => {
    let finish: (res: ActionResponse<Notice>) => void = () => {};
    mount(ADMIN, '/notices?focus=n-soon', { save: () => new Promise(resolve => { finish = resolve; }) });
    fireEvent.click(await screen.findByRole('button', { name: '수정' }));
    const dialog = await screen.findByRole('dialog');
    const until = within(dialog).getByLabelText(/종료 일시/) as HTMLInputElement;
    // The notice ends at 2026-11-05T00:00:00; the browser control reports it without the zero seconds.
    fireEvent.change(until, { target: { value: '2026-11-05T00:01' } });
    fireEvent.change(until, { target: { value: '2026-11-05T00:00' } });
    const unload = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
    expect(unload()).toBe(false);
    fireEvent.change(within(dialog).getByLabelText(/^제목 \(한국어\)/), { target: { value: '고친 제목' } });
    submit(dialog);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '저장' })).toHaveProperty('disabled', true));
    expect(unload()).toBe(true);
    await act(async () => { finish(action<Notice>({ outcome: 'conflict', version: 'v2' })); });
    expect(await within(dialog).findByText('다른 곳에서 먼저 바뀌었습니다')).toBeTruthy();
    expect((within(dialog).getByLabelText(/^제목 \(한국어\)/) as HTMLInputElement).value).toBe('고친 제목');
    expect(unload()).toBe(true);
  });

  it('closes an untouched dialog at once', async () => {
    mount(ADMIN, '/notices');
    fireEvent.click(await screen.findByRole('button', { name: /공지 작성/ }));
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('notice delete attempts', () => {
  type DeleteAnswer = ActionResponse<{ id: string }>;
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(fulfill => { resolve = fulfill; });
    return { promise, resolve };
  };
  const deleteButton = () => screen.getByRole('button', { name: '삭제' });
  const row = (id: string) => screen.getByRole('button', { name: new RegExp(`제목 ${id}`) });
  const conflict = action<{ id: string }>({ outcome: 'conflict', version: 'v2' });

  it('T1 enables Delete after conflict and sends a new key against the reloaded version', async () => {
    let items: readonly Notice[] = NOTICES;
    const { deleteNotice, listNotices } = mount(ADMIN, '/notices?focus=n-soon', {
      listItems: () => items, del: async () => conflict,
    });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    const reload = await screen.findByRole('button', { name: '최신 내용 불러오기' });
    expect(deleteButton()).toHaveProperty('disabled', false);
    expect(deleteButton().getAttribute('aria-busy')).toBeNull();

    items = NOTICES.map(item => item.id === 'n-soon'
      ? { ...item, content: { ...item.content, ko: '최신 공지 내용' }, version: 'v2' }
      : item);
    fireEvent.click(reload);
    await screen.findByText('최신 공지 내용');
    expect(listNotices).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: '최신 내용 불러오기' })).toBeNull();
    fireEvent.click(deleteButton());
    expect(deleteNotice).toHaveBeenCalledTimes(2);
    const [first, second] = deleteNotice.mock.calls.map(([input]) => input as { idempotencyKey: string });
    expect(second).toMatchObject({ id: 'n-soon', expectedVersion: 'v2', idempotencyKey: expect.stringMatching(UUID) });
    expect(second!.idempotencyKey).not.toBe(first!.idempotencyKey);
  });

  it('T2 refreshes a list remounted while a delete is pending', async () => {
    const gate = deferred<DeleteAnswer>();
    let items: readonly Notice[] = NOTICES;
    const { leave, enter, listNotices } = mount(ADMIN, '/notices?focus=n-soon', {
      toggle: true, listItems: () => items, del: () => gate.promise,
    });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    act(leave);
    act(enter);
    await screen.findByText('내용 n-soon');
    expect(row('n-soon')).toBeTruthy();
    expect(listNotices).toHaveBeenCalledTimes(2);

    items = NOTICES.filter(item => item.id !== 'n-soon');
    await act(async () => gate.resolve(action<{ id: string }>({ data: { id: 'n-soon' } })));
    await waitFor(() => expect(screen.queryByRole('button', { name: /제목 n-soon/ })).toBeNull());
    expect(listNotices).toHaveBeenCalledTimes(3);
    expect(focus()).toBeNull();
    expect(toastTexts()).toEqual(['공지를 삭제했습니다.']);
    expect(screen.queryByRole('button', { name: '되돌리기' })).toBeNull();
  });

  it('T3 starts a fresh list read after a pre-delete read settles', async () => {
    const older = deferred<ApiResponse<NoticeListPage>>();
    const gate = deferred<DeleteAnswer>();
    const { listNotices } = mount(ADMIN, '/notices?focus=n-late', {
      del: input => (input as { id: string }).id === 'n-late' ? Promise.resolve(conflict) : gate.promise,
    });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    const reload = await screen.findByRole('button', { name: '최신 내용 불러오기' });
    listNotices.mockImplementationOnce(() => older.promise);
    fireEvent.click(reload);
    await waitFor(() => expect(listNotices).toHaveBeenCalledTimes(2));
    fireEvent.click(row('n-soon'));
    fireEvent.click(deleteButton());

    listNotices.mockResolvedValueOnce(list(NOTICES.filter(item => item.id !== 'n-soon')));
    await act(async () => gate.resolve(action<{ id: string }>({ version: 'v2' })));
    expect(toastTexts()).toEqual(['공지를 삭제했습니다.']);
    expect(listNotices).toHaveBeenCalledTimes(2);
    expect(row('n-soon')).toBeTruthy();
    await act(async () => older.resolve(list(NOTICES)));
    await waitFor(() => expect(screen.queryByRole('button', { name: /제목 n-soon/ })).toBeNull());
    expect(listNotices).toHaveBeenCalledTimes(3);
  });

  it('T4 marks the refused row and restores its recovery action when reselected', async () => {
    const gate = deferred<DeleteAnswer>();
    mount(ADMIN, '/notices?focus=n-soon', { del: () => gate.promise });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    const other = row('n-late');
    other.focus();
    fireEvent.click(other);
    await act(async () => gate.resolve(conflict));
    const marker = within(row('n-soon')).getByRole('img', { name: '공지 삭제 실패' });
    expect(marker).toBeTruthy();
    expect(focus()).toBe('n-late');
    expect(document.activeElement).toBe(other);
    expect(screen.queryByRole('button', { name: '최신 내용 불러오기' })).toBeNull();
    fireEvent.click(row('n-soon'));
    expect(screen.getByText('다른 곳에서 먼저 바뀌었습니다')).toBeTruthy();
    expect(screen.getByRole('button', { name: '최신 내용 불러오기' })).toBeTruthy();
    expect(within(row('n-soon')).queryByRole('img', { name: '공지 삭제 실패' })).toBeNull();
  });

  it('exposes a refused ended notice while keeping the active notice selected and focused', async () => {
    const gate = deferred<DeleteAnswer>();
    mount(ADMIN, '/notices?focus=n-old', { del: () => gate.promise });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    const ended = screen.getByRole('button', { name: /종료됨 2/ });
    fireEvent.click(ended);
    const other = row('n-late');
    other.focus();
    fireEvent.click(other);
    expect(ended.getAttribute('aria-expanded')).toBe('false');

    await act(async () => gate.resolve(conflict));
    const failed = row('n-old');
    expect(within(failed).getByRole('img', { name: '공지 삭제 실패' })).toBeTruthy();
    expect(other.getAttribute('aria-current')).toBe('true');
    expect(focus()).toBe('n-late');
    expect(document.activeElement).toBe(other);

    fireEvent.click(failed);
    expect(within(failed).queryByRole('img', { name: '공지 삭제 실패' })).toBeNull();
    const recovery = within(screen.getByRole('article', { name: '제목 n-old' }));
    expect(recovery.getByText('다른 곳에서 먼저 바뀌었습니다')).toBeTruthy();
    fireEvent.click(recovery.getByRole('button', { name: '최신 내용 불러오기' }));
    await settleQueries();
    expect(ended.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(ended);
    expect(ended.getAttribute('aria-expanded')).toBe('false');
    expect(focus()).toBe('n-old');
  });

  it('keeps the focused ended notice mounted when a different ended notice retry succeeds', async () => {
    const retry = deferred<DeleteAnswer>();
    const { deleteNotice, listNotices } = mount(ADMIN, '/notices?focus=n-old', { del: () => retry.promise });
    deleteNotice.mockResolvedValueOnce(action<{ id: string }>({ outcome: 'unknown' }));
    const ended = await screen.findByRole('button', { name: /종료됨 2/ });
    fireEvent.click(ended);
    expect(ended.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(deleteButton());
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(ended.getAttribute('aria-expanded')).toBe('true');
    expect(ended.getAttribute('aria-disabled')).toBe('true');
    expect(deleteNotice).toHaveBeenCalledTimes(2);
    const other = row('n-edge');
    other.focus();
    fireEvent.click(other);

    listNotices.mockResolvedValueOnce(list(NOTICES.filter(item => item.id !== 'n-old')));
    await act(async () => retry.resolve(action<{ id: string }>({ data: { id: 'n-old' }, version: 'v2' })));
    await screen.findByRole('button', { name: /종료됨 1/ });
    expect({ connected: other.isConnected, activeElement: document.activeElement })
      .toEqual({ connected: true, activeElement: other });
    expect(row('n-edge')).toBe(other);
    expect(other.getAttribute('aria-current')).toBe('true');
    expect(focus()).toBe('n-edge');
    expect(ended.getAttribute('aria-expanded')).toBe('true');
    expect(ended.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(ended);
    expect(ended.getAttribute('aria-expanded')).toBe('false');
  });

  it('T5 retries an unknown answer with the same key after selecting away and back', async () => {
    const gate = deferred<DeleteAnswer>();
    const { deleteNotice } = mount(ADMIN, '/notices?focus=n-soon', { del: () => gate.promise });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    fireEvent.click(row('n-late'));
    await act(async () => gate.resolve(action<{ id: string }>({ outcome: 'unknown' })));
    const marker = within(row('n-soon')).queryByRole('img', { name: '공지 삭제 결과 미확인' });
    fireEvent.click(row('n-soon'));
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(deleteNotice).toHaveBeenCalledTimes(2);
    expect(deleteNotice.mock.calls[1]).toEqual(deleteNotice.mock.calls[0]);
    expect(marker).toBeTruthy();
    await settleQueries();
  });

  it('T6 keeps the same notice locked when the screen is remounted mid-delete', async () => {
    const gate = deferred<DeleteAnswer>();
    const { leave, enter, deleteNotice } = mount(ADMIN, '/notices?focus=n-soon', {
      toggle: true, del: () => gate.promise,
    });
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    act(leave);
    act(enter);
    const button = await screen.findByRole('button', { name: '삭제' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(button);
    expect(deleteNotice).toHaveBeenCalledTimes(1);
    await act(async () => gate.resolve(conflict));
  });

  it('T7 keeps Retry mounted, focused and busy until its answer', async () => {
    const gate = deferred<DeleteAnswer>();
    const { deleteNotice } = mount(ADMIN, '/notices?focus=n-soon', { del: () => gate.promise });
    deleteNotice.mockResolvedValueOnce(action<{ id: string }>({ outcome: 'unknown' }));
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    retry.focus();
    fireEvent.click(retry);
    expect(screen.getByRole('button', { name: '다시 시도' })).toBe(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(retry);
    expect(deleteNotice).toHaveBeenCalledTimes(2);
    await act(async () => gate.resolve(action<{ id: string }>({ outcome: 'unknown' })));
    expect(retry.getAttribute('aria-busy')).toBeNull();
    expect(document.activeElement).toBe(retry);
  });

  it('T8 sends and settles deletes of different notices independently', async () => {
    const first = deferred<DeleteAnswer>();
    const second = deferred<DeleteAnswer>();
    const { deleteNotice } = mount(ADMIN, '/notices?focus=n-soon', { del: () => second.promise });
    deleteNotice.mockImplementationOnce(() => first.promise);
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    fireEvent.click(row('n-late'));
    expect(deleteButton()).toHaveProperty('disabled', false);
    expect(deleteButton().getAttribute('aria-busy')).toBeNull();
    fireEvent.click(deleteButton());
    expect(deleteNotice).toHaveBeenCalledTimes(2);
    expect(deleteNotice.mock.calls[1]![0]).toMatchObject({ id: 'n-late' });
    expect(deleteButton().getAttribute('aria-busy')).toBe('true');

    await act(async () => second.resolve(conflict));
    expect(deleteButton()).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: '최신 내용 불러오기' })).toBeTruthy();
    fireEvent.click(row('n-soon'));
    expect(deleteButton().getAttribute('aria-busy')).toBe('true');
    await act(async () => first.resolve(action<{ id: string }>({ outcome: 'forbidden' })));
    expect(deleteButton()).toHaveProperty('disabled', false);
    expect(screen.getByText('공지를 관리할 권한이 없습니다')).toBeTruthy();
  });

  it('T9 hides old refusals and ignores late delete settlement after a session change', async () => {
    const lateSuccess = deferred<DeleteAnswer>();
    const lateRefusal = deferred<DeleteAnswer>();
    const extra = notice('n-extra', '2026-12-20T00:00:00');
    const { deleteNotice, listNotices, setPermissions } = mount(ADMIN, '/notices?focus=n-soon', {
      items: [...NOTICES, extra], del: () => lateSuccess.promise,
    });
    deleteNotice.mockResolvedValueOnce(conflict).mockImplementationOnce(() => lateRefusal.promise);
    fireEvent.click(await screen.findByRole('button', { name: '삭제' }));
    await screen.findByRole('button', { name: '최신 내용 불러오기' });
    fireEvent.click(row('n-extra'));
    fireEvent.click(deleteButton());
    fireEvent.click(row('n-late'));
    fireEvent.click(deleteButton());
    expect(within(row('n-soon')).getByRole('img', { name: '공지 삭제 실패' })).toBeTruthy();

    act(() => setPermissions([...ADMIN]));
    await screen.findByText('내용 n-late');
    await settleQueries();
    const reads = listNotices.mock.calls.length;
    expect(within(row('n-soon')).queryByRole('img', { name: '공지 삭제 실패' })).toBeNull();
    expect(deleteButton()).toHaveProperty('disabled', false);
    await act(async () => {
      lateSuccess.resolve(action<{ id: string }>({ version: 'v2' }));
      lateRefusal.resolve(conflict);
    });
    await settleQueries();
    expect(within(row('n-extra')).queryByRole('img', { name: '공지 삭제 실패' })).toBeNull();
    expect(toastTexts()).toEqual([]);
    expect(listNotices).toHaveBeenCalledTimes(reads);
    expect(focus()).toBe('n-late');
    fireEvent.click(row('n-soon'));
    expect(screen.queryByRole('button', { name: '최신 내용 불러오기' })).toBeNull();
  });
});
