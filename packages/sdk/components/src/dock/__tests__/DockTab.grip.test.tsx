import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DockLayoutBase } from '../DockLayout';
import { fitFixture, group, installResizeObserver, mountDock, row } from './harness';

// #4044 3a, owner 2026-12-13: a six-dot handle on every title of a panel that can move, hidden when it cannot.
const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const layout = () => row([50, 50], group(['a', 'b'], 'a'), group(['c']));
const tabs = () => Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'));
const grips = () => tabs().filter(tab => tab.querySelector('[data-dock-grip-icon]'));
const strips = () => Array.from(document.querySelectorAll<HTMLElement>('.dv-tabs-and-actions-container'));

describe('dock title handle', () => {
  it('marks every movable title with a decorative handle and keeps the tab name', async () => {
    mountDock({ layout: layout() });
    await screen.findByRole('tab', { name: '패널 a' });
    await waitFor(() => { expect(grips()).toHaveLength(3); });
    for (const tab of tabs()) expect(tab.querySelector('[data-dock-grip-icon]')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('tab', { name: '패널 c' })).toBeInTheDocument();
  });

  it('drops the handle while a panel is maximised and brings it back', async () => {
    const view = mountDock({ layout: layout(), maximized: 'a' });
    await screen.findByRole('tab', { name: '패널 a' });
    expect(grips()).toHaveLength(0);
    view.controls.setMaximized(null);
    await waitFor(() => { expect(grips()).toHaveLength(3); });
  });

  it('has no handle on the narrow display', async () => {
    mountDock({ layout: layout(), props: { stackBelow: 1200 } });
    await screen.findByRole('tab', { name: '패널 a' });
    expect(tabs().length).toBeGreaterThan(0);
    expect(grips()).toHaveLength(0);
  });

  it('has no handle on a floating panel, whose window moves by its strip', async () => {
    const panels = ['a', 'b'].map(id => ({ id, title: `패널 ${id}`, render: () => <div>{id}</div> }));
    render(<I18nProvider><DockLayoutBase label="배치" panels={panels} layout={fitFixture(group(['a']))} onEdit={vi.fn()} separatorLabel={() => '경계'}
      floating={{ panels: [{ panelId: 'b', x: 0, y: 48, width: 500, height: 440 }], peekHeightFloor: 360, onDismissPeek: vi.fn() }} /></I18nProvider>);
    await screen.findByRole('tab', { name: '패널 b' });
    await waitFor(() => { expect(screen.getByRole('tab', { name: '패널 a' }).querySelector('[data-dock-grip-icon]')).not.toBeNull(); });
    expect(screen.getByRole('tab', { name: '패널 b' }).querySelector('[data-dock-grip-icon]')).toBeNull();
  });
});

describe('a strip too narrow for every handle', () => {
  // jsdom has no layout. Supply the natural width for each measurement and the shorter width of the fitted row.
  function geometry(width: { client: number }) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('dv-tabs-container') ? width.client : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('dv-tabs-container')) return 0;
      const strip = this.closest('.dv-tabs-and-actions-container')!;
      switch (strip.getAttribute('data-dock-grips-measuring')) {
        case 'wide': return 220;
        case 'no-grips': return 180;
        default: return 160;
      }
    });
  }

  it('follows the measured row width and does not flip back and forth', async () => {
    const width = { client: 300 };
    geometry(width);
    mountDock({ layout: layout() });
    await screen.findByRole('tab', { name: '패널 a' });
    const [several, single] = strips();
    expect(several).not.toHaveAttribute('data-dock-grip-fit');
    for (const [client, fit] of [[200, 'no-grips'], [170, 'tight'], [200, 'no-grips']] as const) {
      width.client = client;
      observer.resize(client + 600, 600);
      await waitFor(() => {
        expect(several).toHaveAttribute('data-dock-grip-fit', fit);
        expect(single).toHaveAttribute('data-dock-grip-fit', fit);
      });
    }
    width.client = 300;
    observer.resize(900, 600);
    await waitFor(() => { expect(several).not.toHaveAttribute('data-dock-grip-fit'); });
  });
});
