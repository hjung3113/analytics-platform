import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DockviewApi, DockviewReadyEvent, DockviewWillDropEvent } from 'dockview-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout } from '../PanelWorkspace';

const engine = vi.hoisted(() => ({
  api: null as DockviewApi | null,
  willDrop: null as ((event: DockviewWillDropEvent) => void) | null,
  panelData: null as { viewId: string; groupId: string; panelId: string | null } | null,
}));

vi.mock('dockview-react', async importOriginal => {
  const actual = await importOriginal<typeof import('dockview-react')>();
  return {
    ...actual,
    getPanelData: () => engine.panelData ?? actual.getPanelData(),
    DockviewReact: (props: React.ComponentProps<typeof actual.DockviewReact>) => {
      engine.willDrop = props.onWillDrop as typeof engine.willDrop;
      const onReady = (event: DockviewReadyEvent) => {
        engine.api = event.api;
        props.onReady(event);
      };
      return <actual.DockviewReact {...props} onReady={onReady} />;
    },
  };
});

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });

let storage = memoryStorage();
const KEY = 'test:placement';
beforeEach(() => {
  storage = memoryStorage();
  engine.api = null;
  engine.willDrop = null;
  engine.panelData = null;
});
afterEach(() => { cleanup(); });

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

const groups = () => groupsOnScreen().map(list => [...list].sort());
const ready = async () => {
  await screen.findAllByRole('tab');
  await waitFor(() => expect(engine.api?.getPanel('trend')).toBeDefined());
};
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

function fireWillDrop(options: {
  sourceGroupId: string;
  panelId: string | null;
  targetGroupId?: string;
  position: 'left' | 'right' | 'top' | 'bottom' | 'center';
  kind?: 'content' | 'edge';
  viewId?: string;
}) {
  const api = engine.api!;
  const targetGroup = options.targetGroupId ? api.getGroup(options.targetGroupId) : undefined;
  const data = { viewId: options.viewId ?? api.id, groupId: options.sourceGroupId, panelId: options.panelId };
  let prevented = false;
  const event = {
    kind: options.kind ?? 'content',
    position: options.position,
    group: targetGroup,
    api,
    getData: () => data,
    get defaultPrevented() { return prevented; },
    preventDefault: vi.fn(() => { prevented = true; }),
  } as unknown as DockviewWillDropEvent;
  engine.willDrop!(event);
  return event;
}

function StageHarness({ initialMode, startFloating = false, wholeGroup = false }: { initialMode: 'fit' | 'stack'; startFloating?: boolean; wholeGroup?: boolean }) {
  const [away, setAway] = useState(false);
  if (startFloating && storage.getItem(KEY) === null) {
    storage.setItem(KEY, JSON.stringify({
      v: 1, preset: 'base',
      layout: { type: 'group', panels: ['trend', 'chart'], active: 'trend' },
      hidden: ['distribution'],
      ...(initialMode === 'stack' ? { mode: 'stack', rows: [400] } : {}),
      floating: [{ panelId: 'distribution', x: 8, y: 8, width: 400, height: 300 }],
    }));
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

describe('#3451 F4: native engine placement edits', () => {
  it.each(['fit', 'stack'] as const)('%s: native whole-group drag marks both tabs and restores only the last tab in tree order', async mode => {
    const view = render(<StageHarness initialMode={mode} wholeGroup />);
    await ready();
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['detail', 'distribution']]));

    const api = engine.api!;
    const sourceGroup = api.getPanel('distribution')!.group;
    const targetGroup = api.getPanel('trend')!.group;
    act(() => {
      const event = fireWillDrop({ sourceGroupId: sourceGroup.id, panelId: null, targetGroupId: targetGroup.id, position: 'bottom' });
      expect(event.defaultPrevented).toBe(false);
      sourceGroup.api.moveTo({ group: targetGroup, position: 'bottom' });
    });
    await flush();

    await waitFor(() => expect(JSON.parse(storage.getItem(KEY)!).movedPanels).toEqual({ distribution: 'trend', detail: 'trend' }));
    await userEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend']]));
    await userEvent.click(screen.getByRole('button', { name: 'Return' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'distribution', 'trend'], ['detail']]));
    view.unmount();
    expect(JSON.parse(storage.getItem(KEY)!).movedPanels).toEqual({ detail: 'trend' });
  });

  it.each(['fit', 'stack'] as const)('%s: persistent float re-docked into the grid marks placement while float-only geometry changes do not', async mode => {
    const view = render(<StageHarness initialMode={mode} startFloating />);
    await ready();
    await waitFor(() => expect(engine.api?.getPanel('distribution')?.api.location.type).toBe('floating'));

    // Float-only geometry change must NOT mark distribution.
    act(() => { engine.api!.getPanel('distribution')!.group.api.setSize({ width: 360, height: 240 }); });
    await flush();
    view.unmount();
    expect(JSON.parse(storage.getItem(KEY)!).movedPanels ?? {}).not.toHaveProperty('distribution');

    // Remount and re-dock the persistent float into the grid through the real engine.
    const returned = render(<StageHarness initialMode={mode} />);
    await ready();
    await waitFor(() => expect(engine.api?.getPanel('distribution')?.api.location.type).toBe('floating'));

    const api = engine.api!;
    const floatPanel = api.getPanel('distribution')!;
    const targetGroup = api.getPanel('trend')!.group;
    act(() => {
      const event = fireWillDrop({ sourceGroupId: floatPanel.group.id, panelId: 'distribution', targetGroupId: targetGroup.id, position: 'right' });
      expect(event.defaultPrevented).toBe(false);
      floatPanel.api.moveTo({ group: targetGroup, position: 'right' });
    });
    await flush();
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['distribution']]));

    // Stage round trip preserves the re-docked split instead of joining primary as a tab.
    await userEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend']]));
    await userEvent.click(screen.getByRole('button', { name: 'Return' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['distribution']]));
    returned.unmount();
    expect(JSON.parse(storage.getItem(KEY)!).movedPanels).toEqual({ distribution: 'trend' });
  });

  it('refused drops, no-op drops and whole-group drags over the bottom strip do not mark or open the strip', async () => {
    const view = render(<StageHarness initialMode="stack" />);
    await ready();
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['distribution']]));

    const api = engine.api!;
    const distGroup = api.getPanel('distribution')!.group;
    const trendGroup = api.getPanel('trend')!.group;

    // Foreign viewId is refused.
    act(() => {
      const refused = fireWillDrop({ sourceGroupId: distGroup.id, panelId: 'distribution', targetGroupId: trendGroup.id, position: 'left', viewId: 'foreign' });
      expect(refused.defaultPrevented).toBe(true);
    });
    // Activation in the source group may change the active tab while its placement stays the same.
    act(() => {
      fireWillDrop({ sourceGroupId: trendGroup.id, panelId: 'chart', targetGroupId: trendGroup.id, position: 'center' });
      api.getPanel('chart')!.api.setActive();
    });
    await flush();

    // Bottom strip stays tab-only: dragging a whole group (panelId: null) must not show the drop-below strip.
    const layoutRoot = document.querySelector<HTMLElement>('[data-dock-layout]')!;
    engine.panelData = { viewId: api.id, groupId: distGroup.id, panelId: null };
    act(() => { fireEvent.dragStart(layoutRoot); });
    expect(document.querySelector('[data-dock-drop-below]')).toBeNull();
    act(() => { fireEvent.dragEnd(window); });

    // Single tab drag DOES open the bottom strip.
    engine.panelData = { viewId: api.id, groupId: distGroup.id, panelId: 'distribution' };
    act(() => { fireEvent.dragStart(layoutRoot); });
    expect(document.querySelector('[data-dock-drop-below]')).not.toBeNull();
    act(() => { fireEvent.dragEnd(window); });
    engine.panelData = null;

    view.unmount();
    const persisted = storage.getItem(KEY);
    expect(persisted === null ? {} : JSON.parse(persisted).movedPanels ?? {}).toEqual({});
  });
});

it('F4-R: records a whole-group grid drop in the same snapshot as a floating resize', async () => {
  storage.setItem(KEY, JSON.stringify({
    v: 1, preset: 'base',
    layout: { type: 'branch', dir: 'row', sizes: [50, 50], children: [
      { ...group(['trend', 'chart']), active: 'trend' }, { ...group(['detail']), active: 'detail' },
    ] },
    hidden: ['distribution'],
    floating: [{ panelId: 'distribution', x: 8, y: 8, width: 400, height: 300 }],
  }));
  const view = render(<StageHarness initialMode="fit" wholeGroup />);
  await ready();
  await waitFor(() => expect(engine.api?.getPanel('distribution')?.api.location.type).toBe('floating'));
  const api = engine.api!;
  const sourceGroup = api.getPanel('detail')!.group;
  const targetGroup = api.getPanel('trend')!.group;
  const serialize = api.toJSON.bind(api);
  const snapshot = vi.spyOn(api, 'toJSON').mockImplementation(() => {
    const state = serialize();
    for (const floating of state.floatingGroups ?? []) floating.position.width = 360;
    return state;
  });
  try {
    act(() => {
      expect(fireWillDrop({ sourceGroupId: sourceGroup.id, panelId: null, targetGroupId: targetGroup.id, position: 'bottom' }).defaultPrevented).toBe(false);
      sourceGroup.api.moveTo({ group: targetGroup, position: 'bottom' });
    });
    await flush();
  } finally {
    snapshot.mockRestore();
  }
  view.unmount();
  const preference = JSON.parse(storage.getItem(KEY)!);
  expect(preference.layout.dir).toBe('column');
  expect(preference.floating).toEqual([expect.objectContaining({ panelId: 'distribution', width: 360 })]);
  expect(preference.movedPanels).toEqual({ detail: 'trend' });
});
