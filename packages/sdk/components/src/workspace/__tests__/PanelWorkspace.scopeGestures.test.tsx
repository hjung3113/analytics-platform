import { createContext, useContext, useState } from 'react';
import { flushSync } from 'react-dom';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { drawnBounds } from '../../dock/__tests__/drawnBounds';
import { afterEach, expect, it, vi } from 'vitest';
import { column, group, row } from '../../dock/__tests__/harness';
import { PanelAddMenu } from '../PanelAdd';
import { PanelWorkspace } from '../PanelWorkspace';
import { applyCommand } from '../state/commands';
import { initializedWorkspace } from '../state/read';
import { writeRawScopeIndex } from '../state/__tests__/seedStorage';
import { ScopeProviders, sizeScopedPanes } from './scope-concurrent/test-support';
import { allPanels, indexKey, keys, pagehide, readScope, tab } from './test-support';

const label = { ko: 'Workspace', en: 'Workspace' };
const split = row([50, 50], group(['a']), group(['b']));
const request = { panelId: 'b', position: 'bottom' } as const;
const PlatformChange = createContext<'query' | 'session' | undefined>(undefined);

function panelWidth(root: Element) {
  const frame = root.querySelector('[data-tab-panel-id="a"]')!.closest<HTMLElement>('[data-dock-group]')!;
  return drawnBounds(frame, 1200, 650).width;
}

const paint = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });

vi.mock(import('@ap/kernel'), async importOriginal => {
  const original = await importOriginal();
  return { ...original, usePlatformOptional: () => {
    const platform = original.usePlatformOptional();
    const change = useContext(PlatformChange);
    if (!platform || !change) return platform;
    if (change === 'query') return { ...platform, scope: { ...platform.scope, scopeId: 'other-query-scope' } };
    return { ...platform, revision: platform.revision + 1 };
  } };
});

function pointer(type: string, target: EventTarget, clientX: number, clientY: number, pointerId = 1) {
  target.dispatchEvent(Object.assign(new MouseEvent(type, {
    bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
  }), { pointerId }));
}

async function mount(mode: 'fit' | 'stack') {
  const restoreSize = sizeScopedPanes();
  const preset = { id: 'base', label, layout: mode === 'fit' ? split : column([50, 50], group(['a']), group(['b'])) };
  const presets = [preset];
  const ctx = { spec: { panelIds: ['a', 'b'], primaryId: 'a', initialPreset: 'base', presets }, viewport: null };
  let initial = initializedWorkspace(ctx, { mode });
  if (mode === 'stack') {
    initial = applyCommand(initial, { type: 'resizeRow', index: 0, px: 300 }, ctx);
    initial = applyCommand(initial, { type: 'resizeRow', index: 1, px: 300 }, ctx);
  }
  writeRawScopeIndex(localStorage, keys, [['A', initial], ['B', initial]]);
  const onAdd = vi.fn();
  function Workspace({ scope }: { scope: string }) {
    const [added, setAdded] = useState(false);
    const panels = added ? allPanels : allPanels.slice(0, 2);
    return <PanelWorkspace panels={panels} presets={presets} initialPreset="base" initialMode={mode}
      label={label} persistKey="scope-interleaving" persistenceScope={scope} panelAddDrag
      toolbarActions={<PanelAddMenu items={allPanels} shown={panels.map(panel => panel.id)} onAdd={id => {
        onAdd(id);
        setAdded(true);
      }} />} />;
  }
  const view = (scope: string, change?: 'query' | 'session') => (
    <ScopeProviders><PlatformChange.Provider value={change}><Workspace scope={scope} /></PlatformChange.Provider></ScopeProviders>
  );
  const mounted = render(view('A'));
  await screen.findByRole('tab', { name: 'b' });
  const body = mounted.container.querySelector('[data-panel-workspace]');
  expect(body).toBeInTheDocument();
  await waitFor(() => expect(mounted.container.querySelectorAll('input')).toHaveLength(2));
  const panels = Array.from(mounted.container.querySelectorAll('input'));
  return {
    initial, onAdd,
    switchScope: () => { mounted.rerender(view('B')); },
    changePlatform: (change: 'query' | 'session') => { mounted.rerender(view('A', change)); },
    expectMounted: () => {
      expect(mounted.container.querySelector('[data-panel-workspace]')).toBe(body);
      for (const panel of panels) expect(mounted.container.querySelector(`input[aria-label="${panel.getAttribute('aria-label')}"]`)).toBe(panel);
    },
    restoreSize,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.removeItem(indexKey);
});

it('cancels an uncommitted stack row resize at the scope boundary and leaves the old scope intact', async () => {
  const workspace = await mount('stack');
  const separator = () => document.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
  const height = () => Number(separator().getAttribute('aria-valuenow'));
  const capture = vi.fn();
  const release = vi.fn();
  Object.defineProperties(separator(), {
    setPointerCapture: { value: capture },
    hasPointerCapture: { value: () => true },
    releasePointerCapture: { value: release },
  });
  try {
    expect(height()).toBe(300);
    act(() => pointer('pointerdown', separator(), 0, 300));
    act(() => pointer('pointermove', separator(), 0, 324));
    await paint();
    expect(height()).toBe(324);
    workspace.switchScope();
    expect(height()).toBe(300);
    workspace.expectMounted();

    act(() => pointer('pointermove', separator(), 0, 360));
    act(() => pointer('pointerup', separator(), 0, 360));
    expect(height()).toBe(300);
    expect(release).toHaveBeenCalledWith(1);
    pagehide();
    expect(readScope('A')).toEqual(workspace.initial);
    expect(readScope('B')).toEqual(workspace.initial);

    act(() => pointer('pointerdown', separator(), 0, 300));
    act(() => pointer('pointermove', separator(), 0, 336));
    act(() => pointer('pointerup', separator(), 0, 336));
    await waitFor(() => {
      pagehide();
      expect(readScope('B')?.layout).toMatchObject({ rows: [{ px: 336 }, { px: 300 }] });
    });
  } finally {
    workspace.restoreSize();
  }
});

it.each(['pointerup scope switch', 'pointerup ArrowDown', 'resize end scope switch', 'resize end ArrowDown'] as const)(
  'cancels a pending stack row release when %s wins the boundary', async boundary => {
    const workspace = await mount('stack');
    const separator = document.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const dock = separator.closest<HTMLElement>('[data-dock-layout]')!;
    const height = () => Number(separator.getAttribute('aria-valuenow'));
    const interrupt = vi.fn(() => {
      if (boundary.endsWith('scope switch')) flushSync(workspace.switchScope);
      else separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    if (boundary.startsWith('pointerup')) separator.addEventListener('pointerup', interrupt, { once: true });
    else dock.addEventListener('dock-resize-end', interrupt, { once: true });
    try {
      act(() => pointer('pointerdown', separator, 0, 300));
      act(() => pointer('pointermove', separator, 0, 360));
      await paint();
      expect(height()).toBe(360);
      act(() => pointer('pointerup', separator, 0, 360));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
      expect(interrupt).toHaveBeenCalledTimes(1);
      pagehide();
      if (boundary.endsWith('scope switch')) {
        expect(height()).toBe(300);
        expect(readScope('A')).toEqual(workspace.initial);
        expect(readScope('B')).toEqual(workspace.initial);
      } else {
        expect(height()).toBe(324);
        expect(readScope('A')?.layout).toMatchObject({ rows: [{ px: 324 }, { px: 300 }] });
        expect(readScope('B')).toEqual(workspace.initial);
      }
      expect(dock).not.toHaveAttribute('data-dock-resizing');
      workspace.expectMounted();
    } finally {
      workspace.restoreSize();
    }
  },
);

it.each(['pressed', 'released'] as const)('cancels a %s native sash when both scopes have identical fit layouts', async phase => {
  const workspace = await mount('fit');
  const sash = () => document.querySelector<HTMLElement>('[data-dock-separator]:not([data-dock-row-separator])')!;
  const width = () => panelWidth(sash().closest('[data-dock-layout]')!);
  const dock = sash().closest('[data-dock-layout]');
  try {
    const start = width();
    act(() => pointer('pointerdown', sash(), start, 0));
    act(() => pointer('pointermove', document, start + 60, 0));
    await paint();
    expect(width()).toBe(start + 60);
    expect(dock).toHaveAttribute('data-dock-resizing');

    if (phase === 'released') {
      act(() => {
        pointer('pointerup', document, start + 60, 0);
        workspace.switchScope();
      });
    } else {
      workspace.switchScope();
      act(() => pointer('pointermove', document, start + 90, 0));
      act(() => pointer('pointerup', document, start + 90, 0));
    }
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    pagehide();
    expect(readScope('B')).toEqual(workspace.initial);
    expect(readScope('A')).toEqual(workspace.initial);
    expect(width()).toBe(start);
    expect(dock).not.toHaveAttribute('data-dock-resizing');
    workspace.expectMounted();

    act(() => pointer('pointerdown', sash(), start, 0));
    act(() => pointer('pointermove', document, start + 60, 0));
    act(() => pointer('pointerup', document, start + 60, 0));
    await waitFor(() => {
      pagehide();
      expect(readScope('B')?.layout).toMatchObject({ root: { sizes: [550000, 450000] } });
    });
  } finally {
    workspace.restoreSize();
  }
});

it('cancels a row press when focusing the separator commits an equal layout scope', async () => {
  const workspace = await mount('stack');
  const separator = document.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
  const height = () => Number(separator.getAttribute('aria-valuenow'));
  let captured: number | undefined;
  Object.defineProperties(separator, {
    setPointerCapture: { value: (id: number) => { captured = id; } },
    hasPointerCapture: { value: (id: number) => captured === id },
    releasePointerCapture: { value: () => { captured = undefined; } },
  });
  const switchScope = vi.fn(() => flushSync(workspace.switchScope));
  separator.addEventListener('focus', switchScope, { once: true });
  try {
    expect(height()).toBe(300);
    act(() => pointer('pointerdown', separator, 0, 300));
    expect(switchScope).toHaveBeenCalledTimes(1);
    const captureAfterPress = captured;
    act(() => pointer('pointermove', separator, 0, 360));
    act(() => pointer('pointerup', separator, 0, 360));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    pagehide();
    expect(readScope('B')).toEqual(workspace.initial);
    expect(readScope('A')).toEqual(workspace.initial);
    expect(height()).toBe(300);
    expect(captureAfterPress).toBeUndefined();
    expect(separator).toHaveFocus();
    workspace.expectMounted();

    act(() => pointer('pointerdown', separator, 0, 300));
    expect(captured).toBe(1);
    act(() => pointer('pointermove', separator, 0, 336));
    act(() => pointer('pointerup', separator, 0, 336));
    expect(captured).toBeUndefined();
    await waitFor(() => {
      pagehide();
      expect(readScope('B')?.layout).toMatchObject({ rows: [{ px: 336 }, { px: 300 }] });
    });
    expect(readScope('A')).toEqual(workspace.initial);
  } finally {
    workspace.restoreSize();
  }
});

it.each(['sash capture', 'resize end', 'resize end during another press'] as const)(
  'cancels a native sash when %s commits an equal layout scope', async boundary => {
    const workspace = await mount('fit');
    const sash = document.querySelector<HTMLElement>('[data-dock-separator]:not([data-dock-row-separator])')!;
    const dock = sash.closest('[data-dock-layout]')!;
    const width = () => panelWidth(dock);
    const start = width();
    const switchScope = vi.fn(() => flushSync(workspace.switchScope));
    try {
      if (boundary === 'sash capture') {
        // The renderer starts the press in React capture before this ancestor listener.
        sash.parentElement!.addEventListener('pointerdown', switchScope, { capture: true, once: true });
        act(() => pointer('pointerdown', sash, start, 0));
        expect(switchScope).toHaveBeenCalledTimes(1);
        act(() => pointer('pointermove', document, start + 60, 0));
        const widthAfterMove = width();
        act(() => pointer('pointerup', document, start + 60, 0));
        expect(widthAfterMove).toBe(start);
      } else {
        dock.addEventListener('dock-resize-end', switchScope, { once: true });
        act(() => pointer('pointerdown', sash, start, 0));
        act(() => pointer('pointermove', document, start + 60, 0));
        await paint();
        expect(width()).toBe(start + 60);
        if (boundary === 'resize end') {
          act(() => pointer('pointerup', document, start + 60, 0));
        } else {
          act(() => {
            pointer('pointerup', window, start + 60, 0);
            pointer('pointerdown', sash, start + 60, 0);
          });
          expect(switchScope).toHaveBeenCalledTimes(1);
          act(() => pointer('pointermove', document, start + 90, 0));
          act(() => pointer('pointerup', document, start + 90, 0));
        }
      }
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
      expect(switchScope).toHaveBeenCalledTimes(1);
      pagehide();
      expect(readScope('B')).toEqual(workspace.initial);
      expect(readScope('A')).toEqual(workspace.initial);
      expect(width()).toBe(start);
      expect(dock).not.toHaveAttribute('data-dock-resizing');
      workspace.expectMounted();

      act(() => pointer('pointerdown', sash, start, 0));
      act(() => pointer('pointermove', document, start + 60, 0));
      act(() => pointer('pointerup', document, start + 60, 0));
      await waitFor(() => {
        pagehide();
        expect(readScope('B')?.layout).toMatchObject({ root: { sizes: [550000, 450000] } });
      });
      expect(readScope('A')).toEqual(workspace.initial);
    } finally {
      workspace.restoreSize();
    }
  },
);

it('keeps another workspace sash moving when native resize end commits a scope change', async () => {
  const workspace = await mount('fit');
  const firstSash = document.querySelector<HTMLElement>('[data-dock-separator]:not([data-dock-row-separator])')!;
  const firstDock = firstSash.closest('[data-dock-layout]')!;
  const firstWidth = () => panelWidth(firstDock);
  const firstStart = firstWidth();
  try {
    const other = render(<ScopeProviders>
      <PanelWorkspace panels={allPanels.slice(0, 2)} presets={[{ id: 'base', label, layout: split }]}
        initialPreset="base" initialMode="fit" label={label} persistKey="scope-interleaving" persistenceScope="other" />
    </ScopeProviders>);
    await within(other.container).findByRole('tab', { name: 'b' });
    const secondSash = other.container.querySelector<HTMLElement>('[data-dock-separator]:not([data-dock-row-separator])')!;
    const secondWidth = () => panelWidth(secondSash.closest('[data-dock-layout]')!);
    const secondStart = secondWidth();
    let secondHeldBeforeSwitch: boolean | undefined;
    const switchScope = vi.fn(() => {
      pointer('pointerdown', secondSash, secondStart, 0, 2);
      pointer('pointermove', document, secondStart + 25, 0, 2);
      secondHeldBeforeSwitch = secondSash.closest('[data-dock-layout]')?.hasAttribute('data-dock-resizing');
      flushSync(workspace.switchScope);
    });
    firstDock.addEventListener('dock-resize-end', switchScope, { once: true });

    act(() => pointer('pointerdown', firstSash, firstStart, 0));
    act(() => pointer('pointermove', document, firstStart + 60, 0));
    await paint();
    expect(firstWidth()).toBe(firstStart + 60);
    const dispatch = vi.spyOn(document, 'dispatchEvent');
    await act(async () => pointer('pointerup', document, firstStart + 60, 0));
    await waitFor(() => expect(switchScope).toHaveBeenCalledTimes(1));
    expect(secondHeldBeforeSwitch).toBe(true);
    await paint();
    expect(secondWidth()).toBe(secondStart + 25);
    expect(firstWidth()).toBe(firstStart);
    expect(firstDock).not.toHaveAttribute('data-dock-resizing');
    workspace.expectMounted();
    pagehide();
    expect(readScope('A')).toEqual(workspace.initial);
    expect(readScope('B')).toEqual(workspace.initial);

    act(() => pointer('pointermove', document, secondStart + 60, 0, 2));
    await paint();
    expect(secondWidth()).toBe(secondStart + 60);
    await act(async () => pointer('pointerup', document, secondStart + 60, 0, 2));
    expect(firstWidth()).toBe(firstStart);
    expect(dispatch.mock.calls.filter(([event]) => event.type === 'pointercancel')).toHaveLength(0);
  } finally {
    workspace.restoreSize();
  }
});

it.each(['layout', 'query', 'session'] as const)('cancels the active add-panel preview on a %s change and allows a fresh placement', async boundary => {
  const workspace = await mount('fit');
  const detail = tab('b');
  const target = detail.closest('.dv-groupview')!;
  vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 100, 300, 300));
  const hit = vi.fn(() => detail);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hit });
  const user = userEvent.setup();
  const preview = () => document.querySelector('[data-panel-add-preview]');
  const start = (item: HTMLElement) => {
    act(() => pointer('pointerdown', item, 700, 45));
    act(() => pointer('pointermove', window, 420, 350));
    expect(preview()).toHaveAttribute('data-panel-add-preview', request.position);
  };
  try {
    screen.getByRole('button', { name: '패널 추가' }).focus();
    await user.keyboard('{Enter}');
    const item = await screen.findByRole('menuitem', { name: 'c' });
    start(item);
    if (boundary === 'layout') workspace.switchScope();
    else workspace.changePlatform(boundary);
    const scope = boundary === 'layout' ? 'B' : 'A';
    expect(preview()).toBeNull();
    act(() => pointer('pointerup', window, 420, 350));
    expect(workspace.onAdd).not.toHaveBeenCalled();
    workspace.expectMounted();
    pagehide();
    expect(readScope(scope)).toEqual(workspace.initial);

    start(item);
    act(() => pointer('pointerup', window, 420, 350));
    expect(workspace.onAdd).toHaveBeenCalledExactlyOnceWith('c');
    pagehide();
    expect(readScope(scope)?.memory?.receivers?.c?.[0]).toBe(request.panelId);
  } finally {
    Reflect.deleteProperty(document, 'elementFromPoint');
    workspace.restoreSize();
  }
});
