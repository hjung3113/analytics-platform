import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { DrillLayout } from '../../archetypes/DrillLayout';
import { WorkspaceQueryBarContext } from '../../archetypes/WorkspaceQueryBar';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { DOCK_GAP } from '../../dock/layoutGeometry';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';
import type { Edge } from '../../dock/engine/tree';
import { workspaceStorageKeys } from '../state/storage';
import type { Command, WorkspaceState } from '../state/types';
import { WorkspaceEdges } from '../WorkspaceEdges';
import { seedWorkspacePreference } from './workspacePreferenceSeed';

vi.mock('../../chart/EChartImpl', () => ({ default: () => <div role="img" aria-label="plot" /> }));

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });

const apply = { ...noContext, time: 'apply' as const };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: apply, pageType: 'analysis', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const drillRegistry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: apply, pageType: 'analysis', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['room'], contextResetKeys: ['room'], drill: { levels: [{ key: 'room', label: { ko: '공정', en: 'Room' } }] } }],
});
// One session for every read: a new session object is a new generation and reads again (ADR-0086).
const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u', title: { ko: 'u', en: 'u' } } });
const adapter = testAdapter({ session: () => session });

const group = (panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const PROPS: PanelWorkspaceProps = {
  panels: [
    { id: 'trend', title: { ko: '추세', en: 'Trend' }, primary: true, render: () => <div>probe trend</div> },
    { id: 'selector', title: { ko: '선택기', en: 'Selector' }, render: () => <div>probe selector</div> },
  ],
  presets: [{ id: 'balanced', label: { ko: '균형', en: 'Balanced' }, layout: group(['trend']) }],
  initialPreset: 'balanced', initialMode: 'fit', persistKey: 'edges', label: { ko: '작업 영역 패널', en: 'Analysis panels' },
};
const SPEC = { panelIds: PROPS.panels.map(panel => panel.id), primaryId: 'trend', presets: PROPS.presets, initialPreset: 'balanced', initialMode: 'fit' as const };
let storage: Storage;
/** Mount with a saved preference, the way a returning user meets the workspace. */
const mountSaved = async (edges: PanelWorkspaceProps['edges'], commands: Command[] = []) => {
  seedWorkspacePreference(SPEC, { commands }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
  const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} edges={edges} /></PlatformProvider></I18nProvider>);
  await screen.findAllByRole('tab');
  const restyle = (next: NonNullable<PanelWorkspaceProps['edges']>) => act(async () => {
    view.rerender(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} edges={next} /></PlatformProvider></I18nProvider>);
  });
  return { ...view, restyle };
};
const chip = (id: string) => document.querySelector<HTMLElement>(`[data-workspace-edge-panel="${id}"]`);
/** The panel's chip on one edge's strip. */
const chipOn = (edge: Edge, id: string) => document.querySelector(`[data-workspace-edge="${edge}"] [data-workspace-edge-panel="${id}"]`);
const floating = (id: string) => document.querySelector(`[data-dock-floating="${id}"]`);
const hiddenList = () => screen.queryByRole('button', { name: /^숨긴 패널 \d+$/ });

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.useFakeTimers({ shouldAdvanceTime: true });
  observer.resize(1200, 600);
  window.history.replaceState(null, '', '/?from=2026-09-01T00:00:00&to=2026-09-02T00:00:00');
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const collapseLeft: Command = { type: 'collapse', panelId: 'selector', edge: 'left' };
const floatSelector = async () => {
  await userEvent.click(document.querySelector<HTMLElement>('[role="tab"][data-tab-panel-id="selector"]')!);
  await userEvent.click(screen.getByRole('button', { name: '선택기 동작' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: '띄우기' }));
  await waitFor(() => expect(floating('selector')).not.toBeNull());
};
/** The toolbar's «숨긴 패널 n» menu, as the user opens it. */
const hiddenItems = async () => {
  await userEvent.click(hiddenList()!);
  const items = await screen.findAllByRole('menuitem', { name: '선택기 다시 보기' });
  await userEvent.keyboard('{Escape}');
  return items;
};

describe('PanelWorkspace: only the enabled edges are collapse destinations (#3594)', () => {
  it.each([
    { edges: ['top'] },
    { edges: [] },
  ] as { edges: ('left' | 'top')[] }[])('a saved left collapse with edges=$edges is offered in the hidden list', async ({ edges }) => {
    const view = await mountSaved(edges, [collapseLeft]);
    expect(chip('selector')).toBeNull();
    expect(hiddenList()).toHaveTextContent('숨긴 패널 1');
    expect(await hiddenItems()).toHaveLength(1);
    await view.restyle(['left', 'top']);
    await waitFor(() => expect(chip('selector')).not.toBeNull());
    expect(hiddenList()).toHaveTextContent('숨긴 패널 0');
  });

  it('keeps narrow mode: strips off below 692px, back to the hidden list when widened with a disabled edge', async () => {
    await mountSaved(['top'], [collapseLeft]);
    observer.resize(691, 600); await act(async () => { await vi.advanceTimersByTimeAsync(30); });
    expect(chip('selector')).toBeNull();
    expect(hiddenList()).toHaveTextContent('숨긴 패널 1');
    observer.resize(1200, 600); await act(async () => { await vi.advanceTimersByTimeAsync(30); });
    expect(chip('selector')).toBeNull();
    expect(hiddenList()).toHaveTextContent('숨긴 패널 1');
    await hiddenItems();
  });

  it('dismissing a peek by disabling its edge stays dismissed when the edge is enabled again', async () => {
    const view = await mountSaved(['left', 'top'], [collapseLeft]);
    await userEvent.click(chip('selector')!);
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    await view.restyle(['top']);
    await waitFor(() => expect(floating('selector')).toBeNull());
    await view.restyle(['left', 'top']);
    await act(async () => { await vi.advanceTimersByTimeAsync(30); });
    expect(chip('selector')).not.toBeNull();
    expect(floating('selector')).toBeNull();
  });

  /** Collapse left, pin the panel open again (the remembered edge stays) and float it. */
  const floatRememberingLeft = async () => {
    const view = await mountSaved(['left', 'top'], [collapseLeft]);
    await userEvent.click(chip('selector')!);
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: '고정해서 펼치기' }));
    await waitFor(() => expect(floating('selector')).toBeNull());
    await floatSelector();
    return view;
  };

  it.each([
    { edges: ['left', 'top'], edge: 'left' },
    { edges: ['top'], edge: 'top' },
  ] as { edges: ('left' | 'top')[]; edge: 'left' | 'top' }[])('closing a float that remembers left lands on $edge with edges=$edges', async ({ edges, edge }) => {
    const view = await floatRememberingLeft();
    await view.restyle(edges);
    await userEvent.click(screen.getByRole('button', { name: '접기' }));
    await waitFor(() => expect(floating('selector')).toBeNull());
    expect(chipOn(edge, 'selector')).not.toBeNull();
    expect(chipOn(edge === 'left' ? 'top' : 'left', 'selector')).toBeNull();
    expect(hiddenList()).toHaveTextContent('숨긴 패널 0');
  });

  it('closing a float with no enabled edge hides the panel instead of a disabled edge', async () => {
    const view = await floatRememberingLeft();
    await view.restyle([]);
    await userEvent.click(screen.getByRole('button', { name: '숨기기' }));
    await waitFor(() => expect(floating('selector')).toBeNull());
    expect(chip('selector')).toBeNull();
    expect(hiddenList()).toHaveTextContent('숨긴 패널 1');
    expect(await hiddenItems()).toHaveLength(1);
    // The hidden list clears the edge destination: enabling left again does not bring the chip back.
    await view.restyle(['left', 'top']);
    await act(async () => { await vi.advanceTimersByTimeAsync(30); });
    expect(chip('selector')).toBeNull();
    expect(hiddenList()).toHaveTextContent('숨긴 패널 1');
  });

  it.each(['chip', 'peek'] as const)('moves focus from a removed %s to the hidden-list trigger', async source => {
    const view = await mountSaved(['left', 'top'], [collapseLeft]);
    chip('selector')!.focus();
    if (source === 'peek') {
      await userEvent.keyboard('{Enter}');
      const pin = await screen.findByRole('button', { name: '고정해서 펼치기' });
      pin.focus();
      expect(pin).toHaveFocus();
    }
    await view.restyle(['top']);
    await waitFor(() => expect(hiddenList()).toHaveFocus());
  });

  it('closes the empty hidden list and focuses the restored chip', async () => {
    const view = await mountSaved(['top'], [collapseLeft]);
    hiddenList()!.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '선택기 다시 보기' })).toHaveFocus());
    await view.restyle(['left', 'top']);
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(hiddenList()).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(chip('selector')).toHaveFocus());
  });

  it('keeps focus in the hidden list when another item remains', async () => {
    const panels = [...PROPS.panels, { id: 'extra', title: { ko: '추가', en: 'Extra' }, render: () => <div>extra</div> }];
    const presets = [{ ...PROPS.presets[0]!, layout: group(['trend', 'extra']) }];
    seedWorkspacePreference({ ...SPEC, presets, panelIds: panels.map(panel => panel.id) }, { commands: [collapseLeft, { type: 'hide', panelId: 'extra' }] }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
    const workspace = (edges: NonNullable<PanelWorkspaceProps['edges']>) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} panels={panels} presets={presets} edges={edges} /></PlatformProvider></I18nProvider>;
    const view = render(workspace(['top']));
    await screen.findAllByRole('tab');
    hiddenList()!.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '선택기 다시 보기' })).toHaveFocus());
    view.rerender(workspace(['left', 'top']));
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '추가 다시 보기' })).toHaveFocus());
  });

  it('keeps parent-assigned focus when the hidden list empties', async () => {
    function Host({ restore }: { restore: boolean }) {
      const outside = useRef<HTMLButtonElement>(null);
      useLayoutEffect(() => { if (restore) outside.current?.focus(); }, [restore]);
      return <><PanelWorkspace {...PROPS} edges={restore ? ['left', 'top'] : ['top']} /><button ref={outside}>Outside</button></>;
    }
    const host = (restore: boolean) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Host restore={restore} /></PlatformProvider></I18nProvider>;
    seedWorkspacePreference(SPEC, { commands: [collapseLeft] }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
    const view = render(host(false));
    await screen.findAllByRole('tab');
    hiddenList()!.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '선택기 다시 보기' })).toHaveFocus());
    view.rerender(host(true));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await act(async () => { await vi.advanceTimersByTimeAsync(35); });
    expect(screen.getByRole('button', { name: 'Outside' })).toHaveFocus();
  });

  describe('hidden panels in the global Context line', () => {
    const hiddenPanels = [
      { id: 'extra', title: { ko: '추가', en: 'Extra' }, render: () => <div>extra</div> },
      { id: 'detail', title: { ko: '상세', en: 'Detail' }, render: () => <div>detail</div> },
    ];
    const registerToolbar = () => () => {};

    function Host({ focusOutside, children }: { focusOutside: boolean; children: ReactNode }) {
      const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
      const [parameterTarget, setParameterTarget] = useState<HTMLDivElement | null>(null);
      const outside = useRef<HTMLButtonElement>(null);
      useLayoutEffect(() => { if (focusOutside) outside.current?.focus(); }, [focusOutside]);
      return <>
        <div role="region" aria-label="Global Context" ref={setToolbarTarget} />
        <WorkspaceQueryBarContext.Provider value={{ status: null, parameterTarget, setParameterTarget, toolbarTarget, setToolbarTarget,
          line: { active: true, extension: null, notes: [], noticeStatus: null, summary: [], pending: '', issues: '', registerToolbar } }}>
          {children}
        </WorkspaceQueryBarContext.Provider>
        <button ref={outside}>Outside</button>
      </>;
    }

    const openContextHiddenList = async ({ hiddenCount = 2, focusOutside = false } = {}) => {
      const extras = hiddenPanels.slice(0, hiddenCount - 1);
      const panels = [...PROPS.panels, ...extras];
      const presets = [{ ...PROPS.presets[0]!, layout: group(['trend', ...extras.map(panel => panel.id)]) }];
      const commands: Command[] = [collapseLeft, ...extras.map((panel): Command => ({ type: 'hide', panelId: panel.id }))];
      seedWorkspacePreference({ ...SPEC, presets, panelIds: panels.map(panel => panel.id) }, { commands }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
      const host = (restore: boolean) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <Host focusOutside={restore && focusOutside}>
          <PanelWorkspace {...PROPS} panels={panels} presets={presets} edges={restore ? ['left', 'top'] : ['top']} />
        </Host>
      </PlatformProvider></I18nProvider>;
      const view = render(host(false));
      await screen.findAllByRole('tab');
      const line = within(screen.getByRole('region', { name: 'Global Context' }));
      const trigger = line.getByRole('button', { name: `숨긴 패널 ${hiddenCount}` });
      trigger.focus();
      await userEvent.keyboard('{Enter}');
      const menu = await screen.findByRole('menu');
      expect(await within(menu).findAllByRole('menuitem')).toHaveLength(hiddenCount);
      await waitFor(() => expect(within(menu).getByRole('menuitem', { name: '선택기 다시 보기' })).toHaveFocus());
      return { line, menu, restoreEdge: () => view.rerender(host(true)) };
    };

    it('recovers focus on the remaining item and reopens its panel with the keyboard', async () => {
      const { line, menu, restoreEdge } = await openContextHiddenList();
      restoreEdge();
      expect(line.getByRole('button', { name: '숨긴 패널 1' })).toHaveAttribute('aria-expanded', 'true');
      expect(chip('selector')).not.toBeNull();
      const remaining = within(menu).getByRole('menuitem', { name: '추가 다시 보기' });
      await waitFor(() => expect(remaining).toHaveFocus());
      await userEvent.keyboard('{ArrowDown}{Home}');
      expect(remaining).toHaveFocus();
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(menu).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole('tab', { name: '추가' })).toHaveFocus());
    });

    it('preserves focus assigned outside as an item returns to its chip', async () => {
      const { restoreEdge } = await openContextHiddenList({ focusOutside: true });
      restoreEdge();
      await act(async () => { await vi.advanceTimersByTimeAsync(35); });
      expect(screen.getByRole('button', { name: 'Outside' })).toHaveFocus();
    });

    it('preserves focus on a surviving item', async () => {
      const { menu, restoreEdge } = await openContextHiddenList({ hiddenCount: 3 });
      const remaining = within(menu).getByRole('menuitem', { name: '상세 다시 보기' });
      await userEvent.keyboard('{End}');
      expect(remaining).toHaveFocus();
      restoreEdge();
      await act(async () => { await vi.advanceTimersByTimeAsync(35); });
      expect(remaining).toHaveFocus();
    });

    it('closes the empty menu and restores focus to the chip', async () => {
      const { line, menu, restoreEdge } = await openContextHiddenList({ hiddenCount: 1 });
      restoreEdge();
      await waitFor(() => expect(menu).not.toBeInTheDocument());
      expect(line.queryByRole('button', { name: /^숨긴 패널/ })).not.toBeInTheDocument();
      await waitFor(() => expect(chip('selector')).toHaveFocus());
    });

    describe('a step switch withdrawing the focused hidden panel (#4371)', () => {
      const extra = { id: 'extra', title: { ko: '추가', en: 'Extra' }, render: () => <div>extra</div> };
      const detail = { id: 'detail', title: { ko: '상세', en: 'Detail' }, render: () => <div>detail</div> };
      const label = PROPS.presets[0]!.label;
      const registerToolbar = () => () => {};

      function Host({ step, focusOutside, inContextLine }: { step: 'a' | 'b'; focusOutside: boolean; inContextLine: boolean }) {
        const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
        const [parameterTarget, setParameterTarget] = useState<HTMLDivElement | null>(null);
        const outside = useRef<HTMLButtonElement>(null);
        useLayoutEffect(() => { if (focusOutside) outside.current?.focus(); }, [focusOutside]);
        const line = inContextLine ? { status: null, parameterTarget, setParameterTarget, toolbarTarget, setToolbarTarget,
          line: { active: true, extension: null, notes: [], noticeStatus: null, summary: [], pending: '', issues: '', registerToolbar } } : null;
        const panels = step === 'a' ? [...PROPS.panels, extra, detail] : [...PROPS.panels, detail];
        const workspace = <PanelWorkspace {...PROPS} panels={panels}
          presets={[{ id: 'balanced', label, layout: step === 'a' ? group(['trend', 'extra', 'detail']) : group(['trend', 'detail']) }]}
          persistKey="away-focus" awayPanels={step === 'a' ? undefined : ['extra']} />;
        return <>
          <div role="region" aria-label="Global Context" ref={setToolbarTarget} />
          {line ? <WorkspaceQueryBarContext.Provider value={line}>{workspace}</WorkspaceQueryBarContext.Provider> : workspace}
          <button ref={outside}>Outside</button>
        </>;
      }

      /** Step A hides `hidden` (the first is `extra`); step B withdraws `extra` to `awayPanels` and focuses its first item before leaving. */
      const mountWithdrawn = async ({ hiddenCount = 2, focusOutside = false, inContextLine = true }: { hiddenCount?: number; focusOutside?: boolean; inContextLine?: boolean } = {}) => {
        const hidden = hiddenCount === 1 ? ['extra'] : ['extra', 'detail'];
        const presets = [{ id: 'balanced', label: PROPS.presets[0]!.label, layout: group(['trend', 'extra', 'detail']) }];
        seedWorkspacePreference({ ...SPEC, panelIds: [...SPEC.panelIds, 'extra', 'detail'], presets }, { commands: hidden.map((id): Command => ({ type: 'hide', panelId: id })) },
          { storage, key: 'away-focus', platform: { user: 'u1', menu: 'home' } });
        const host = (step: 'a' | 'b') => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Host step={step} focusOutside={step === 'b' && focusOutside} inContextLine={inContextLine} /></PlatformProvider></I18nProvider>;
        const view = render(host('a'));
        await screen.findAllByRole('tab');
        const trigger = screen.getByRole('button', { name: `숨긴 패널 ${hiddenCount}` });
        trigger.focus();
        await userEvent.keyboard('{Enter}');
        const menu = await screen.findByRole('menu');
        expect(await within(menu).findAllByRole('menuitem')).toHaveLength(hiddenCount);
        await waitFor(() => expect(within(menu).getByRole('menuitem', { name: '추가 다시 보기' })).toHaveFocus());
        return { trigger, menu, withdraw: () => view.rerender(host('b')), back: () => view.rerender(host('a')) };
      };

      it('moves focus to the first surviving item of the open menu and keeps it usable', async () => {
        const { trigger, menu, withdraw } = await mountWithdrawn();
        withdraw();
        const remaining = within(menu).getByRole('menuitem', { name: '상세 다시 보기' });
        await waitFor(() => expect(remaining).toHaveFocus());
        expect(trigger).toHaveAccessibleName('숨긴 패널 1');
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        await userEvent.keyboard('{ArrowDown}{Home}');
        expect(remaining).toHaveFocus();
        await userEvent.keyboard('{Enter}');
        await waitFor(() => expect(menu).not.toBeInTheDocument());
        await waitFor(() => expect(screen.getByRole('tab', { name: '상세' })).toHaveFocus());
      });

      it('closes the emptied menu and focuses the primary tab in the Context line', async () => {
        const { menu, withdraw } = await mountWithdrawn({ hiddenCount: 1 });
        withdraw();
        await waitFor(() => expect(menu).not.toBeInTheDocument());
        expect(screen.queryByRole('button', { name: /^숨긴 패널/ })).not.toBeInTheDocument();
        await waitFor(() => expect(screen.getByRole('tab', { name: '추세' })).toHaveFocus());
      });

      it('disables the emptied standalone trigger and focuses the primary tab', async () => {
        const { trigger, menu, withdraw } = await mountWithdrawn({ hiddenCount: 1, inContextLine: false });
        withdraw();
        await waitFor(() => expect(menu).not.toBeInTheDocument());
        expect(trigger).toBeDisabled();
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await waitFor(() => expect(screen.getByRole('tab', { name: '추세' })).toHaveFocus());
      });

      it('keeps focus on a surviving item', async () => {
        const { menu, withdraw } = await mountWithdrawn();
        const remaining = within(menu).getByRole('menuitem', { name: '상세 다시 보기' });
        await userEvent.keyboard('{End}');
        expect(remaining).toHaveFocus();
        withdraw();
        await act(async () => { await vi.advanceTimersByTimeAsync(35); });
        expect(remaining).toHaveFocus();
      });

      it('keeps focus the host assigned elsewhere', async () => {
        const { withdraw } = await mountWithdrawn({ focusOutside: true });
        withdraw();
        await act(async () => { await vi.advanceTimersByTimeAsync(35); });
        expect(screen.getByRole('button', { name: 'Outside' })).toHaveFocus();
      });

      it('brings the withdrawn panel back to the hidden list with its placement when the step returns', async () => {
        const { trigger, menu, withdraw, back } = await mountWithdrawn();
        withdraw();
        await waitFor(() => expect(within(menu).getByRole('menuitem', { name: '상세 다시 보기' })).toHaveFocus());
        back();
        await waitFor(() => expect(within(menu).getByRole('menuitem', { name: '추가 다시 보기' })).toBeInTheDocument());
        expect(trigger).toHaveAccessibleName('숨긴 패널 2');
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        expect(screen.queryByRole('tab', { name: '추가' })).toBeNull();
      });
    });
  });

  it.each([
    { edges: ['left'], collapse: undefined },
    { edges: ['top'], collapse: false },
  ] as const)('blocks hiding a kept float with edges=$edges and collapse=$collapse', async ({ edges, collapse }) => {
    const reason = '분석 선택에 필요합니다.';
    const panels = PROPS.panels.map(panel => panel.id === 'selector' ? { ...panel, collapse, keep: { reason: { ko: reason, en: 'Required for analysis selection.' } } } : panel);
    seedWorkspacePreference(SPEC, { commands: [{ type: 'show', panelId: 'selector' }] }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} panels={panels} edges={[...edges]} /></PlatformProvider></I18nProvider>);
    await screen.findAllByRole('tab');
    await floatSelector();
    const close = screen.getByRole('button', { name: /^(접기|숨기기)$/ });
    close.focus();
    await userEvent.keyboard('{Enter} ');
    expect(floating('selector')).not.toBeNull();
    expect(close).toHaveFocus();
    expect(close).toHaveAccessibleName('숨기기');
    expect(close).toHaveAttribute('aria-disabled', 'true');
    expect(close).toHaveAccessibleDescription(reason);
    expect(close).toHaveAttribute('title', reason);
    const pin = screen.getByRole('button', { name: '고정해서 펼치기' });
    pin.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(floating('selector')).toBeNull());
    expect(hiddenList()).toHaveTextContent('숨긴 패널 0');
    await waitFor(() => expect(screen.getByRole('tab', { name: '선택기' })).toHaveFocus());
  });

  it('focuses the primary tab on hide and lets the next group menu restore its own focus', async () => {
    const view = await floatRememberingLeft();
    await view.restyle([]);
    screen.getByRole('button', { name: /^(접기|숨기기)$/ }).focus();
    await userEvent.keyboard('{Enter}');
    await act(async () => { await vi.advanceTimersByTimeAsync(35); });
    expect.soft(screen.getByRole('tab', { name: '추세' })).toHaveFocus();
    const trigger = screen.getByRole('button', { name: '추세 동작' });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('menu');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('labels the float X as Hide when left is enabled but there is no remembered edge', async () => {
    await mountSaved(['left'], [{ type: 'show', panelId: 'selector' }]);
    await floatSelector();
    const close = screen.getByRole('button', { name: '숨기기' });
    expect(close).toHaveAttribute('title', '숨기기');
    close.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(floating('selector')).toBeNull());
    expect(chip('selector')).toBeNull();
    expect(hiddenList()).toHaveTextContent('숨긴 패널 1');
  });
});

describe('top edge row: mouse access to overflowing chips (#3697)', () => {
  const [PITCH, PADDING] = [36, 6];
  const items = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `p${index}`, title: `Panel ${index}`, summary: '' }));
  const bar = () => screen.getByRole('toolbar', { name: 'edge' });
  const chips = () => Array.from(bar().querySelectorAll<HTMLElement>('[data-workspace-edge-panel]'));
  const previous = () => screen.queryByRole('button', { name: '이전 접힌 패널 보기' });
  const next = () => screen.queryByRole('button', { name: '다음 접힌 패널 보기' });
  /** `previous()` or `next()` without the query by role, which was half the test when asked for every chip and key. It also finds a hidden button. */
  const buttonAt = (side: 'left' | 'right') => document.querySelector(`[data-workspace-edge-scroll="${side}"]`);
  /** Icon-only chips on a 36px pitch in a `width` px strip; `labelled` is what the labels would need. */
  const geometry = (width: number, { labelled = 9_999, smooth = false } = {}) => {
    let left = 0;
    /** Where a smooth scroll still under way will end; any later scroll of the strip replaces it. */
    let ahead: number | null = null;
    const isBar = (element: Element) => (element as HTMLElement).dataset.workspaceEdge !== undefined;
    const content = (element: Element) => element.querySelectorAll('[data-workspace-edge-panel]').length * PITCH - 4 + 2 * PADDING;
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) { return isBar(this) ? width : 0; });
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) { return isBar(this) ? Math.max(width, content(this)) : 0; });
    vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockImplementation(function (this: Element) { return isBar(this) ? left : 0; });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const strip = this.parentElement;
      if (this.dataset.workspaceEdgePanel !== undefined && strip && isBar(strip)) {
        return new DOMRect(PADDING + Array.from(strip.querySelectorAll('[data-workspace-edge-panel]')).indexOf(this) * PITCH - left, 0, 32, 32);
      }
      return new DOMRect(0, 0, this.hasAttribute('data-workspace-edge-measure') ? labelled : isBar(this) ? width : 0, 36);
    });
    const scrollBy = vi.fn(function (this: Element, options: ScrollToOptions) {
      const end = Math.max(0, Math.min(content(this) - width, left + options.left!));
      ahead = smooth && options.behavior === 'smooth' ? end : null;
      if (ahead !== null) return;
      left = end;
      fireEvent.scroll(this);
    });
    Object.defineProperty(Element.prototype, 'scrollBy', { configurable: true, value: scrollBy });
    return {
      scrollBy,
      /** Lets a smooth scroll that is still under way reach its end. */
      settle: () => {
        if (ahead === null) return;
        left = ahead;
        ahead = null;
        fireEvent.scroll(bar());
      },
      /** Whether the whole chip is inside the strip and clear of the 24px buttons now shown, where a mouse can press it. */
      shows: (index: number) => PADDING + index * PITCH >= left + (buttonAt('left') ? 24 : 0)
        && PADDING + index * PITCH + 32 <= left + width - (buttonAt('right') ? 24 : 0),
    };
  };
  const mount = (count: number, props: Partial<Parameters<typeof WorkspaceEdges>[0]> = {}) => {
    const onPeek = vi.fn();
    const element = (size: number) => <I18nProvider><WorkspaceEdges edge="top" items={items(size)} label="edge" peekId={null} onPeek={onPeek} onTooltipEscape={() => {}} {...props} /></I18nProvider>;
    const view = render(element(count));
    return { onPeek, resizeTo: (size: number) => { view.rerender(element(size)); } };
  };
  afterEach(() => {
    vi.restoreAllMocks();
    delete (Element.prototype as { scrollBy?: unknown }).scrollBy;
  });

  // The strip here jumps to each stop, as it does with reduced motion: nothing between two stops can be pressed.
  it.each([
    { count: 5, width: 96 },
    { count: 19, width: 300 },
    { count: 27, width: 760 },
  ])('brings every one of $count chips clear of the buttons at some stop of a $width px strip, both ways', ({ count, width }) => {
    const strip = geometry(width);
    const { onPeek } = mount(count);
    const all = Array.from({ length: count }, (_, index) => index);
    const walk = (button: () => HTMLElement | null) => {
      const seen = new Set(all.filter(strip.shows));
      for (let press = 0; button(); press += 1) {
        expect(press).toBeLessThan(count);
        fireEvent.click(button()!);
        for (const index of all.filter(strip.shows)) seen.add(index);
      }
      return all.filter(index => !seen.has(index));
    };
    expect(previous()).toBeNull();
    expect(strip.shows(count - 1)).toBe(false);
    expect(walk(next)).toEqual([]);
    expect(strip.shows(count - 1)).toBe(true);
    fireEvent.click(chips().at(-1)!);
    expect(onPeek).toHaveBeenCalledWith(`p${count - 1}`, chips().at(-1));
    expect(walk(previous)).toEqual([]);
    expect(strip.shows(0)).toBe(true);
    expect(next()).not.toBeNull();
  });

  it('keeps one Tab stop, focus and the roving keys on the chips', async () => {
    geometry(300);
    mount(19);
    fireEvent.click(next()!);
    expect([previous(), next()].map(button => button!.tabIndex)).toEqual([-1, -1]);
    expect(buttonAt('left')).toBe(previous());
    expect(buttonAt('right')).toBe(next());
    expect(Array.from(document.querySelectorAll('button')).filter(button => button.tabIndex === 0)).toEqual([chips()[0]]);
    await userEvent.tab();
    expect(chips()[0]).toHaveFocus();
    // A press leaves focus where it is: the button goes away at the end of the row and would take focus with it.
    await userEvent.click(next()!);
    expect(chips()[0]).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(chips()[18]).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(chips()[0]).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(chips()[18]).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(chips()[0]).toHaveFocus();
    await userEvent.tab();
    expect(document.body).toHaveFocus();
  });

  it('leaves a row that fits as it was and follows chips that come and go', () => {
    geometry(300);
    const { resizeTo } = mount(8);
    const row = bar().parentElement!;
    const fitting = row.outerHTML;
    expect(bar().querySelectorAll('button')).toHaveLength(8);
    expect(Array.from(bar().children).slice(1)).toEqual(chips());
    expect(fitting).not.toMatch(/scroll-m|sticky/);
    resizeTo(9);
    expect(next()).not.toBeNull();
    expect(chips()).toHaveLength(9);
    // The same row element, so an overflow that comes and goes remounts no chip.
    expect(bar().parentElement).toBe(row);
    resizeTo(8);
    expect(bar().parentElement).toBe(row);
    expect(row.outerHTML).toBe(fitting);
  });

  it('takes no part in the choice between labels and icons', () => {
    geometry(300, { labelled: 300 });
    mount(19);
    // The labels need exactly the strip: they stay, with the buttons there or not.
    expect(next()).not.toBeNull();
    expect(chips()[0]).toHaveTextContent('Panel 0');
    expect(bar().querySelector('[data-workspace-edge-measure]')!.children).toHaveLength(19);
    // The buttons lie over the ends of the strip, outside its scrolled content and its toolbar role.
    fireEvent.click(next()!);
    expect(bar().querySelector('[data-workspace-edge-scroll]')).toBeNull();
    expect([previous(), next()].map(button => button!.closest('[data-workspace-edge-row]'))).toEqual([bar().parentElement, bar().parentElement]);
  });

  // The browser leaves a chip that is inside the strip where it is, also when a button lies over it.
  it.each([
    { count: 5, width: 96, key: 'ArrowRight' },
    { count: 5, width: 96, key: 'ArrowLeft' },
    { count: 27, width: 760, key: 'ArrowRight' },
    { count: 27, width: 760, key: 'ArrowLeft' },
  ])('keeps the chip reached with $key clear of the buttons, all round $count chips in $width px', async ({ count, width, key }) => {
    const strip = geometry(width);
    mount(count);
    await userEvent.tab();
    const reached = new Set<number>();
    const covered: number[] = [];
    for (let press = 0; press < count; press += 1) {
      fireEvent.keyDown(document.activeElement!, { key });
      const index = chips().findIndex(button => button === document.activeElement);
      reached.add(index);
      if (!strip.shows(index)) covered.push(index);
    }
    expect(reached.size).toBe(count);
    expect(covered).toEqual([]);
  });

  it('brings a focused chip out from under a button on a key that moves no focus', async () => {
    const strip = geometry(760);
    mount(27);
    act(() => { chips()[0]!.focus(); });
    for (let press = 0; press < 6; press += 1) fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    fireEvent.click(next()!);
    expect(chips()[6]).toHaveFocus();
    // The chip is inside the strip, under a button the user sees.
    expect(previous()).not.toBeNull();
    expect(strip.shows(6)).toBe(false);
    fireEvent.keyDown(chips()[6]!, { key: 'Escape' });
    expect(chips()[6]).toHaveFocus();
    expect(strip.shows(6)).toBe(true);
    fireEvent.keyDown(chips()[6]!, { key: 'Home' });
    fireEvent.click(next()!);
    expect(strip.shows(0)).toBe(false);
    fireEvent.keyDown(chips()[0]!, { key: 'Home' });
    expect(strip.shows(0)).toBe(true);
  });

  it('lets the keyboard take over from a scroll that is still under way', () => {
    const strip = geometry(760, { smooth: true });
    mount(27);
    act(() => { chips()[4]!.focus(); });
    fireEvent.click(next()!);
    fireEvent.keyDown(chips()[4]!, { key: 'ArrowRight' });
    act(() => { strip.settle(); });
    expect(chips()[5]).toHaveFocus();
    expect(strip.shows(5)).toBe(true);
  });

  it('names the buttons in English and shows the name on hover', async () => {
    storage.setItem('platform:lang', 'en');
    geometry(300);
    mount(19);
    const button = screen.getByRole('button', { name: 'Show next collapsed panels' });
    await userEvent.hover(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Show next collapsed panels');
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'Show previous collapsed panels' })).toBeInTheDocument();
  });

  it.each(['its own row', 'a drill path row'] as const)('keeps an open peek and the focused chip when a button is pressed in %s', async place => {
    geometry(96);
    const ids = Array.from({ length: 5 }, (_, index) => `c${index}`);
    const props: PanelWorkspaceProps = { ...PROPS, panels: [PROPS.panels[0]!, ...ids.map(id => ({ id, title: { ko: id, en: id }, render: () => <p>{id} body</p> }))] };
    seedWorkspacePreference({ ...SPEC, panelIds: props.panels.map(panel => panel.id) },
      { commands: ids.map(panelId => ({ type: 'collapse', panelId, edge: 'top' })) }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
    const workspace = <PanelWorkspace {...props} />;
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={place === 'its own row' ? registry : drillRegistry}>
      {place === 'its own row' ? workspace : <DrillLayout>{workspace}</DrillLayout>}
    </PlatformProvider></I18nProvider>);
    await screen.findAllByRole('tab');
    await waitFor(() => expect(chip('c0')).not.toBeNull());
    expect(chip('c0')!.closest('[data-workspace-edge-slot]') !== null).toBe(place === 'a drill path row');
    await userEvent.click(chip('c0')!);
    await waitFor(() => expect(floating('c0')).not.toBeNull());
    await userEvent.keyboard('{ArrowRight}');
    expect(chip('c1')).toHaveFocus();
    await userEvent.click(next()!);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(floating('c0')).not.toBeNull();
    expect(chip('c1')).toHaveFocus();
    // Any other press outside still closes it.
    await userEvent.click(document.body);
    await waitFor(() => expect(floating('c0')).toBeNull());
  });

  it('keeps a peek opened from the left rail when a button of the top row is pressed', async () => {
    geometry(96);
    const ids = Array.from({ length: 6 }, (_, index) => `c${index}`);
    const panels = [PROPS.panels[0]!, ...ids.map(id => ({ id, title: { ko: id, en: id }, render: () => <p>{id} body</p> }))];
    seedWorkspacePreference({ ...SPEC, panelIds: panels.map(panel => panel.id) },
      { commands: ids.map((panelId, index) => ({ type: 'collapse', panelId, edge: index === 0 ? 'left' : 'top' })) }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} panels={panels} /></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(chip('c0')).not.toBeNull());
    await userEvent.click(chip('c0')!);
    await waitFor(() => expect(floating('c0')).not.toBeNull());
    await userEvent.click(next()!);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(floating('c0')).not.toBeNull();
  });

  it('closes an open peek when a button of another workspace is pressed', async () => {
    geometry(96);
    const ids = Array.from({ length: 5 }, (_, index) => `c${index}`);
    const panels = [PROPS.panels[0]!, ...ids.map(id => ({ id, title: { ko: id, en: id }, render: () => <p>{id} body</p> }))];
    for (const key of ['edges', 'other']) {
      seedWorkspacePreference({ ...SPEC, panelIds: panels.map(panel => panel.id) },
        { commands: ids.map(panelId => ({ type: 'collapse', panelId, edge: 'top' })) }, { storage, key, platform: { user: 'u1', menu: 'home' } });
    }
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
      <PanelWorkspace {...PROPS} panels={panels} />
      <div data-testid="other"><PanelWorkspace {...PROPS} panels={panels} persistKey="other" /></div>
    </PlatformProvider></I18nProvider>);
    await waitFor(() => expect(document.querySelectorAll('[data-workspace-edge-panel="c0"]')).toHaveLength(2));
    await userEvent.click(chip('c0')!);
    await waitFor(() => expect(floating('c0')).not.toBeNull());
    await userEvent.click(within(screen.getByTestId('other')).getByRole('button', { name: '다음 접힌 패널 보기' }));
    await waitFor(() => expect(floating('c0')).toBeNull());
  });

  it('adds nothing to the left rail', () => {
    geometry(30);
    mount(19, { edge: 'left' });
    expect(bar().querySelectorAll('button')).toHaveLength(19);
  });
});

describe('all four edges take a collapsed panel (#4934)', () => {
  const SIDES = [
    { edge: 'left', item: '왼쪽으로 접기', en: 'Collapse to left', label: '왼쪽 접힌 패널', enLabel: 'Left collapsed panels', rail: true },
    { edge: 'top', item: '위로 접기', en: 'Collapse to top', label: '위쪽 접힌 패널', enLabel: 'Top collapsed panels', rail: false },
    { edge: 'right', item: '오른쪽으로 접기', en: 'Collapse to right', label: '오른쪽 접힌 패널', enLabel: 'Right collapsed panels', rail: true },
    { edge: 'bottom', item: '아래로 접기', en: 'Collapse to bottom', label: '아래쪽 접힌 패널', enLabel: 'Bottom collapsed panels', rail: false },
  ] as const;
  const ALL = SIDES.map(side => side.edge);
  const collapseTo = (edge: Edge, panelId = 'selector'): Command => ({ type: 'collapse', panelId, edge });
  const shown: Command = { type: 'show', panelId: 'selector' };
  const saved = () => JSON.parse(storage.getItem(workspaceStorageKeys('u1', 'home', 'edges').current)!) as WorkspaceState;
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
  const openMenu = async (name = '선택기 동작') => {
    await userEvent.click(document.querySelector<HTMLElement>('[role="tab"][data-tab-panel-id="selector"]')!);
    await userEvent.click(screen.getByRole('button', { name }));
    return screen.findByRole('menu');
  };
  const openPeek = async () => {
    await userEvent.click(chip('selector')!);
    await waitFor(() => expect(floating('selector')).not.toBeNull());
    return floating('selector') as HTMLElement;
  };
  const bottomRow = () => document.querySelector<HTMLElement>('[data-workspace-edge-row="bottom"]');
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(SIDES)('$edge: the menu item collapses to its own edge, keeps the edge and focuses the chip', async ({ edge, item, label, rail }) => {
    await mountSaved([edge], [shown]);
    const menu = await openMenu();
    expect(within(menu).getAllByRole('menuitem').map(node => node.textContent).filter(text => text?.endsWith('접기'))).toEqual([item]);
    await userEvent.click(within(menu).getByRole('menuitem', { name: item }));
    await waitFor(() => expect(chipOn(edge, 'selector')).not.toBeNull());
    expect(document.querySelectorAll('[data-workspace-edge]')).toHaveLength(1);
    const bar = screen.getByRole('toolbar', { name: label });
    expect(bar).toHaveAttribute('aria-orientation', rail ? 'vertical' : 'horizontal');
    expect(bar.closest('[data-panel-workspace]')).not.toBeNull();
    await waitFor(() => expect(chip('selector')).toHaveFocus());
    expect(chip('selector')).toHaveAccessibleName('선택기');
    await settle();
    expect(saved().panels?.selector).toMatchObject({ edge, place: { at: 'edge' } });
    expect(hiddenList()).toHaveTextContent('숨긴 패널 0');
  });

  it('lists the enabled edges in one order, and none for the primary panel or collapse=false', async () => {
    const panels = [...PROPS.panels, { id: 'fixed', title: { ko: '고정', en: 'Fixed' }, collapse: false as const, render: () => <div>fixed</div> }];
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} panels={panels}
      presets={[{ ...PROPS.presets[0]!, layout: { type: 'branch', dir: 'row', sizes: [40, 30, 30], children: [group(['trend']), group(['selector']), group(['fixed'])] } }]}
      edges={['bottom', 'right', 'top', 'left']} /></PlatformProvider></I18nProvider>);
    await screen.findAllByRole('tab');
    const collapses = async (title: string) => {
      await userEvent.click(screen.getByRole('button', { name: `${title} 동작` }));
      const texts = within(await screen.findByRole('menu')).getAllByRole('menuitem').map(node => node.textContent).filter(text => text?.endsWith('접기'));
      await userEvent.keyboard('{Escape}');
      return texts;
    };
    expect(await collapses('선택기')).toEqual(SIDES.map(side => side.item));
    expect(await collapses('추세')).toEqual([]);
    expect(await collapses('고정')).toEqual([]);
  });

  it.each(SIDES)('$edge: names the item and the toolbar in English', async ({ edge, en, enLabel }) => {
    storage.setItem('platform:lang', 'en');
    await mountSaved([edge], [shown]);
    await userEvent.click(within(await openMenu('Selector actions')).getByRole('menuitem', { name: en }));
    expect(await screen.findByRole('toolbar', { name: enLabel })).toBeInTheDocument();
  });

  it.each(SIDES)('$edge: a disabled edge lists the panel, keeps the saved edge and brings the chip back', async ({ edge }) => {
    const view = await mountSaved(ALL.filter(other => other !== edge), [collapseTo(edge)]);
    expect(chip('selector')).toBeNull();
    expect(hiddenList()).toHaveTextContent('숨긴 패널 1');
    await hiddenItems();
    expect(saved().panels?.selector?.edge).toBe(edge);
    await view.restyle([...ALL]);
    await waitFor(() => expect(chipOn(edge, 'selector')).not.toBeNull());
    expect(hiddenList()).toHaveTextContent('숨긴 패널 0');
  });

  it.each(SIDES)('$edge: a peek ends for good with its edge, and focus goes to the hidden list', async ({ edge }) => {
    const view = await mountSaved([edge], [collapseTo(edge)]);
    await openPeek();
    await view.restyle([]);
    await waitFor(() => expect(floating('selector')).toBeNull());
    await waitFor(() => expect(hiddenList()).toHaveFocus());
    await view.restyle([edge]);
    await settle();
    expect(chipOn(edge, 'selector')).not.toBeNull();
    expect(floating('selector')).toBeNull();
  });

  it.each(SIDES)('$edge: strips are off below 692px', async ({ edge }) => {
    await mountSaved([edge], [collapseTo(edge)]);
    expect(chipOn(edge, 'selector')).not.toBeNull();
    observer.resize(691, 600); await settle();
    expect(chip('selector')).toBeNull();
    expect(bottomRow()).toBeNull();
    expect(hiddenList()).toHaveTextContent('숨긴 패널 1');
  });

  it.each(SIDES)('$edge: Escape closes the peek and returns focus to the chip', async ({ edge }) => {
    await mountSaved([edge], [collapseTo(edge)]);
    await openPeek();
    screen.getByRole('button', { name: '고정해서 펼치기' }).focus();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(floating('selector')).toBeNull());
    await waitFor(() => expect(chip('selector')).toHaveFocus());
  });

  it.each(SIDES.flatMap(({ edge }) => [
    { edge, edges: ALL, lands: edge },
    { edge, edges: ALL.filter(other => other !== edge), lands: edge === 'top' ? null : 'top' as const },
    { edge, edges: ALL.filter(other => other !== edge && other !== 'top'), lands: null },
  ]))('a float that remembers $edge closes to $lands with edges=$edges', async ({ edge, edges, lands }) => {
    const view = await mountSaved([...ALL], [collapseTo(edge)]);
    await openPeek();
    await userEvent.click(screen.getByRole('button', { name: '고정해서 펼치기' }));
    await waitFor(() => expect(floating('selector')).toBeNull());
    await floatSelector();
    await view.restyle([...edges]);
    await userEvent.click(screen.getByRole('button', { name: lands ? '접기' : '숨기기' }));
    await waitFor(() => expect(floating('selector')).toBeNull());
    if (lands) expect(chipOn(lands, 'selector')).not.toBeNull();
    else expect(chip('selector')).toBeNull();
    expect(hiddenList()).toHaveTextContent(`숨긴 패널 ${lands ? 0 : 1}`);
  });

  it.each(SIDES)('$edge: one Tab stop, arrow keys along the strip only', async ({ edge, rail }) => {
    const items = ['a', 'b', 'c'].map(id => ({ id, title: id, summary: '' }));
    render(<I18nProvider><WorkspaceEdges edge={edge} items={items} label="edge" peekId={null} onPeek={() => {}} onTooltipEscape={() => {}} /></I18nProvider>);
    await userEvent.tab();
    expect(chip('a')).toHaveFocus();
    await userEvent.keyboard(rail ? '{ArrowRight}' : '{ArrowDown}');
    expect(chip('a')).toHaveFocus();
    await userEvent.keyboard(rail ? '{ArrowDown}' : '{ArrowRight}');
    expect(chip('b')).toHaveFocus();
    await userEvent.keyboard(rail ? '{ArrowUp}{ArrowUp}' : '{ArrowLeft}{ArrowLeft}');
    expect(chip('c')).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(chip('a')).toHaveFocus();
    await userEvent.tab();
    expect(document.body).toHaveFocus();
  });

  it('puts the right rail in the last grid column and the bottom row after the frame', async () => {
    const view = await mountSaved(['right', 'bottom'], [collapseTo('right')]);
    const grid = document.querySelector('[data-workspace-frame]')!.firstElementChild as HTMLElement;
    const rail = document.querySelector<HTMLElement>('[data-workspace-edge="right"]')!;
    expect(rail.parentElement).toBe(grid);
    expect(rail).toHaveClass('col-start-3', 'border-l');
    expect(rail.style.getPropertyValue('--workspace-rail-width')).toBe('36px');
    expect(grid.style.getPropertyValue('--workspace-free-end')).toBe('36px');
    expect(grid.style.getPropertyValue('--workspace-free-start')).toBe('0px');
    view.unmount();
    await mountSaved(['bottom'], [collapseTo('bottom')]);
    expect(bottomRow()!.previousElementSibling).toHaveAttribute('data-workspace-frame');
    expect(bottomRow()).toHaveClass('bg-surface-canvas');
  });

  it('keeps bottom chips in the workspace while top chips go to the drill path row', async () => {
    seedWorkspacePreference({ ...SPEC, panelIds: ['trend', 'selector', 'extra'] }, { commands: [collapseTo('top'), collapseTo('bottom', 'extra')] }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={drillRegistry}><DrillLayout>
      <PanelWorkspace {...PROPS} edges={['top', 'bottom']} panels={[...PROPS.panels, { id: 'extra', title: { ko: '추가', en: 'Extra' }, render: () => <div>extra</div> }]} />
    </DrillLayout></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(chipOn('top', 'selector')).not.toBeNull());
    expect(chip('selector')!.closest('[data-panel-workspace]')).toBeNull();
    expect(chipOn('bottom', 'extra')!.closest('[data-panel-workspace]')).not.toBeNull();
  });

  it('anchors a right peek to the right end and a bottom peek to the chip, above the row', async () => {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-dock-layout')) return new DOMRect(100, 0, 1100, 500);
      if (this.dataset.workspaceEdgePanel) return new DOMRect(340, 510, 32, 32);
      return rect.call(this);
    });
    const first = await mountSaved(['right'], [collapseTo('right')]);
    const right = await openPeek();
    expect(right.style.getPropertyValue('--dock-group-left')).toBe('max(0px, calc(100% - 560px))');
    expect(right.style.getPropertyValue('--dock-group-top')).toBe('min(100%, 48px)');
    expect(right).not.toHaveAttribute('data-dock-float-anchor');
    first.unmount();
    await mountSaved(['bottom'], [collapseTo('bottom')]);
    const bottom = await openPeek();
    expect(bottom.style.getPropertyValue('--dock-group-left')).toBe('clamp(0px, 240px, calc(100% - 560px))');
    expect(bottom).toHaveAttribute('data-dock-float-anchor', 'bottom');
    // Fit: the dock ends above the row, so the peek stands on its end.
    expect(bottom.style.getPropertyValue('--dock-group-bottom')).toBe('0px');
  });

  describe('room for the bottom row in Stack', () => {
    const ROW = 36;
    const TOOLBAR = 40;
    const rowsBox = () => Number.parseFloat(document.querySelector<HTMLElement>('[data-dock-rows]')!.style.getPropertyValue('--dock-rows-box'));
    const heights = () => [...document.querySelectorAll('[data-dock-row-separator]')].map(sash => Number(sash.getAttribute('aria-valuenow')));
    beforeEach(() => {
      vi.stubGlobal('innerHeight', 800);
      const rect = HTMLElement.prototype.getBoundingClientRect;
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.matches('[data-workspace-toolbar], [data-workspace-actions]')) return new DOMRect(0, 0, 1200, TOOLBAR);
        return this.dataset.workspaceEdgeRow === 'bottom' ? new DOMRect(0, 764, 1200, ROW) : rect.call(this);
      });
    });
    const panels = [...PROPS.panels, { id: 'extra', title: { ko: '추가', en: 'Extra' }, render: () => <div>extra</div> }];
    const layout: PanelWorkspaceLayout = { type: 'branch', dir: 'column', sizes: [50, 50], children: [group(['trend']), group(['extra'])] };
    const spec = { ...SPEC, panelIds: panels.map(panel => panel.id), presets: [{ ...PROPS.presets[0]!, layout }], initialMode: 'stack' as const };
    const mountStack = async (seed: { edge: Edge; rows?: number[] }, props: Partial<PanelWorkspaceProps> = {}) => {
      seedWorkspacePreference(spec, { commands: [collapseTo(seed.edge)], rows: seed.rows }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
      const element = (edges: Edge[]) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} panels={panels} presets={spec.presets} initialMode="stack" edges={edges} {...props} /></PlatformProvider></I18nProvider>;
      const view = render(element([...ALL]));
      await waitFor(() => expect(heights().length).toBeGreaterThan(0));
      return { restyle: (edges: Edge[]) => act(async () => { view.rerender(element(edges)); }) };
    };

    it('draws a row under a drawing limit at the same height with and without a bottom chip', async () => {
      const view = await mountStack({ edge: 'bottom', rows: [2000, 300] });
      const sash = () => document.querySelector('[data-dock-row-separator="1"]');
      // The chips have been measured: a resize stops above them.
      await waitFor(() => expect(sash()).toHaveAttribute('aria-valuemax', String(800 - ROW)));
      expect(heights()).toEqual([800, 300]);
      await settle();
      expect(storedPx()).toEqual([2000, 300]);
      await view.restyle(['left']);
      await waitFor(() => expect(sash()).toHaveAttribute('aria-valuemax', '800'));
      expect(heights()).toEqual([800, 300]);
      await settle();
      expect(storedPx()).toEqual([2000, 300]);
    });

    it('stores the drawn heights as the weights of a first switch from Stack to Fit', async () => {
      await mountStack({ edge: 'bottom', rows: [2000, 300] });
      await waitFor(() => expect(document.querySelector('[data-dock-row-separator="1"]')).toHaveAttribute('aria-valuemax', String(800 - ROW)));
      const drawn = heights();
      await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
      await userEvent.click(await screen.findByRole('menuitemradio', { name: '화면 맞춤' }));
      await settle();
      const { layout: kept } = saved();
      expect(kept.mode === 'fit' && kept.root.type === 'branch' ? kept.root.sizes : null).toEqual(drawn);
    });

    it('gives a maximized panel the visible area less the toolbar and the chip row', async () => {
      const view = await mountStack({ edge: 'bottom', rows: [500, 500] });
      await userEvent.click(screen.getByRole('button', { name: '추세 최대화' }));
      await waitFor(() => expect(rowsBox()).toBe(800 - TOOLBAR - ROW));
      await view.restyle(['left']);
      await waitFor(() => expect(rowsBox()).toBe(800 - TOOLBAR));
    });

    const storedPx = () => { const { layout: kept } = saved(); return kept.mode === 'stack' ? kept.rows.map(row => row.px) : null; };
    /** Rows that were within the area when they opened, so no limit holds them, in a window that got lower since. */
    const mountTall = async () => {
      vi.stubGlobal('innerHeight', 1000);
      const view = await mountStack({ edge: 'bottom', rows: [900, 300] });
      await waitFor(() => expect(heights()).toEqual([900, 300]));
      vi.stubGlobal('innerHeight', 800);
      await act(async () => { window.dispatchEvent(new Event('resize')); });
      await settle();
      return view;
    };
    const drag = (type: string, target: EventTarget, clientY: number) => act(() => {
      target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientY }), { pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    });

    it.each([
      { by: 'an arrow key', resize: (sash: Element) => { fireEvent.keyDown(sash, { key: 'ArrowUp' }); } },
      { by: 'a pointer drag', resize: (sash: Element) => { drag('pointerdown', sash, 400); drag('pointermove', document, 376); drag('pointerup', document, 376); } },
    ])('draws a fixed row that reaches under the chips at the height $by stores', async ({ resize }) => {
      await mountTall();
      expect(heights()).toEqual([900, 300]);
      resize(document.querySelector('[data-dock-row-separator="0"]')!);
      await settle();
      expect(storedPx()).toEqual([876, 300]);
      expect(heights()).toEqual([876, 300]);
    });

    it('changes no fixed row and no stored value when the last chip goes and comes back', async () => {
      const view = await mountTall();
      const before = saved();
      await view.restyle(['left']);
      await settle();
      expect(bottomRow()).toBeNull();
      expect(heights()).toEqual([900, 300]);
      await view.restyle(['bottom']);
      await settle();
      expect(bottomRow()).not.toBeNull();
      expect(heights()).toEqual([900, 300]);
      expect(saved()).toEqual(before);
    });

    it('sticks the chip row to the visible area in Stack only', async () => {
      await mountStack({ edge: 'bottom', rows: [500, 500] });
      const row = bottomRow()!;
      expect(row).toHaveAttribute('data-workspace-sticky-row');
      expect(row).toHaveClass('sticky', 'bottom-0', 'bg-surface-canvas');
      await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
      await userEvent.click(await screen.findByRole('menuitemradio', { name: '화면 맞춤' }));
      await waitFor(() => expect(row).not.toHaveAttribute('data-workspace-sticky-row'));
      expect(bottomRow()).toBe(row);
      expect(row).not.toHaveClass('sticky');
      expect((await openPeek()).style.getPropertyValue('--dock-group-bottom')).toBe('0px');
    });

    it('keeps the chip row plain in the compact projection of a stacked workspace', async () => {
      await mountStack({ edge: 'bottom', rows: [500, 500] });
      observer.resize(800, 600); await settle();
      expect(bottomRow()).not.toBeNull();
      expect(bottomRow()).not.toHaveAttribute('data-workspace-sticky-row');
      expect(bottomRow()).not.toHaveClass('sticky');
    });

    it.each(['left', 'top', 'right'] as const)('takes no room for chips on the %s', async edge => {
      await mountStack({ edge, rows: [2000, 300] });
      expect(chipOn(edge, 'selector')).not.toBeNull();
      await waitFor(() => expect(heights()).toEqual([800, 300]));
    });

    it('gives a one-row workspace the page less the chip row', async () => {
      const one = { presets: PROPS.presets, panels: PROPS.panels };
      seedWorkspacePreference({ ...SPEC, initialMode: 'stack' }, { commands: [shown] }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
      render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} {...one} initialMode="stack" edges={['bottom']} /></PlatformProvider></I18nProvider>);
      await waitFor(() => expect(rowsBox()).toBe(800 - TOOLBAR));
      await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: '아래로 접기' }));
      await waitFor(() => expect(rowsBox()).toBe(800 - TOOLBAR - ROW));
    });

    it('shares what the chip row leaves between an automatic pair, and an edit keeps the other row as it was drawn', async () => {
      const pair = PROPS.panels.concat({ id: 'extra', title: { ko: '추가', en: 'Extra' }, placement: 'below', render: () => <div>extra</div> });
      const half = (room: number) => { const total = 800 - TOOLBAR - room - DOCK_GAP; return [total / 2, total / 2]; };
      render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} panels={pair} initialMode="stack" edges={['bottom']} /></PlatformProvider></I18nProvider>);
      await waitFor(() => expect(heights()).toEqual(half(0)));
      await userEvent.click(document.querySelector<HTMLElement>('[role="tab"][data-tab-panel-id="selector"]')!);
      await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: '아래로 접기' }));
      await waitFor(() => expect(heights()).toEqual(half(ROW)));
      await settle();
      expect(storedPx()).toEqual([undefined, undefined]);
      const [, companion] = heights();
      fireEvent.keyDown(document.querySelector('[data-dock-row-separator="0"]')!, { key: 'Home' });
      await waitFor(() => expect(heights()).toEqual([200, companion]));
      await settle();
      expect(storedPx()).toEqual([200, companion]);
    });

    it('holds the bottom peek and the drop band above the row', async () => {
      await mountStack({ edge: 'bottom', rows: [500, 500] });
      expect((await openPeek()).style.getPropertyValue('--dock-group-bottom')).toBe(`${ROW}px`);
      await userEvent.keyboard('{Escape}');
      fireEvent.dragStart(document.querySelector('[data-tab-panel-id="extra"]')!);
      expect(document.querySelector<HTMLElement>('[data-dock-drop-below]')!.style.getPropertyValue('--dock-drop-bottom')).toBe(`${ROW}px`);
    });
  });

  describe('a workspace that declares no edges', () => {
    const mountDefault = async (props: Partial<PanelWorkspaceProps>, commands: Command[]) => {
      storage = memoryStorage();
      vi.stubGlobal('localStorage', storage);
      seedWorkspacePreference(SPEC, { commands }, { storage, key: 'edges', platform: { user: 'u1', menu: 'home' } });
      const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} {...props} /></PlatformProvider></I18nProvider>);
      await screen.findAllByRole('tab');
      return view;
    };
    // React numbers its ids over the whole page.
    const drawn = (view: { container: HTMLElement }) => view.container.innerHTML.replace(/_r_[0-9a-z]+_/g, 'id');

    it('draws and saves what left and top draw and save', async () => {
      const run = async (props: Partial<PanelWorkspaceProps>) => {
        const view = await mountDefault(props, [shown]);
        const menu = await openMenu();
        const items = within(menu).getAllByRole('menuitem').map(node => node.textContent);
        await userEvent.click(within(menu).getByRole('menuitem', { name: '왼쪽으로 접기' }));
        await waitFor(() => expect(chip('selector')).toHaveFocus());
        await settle();
        const result = { items, dom: drawn(view), value: saved() };
        view.unmount();
        return result;
      };
      const omitted = await run({});
      expect(omitted).toEqual(await run({ edges: ['left', 'top'] }));
      expect(omitted.items).not.toContain('오른쪽으로 접기');
      expect(omitted.dom).toContain('grid-cols-[var(--workspace-free-start)_minmax(0,1fr)] ');
      expect(omitted.dom).not.toMatch(/workspace-free-end|data-workspace-sticky-row/);
    });

    it.each(['right', 'bottom'] as const)('lists a panel saved on the %s and writes the edge back unchanged', async edge => {
      await mountDefault({}, [collapseTo(edge)]);
      const before = saved().panels?.selector;
      expect(before).toMatchObject({ edge, place: { at: 'edge' } });
      expect(chip('selector')).toBeNull();
      expect(hiddenList()).toHaveTextContent('숨긴 패널 1');
      const writes = vi.spyOn(storage, 'setItem');
      await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
      await userEvent.click(await screen.findByRole('menuitemradio', { name: '아래로 쌓기' }));
      await settle();
      expect(writes).toHaveBeenCalled();
      expect(saved().layout.mode).toBe('stack');
      expect(saved().panels?.selector).toMatchObject({ edge, place: { at: 'edge' } });
    });
  });
});
