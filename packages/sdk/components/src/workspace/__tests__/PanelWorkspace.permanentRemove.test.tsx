import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspacePanel, type PanelWorkspaceProps } from '../PanelWorkspace';
import { useWorkspacePanelRemove } from '../panelContext';
import { seedWorkspacePreference } from './workspacePreferenceSeed';
import type { Command, WorkspaceState } from '../state/types';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });

let storage = memoryStorage();
const KEY = 'test:permanent-remove';
const preference = (): WorkspaceState | null => {
  fireEvent(window, new Event('pagehide'));
  const saved = storage.getItem(`${KEY}:v2`);
  return saved === null ? null : JSON.parse(saved) as WorkspaceState;
};

beforeEach(() => { storage = memoryStorage(); });
afterEach(() => { cleanup(); });

const label = (text: string) => ({ ko: text, en: text });
const group = (panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const splitPreset = [{ id: 'base', label: label('Base'), layout: { type: 'branch' as const, dir: 'row' as const, sizes: [50, 50], children: [group(['trend', 'chart']), group(['distribution'])] } }];
const seed = (panelIds: string[], commands: Command[]) => seedWorkspacePreference(
  { panelIds, primaryId: 'trend', presets: splitPreset, initialPreset: 'base' }, { mode: 'fit', commands }, { key: KEY, storage },
);
const basePanel = (id: string, title: string, extra: Partial<PanelWorkspacePanel> = {}): PanelWorkspacePanel => ({ id, title: label(title), primary: id === 'trend', render: () => <div>{id}</div>, ...extra });
const workspaceProps = (persistKey: string): Omit<PanelWorkspaceProps, 'panels'> => ({ persistKey, persistence: { key: KEY, storage }, label: label('작업공간'), initialMode: 'fit', initialPreset: 'base', presets: splitPreset });
const groups = () => groupsOnScreen().map(list => [...list].sort());
const ready = async () => { await screen.findAllByRole('tab'); };

function assertNoKeptPlace(saved: WorkspaceState | null, id: string) {
  expect(saved?.panels?.[id]).toBeUndefined();
  expect(saved?.memory?.marked ?? []).not.toContain(id);
  expect(saved?.memory?.receivers?.[id]).toBeUndefined();
  for (const candidates of Object.values(saved?.memory?.receivers ?? {})) expect(candidates).not.toContain(id);
  expect((saved?.memory?.departures ?? []).some(record => record.panelId === id)).toBe(false);
}

describe('#3466 permanent panel removal clears kept dock places', () => {
  it('clears kept place when header ⋯ → 삭제 removes a panel', async () => {
    seed(['trend', 'chart', 'distribution'], [{ type: 'split', panelId: 'distribution', target: { panelId: 'trend', position: 'bottom' } }]);
    function Harness() {
      const [ids, setIds] = useState(['trend', 'chart', 'distribution']);
      const panels = [
        basePanel('trend', '추세'), basePanel('chart', '차트'),
        ...(ids.includes('distribution') ? [basePanel('distribution', '분포', { onRemove: () => setIds(c => c.filter(id => id !== 'distribution')) })] : []),
      ];
      return <I18nProvider>
        <button onClick={() => setIds(c => c.includes('distribution') ? c : [...c, 'distribution'])}>Re-add</button>
        <PanelWorkspace {...workspaceProps('perm-header')} panels={panels} />
      </I18nProvider>;
    }
    const view = render(<Harness />);
    await ready();
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['distribution']]));
    await userEvent.click(screen.getByRole('button', { name: '분포 동작' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: '삭제' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: '분포' })).toBeNull());
    assertNoKeptPlace(preference(), 'distribution');
    // Re-adding opens at default placement (primary tab group) instead of restoring the deleted split.
    await userEvent.click(screen.getByRole('button', { name: 'Re-add' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'distribution', 'trend']]));
    view.unmount();
  });

  it('useWorkspacePanelRemove: remove calls onRemove outside a panel, with no reason', async () => {
    const onClose = vi.fn();
    function CloseBody() { const { remove, blocked } = useWorkspacePanelRemove(); return <><button onClick={() => remove(onClose)}>outside</button>{blocked === null ? null : blocked.ko}</>; }
    render(<I18nProvider><CloseBody /></I18nProvider>);
    await userEvent.click(screen.getByRole('button', { name: 'outside' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('clears kept place (including intent.slot) via useWorkspacePanelRemove and blocks when primary/kept', async () => {
    function CloseBody({ text, onClose }: { text: string; onClose?: () => void }) {
      const { remove, blocked } = useWorkspacePanelRemove();
      const { tx } = useI18n();
      return <>
        <button disabled={blocked !== null} aria-describedby={blocked === null ? undefined : `${text}-reason`} onClick={() => remove(onClose)}>{text}</button>
        {blocked !== null && <span id={`${text}-reason`}>{tx(blocked)}</span>}
      </>;
    }
    const blocked = vi.fn();
    seed(['trend', 'chart', 'distribution', 'detail'], [
      { type: 'split', panelId: 'distribution', target: { panelId: 'trend', position: 'bottom' } },
      { type: 'split', panelId: 'detail', target: { panelId: 'trend', position: 'right' } },
      { type: 'float', panelId: 'detail', box: { x: 8, y: 8, width: 400, height: 300 } },
    ]);
    function Harness() {
      const [ids, setIds] = useState(['trend', 'chart', 'distribution', 'detail', 'kept']);
      const drop = (target: string) => setIds(c => c.filter(id => id !== target));
      const panels = [
        basePanel('trend', '추세', { render: () => <CloseBody text="primary" /> }),
        basePanel('chart', '차트'),
        ...(ids.includes('distribution') ? [basePanel('distribution', '분포', { render: () => <CloseBody text="dist" onClose={() => drop('distribution')} /> })] : []),
        ...(ids.includes('detail') ? [basePanel('detail', '상세', { onRemove: () => drop('detail'), render: () => <CloseBody text="detail" /> })] : []),
        basePanel('kept', '유지', { keep: { reason: label('유지 필요') }, placement: 'below', render: () => <CloseBody text="kept" onClose={blocked} /> }),
      ];
      return <I18nProvider><PanelWorkspace {...workspaceProps('perm-body')} panels={panels} /></I18nProvider>;
    }
    const view = render(<Harness />);
    await ready();
    expect(screen.getByRole('button', { name: 'primary' })).toBeDisabled();
    expect(document.getElementById('primary-reason')).toHaveTextContent('기본 패널은 삭제할 수 없습니다.');
    expect(screen.getByRole('button', { name: 'kept' })).toBeDisabled();
    expect(document.getElementById('kept-reason')).toHaveTextContent('유지 필요');
    await userEvent.click(screen.getByRole('button', { name: 'kept' }));
    expect(blocked).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: '유지' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'dist' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: '분포' })).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'detail' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: '상세' })).toBeNull());
    const saved = preference();
    assertNoKeptPlace(saved, 'distribution');
    assertNoKeptPlace(saved, 'detail');
    view.unmount();
  });

  it('clears kept places on bulk reset (removedPanels) while preserving step-time absences and untouched storage', async () => {
    // Untouched workspace writes nothing on permanent body close; mount-time removedPanels is ignored.
    function Untouched() {
      const [open, setOpen] = useState(true);
      function CloseBtn() { const { remove } = useWorkspacePanelRemove(); return <button onClick={() => remove(() => setOpen(false))}>Close untouched</button>; }
      return <I18nProvider><PanelWorkspace {...workspaceProps('perm-untouched')} removedPanels={{ ids: ['distribution'], seq: 1 }} panels={[
        basePanel('trend', '추세'), basePanel('chart', '차트'), ...(open ? [basePanel('distribution', '분포', { render: () => <CloseBtn /> })] : []),
      ]} /></I18nProvider>;
    }
    const untouched = render(<Untouched />);
    await ready();
    await userEvent.click(screen.getByRole('button', { name: 'Close untouched' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: '분포' })).toBeNull());
    expect(preference()).toBeNull();
    untouched.unmount();

    seed(['trend', 'chart', 'previous', 'distribution', 'detail'], [
      { type: 'split', panelId: 'previous', target: { panelId: 'trend', position: 'left' } },
      { type: 'split', panelId: 'distribution', target: { panelId: 'trend', position: 'bottom' } },
      { type: 'split', panelId: 'detail', target: { panelId: 'trend', position: 'right' } },
      { type: 'float', panelId: 'detail', box: { x: 8, y: 8, width: 400, height: 300 } },
    ]);
    function BulkHarness() {
      const [ids, setIds] = useState(['trend', 'chart', 'previous', 'distribution', 'detail']);
      const [removed, setRemoved] = useState<{ ids: readonly string[]; seq: number } | null>({ ids: ['distribution'], seq: 1 });
      const all = [basePanel('trend', '추세'), basePanel('chart', '차트'), basePanel('previous', '이전'), basePanel('distribution', '분포'), basePanel('detail', '상세')];
      return <I18nProvider>
        <button onClick={() => { setIds(['trend', 'chart']); setRemoved(c => ({ ids: ['distribution', 'detail', 'trend', 'chart'], seq: (c?.seq ?? 0) + 1 })); }}>Bulk reset</button>
        <button onClick={() => setIds(['trend', 'chart', 'previous'])}>Return previous</button>
        <button onClick={() => setRemoved(c => ({ ids: ['previous'], seq: (c?.seq ?? 0) + 1 }))}>Purge departed</button>
        <PanelWorkspace {...workspaceProps('perm-bulk')} panels={all.filter(p => ids.includes(p.id))} removedPanels={removed} />
      </I18nProvider>;
    }
    const view = render(<BulkHarness />);
    await ready();
    expect(screen.getByRole('tab', { name: '분포' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Bulk reset' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend']]));
    const afterBulk = preference();
    assertNoKeptPlace(afterBulk, 'distribution');
    assertNoKeptPlace(afterBulk, 'detail');
    expect(screen.getByRole('tab', { name: '차트' })).toBeInTheDocument();
    expect(afterBulk?.memory?.marked).toContain('previous');
    expect(afterBulk?.memory?.departures?.some(record => record.panelId === 'previous')).toBe(true);

    // Purging an already-departed id clears its departure without changing `panels`; otherwise step-time return restores it.
    await userEvent.click(screen.getByRole('button', { name: 'Return previous' }));
    await waitFor(() => expect(groups()).toEqual([['previous'], ['chart', 'trend']]));
    await userEvent.click(screen.getByRole('button', { name: 'Bulk reset' }));
    await waitFor(() => expect(groups()).toEqual([['chart', 'trend']]));
    await userEvent.click(screen.getByRole('button', { name: 'Purge departed' }));
    await waitFor(() => assertNoKeptPlace(preference(), 'previous'));
    view.unmount();
  });

  it.each(['float', 'collapse', 'popout'] as const)('clears stored intent.slot when an already-absent %s panel is permanently removed by removedPanels', async mode => {
    const commandByMode = (): Command => {
      switch (mode) {
        case 'float': return { type: 'float', panelId: 'distribution', box: { x: 8, y: 8, width: 400, height: 300 } };
        case 'collapse': return { type: 'collapse', panelId: 'distribution', edge: 'left' };
        case 'popout': return { type: 'popout', panelId: 'distribution' };
      }
    };
    const seedIntent = () => seedWorkspacePreference(
      {
        panelIds: ['trend', 'chart', 'distribution'], primaryId: 'trend', presets: splitPreset, initialPreset: 'base',
        ...(mode === 'popout' ? { features: { panels: { distribution: { popout: true } } } } : {}),
      },
      { mode: 'fit', commands: [commandByMode()] },
      { key: KEY, storage },
    );

    // Case 1: leaves without signal (normalised out of memory), then permanently removed by removedPanels.
    seedIntent();
    expect(preference()?.panels?.distribution?.slot).toBeDefined();
    function AbsentThenPurge({ startWithDistribution }: { startWithDistribution: boolean }) {
      const [hasDist, setHasDist] = useState(startWithDistribution);
      const [removed, setRemoved] = useState<{ ids: readonly string[]; seq: number } | null>(null);
      const panels = [
        basePanel('trend', '추세'), basePanel('chart', '차트'),
        ...(hasDist ? [basePanel('distribution', '분포')] : []),
      ];
      return <I18nProvider>
        <button onClick={() => setHasDist(false)}>Leave quietly</button>
        <button onClick={() => setRemoved(c => ({ ids: ['distribution'], seq: (c?.seq ?? 0) + 1 }))}>Purge distribution</button>
        <button onClick={() => setRemoved(c => ({ ids: ['never-stored'], seq: (c?.seq ?? 0) + 1 }))}>Purge unknown</button>
        <PanelWorkspace {...workspaceProps(`perm-absent-${mode}`)} panels={panels} removedPanels={removed} />
      </I18nProvider>;
    }
    const first = render(<AbsentThenPurge startWithDistribution />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Leave quietly' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: '분포' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Purge distribution' }));
    await waitFor(() => expect(preference()?.panels?.distribution).toBeUndefined());
    assertNoKeptPlace(preference(), 'distribution');
    // A subsequent purge naming an id absent from both memory and storage performs no write.
    const writeSpy = vi.spyOn(storage, 'setItem');
    fireEvent.click(screen.getByRole('button', { name: 'Purge unknown' }));
    fireEvent(window, new Event('pagehide'));
    expect(writeSpy).not.toHaveBeenCalled();
    writeSpy.mockRestore();
    first.unmount();

    // Case 2: already absent on mount (normalised during openScope), then permanently removed.
    storage = memoryStorage();
    seedIntent();
    expect(preference()?.panels?.distribution?.slot).toBeDefined();
    const second = render(<AbsentThenPurge startWithDistribution={false} />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Purge distribution' }));
    await waitFor(() => expect(preference()?.panels?.distribution).toBeUndefined());
    assertNoKeptPlace(preference(), 'distribution');
    second.unmount();

    // Case 3: untouched workspace with no stored state writes nothing when removedPanels arrives.
    storage = memoryStorage();
    const untouchedSpy = vi.spyOn(storage, 'setItem');
    const third = render(<AbsentThenPurge startWithDistribution={false} />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Purge distribution' }));
    expect(preference()).toBeNull();
    expect(untouchedSpy).not.toHaveBeenCalled();
    untouchedSpy.mockRestore();
    third.unmount();
  });

  it('clears maximize when removedPanels deletes the maximized id while keeping unrelated maximize', async () => {
    function MaxHarness() {
      const [ids, setIds] = useState(['trend', 'chart', 'distribution']);
      const [removed, setRemoved] = useState<{ ids: readonly string[]; seq: number } | null>(null);
      const all = [basePanel('trend', '추세'), basePanel('chart', '차트'), basePanel('distribution', '분포')];
      return <I18nProvider>
        <button onClick={() => { setIds(['trend', 'chart']); setRemoved(c => ({ ids: ['distribution'], seq: (c?.seq ?? 0) + 1 })); }}>Bulk drop</button>
        <button onClick={() => setIds(['trend', 'chart', 'distribution'])}>Re-add</button>
        <PanelWorkspace {...workspaceProps('perm-max')} panels={all.filter(p => ids.includes(p.id))} removedPanels={removed} />
      </I18nProvider>;
    }
    const maxView = render(<MaxHarness />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '분포 최대화' }));
    expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Bulk drop' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: '분포' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Re-add' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '분포' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull();
    // Maximize an unrelated panel ('chart') and drop 'distribution': 'chart' stays maximized.
    const chartTab = screen.getByRole('tab', { name: '차트' });
    chartTab.focus();
    fireEvent.keyDown(chartTab, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('button', { name: '차트 최대화' }));
    expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Bulk drop' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: '분포' })).toBeNull());
    expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
    maxView.unmount();
  });

  it.each([['is still owed', false], ['was written', true]])('leaves another pane as it is when a panel goes after «기본 배치» that %s (#4748)', async (_, written) => {
    const all = [basePanel('trend', '추세'), basePanel('chart', '차트'), basePanel('distribution', '분포')];
    function Pane({ name, dropped }: { name: string; dropped: boolean }) {
      const panels = dropped ? all.slice(0, 2) : all;
      return <section aria-label={name}><PanelWorkspace {...workspaceProps('perm-two')} panels={panels} awayPanels={['later']} removedPanels={dropped ? { ids: ['distribution'], seq: 1 } : null} /></section>;
    }
    const panes = (dropped: boolean) => <I18nProvider><Pane name="A" dropped={dropped} /><Pane name="B" dropped={false} /></I18nProvider>;
    const view = render(panes(false)); await ready();
    const [a, b] = ['A', 'B'].map(name => within(screen.getByRole('region', { name })));
    fireEvent.keyDown(a!.getAllByRole('separator')[0]!, { key: 'ArrowRight' }); fireEvent.click(a!.getByRole('button', { name: '기본 배치' }));
    if (written) expect(preference()?.layout).toEqual({ mode: 'fit' });
    fireEvent.click(b!.getByRole('button', { name: '분포 최대화' }));
    view.rerender(panes(true)); await waitFor(() => { expect(a!.queryByRole('tab', { name: '분포' })).toBeNull(); });
    expect(b!.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
    expect(preference()).toEqual({ version: 2, preset: 'base', layout: { mode: 'fit' } });
  });

  it('cleans a storage that takes the place of the one «기본 배치» was written to (#4748)', async () => {
    const all = [basePanel('trend', '추세'), basePanel('chart', '차트'), basePanel('distribution', '분포')], other = memoryStorage();
    seedWorkspacePreference({ panelIds: ['trend', 'chart', 'distribution'], primaryId: 'trend', presets: splitPreset, initialPreset: 'base' }, { mode: 'fit', commands: [{ type: 'hide', panelId: 'distribution' }] }, { key: KEY, storage: other });
    const tree = (dropped: boolean) => <I18nProvider><PanelWorkspace {...workspaceProps('perm-swap')} persistence={{ key: KEY, storage }} panels={dropped ? all.slice(0, 2) : all} awayPanels={['later']} removedPanels={dropped ? { ids: ['distribution'], seq: 1 } : null} /></I18nProvider>;
    const view = render(tree(false)); await ready();
    fireEvent.keyDown(screen.getAllByRole('separator')[0]!, { key: 'ArrowRight' }); fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    expect(preference()?.layout).toEqual({ mode: 'fit' });
    storage = other; expect(preference()?.panels?.distribution).toBeDefined();
    view.rerender(tree(false)); view.rerender(tree(true)); await waitFor(() => { expect(screen.queryByRole('tab', { name: '분포' })).toBeNull(); });
    assertNoKeptPlace(preference(), 'distribution'); view.unmount();
    render(tree(false)); expect(await screen.findByRole('tab', { name: '분포' })).toBeInTheDocument();
  });

  it('clears collapsed peek when removedPanels deletes the peeking id', async () => {
    function PeekHarness() {
      const [ids, setIds] = useState(['trend', 'chart', 'distribution']);
      const [removed, setRemoved] = useState<{ ids: readonly string[]; seq: number } | null>(null);
      const all = [basePanel('trend', '추세'), basePanel('chart', '차트'), basePanel('distribution', '분포')];
      return <I18nProvider>
        <button onClick={() => { setIds(['trend', 'chart']); setRemoved(c => ({ ids: ['distribution'], seq: (c?.seq ?? 0) + 1 })); }}>Bulk drop</button>
        <button onClick={() => setIds(['trend', 'chart', 'distribution'])}>Re-add</button>
        <PanelWorkspace {...workspaceProps('perm-peek')} panels={all.filter(p => ids.includes(p.id))} removedPanels={removed} />
      </I18nProvider>;
    }
    const peekView = render(<PeekHarness />);
    await ready();
    fireEvent.keyDown(screen.getByRole('tab', { name: '분포' }), { key: 'F10', shiftKey: true });
    fireEvent.click(await screen.findByRole('menuitem', { name: '왼쪽으로 접기' }));
    const edgeButton = await waitFor(() => {
      const button = document.querySelector<HTMLElement>('[data-workspace-edge-panel="distribution"]');
      expect(button).toBeTruthy();
      return button!;
    });
    fireEvent.click(edgeButton);
    await waitFor(() => expect(edgeButton.getAttribute('aria-expanded')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: 'Bulk drop' }));
    await waitFor(() => expect(document.querySelector('[data-workspace-edge-panel="distribution"]')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Re-add' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '분포' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('tab', { name: '분포' }));
    fireEvent.keyDown(screen.getByRole('tab', { name: '분포' }), { key: 'F10', shiftKey: true });
    fireEvent.click(await screen.findByRole('menuitem', { name: '왼쪽으로 접기' }));
    const recollapsedEdge = await waitFor(() => {
      const button = document.querySelector<HTMLElement>('[data-workspace-edge-panel="distribution"]');
      expect(button).toBeTruthy();
      return button!;
    });
    expect(recollapsedEdge.getAttribute('aria-expanded')).toBe('false');
    peekView.unmount();
  });

  it('clears narrow-width compactState placement when removedPanels deletes an id', async () => {
    const presets = [...splitPreset, { id: 'compact', label: label('Compact'), layout: group(['trend', 'chart', 'distribution']) }];
    function CompactHarness() {
      const [ids, setIds] = useState(['trend', 'chart', 'distribution']);
      const [removed, setRemoved] = useState<{ ids: readonly string[]; seq: number } | null>(null);
      const all = [basePanel('trend', '추세'), basePanel('chart', '차트'), basePanel('distribution', '분포')];
      return <I18nProvider>
        <button onClick={() => { setIds(['trend', 'chart']); setRemoved(c => ({ ids: ['distribution'], seq: (c?.seq ?? 0) + 1 })); }}>Bulk drop</button>
        <button onClick={() => setIds(['trend', 'chart', 'distribution'])}>Re-add</button>
        <PanelWorkspace {...workspaceProps('perm-compact')} presets={presets} compactPreset="compact" compactBelow={900} panels={all.filter(p => ids.includes(p.id))} removedPanels={removed} />
      </I18nProvider>;
    }
    observer.resize(750, 600);
    try {
      const compactView = render(<CompactHarness />);
      await ready();
      await waitFor(() => expect(document.querySelector('[data-panel-workspace]')?.hasAttribute('data-workspace-compact')).toBe(true));
      fireEvent.click(screen.getByRole('tab', { name: '분포' }));
      fireEvent.keyDown(screen.getByRole('tab', { name: '분포' }), { key: 'F10', shiftKey: true });
      fireEvent.click(await screen.findByRole('menuitem', { name: '아래로 나누기' }));
      await waitFor(() => expect(groups()).toEqual([['chart', 'trend'], ['distribution']]));
      fireEvent.click(screen.getByRole('button', { name: 'Bulk drop' }));
      await waitFor(() => expect(groups()).toEqual([['chart', 'trend']]));
      fireEvent.click(screen.getByRole('button', { name: 'Re-add' }));
      await waitFor(() => expect(groups()).toEqual([['chart', 'distribution', 'trend']]));
      compactView.unmount();
    } finally {
      observer.resize(1200, 600);
    }
  });

  it('ignores non-finite removedPanels seq values without looping', async () => {
    seed(['trend', 'chart', 'distribution'], [{ type: 'split', panelId: 'distribution', target: { panelId: 'trend', position: 'bottom' } }]);
    function NanHarness() {
      const [ids, setIds] = useState(['trend', 'chart']);
      const [removed, setRemoved] = useState<{ ids: readonly string[]; seq: number } | null>({ ids: ['distribution'], seq: Number.NaN });
      const all = [basePanel('trend', '추세'), basePanel('chart', '차트'), basePanel('distribution', '분포')];
      return <I18nProvider>
        <button onClick={() => setRemoved({ ids: ['distribution'], seq: Number.POSITIVE_INFINITY })}>Send inf</button>
        <button onClick={() => setRemoved({ ids: ['distribution'], seq: 1 })}>Send finite</button>
        <button onClick={() => setIds(['trend', 'chart', 'distribution'])}>Add back</button>
        <PanelWorkspace {...workspaceProps('perm-nan')} panels={all.filter(p => ids.includes(p.id))} removedPanels={removed} />
      </I18nProvider>;
    }
    const view = render(<NanHarness />);
    await ready();
    expect(preference()?.memory?.marked ?? []).toContain('distribution');
    fireEvent.click(screen.getByRole('button', { name: 'Send inf' }));
    expect(preference()?.memory?.marked ?? []).toContain('distribution');
    fireEvent.click(screen.getByRole('button', { name: 'Send finite' }));
    await waitFor(() => assertNoKeptPlace(preference(), 'distribution'));
    view.unmount();
  });
});
