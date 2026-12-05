import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { expect, it, vi } from 'vitest';
import { installResizeObserver } from '../../dock/__tests__/harness';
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
