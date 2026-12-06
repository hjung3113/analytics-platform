import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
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

  it('clears kept place (including intent.slot) via useWorkspacePanelRemove and blocks when primary/outside/kept', async () => {
    const blocked = vi.fn();
    function CloseBody({ text, onClose }: { text: string; onClose?: () => void }) {
      const removePanel = useWorkspacePanelRemove();
      return <button onClick={() => removePanel ? removePanel(onClose) : onClose?.()}>{`${text}:${removePanel === null}`}</button>;
    }
    const outside = render(<I18nProvider><CloseBody text="outside" /></I18nProvider>);
    expect(screen.getByRole('button', { name: 'outside:true' })).toBeInTheDocument();
    outside.unmount();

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
    expect(screen.getByRole('button', { name: 'primary:true' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'kept:false' }));
    expect(blocked).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: '유지' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'dist:false' }));
    await waitFor(() => expect(screen.queryByRole('tab', { name: '분포' })).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'detail:false' }));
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
      function CloseBtn() { const removePanel = useWorkspacePanelRemove(); return <button onClick={() => removePanel?.(() => setOpen(false))}>Close untouched</button>; }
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
});
