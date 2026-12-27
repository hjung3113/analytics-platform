// What the share step says after a write that failed (#4803): the store is asked again, because a write whose answer is lost can have been applied.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId, type MenuViewPanels, type SavedView, type SavedViewSupport } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useSavedViewPanels, useSavedViewSupport } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { ToastProbe, createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace, type FakeSavedViewStore } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';

type User = ReturnType<typeof userEvent.setup>;
/** How the answer is lost: the port says `unavailable`, or it throws. */
const FORMS = ['unavailable', 'throw'] as const;
type Form = (typeof FORMS)[number];

const support: SavedViewSupport = { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time', 'roomNames'], pageKeys: [] };
const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: true,
    context: { ...noContext, time: 'apply', roomNames: 'apply' }, savedViews: 'screen', query: { mode: 'apply', required: { context: ['time'] } }, pageKeys: [], pageType: 'analysis',
    features: { export: false, savedView: true, annotate: false, compare: false },
  }],
});
const session = testSession(['platform:view']);
const panelsOf = (id: string): MenuViewPanels => ({ version: 1, instances: [{ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] }] });
const context = { from: '2026-09-25T09:00:00', to: '2026-09-26T09:00:00', roomNames: ['PHOTO'] };
const picked = testSavedView({ id: 'picked', name: '고른 뷰', kind: 'menu-view', menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: panelsOf('first'), savedScopeId: 'MEM', context });
const conditions = testSavedView({ id: 'set', name: '내 조건', kind: 'condition-set', context });
const GROUPS = [{ group: { id: 'g1', kind: 'custom' as const, name: '야간조', memberCount: 2 }, members: [], capabilities: { canView: true, canEditMembers: true, canRename: true, canDelete: true } }];
const SHARED = { kind: 'groups', groupIds: ['g1'] };
const NAME = '새 화면';
const SHARE_FAILED = `"${NAME}" 뷰는 저장했지만 공유 대상은 바꾸지 못했습니다.`;
const REQUEST_FAILED = `"${NAME}" 뷰는 저장했지만 공식 등록을 신청하지 못했습니다.`;
const UNKNOWN = '저장됐는지 확인하지 못했습니다. 입력은 그대로이니 다시 시도하세요.';
const AGAIN = '잠시 뒤 다시 시도하세요.';
const CONFLICT = '다른 곳에서 먼저 바뀌었습니다. 바뀐 저장본을 불러왔습니다. 내용을 확인하고 다시 저장하세요.';
const FORBIDDEN = '저장할 권한이 없습니다. 입력은 그대로입니다.';
const PRIVATE_FACT = `"${NAME}" 뷰는 지금 나만 볼 수 있습니다.`;
const GROUP_FACT = `"${NAME}" 뷰는 지금 그룹(야간조)과 공유 중입니다.`;
const PERSON_FACT = `"${NAME}" 뷰는 지금 1명과 공유 중입니다.`;
const REQUEST_FACT = `"${NAME}" 뷰는 지금 공식 등록 승인을 기다리고 있습니다.`;
const REQUEST_TOO = '공식 등록 승인도 기다리고 있습니다.';
const GONE = `"${NAME}" 뷰가 더 이상 없습니다. 다른 곳에서 삭제했을 수 있습니다.`;
const UNREAD = `"${NAME}" 뷰를 지금 누가 볼 수 있는지 확인하지 못했습니다.`;
const REQUEST_REJECTED = `"${NAME}" 뷰의 공식 등록 신청이 반려되었습니다.`;
const SHARE_DONE = `"${NAME}" 뷰를 저장하고 공유 대상을 정했습니다.`;
const REQUEST_DONE = `"${NAME}" 뷰를 저장하고 공식 등록을 신청했습니다.`;

let scopeStatus = '';
/** Panels a person can make on the screen, as a menu with panels has them. */
function Screen() {
  useSavedViewSupport(support);
  scopeStatus = useHostPlatform().scope.status;
  const [state, setState] = useState(() => ({ value: null as MenuViewPanels | null, made: false, lifetime: {} }));
  useSavedViewPanels({
    value: state.value, lifetime: state.lifetime, unsaved: state.made ? 'easy' : null,
    onOpen: outcome => setState({ value: outcome === 'unreadable' ? null : outcome as MenuViewPanels | null, made: false, lifetime: {} }),
    onViewIdChange: (_id, saved) => { if (saved) setState(now => now.value === saved ? { ...now, made: false } : now); },
  });
  return <>
    <p>패널: {state.value?.instances[0]?.id ?? '선언'}</p>
    <button type="button" onClick={() => setState(now => ({ ...now, value: panelsOf('trend'), made: true }))}>패널 바꾸기</button>
  </>;
}
const mount = async (store: FakeSavedViewStore) => {
  window.history.replaceState(null, '', '/?scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO');
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} savedViews={store}><Screen /><GlobalContextBar /><ToastProbe /></PlatformProvider></I18nProvider>);
  await waitFor(() => expect(scopeStatus).toBe('valid'));
};

type Write = 'save' | 'setVisibility' | 'requestOfficial';
/** The next `write` meets `fault`; the ones after it are answered as usual. */
function onNext(store: FakeSavedViewStore, write: Write, fault: (send: () => Promise<unknown>) => Promise<unknown>) {
  const real = store[write] as (...args: unknown[]) => Promise<unknown>;
  Object.assign(store, { [write]: async (...args: unknown[]) => {
    Object.assign(store, { [write]: real });
    // The list that the save asked for is read before this write lands, so only a later read can show it.
    if (write !== 'save') await new Promise(done => setTimeout(done, 20));
    return fault(() => real(...args));
  } });
}
const noAnswer = (form: Form) => {
  if (form === 'throw') throw new Error('connection lost');
  return { ok: false, reason: 'unavailable' };
};
/** The next `write` is applied and its answer is lost. */
const loseNext = (store: FakeSavedViewStore, write: Write, form: Form) => onNext(store, write, async send => {
  expect(await send()).toMatchObject({ ok: true });
  return noAnswer(form);
});
const settle = (ms = 0) => act(async () => { await new Promise(done => setTimeout(done, ms)); });
const made = (store: FakeSavedViewStore) => [...store.rows.values()].filter(view => view.id !== picked.id && view.id !== conditions.id);
/** Another tab stores the new view again. */
const change = (store: FakeSavedViewStore, next: object) => {
  const [view] = made(store);
  if (!view) throw new Error('the new view is not stored');
  store.rows.set(view.id, { ...view, ...next, version: view.version + 1 } as SavedView);
};
const selector = () => screen.getByRole('button', { name: /^저장된 뷰:/, hidden: true });
const toasts = () => Array.from(screen.getByRole('list', { name: 'toasts', hidden: true }).querySelectorAll('li'), li => li.textContent ?? '');
const rowOf = (name: string) => ({ name: new RegExp(`^${name}(?!.* 동작$)`) });
const saveDialog = () => within(screen.getByRole('dialog', { name: '뷰 저장' }));
const sharePicker = () => within(screen.getByRole('dialog', { name: '공유 대상' }));
const pressSave = (user: User) => user.click(saveDialog().getByRole('button', { name: '저장' }));
const pressShare = (user: User) => user.click(sharePicker().getByRole('button', { name: '공유 대상 저장' }));
const alertText = async () => (await within(screen.getByRole('dialog')).findByRole('alert')).textContent ?? '';
const noDialog = async () => { await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); await settle(); };
/** The first try was answered: the step says something, or it is over. */
const answered = () => waitFor(() => { const dialog = screen.queryByRole('dialog'); if (dialog) within(dialog).getByRole('alert'); });
/** The rows of the open selector with this name, as the person reads them. */
async function listed(user: User, name = NAME) {
  await user.click(selector());
  await screen.findByRole('button', rowOf(picked.name));
  const rows = screen.queryAllByRole('button', rowOf(name)).map(row => row.textContent ?? '');
  await user.keyboard('{Escape}');
  return rows;
}
async function openSave(user: User, name = NAME, share = false) {
  await user.click(screen.getByRole('button', { name: '저장' }));
  await user.click(await screen.findByRole('menuitem', { name: '새 뷰로 저장' }));
  await screen.findByRole('dialog', { name: '뷰 저장' });
  await fill(user, name, share);
}
async function fill(user: User, name: string, share: boolean) {
  await user.type(saveDialog().getByLabelText('뷰 이름'), name);
  if (!share) return;
  await user.click(saveDialog().getByRole('radio', { name: /공유 대상 지정/ }));
  await pressSave(user);
  await screen.findByRole('dialog', { name: '공유 대상' });
  await user.click(await sharePicker().findByRole('checkbox', { name: '야간조 (2명)' }));
}
/** The save dialog (or its share step) is filled in. `waiting`: a pick waits for it («새 뷰로 저장하고 이동»). */
async function start({ share = false, waiting = false } = {}) {
  const user = userEvent.setup();
  const store = createFakeSavedViewStore([picked, conditions]);
  store.groups = GROUPS;
  store.searchPeople = async () => [{ userId: 'u7', displayName: '김민준', affiliation: '' }, { userId: 'u8', displayName: '이서연', affiliation: '' }];
  await mount(store);
  if (!waiting) { await openSave(user, NAME, share); return { user, store }; }
  await user.click(selector());
  await user.click(await screen.findByRole('button', rowOf(conditions.name)));
  await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${conditions.name}`));
  await user.click(screen.getByRole('button', { name: '패널 바꾸기' }));
  await user.click(selector());
  await user.click(await screen.findByRole('button', rowOf(picked.name)));
  await user.click(await screen.findByRole('button', { name: '새 뷰로 저장하고 이동' }));
  await screen.findByRole('dialog', { name: '뷰 저장' });
  await fill(user, NAME, share);
  return { user, store };
}
const expectSwitched = () => waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${picked.name}`));
const discard = async (user: User) => {
  await user.click(saveDialog().getByRole('button', { name: '취소' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /버리/ }));
  await noDialog();
};
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', 'false');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe.each(FORMS)('case 1: the first save is stored and its answer lost (%s)', form => {
  it.each([
    ['save dialog', {}],
    ['share step', { share: true }],
    ['a pick waits', { waiting: true }],
    ['a pick waits for the share step', { share: true, waiting: true }],
  ])('%s: a second press does not store the view twice, and the first error says outcome is unknown', async (_name, how) => {
    const { user, store } = await start(how);
    loseNext(store, 'save', form);
    const press = 'share' in how ? pressShare : pressSave;
    await press(user);
    await answered();
    const text = await alertText();
    expect(text).toBe(UNKNOWN);
    expect(text).not.toContain('저장하지 못했습니다');
    await press(user);
    await noDialog();
    if ('waiting' in how && how.waiting) await expectSwitched();
    expect(made(store).map(view => view.name)).toEqual([NAME]);
    if ('share' in how && how.share) {
      expect(made(store)).toMatchObject([{ name: NAME, visibility: SHARED }]);
      expect(toasts()).toEqual([SHARE_DONE]);
    } else {
      expect(toasts()).toEqual([`"${NAME}" 뷰를 저장했습니다.`]);
    }
  }, 15_000);

  it('another name on the second try: stores both views, and the first is already in the list', async () => {
    const { user, store } = await start();
    loseNext(store, 'save', form);
    await pressSave(user);
    expect(await alertText()).toBe(UNKNOWN);
    await user.type(saveDialog().getByLabelText('뷰 이름'), ' 2');
    await pressSave(user);
    await noDialog();
    expect(made(store).map(view => view.name)).toEqual([NAME, `${NAME} 2`]);
    expect(await listed(user, NAME)).toHaveLength(2);
  }, 15_000);

  it('dialog closed: the list shows the stored view before the save is started anew', async () => {
    const { user, store } = await start();
    loseNext(store, 'save', form);
    await pressSave(user);
    expect(await alertText()).toBe(UNKNOWN);
    await discard(user);
    expect(made(store)).toHaveLength(1);
    expect(await listed(user)).toHaveLength(1);
  }, 15_000);

  it.each([
    ['save dialog', false],
    ['share step', true],
  ])('%s: a repeat answered invalid/not-found shows savedViewGone and the next press saves a new view', async (_name, share) => {
    const { user, store } = await start({ share });
    loseNext(store, 'save', form);
    const press = share ? pressShare : pressSave;
    await press(user);
    expect(await alertText()).toBe(UNKNOWN);
    const [first] = made(store);
    expect(first).toBeDefined();
    store.rows.delete(first!.id);
    await press(user);
    expect(await alertText()).toBe(GONE);
    expect(made(store)).toEqual([]);
    await press(user);
    await noDialog();
    expect(made(store)).toHaveLength(1);
    expect(made(store)[0]?.id).not.toBe(first!.id);
    if (share) expect(made(store)[0]?.visibility).toEqual(SHARED);
  }, 15_000);

  it.each([
    ['save dialog', false],
    ['share step', true],
  ])('%s: a repeat that returns a copy with other panels leaves screen panels unsaved and skips the waiting switch', async (_name, share) => {
    const { user, store } = await start({ share, waiting: true });
    const press = share ? pressShare : pressSave;
    loseNext(store, 'save', form);
    await press(user);
    expect(await alertText()).toBe(UNKNOWN);
    change(store, { panels: panelsOf('theirs') });
    await press(user);
    await noDialog();
    expect(selector()).not.toHaveAccessibleName(`저장된 뷰: ${picked.name}`);
    expect(screen.getByText('패널: trend')).toBeInTheDocument();
    expect(made(store)).toHaveLength(1);
  }, 15_000);

  it.each([
    ['shared with a group', { visibility: SHARED }, GROUP_FACT, ['setVisibility']],
    ['waiting for official approval', { approval: 'pending' }, `${REQUEST_FACT} «나만»으로 바꾸면 공식 등록 신청이 취소됩니다.`, ['withdraw']],
  ] as const)('share step «나만» after lost first save asks before changing when stored view is %s', async (_label, intervening, promptText, expectedWrites) => {
    const { user, store } = await start({ share: true });
    loseNext(store, 'save', form);
    await pressShare(user);
    expect(await alertText()).toBe(UNKNOWN);
    change(store, intervening);
    await user.click(sharePicker().getByRole('radio', { name: '나만' }));
    const writesBefore = store.calls.length;
    await pressShare(user);
    const confirmDialog = await screen.findByRole('alertdialog', { name: '«나만»으로 바꿀까요?' });
    expect(confirmDialog).toHaveTextContent(promptText);
    expect(store.calls.slice(writesBefore)).toEqual(['save']);
    await user.click(within(confirmDialog).getByRole('button', { name: '«나만»으로 바꾸기' }));
    await noDialog();
    expect(made(store)).toMatchObject([{ name: NAME, visibility: { kind: 'private' }, approval: 'none' }]);
    expect(store.calls.slice(writesBefore)).toEqual(['save', ...expectedWrites]);
    expect(toasts()).toEqual([`"${NAME}" 뷰는 이제 나만 볼 수 있습니다.`]);
  }, 15_000);
});

describe.each(FORMS)('the share is stored and its answer lost (%s)', form => {
  it('the list shows the group once the step is closed, by the person or by its own end', async () => {
    const { user, store } = await start({ share: true });
    loseNext(store, 'setVisibility', form);
    await pressShare(user);
    await answered();
    if (screen.queryByRole('dialog')) await user.click(sharePicker().getByRole('button', { name: '취소' }));
    await noDialog();
    expect(made(store)).toMatchObject([{ visibility: SHARED }]);
    expect((await listed(user))[0]).toContain('야간조');
  }, 15_000);
});

describe.each(FORMS)('the official request is stored and its answer lost, then the view is shared with a group (%s)', form => {
  // A step that settles the lost request itself says so and ends. One that could not read the store then goes on, and names the request at the share.
  it.each([
    ['can be read', false, [REQUEST_DONE]],
    ['cannot be read at first', true, [`${UNREAD} ${AGAIN}`, `${SHARE_FAILED} ${CONFLICT} ${REQUEST_FACT}`, `${SHARE_DONE} ${REQUEST_FACT}`]],
  ])('the person is told of the request (the store %s)', async (_name, unread, texts) => {
    const { user, store } = await start({ share: true, waiting: true });
    store.failGet = unread;
    await user.click(sharePicker().getByRole('radio', { name: '공식 신청' }));
    loseNext(store, 'requestOfficial', form);
    await pressShare(user);
    await answered();
    store.failGet = false;
    const said = screen.queryAllByRole('alert').map(alert => alert.textContent ?? '');
    if (screen.queryByRole('dialog')) await user.click(sharePicker().getByRole('radio', { name: '그룹' }));
    for (let press = 0; press < 3 && screen.queryByRole('dialog'); press += 1) {
      await pressShare(user);
      await settle(50);
      const alert = screen.queryByRole('alert');
      if (alert) said.push(alert.textContent ?? '');
    }
    await noDialog();
    expect([...said, ...toasts()]).toEqual(texts);
    expect(made(store)).toMatchObject([{ approval: 'pending' }]);
    await expectSwitched();
  }, 15_000);
});

const PERSON = { visibility: { kind: 'people', userIds: ['u7'] } };
/** What each way to share writes, what is stored once it is applied, how the list and the success text show it, and what another tab stores instead. */
const MODES = {
  people: { write: 'setVisibility', applied: PERSON, row: '1명', done: SHARE_DONE, other: { visibility: SHARED }, otherRow: '야간조', otherFact: GROUP_FACT },
  groups: { write: 'setVisibility', applied: { visibility: SHARED }, row: '야간조', done: SHARE_DONE, other: PERSON, otherRow: '1명', otherFact: PERSON_FACT },
  official: { write: 'requestOfficial', applied: { visibility: { kind: 'private' }, approval: 'pending' }, row: '승인 대기', done: REQUEST_DONE, other: PERSON, otherRow: '1명', otherFact: PERSON_FACT },
} as const;
type Mode = keyof typeof MODES;
const choose = async (user: User, mode: Mode) => {
  if (mode === 'official') await user.click(sharePicker().getByRole('radio', { name: '공식 신청' }));
  if (mode !== 'people') return;
  await user.click(sharePicker().getByRole('radio', { name: '사람 지정' }));
  await user.type(sharePicker().getByLabelText('사람 검색'), '김');
  await user.click(await sharePicker().findByRole('checkbox', { name: /김민준/ }));
};
/** A pick waits for the share step, which is filled in for `mode`. */
async function sharing(mode: Mode) {
  const { user, store } = await start({ share: true, waiting: true });
  await choose(user, mode);
  return { user, store };
}
/** The step stays and says `text`. Closing it keeps the screen: the waiting switch does not happen. */
async function expectStays(user: User, text: string) {
  await waitFor(() => expect(sharePicker().getByRole('alert').textContent).toBe(text));
  await user.click(sharePicker().getByRole('button', { name: '취소' }));
  await noDialog();
  expect(toasts()).toEqual([]);
  expect(selector()).not.toHaveAccessibleName(`저장된 뷰: ${picked.name}`);
  expect(screen.getByText('패널: trend')).toBeInTheDocument();
}

describe.each(['people', 'groups', 'official'] as const)('what is said after a failed share comes from the store (%s)', mode => {
  const failed = mode === 'official' ? REQUEST_FAILED : SHARE_FAILED;
  const { write, applied, row, done, other, otherRow, otherFact } = MODES[mode];
  const untouched = { version: 1, visibility: { kind: 'private' }, approval: 'none' };

  it.each(FORMS)('lost and applied (%s): the step ends as done, and the switch happens', async form => {
    const { user, store } = await sharing(mode);
    loseNext(store, write, form);
    await pressShare(user);
    await expectSwitched();
    await noDialog();
    expect(toasts()).toEqual([done]);
    expect(made(store)).toMatchObject([{ version: 2, ...applied }]);
    expect(store.calls).toEqual(['save', write]);
    expect((await listed(user))[0]).toContain(row);
  }, 15_000);

  type Case = { fault: (store: FakeSavedViewStore, send: () => Promise<unknown>) => Promise<unknown>; text: string; stored: object | null; row: string | null };
  it.each<[string, Case]>([
    ['refused with nothing changed', { fault: async () => ({ ok: false, reason: 'forbidden' }), text: `${failed} ${FORBIDDEN} ${PRIVATE_FACT}`, stored: untouched, row: '나만' }],
    ...FORMS.map((form): [string, Case] => [`lost and not applied (${form})`, { fault: async () => noAnswer(form), text: `${failed} ${AGAIN} ${PRIVATE_FACT}`, stored: untouched, row: '나만' }]),
    ['conflict with another state', { fault: async (store, send) => { change(store, other); return send(); }, text: `${failed} ${CONFLICT} ${otherFact}`, stored: { version: 2, ...other }, row: otherRow }],
    ['gone', { fault: async (store, send) => { store.rows.delete(made(store)[0]?.id ?? ''); return send(); }, text: GONE, stored: null, row: null }],
    ['denied', { fault: async (store, send) => { await send(); store.denied.add(made(store)[0]?.id ?? ''); return noAnswer('unavailable'); }, text: `${UNREAD} ${FORBIDDEN}`, stored: { version: 2, ...applied }, row }],
    ['the read fails', { fault: async (store, send) => { await send(); store.failGet = true; return noAnswer('unavailable'); }, text: `${UNREAD} ${AGAIN}`, stored: { version: 2, ...applied }, row }],
  ])('%s: the step stays, and the switch does not happen', async (_name, { fault, text, stored, row }) => {
    const { user, store } = await sharing(mode);
    onNext(store, write, send => fault(store, send));
    await pressShare(user);
    await expectStays(user, text);
    expect(store.calls.filter(call => call === 'save')).toHaveLength(1);
    expect(store.calls.filter(call => call !== 'save' && call !== write)).toEqual([]);
    expect(store.calls.length).toBeLessThanOrEqual(2);
    expect(made(store)).toMatchObject(stored ? [stored] : []);
    const rows = await listed(user);
    expect(rows).toHaveLength(row === null ? 0 : 1);
    if (row !== null) expect(rows[0]).toContain(row);
  }, 15_000);

  it('answered by the store: nothing is read again', async () => {
    const { user, store } = await sharing(mode);
    const get = vi.spyOn(store, 'get');
    await pressShare(user);
    await expectSwitched();
    expect(toasts()).toEqual([done]);
    // The switch itself reads the picked view.
    expect(get.mock.calls.filter(([id]) => id === made(store)[0]?.id)).toEqual([]);
  }, 15_000);

  it('lost and applied on a copy with other panels: done, without the switch (#4755)', async () => {
    const { user, store } = await sharing(mode);
    onNext(store, write, async send => { await send(); change(store, { panels: panelsOf('theirs') }); return noAnswer('unavailable'); });
    await pressShare(user);
    await noDialog();
    expect(toasts()).toEqual([done]);
    expect(selector()).not.toHaveAccessibleName(`저장된 뷰: ${picked.name}`);
    expect(screen.getByText('패널: trend')).toBeInTheDocument();
  }, 15_000);

  it('the next press goes at the version just read', async () => {
    const { user, store } = await sharing(mode);
    onNext(store, write, async () => { change(store, { context: { roomNames: ['ETCH'] } }); return noAnswer('unavailable'); });
    await pressShare(user);
    await waitFor(() => expect(sharePicker().getByRole('alert').textContent).toBe(`${failed} ${AGAIN} ${PRIVATE_FACT}`));
    await pressShare(user);
    await expectSwitched();
    expect(toasts()).toEqual([done]);
    expect(made(store)).toMatchObject([{ version: 3, ...applied }]);
  }, 15_000);
});

describe.each(['people', 'groups'] as const)('a request that waits is named with a share to %s', mode => {
  const { applied, other, otherFact } = MODES[mode];
  const pending = { approval: 'pending' };

  it('when the lost share is found in place', async () => {
    const { user, store } = await sharing(mode);
    onNext(store, 'setVisibility', async send => { await send(); change(store, pending); return noAnswer('unavailable'); });
    await pressShare(user);
    await expectSwitched();
    expect(toasts()).toEqual([`${SHARE_DONE} ${REQUEST_FACT}`]);
    expect(made(store)).toMatchObject([{ ...applied, ...pending }]);
  }, 15_000);

  it('when the share failed: alone, or after who the view is shared with', async () => {
    const { user, store } = await sharing(mode);
    onNext(store, 'setVisibility', async () => { change(store, pending); return noAnswer('unavailable'); });
    await pressShare(user);
    await waitFor(() => expect(sharePicker().getByRole('alert').textContent).toBe(`${SHARE_FAILED} ${AGAIN} ${REQUEST_FACT}`));
    onNext(store, 'setVisibility', send => { change(store, other); return send(); });
    await pressShare(user);
    await expectStays(user, `${SHARE_FAILED} ${CONFLICT} ${otherFact} ${REQUEST_TOO}`);
  }, 15_000);

  it('and once the view is official, only that is said', async () => {
    const { user, store } = await sharing(mode);
    onNext(store, 'setVisibility', send => { change(store, { visibility: { kind: 'official' }, approval: 'approved' }); return send(); });
    await pressShare(user);
    await expectStays(user, `"${NAME}" 뷰는 공식 뷰로 등록되어 있어 여기서 공유 대상을 바꿀 수 없습니다.`);
  }, 15_000);
});

it('an official request that was granted meanwhile counts as done', async () => {
  const { user, store } = await sharing('official');
  onNext(store, 'requestOfficial', async send => { await send(); change(store, { visibility: { kind: 'official' }, approval: 'approved' }); return noAnswer('unavailable'); });
  await pressShare(user);
  await expectSwitched();
  expect(toasts()).toEqual([REQUEST_DONE]);
}, 15_000);

describe('an official request that was submitted and then rejected', () => {
  const rejected = { visibility: { kind: 'private' }, approval: 'rejected' };
  const reject = async (store: FakeSavedViewStore) => {
    const [view] = made(store);
    if (!view) throw new Error('the new view is not stored');
    expect(await store.decide(view.id, 'reject', '이름을 고치세요', { expectedVersion: view.version })).toMatchObject({ ok: true });
  };
  const expectSaid = (text: string) => waitFor(() => expect(sharePicker().getByRole('alert').textContent).toBe(text));
  /** The request is applied and rejected before its answer is lost, and the picker says so. */
  async function submittedAndRejected(form: Form) {
    const { user, store } = await sharing('official');
    onNext(store, 'requestOfficial', async send => { await send(); await reject(store); return noAnswer(form); });
    await pressShare(user);
    await expectSaid(`${REQUEST_REJECTED} ${PRIVATE_FACT}`);
    return { user, store };
  }

  it.each(FORMS)('before the store is read (%s): the step stays and says it was rejected, not that it could not be asked', async form => {
    const { user, store } = await submittedAndRejected(form);
    expect(sharePicker().getByRole('radio', { name: '공식 신청' })).toBeChecked();
    await expectStays(user, `${REQUEST_REJECTED} ${PRIVATE_FACT}`);
    expect(store.calls).toEqual(['save', 'requestOfficial', 'decide']);
    expect(made(store)).toMatchObject([{ version: 3, ...rejected }]);
    const rows = await listed(user);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('나만');
    expect(rows[0]).not.toContain('승인 대기');
  }, 15_000);

  it('after a read that failed: the next press says it, and the one after that asks again', async () => {
    const { user, store } = await sharing('official');
    onNext(store, 'requestOfficial', async send => { await send(); store.failGet = true; return noAnswer('unavailable'); });
    await pressShare(user);
    await expectSaid(`${UNREAD} ${AGAIN}`);
    store.failGet = false;
    await reject(store);
    await pressShare(user);
    await expectSaid(`${REQUEST_REJECTED} ${PRIVATE_FACT}`);
    expect(toasts()).toEqual([]);
    expect(made(store)).toMatchObject([{ version: 3, ...rejected }]);
    await pressShare(user);
    await expectSwitched();
    expect(toasts()).toEqual([REQUEST_DONE]);
    expect(made(store)).toMatchObject([{ version: 4, approval: 'pending' }]);
    expect((await listed(user))[0]).toContain('승인 대기');
  }, 15_000);

  it('and the next request that does not reach the store reads as not asked, not as rejected again', async () => {
    const { user, store } = await submittedAndRejected('unavailable');
    onNext(store, 'requestOfficial', async () => noAnswer('unavailable'));
    await pressShare(user);
    await expectStays(user, `${REQUEST_FAILED} ${AGAIN} ${PRIVATE_FACT}`);
    expect(made(store)).toMatchObject([{ version: 3, ...rejected }]);
    expect((await listed(user))[0]).toContain('나만');
  }, 15_000);
});

it('names the view as another tab renamed it, once and the same in every sentence', async () => {
  const { user, store } = await sharing('groups');
  onNext(store, 'setVisibility', send => { change(store, { name: '바뀐 이름' }); return send(); });
  await pressShare(user);
  await expectStays(user, `"바뀐 이름" 뷰는 저장했지만 공유 대상은 바꾸지 못했습니다. ${CONFLICT} "바뀐 이름" 뷰는 지금 나만 볼 수 있습니다.`);
}, 15_000);
