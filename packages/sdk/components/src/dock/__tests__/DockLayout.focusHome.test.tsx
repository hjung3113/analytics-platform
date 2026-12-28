import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { isFocusUnclaimed } from '@ap/ui';
import { keepFocusAfterPanelAdd } from '../focusTab';
import { programmaticFocus } from '../programmaticFocus';
import type { DockNode } from '../schema';
import { group, installResizeObserver, mountDock, resetMounts, row } from './harness';

// Every dock panel keeps the focus of a control inside it that goes away, also when the panel itself changes place in the same commit (#4971).
const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
beforeEach(() => { resetMounts(); });
afterEach(() => { cleanup(); });

let refuse: () => void;
function Body({ id }: { id: string }) {
  const [refused, setRefused] = useState(false);
  if (id === 'a') refuse = () => { setRefused(true); };
  return refused ? <p>이 내용을 볼 수 없습니다</p> : <button type="button">control {id}</button>;
}
const panel = (id: string) => document.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
const settle = () => act(async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => { setTimeout(resolve); }); });
const apart = row([50, 50], group(['a']), group(['b']));
const start = async (layout: DockNode = apart) => {
  const dock = mountDock({ layout, ids: ['a', 'b'], inner: id => <Body id={id} /> });
  const control = await screen.findByRole('button', { name: 'control a' });
  act(() => { control.focus(); });
  expect(control).toHaveFocus();
  await settle();
  dock.calls.activate.length = 0;
  return { ...dock, control };
};

it.each<[string, (controls: Awaited<ReturnType<typeof start>>['controls']) => void]>([
  ['stays where it is', () => undefined],
  ['moves to the other side', controls => { controls.setLayout(row([50, 50], group(['b']), group(['a']))); }],
  ['is stacked with another panel', controls => { controls.setLayout(group(['b', 'a'], 'a')); }],
  ['is maximised', controls => { controls.setMaximized('a'); }],
])('holds the focus when its content is refused as the panel %s', async (_what, change) => {
  const { controls, control } = await start();
  act(() => { refuse(); change(controls); });
  await settle();
  expect(control.isConnected).toBe(false);
  expect(screen.getByText('이 내용을 볼 수 없습니다')).toBeInTheDocument();
  expect(document.activeElement === panel('a')).toBe(true);
});

it('gives the focus to the tab, as any restore does, when a panel with refused content leaves its maximised size', async () => {
  const { controls } = await start();
  controls.setMaximized('a');
  act(() => { refuse(); });
  await settle();
  expect(document.activeElement === panel('a')).toBe(true);
  controls.setMaximized(null);
  await waitFor(() => { expect(screen.getByRole('tab', { name: '패널 a' })).toHaveFocus(); });
});

it('takes and gives nothing when the panel itself closes', async () => {
  const { controls, calls } = await start();
  act(() => { refuse(); controls.setLayout(group(['b'])); });
  await settle();
  // Whoever closed the panel decides where the focus goes: neither the closed panel nor the one that stays claims it.
  expect(document.activeElement === document.body).toBe(true);
  expect(calls.activate).toEqual([]);
});

it('leaves focus unclaimed when a panel holding lost focus is removed from the layout', async () => {
  const outside = render(<button type="button">outside</button>);
  const { controls, calls } = await start();
  act(() => { refuse(); });
  await settle();
  expect(document.activeElement === panel('a')).toBe(true);
  expect(isFocusUnclaimed()).toBe(true);

  controls.setLayout(group(['b']));
  await settle();
  await act(async () => { await new Promise(resolve => { requestAnimationFrame(() => { resolve(undefined); }); }); });
  expect(panel('a') === null).toBe(true);
  expect(document.activeElement === document.body).toBe(true);
  expect(isFocusUnclaimed()).toBe(true);
  expect(calls.activate).toEqual([]);

  const outsideButton = outside.getByRole('button', { name: 'outside' });
  act(() => { outsideButton.focus(); });
  await settle();
  expect(document.activeElement === outsideButton).toBe(true);
  expect(isFocusUnclaimed()).toBe(false);
});

it('leaves the focus the person moved to another panel', async () => {
  await start();
  act(() => { screen.getByRole('button', { name: 'control b' }).focus(); });
  act(() => { refuse(); });
  await settle();
  await waitFor(() => { expect(screen.getByRole('button', { name: 'control b' })).toHaveFocus(); });
});

it('sends no activate edit when a panel holds lost focus', async () => {
  const { calls } = await start();
  act(() => { refuse(); });
  await settle();
  expect(document.activeElement === panel('a')).toBe(true);
  expect(calls.activate).toEqual([]);
});

it('returns focus to a rebuilt trigger with the same data-focus-key after a panel addition', async () => {
  let rebuild!: () => void;
  function TriggerBody({ id }: { id: string }) {
    const [gen, setGen] = useState(0);
    if (id === 'a') rebuild = () => { setGen(g => g + 1); };
    return <button key={gen} type="button" data-focus-key="add-panel">add {id}</button>;
  }
  const host = render(<div data-panel-workspace="" />);
  const workspace = host.container.firstElementChild as HTMLElement;
  const dock = mountDock({ layout: apart, ids: ['a', 'b'], inner: id => <TriggerBody id={id} /> });
  workspace.append(dock.container);
  const trigger = await screen.findByRole('button', { name: 'add a' });
  act(() => { trigger.focus(); });
  expect(trigger).toHaveFocus();
  await settle();
  act(() => {
    keepFocusAfterPanelAdd(trigger, 'b');
    rebuild();
  });
  await waitFor(() => {
    const next = screen.getByRole('button', { name: 'add a' });
    expect(next).not.toBe(trigger);
    expect(document.activeElement === next).toBe(true);
  });
});

it('sends activate once when a person presses a control inside a held non-active panel', async () => {
  let drop!: () => void;
  function SplitBody({ id }: { id: string }) {
    const [dropped, setDropped] = useState(false);
    if (id === 'a') drop = () => { setDropped(true); };
    return (
      <>
        {dropped ? null : <button type="button">control {id}</button>}
        <input aria-label={`input ${id}`} />
      </>
    );
  }
  const { calls } = mountDock({ layout: apart, ids: ['a', 'b'], inner: id => <SplitBody id={id} /> });
  const controlA = await screen.findByRole('button', { name: 'control a' });
  const controlB = await screen.findByRole('button', { name: 'control b' });
  const inputA = screen.getByLabelText('input a');

  act(() => { controlB.focus(); });
  expect(calls.activate).toEqual(['b']);

  act(() => { programmaticFocus(() => { controlA.focus(); }); });
  act(() => { drop(); });
  await settle();
  expect(document.activeElement === panel('a')).toBe(true);
  expect(isFocusUnclaimed()).toBe(true);
  expect(calls.activate).toEqual(['b']);

  calls.activate.length = 0;
  act(() => {
    fireEvent.pointerDown(inputA);
    fireEvent.mouseDown(inputA);
    inputA.focus();
    fireEvent.pointerUp(inputA);
    fireEvent.click(inputA);
  });
  expect(document.activeElement === inputA).toBe(true);
  expect(isFocusUnclaimed()).toBe(false);
  expect(calls.activate).toEqual(['a']);
});

it('sends no activate edit when focus moves between two controls inside one panel', async () => {
  function TwoControls({ id }: { id: string }) {
    return (
      <>
        <button type="button">control {id}</button>
        <input aria-label={`input ${id}`} />
      </>
    );
  }
  const { calls } = mountDock({ layout: apart, ids: ['a', 'b'], inner: id => <TwoControls id={id} /> });
  const controlA = await screen.findByRole('button', { name: 'control a' });
  const inputA = screen.getByLabelText('input a');

  act(() => { controlA.focus(); });
  await settle();
  calls.activate.length = 0;

  act(() => {
    fireEvent.pointerDown(inputA);
    fireEvent.mouseDown(inputA);
    inputA.focus();
    fireEvent.pointerUp(inputA);
    fireEvent.click(inputA);
  });
  expect(document.activeElement === inputA).toBe(true);
  expect(calls.activate).toEqual([]);
});
