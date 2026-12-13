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
      floating={{ panels: [{ panelId: 'b', x: 0, y: 48, width: 500, height: 440 }], peekId: null, peekHeightFloor: 360, onDismissPeek: vi.fn() }} /></I18nProvider>);
    await screen.findByRole('tab', { name: '패널 b' });
    await waitFor(() => { expect(screen.getByRole('tab', { name: '패널 a' }).querySelector('[data-dock-grip-icon]')).not.toBeNull(); });
    expect(screen.getByRole('tab', { name: '패널 b' }).querySelector('[data-dock-grip-icon]')).toBeNull();
  });
});

describe('a strip too narrow for every handle', () => {
  // jsdom has no layout: the tab row reports a natural width while it is measured and a shorter one once unselected handles are hidden.
  function geometry(width: { client: number }) {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('dv-tabs-container') ? width.client : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      if (!this.classList.contains('dv-tabs-container')) return 0;
      const strip = this.closest('.dv-tabs-and-actions-container')!;
      const hidden = strip.hasAttribute('data-dock-grips-compact') && !strip.hasAttribute('data-dock-grips-measuring');
      return hidden ? 180 : 220;
    });
  }

  it('follows the measured row width and does not flip back and forth', async () => {
    const width = { client: 300 };
    geometry(width);
    mountDock({ layout: layout() });
    await screen.findByRole('tab', { name: '패널 a' });
    const [several, single] = strips();
    expect(several).not.toHaveAttribute('data-dock-grips-compact');
    // Between the two widths: hiding the handles would make the row fit, measuring with them must still say it does not.
    width.client = 200;
    for (const next of [890, 880, 870]) {
      observer.resize(next, 600);
      await waitFor(() => { expect(several).toHaveAttribute('data-dock-grips-compact'); });
    }
    // A lone title is as short of room as several: its handle moves into the tab's inset too.
    expect(single).toHaveAttribute('data-dock-grips-compact');
    width.client = 300;
    observer.resize(900, 600);
    await waitFor(() => { expect(several).not.toHaveAttribute('data-dock-grips-compact'); });
  });
});
