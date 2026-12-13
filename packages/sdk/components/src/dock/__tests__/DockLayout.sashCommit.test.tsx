import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { DockviewApi } from 'dockview-react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DockLayout } from '../DockLayout';
import type { DockNode } from '../schema';
import { group, installResizeObserver, row } from './harness';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });

function pointer(type: 'pointerdown' | 'pointermove' | 'pointerup', target: EventTarget, clientX: number) {
  act(() => { target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }), { pointerId: 1 })); });
}

describe('Item 2: sash resize commit skips fromJSON and preserves saved layout', () => {
  it('calls fromJSON 0 additional times on sash resize commit and saves the exact split shares', async () => {
    const initial = row([30, 70], group(['a']), group(['b']));
    const saved: DockNode[] = [];
    const panels = ['a', 'b'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));

    function Controlled() {
      const [layout, setLayout] = useState<DockNode>(initial);
      return (
        <DockLayout
          label="Sash commit"
          panels={panels}
          layout={layout}
          onLayoutChange={next => { saved.push(next); setLayout(next); }}
          separatorLabel={({ before, after }) => `${before.join(',')}|${after.join(',')}`}
          minPanelSize={{ width: 80, height: 80 }}
        />
      );
    }

    const fromJSON = vi.spyOn(DockviewApi.prototype, 'fromJSON');
    render(<I18nProvider><Controlled /></I18nProvider>);
    await waitFor(() => expect(fromJSON).toHaveBeenCalledTimes(1));
    const api = fromJSON.mock.contexts[0] as DockviewApi;
    await waitFor(() => expect(api.groups.length).toBe(2));
    const liveGroups = api.groups.slice();

    // Drag the sash +60px to the right.
    const sash = document.querySelector<HTMLElement>('.dv-sash')!;
    const beforeA = api.getPanel('a')!.group.width;
    const beforeB = api.getPanel('b')!.group.width;
    pointer('pointerdown', sash, beforeA);
    pointer('pointermove', document, beforeA + 60);
    pointer('pointerup', document, beforeA + 60);
    await flush();

    expect(saved).toEqual([row([36.6667, 63.3333], group(['a']), group(['b']))]);

    // Pinned count: 0 additional fromJSON calls (still 1 from initial mount).
    expect(fromJSON).toHaveBeenCalledTimes(1);
    // Live groups were never torn down and recreated.
    expect(api.groups[0]).toBe(liveGroups[0]);
    expect(api.groups[1]).toBe(liveGroups[1]);
    expect(api.getPanel('a')!.group.width).toBeGreaterThan(beforeA);
    expect(api.getPanel('b')!.group.width).toBeLessThan(beforeB);
  });

  it('calls fromJSON 0 additional times on keyboard separator resize', async () => {
    const initial = row([40, 60], group(['a']), group(['b']));
    const saved: DockNode[] = [];
    const panels = ['a', 'b'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));

    function Controlled() {
      const [layout, setLayout] = useState<DockNode>(initial);
      return (
        <DockLayout
          label="Keyboard sash"
          panels={panels}
          layout={layout}
          onLayoutChange={next => { saved.push(next); setLayout(next); }}
          separatorLabel={({ before, after }) => `${before.join(',')}|${after.join(',')}`}
          minPanelSize={{ width: 80, height: 80 }}
        />
      );
    }

    const fromJSON = vi.spyOn(DockviewApi.prototype, 'fromJSON');
    render(<I18nProvider><Controlled /></I18nProvider>);
    await waitFor(() => expect(fromJSON).toHaveBeenCalledTimes(1));
    const api = fromJSON.mock.contexts[0] as DockviewApi;
    await waitFor(() => expect(screen.getByRole('separator')).toBeInTheDocument());

    const beforeA = api.getPanel('a')!.group.width;
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowRight' });
    await flush();

    expect(saved).toEqual([row([45, 55], group(['a']), group(['b']))]);
    expect(fromJSON).toHaveBeenCalledTimes(1);
    expect(api.getPanel('a')!.group.width).toBeGreaterThan(beforeA);
  });
});
