import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { createContext, useContext, useLayoutEffect, useState } from 'react';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { House } from 'lucide-react';
import type { DockLayoutBase } from '../../dock/DockLayout';
import type { DockEdit } from '../../dock/dockTypes';
import { groupsOnScreen, installResizeObserver } from '../../dock/__tests__/harness';
import { useWorkspaceCommands, WorkspaceCommandsHost } from '../../dock/WorkspaceCommandsHost';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';
import { seedWorkspacePreference } from './workspacePreferenceSeed';

const connection = vi.hoisted(() => ({
  updateAtActivation: undefined as (() => void) | undefined,
  props: undefined as Parameters<typeof DockLayoutBase>[0] | undefined,
  layoutEdits: [] as DockEdit[],
}));

vi.mock('@ap/kernel', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/kernel')>();
  return { ...actual, usePlatformOptional: () => {
    const value = actual.usePlatformOptional();
    const replacement = useContext(Identity);
    if (value && replacement === 'Scope') return { ...value, scope: { ...value.scope, scopeId: 'OTHER' } };
    if (value && replacement === 'session') return { ...value, session: nextSession };
    return value;
  } };
});

vi.mock('../../dock/DockLayout', async importOriginal => {
  const actual = await importOriginal<typeof import('../../dock/DockLayout')>();
  return { ...actual, DockLayoutBase: (props: Parameters<typeof DockLayoutBase>[0]) => {
    useLayoutEffect(() => { connection.props = props; });
    return <actual.DockLayoutBase {...props} onEdit={edit => {
      props.onEdit(edit);
      if (edit.kind === 'activate') {
        if (edit.user) connection.updateAtActivation?.();
      } else {
        connection.layoutEdits.push(edit);
      }
    }} />;
  } };
});

const observer = installResizeObserver();
afterAll(() => observer.restore());
afterEach(() => {
  cleanup();
  connection.updateAtActivation = undefined;
  connection.props = undefined;
  connection.layoutEdits.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Identity = createContext<'Scope' | 'session' | 'panel set' | undefined>(undefined);
const session = testSession(['platform:view']);
const nextSession = { ...session };
const adapter = testAdapter({ session: () => session });
const home = { ko: 'Home', en: 'Home' };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('home'), label: home, icon: House, space: spaceId('mars') }],
  menus: [testMenu({ group: groupId('home') })],
});
const panels: PanelWorkspaceProps['panels'] = ['Source', 'Target', 'Hidden'].map(title =>
  ({ id: title.toLowerCase(), primary: title === 'Source', title: { ko: title, en: title }, render: () => <div>{title}</div> }));
const presets: PanelWorkspaceProps['presets'] = [{
  id: 'pair', label: { ko: 'Pair', en: 'Pair' }, layout: { type: 'branch', dir: 'row', sizes: [1, 1], children: [
    { type: 'group', panels: ['source'] }, { type: 'group', panels: ['target'] },
  ] },
}];

function pointer(type: string, x: number, y: number) {
  return Object.assign(new MouseEvent(type, {
    button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true,
  }), { pointerId: 1, pointerType: 'mouse', isPrimary: true });
}

async function paintLanding() {
  await act(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
}

async function mount({ withHidden = false, withOtherMode = false } = {}) {
  const storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  if (withHidden) {
    seedWorkspacePreference({ panelIds: panels.map(panel => panel.id), primaryId: 'source', presets, initialPreset: 'pair', initialMode: 'fit' },
      { commands: [{ type: 'hide', panelId: 'hidden' }] }, { storage, key: 'press', platform: { user: 'u1', menu: 'home' } });
  }
  if (withOtherMode) {
    seedWorkspacePreference({ panelIds: ['source', 'target'], primaryId: 'source', presets, initialPreset: 'pair', initialMode: 'fit' },
      { commands: [{ type: 'mode', mode: 'stack' }, { type: 'mode', mode: 'fit' }] }, { storage, key: 'press', platform: { user: 'u1', menu: 'home' } });
  }
  // Give the real DockEngine fixed geometry in jsdom. The source stays mounted and the target is a valid center drop.
  const rect = (x: number, width: number, height = 600) => DOMRect.fromRect({ x, y: 0, width, height });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const group = this.closest('.dv-groupview');
    if (!group) return rect(0, 900);
    const x = group.querySelector('[data-tab-panel-id="target"]') ? 454 : 0;
    if (this.matches('[role=tab]')) return rect(x, 100, 36);
    return rect(x, 446, this.matches('.dv-tabs-and-actions-container') ? 36 : 600);
  });
  let update!: (next: 'Scope' | 'session' | 'panel set') => void;
  let reset!: () => void;
  let hiddenCommand!: () => boolean;

  function Commands() {
    const commands = useWorkspaceCommands();
    useLayoutEffect(() => {
      reset = () => commands.find(command => command.id === 'reset')!.run();
      hiddenCommand = () => commands.some(command => command.id === 'show:hidden');
    }, [commands]);
    return null;
  }

  function Workspace() {
    const [replacement, replace] = useState<'Scope' | 'session' | 'panel set'>();
    useLayoutEffect(() => { update = replace; }, []);
    return <Identity.Provider value={replacement}>
      <PanelWorkspace label={{ ko: 'Panels', en: 'Panels' }} initialMode="fit" initialPreset="pair" presets={presets}
        panels={withHidden && replacement !== 'panel set' ? panels : panels.slice(0, 2)} persistKey="press" />
    </Identity.Provider>;
  }

  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <WorkspaceCommandsHost><Commands /><Workspace /></WorkspaceCommandsHost>
  </PlatformProvider></I18nProvider>);
  const source = await screen.findByRole('tab', { name: 'Source' });
  const root = source.closest('[data-dock-layout]')!;
  const down = pointer('pointerdown', 50, 18);
  return { down, source, root, press: () => fireEvent(source, down),
    move: () => fireEvent(window, pointer('pointermove', 675, 280)),
    release: () => fireEvent(window, pointer('pointerup', 675, 280)),
    reset: () => act(reset), hasHiddenPanel: () => hiddenCommand(), replace: (next: Parameters<typeof update>[0]) => update(next),
    landing: () => root.querySelector('[data-dock-landing]'),
  };
}

it.each(['Scope', 'session', 'panel set'] as const)('rejects the original press when %s changes during handoff', async changed => {
  const dock = await mount({ withHidden: changed === 'panel set' });
  const initial = connection.props!;
  expect(dock.hasHiddenPanel()).toBe(changed === 'panel set');
  connection.updateAtActivation = () => dock.replace(changed);
  dock.press();
  expect(connection.props!.layout).toEqual(initial.layout);
  expect(dock.hasHiddenPanel()).toBe(false);
  dock.move();
  await paintLanding();
  dock.release();
  expect(connection.layoutEdits).toEqual([]);
  expect(dock.landing()).toBeNull();
  expect(dock.down.defaultPrevented).toBe(false);
});

it.each(['pending press', 'drag'] as const)('cancels a %s when stored state is replaced in the same grid', async phase => {
  // The reset drops the remembered stack arrangement: the stored state changes and the drawn grid does not.
  const dock = await mount({ withOtherMode: true });
  dock.press();
  expect(dock.down.defaultPrevented).toBe(true);
  if (phase === 'drag') {
    dock.move();
    expect(await screen.findByText(/Source ·/)).toBeVisible();
  }
  const initial = connection.props!;
  dock.reset();
  expect(connection.props!.layout).toEqual(initial.layout);
  expect(connection.props!.pointerMove!.stored).not.toBe(initial.pointerMove!.stored);
  expect(connection.props!.pointerMove!.scope).toBe(initial.pointerMove!.scope);
  expect(dock.landing()).toBeNull();
  dock.move();
  await paintLanding();
  expect(dock.landing()).toBeNull();
  dock.release();
  expect(connection.layoutEdits).toEqual([]);
  expect(groupsOnScreen(dock.root)).toEqual([['source'], ['target']]);
});
