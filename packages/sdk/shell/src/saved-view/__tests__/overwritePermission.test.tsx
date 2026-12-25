import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MenuViewPanels } from '@ap/contracts';
import { createRegistry, useSavedViewPanels, useSavedViewSupport } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { testAdapter, testSavedView as viewOf } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { GROUPS, L1, baseSupport, holdableStore, menu, mountScreen, period, pick, prepareScreen, registry, resetScreen, row, selector, session, settle, startShare, toasts } from './test-support';

/*
 * Who allows an overwrite of a newer copy, and what a new view is made of after a renewal (#4745). «today» records what the screen does before the fix;
 * «wanted» is DECISION-4745. The wording of the wanted question is open, so it is found by its role and by what it must name.
 */
beforeEach(prepareScreen);
afterEach(resetScreen);

const TIMEOUT = 15_000;
const LOADED = /저장본을 불러왔습니다/;
const LIST_FAILED = '뷰 목록을 불러오지 못했습니다.';

const panelsOf = (...ids: string[]): MenuViewPanels => ({ version: 1, instances: ids.map(id => ({ id, source: { kind: 'declared', panel: id }, inputs: [], outputs: [] })) });
type MenuView = Extract<ReturnType<typeof viewOf>, { kind: 'menu-view' }>;
const viewWith = (over: Partial<MenuView>) => viewOf({ ...L1, panels: panelsOf('first'), savedScopeId: 'MEM', ...over } as never) as MenuView;
const mine = viewWith({});
const other = viewWith({ id: 'l2', name: '둘째 뷰' });
const unreadable = viewWith({ panels: null, panelsUnreadable: true });
/** What another window stored over `view`: one more version, with a chart this screen has not got. */
const savedElsewhere = (view: MenuView, by = 1): MenuView => ({ ...view, version: view.version + by, ...(view.panelsUnreadable ? {} : { panels: panelsOf('first', `theirs-${by}`) }) });

let platform: ReturnType<typeof useHostPlatform>;
/** As HW Time: panels are added one by one, and a renewed session starts them over until the view hands its own out again. */
function Panels() {
  useSavedViewSupport(baseSupport);
  platform = useHostPlatform();
  const { revision } = platform;
  const start = (value: MenuViewPanels | null) => ({ value, made: false, revision, lifetime: {} });
  const [state, setState] = useState(() => start(null));
  if (state.revision !== revision) setState(start(null));
  useSavedViewPanels({
    value: state.value, lifetime: state.lifetime, unsaved: state.made ? 'easy' : null,
    onOpen: outcome => setState(start(outcome === 'unreadable' ? null : outcome as MenuViewPanels | null)),
    onViewIdChange: (_id, saved) => { if (saved) setState(now => ({ ...now, made: false })); },
  });
  const shown = state.value?.instances.map(({ id }) => id) ?? [];
  return <>
    <p>패널: {shown.join() || '선언'}</p>
    {['trend', 'table'].map(id => <button key={id} type="button" onClick={() => setState(now => ({ ...now, made: true, value: panelsOf(...shown, id) }))}>{id} 추가</button>)}
  </>;
}
const shows = (...ids: string[]) => screen.findByText(`패널: ${ids.join() || '선언'}`);

type User = ReturnType<typeof userEvent.setup>;
/** `view` is open with its own panels on screen. */
async function open(view = mine, { scopeId = 'MEM' } = {}) {
  const user = userEvent.setup();
  const { store, net } = holdableStore([view, other]);
  store.groups = GROUPS;
  const listeners = new Set<() => void>();
  // The main screen itself holds the open view, so a renewal does not mount it anew.
  const menus = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [menu('home', '/', { savedViews: undefined, savedViewSupport: baseSupport, query: { mode: 'apply', autoApplyDefault: true } })] });
  mountScreen(store, `/?scopeId=${scopeId}&${period}`, <><Panels /><GlobalContextBar /></>, menus,
    testAdapter({ session: () => session, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } }));
  await waitFor(() => expect(platform.scope.status).toBe('valid'));
  await user.click(selector());
  await pick(user, view.name);
  await waitFor(() => expect(selector()).toHaveAccessibleName(`저장된 뷰: ${view.name}`));
  await settle();
  return {
    user, store, net,
    /** The session is renewed, as when its version changes on the server; the user and the access stay. */
    renew: async () => {
      act(() => { listeners.forEach(listener => listener()); });
      await waitFor(() => expect(platform.scope.status).toBe('valid'));
      await settle();
    },
    stored: () => store.rows.get(view.id) as MenuView,
    /** The versions the overwrites of this view went out with. */
    sent: () => net.updates.filter(({ id }) => id === view.id).map(({ expectedVersion }) => expectedVersion),
  };
}
const add = (user: User, id: 'trend' | 'table') => user.click(screen.getByRole('button', { name: `${id} 추가` }));

type Route = 'menu' | 'dialog';
const ROUTES: Route[] = ['menu', 'dialog'];
const openSaveMenu = async (user: User, item: string) => {
  await user.click(screen.getByRole('button', { name: '저장' }));
  return screen.findByRole('menuitem', { name: item });
};
/** Presses Save over the open view, by the menu or by the dialog, which stays open through a refusal. Does not wait for held answers. */
async function save(user: User, route: Route = 'menu') {
  if (route === 'menu') await user.click(await openSaveMenu(user, '현재 뷰에 저장'));
  else {
    if (!screen.queryByRole('dialog', { name: /뷰/ })) {
      await user.click(await openSaveMenu(user, '새 뷰로 저장'));
      await user.click(within(await screen.findByRole('dialog', { name: '뷰 저장' })).getByRole('radio', { name: /현재 뷰 갱신/ }));
    }
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '저장' }));
  }
  await settle();
}
/** What the screen has told of the saves so far, wherever it says it. */
const told = () => [...toasts(), ...screen.queryAllByRole('alert', { hidden: true }).map(alert => alert.textContent)].join('\n');
const question = () => screen.queryByRole('alertdialog');
const answer = async (user: User, yes: boolean) => {
  const buttons = within(screen.getByRole('alertdialog')).getAllByRole('button').filter(({ textContent }) => textContent !== '닫기');
  await user.click(buttons.find(({ textContent }) => (textContent === '취소') !== yes)!);
  await settle();
};
/** The one question, which names the view, and whose refusal sends nothing. */
const expectQuestion = (view = mine) => {
  expect(screen.queryAllByRole('alertdialog')).toHaveLength(1);
  expect(question()).toHaveTextContent(view.name);
};

describe('case 1: the conflict answers under the discard question', () => {
  /** The save is on its way, another window won, and the person pressed Cancel: the question to discard is on top when the refusal arrives. */
  async function refusedUnderQuestion(list: 'before the discard' | 'after the discard') {
    const screenOf = await open();
    const { user, store, net } = screenOf;
    await add(user, 'trend');
    net.hold('answer', 'list');
    const theirs = savedElsewhere(mine);
    store.rows.set(mine.id, theirs);
    await save(user, 'dialog');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
    await screen.findByRole('button', { name: '버리기' });
    await net.release('answer');
    if (list === 'before the discard') await net.release('list');
    const hiddenNotice = { reachable: screen.queryByRole('alert'), said: told() };
    await user.click(screen.getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await net.release('list');
    return { ...screenOf, theirs, hiddenNotice };
  }
  const TIMINGS = ['before the discard', 'after the discard'] as const;

  it.each(TIMINGS)('today: the notice is only behind the question, and the next save writes over the newer copy unasked (list read %s)', async list => {
    const { user, stored, sent, theirs, hiddenNotice } = await refusedUnderQuestion(list);
    expect(hiddenNotice.said).toMatch(LOADED);
    expect(hiddenNotice.reachable).toBeNull();
    expect(toasts()).toEqual([]);
    expect(sent()).toEqual([mine.version]);
    expect(stored()).toEqual(theirs);
    await save(user);
    expect(question()).toBeNull();
    expect(sent()).toEqual([mine.version, theirs.version]);
    expect(stored()).toMatchObject({ version: theirs.version + 1, panels: panelsOf('first', 'trend') });
  }, TIMEOUT);

  it.each(TIMINGS)('wanted: the next save asks first, and only the answer writes over the newer copy (list read %s)', async list => {
    const { user, stored, sent, theirs } = await refusedUnderQuestion(list);
    await save(user);
    expect(stored()).toEqual(theirs);
    expectQuestion();
    await answer(user, false);
    expect(sent()).toEqual([mine.version]);
    await save(user);
    expectQuestion();
    await answer(user, true);
    expect(sent()).toEqual([mine.version, theirs.version]);
    expect(stored()).toMatchObject({ version: theirs.version + 1, panels: panelsOf('first', 'trend') });
  }, TIMEOUT);
});

describe('case 2: the changed copy is still being read, or could not be read', () => {
  async function refused(route: Route, read: 'running' | 'failed') {
    const screenOf = await open();
    const { user, store, net } = screenOf;
    await add(user, 'trend');
    const theirs = savedElsewhere(mine);
    store.rows.set(mine.id, theirs);
    net.hold('list');
    const { answered } = net.lists;
    await save(user, route);
    if (read === 'failed') { net.offline = true; await net.release('list'); }
    // Neither list has come back with the newer copy.
    expect(net.lists.answered).toBe(answered);
    expect(told()).not.toBe('');
    return { ...screenOf, theirs };
  }
  const CASES = ROUTES.flatMap(route => (['running', 'failed'] as const).map(read => [route, read] as const));

  // The menu is not among them after a failed read: with no list it offers no save over the open view.
  const PRESSED = CASES.filter(([route, read]) => route === 'dialog' || read === 'running');
  it.each(PRESSED)('today: it says the changed copy was loaded, and the next save is sent at the old version and refused (%s, read %s)', async (route, read) => {
    const { user, stored, sent, theirs } = await refused(route, read);
    expect(told()).toMatch(LOADED);
    await save(user, route);
    expect(question()).toBeNull();
    expect(sent()).toEqual([mine.version, mine.version]);
    expect(stored()).toEqual(theirs);
  }, TIMEOUT);

  /** The person reads the failure in the list and tries again, which brings the newer copy. */
  async function readAgain() {
    const screenOf = await refused('menu', 'failed');
    const { user, net } = screenOf;
    const notice = toasts().join();
    await user.click(selector());
    expect(await screen.findByText(LIST_FAILED)).toBeVisible();
    net.offline = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await settle();
    await user.keyboard('{Escape}');
    return { ...screenOf, notice };
  }

  it('today: the list says it could not be read while the notice says the copy was loaded, and after a retry the next save goes over it unasked', async () => {
    const { user, notice, stored, sent, theirs } = await readAgain();
    expect(notice).toMatch(LOADED);
    await save(user);
    expect(question()).toBeNull();
    expect(sent()).toEqual([mine.version, theirs.version]);
    expect(stored()).toMatchObject({ version: theirs.version + 1, panels: panelsOf('first', 'trend') });
  }, TIMEOUT);

  it('wanted: after a failed read and a retry the next save asks first', async () => {
    const { user, stored, sent, theirs } = await readAgain();
    await save(user);
    expect(stored()).toEqual(theirs);
    expectQuestion();
    await answer(user, true);
    expect(sent()).toEqual([mine.version, theirs.version]);
  }, TIMEOUT);

  it('today and wanted: after a failed read the menu offers no save over the view', async () => {
    const { user, sent } = await refused('menu', 'failed');
    await openSaveMenu(user, '새 뷰로 저장');
    expect(screen.queryByRole('menuitem', { name: '현재 뷰에 저장' })).toBeNull();
    expect(sent()).toEqual([mine.version]);
  }, TIMEOUT);

  it.each(ROUTES)('today: once a later read brings the copy, the next save goes over it unasked (%s)', async route => {
    const { user, net, stored, sent, theirs } = await refused(route, 'running');
    await net.release('list');
    await save(user, route);
    expect(question()).toBeNull();
    expect(sent()).toEqual([mine.version, theirs.version]);
    expect(stored()).toMatchObject({ version: theirs.version + 1, panels: panelsOf('first', 'trend') });
  }, TIMEOUT);

  it.each(CASES)('wanted: nothing says that the changed copy was loaded (%s, read %s)', async (route, read) => {
    const { stored, theirs } = await refused(route, read);
    expect(told()).not.toMatch(LOADED);
    expect(stored()).toEqual(theirs);
  }, TIMEOUT);

  it.each(ROUTES)('wanted: a save pressed while the copy is read sends nothing, and asks when the read ends (%s)', async route => {
    const { user, net, stored, sent, theirs } = await refused(route, 'running');
    await save(user, route);
    expect(sent()).toEqual([mine.version]);
    await net.release('list');
    expectQuestion();
    expect(stored()).toEqual(theirs);
    await answer(user, true);
    expect(sent()).toEqual([mine.version, theirs.version]);
  }, TIMEOUT);

  it('wanted: a save pressed in the dialog after the copy could not be read sends nothing and says why', async () => {
    const { user, stored, sent, theirs } = await refused('dialog', 'failed');
    await save(user, 'dialog');
    expect(sent()).toEqual([mine.version]);
    expect(told()).not.toMatch(LOADED);
    expect(told()).not.toBe('');
    expect(stored()).toEqual(theirs);
  }, TIMEOUT);
});

describe('case 3: «save as new view» after a renewal, before the panels of the view are back', () => {
  async function renewed(read: 'running' | 'failed') {
    const screenOf = await open();
    const { net, renew } = screenOf;
    if (read === 'running') net.hold('list'); else net.offline = true;
    await renew();
    await shows();
    return screenOf;
  }
  const copies = (rows: Iterable<unknown>) => ([...rows] as MenuView[]).filter(({ id }) => id !== mine.id && id !== other.id);
  /** A person's way to a private copy, as far as the screen lets them go. `beforeSubmit` happens while the named dialog is open. */
  async function saveCopy(user: User, beforeSubmit = async () => {}) {
    const item = await openSaveMenu(user, '새 뷰로 저장');
    if (item.getAttribute('aria-disabled') === 'true') { await user.keyboard('{Escape}'); return; }
    await user.click(item);
    await settle();
    const dialog = screen.queryByRole('dialog', { name: '뷰 저장' });
    if (!dialog) return;
    await user.type(within(dialog).getByLabelText('뷰 이름'), '복사본');
    await beforeSubmit();
    const submit = screen.queryByRole('dialog', { name: '뷰 저장' }) && within(screen.getByRole('dialog', { name: '뷰 저장' })).getByRole('button', { name: '저장' });
    if (submit) await user.click(submit);
    await settle();
  }
  /** The same with the share step. A step the screen no longer offers ends it. */
  async function shareCopy(user: User) {
    const item = await openSaveMenu(user, '새 뷰로 저장');
    const allowed = item.getAttribute('aria-disabled') !== 'true';
    await user.keyboard('{Escape}');
    if (!allowed) return;
    const picker = await startShare(user, '복사본').catch(() => null);
    if (picker) await user.click(within(picker).getByRole('button', { name: '공유 대상 저장' }));
    await settle();
  }
  const WAYS = [['private', saveCopy], ['share', shareCopy]] as const;
  const CASES = WAYS.flatMap(([way, copy]) => (['running', 'failed'] as const).map(read => [way, read, copy] as const));

  it.each(CASES)('today: a new view without the panels is stored (%s, read %s)', async (way, read, copy) => {
    const { user, store, stored } = await renewed(read);
    await copy(user);
    expect(store.calls).toEqual(way === 'share' ? ['save', 'setVisibility'] : ['save']);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: null }]);
    expect(stored()).toEqual(mine);
  }, TIMEOUT);

  it('today: a dialog opened too early stores no panels even when they are back on screen before it is sent', async () => {
    const { user, store, net } = await renewed('running');
    await saveCopy(user, async () => { await net.release('list'); await shows('first'); });
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: null }]);
  }, TIMEOUT);

  it.each(CASES)('wanted: no new view is ever stored without them (%s, read %s)', async (_way, read, copy) => {
    const { user, store, net } = await renewed(read);
    await copy(user);
    net.offline = false;
    await net.release('list');
    for (const made of copies(store.rows.values())) expect(made.panels).toEqual(mine.panels);
  }, TIMEOUT);

  it('wanted: a dialog opened too early does not store a view without them once they are back', async () => {
    const { user, store, net } = await renewed('running');
    await saveCopy(user, async () => { await net.release('list'); await shows('first'); });
    for (const made of copies(store.rows.values())) expect(made.panels).toEqual(mine.panels);
  }, TIMEOUT);

  it.each(WAYS)('today and wanted: once the panels are back a new view holds them (%s)', async (_way, copy) => {
    const { user, store, net } = await renewed('running');
    await net.release('list');
    await shows('first');
    await copy(user);
    expect(copies(store.rows.values())).toMatchObject([{ name: '복사본', panels: mine.panels }]);
  }, TIMEOUT);
});

describe('case 4: a write from before the renewal lands after the list was read', () => {
  const TIMINGS = ['the list was answered', 'the list was read, before its answer'] as const;
  /** «trend» was added and its save sent; the renewed screen has the panels of the older copy, and «trend» is only in the store. */
  async function landedLate(landed: typeof TIMINGS[number], reply: 'lost' | 'ok') {
    const screenOf = await open();
    const { user, net, renew, stored } = screenOf;
    await add(user, 'trend');
    net.hold('commit');
    await save(user);
    net.loseAnswers = reply === 'lost';
    if (landed !== 'the list was answered') net.hold('listAnswer');
    await renew();
    if (landed === 'the list was answered') await shows('first');
    await net.release('commit');
    net.loseAnswers = false;
    await net.release('listAnswer');
    await shows('first');
    const late = stored();
    expect(late).toMatchObject({ version: mine.version + 1, panels: panelsOf('first', 'trend') });
    await add(user, 'table');
    return { ...screenOf, late };
  }
  const CASES = TIMINGS.flatMap(landed => (['lost', 'ok'] as const).map(reply => [landed, reply] as const));

  it.each(CASES)('today: two saves later the chart that only the store holds is gone, unasked (landed after %s, reply %s)', async (landed, reply) => {
    const { user, sent, stored, late } = await landedLate(landed, reply);
    expect(told()).toBe('');
    await save(user);
    expect(told()).toMatch(LOADED);
    expect(stored()).toEqual(late);
    // The screen does not show the copy that it says was loaded.
    await shows('first', 'table');
    await save(user);
    expect(question()).toBeNull();
    expect(sent()).toEqual([mine.version, mine.version, late.version]);
    expect(stored()).toMatchObject({ version: late.version + 1, panels: panelsOf('first', 'table') });
  }, TIMEOUT);

  it.each(CASES)('wanted: the chart stays until a question that tells of it is answered (landed after %s, reply %s)', async (landed, reply) => {
    const { user, stored, late } = await landedLate(landed, reply);
    await save(user);
    if (!question()) await save(user);
    expect(stored()).toEqual(late);
    expectQuestion();
    // By its name or by how many charts of the stored copy go.
    expect(question()).toHaveTextContent(/trend|1개/);
    await answer(user, true);
    expect(stored()).toMatchObject({ version: late.version + 1, panels: panelsOf('first', 'table') });
  }, TIMEOUT);

  it('does not happen when the write lands before the list is read: its chart is on screen', async () => {
    const { user, net, renew, stored, sent } = await open();
    await add(user, 'trend');
    net.hold('commit', 'list');
    await save(user);
    net.loseAnswers = true;
    await renew();
    await net.release('commit');
    net.loseAnswers = false;
    await net.release('list');
    await shows('first', 'trend');
    await add(user, 'table');
    await save(user);
    expect(sent()).toEqual([mine.version, mine.version + 1]);
    expect(stored()).toMatchObject({ panels: panelsOf('first', 'trend', 'table') });
  }, TIMEOUT);
});

describe('the conditions of the decision', () => {
  /** A mark on another view is on its way: its answer rereads the list while a question is open. */
  async function markOther(user: User, net: ReturnType<typeof holdableStore>['net']) {
    net.hold('commit');
    await user.click(selector());
    await user.click(await screen.findByRole('button', { name: `${other.name} 동작` }));
    await user.click(await screen.findByRole('menuitem', { name: /내 메뉴/ }));
    await user.keyboard('{Escape}');
    await settle();
    // The mark has taken its gate; the saves after it are not held.
    return net.takeGate('commit');
  }

  /** The question about V2 is open when V3 is stored and the list tells of it. */
  async function thirdCopy() {
    const screenOf = await open(unreadable);
    const { user, store, net } = screenOf;
    const land = await markOther(user, net);
    await add(user, 'trend');
    store.rows.set(unreadable.id, savedElsewhere(unreadable));
    await save(user);
    await answer(user, true);
    await save(user);
    expect(question()).toBeInTheDocument();
    const third = savedElsewhere(unreadable, 2);
    store.rows.set(unreadable.id, third);
    const { answered } = net.lists;
    await land();
    expect(net.lists.answered).toBeGreaterThan(answered);
    expect(question()).toBeInTheDocument();
    return { ...screenOf, third };
  }

  it('1, today: an answer given after a third copy became known is still sent, at the second version', async () => {
    const { user, sent, stored, third } = await thirdCopy();
    await answer(user, true);
    expect(sent()).toEqual([1, 2]);
    expect(question()).toBeNull();
    expect(stored()).toEqual(third);
  }, TIMEOUT);

  it('1, wanted: that answer sends nothing, and the question is asked again for the third copy', async () => {
    const { user, sent, stored, third } = await thirdCopy();
    await answer(user, true);
    expect(sent()).toEqual([1]);
    expectQuestion(unreadable);
    expect(stored()).toEqual(third);
    await answer(user, true);
    expect(sent()).toEqual([1, 3]);
    expect(stored()).toMatchObject({ version: 4, panels: panelsOf('trend') });
  }, TIMEOUT);

  /** The same losses asked for the copy this screen opened, and again after another window stored a newer one. */
  async function askedTwice() {
    const screenOf = await open(unreadable, { scopeId: 'FDRY' });
    const { user, store } = screenOf;
    await add(user, 'trend');
    await save(user);
    const before = question()?.textContent ?? '';
    store.rows.set(unreadable.id, savedElsewhere(unreadable));
    await answer(user, true);
    await save(user);
    expect(screen.queryAllByRole('alertdialog')).toHaveLength(1);
    return { before, after: question()?.textContent ?? '' };
  }
  const REASONS = ['다른 Scope', '읽을 수 없는 패널 구성'];

  it('4, today: the question for the newer copy is word for word the earlier one', async () => {
    const { before, after } = await askedTwice();
    for (const reason of REASONS) expect(before).toContain(reason);
    expect(after).toBe(before);
  }, TIMEOUT);

  it('4, wanted: one question tells of the other Scope, the unreadable panels and the changed copy', async () => {
    const { before, after } = await askedTwice();
    for (const reason of REASONS) expect(after).toContain(reason);
    expect(after).not.toBe(before);
  }, TIMEOUT);

  /** Save pressed twice while the first is on its way; another window won before both. */
  async function pressedTwice() {
    const screenOf = await open();
    const { user, store, net } = screenOf;
    await add(user, 'trend');
    const theirs = savedElsewhere(mine);
    store.rows.set(mine.id, theirs);
    net.hold('commit');
    await save(user);
    await save(user);
    await net.release('commit');
    return { ...screenOf, theirs };
  }

  it('5, today: both presses are sent and both are refused', async () => {
    const { sent, stored, theirs } = await pressedTwice();
    expect(sent()).toEqual([mine.version, mine.version]);
    expect(toasts().filter(text => LOADED.test(text ?? ''))).toHaveLength(2);
    expect(question()).toBeNull();
    expect(stored()).toEqual(theirs);
  }, TIMEOUT);

  it('5, wanted: the second press is not sent after the first conflicts, and there is one question', async () => {
    const { user, sent, stored, theirs } = await pressedTwice();
    expect(sent()).toEqual([mine.version]);
    // The second press may ask by itself, or leave it to the next one.
    if (!question()) await save(user);
    expectQuestion();
    await answer(user, false);
    expect(question()).toBeNull();
    expect(sent()).toEqual([mine.version]);
    expect(stored()).toEqual(theirs);
  }, TIMEOUT);
});
