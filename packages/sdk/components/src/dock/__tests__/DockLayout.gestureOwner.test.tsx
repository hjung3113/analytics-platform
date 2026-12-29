import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { I18nProvider } from '@ap/kernel';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DockLayoutBase } from '../DockLayout';
import type { DockEdit } from '../dockTypes';
import { column, group, installResizeObserver, mountDock, row, stackFixture } from './harness';
import { mockNativeBounds, nativeBody } from './nativeDragHarness';

const observer = installResizeObserver();
beforeEach(() => { observer.resize(900, 600); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(observer.restore);

function pointer(type: string, target: EventTarget, x: number, y: number, { id = 7, primary = true, kind = 'touch' } = {}) {
  act(() => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: type === 'pointerup' ? 0 : 1,
    }), { pointerId: id, isPrimary: primary, pointerType: kind }));
  });
}

it.each(['touch', 'pen'])('moves a background tab on its first %s gesture', async kind => {
  const { calls } = mountDock({ layout: row([50, 50], group(['a', 'b']), group(['c'])), ids: ['a', 'b', 'c'] });
  const tab = await screen.findByRole('tab', { name: '패널 b' });
  mockNativeBounds();
  const destination = nativeBody('c');
  const original = document.elementFromPoint;
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => destination });
  try {
    pointer('pointerdown', tab, 70, 20, { kind });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    pointer('pointermove', window, 430, 165, { kind });
    expect(document.querySelector('[data-dock-native-target]')).toBeVisible();
    pointer('pointerup', window, 430, 165, { kind });
    expect(calls.layout.at(-1)).toEqual(row([50, 50], group(['a']), group(['c', 'b'], 'b')));
  } finally {
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: original });
  }
});

it('keeps a sash under the first finger when a second finger presses a background tab', async () => {
  const { calls } = mountDock({ layout: row([50, 50], group(['a', 'b']), group(['c'])), ids: ['a', 'b', 'c'] });
  const tab = await screen.findByRole('tab', { name: '패널 b' });
  const sash = screen.getByRole('separator');
  pointer('pointerdown', sash, 450, 100);
  pointer('pointermove', window, 510, 100);
  await waitFor(() => expect(sash).toHaveAttribute('aria-valuenow', '57'));
  pointer('pointerdown', tab, 100, 20, { id: 8, primary: false });
  expect(tab).toHaveAttribute('aria-selected', 'false');
  pointer('pointerup', window, 510, 100);
  await waitFor(() => expect(calls.layout).toHaveLength(1));
  expect(calls.layout[0]).toEqual({
    type: 'branch', dir: 'row', sizes: [expect.closeTo(56.6667, 4), expect.closeTo(43.3333, 4)], children: [group(['a', 'b']), group(['c'])],
  });
});

const stack = stackFixture(column([50, 50], row([50, 50], group(['a']), group(['b'])), group(['c'])));
const panels = ['a', 'b', 'c'].map(id => ({ id, title: id, render: () => id }));
const rows = { heights: [300, 300], minimums: [150, 150], maximum: 700 };
const stackDock = (gestureScope: object, onEdit: (edit: DockEdit) => void) => <I18nProvider>
  <DockLayoutBase label="Stack" layout={stack} panels={panels} rows={rows} gestureScope={gestureScope} layoutScope="same key"
    onEdit={onEdit} separatorLabel={() => 'Divider'} minPanelSize={{ width: 20, height: 20 }} />
</I18nProvider>;

it.each([false, true])('refuses a competing Stack row press (primary = %s)', async primary => {
  const edit = vi.fn();
  const { container } = render(stackDock({}, edit));
  await screen.findAllByRole('tab');
  const sash = container.querySelector('[data-dock-sash-index]')!;
  const rowSash = container.querySelector('[data-dock-row-separator="0"]')!;
  Object.defineProperty(rowSash, 'setPointerCapture', { value: vi.fn() });
  pointer('pointerdown', sash, 450, 100);
  pointer('pointerdown', rowSash, 100, 300, { id: 8, primary, kind: primary ? 'pen' : 'touch' });
  pointer('pointermove', rowSash, 100, 350, { id: 8 });
  pointer('pointerup', rowSash, 100, 350, { id: 8 });
  expect(edit).not.toHaveBeenCalled();
  pointer('pointermove', window, 510, 100);
  pointer('pointerup', window, 510, 100);
  await waitFor(() => expect(edit).toHaveBeenCalledOnce());
  expect(edit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'resize', px: [510, 390] }));
});

it('releases a held Stack row when gesture ownership changes within the same layout scope', async () => {
  const edit = vi.fn();
  const { container, rerender } = render(stackDock({}, edit));
  await screen.findAllByRole('tab');
  const sash = container.querySelector('[data-dock-row-separator="0"]')!;
  let captured = false;
  Object.defineProperties(sash, {
    setPointerCapture: { value: () => { captured = true; } },
    hasPointerCapture: { value: () => captured },
    releasePointerCapture: { value: () => { captured = false; } },
  });
  pointer('pointerdown', sash, 100, 300);
  pointer('pointermove', sash, 100, 330);
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
  expect(sash).toHaveAttribute('aria-valuenow', '330');
  expect(edit).not.toHaveBeenCalled();
  expect(captured).toBe(true);
  rerender(stackDock({}, edit));
  expect(container.querySelector('[data-dock-row-separator="0"]')).toBe(sash);
  expect(captured).toBe(false);
  expect(sash).toHaveAttribute('aria-valuenow', '300');
  pointer('pointermove', sash, 100, 350);
  pointer('pointerup', sash, 100, 350);
  expect(edit).not.toHaveBeenCalled();
  // Drain the deferred settlement task and verify no late pointer edit arrived.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  expect(edit).not.toHaveBeenCalled();
  expect(sash).toHaveAttribute('aria-valuenow', '300');
});

it.each(['reset', 'ArrowDown'])('ends a held Stack row when %s changes its height, and keeps the new height', async change => {
  const gestureScope = {};
  function Host() {
    const [heights, setHeights] = useState([300, 300]);
    return <I18nProvider>
      <button type="button" onClick={() => setHeights([500, 300])}>reset</button>
      <output>{heights.join(' ')}</output>
      <DockLayoutBase label="Stack" layout={stack} panels={panels} rows={{ ...rows, heights }} gestureScope={gestureScope} layoutScope="same key"
        onEdit={edit => { if (edit.kind === 'resizeRow') setHeights(edit.heights); }} separatorLabel={() => 'Divider'} minPanelSize={{ width: 20, height: 20 }} />
    </I18nProvider>;
  }
  const { container } = render(<Host />);
  await screen.findAllByRole('tab');
  const sash = container.querySelector('[data-dock-row-separator="0"]')!;
  pointer('pointerdown', sash, 100, 300);
  // Previews stay local until release while external updates cancel the held drag.
  pointer('pointermove', sash, 100, 320);
  pointer('pointermove', sash, 100, 330);
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
  expect(sash).toHaveAttribute('aria-valuenow', '330');
  expect(screen.getByRole('status')).toHaveTextContent('300 300');
  if (change === 'reset') fireEvent.click(screen.getByRole('button', { name: 'reset' }));
  else fireEvent.keyDown(sash, { key: change });
  const changed = change === 'reset' ? '500 300' : '324 300';
  const expectedValue = change === 'reset' ? '500' : '324';
  expect(screen.getByRole('status')).toHaveTextContent(changed);
  expect(sash).toHaveAttribute('aria-valuenow', expectedValue);
  pointer('pointermove', sash, 100, 340);
  pointer('pointerup', sash, 100, 340);
  expect(screen.getByRole('status')).toHaveTextContent(changed);
  expect(sash).toHaveAttribute('aria-valuenow', expectedValue);
  // Drain the deferred settlement task and verify no late pointer edit overwrote the new height.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  expect(screen.getByRole('status')).toHaveTextContent(changed);
  expect(sash).toHaveAttribute('aria-valuenow', expectedValue);
});
