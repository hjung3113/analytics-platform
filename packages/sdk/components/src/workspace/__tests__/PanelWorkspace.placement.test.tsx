import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { dropDockGroup, group as dockGroup, groupsOnScreen, installResizeObserver, mountDock } from '../../dock/__tests__/harness';
import { seedWorkspacePreference } from './workspacePreferenceSeed';
import { PanelWorkspace, type PanelWorkspaceLayout } from '../PanelWorkspace';
import type { Command, WorkspaceState } from '../state/types';

import { nativeAt } from '../../dock/__tests__/nativeDragHarness';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });

let storage = memoryStorage();
const KEY = 'test:placement';
const CURRENT_KEY = `${KEY}:v2`; // O-1 owner decision
const preference = () => {
  fireEvent(window, new Event('pagehide'));
  const saved = storage.getItem(CURRENT_KEY); // O-1 owner decision
  return saved === null ? null : JSON.parse(saved) as WorkspaceState; // O-1 owner decision
};
const receivers = (state: WorkspaceState | null) => Object.fromEntries(
  Object.entries(state?.memory?.receivers ?? {}).map(([id, [anchor]]) => [id, anchor]),
);
beforeEach(() => {
  storage = memoryStorage();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const group = (panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const trend = { id: 'trend', primary: true, title: { ko: '추세', en: 'Trend' }, render: () => <div>trend</div> };
const chart = { id: 'chart', title: { ko: '차트', en: 'Chart' }, render: () => <div>chart</div> };
const distribution = { id: 'distribution', title: { ko: '분포', en: 'Distribution' }, render: () => <div>dist</div> };
const detail = { id: 'detail', title: { ko: '상세', en: 'Detail' }, render: () => <div>detail</div> };

const splitPreset = [{
  id: 'base', label: { ko: '기본', en: 'Base' },
  layout: { type: 'branch' as const, dir: 'row' as const, sizes: [50, 50], children: [group(['trend', 'chart']), group(['distribution'])] },
}];
const groupPreset = [{
  ...splitPreset[0]!,
  layout: { ...splitPreset[0]!.layout, children: [group(['trend', 'chart']), group(['distribution', 'detail'])] },
}];

const floatDistribution: Command = {
  type: 'float', panelId: 'distribution', box: { x: 8, y: 8, width: 400, height: 300 },
};

const groups = () => groupsOnScreen().map(list => [...list].sort());
const ready = async () => {
  await screen.findAllByRole('tab');
  await waitFor(() => expect(tab('trend')).toBeInTheDocument());
};
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

const tab = (id: string) => document.querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`)!;
const frame = (id: string) => tab(id).closest<HTMLElement>('[data-dock-group]')!;
const float = () => document.querySelector<HTMLElement>('[data-dock-floating="distribution"]')!;

function resizeFloat(width: number, height: number) {
  const current = float();
  const root = current.closest<HTMLElement>('[data-panel-workspace-renderer]')!;
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1200, 600));
  vi.spyOn(current, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 8, 400, 300));
  const pointer = (type: string, target: HTMLElement | Document, clientX: number, clientY: number) =>
    fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY }), { pointerId: 1 }));
  pointer('pointerdown', current.querySelector<HTMLElement>('[data-dock-float-resize="se"]')!, 408, 308);
  pointer('pointermove', document, width + 8, height + 8);
  pointer('pointerup', document, width + 8, height + 8);
}

function dropOn(source: Element, target: HTMLElement, x: number) {
  vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 300));
  fireEvent.dragStart(source);
  const accepted = nativeAt(target, 'drop', x, 150);
  fireEvent.dragEnd(source);
  return accepted;
}

function StageHarness({ initialMode, startFloating = false, wholeGroup = false }: { initialMode: 'fit' | 'stack'; startFloating?: boolean; wholeGroup?: boolean }) {
  const [away, setAway] = useState(false);
  if (startFloating && storage.getItem(`${KEY}:v2`) === null) { // O-1 owner decision
    seedWorkspacePreference({
      panelIds: ['trend', 'chart', 'distribution'], primaryId: 'trend', presets: splitPreset, initialPreset: 'base',
    }, { mode: initialMode, rows: [400], commands: [floatDistribution] }, { key: KEY, storage });
  }
  const panels = [trend, chart];
  if (!away) panels.push(distribution);
  if (!away && wholeGroup) panels.push(detail);
  return <I18nProvider>
    <button onClick={() => setAway(true)}>Leave</button>
    <button onClick={() => setAway(false)}>Return</button>
    <PanelWorkspace persistKey="placement" persistence={{ key: KEY, storage }} label={{ ko: '작업공간', en: 'Workspace' }}
      initialMode={initialMode} initialPreset="base" presets={wholeGroup ? groupPreset : splitPreset} panels={panels} />
  </I18nProvider>;
}

it('F4-R saves a whole-group grid drop in the same preference as a floating resize', async () => {
  seedWorkspacePreference({
    panelIds: ['trend', 'chart', 'distribution', 'detail'], primaryId: 'trend', presets: groupPreset, initialPreset: 'base',
  }, { mode: 'fit', commands: [floatDistribution] }, { key: KEY, storage });
  const view = render(<StageHarness initialMode="fit" wholeGroup />);
  await ready();
  await waitFor(() => expect(float()).toBeInTheDocument());
  await dropDockGroup(frame('detail'), frame('trend'), {
    position: 'bottom',
    beforeDrop: () => resizeFloat(360, 300),
  });
  await waitFor(() => {
    const saved = preference();
    const layout = saved?.layout;
    expect(layout?.mode === 'fit' && layout.root.type === 'branch' && layout.root.dir).toBe('column');
    expect(Object.entries(saved?.panels ?? {}).flatMap(([panelId, panel]) =>
      panel.place.at === 'float' ? [{ panelId, ...panel.place.box }] : [])).toEqual([expect.objectContaining({ panelId: 'distribution', width: 360 })]);
    expect(receivers(saved)).toEqual({ detail: 'trend' });
  });
  view.unmount();
});

describe('#3451 F4: native engine placement edits', () => {
  it.each(['fit', 'stack'] as const)('%s: native whole-group drag marks both tabs and restores only the last tab in tree order', async mode => {
    const view = render(<StageHarness initialMode={mode} wholeGroup />);
    await ready();
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['detail', 'distribution']]));

    await dropDockGroup(frame('distribution'), frame('trend'), { position: 'bottom' });
    await flush();

    await waitFor(() => expect(receivers(preference())).toEqual({ distribution: 'trend', detail: 'trend' }));
    await userEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend']]));
    await userEvent.click(screen.getByRole('button', { name: 'Return' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'distribution', 'trend'], ['detail']]));
    view.unmount();
    expect(receivers(preference())).toEqual({ detail: 'trend' });
  });

  it.each(['fit', 'stack'] as const)('%s: persistent float re-docked into the grid marks placement while float-only geometry changes do not', async mode => {
    const view = render(<StageHarness initialMode={mode} startFloating />);
    await ready();
    await waitFor(() => expect(float()).toBeInTheDocument());

    // Float-only geometry change must NOT mark distribution.
    resizeFloat(360, 240);
    await flush();
    view.unmount();
    expect(receivers(preference())).not.toHaveProperty('distribution');
    expect(preference()?.panels?.distribution?.place).toMatchObject({ at: 'float', box: { width: 360, height: 240 } });

    // Remount and re-dock the persistent float into the grid through the real engine.
    const returned = render(<StageHarness initialMode={mode} />);
    await ready();
    await waitFor(() => expect(float()).toBeInTheDocument());

    const target = frame('trend').querySelector<HTMLElement>(':scope > .dv-content-container')!;
    expect(dropOn(tab('distribution'), target, 570)).toBe(true);
    await flush();
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['distribution']]));

    // Stage round trip preserves the re-docked split instead of joining primary as a tab.
    await userEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend']]));
    await userEvent.click(screen.getByRole('button', { name: 'Return' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['distribution']]));
    returned.unmount();
    expect(receivers(preference())).toEqual({ distribution: 'trend' });
  });

  it('refused drops, no-op drops and whole-group drags over the bottom strip do not mark or open the strip', async () => {
    const view = render(<StageHarness initialMode="stack" />);
    await ready();
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['distribution']]));

    const target = frame('trend').querySelector<HTMLElement>(':scope > .dv-content-container')!;
    expect(dropOn(document.body, target, 20)).toBe(false);

    // The foreign dock owns a live source even though this workspace also has a tab with the same ID.
    const foreign = mountDock({ layout: dockGroup(['distribution']), ids: ['distribution'] });
    const foreignTab = await screen.findByRole('tab', { name: '패널 distribution' });
    const transfer = { effectAllowed: 'uninitialized', dropEffect: 'none', setData: vi.fn() };
    const foreignDrag = (type: string, element: HTMLElement) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 300, clientY: 150 });
      Object.defineProperty(event, 'dataTransfer', { value: transfer });
      fireEvent(element, event);
      return event.defaultPrevented;
    };
    foreignDrag('dragstart', foreignTab);
    expect(transfer.setData).toHaveBeenCalledExactlyOnceWith('text/plain', '');
    expect(foreignDrag('dragover', target)).toBe(false);
    expect(view.container.querySelector('[data-dock-native-target]')).not.toBeVisible();
    expect(foreignDrag('drop', target)).toBe(false);
    foreignDrag('dragend', foreignTab);
    expect(foreign.calls.layout).toEqual([]);
    foreign.unmount();
    expect(groups()).toEqual([['chart', 'trend'], ['distribution']]);

    expect(dropOn(tab('chart'), target, 300)).toBe(false);
    fireEvent.click(tab('chart'));
    await flush();

    const strip = () => document.querySelector('[data-dock-drop-below]');
    fireEvent.dragStart(frame('distribution').querySelector('.dv-void-container')!);
    expect(strip()).toBeNull();
    fireEvent.dragEnd(window);

    fireEvent.dragStart(tab('distribution'));
    expect(strip()).toBeInTheDocument();
    fireEvent.dragEnd(window);

    view.unmount();
    expect(receivers(preference())).toEqual({});
  });
});
