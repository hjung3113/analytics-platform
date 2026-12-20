import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DockLayoutBase } from '../DockLayout';
import { fitFixture, group, groupsOnScreen, installResizeObserver, mountDock, mounts, resetMounts, row } from './harness';

import { nativeAt, nativeGroup, nativeHandle, nativeTab } from './nativeDragHarness';

const center = { x: 150, y: 150 };
const preview = '[data-dock-native-target]:not([hidden])';

function pointer(type: string, target: EventTarget, x: number, y: number, pointerType = 'touch') {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType }, isPrimary: { value: true } });
  act(() => { target.dispatchEvent(event); });
}

type Target = 'content' | 'header_space' | 'edge';

function aimAt(panelId: string, kind: Target = 'content') {
  const group = nativeGroup(panelId);
  const root = group.closest<HTMLElement>('[data-dock-layout]')!;
  const target = kind === 'edge' ? root
    : group.querySelector<HTMLElement>(kind === 'content' ? ':scope > .dv-content-container' : '.dv-void-container')!;
  const bounds = new DOMRect(0, 0, 300, 300);
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(bounds);
  vi.spyOn(group, 'getBoundingClientRect').mockReturnValue(bounds);
  if (target !== root) vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(bounds);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target });
  return target;
}

async function startPointerDrag(handle: HTMLElement) {
  pointer('pointerdown', handle, 350, 10);
  pointer('pointermove', window, 330, 10);
  await Promise.resolve();
}

const observer = installResizeObserver();
const hitTestMethods = ['elementsFromPoint', 'elementFromPoint'];
const originalHitTests = hitTestMethods.map(key => Object.getOwnPropertyDescriptor(document, key));
beforeEach(() => {
  resetMounts();
  if (typeof PointerEvent === 'undefined') vi.stubGlobal('PointerEvent', class extends MouseEvent {});
});
afterEach(async () => {
  pointer('pointercancel', window, center.x, center.y);
  await new Promise(resolve => setTimeout(resolve, 0));
  cleanup();
  hitTestMethods.forEach((key, index) => {
    const original = originalHitTests[index];
    if (original) Object.defineProperty(document, key, original);
    else Reflect.deleteProperty(document, key);
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
afterAll(() => { observer.restore(); });

it.each([
  { name: 'missing group ID', reused: false },
  { name: 'reused group ID', reused: true },
])('rejects a stale whole-group pointer drag after reconciliation ($name) and accepts the next drag', async ({ reused }) => {
  const remaining = reused ? 'c' : 'd';
  const initial = reused ? row([34, 33, 33], group(['a']), group(['b']), group(['c'])) : row([50, 50], group(['a']), group(['b']));
  const { calls, container, controls } = mountDock({ layout: initial, ids: ['a', 'b', remaining] });
  await screen.findAllByRole('tab');
  const origin = nativeGroup('b');
  const survivor = document.querySelector('[data-dock-panel="a"]');
  const replacement = document.querySelector(`[data-dock-panel="${remaining}"]`);
  const handle = nativeHandle('b');
  const errors: unknown[] = [];
  const onError = (event: ErrorEvent) => { errors.push(event.error); event.preventDefault(); };
  window.addEventListener('error', onError);
  try {
    aimAt('a');
    await startPointerDrag(handle);
    pointer('pointermove', window, center.x, center.y);
    expect(container.querySelector(preview)).toBeInTheDocument();

    controls.setLayout(reused ? row([50, 50], group(['a']), group([remaining])) : group(['a']));
    expect(handle.isConnected).toBe(false);
    expect(origin.isConnected).toBe(false);
    expect(document.querySelector('[data-dock-panel="b"]')).toBeNull();
    expect(document.querySelector('[data-dock-panel="a"]')).toBe(survivor);
    if (reused) {
      expect(nativeGroup(remaining)).not.toBe(origin);
      expect(document.querySelector(`[data-dock-panel="${remaining}"]`)).toBe(replacement);
    }

    aimAt('a');
    pointer('pointermove', window, center.x, center.y);
    expect.soft(container.querySelector(preview)).toBeNull();
    pointer('pointerup', window, center.x, center.y);
    expect.soft(errors).toEqual([]);
    expect.soft(calls.layout).toEqual([]);
    expect(container.querySelector(preview)).toBeNull();
    expect.soft(groupsOnScreen(container)).toEqual(reused ? [['a'], [remaining]] : [['a']]);
    if (errors.length || calls.layout.length) return;
    await new Promise(resolve => setTimeout(resolve, 0));

    if (!reused) controls.setLayout(row([50, 50], group(['a']), group([remaining])));
    const current = document.querySelector(`[data-dock-panel="${remaining}"]`);
    expect(current).toBeInTheDocument();
    const focus = within(container).getByRole('tab', { name: '패널 a' });
    act(() => { focus.focus(); });
    aimAt('a');
    await startPointerDrag(nativeHandle(remaining));
    pointer('pointermove', window, center.x, center.y);
    expect(container.querySelector(preview)).toBeInTheDocument();
    pointer('pointerup', window, center.x, center.y);
    expect(errors).toEqual([]);
    expect(calls.layout).toEqual([group(['a', remaining], remaining)]);
    expect(groupsOnScreen(container)).toEqual([['a', remaining]]);
    expect(document.querySelector('[data-dock-panel="a"]')).toBe(survivor);
    expect(document.querySelector(`[data-dock-panel="${remaining}"]`)).toBe(current);
    expect(mounts).toEqual({ a: 1, b: 1, [remaining]: 1 });
    expect(within(container).getByRole('tab', { name: '패널 a' })).toHaveFocus();
    expect(container.querySelector(preview)).toBeNull();
  } finally {
    window.removeEventListener('error', onError);
  }
});

it.each<Target>(['content', 'header_space', 'edge'])('refuses a release over %s when the whole-group handle disconnects after a valid preview', async kind => {
  const { calls, container } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
  await screen.findAllByRole('tab');
  const source = nativeGroup('b');
  const handle = nativeHandle('b');
  aimAt('a', kind);
  const x = kind === 'edge' ? 10 : center.x;
  await startPointerDrag(handle);
  pointer('pointermove', window, x, center.y);
  expect(container.querySelector(preview)).toBeInTheDocument();
  handle.remove();
  expect(nativeGroup('b')).toBe(source);
  pointer('pointerup', window, x, center.y);
  expect(calls.layout).toEqual([]);
  expect(groupsOnScreen(container)).toEqual([['a'], ['b']]);
  expect(container.querySelector(preview)).toBeNull();
});

it.each(['group', 'panel'] as const)('accepts a mouse %s transfer through native HTML drag events', async sourceType => {
  const sourceTabs = ['b', 'c'];
  const canDropAt = vi.fn(() => true);
  const { calls, container } = mountDock({ layout: row([50, 50], group(['a']), group(sourceTabs)), props: { canDropAt } });
  await screen.findAllByRole('tab');
  const whole = sourceType === 'group';
  const handle = whole ? nativeHandle('b') : nativeTab('b');
  const target = aimAt('a');
  const transfer = { effectAllowed: 'uninitialized', dropEffect: 'none', setData: vi.fn() };
  htmlDrag('dragstart', handle, {}, transfer);
  await Promise.resolve();
  try {
    expect(transfer.effectAllowed).toBe('move');
    expect(transfer.setData).toHaveBeenCalledExactlyOnceWith('text/plain', '');
    htmlDrag('dragover', target, {}, transfer);
    expect(transfer.dropEffect).toBe('move');
    expect(container.querySelector(preview)).toBeInTheDocument();
    htmlDrag('drop', target);
    expect(calls.layout).toHaveLength(1);
    expect(groupsOnScreen(container)).toEqual(whole ? [['a', ...sourceTabs]] : [['a', 'b'], ['c']]);
    expect(mounts).toEqual({ a: 1, b: 1, c: 1 });
    expect(container.querySelector(preview)).toBeNull();
    if (whole) expect(canDropAt).not.toHaveBeenCalled();
    else expect(canDropAt).toHaveBeenCalledWith({ panelId: 'b', targetGroupPanelIds: ['a'], position: 'center' });
  } finally {
    htmlDrag('dragend', handle);
  }
});

it('refuses a real whole-group pointer drag over a second dock', async () => {
  const outer = mountDock({ layout: group(['a']), ids: ['a'] });
  const inner = mountDock({ layout: row([50, 50], group(['b']), group(['c'])), ids: ['b', 'c'] });
  await within(inner.container).findByRole('tab', { name: '패널 b' });
  const handle = nativeHandle('b');
  aimAt('c');
  await startPointerDrag(handle);
  pointer('pointermove', window, center.x, center.y);
  expect(inner.container.querySelector(preview)).toBeInTheDocument();
  aimAt('a');
  pointer('pointermove', window, center.x, center.y);
  expect(outer.container.querySelector(preview)).toBeNull();
  expect(inner.container.querySelector(preview)).toBeNull();
  pointer('pointerup', window, center.x, center.y);
  expect(outer.calls.layout).toEqual([]);
  expect(inner.calls.layout).toEqual([]);
  expect(groupsOnScreen(outer.container)).toEqual([['a']]);
  expect(groupsOnScreen(inner.container)).toEqual([['b'], ['c']]);
});

it('keeps a tracked whole peek group from previewing or moving back into the dock', async () => {
  const onEdit = vi.fn();
  const panels = ['a', 'b'].map(id => ({ id, title: `패널 ${id}`, render: () => <div>{id}</div> }));
  const { container } = render(<I18nProvider><DockLayoutBase
    panels={panels} layout={fitFixture(group(['a']))} label="Workspace" separatorLabel={() => 'Split'} onEdit={onEdit}
    floating={{ panels: [{ panelId: 'b', x: 8, y: 48, width: 300, height: 300 }], peekId: 'b', onDismissPeek: vi.fn() }}
  /></I18nProvider>);
  await screen.findAllByRole('tab');
  const source = nativeGroup('b');
  const handle = nativeHandle('b');
  const target = aimAt('a');
  htmlDrag('dragstart', handle, { shiftKey: true });
  expect(nativeAt(target, 'dragover', center.x, center.y)).toBe(false);
  expect(container.querySelector(preview)).toBeNull();
  expect(nativeAt(target, 'drop', center.x, center.y)).toBe(false);
  expect(onEdit).not.toHaveBeenCalled();
  expect(nativeGroup('b')).toBe(source);
});

it('redocks a persistent floating group when its handle is dragged with Shift', async () => {
  const onEdit = vi.fn();
  const panels = ['a', 'b'].map(id => ({ id, title: `패널 ${id}`, render: () => <div>{id}</div> }));
  const { container } = render(<I18nProvider><DockLayoutBase
    panels={panels} layout={fitFixture(group(['a']))} label="Workspace" separatorLabel={() => 'Split'} onEdit={onEdit}
    floating={{ panels: [{ panelId: 'b', x: 8, y: 48, width: 300, height: 300 }], onDismissPeek: vi.fn() }}
  /></I18nProvider>);
  await screen.findAllByRole('tab');
  const handle = nativeHandle('b');
  const target = aimAt('a');
  htmlDrag('dragstart', handle);
  expect(nativeAt(target, 'dragover', center.x, center.y)).toBe(false);
  htmlDrag('dragend', handle);
  htmlDrag('dragstart', handle, { shiftKey: true });
  expect(nativeAt(target, 'dragover', center.x, center.y)).toBe(true);
  expect(container.querySelector(preview)).toBeInTheDocument();
  expect(nativeAt(target, 'drop', center.x, center.y)).toBe(true);
  expect(onEdit).toHaveBeenCalledWith({ kind: 'drop', panels: ['b'], whole: true, target: { panelId: 'a', position: 'center' } });
});

it('refuses a whole-group transfer that has no corresponding group drag start', async () => {
  const { calls, container } = mountDock({ layout: row([50, 50], group(['a']), group(['b'])), ids: ['a', 'b'] });
  await screen.findAllByRole('tab');
  const content = aimAt('a');
  const forgedTransfer = { types: ['text/plain'], getData: () => nativeGroup('b').dataset.dockGroup };
  fireEvent.dragOver(content, { clientX: center.x, clientY: center.y, dataTransfer: forgedTransfer });
  expect(container.querySelector(preview)).toBeNull();
  fireEvent.drop(content, { clientX: center.x, clientY: center.y, dataTransfer: forgedTransfer });
  expect(calls.layout).toEqual([]);
});

function htmlDrag(type: string, target: HTMLElement, options: MouseEventInit = {}, dataTransfer?: object) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: center.x, clientY: center.y, ...options });
  if (dataTransfer) Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  act(() => { target.dispatchEvent(event); });
}
