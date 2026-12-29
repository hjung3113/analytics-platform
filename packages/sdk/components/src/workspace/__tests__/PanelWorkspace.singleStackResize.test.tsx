import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { column, group, installResizeObserver, row } from '../../dock/__tests__/harness';
import { PanelWorkspace } from '../PanelWorkspace';
import { seedWorkspacePreference } from './workspacePreferenceSeed';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const label = (value: string) => ({ ko: value, en: value });

function pointer(type: string, target: EventTarget, coordinate: number, nested: boolean) {
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, button: 0, clientX: nested ? 0 : coordinate, clientY: nested ? coordinate : 0,
  });
  Object.assign(event, { pointerId: 1, pointerType: 'mouse', isPrimary: true });
  act(() => { target.dispatchEvent(event); });
}

it.each([false, true])('persists pointer and keyboard resizing in a one-row stack (nested=%s)', async nested => {
  const observer = installResizeObserver({ deferred: !nested });
  observer.resize(1000, 650);
  const storage = memoryStorage();
  const key = 'single-stack';
  const ids = nested ? ['a', 'b', 'c'] : ['a', 'b'];
  const layout = row([50, 50], nested ? column([50, 50], group(['a']), group(['c'])) : group(['a']), group(['b']));
  seedWorkspacePreference({
    panelIds: ids, primaryId: 'a', presets: [{ id: 'main', layout }], initialPreset: 'main',
  }, { mode: 'stack', rows: [500] }, { key, storage });
  const mount = () => render(
    <I18nProvider>
      <PanelWorkspace label={label(key)} persistKey={key} persistence={{ key, storage }} initialMode="stack"
        panels={ids.map(id => ({ id, title: label(id), primary: id === 'a', render: () => null }))}
        presets={[{ id: 'main', label: label('main'), layout }]} initialPreset="main" />
    </I18nProvider>,
  );
  const separator = () => screen.getAllByRole('separator').find(element =>
    element.getAttribute('aria-orientation') === (nested ? 'horizontal' : 'vertical') &&
    !element.hasAttribute('data-dock-row-separator'))!;
  const value = () => Number(separator()?.getAttribute('aria-valuenow'));

  try {
    const first = mount();
    await waitFor(() => {
      expect(separator()).toBeInTheDocument();
      expect(value()).toBeGreaterThan(0);
    });
    const start = value();
    const sash = separator();
    const dock = sash.closest<HTMLElement>('[data-dock-layout]')!;
    const surface = dock.querySelector<HTMLElement>('[data-panel-workspace-renderer]')!;
    const rowHeight = Number.parseFloat(surface.style.getPropertyValue('--dock-rows-box'));
    expect(rowHeight).toBe(500);
    // A browser already has a layout box if the first press precedes observer delivery.
    const rect = vi.spyOn(dock, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, rowHeight));
    const origin = nested ? rowHeight / 2 : 500;
    pointer('pointerdown', sash, origin, nested);
    expect(dock).toHaveAttribute('data-dock-resizing');
    if (!nested) expect(rect).toHaveBeenCalled();
    pointer('pointermove', document, origin + 30, nested);
    pointer('pointerup', document, origin + 30, nested);
    await waitFor(() => expect(dock).not.toHaveAttribute('data-dock-resizing'));
    const afterPointer = value();
    // A 30 px drag moves six points of the rendered 500 px row, or three of the 1000 px width.
    expect(afterPointer).toBe(nested ? 56 : 53);
    observer.deliver();
    fireEvent.keyDown(separator(), { key: nested ? 'ArrowDown' : 'ArrowRight' });
    await act(async () => { await new Promise(requestAnimationFrame); });
    const afterKeyboard = value();
    window.dispatchEvent(new Event('pagehide'));
    first.unmount();
    mount();
    await waitFor(() => expect(value()).toBeGreaterThan(0));
    expect(start).toBe(50);
    expect(afterKeyboard).toBe(afterPointer + 5);
    expect(value()).toBe(afterKeyboard);
    if (nested) {
      const outer = screen.getByRole('separator', { name: /a.*b/ });
      expect(outer).toHaveAttribute('aria-valuenow', '50');
    }
  } finally {
    cleanup();
    observer.restore();
  }
});

it('uses the rendered row address for a split inside a multi-row stack', async () => {
  const observer = installResizeObserver();
  observer.resize(1000, 650);
  const storage = memoryStorage();
  const key = 'multi-stack';
  const layout = column([50, 50], row([50, 50], group(['a']), group(['b'])), group(['c']));
  seedWorkspacePreference({
    panelIds: ['a', 'b', 'c'], primaryId: 'a', presets: [{ id: 'main', layout }], initialPreset: 'main',
  }, { mode: 'stack', rows: [400, 350] }, { key, storage });

  try {
    render(<I18nProvider>
      <PanelWorkspace label={label(key)} persistKey={key} persistence={{ key, storage }} initialMode="stack"
        panels={['a', 'b', 'c'].map(id => ({ id, title: label(id), primary: id === 'a', render: () => null }))}
        presets={[{ id: 'main', label: label('main'), layout }]} initialPreset="main" />
    </I18nProvider>);
    const separator = await screen.findByRole('separator', { name: /a.*b/ });
    const heights = () => screen.getAllByRole('separator')
      .filter(element => element.hasAttribute('data-dock-row-separator'))
      .map(element => Number(element.getAttribute('aria-valuenow')));
    expect(heights()).toEqual([400, 350]);
    expect(separator).toHaveAttribute('aria-valuenow', '50');

    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(separator).toHaveAttribute('aria-valuenow', '55');
    expect(heights()).toEqual([400, 350]);
  } finally {
    cleanup();
    observer.restore();
  }
});
