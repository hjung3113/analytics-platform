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
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { clientX: nested ? 0 : coordinate, clientY: nested ? coordinate : 0, pointerId: 1 });
  act(() => { target.dispatchEvent(event); });
}

it.each([false, true])('persists pointer and keyboard resizing in a one-row stack (nested=%s)', async nested => {
  const observer = installResizeObserver();
  observer.resize(1000, 650);
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
    return this.parentElement;
  });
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
  const sashSelector = `.dv-${nested ? 'vertical' : 'horizontal'} > .dv-sash-container > .dv-sash`;

  try {
    const first = mount();
    await waitFor(() => {
      expect(first.container.querySelector(sashSelector)).not.toBeNull();
      expect(value()).toBeGreaterThan(0);
    });
    const start = value();
    const sash = first.container.querySelector(sashSelector)!;
    pointer('pointerdown', sash, start, nested);
    pointer('pointermove', document, start + 30, nested);
    pointer('pointerup', document, start + 30, nested);
    await act(async () => { await new Promise(requestAnimationFrame); });
    const afterPointer = value();
    fireEvent.keyDown(separator(), { key: nested ? 'ArrowDown' : 'ArrowRight' });
    await act(async () => { await new Promise(requestAnimationFrame); });
    const afterKeyboard = value();
    window.dispatchEvent(new Event('pagehide'));
    first.unmount();
    mount();
    await waitFor(() => expect(value()).toBeGreaterThan(0));
    expect(start).toBe(50);
    expect(afterPointer).toBe(nested ? 55 : 53);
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
