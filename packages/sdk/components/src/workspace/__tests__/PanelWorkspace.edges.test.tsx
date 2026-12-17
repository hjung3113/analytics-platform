import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { WorkspaceQueryBarContext } from '../../archetypes/WorkspaceQueryBar';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';
import type { Command } from '../state/types';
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
const chipOn = (edge: 'left' | 'top', id: string) => document.querySelector(`[data-workspace-edge="${edge}"] [data-workspace-edge-panel="${id}"]`);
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
