import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformPage, PlatformPageMenuGroup } from '@ap/components';
import { groupId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '@ap/kernel';
import { testAdapter } from '@ap/kernel/testing';
import { MenuTabsProvider, type MenuTabs } from '../menuPick';
import { ApplyConditionsItem } from '../ApplyConditionsItem';
import { app, click, eachTabsApp, entry, host, main, otherPerson, registry, session, settle, start, stubLayout } from './test-support';

/** «이 조건을 모든 칸에 적용» in the `⋯` of the page of each card (#4523). */
eachTabsApp();
beforeEach(stubLayout);

const T1 = '?v=1&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00';
const T2 = '?v=1&from=2026-08-01T00:00:00&to=2026-08-02T00:00:00';
const LABEL = '이 조건을 모든 칸에 적용';
const cardOf = (id: string) => document.getElementById(id === '' ? 'platform-main' : `platform-side-${id}`)!;
const more = (id: string) => within(cardOf(id)).queryByRole('button', { name: '더보기' });
/** Of its own each time: a document remembers the tab it showed last, and `activate` writes nothing for the shown one. */
let shows = 0;
const show = async (...sides: [id: string, menuId: string, query: string][]) => {
  const view = await start(`/mars/a${T1}`);
  await act(async () => { main.activate(`t-${++shows}`, `/mars/a${T1}`, sides.map(([id, menuId, query]) => ({ id, screen: { menuId, params: {}, query } }))); });
  for (const id of ['', ...sides.map(([id]) => id)]) await waitFor(() => { expect(more(id)).toBeTruthy(); });
  await settle();
  return view;
};
const press = async (button: HTMLElement) => { act(() => { button.focus(); }); await userEvent.keyboard('{Enter}'); await settle(); };
const fromOf = (query: string) => new URLSearchParams(query).get('from');

const menu = () => screen.queryByRole('group', { name: '기타 페이지 동작' });

describe('what a pane does to the others, in the menu of its page (#4523)', () => {
  it('is not there for one screen, and goes with the last screen beside it', async () => {
    await start(`/mars/a${T1}`);
    await settle();
    expect(more('')).toBeNull();
    await act(async () => { main.setSide({ menuId: 'b', params: {}, query: T2 }); });
    await waitFor(() => { expect(more('')).toBeTruthy(); });
    await act(async () => { main.closeSide(main.sides[0].id); });
    await waitFor(() => { expect(more('')).toBeNull(); });
  });

  it.each([
    ['a plain pair', [['s1', 'b', T2]]],
    ['a dock', [['s1', 'b', T2], ['s2', 'c', T2]]],
  ] as [string, [string, string, string][]][])('applies the conditions of the first and of a side card in %s, and gives focus back to its button', async (_name, sides) => {
    await show(...sides);
    await press(more('')!);
    expect(within(screen.getByRole('group', { name: '칸' })).getAllByRole('button')).toHaveLength(1);
    await click(await screen.findByRole('button', { name: LABEL }));
    await waitFor(() => { expect(main.sides.map(one => fromOf(one.screen.query))).toEqual(sides.map(() => '2026-09-01T00:00:00')); });
    await waitFor(() => { expect(menu()).toBeNull(); });
    await settle();
    expect(document.activeElement).toBe(more(''));

    await act(async () => { host.setGlobal({ from: '2026-07-01T00:00:00', to: '2026-07-02T00:00:00' }); });
    await press(more('s1')!);
    await click(await screen.findByRole('button', { name: LABEL }));
    await waitFor(() => { expect(fromOf(host.appliedUrl.split('?')[1])).toBe('2026-09-01T00:00:00'); });
    await settle();
    expect(document.activeElement).toBe(more('s1'));
  });

  it('gives focus back to the button when an unsaved edit in the first screen asked before the conditions were written', async () => {
    const Draft = () => {
      const [note, setNote] = useState('');
      useUnsavedGuard(note !== '', { leaves: 'address' });
      return <PlatformPage><input aria-label="draft" value={note} onChange={event => { setNote(event.target.value); }} /></PlatformPage>;
    };
    const menus = createRegistry({
      spaces: registry.spaces, groups: registry.groups, platformHomeMenuId: 'start',
      menus: [entry('a', { primary: true, component: Draft }), entry('b'), entry('start', { path: '/home', group: groupId('home'), primary: true })],
    });
    await start(`/mars/a${T1}`, menus);
    await act(async () => { main.activate('t-guarded', `/mars/a${T1}`, [{ id: 's1', screen: { menuId: 'b', params: {}, query: T2 } }]); });
    await waitFor(() => { expect(more('s1')).toBeTruthy(); });
    await userEvent.type(await screen.findByRole('textbox', { name: 'draft' }), 'x');
    await press(more('s1')!);
    await click(await screen.findByRole('button', { name: LABEL }));
    const leave = await screen.findByRole('button', { name: '변경 버리고 이동' });
    act(() => { leave.focus(); });
    await userEvent.keyboard('{Enter}');
    await waitFor(() => { expect(fromOf(host.appliedUrl.split('?')[1])).toBe('2026-08-01T00:00:00'); });
    await waitFor(() => { expect(screen.queryByRole('alertdialog')).toBeNull(); });
    await settle();
    expect(document.activeElement).toBe(more('s1'));
  });

  const button = () => screen.findByRole('button', { name: '더보기' });
  const shut = async () => { fireEvent.keyDown(menu()!, { key: 'Escape' }); await waitFor(() => { expect(menu()).toBeNull(); }); };
  const item = () => screen.getByRole('button', { name: LABEL });

  it('applies the moment it is picked, once for each opening, and focus is back on the button before the menu is gone', async () => {
    // jsdom plays no animation, so the layer is told that each of its two states has one, and stays.
    const styles = window.getComputedStyle.bind(window);
    vi.stubGlobal('getComputedStyle', (element: Element, pseudo?: string | null) => new Proxy(styles(element, pseudo), {
      get(all, key) {
        if (key === 'animationName') return element.getAttribute('data-state') ?? 'none';
        const value: unknown = Reflect.get(all, key, all);
        return typeof value === 'function' ? value.bind(all) : value;
      },
    }));
    await show(['s1', 'b', T2]);
    await press(more('')!);
    await waitFor(() => { expect(item()).not.toHaveAttribute('aria-disabled'); });
    const picked = item();
    fireEvent.click(picked);
    expect([fromOf(main.sides[0].screen.query), menu()?.getAttribute('data-state'), document.activeElement === more('')]).toEqual(['2026-09-01T00:00:00', 'closed', true]);
    // A double click.
    fireEvent.click(picked);
    await settle();
    expect([...document.querySelectorAll('[data-toast-item]')].map(toast => toast.textContent)).toEqual([expect.stringContaining('실행 취소')]);
    // Opened again before the layer is gone, it takes a pick of its own.
    fireEvent.click(more('')!);
    await waitFor(() => { expect(menu()).toHaveAttribute('data-state', 'open'); });
    await settle();
    fireEvent.click(item());
    await settle();
    expect(document.body.textContent).toContain('다른 칸에 바꿀 조건이 없습니다');
  });

  it('can be picked where the address of the first screen ends with a slash', async () => {
    await start(`/mars/a/${T1}`);
    await act(async () => { main.setSide({ menuId: 'b', params: {}, query: T2 }); });
    await waitFor(() => { expect(more('')).toBeTruthy(); });
    await settle();
    expect(host.appliedUrl.split('?')[0]).toBe('/mars/a/');
    await press(more('')!);
    await click(item());
    await waitFor(() => { expect(fromOf(main.sides[0].screen.query)).toBe('2026-09-01T00:00:00'); });
  });

  it('writes nothing when the same click first brought the first screen to another address', async () => {
    await show(['s1', 'b', T2]);
    await press(more('')!);
    await waitFor(() => { expect(item()).not.toHaveAttribute('aria-disabled'); });
    const listener = () => { host.navigate('/mars/a?v=1&from=2026-10-01T00:00:00&to=2026-10-02T00:00:00'); };
    window.addEventListener('click', listener, { capture: true, once: true });
    await click(item());
    await settle();
    expect([fromOf(host.appliedUrl.split('?')[1]), fromOf(main.sides[0].screen.query)]).toEqual(['2026-10-01T00:00:00', '2026-08-01T00:00:00']);
  });

  const another = () => { main.activate('t-other', `/mars/a${T1}`, [{ id: 's1', screen: { menuId: 'b', params: {}, query: T2 } }]); };
  it.each([
    ['another person signs in', (view: Awaited<ReturnType<typeof show>>) => { flushSync(() => { view.rerender(app(otherPerson)); }); flushSync(another); }],
    ['another tab is shown', () => { flushSync(another); }],
  ])('leaves the next tab alone when %s as focus goes back to the button', async (_name, change) => {
    const view = await show(['s1', 'b', T2]);
    await press(more('')!);
    await waitFor(() => { expect(item()).not.toHaveAttribute('aria-disabled'); });
    more('')!.addEventListener('focus', () => { change(view); }, { once: true });
    await click(item());
    await settle();
    expect([main.tab, main.sides.map(one => fromOf(one.screen.query))]).toEqual(['t-other', ['2026-08-01T00:00:00']]);
  });

  it('says why it is off to the keyboard, does nothing then, and can be used in the open menu once the reason is gone', async () => {
    const state = { off: '이유' as string | null, version: 0, tell: () => {} };
    const applyConditions = vi.fn(() => true);
    const value = { applyConditions, previewConditions: () => ({ reason: state.off ?? undefined }), conditionSources: { subscribe: (tell: () => void) => { state.tell = tell; return () => {}; }, version: () => state.version } } as unknown as MenuTabs;
    const group = { title: '칸', items: (pick: (action: () => void) => void) => <ApplyConditionsItem pane="s1" pick={pick} /> };
    window.history.replaceState(null, '', `/mars/a${T1}`);
    render(<I18nProvider><PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs><MenuTabsProvider value={value}><PlatformPageMenuGroup.Provider value={group}><PlatformPage>본문</PlatformPage></PlatformPageMenuGroup.Provider></MenuTabsProvider></PlatformProvider></I18nProvider>);
    await press(await button());
    const row = item();
    await waitFor(() => { expect(row).toHaveAccessibleDescription('이유'); });
    expect([row.getAttribute('aria-disabled'), document.activeElement === row]).toEqual(['true', true]);
    await userEvent.keyboard('{Enter}');
    expect([applyConditions.mock.calls.length, menu() !== null]).toEqual([0, true]);
    await act(async () => { Object.assign(state, { off: null, version: 1 }); state.tell(); });
    expect([row.isConnected, row.getAttribute('aria-disabled'), document.activeElement === row]).toEqual([true, null, true]);
    await userEvent.keyboard('{Enter}');
    expect(applyConditions).toHaveBeenCalledTimes(1);
    expect(applyConditions).toHaveBeenCalledWith(expect.objectContaining({ pane: 's1' }), expect.objectContaining({ runTabConditions: expect.any(Function) }));
    await waitFor(() => { expect(menu()).toBeNull(); });
    // What the last opening knew is asked again.
    state.off = '다른 이유';
    await press(await button());
    await waitFor(() => { expect(item()).toHaveAccessibleDescription('다른 이유'); });
    await shut();
  });
});
