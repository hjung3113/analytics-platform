import { probe, group, split, address, first, side, dock, pushSides, addThird, shown, geometry, resize, seed, reviewer, MAIN_CARD_ID, FIRST_TAB_ID, SIDE_CARD_ID, ADDED_TAB_ID, recordDrawing, drawingLog, type Commit } from './test-support';
import { Profiler, useContext, useLayoutEffect } from 'react';
import { PlatformPageOneLineHead } from '@ap/components';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { LayoutNode, Sheet } from '../../tabs/layout/model';
import * as shell from '../../tabs/__tests__/test-support';
import { treeKeyOf } from '../../tabs/liveTabs';
import { resetLiveTabsForTests } from '../../tabs/liveTabsSession';
import { tabDockModule } from '../usePanes';

function watch(element: Element, attribute: string) {
  const oldValues: (string | null)[] = [];
  const add = (records: MutationRecord[]) => { oldValues.push(...records.map(record => record.oldValue)); };
  const observer = new MutationObserver(add);
  observer.observe(element, { attributes: true, attributeOldValue: true, attributeFilter: [attribute] });
  return () => { add(observer.takeRecords()); observer.disconnect(); return oldValues; };
}

it('reloads one screen without a dock or cover', async () => {
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  expect([first().hidden, dock(), document.querySelector('[data-pane-loading]')]).toEqual([false, null, null]);
});

it('reloads a 30% plain pair and keeps its width until the dock reports', async () => {
  seed({ ...split(group(['p0']), group(['s1'])), sizes: [30, 70] } as LayoutNode, ['s1']);
  const grip = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  expect(grip.getAttribute('aria-valuenow')).toBe('30');
  const stop = watch(grip, 'aria-valuenow');
  const basis = watch(document.querySelector('[data-board-window-area]')!, 'style');
  const hidden = watch(first(), 'hidden');
  await act(async () => { addThird(); });
  await waitFor(() => { expect(dock()).toBeTruthy(); });
  expect(stop()).toEqual([]);
  expect(basis().filter(value => value?.includes('--split-basis:') && !value.includes('* 0.3)'))).toEqual([]);
  expect(hidden()).toEqual([]);
});

it('a narrow reload only reports and mounts the working pane', async () => {
  geometry.width = 500;
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(probe.reports.length).toBeGreaterThan(0); });
  expect(probe.reports.map(shown)).toEqual(probe.reports.map(() => ['']));
  expect(side('s1').querySelector('input')).toBeNull();
  expect(side('s2').querySelector('input')).toBeNull();
});

it('Back after closing a maximized stacked side never hides the first screen', async () => {
  seed({ type: 'branch', dir: 'column', sizes: [50, 50], children: [group(['p0']), group(['s1'])] }, ['s1']);
  await waitFor(() => { expect(side('s1').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(side('s1').querySelector('[data-pane-maximize]')!);
  expect(first().hidden).toBe(true);
  await act(async () => { shell.main.closeSide('s1'); });
  expect(first().hidden).toBe(false);
  const stop = watch(first(), 'hidden');
  await shell.go(() => { history.back(); });
  expect(first().hidden).toBe(false);
  expect(stop()).not.toContain('');
});

it('a hidden dock keeps its wide places and maximized pane on return', async () => {
  const view = seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  view.rerender(shell.app(shell.session, { mode: 'hidden' }));
  resize(0);
  probe.reports.length = 0;
  view.rerender(shell.app(shell.session));
  expect(dock()).toBe(instance);
  expect(probe.reports[0]).toMatchObject({ '': { visible: true, lone: true } });
  expect(side('s1').hidden).toBe(true);
});

it.each([
  { before: 1208, after: 500, visible: [''], maximize: true },
  { before: 1208, after: 500, visible: [''], maximize: false },
  { before: 500, after: 1208, visible: ['', 's1', 's2'], maximize: false },
  { before: 1208, after: 0, visible: [''], maximize: true },
])('review reveal measures $after before the first report (was $before, maximized $maximize)', async ({ before, after, visible, maximize }) => {
  const review = reviewer();
  geometry.width = before;
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  if (maximize) fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const close = await review();
  const cards = ['s1', 's2'].flatMap(id => ['hidden', 'inert'].map(attr => watch(side(id), attr)));
  geometry.deferObserver = true;
  resize(0);
  geometry.width = after;
  probe.reports.length = 0;
  fireEvent.click(close);
  await waitFor(() => { expect(probe.reports.length).toBeGreaterThan(0); });
  expect(probe.reports.map(shown)).toEqual(probe.reports.map(() => visible));
  expect(probe.reports.map(places => places[''].lone)).toEqual(probe.reports.map(() => after !== 500));
  for (const stop of cards) expect(stop()).toEqual(after > 700 ? [''] : []);
  expect([first(), dock()!.querySelector('[data-tab-panel-id="p0"]')]).toContain(document.activeElement);
  if (after === 500) {
    expect(first().querySelector('[data-pane-maximize]')).toBeNull();
    resize(1208);
    expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, false, false]);
  }
});

it('switching tabs under review reports the destination arrangement', async () => {
  const review = reviewer();
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  await review();
  const from = history.state;
  const to = { ...from, apIdx: from.apIdx + 1, apTab: { ...from.apTab, tab: 'other' } };
  geometry.width = 500;
  geometry.deferObserver = true;
  probe.reports.length = 0;
  await act(async () => {
    history.pushState(to, '');
    window.dispatchEvent(new PopStateEvent('popstate', { state: to }));
  });
  expect(shell.main.tab).toBe('other');
  expect(screen.queryByRole('region', { name: '승인 검토' })).toBeNull();
  await waitFor(() => { expect(probe.reports.length).toBeGreaterThan(0); });
  expect(probe.reports.map(shown)).toEqual(probe.reports.map(() => ['']));
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, true, true]);
});

it('Back from a menu-less address remounts the dock without reusing maximized places', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s1').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  const instance = dock();
  fireEvent.click(side('s1').querySelector('[data-pane-maximize]')!);
  expect(first().hidden).toBe(true);
  await act(async () => { shell.host.navigate('/nowhere'); });
  expect(dock()).toBeNull();
  const stop = watch(first(), 'hidden');
  await shell.go(() => { history.back(); });
  expect(dock()).not.toBe(instance);
  expect(first().hidden).toBe(false);
  expect(stop()).not.toContain('');
});

it('the splitter follows the pointer and a condition change keeps the dock', async () => {
  seed(split(group(['p0']), group(['s1'])), ['s1']);
  const grip = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  grip.setPointerCapture = () => {};
  grip.hasPointerCapture = () => false;
  const move = (type: string, clientX: number) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX });
    Object.defineProperty(event, 'pointerId', { value: 7 });
    fireEvent(grip, event);
  };
  move('pointerdown', 600);
  for (const x of [630, 660, 690]) move('pointermove', x);
  move('pointerup', 690);
  expect(Number(grip.getAttribute('aria-valuenow'))).toBeGreaterThan(50);
  await act(async () => { addThird(); });
  await waitFor(() => { expect(dock()).toBeTruthy(); });
  const instance = dock();
  await act(async () => { shell.host.navigate('/mars/a?v=1&part=2'); });
  expect(dock()).toBe(instance);
});

it('closing to one group ends maximize without restarting the dock', async () => {
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2'], [group(['p0', 's1'])]);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  await act(async () => { shell.main.closeSide('s2'); });
  expect(dock()).toBe(instance);
  expect(first().querySelector('[data-pane-maximize]')).toBeNull();
  await act(async () => { addThird(); });
  await waitFor(() => { expect(side('s2')?.hidden).toBe(false); });
});

it('crossing the width limit ends maximize and a narrow tab selection shows that pane', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  resize(500);
  expect(first().querySelector('[data-pane-maximize]')).toBeNull();
  const stable = ['hidden', 'inert'].map(attr => watch(side('s2'), attr));
  await userEvent.click(dock()!.querySelector('[data-tab-panel-id="s1"]')!);
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([true, false, true]);
  for (const stop of stable) expect(stop()).toEqual([]);
  resize(1208);
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, false, false]);
});

it('a same-person session update keeps the maximized dock', async () => {
  const view = seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  view.rerender(shell.app({ ...shell.session }));
  shell.publish();
  expect(dock()).toBe(instance);
  expect(side('s2').hidden).toBe(true);
});

it('the restore button and Escape both bring back the dock places', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  expect(side('s2').hidden).toBe(true);
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  expect(side('s2').hidden).toBe(false);
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'a note' }), { key: 'Escape' });
  expect(side('s2').hidden).toBe(false);
});

it('keeps focus where the restored size button passes it', async () => {
  const outside = document.createElement('button');
  document.body.append(outside);
  try {
    seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
    await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
    const size = first().querySelector<HTMLButtonElement>('[data-pane-maximize]')!;
    fireEvent.click(size);
    const note = screen.getByRole('textbox', { name: 'a note' });
    act(() => { note.focus(); });
    const handOff = vi.fn(() => { outside.focus(); });
    size.addEventListener('focus', handOff, { once: true });

    fireEvent.keyDown(note, { key: 'Escape' });
    expect(side('s2')).toBeVisible();
    expect(handOff).toHaveBeenCalledOnce();
    expect(document.activeElement === outside).toBe(true);
  } finally {
    outside.remove();
  }
});

it.each(['opening', 'choosing'] as const)('ends maximize without focusing its old size button when %s another pane', async action => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  const size = await within(side('s2')).findByRole('button', { name: '최대화' });
  fireEvent.click(size);
  expect(first()).not.toBeVisible();
  const refocused = vi.fn();
  side('s2').addEventListener('focusin', refocused);

  if (action === 'opening') expect(await shell.beside('a')).toBe(true);
  else await act(async () => { shell.main.sideFocus.ask('s1'); });

  const destination = action === 'opening' ? shell.main.sides.find(({ id }) => id !== 's1' && id !== 's2')!.id : 's1';
  expect(side(destination)).toHaveFocus();
  expect(first()).toBeVisible();
  expect(refocused).not.toHaveBeenCalled();
});

it('leaves no size-button focus for Back or the next pane choice after a refused restore', async () => {
  const { size } = await wideFocusFixture();
  fireEvent.click(size);
  expect(first()).not.toBeVisible();
  probe.holdList = true;
  await act(async () => { shell.main.closeSide('s2'); });
  expect(probe.releaseList).toBeTypeOf('function');
  expect(size).toHaveAccessibleName('원래 크기로');
  const note = within(side('s3')).getByRole('textbox');
  act(() => { note.focus({ preventScroll: true }); });
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  fireEvent(note, escape);
  expect(escape.defaultPrevented).toBe(true);
  expect(size).toHaveAccessibleName('원래 크기로');
  expect(note).toHaveFocus();
  const refocused = vi.fn();
  side('s3').addEventListener('focusin', refocused);

  probe.holdList = false;
  await shell.go(() => { history.back(); });
  expect(note).toHaveFocus();
  await act(async () => { shell.main.sideFocus.ask('s1'); });
  expect(side('s1')).toHaveFocus();
  expect(first()).toBeVisible();
  expect(refocused).not.toHaveBeenCalled();
});

it('a narrow grouped pair mounts only the working screen even when the saved tree fronts its side', async () => {
  geometry.width = 500;
  seed(group(['p0', 's1'], 's1'), ['s1'], undefined, 's1');
  await screen.findByRole('textbox', { name: 'a note' });
  expect(probe.reports[0] && shown(probe.reports[0])).toEqual(['']);
  expect(side('s1').querySelector('input')).toBeNull();
});

it.each([1208, 500])('opening a fourth pane keeps the current group in front at width %i', async widthInTest => {
  geometry.width = widthInTest;
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  if (widthInTest > 700) fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  const stop = [first(), side('s1'), side('s2')].flatMap(card => ['hidden', 'inert'].map(attr => watch(card, attr)));
  await act(async () => { pushSides([...shell.main.sides, { id: 's3', screen: address('b-detail') }]); });
  expect(dock()).toBe(instance);
  expect(side('s3').hidden).toBe(true);
  expect(side('s3').querySelector('input')).toBeNull();
  for (const changes of stop) expect(changes()).toEqual([]);
});

it('closing the maximized pane ends maximize and exposes the remaining places', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2']), group(['s3'])), ['s1', 's2', 's3']);
  await waitFor(() => { expect(side('s3').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(side('s3').querySelector('[data-pane-maximize]')!);
  expect(first().hidden).toBe(true);
  await act(async () => { shell.main.closeSide('s3'); });
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, false, false]);
});

it('a request draws the requested tab while the list report is held', async () => {
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  const stable = ['hidden', 'inert'].map(attr => watch(side('s2'), attr));
  probe.holdList = true;
  await act(async () => { shell.main.sideFocus.ask('s1'); });
  expect(side('s1').hidden).toBe(false);
  expect(shell.main.focusRequest?.place).toBe('side:s1');
  const front = ['hidden', 'inert'].map(attr => watch(side('s1'), attr));
  expect(probe.releaseList).toBeTypeOf('function');
  probe.holdList = false;
  await act(async () => { probe.releaseList!(); });
  expect(shell.main.focusRequest).toBeNull();
  expect(document.activeElement).toBe(side('s1'));
  for (const stop of [...stable, ...front]) expect(stop()).toEqual([]);
});

it('picking a pane by name brings it forward, ends another maximize and focuses its card', async () => {
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s2').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(side('s2').querySelector('[data-pane-maximize]')!);
  expect(first().hidden).toBe(true);
  probe.reports.length = 0;
  const stable = ['hidden', 'inert'].map(attr => watch(side('s2'), attr));
  await shell.search('b');
  expect(probe.reports.map(shown)).toEqual(probe.reports.map(() => ['s1', 's2']));
  for (const stop of stable) expect(stop()).toEqual([]);
  expect(side('s1').hidden).toBe(false);
  expect(document.activeElement).toBe(side('s1'));
  expect(side('s2').querySelector('[data-pane-maximize]')?.getAttribute('aria-label')).toBe('최대화');
});

it('a narrow pair keeps the first screen in front as the dock opens', async () => {
  geometry.width = 500;
  seed(split(group(['p0']), group(['s1'])), ['s1']);
  const main = await screen.findByRole('textbox', { name: 'a note' });
  act(() => { main.focus(); });
  const stop = watch(first(), 'hidden');
  await act(async () => { addThird(); });
  expect(dock()).toBeTruthy();
  expect([first().hidden, side('s2').hidden, document.activeElement]).toEqual([false, true, main]);
  expect(stop()).toEqual([]);
});

it('closing to a plain pair moves focus from the dock handle to a remaining card', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2'], [split(group(['p0']), group(['s1']))]);
  await waitFor(() => { expect(dock()?.querySelector('[data-dock-separator]')).toBeTruthy(); });
  const handle = dock()!.querySelector<HTMLElement>('[data-dock-separator]')!;
  act(() => { handle.focus(); });
  await act(async () => { shell.main.closeSide('s2'); });
  expect(dock()).toBeNull();
  expect(screen.getByRole('separator', { name: '두 화면 너비 조절' })).toBeTruthy();
  await waitFor(() => { expect(document.activeElement).toBe(first()); });
});

it.each([1208, 500])('Back and Forward keep the group in front at width %i', async widthInTest => {
  geometry.width = widthInTest;
  seed({ type: 'branch', dir: 'column', sizes: [50, 50], children: [group(['p0']), group(['s1'])] }, ['s1']);
  await screen.findByRole('textbox', { name: 'a note' });
  await act(async () => { addThird(); });
  if (widthInTest > 700) fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const instance = dock();
  const stable = [first(), side('s1')].flatMap(card => ['hidden', 'inert'].map(attr => watch(card, attr)));
  await shell.go(() => { history.back(); });
  expect(dock()).toBe(instance);
  expect(side('s2')).toBeNull();
  expect(side('s1').hidden).toBe(true);
  await shell.go(() => { history.forward(); });
  expect(dock()).toBe(instance);
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, true, true]);
  for (const stop of stable) expect(stop()).toEqual([]);
});

it('selecting a new tab keeps the other group in front throughout the handoff', async () => {
  seed(split(group(['p0', 's1'], 's1'), group(['s2'])), ['s1', 's2'], undefined, 's1');
  await waitFor(() => { expect(dock()?.querySelector('[data-tab-panel-id="p0"]')).toBeTruthy(); });
  const stop = ['hidden', 'inert'].map(attr => watch(side('s2'), attr));
  fireEvent.keyDown(dock()!.querySelector('[data-tab-panel-id="s1"]')!, { key: 'ArrowLeft' });
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, true, false]);
  for (const changes of stop) expect(changes()).toEqual([]);
});

it('an unmeasured pair is side by side at its share and has no splitter', async () => {
  geometry.width = 0;
  seed({ type: 'branch', dir: 'row', sizes: [30, 70], children: [group(['p0']), group(['s1'])] }, ['s1']);
  await screen.findByRole('textbox', { name: 'a note' });
  expect(first().className).toContain('basis-(--split-basis)');
  expect(document.querySelector<HTMLElement>('[data-board-window-area]')?.style.getPropertyValue('--split-basis')).toBe('calc((100% - 8px) * 0.3)');
  expect(screen.queryByRole('separator', { name: '두 화면 너비 조절' })).toBeNull();
});

it('opening a pair shows both screens and the measured splitter at its width', async () => {
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  await act(async () => { shell.main.setSide(address('b')); });
  expect((await screen.findByRole('separator', { name: '두 화면 너비 조절' })).getAttribute('aria-valuenow')).toBe('50');
  expect(screen.getByRole('textbox', { name: 'b note' })).toBeTruthy();
});

it('replacing the side of a pair goes straight to that set’s width', async () => {
  seed({ type: 'branch', dir: 'row', sizes: [30, 70], children: [group(['p0']), group(['s1'])] }, ['s1'], [
    { type: 'branch', dir: 'row', sizes: [60, 40], children: [group(['p0']), group(['s2'])] },
  ]);
  const before = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  const stop = watch(before, 'aria-valuenow');
  expect(before.getAttribute('aria-valuenow')).toBe('30');
  await act(async () => { pushSides([{ id: 's2', screen: address('c') }]); });
  expect(screen.getByRole('separator', { name: '두 화면 너비 조절' }).getAttribute('aria-valuenow')).toBe('60');
  expect(stop()).toEqual(['30']);
});

it('switching to a dock with the same side ids resets maximize to the new tab’s places', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s1').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  const before = dock();
  fireEvent.click(side('s1').querySelector('[data-pane-maximize]')!);
  const sides = shell.main.sides;
  await act(async () => { shell.main.open('other', '/mars/a?v=1', { side: sides }); });
  expect(shell.main.tab).toBe('other');
  expect(dock()).not.toBe(before);
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, false, false]);
});

it('skipping back from four panes restores a pair whose side was absent', async () => {
  seed({ type: 'branch', dir: 'row', sizes: [30, 70], children: [group(['p0']), group(['saved'])] }, ['saved']);
  await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  const middle = [{ id: 's1', screen: address('b') }, { id: 's2', screen: address('c') }];
  await act(async () => { pushSides(middle); });
  await act(async () => { pushSides([...middle, { id: 's3', screen: address('b-detail') }]); });
  expect(dock()?.querySelectorAll('[data-tab-panel-id]')).toHaveLength(4);
  expect(side('saved')).toBeNull();
  const stop = watch(first(), 'hidden');
  await shell.go(() => { history.go(-2); });
  expect(side('saved').hidden).toBe(false);
  expect(screen.getByRole('separator', { name: '두 화면 너비 조절' }).getAttribute('aria-valuenow')).toBe('30');
  expect(stop()).toEqual([]);
});

it('a returning plain pair starts at its share when the area widened while docked', async () => {
  geometry.width = 500;
  seed({ type: 'branch', dir: 'row', sizes: [30, 70], children: [group(['p0']), group(['s1'])] }, ['s1']);
  await screen.findByRole('textbox', { name: 'a note' });
  expect(first().className).toContain('min-h-(--stacked-min-height)');
  await act(async () => { addThird(); });
  await waitFor(() => { expect(dock()).toBeTruthy(); });
  resize(1208);
  const stop = watch(first(), 'class');
  await act(async () => { shell.main.closeSide('s2'); });
  expect(screen.getByRole('separator', { name: '두 화면 너비 조절' }).getAttribute('aria-valuenow')).toBe('30');
  expect(stop().some(value => value?.includes('min-h-(--stacked-min-height)'))).toBe(false);
});


const storedLayout = (tab = shell.main.tab) => {
  const { board } = JSON.parse(sessionStorage.getItem(`platform:tabs:${window.location.origin}/ ${shell.session.user.id}`)!) as { board: { sheets: Sheet[] } };
  const { tree, arrangements, gridMemory } = board.sheets.find(sheet => sheet.id === tab)!;
  return { tree, arrangements, gridMemory };
};
const pointer = (element: HTMLElement | Document, type: string, clientX: number, pointerType = 'mouse', pointerId = 7) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX });
  fireEvent(element, Object.assign(event, { pointerId, pointerType, isPrimary: true }));
};

it.each(['Back', 'close first', 'put', 'switch tabs'] as const)('keeps a pressed pair resize with its two places through %s', async move => {
  const pair = split(group(['p0']), group(['s1']));
  // Give Back the single-screen departure as well as a remembered pair.
  seed(pair, ['s1'], undefined, 'p0', false, move === 'Back' ? [] : ['s1']);
  let source: string | undefined;
  if (move === 'Back') {
    await screen.findByRole('textbox', { name: 'a note' });
    await act(async () => { shell.main.setSide(address('b')); });
  }
  if (move === 'put') {
    await screen.findByRole('textbox', { name: 'a note' });
    await shell.search('c');
    await waitFor(() => { expect(shell.cards()).toHaveLength(2); });
    source = shell.main.tab;
    await shell.click(shell.cards().find(card => card.dataset.sheetId !== source)!);
  }
  const grip = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  const tab = shell.main.tab;
  const sideId = shell.main.sides[0].id;
  grip.setPointerCapture = () => {};
  grip.hasPointerCapture = () => false;
  pointer(grip, 'pointerdown', 600);
  pointer(grip, 'pointermove', 660);
  const width = Number(grip.getAttribute('aria-valuenow'));
  expect(width).toBeGreaterThan(50);
  if (move === 'Back') await shell.go(() => { history.back(); });
  if (move === 'close first') await act(async () => { shell.main.closeFirst(sideId); });
  if (move === 'put') {
    const hidden = shell.cards().find(card => card.dataset.sheetId === source)!;
    fireEvent.contextMenu(hidden);
    await shell.click(await screen.findByRole('menuitem', { name: '지금 탭 옆에 놓기' }));
  }
  if (move === 'switch tabs') await act(async () => { shell.main.activate('other', '/mars/a?v=1', [{ id: 's1', screen: address('b') }]); });
  pointer(grip, 'pointerup', 660);
  await shell.settle();
  if (move === 'switch tabs') {
    expect(storedLayout().tree).toMatchObject({ type: 'branch', sizes: [50, 50] });
    await act(async () => { shell.main.activate(tab, '/mars/a?v=1', [{ id: sideId, screen: address('b') }]); });
  } else {
    await shell.go(() => { if (move === 'Back') history.forward(); else history.back(); });
  }
  const restored = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  expect(Number(restored.getAttribute('aria-valuenow'))).toBe(width);
});

it.each(['Back', 'close first', 'put', 'switch tabs'] as const)('saves an interrupted dock boundary in its original set through %s', async move => {
  const tree = split(group(['p0', 's1']), group(['s2']));
  seed(tree, ['s1', 's2'], undefined, 'p0', false, move === 'Back' ? ['s1'] : ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  const source = shell.main.tab;
  let target: string | undefined;
  let copy: LayoutNode | undefined;
  if (move === 'Back') await act(async () => { addThird(); });
  if (move === 'switch tabs' || move === 'put') {
    await shell.search('news');
    await waitFor(() => { expect(shell.cards()).toHaveLength(2); });
    const originalTab = shell.cards().find(card => card.dataset.sheetId === source)!;
    if (move === 'switch tabs') {
      fireEvent.contextMenu(originalTab);
      await shell.click(await screen.findByRole('menuitem', { name: '복제' }));
      copy = storedLayout().tree;
    }
    target = shell.main.tab;
    await shell.click(originalTab);
  }
  const original = await waitFor(() => {
    const divider = dock()?.querySelector<HTMLElement>('[data-dock-separator]');
    expect(divider).toBeTruthy();
    return divider!;
  });
  const before = storedLayout(source).tree;
  const layout = original.closest('[data-dock-layout]');
  pointer(original, 'pointerdown', 604);
  expect(layout).toHaveAttribute('data-dock-resizing');
  await act(async () => {
    pointer(document, 'pointermove', 660);
    await new Promise(resolve => { requestAnimationFrame(resolve); });
  });
  const sides = shell.main.sides;
  if (move === 'Back') await shell.go(() => { history.back(); });
  if (move === 'close first') await act(async () => { shell.main.closeFirst(sides[0].id); });
  if (move === 'put') {
    fireEvent.contextMenu(shell.cards().find(card => card.dataset.sheetId === target)!);
    await shell.click(await screen.findByRole('menuitem', { name: '지금 탭 옆에 놓기' }));
  }
  if (move === 'switch tabs') await act(async () => { shell.main.activate(target!, '/mars/a?v=1', sides); });
  pointer(document, 'pointerup', 660);
  await shell.settle();
  expect(layout).not.toHaveAttribute('data-dock-resizing');
  const origin = storedLayout(source);
  const saved = [origin.tree, ...(origin.arrangements ?? [])].find(candidate => treeKeyOf(candidate) === treeKeyOf(before));
  expect(saved).toBeDefined();
  expect(saved).not.toEqual(before);
  if (copy) expect(storedLayout().tree).toEqual(copy);
});

it.each(['pointer', 'keyboard'])('a kept pair ignores a new %s resize and preserves focus and all stored arrangements', async method => {
  const pair = { ...split(group(['p0']), group(['s1'])), sizes: [40, 60] } as LayoutNode;
  seed(pair, ['s1'], [split(group(['p0']), group(['saved']))]);
  const grip = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  await shell.settle();
  probe.holdList = true;
  await act(async () => { addThird(); });
  await shell.settle();
  const before = storedLayout();
  expect(before.arrangements).toContainEqual(pair);
  expect(side('s2')).toHaveAttribute('hidden');
  act(() => { grip.focus(); });
  if (method === 'pointer') {
    grip.setPointerCapture = () => {};
    grip.hasPointerCapture = () => false;
    pointer(grip, 'pointerdown', 488);
    pointer(grip, 'pointermove', 548);
    pointer(grip, 'pointerup', 548);
  } else {
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
  }
  await shell.settle();
  expect(storedLayout()).toEqual(before);
  expect(document.activeElement).toBe(grip);
});

const dockTab = (id: string) => dock()!.querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`)!;
function dropOnFirstGroup() {
  const body = dockTab('p0').closest('[data-dock-group]')!.querySelector('.dv-content-container')!;
  vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 80, 450, 600));
  const event = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 265, clientY: 380 });
  fireEvent(body, event);
  expect(event.defaultPrevented).toBe(true);
}

it.each(['pick tab', 'drag tab', 'drag group handle', 'drag resize handle', 'arrow on resize handle', 'Delete'])(
  'a kept dock preserves all stored arrangements on %s', async gesture => {
    const oldTree = split(group(['p0', 's1']), group(['s2', 's3']));
    seed(oldTree, ['s1', 's2', 's3'], [split(group(['p0']), group(['saved']))]);
    await waitFor(() => { expect(dockTab('s3')).toBeTruthy(); });
    await shell.settle();
    probe.holdList = true;
    await act(async () => { pushSides(shell.main.sides.filter(({ id }) => id !== 's3')); });
    await shell.settle();
    const before = storedLayout();
    expect(before.arrangements).toContainEqual(oldTree);
    expect(side('s3')).toBeNull();
    const handle = dock()!.querySelector<HTMLElement>('[data-dock-separator]')!;
    const gone = dockTab('s3');
    if (gesture === 'pick tab') await userEvent.click(dockTab('s1'));
    else if (gesture === 'drag tab' || gesture === 'drag group handle') {
      fireEvent.dragStart(gesture === 'drag tab' ? dockTab('s2') : dockTab('s2').closest('[data-dock-group]')!.querySelector('.dv-void-container')!);
      dropOnFirstGroup();
    }
    else if (gesture === 'drag resize handle') {
      pointer(handle, 'pointerdown', 604);
      pointer(document, 'pointermove', 664);
      pointer(document, 'pointerup', 664);
    } else if (gesture === 'arrow on resize handle') fireEvent.keyDown(handle, { key: 'ArrowRight' });
    else {
      act(() => { gone.focus(); });
      fireEvent.keyDown(gone, { key: 'Delete' });
      expect(document.activeElement).toBe(gone);
    }
    await shell.settle();
    expect(storedLayout()).toEqual(before);
    expect(shell.main.sides.map(({ id }) => id)).toEqual(['s1', 's2']);
    probe.holdList = false;
    await act(async () => { probe.releaseList?.(); });
    await waitFor(() => { expect(dockTab('s3')).toBeNull(); });
    const live = storedLayout();
    await userEvent.click(dockTab('s1'));
    await waitFor(() => { expect(storedLayout().tree).not.toEqual(live.tree); });
  },
);


it.each(['pair', 'dock sash', 'dock tab'])('a %s drag begun before the step writes to its own set', async grip => {
  const ids = grip === 'pair' ? ['s1'] : ['s1', 's2'];
  const previous = grip === 'pair' ? split(group(['p0']), group(['s1'])) : split(group(['p0', 's1']), group(['s2']));
  seed(previous, ids);
  await shell.settle();
  const handle = grip === 'pair' ? await screen.findByRole('separator', { name: '두 화면 너비 조절' })
    : dock()!.querySelector<HTMLElement>('[data-dock-separator]')!;
  if (grip === 'dock tab') fireEvent.dragStart(dockTab('s2'));
  else {
    handle.setPointerCapture = () => {};
    handle.hasPointerCapture = () => false;
    pointer(handle, 'pointerdown', 604);
  }

  probe.holdList = true;
  await act(async () => { pushSides([...shell.main.sides, { id: 'new', screen: address('b-detail') }]); });
  await shell.settle();
  const before = storedLayout();
  expect(before.arrangements).toContainEqual(previous);
  if (grip === 'dock tab') dropOnFirstGroup();
  else {
    const target = grip === 'pair' ? handle : document;
    pointer(target, 'pointermove', 664);
    pointer(target, 'pointerup', 664);
  }
  await shell.settle();
  expect(storedLayout().tree).toEqual(before.tree);
  expect(storedLayout().arrangements).not.toContainEqual(previous);
});

it.each([false, true])('keeps the addressed cards of a drawn dock beside its render failure and replaces them on retry (removed maximized group: %s)', async maximized => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s2')).toBeVisible(); });
  if (maximized) fireEvent.click(side('s2').querySelector('[data-pane-maximize]')!);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakDock = true;
  await act(async () => { pushSides([shell.main.sides[0], { id: 'new', screen: address('b-detail') }]); });
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect(first()).toBeVisible();
  expect(side('s1')).toBeVisible();
  expect(side('s2')).toBeNull();
  expect(side('new')).not.toBeVisible();
  probe.breakDock = false;
  await userEvent.click(retry);
  await waitFor(() => { expect(side('new')).toBeVisible(); });
});

function countDrawingChanges(log: Commit[]) {
  let previous = '';
  return log.filter(({ dockHidden, groups, handles, cards }) => {
    const picture = JSON.stringify([dockHidden, groups.map(({ hidden, tabs }) => [hidden, tabs.map(({ id, active }) => [id, active])]), handles,
      cards.map(({ id, hidden, place }) => [id, hidden, place])]);
    const changed = picture !== previous;
    previous = picture;
    return changed;
  }).length;
}

function expectMatchingDrawing(log: Commit[], keep: string[] = []) {
  expect(log.length).toBeGreaterThan(0);
  for (const { dockHidden, groups, cards } of log) {
    if (dockHidden === undefined) continue;
    const visible = cards.filter(card => !card.hidden);
    const active = groups.filter(group => !group.hidden).flatMap(group => group.tabs
      .filter(tab => tab.active && cards.some(card => card.id === tab.id)).map(tab => ({ id: tab.id, lone: group.tabs.length === 1 })));
    expect(visible.map(card => card.id).sort()).toEqual(dockHidden ? [] : active.map(tab => tab.id).sort());
    for (const card of visible) {
      expect(card.place.includes('rounded-t-none')).toBe(!active.find(tab => tab.id === card.id)?.lone);
      expect(card.box.every(Boolean)).toBe(true);
    }
    if (!dockHidden) for (const id of keep) expect(visible.some(card => card.id === id)).toBe(true);
  }
}

function expectConcealed(commit: Commit) {
  expect(commit.floor).toBe(false);
  expect(commit.stack).toBe(false);
  expect(commit.basis).toBe('');
  expect(commit.splitter).toBe(false);
  expect(commit.dockHidden).not.toBe(false);
  for (const card of commit.cards) {
    if (card.id !== MAIN_CARD_ID) {
      expect(card.hidden).toBe(true);
      expect(card.inert).toBe(true);
    } else if (!commit.loading) expect(card.hidden).toBe(true);
    expect(card.place).not.toContain('border-border-pane');
    expect(card.box.every(value => !value)).toBe(true);
    expect(card.working).toBeNull();
    expect(card.corner).toBe(false);
  }
  expect(commit.cards.find(card => card.id === MAIN_CARD_ID)?.label).toBeNull();
  if (commit.strip) expect(commit.strip).toEqual({ stacked: false, inFront: [] });
}

it.each([12, 13, 15, 19, 21, 24, 29, 42])('row %i draws dock chrome and cards together in each Shell commit', async row => {
  drawingLog.commits = [];
  const three = split(group(['p0', 's1']), group(['s2']));
  const four = split(group(['p0', 's1']), group(['s2', 's3'], 's3'));
  const pair = group(['p0', 's1']);
  if (row === 21) {
    seed({ type: 'branch', dir: 'column', sizes: [50, 50], children: [group(['p0']), group(['s1'])] }, ['s1']);
    await screen.findByRole('textbox', { name: 'a note' });
    await act(async () => { addThird(); });
    fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  } else if (row === 42) {
    seed(pair, ['s1']);
    await screen.findByRole('textbox', { name: 'a note' });
    await act(async () => { pushSides([{ id: 's2', screen: address('c') }, { id: 's3', screen: address('b-detail') }]); });
    await act(async () => { pushSides([...shell.main.sides, { id: 's4', screen: address('b') }]); });
  } else {
    seed(row === 13 ? four : three, row === 13 ? ['s1', 's2', 's3'] : ['s1', 's2'], [pair],
      row === 13 ? 's3' : FIRST_TAB_ID);
    await screen.findByRole('textbox', { name: 'a note' });
  }
  await shell.settle();
  drawingLog.commits.length = 0;
  probe.shellCommits = 0;
  if (row === 29) await userEvent.click(dockTab('s1'));
  else if (row === 13) await act(async () => { shell.main.closeSide('s3'); });
  else if (row === 19) await act(async () => { pushSides([shell.main.sides[0], { id: 's3', screen: address('b-detail') }]); });
  else if (row === 15) await act(async () => { pushSides(shell.main.sides.slice(0, 1)); });
  else if (row === 21) await shell.go(() => history.back());
  else if (row === 42) await shell.go(() => history.go(-2));
  else if (row === 24) {
    await act(async () => { pushSides([...shell.main.sides, { id: 's3', screen: address('b-detail') }]); });
    await shell.go(() => history.back());
    drawingLog.commits.length = 0;
    await shell.go(() => history.forward());
  } else await act(async () => { pushSides([...shell.main.sides, { id: 's3', screen: address('b-detail') }]); });
  if (row === 12) console.info(`dock-to-dock Shell commits: ${probe.shellCommits}. Drawing changes: ${countDrawingChanges(drawingLog.commits)}`);
  expectMatchingDrawing(drawingLog.commits, row === 29 ? ['platform-side-s2'] : [MAIN_CARD_ID]);
});

it.each([[500, 500, false], [500, 1208, false], [1208, 500, false], [1208, 1208, true]] as const)(
  'review keeps one drawing from %i to %i (maximized %s)', async (before, after, maximize) => {
    drawingLog.commits = [];
    const review = reviewer();
    geometry.width = before;
    seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
    await screen.findByRole('textbox', { name: 'a note' });
    if (maximize) fireEvent.click(first().querySelector('[data-pane-maximize]')!);
    const original = [...dock()!.querySelectorAll('[data-dock-group]')];
    const expectOriginalGroups = ({ groups }: Commit) => {
      expect(groups).toHaveLength(original.length);
      for (const [index, group] of groups.entries()) expect(group.element).toBe(original[index]);
    };
    drawingLog.commits.length = 0;
    const close = await review();
    for (const commit of drawingLog.commits) {
      expectOriginalGroups(commit);
      expectConcealed(commit);
    }
    geometry.deferObserver = true;
    resize(0);
    geometry.width = after;
    fireEvent.click(close);
    await shell.settle();
    expectMatchingDrawing(drawingLog.commits);
    const exposed = drawingLog.commits.filter(commit => commit.dockHidden === false);
    expect(exposed.length).toBeGreaterThan(0);
    for (const commit of drawingLog.commits) {
      if (commit.dockHidden) expectConcealed(commit);
      else {
        expect(commit.groups).toHaveLength(after === 500 ? 1 : 3);
        expect(commit.floor).toBe(true);
        expect(commit.splitter).toBe(false);
        expect(commit.handles).toHaveLength(after === 500 || maximize ? 0 : 2);
        expect(commit.strip?.inFront).toEqual(commit.cards.filter(card => !card.hidden).map(card => card.id === MAIN_CARD_ID ? '' : card.id.slice('platform-side-'.length)));
      }
    }
    if (before === after) {
      for (const commit of drawingLog.commits) expectOriginalGroups(commit);
    }
    expect(side('s1').hidden).toBe(after === 500 || maximize);
  },
);

it.each([true, false])('first narrow drawing uses the measured side (dock %s)', async isDock => {
  drawingLog.commits = [];
  geometry.width = 500;
  const ids = isDock ? ['s1', 's2'] : ['s1'];
  seed(isDock ? split(group(['p0']), group(['s1']), group(['s2'])) : split(group(['p0']), group(['s1'])), ids);
  await screen.findByRole('textbox', { name: 'a note' });
  expectMatchingDrawing(drawingLog.commits);
  for (const commit of drawingLog.commits) {
    if (isDock) expect(commit.cards.filter(card => card.id !== MAIN_CARD_ID && card.mounted)).toEqual([]);
    else for (const card of commit.cards.filter(card => card.id === SIDE_CARD_ID && !card.hidden)) expect(card.place).toContain('--stacked-min-height');
  }
});

it('reads the width of the pair after the sidebar folds', async () => {
  drawingLog.commits = [];
  geometry.width = 600;
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  const expanded = !!document.getElementById('platform-nav');
  expect(expanded).toBe(true);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, document.getElementById('platform-nav') ? 600 : 840, 700));
  geometry.deferObserver = true;
  drawingLog.commits.length = 0;
  await act(async () => { pushSides([{ id: 's1', screen: address('b') }]); });
  expect(document.getElementById('platform-nav')).toBeNull();
  const visibleSides = drawingLog.commits.flatMap(commit => commit.cards.filter(card => card.id === SIDE_CARD_ID && !card.hidden));
  expect(visibleSides.length).toBeGreaterThan(0);
  for (const card of visibleSides) expect(card.place).not.toContain('--stacked-min-height');
});

it('records Shell commits on a warm switch between dock tabs', async () => {
  drawingLog.commits = [];
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2'], undefined, FIRST_TAB_ID, true);
  await screen.findByRole('textbox', { name: 'a note' });
  await shell.settle();
  const before = drawingLog.commits.at(-1);
  drawingLog.commits.length = 0;
  probe.shellCommits = 0;
  await act(async () => { shell.main.open('other', '/mars/a?v=1', { side: shell.main.sides }); });
  await shell.settle();
  expect(shell.main.tab).toBe('other');
  expect(dock()).not.toBeNull();
  console.info(`tab switch Shell commits: ${probe.shellCommits}. Drawing changes: ${countDrawingChanges(before ? [before, ...drawingLog.commits] : drawingLog.commits) - (before ? 1 : 0)}`);
  expectMatchingDrawing(drawingLog.commits);
});

it('uses the new frame box before exposing a new dock set', async () => {
  drawingLog.commits = [];
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  await shell.settle();
  geometry.width = 500;
  geometry.deferObserver = true;
  drawingLog.commits.length = 0;
  await act(async () => { pushSides([...shell.main.sides, { id: 's3', screen: address('b-detail') }]); });
  const withNewTab = drawingLog.commits.filter(commit => commit.groups.some(group => group.tabs.some(tab => tab.pane === ADDED_TAB_ID)));
  expect(withNewTab.length).toBeGreaterThan(0);
  for (const { groups } of withNewTab) expect(groups).toHaveLength(1);
  expectMatchingDrawing(drawingLog.commits, [MAIN_CARD_ID]);
});

it('provides the first card boxes before the dock can measure them', async () => {
  drawingLog.commits = [];
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.closest('[data-pane-dock]') ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, geometry.width, 700);
  });
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  await screen.findByRole('textbox', { name: 'a note' });
  expectMatchingDrawing(drawingLog.commits);
});

it('restores the previous drawing when only the incoming dock throws', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s2').querySelector('[data-pane-maximize]')).toBeTruthy(); });
  fireEvent.click(side('s2').querySelector('[data-pane-maximize]')!);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakForPane = 'new';
  await act(async () => { pushSides([shell.main.sides[0], { id: 'new', screen: address('b-detail') }]); });
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect([first().hidden, side('s1').hidden, side('new').hidden]).toEqual([false, false, true]);
  expect(side('s2')).toBeNull();
  probe.breakForPane = null;
  await userEvent.click(retry);
  await waitFor(() => { expect(side('new')).toBeVisible(); });
});

it.each(['right button', 'sibling focus', 'label click', 'toast close', 'window refocus', 'Tab', 'request'])(
  'moves the area only for a focus that the shell was asked to give: %s', async action => {
    shell.inPage.draw = name => name === 'a' && <>
      <label htmlFor="focus-field">Focus field</label>
      <input id="focus-field" />
      <button type="button" onPointerDown={() => document.getElementById('focus-field')?.focus()}>Focus sibling</button>
    </>;
    geometry.width = 1148;
    seed(split(group(['p0']), group(['s1']), group(['s2']), group(['s3'])), ['s1', 's2', 's3']);
    await waitFor(() => { expect(dock()).toBeVisible(); });
    const area = first().parentElement!;
    expect(area.classList.contains('overflow-x-auto')).toBe(true);
    Object.defineProperties(area, { clientWidth: { value: 1148 }, scrollWidth: { value: 1400 } });
    const field = screen.getByLabelText('Focus field');
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      return this === first() ? new DOMRect(80 - area.scrollLeft, 0, 338, 700) : new DOMRect(0, 0, geometry.width, 700);
    });
    area.scrollLeft = 200;
    const pointer = (target: Element, type: 'pointerdown' | 'pointerup', button = 0) => fireEvent(target,
      Object.assign(new MouseEvent(type, { bubbles: true, button }), { isPrimary: true, pointerId: 1 }));

    if (action === 'right button') {
      pointer(field, 'pointerdown', 2);
      act(() => { field.focus(); });
    } else if (action === 'sibling focus') {
      pointer(screen.getByRole('button', { name: 'Focus sibling' }), 'pointerdown');
    } else if (action === 'label click') {
      const label = screen.getByText('Focus field');
      pointer(label, 'pointerdown');
      pointer(label, 'pointerup');
      fireEvent.click(label);
      act(() => { field.focus(); });
    } else if (action === 'toast close') {
      act(() => { shell.host.toast('A notice'); });
      const close = screen.getByText('A notice').closest('[data-toast-item]')!.querySelector('button')!;
      await userEvent.click(close);
      expect(first()).toHaveFocus();
    } else if (action === 'window refocus') {
      fireEvent.keyDown(area, { key: 'Tab' });
      fireEvent.blur(window);
      act(() => { field.focus(); });
    } else if (action === 'Tab') {
      // The browser shows what Tab reaches. jsdom scrolls nothing, so a move here would be the shell's.
      fireEvent.keyDown(area, { key: 'Tab' });
      act(() => { field.focus(); });
    } else {
      pointer(area, 'pointerdown');
      await act(async () => { shell.main.sideFocus.ask(''); });
      expect(first()).toHaveFocus();
    }
    await shell.settle();
    if (action !== 'request' && action !== 'toast close') expect(field).toHaveFocus();
    expect(area.scrollLeft).toBe(action === 'request' ? 80 : 200);
  },
);

async function wideFocusFixture(sizeAtStart = false) {
  geometry.width = sizeAtStart ? 1090 : 1060;
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    if (this.closest('[data-pane-dock]')) return new DOMRect();
    const card = this.closest<HTMLElement>('[data-side-screen="s3"]');
    if (card && (this === card || this.hasAttribute('data-pane-maximize'))) {
      const area = card.parentElement!;
      const left = Number.parseFloat(card.style.getPropertyValue('--pane-left')) - (area.scrollLeft || 0);
      const width = Number.parseFloat(card.style.getPropertyValue('--pane-width'));
      return this === card ? new DOMRect(left, 0, width, 700) : new DOMRect(left + (sizeAtStart ? 0 : width - 36), 0, 28, 24);
    }
    return new DOMRect(0, 0, geometry.width, 700);
  });
  seed(split(group(['p0']), group(['s1']), group(['s2']), group(['s3'])), ['s1', 's2', 's3']);
  const card = side('s3');
  await waitFor(() => { expect(card.querySelector('[data-pane-maximize]')).toBeTruthy(); });
  const area = first().parentElement!;
  Object.defineProperties(area, {
    clientWidth: { get: () => geometry.width },
    offsetWidth: { get: () => geometry.width },
    scrollWidth: { get: () => Math.max(geometry.width, Number.parseFloat(area.style.getPropertyValue('--pane-scroll-width')) || 0) },
  });
  const size = card.querySelector<HTMLButtonElement>('[data-pane-maximize]')!;
  const visible = () => {
    const { left, right } = size.getBoundingClientRect();
    return left >= 0 && right <= area.clientWidth;
  };
  return { area, size, visible };
}

it.each(['visible focus', 'scrolled away', 'held pointer', 'still visible'] as const)(
  'keeps the horizontal position appropriate for %s when Back redraws a wider row',
  async condition => {
    const { area, size, visible } = await wideFocusFixture(condition === 'still visible');
    await act(async () => { shell.main.closeSide('s2'); });
    // Keep some overflow in the three-card row for a manual scroll away from the control.
    if (condition === 'scrolled away') resize(850);
    fireEvent.pointerDown(size, { pointerId: 1 });
    act(() => { size.focus({ preventScroll: true }); });
    if (condition !== 'held pointer') fireEvent.pointerUp(size, { pointerId: 1 });
    if (condition === 'scrolled away') {
      area.scrollLeft = area.scrollWidth - area.clientWidth;
      expect(visible()).toBe(true);
      area.scrollLeft = 0;
    }
    const before = area.scrollLeft;
    expect(visible()).toBe(condition !== 'scrolled away');

    await shell.go(() => { history.back(); });
    expect(side('s2')).toBeVisible();
    expect(size).toHaveFocus();
    expect(visible()).toBe(condition === 'still visible');
    expect(area.scrollLeft).toBe(before);
    if (condition === 'held pointer') {
      fireEvent.pointerUp(size, { pointerId: 1 });
      await shell.settle();
      expect(area.scrollLeft).toBe(before);
      expect(visible()).toBe(false);
    }
  },
);

it('keeps scroll on release after Escape cancels a divider drag and the area narrows', async () => {
  const { area, size, visible } = await wideFocusFixture();
  await act(async () => { shell.main.closeSide('s2'); });
  act(() => { size.focus({ preventScroll: true }); });
  expect(visible()).toBe(true);
  const handle = dock()!.querySelector<HTMLElement>('[data-dock-separator]')!;
  pointer(handle, 'pointerdown', 350);
  pointer(handle, 'pointermove', 380);
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  fireEvent(size, escape);
  expect(escape.defaultPrevented).toBe(true);
  resize(850);
  expect(size).toHaveFocus();
  expect(area.scrollLeft).toBe(0);
  expect(visible()).toBe(false);
  pointer(handle, 'pointerup', 380);
  await shell.settle();
  expect(area.scrollLeft).toBe(0);
  expect(visible()).toBe(false);
  expect(size).toHaveFocus();
});

it('reveals the whole chosen card when its focused control is already visible', async () => {
  const { area, size, visible } = await wideFocusFixture(true);
  const card = side('s3');
  pointer(area, 'pointerdown', 100);
  act(() => { size.focus({ preventScroll: true }); });
  pointer(area, 'pointerup', 100);
  await shell.settle();
  expect(visible()).toBe(true);
  expect(card.getBoundingClientRect().right).toBeGreaterThan(area.clientWidth);

  await act(async () => { shell.main.sideFocus.ask('s3'); });
  expect(size).toHaveFocus();
  expect(card.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
  expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(area.clientWidth);
});

it('focuses and reveals the restore button when click itself does not give focus', async () => {
  const { size, area, visible } = await wideFocusFixture();
  fireEvent.click(size);
  expect(first()).not.toBeVisible();
  expect(visible()).toBe(true);
  act(() => { size.blur(); });
  expect(size).not.toHaveFocus();

  fireEvent.click(size);
  expect(first()).toBeVisible();
  expect(size).toHaveFocus();
  expect(visible()).toBe(true);
  expect(area.scrollLeft).toBeGreaterThan(0);
});

function failDrawing(failure: 'render' | 'download') {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  if (failure === 'download') {
    vi.spyOn(tabDockModule, 'status').mockReturnValue({ status: 'failed', error: new Error('dock unavailable') });
  } else probe.breakDock = true;
}

it('answers a late keep request without scrolling under a held press', async () => {
  geometry.width = 810;
  shell.inPage.draw = name => name === 'a' && <button type="button">Keep pressing</button>;
  seed(split(group(['p0']), group(['s1']), group(['s2']), group(['s3'])), ['s1', 's2', 's3']);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  const area = first().parentElement!;
  Object.defineProperties(area, { clientWidth: { value: 810 }, scrollWidth: { value: 1400 } });
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    return this === first() ? new DOMRect(8 - area.scrollLeft, 0, 338, 700) : new DOMRect(0, 0, geometry.width, 700);
  });
  act(() => { screen.getByRole('textbox', { name: 'a note' }).focus(); });
  area.scrollLeft = 180;
  probe.holdList = true;
  await act(async () => { pushSides(shell.main.sides.slice(0, 2)); });
  expect(shell.main.focusRequest).toMatchObject({ place: 'main', focus: 'keep' });
  const button = screen.getByRole('button', { name: 'Keep pressing' });
  fireEvent.pointerDown(button);
  act(() => { button.focus(); });
  expect(shell.main.focusRequest).toMatchObject({ place: 'main', focus: 'keep' });
  expect(area.scrollLeft).toBe(180);
  expect(probe.releaseList).toBeTypeOf('function');

  probe.holdList = false;
  await act(async () => { probe.releaseList!(); });
  expect(shell.main.focusRequest).toBeNull();
  expect(button).toHaveFocus();
  expect(first()).toBeVisible();
  expect(area.scrollLeft).toBe(180);
  fireEvent.pointerUp(button);
});

it('ends maximize when Retry succeeds in a narrow dock', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  fireEvent.click(side('s2').querySelector('[data-pane-maximize]')!);
  expect(first()).not.toBeVisible();
  failDrawing('render');
  resize(1207);
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  resize(670);

  probe.breakDock = false;
  fireEvent.click(retry);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  expect(first().querySelector('[data-pane-maximize]')).toBeNull();
  resize(1208);
  expect([first().hidden, side('s1').hidden, side('s2').hidden]).toEqual([false, false, false]);
});

it.each(['render', 'download'] as const)('keeps the edited card in front as a %s failure narrows', async failure => {
  geometry.width = 1140;
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  failDrawing(failure);
  resize(1139);
  await screen.findByRole('button', { name: '다시 시도' });
  const note = within(side('s2')).getByRole('textbox', { name: 'c note' });
  await userEvent.type(note, 'draft');

  resize(670);
  expect(side('s2')).toBeVisible();
  expect(note).toHaveValue('draft');
  expect(note).toHaveFocus();
  resize(1140);
  for (const card of [first(), side('s1'), side('s2')]) expect(card).toBeVisible();
});

it.each(['render', 'download'] as const)('shows the first card after a working card is replaced during a %s failure', async failure => {
  geometry.width = 1140;
  // Compare the shell's projected boxes before and after Back. jsdom has no measured dock positions.
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    return this.hasAttribute('data-dock-group') ? new DOMRect() : new DOMRect(0, 0, geometry.width, 700);
  });
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  act(() => { within(side('s2')).getByRole('textbox', { name: 'c note' }).focus(); });
  const place = side('s2').style.getPropertyValue('--pane-left');
  if (failure === 'download') failDrawing(failure);
  else {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    probe.breakForPane = 'new';
  }
  await act(async () => { pushSides([shell.main.sides[0], { id: 'new', screen: address('b-detail') }]); });
  await screen.findByRole('button', { name: '다시 시도' });
  resize(670);
  expect(first()).toBeVisible();
  expect(side('new')).not.toBeVisible();

  resize(1140);
  await shell.go(() => history.back());
  expect(side('s2')).toBeVisible();
  expect(side('s2').style.getPropertyValue('--pane-left')).toBe(place);
});

it('keeps the fitted cards and boxes when Retry is rejected after a close', async () => {
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    return this.hasAttribute('data-dock-group') ? new DOMRect() : new DOMRect(0, 0, geometry.width, 700);
  });
  seed(split(group(['p0']), group(['s1']), group(['s2']), group(['s3'])), ['s1', 's2', 's3']);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  const width = geometry.width;
  const boxOf = (card: HTMLElement) => ['left', 'top', 'width', 'height'].map(edge => card.style.getPropertyValue(`--pane-${edge}`));
  const closedBox = boxOf(side('s2'));
  failDrawing('render');
  resize(1400);
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  await act(async () => { pushSides(shell.main.sides.filter(({ id }) => id !== 's2')); });
  const cards = () => [first(), side('s1'), side('s3')].map(card => ({
    hidden: card.hidden, box: boxOf(card),
  }));
  const before = cards();
  fireEvent.click(retry);
  expect(await screen.findByRole('button', { name: '다시 시도' })).not.toBe(retry);
  expect(cards()).toEqual(before);
  resize(width);
  await shell.go(() => history.back());
  expect(side('s2')).toBeVisible();
  expect(boxOf(side('s2'))).toEqual(closedBox);
});

it('draws the new screen on Retry without a tab list', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakList = true;
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  failDrawing('render');
  resize(1140);
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  await act(async () => { pushSides([shell.main.sides[0], { id: 'new', screen: address('b-detail') }]); });
  expect(side('new')).not.toBeVisible();

  probe.breakDock = false;
  fireEvent.click(retry);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  expect(side('new')).toBeVisible();
});

it.each(['main', 'constructor'])('recovers the dock on Retry without a tab list with side id %s', async id => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakList = true;
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  failDrawing('render');
  resize(1140);
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  await act(async () => { pushSides([shell.main.sides[0], { id, screen: address('b-detail') }]); });
  expect(shell.main.sides.map(side => side.id)).toEqual(['s1', id]);

  probe.breakDock = false;
  fireEvent.click(retry);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  expect(first()).toBeVisible();
  expect(side('s1')).toBeVisible();
  if (id === 'constructor') expect(side(id)).toBeVisible();
});

it('shows only the fitted cards if Retry is waiting for the tab list', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  failDrawing('render');
  resize(1140);
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  probe.holdList = true;
  await act(async () => { pushSides([shell.main.sides[0], { id: 'new', screen: address('b-detail') }]); });
  expect(probe.releaseList).toBeTypeOf('function');

  probe.breakDock = false;
  fireEvent.click(retry);
  expect(first()).toBeVisible();
  expect(side('new')).not.toBeVisible();
  expect(dock() === null).toBe(true);

  probe.holdList = false;
  await act(async () => { probe.releaseList!(); });
  expect(dock()).toBeVisible();
  expect(side('new')).toBeVisible();
});

it('draws a scrolling dock at client height and keeps its width and breakpoint', async () => {
  // jsdom cannot place the groups. Leave the first projected card boxes in place.
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    return this.hasAttribute('data-dock-group') ? new DOMRect() : new DOMRect(0, 0, geometry.width, 700);
  });
  const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!.get!;
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-board-window-area')) return this.classList.contains('overflow-x-auto') ? 688 : 700;
    return clientHeight.call(this);
  });
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!.get!;
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-board-window-area') ? 700 : offsetHeight.call(this);
  });
  geometry.width = 1400;
  seed(split(group(['p0']), group(['s1']), group(['s2']), group(['s3'])), ['s1', 's2', 's3']);
  const sizes = (edge: 'width' | 'height') => [first(), side('s3')].map(card => card.style.getPropertyValue(`--pane-${edge}`));
  await waitFor(() => { expect(sizes('height')).toEqual(['684px', '684px']); });

  resize(1148);
  await waitFor(() => { expect(sizes('height')).toEqual(['672px', '672px']); });
  const widths = sizes('width');
  expect(dock()?.querySelectorAll('[data-dock-group]')).toHaveLength(4);
  resize(1148);
  expect(sizes('height')).toEqual(['672px', '672px']);
  expect(sizes('width')).toEqual(widths);

  resize(1400);
  await waitFor(() => { expect(sizes('height')).toEqual(['684px', '684px']); });
});

it.each([
  { before: 1400, after: 1148, scrolls: true, failure: 'render' },
  { before: 1148, after: 1400, scrolls: false, failure: 'render' },
  { before: 1400, after: 1148, scrolls: true, failure: 'download' },
  { before: 1148, after: 1400, scrolls: false, failure: 'download' },
])('fits a $failure failure to $after (last committed width $before)', async ({ before, after, scrolls, failure }) => {
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    return this.hasAttribute('data-dock-group') ? new DOMRect() : new DOMRect(0, 0, geometry.width, 700);
  });
  geometry.width = before;
  const tree = { ...split(group(['p0']), group(['s1']), group(['s2']), group(['s3'])), sizes: [28, 24, 24, 24] };
  seed(tree, ['s1', 's2', 's3']);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  const area = first().parentElement!;
  const width = () => first().style.getPropertyValue('--pane-width');
  const initial = width();
  expect(area.classList.contains('overflow-x-auto')).toBe(!scrolls);

  vi.spyOn(console, 'error').mockImplementation(() => {});
  if (failure === 'download') {
    vi.spyOn(tabDockModule, 'status').mockReturnValue({ status: 'failed', error: new Error('dock unavailable') });
  } else probe.breakDock = true;
  resize(before - 8);
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  resize(after);
  const fitted = () => {
    expect(area.classList.contains('overflow-x-auto')).toBe(scrolls);
    expect(width()).not.toBe(initial);
    expect(first()).toBeVisible();
    expect(side('s3')).toBeVisible();
    expect(dock() === null).toBe(true);
  };
  fitted();
  if (failure === 'download') return;

  fireEvent.click(retry);
  expect(await screen.findByRole('button', { name: '다시 시도' })).not.toBe(retry);
  fitted();

  probe.breakDock = false;
  const rollbackWidth = width();
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() => { expect(dock()).toBeVisible(); });
  expect(width()).toBe(rollbackWidth);
});

it.each([[1208, 1208], [1208, 500], [500, 1208]])(
  'keeps pair chrome with its cards through review from %i to %i', async (before, after) => {
    drawingLog.commits = [];
    const review = reviewer();
    const drawReview = shell.inPage.draw;
    function HeadProbe() {
      return <span data-test-one-line={useContext(PlatformPageOneLineHead)} />;
    }
    shell.inPage.draw = name => <>{drawReview?.(name)}<HeadProbe /></>;
    geometry.width = before;
    seed(split(group(['p0']), group(['s1'])), ['s1']);
    await waitFor(() => { expect(side('s1')).toBeVisible(); });
    drawingLog.commits.length = 0;
    await waitFor(() => { expect(probe.strip?.inFront).toEqual(['', 's1']); });
    if (before === 1208) await screen.findByRole('separator', { name: '두 화면 너비 조절' });
    const mainNote = screen.getByRole<HTMLInputElement>('textbox', { name: 'a note' });
    const sideNote = await screen.findByRole<HTMLInputElement>('textbox', { name: 'b note' });
    fireEvent.change(mainNote, { target: { value: 'first draft' } });
    fireEvent.change(sideNote, { target: { value: 'side draft' } });
    const ports = [first(), side('s1').querySelector<HTMLElement>('[data-side-scroll]')!];
    const offsets = [90, 65];
    ports.forEach((port, index) => { port.scrollTop = offsets[index]; fireEvent.scroll(port); });
    drawingLog.commits.length = 0;
    const close = await review();
    // Simulate the browser clamping the scrollports when their contents are hidden.
    ports.forEach(port => { port.scrollTop = 0; fireEvent.scroll(port); });
    resize(after);
    fireEvent.click(close);
    await shell.settle();
    expect(drawingLog.commits.some(commit => commit.floor)).toBe(true);
    expect(drawingLog.commits.some(commit => !commit.floor)).toBe(true);
    for (const commit of drawingLog.commits) {
      const visible = commit.cards.every(card => !card.hidden);
      if (!visible) expectConcealed(commit);
      expect(commit.floor).toBe(visible);
      expect(Boolean(commit.basis)).toBe(visible);
      expect(commit.stack).toBe(visible && after === 500);
      expect(commit.splitter).toBe(visible && after === 1208);
      expect(commit.loading).toBe(false);
      if (visible) expect(commit.strip).toEqual({ stacked: after === 500, inFront: ['', 's1'] });
      for (const card of commit.cards) {
        expect(card.place.includes('border-border-pane')).toBe(visible);
        expect(card.oneLine).toBe(String(visible));
      }
    }
    expect(ports.map(port => port.scrollTop)).toEqual(offsets);
    expect(mainNote).toHaveValue('first draft');
    expect(sideNote).toHaveValue('side draft');
    await act(async () => { addThird(); });
    await waitFor(() => { expect(dock()).toBeTruthy(); });
    expect(ports.map(port => port.scrollTop)).toEqual(offsets);
  },
);

it.each([false, true])('leaves a cold dock failure behind on Back, then opens a dock (%s)', async nextDock => {
  drawingLog.commits = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakDock = true;
  // The ordering of these entries is what a reload of a dock opened from one screen sees.
  const replace = history.replaceState.bind(history);
  const replaceState = vi.spyOn(history, 'replaceState').mockImplementationOnce((state, unused, url) => {
    replace({ ...state, apTab: { ...state.apTab, side: [] } }, unused, url);
    history.pushState({ ...state, apIdx: 1 }, unused, url);
  });
  seed(split(group(['p0', 's1']), group(['s2'])), ['s1', 's2']);
  replaceState.mockRestore();
  await screen.findByRole('button', { name: '다시 시도' });
  drawingLog.commits.length = 0;
  await shell.go(() => history.back());
  expect(first()).toBeVisible();
  expect(side('s1')).toBeNull();
  probe.breakDock = false;
  await act(async () => {
    pushSides([{ id: 'new', screen: address('b') }, ...(nextDock ? [{ id: 's2', screen: address('c') }] : [])]);
    shell.main.sideFocus.ask('new');
  });
  expect(drawingLog.commits.every(commit => !commit.notice)).toBe(true);
  for (const commit of drawingLog.commits) {
    if (commit.focus === 'platform-side-new') expect(commit.cards.find(card => card.id === commit.focus)?.hidden).toBe(false);
  }
  expectMatchingDrawing(drawingLog.commits);
  expect(side('new')).toBeVisible();
  expect(document.activeElement).toBe(side('new'));
  expect(shell.main.focusRequest).toBeNull();
});

it('shows a loading cover until a cold dock download fails, then shows its retry beside one screen', async () => {
  drawingLog.commits = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const status = vi.spyOn(tabDockModule, 'status').mockReturnValue({ status: 'loading' });
  const view = seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(first().querySelector('[inert] input')).toBeTruthy(); });
  expect(drawingLog.commits.some(commit => commit.cards.find(card => card.id === MAIN_CARD_ID)?.mounted)).toBe(true);
  expect(drawingLog.commits.length).toBeGreaterThan(0);
  for (const commit of drawingLog.commits) {
    expectConcealed(commit);
    expect(commit.loading).toBe(true);
    expect(commit.notice).toBe(false);
  }
  drawingLog.commits.length = 0;
  status.mockReturnValue({ status: 'failed', error: new Error('fixture dock download failed') });
  view.rerender(<Profiler id="shell" onRender={recordDrawing}>{shell.app()}</Profiler>);
  await screen.findByRole('button', { name: '다시 시도' });
  for (const commit of drawingLog.commits) {
    expect(commit.loading).toBe(false);
    expect(commit.dockHidden).toBeUndefined();
    expect(commit.floor).toBe(false);
    expect(commit.cards.filter(card => !card.hidden).map(card => card.id)).toEqual([MAIN_CARD_ID]);
    if (commit.strip) expect(commit.strip.inFront).toEqual(['']);
  }
});

it('retires a failed dock on Back under review and draws it again on Forward', async () => {
  drawingLog.commits = [];
  const review = reviewer();
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  await act(async () => { pushSides([{ id: 's1', screen: address('b') }, { id: 's2', screen: address('c') }]); });
  await waitFor(() => { expect(dock()).toBeVisible(); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakDock = true;
  resize(1100);
  await screen.findByRole('button', { name: '다시 시도' });
  const close = await review();
  await shell.go(() => history.back());
  expect(shell.main.sides).toHaveLength(0);
  const afterBack = drawingLog.commits.length;
  probe.breakDock = false;
  await shell.go(() => history.forward());
  expect(shell.main.sides).toHaveLength(2);
  expect(close).toBeVisible();
  fireEvent.click(close);
  await shell.settle();
  const returned = drawingLog.commits.slice(afterBack);
  expect(returned.every(commit => !commit.notice)).toBe(true);
  const exposed = returned.filter(commit => commit.floor);
  expect(exposed.length).toBeGreaterThan(0);
  for (const commit of exposed) {
    expect(commit.dockHidden).toBe(false);
    expect(commit.groups.flatMap(group => group.tabs.map(tab => tab.pane))).toEqual(['p0', 's1', 's2']);
    expect(commit.handles).toHaveLength(2);
  }
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  expect(side('s1')).not.toBeVisible();
});

it('reserves a real page head corner for the close and maximize controls of a split', async () => {
  const review = reviewer();
  seed(group(['p0']), []);
  await screen.findByRole('textbox', { name: 'a note' });
  expect.soft(first().querySelector('[data-page-head-corner]')).toBeNull();

  await act(async () => { pushSides([{ id: 's1', screen: address('b') }]); });
  await screen.findByRole('textbox', { name: 'b note' });
  expect.soft(first().querySelector('[data-page-head-corner] .w-8')).toBeTruthy();
  expect.soft(side('s1').querySelector('[data-page-head-corner]')).toHaveClass('w-9');

  const close = await review('/mars/a?v=1');
  const copy = within(first()).getByRole('region', { name: /검토/ });
  await within(copy).findByRole('textbox');
  expect.soft(copy.querySelector('[data-page-head-corner]')).toBeNull();
  expect.soft(side('s1').querySelector('[data-page-head-corner]')).toHaveClass('w-9');
  fireEvent.click(close);
  await act(async () => { addThird(); });
  await waitFor(() => {
    for (const card of [first(), side('s1')]) {
      expect(card.querySelector('[data-page-head-corner] [data-pane-maximize]')).toBeTruthy();
    }
  });
  resize(500);
  expect.soft(first().querySelector('[data-page-head-corner] .w-8')).toBeTruthy();
  expect.soft(side('s1').querySelector('[data-page-head-corner]')).toHaveClass('w-9');
});

it('keeps the pair, its draft, focus and pending request after a failed dock and a failed Retry', async () => {
  drawingLog.commits = [];
  seed({ ...split(group(['p0']), group(['s1'])), sizes: [30, 70] } as LayoutNode, ['s1']);
  const note = await screen.findByRole('textbox', { name: 'b note' });
  fireEvent.change(note, { target: { value: 'draft' } });
  act(() => { note.focus(); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakForPane = 's2';
  await act(async () => {
    addThird();
    shell.main.sideFocus.ask('s2');
  });
  const expectRollback = () => {
    expect(first()).toBeVisible();
    expect(side('s1')).toBeVisible();
    expect(side('s2')).not.toBeVisible();
    expect(dock()).toBeNull();
    expect(screen.getByRole('separator', { name: '두 화면 너비 조절' })).toHaveAttribute('aria-valuenow', '30');
    expect(note).toHaveValue('draft');
    expect(note).toHaveFocus();
    expect(shell.main.focusRequest?.place).toBe('side:s2');
    expect(drawingLog.commits!.every(commit => commit.focus !== 'platform-side-s2')).toBe(true);
  };
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expectRollback();
  fireEvent.click(retry);
  expect(await screen.findByRole('button', { name: '다시 시도' })).not.toBe(retry);
  expectRollback();
  probe.breakForPane = null;
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await waitFor(() => { expect(side('s2')).toHaveFocus(); });
  expect(side('s2')).toBeVisible();
  expect(shell.main.focusRequest).toBeNull();
  expect(note).toHaveValue('draft');
});

it.each(['revision', 'tab'] as const)('starts a fresh attempt after a failed dock on %s change', async change => {
  drawingLog.commits = [];
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2'], undefined, 'p0', true);
  await waitFor(() => { expect(dock()).toBeVisible(); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakDock = true;
  resize(1100);
  await screen.findByRole('button', { name: '다시 시도' });
  probe.breakDock = false;
  drawingLog.commits.length = 0;
  if (change === 'revision') shell.publish();
  else {
    const from = history.state;
    const to = { ...from, apIdx: from.apIdx + 1, apTab: { ...from.apTab, tab: 'other' } };
    await act(async () => {
      history.pushState(to, '');
      window.dispatchEvent(new PopStateEvent('popstate', { state: to }));
    });
    expect(shell.main.tab).toBe('other');
    await waitFor(() => { expect(dock()).toBeVisible(); });
    await shell.go(() => history.back());
    expect(shell.main.tab).toBe('tab');
  }
  await waitFor(() => { expect(dock()).toBeVisible(); });
  expect(drawingLog.commits.every(commit => !commit.notice)).toBe(true);
  expectMatchingDrawing(drawingLog.commits);
});

it.each([
  { width: 1208, ids: ['s1'], tree: split(group(['p0']), group(['s1'])) },
  { width: 500, ids: ['s1'], tree: group(['p0', 's1']) },
  { width: 1208, ids: ['s1', 's2'], tree: split(group(['p0']), group(['s1']), group(['s2'])) },
  { width: 500, ids: ['s1', 's2', 's3'], tree: split(group(['p0', 's1']), group(['s2']), group(['s3'])) },
  { width: 1208, ids: ['s1', 's2', 's3'], tree: split(group(['p0', 's1']), group(['s2']), group(['s3'])) },
])('closes the first of $ids at $width and traverses the same places twice', async ({ width, ids, tree }) => {
  geometry.width = width;
  seed(tree, ids);
  await within(first()).findByRole('textbox', { name: 'a note' });
  const close = within(first()).getByRole('button', { name: '첫 화면 닫기' });
  expect(close.closest('[data-first-close-home]')?.classList.contains('sticky')).toBe(true);
  expect(close.closest('[data-platform-page]')).toBeNull();
  const kept = ids.slice(1).filter(id => !side(id).hidden).map(id => ({
    id, card: side(id), input: side(id).querySelector('input'),
    hidden: watch(side(id), 'hidden'), inert: watch(side(id), 'inert'),
  }));
  const firstHidden = watch(first(), 'hidden');
  const firstInert = watch(first(), 'inert');
  const user = userEvent.setup();
  await user.click(close);
  await waitFor(() => { expect(shell.main.first).toBe('s1'); });
  await within(first()).findByRole('textbox', { name: 'b note' });
  expect(document.activeElement === first()).toBe(true);
  expect(firstHidden()).toEqual([]);
  expect(firstInert()).toEqual([]);
  if (ids.length > 1) expect(first()).toHaveAttribute('data-working', 'true');
  for (let count = 0; count < 2; count += 1) {
    await shell.go(() => { history.back(); });
    expect(shell.main.sides.map(({ id }) => id)).toEqual(ids);
    await shell.go(() => { history.forward(); });
    expect(shell.main.sides.map(({ id }) => id)).toEqual(ids.slice(1));
  }
  for (const { id, card, input, hidden, inert } of kept) {
    expect(side(id) === card && card.querySelector('input') === input).toBe(true);
    expect(hidden()).toEqual([]);
    expect(inert()).toEqual([]);
  }
});

it('passes Delete focus to the visible card when the nearest panel is behind it', async () => {
  geometry.width = 500;
  seed(split(group(['p0']), group(['s1', 's2'], 's2'), group(['s3'])), ['s1', 's2', 's3']);
  const deleted = await waitFor(() => {
    const tab = dock()?.querySelector<HTMLElement>('[data-tab-panel-id="s3"]');
    expect(tab).toBeTruthy();
    return tab!;
  });
  act(() => { deleted.focus(); });
  await userEvent.keyboard('{Delete}');
  expect(shell.main.sides.map(({ id }) => id)).toEqual(['s1', 's2']);
  expect(document.activeElement?.closest('[data-tab-panel-id]')?.getAttribute('data-tab-panel-id')).toBe('p0');
});

it('keeps Delete recovery in the maximized group when the nearest tab is in a hidden group', async () => {
  seed(split(group(['p0']), group(['s1', 's2'], 's2'), group(['s3'])), ['s1', 's2', 's3']);
  await waitFor(() => { expect(first().querySelector('[data-pane-maximize]')).toBeTruthy(); });
  const gone = dock()!.querySelector<HTMLElement>('[data-tab-panel-id="s3"]')!;
  fireEvent.click(first().querySelector('[data-pane-maximize]')!);
  const front = dock()!.querySelector<HTMLElement>('[data-tab-panel-id="p0"]')!;
  act(() => { front.focus(); });
  // Route a Delete started on the other group's tab just as that group goes out of view.
  fireEvent.keyDown(gone, { key: 'Delete' });
  expect(shell.main.sides.map(({ id }) => id)).toEqual(['s1', 's2']);
  expect(document.activeElement?.closest('[data-tab-panel-id]')?.getAttribute('data-tab-panel-id')).toBe('p0');
});

it('keeps an unavailable first-screen close focusable and tells the reason', async () => {
  seed(split(group(['p0']), group(['s1'])), ['s1']);
  await act(async () => { pushSides([{ id: 's1', screen: address('missing') }]); });
  const button = await within(first()).findByRole('button', { name: '첫 화면 닫기', description: '이어 열 수 있는 옆 화면이 없습니다.' });
  const entry = history.state;
  act(() => { button.focus(); });
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute('aria-disabled', 'true');
  await userEvent.keyboard('{Enter}');
  expect(history.state).toEqual(entry);
});

it('asks before closing first, and only an accepted answer changes the entry and moves focus', async () => {
  seed(split(group(['p0']), group(['s1'])), ['s1']);
  fireEvent.change(await within(first()).findByRole('textbox', { name: 'a note' }), { target: { value: 'unsaved' } });
  const button = within(first()).getByRole('button', { name: '첫 화면 닫기' });
  await userEvent.click(button);
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '머무르기' }));
  expect(shell.main.first).toBeUndefined();
  expect(within(first()).getByRole('textbox', { name: 'a note' })).toHaveValue('unsaved');
  await userEvent.click(button);
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '변경 버리고 이동' }));
  await within(first()).findByRole('textbox', { name: 'b note' });
  await waitFor(() => { expect(first()).toHaveFocus(); });
});

it('leaves both screens and the close control in place when the browser refuses the write', async () => {
  seed(split(group(['p0']), group(['s1'])), ['s1']);
  const button = await within(first()).findByRole('button', { name: '첫 화면 닫기' });
  const prior = history.state;
  const write = vi.spyOn(history, 'pushState').mockImplementation(() => {});
  await userEvent.click(button);
  expect(write).toHaveBeenCalled();
  expect(history.state).toEqual(prior);
  expect(button).toHaveFocus();
  expect(side('s1').hidden).toBe(false);
});

it.each([false, true])('recovers first-tab Delete in the departing group (confirmation: %s)', async confirm => {
  seed(split(group(['s1']), group(['p0', 's2'])), ['s1', 's2']);
  const note = await within(first()).findByRole('textbox', { name: 'a note' });
  if (confirm) fireEvent.change(note, { target: { value: 'draft' } });
  const tab = dock()!.querySelector<HTMLElement>('[data-tab-panel-id="p0"]')!;
  expect(tab).toHaveAttribute('aria-keyshortcuts', 'Delete');
  act(() => { tab.focus(); });
  await userEvent.keyboard('{Delete}');
  if (confirm) await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '변경 버리고 이동' }));
  await waitFor(() => { expect(dock()).toBeNull(); });
  expect(side('s2')).toHaveFocus();
});

it('describes unavailable first-tab Delete without advertising the shortcut', async () => {
  seed(group(['p0', 's1']), ['s1']);
  await act(async () => { pushSides([{ id: 's1', screen: address('missing') }]); });
  const tab = await waitFor(() => {
    const element = dock()?.querySelector<HTMLElement>('[data-tab-panel-id="p0"]');
    expect(element).toBeTruthy();
    return element!;
  });
  expect(tab).toHaveAccessibleDescription('이어 열 수 있는 옆 화면이 없습니다.');
  expect(tab).not.toHaveAttribute('aria-keyshortcuts');
  const entry = history.state;
  act(() => { tab.focus(); });
  await userEvent.keyboard('{Delete}');
  expect(history.state).toEqual(entry);
  expect(tab).toHaveFocus();
});

it('closes first by dock Delete twice, can reopen beside, and remembers the promoted place across switch and reload', async () => {
  const view = seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2'], undefined, 'p0', true);
  const firstTab = await waitFor(() => {
    const tab = dock()?.querySelector<HTMLElement>('[data-tab-panel-id="p0"]');
    expect(tab).toBeTruthy();
    return tab!;
  });
  act(() => { firstTab.focus(); });
  await userEvent.keyboard('{Delete}');
  await within(first()).findByRole('textbox', { name: 'b note' });
  expect(shell.main.first).toBe('s1');
  await userEvent.click(within(first()).getByRole('button', { name: '첫 화면 닫기' }));
  await within(first()).findByRole('textbox', { name: 'c note' });
  expect(shell.main.first).toBe('s2');
  expect(within(first()).queryByRole('button', { name: '첫 화면 닫기' })).toBeNull();
  await shell.beside('b');
  await shell.go(() => { history.back(); });
  expect(shell.main.first).toBe('s2');
  expect(shell.main.sides).toEqual([]);
  await act(async () => { shell.main.activate('other', '/mars/a?v=1'); });
  await shell.go(() => { history.back(); });
  expect(shell.main.first).toBe('s2');
  view.unmount();
  resetLiveTabsForTests();
  shell.mount();
  await within(first()).findByRole('textbox', { name: 'c note' });
  expect(shell.main.first).toBe('s2');
});

it('remounts a promoted screen even when both show the same menu and leaves focus outside alone', async () => {
  seed(split(group(['p0']), group(['s1'])), ['s1']);
  await act(async () => { pushSides([{ id: 's1', screen: address('a') }]); });
  const prior = await within(first()).findByRole('textbox', { name: 'a note' });
  const aside = screen.getByRole('link', { name: '본문으로 건너뛰기' });
  act(() => { aside.focus(); });
  fireEvent.click(within(first()).getByRole('button', { name: '첫 화면 닫기' }));
  expect(shell.main.first).toBe('s1');
  expect((await within(first()).findByRole('textbox', { name: 'a note' })) === prior).toBe(false);
  expect(aside).toHaveFocus();
});

it('keeps each set’s arrangement by pane id across a promotion, Back, Forward and reload', async () => {
  const tree = { ...split(group(['p0']), group(['s1']), group(['s2'])), sizes: [30, 30, 40] } as LayoutNode;
  const view = seed(tree, ['s1', 's2']);
  await within(first()).findByRole('textbox', { name: 'a note' });
  const oldBox = first().style.getPropertyValue('--pane-width');
  expect(oldBox).not.toBe('');
  await userEvent.click(within(first()).getByRole('button', { name: '첫 화면 닫기' }));
  const separator = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
  const before = Number(separator.getAttribute('aria-valuenow'));
  fireEvent.keyDown(separator, { key: 'ArrowRight' });
  const changed = Number(separator.getAttribute('aria-valuenow'));
  expect(changed).toBeGreaterThan(before);
  const paneIds = () => JSON.parse(sessionStorage.getItem(`platform:tabs:${location.origin}/ ${shell.session.user.id}`)!).board.sheets[0]
    .panes.map(({ id }: { id: string }) => id);
  expect(paneIds()).toEqual(['s1', 's2']);
  view.unmount();
  resetLiveTabsForTests();
  const reloaded = shell.mount();
  await within(first()).findByRole('textbox', { name: 'b note' });
  expect(await screen.findByRole('separator', { name: '두 화면 너비 조절' })).toHaveAttribute('aria-valuenow', String(changed));
  await shell.go(() => { history.back(); });
  expect(paneIds()).toEqual(['p0', 's1', 's2']);
  expect(first().style.getPropertyValue('--pane-width')).toBe(oldBox);
  expect(side('s1').hidden).toBe(false);
  await shell.go(() => { history.forward(); });
  expect(screen.getByRole('separator', { name: '두 화면 너비 조절' })).toHaveAttribute('aria-valuenow', String(changed));
  reloaded.unmount();
});

it('promotes the first side whose address can open and leaves the unopenable side under its own id', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await act(async () => { pushSides([{ id: 's1', screen: address('missing') }, { id: 's2', screen: address('c') }]); });
  await userEvent.click(await within(first()).findByRole('button', { name: '첫 화면 닫기' }));
  expect(shell.main.first).toBe('s2');
  expect(shell.main.sides.map(({ id }) => id)).toEqual(['s1']);
  await within(first()).findByRole('textbox', { name: 'c note' });
});

it('keeps the promoted screen visible in the fallback if drawing the remaining dock fails', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2']), group(['s3'])), ['s1', 's2', 's3']);
  const close = await within(first()).findByRole('button', { name: '첫 화면 닫기' });
  const kept = await within(side('s2')).findByRole('textbox', { name: 'c note' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  probe.breakDock = true;
  await userEvent.click(close);
  await screen.findByRole('button', { name: '다시 시도' });
  expect(shell.main.first).toBe('s1');
  await within(first()).findByRole('textbox', { name: 'b note' });
  expect(side('s2').hidden).toBe(false);
  expect(side('s2').querySelector('input') === kept).toBe(true);
});

/** The one card that is worked in; the skip link goes there. */
const workedIn = () => {
  const card = [first(), ...document.querySelectorAll<HTMLElement>('[data-side-screen]')].filter(card => card.dataset.working === 'true');
  act(() => { screen.getByRole('link', { name: '본문으로 건너뛰기' }).click(); });
  return [card.map(({ id }) => id), document.activeElement?.id];
};
it('a request that keeps the focus where it is does not take the screen being worked in back from a later focus', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  const note = await within(first()).findByRole('textbox', { name: 'a note' });
  await waitFor(() => { expect(side('s1')).toBeVisible(); });
  act(() => { note.focus(); });
  probe.holdList = true;
  await act(async () => { shell.main.closeSide('s2'); });
  expect(shell.main.focusRequest).toMatchObject({ place: 'main', focus: 'keep' });
  act(() => { side('s1').focus(); });
  await act(async () => { probe.holdList = false; probe.releaseList!(); });
  await waitFor(() => { expect(shell.main.focusRequest).toBeNull(); });
  expect(document.activeElement).toBe(side('s1'));
  expect(workedIn()).toEqual([['platform-side-s1'], 'platform-side-s1']);
});

describe('a tab that Firefox chooses at the release', () => {
  const tabOf = (id: string) => dock()!.querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`)!;
  /** Two cells: s2 is behind the first screen and s3 behind s1. The focus is on s1. */
  const twoCells = async () => {
    seed(split(group(['p0', 's2'], 'p0'), group(['s1', 's3'], 's1')), ['s1', 's2', 's3']);
    await waitFor(() => { expect(dock()?.querySelectorAll('[data-tab-panel-id]')).toHaveLength(4); });
    await waitFor(() => { expect(side('s1')).toBeVisible(); });
    act(() => { side('s1').focus(); });
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Gecko/20100101 Firefox/140.0');
  };

  it('keeps the choice in another cell, whatever makes the next one', async () => {
    await twoCells();
    await userEvent.click(tabOf('s2'));
    await userEvent.click(tabOf('s3'));
    expect([side('s2').hidden, side('s3').hidden]).toEqual([false, false]);
    expect(workedIn()).toEqual([['platform-side-s3'], 'platform-side-s3']);
    await userEvent.click(tabOf('p0'));
    fireEvent.contextMenu(tabOf('s1'));
    expect([first().hidden, side('s1').hidden]).toEqual([false, false]);
  });

  it('leaves a later press on a card, which moves no focus, the screen that is worked in', async () => {
    await twoCells();
    await userEvent.click(tabOf('s2'));
    fireEvent.pointerDown(side('s1'));
    await shell.settle();
    expect(tabOf('s2')).toHaveFocus();
    expect(workedIn()).toEqual([['platform-side-s1'], 'platform-side-s1']);
  });

  it('leaves a later focus the screen that is worked in', async () => {
    await twoCells();
    await userEvent.click(tabOf('s2'));
    act(() => { side('s1').focus(); });
    await shell.settle();
    expect(workedIn()).toEqual([['platform-side-s1'], 'platform-side-s1']);
  });
});

it('the menu of a tab with no press before it works in the screen of that tab', async () => {
  seed(split(group(['p0', 's2'], 'p0'), group(['s1'])), ['s1', 's2']);
  const tab = await waitFor(() => { const at = dock()?.querySelector<HTMLElement>('[data-tab-panel-id="s2"]'); expect(at).toBeTruthy(); return at!; });
  await waitFor(() => { expect(side('s1')).toBeVisible(); });
  act(() => { side('s1').focus(); });
  fireEvent.contextMenu(tab);
  await waitFor(() => { expect(side('s2')).toBeVisible(); });
  expect(side('s2')).toHaveAttribute('data-working', 'true');
});

it('a request that keeps the focus on the tab of a screen leaves that screen in front as the area gets narrow', async () => {
  seed(split(group(['s1']), group(['p0']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(side('s1')).toBeVisible(); });
  act(() => { side('s1').focus(); });
  const tab = dock()!.querySelector<HTMLElement>('[data-tab-panel-id="p0"]')!;
  act(() => { tab.focus(); });
  probe.holdList = true;
  await act(async () => { shell.main.closeSide('s2'); });
  expect(shell.main.focusRequest).toMatchObject({ place: 'main', focus: 'keep' });
  resize(500);
  await act(async () => { probe.holdList = false; probe.releaseList!(); });
  await waitFor(() => { expect(shell.main.focusRequest).toBeNull(); });
  await shell.settle();
  expect([first().hidden, side('s1').hidden]).toEqual([false, true]);
});
