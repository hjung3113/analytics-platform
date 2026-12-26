import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { expect, it, vi } from 'vitest';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { DOCK_GAP } from '../../dock/layoutGeometry';
import { seedWorkspacePreference } from './workspacePreferenceSeed';
import { PanelWorkspace, type PanelWorkspaceLayout } from '../PanelWorkspace';

it('keeps other rows above the new viewport cap when the user moves a sash', async () => {
  const observer = installResizeObserver();
  observer.resize(1200, 700);
  vi.stubGlobal('innerHeight', 700);
  try {
    const storage = memoryStorage();
    const label = { ko: '작업 영역', en: 'Workspace' };
    const panels = ['trend', 'detail', 'summary'].map(id => ({ id, title: { ko: id, en: id }, render: () => <span>{id}</span> }));
    const layout: PanelWorkspaceLayout = {
      type: 'branch', dir: 'column', sizes: [20, 50, 30],
      children: panels.map(({ id }) => ({ type: 'group', panels: [id], active: id })),
    };
    seedWorkspacePreference({
      panelIds: panels.map(({ id }) => id), primaryId: 'trend', initialPreset: 'base', presets: [{ id: 'base', layout }],
    }, { mode: 'stack', rows: [240, 600, 360] }, { key: 'row-sizing', storage });
    render(<I18nProvider>
      <PanelWorkspace panels={panels} presets={[{ id: 'base', label, layout }]} initialPreset="base" persistKey="row-sizing"
        label={label} persistence={{ key: 'row-sizing', storage }} />
    </I18nProvider>);
    const sashes = () => [...document.querySelectorAll<HTMLElement>('[data-dock-row-separator]')];
    const heights = () => sashes().map(sash => Number(sash.getAttribute('aria-valuenow')));
    await waitFor(() => expect(heights()).toEqual([240, 600, 360]));

    vi.stubGlobal('innerHeight', 320);
    fireEvent(window, new Event('resize'));
    await waitFor(() => expect(sashes()[0]).toHaveAttribute('aria-valuemax', '320'));
    fireEvent.keyDown(sashes()[0]!, { key: 'ArrowDown' });
    expect(heights()).toEqual([264, 600, 360]);
  } finally {
    cleanup();
    observer.restore();
    vi.unstubAllGlobals();
  }
});

it.each([600, 601, 733])('draws two automatic rows and their gap in the %ipx of the one row they replace (#3660)', async height => {
  const observer = installResizeObserver();
  observer.resize(1200, 700);
  try {
    const label = { ko: '작업 영역', en: 'Workspace' };
    const panel = (id: string) => ({ id, title: { ko: id, en: id }, render: () => <span>{id}</span> });
    const trend = { ...panel('trend'), primary: true };
    const layout: PanelWorkspaceLayout = { type: 'group', panels: ['trend'] };
    const workspace = (open: boolean) => <I18nProvider>
      <PanelWorkspace panels={open ? [trend, { ...panel('detail'), placement: 'below' }] : [trend]}
        presets={[{ id: 'base', label, layout }]} initialPreset="base" persistKey="one-gap" label={label}
        persistence={{ key: 'one-gap', storage: memoryStorage() }} />
    </I18nProvider>;
    const box = () => Number.parseFloat(document.querySelector<HTMLElement>('[data-dock-rows]')!.style.getPropertyValue('--dock-rows-box'));
    const rows = () => [...document.querySelectorAll('[data-dock-row-separator]')].map(sash => Number(sash.getAttribute('aria-valuenow')));

    vi.stubGlobal('innerHeight', height);
    const view = render(workspace(false));
    await waitFor(() => expect(rows()).toHaveLength(1));
    // The page around the workspace takes a part of the window: ask for the window that leaves `height` to the row.
    vi.stubGlobal('innerHeight', height + (height - rows()[0]!));
    fireEvent(window, new Event('resize'));
    await waitFor(() => expect(rows()).toEqual([height]));
    expect(box()).toBe(height);

    view.rerender(workspace(true));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(box()).toBe(height);
    const [top, bottom] = rows();
    expect(top! + bottom! + DOCK_GAP).toBe(height);
    expect(top! - bottom!).toBe(height % 2);
  } finally {
    cleanup();
    observer.restore();
    vi.unstubAllGlobals();
  }
});
