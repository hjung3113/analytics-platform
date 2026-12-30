import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { DockLayoutBase } from '../DockLayout';
import type { DockEdit } from '../dockTypes';
import { fitFixture, group, installResizeObserver } from './harness';

const observer = installResizeObserver();
afterEach(cleanup);
afterAll(() => observer.restore());

const panels = ['a', 'b'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));
const fitA = fitFixture(group(['a', 'b'], 'a'));
const fitB = fitFixture(group(['a', 'b'], 'b'));
const move = { project: () => fitB, scope: {}, stored: fitA };
const label = () => 'Split';

it('commits a user activation before measuring and accepts the same press across the active-tab change', async () => {
  const onEdit = vi.fn();
  function ControlledDock() {
    const [layout, setLayout] = useState(fitA);
    return <DockLayoutBase panels={panels} layout={layout} label="Inner dock" separatorLabel={label} pointerMove={{ ...move, stored: layout }}
      onEdit={edit => {
        onEdit(edit);
        if (edit.kind === 'activate') setLayout(fitB);
      }} />;
  }
  render(<I18nProvider><ControlledDock /></I18nProvider>);
  const source = await screen.findByRole('tab', { name: 'b' });
  expect(source).toHaveAttribute('aria-selected', 'false');
  const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
  Object.assign(down, { pointerId: 1, pointerType: 'mouse', isPrimary: true });
  fireEvent(source, down);
  expect(onEdit).toHaveBeenCalledExactlyOnceWith({ kind: 'activate', panelId: 'b', user: true });
  expect(screen.getByRole('tab', { name: 'b' })).toHaveAttribute('aria-selected', 'true');
  expect(down.defaultPrevented).toBe(true);
});

it('keeps a nested mouse press on the inner dock edit channel', async () => {
  const onOuterEdit = vi.fn<(edit: DockEdit) => void>();
  const onInnerEdit = vi.fn<(edit: DockEdit) => void>();
  const outer = [{ id: 'outer', title: 'Outer', render: () =>
    <DockLayoutBase panels={panels} layout={fitA} label="Inner dock" separatorLabel={label} pointerMove={move} onEdit={onInnerEdit} />,
  }];
  render(<I18nProvider><DockLayoutBase panels={outer} layout={fitFixture(group(['outer']))}
    label="Outer dock" separatorLabel={label} onEdit={onOuterEdit} /></I18nProvider>);
  const source = await screen.findByRole('tab', { name: 'a' });
  await userEvent.setup().pointer({ keys: '[MouseLeft>]', target: source });
  expect(onInnerEdit).toHaveBeenCalledWith({ kind: 'activate', panelId: 'a', user: true });
  expect(onOuterEdit).not.toHaveBeenCalled();
});

const mouse = { pointerId: 1, pointerType: 'mouse', isPrimary: true };
const finger = { pointerId: 2, pointerType: 'touch', isPrimary: true };
/** jsdom drops the pointer fields of `fireEvent`. */
function contact(target: HTMLElement, type: string, pointer: typeof mouse) {
  fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }), pointer));
}

it.each(['nothing', 'a click by code', 'pointercancel', 'window blur', 'Escape', 'dragstart', 'another button'] as const)('in Firefox the release chooses the pressed tab, once, unless the press was ended before it: %s', async between => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Gecko/20100101 Firefox/140.0');
  const onEdit = vi.fn<(edit: DockEdit) => void>();
  render(<I18nProvider><DockLayoutBase panels={panels} layout={fitA} label="Dock" separatorLabel={label} onEdit={onEdit} /></I18nProvider>);
  const tab = await screen.findByRole('tab', { name: 'b' });
  // The press takes the focus from another control, whose blur is no blur of the window.
  act(() => { screen.getByRole('tab', { name: 'a' }).focus(); });
  const user = userEvent.setup();
  await user.pointer({ keys: '[MouseLeft>]', target: tab });
  if (between === 'a click by code') act(() => { tab.click(); });
  if (between === 'pointercancel') contact(tab, 'pointercancel', mouse);
  if (between === 'window blur') fireEvent.blur(window);
  if (between === 'Escape') fireEvent.keyDown(tab, { key: 'Escape' });
  if (between === 'dragstart') fireEvent.dragStart(tab);
  if (between === 'another button') fireEvent.mouseDown(tab, { button: 2, buttons: 3 });
  await new Promise(done => { requestAnimationFrame(() => { setTimeout(done, 0); }); });
  expect(onEdit).not.toHaveBeenCalled();
  await user.pointer({ keys: '[/MouseLeft]', target: tab });
  const chosen = between === 'nothing' || between === 'a click by code';
  expect(onEdit.mock.calls).toEqual(chosen ? [[{ kind: 'activate', panelId: 'b', user: true }]] : []);
  // The press is used up.
  fireEvent.click(tab, { detail: 1 });
  expect(onEdit).toHaveBeenCalledTimes(chosen ? 1 : 0);
  vi.restoreAllMocks();
});

it.each(['a finger outside lifts first', 'the click of a finger', 'two releases, then another tab'] as const)('in Firefox only the mouse ends the press of the mouse: %s', async order => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Gecko/20100101 Firefox/140.0');
  const onEdit = vi.fn<(edit: DockEdit) => void>();
  render(<I18nProvider><DockLayoutBase panels={panels} layout={fitA} label="Dock" separatorLabel={label} onEdit={onEdit} /><button type="button">outside</button></I18nProvider>);
  const b = await screen.findByRole('tab', { name: 'b' });
  const a = screen.getByRole('tab', { name: 'a' });
  const outside = screen.getByRole('button', { name: 'outside' });
  if (order === 'the click of a finger') {
    contact(b, 'pointerdown', mouse);
    fireEvent(b, Object.assign(new MouseEvent('click', { bubbles: true, detail: 1 }), finger));
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.click(b, { detail: 1 });
    expect(onEdit.mock.calls).toEqual([[{ kind: 'activate', panelId: 'b', user: true }]]);
  } else if (order === 'a finger outside lifts first') {
    contact(outside, 'pointerdown', finger);
    contact(b, 'pointerdown', mouse);
    contact(outside, 'pointerup', finger);
    contact(b, 'pointerup', mouse);
    fireEvent.click(b, { detail: 1 });
    expect(onEdit.mock.calls).toEqual([[{ kind: 'activate', panelId: 'b', user: true }]]);
  } else {
    contact(b, 'pointerdown', mouse);
    contact(b, 'pointerup', finger);
    contact(b, 'pointerup', mouse);
    fireEvent.click(b, { detail: 1 });
    contact(a, 'pointerdown', mouse);
    await new Promise(done => { setTimeout(done, 5); });
    contact(a, 'pointerup', mouse);
    fireEvent.click(a, { detail: 1 });
    expect(onEdit.mock.calls).toEqual([[{ kind: 'activate', panelId: 'b', user: true }], [{ kind: 'activate', panelId: 'a', user: true }]]);
  }
  vi.restoreAllMocks();
});

it('in Firefox a tab released outside the dock is not chosen, and the dock listens no more once it is gone', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Gecko/20100101 Firefox/140.0');
  const onEdit = vi.fn<(edit: DockEdit) => void>();
  const listen = vi.spyOn(window, 'addEventListener');
  const signals = () => listen.mock.calls.flatMap(([, , options]) => typeof options === 'object' && options.signal ? [options.signal] : []);
  const view = render(<I18nProvider><DockLayoutBase panels={panels} layout={fitA} label="Dock" separatorLabel={label} onEdit={onEdit} /><button type="button">outside</button></I18nProvider>);
  const tab = await screen.findByRole('tab', { name: 'b' });
  const before = signals().length;
  const user = userEvent.setup();
  await user.pointer([{ keys: '[MouseLeft>]', target: tab }, { keys: '[/MouseLeft]', target: screen.getByRole('button', { name: 'outside' }) }]);
  fireEvent.click(tab, { detail: 1 });
  expect(onEdit).not.toHaveBeenCalled();
  // A press adds no listener, so none can outlive it.
  expect(signals()).toHaveLength(before);
  view.unmount();
  expect(before).toBeGreaterThan(0);
  expect(signals().every(({ aborted }) => aborted)).toBe(true);
  vi.restoreAllMocks();
});
