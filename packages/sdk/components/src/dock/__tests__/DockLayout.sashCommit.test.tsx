import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DockLayout } from '../DockLayout';
import type { DockNode } from '../schema';
import { drawnBounds } from './drawnBounds';
import { group, installResizeObserver, row } from './harness';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });

function pointer(type: 'pointerdown' | 'pointermove' | 'pointerup', target: EventTarget, clientX: number) {
  act(() => { target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }), { pointerId: 1 })); });
}

function groupElements() {
  return [...document.querySelectorAll<HTMLElement>('[data-dock-group]')];
}

describe('sash resize keeps the same groups and preserves saved layout', () => {
  it('moves the frames before release without replacing the groups and saves the exact split shares', async () => {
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

    render(<I18nProvider><Controlled /></I18nProvider>);
    const sash = await screen.findByRole('separator');
    const liveGroups = groupElements();
    expect(liveGroups).toHaveLength(2);

    pointer('pointerdown', sash, 270);
    pointer('pointermove', document, 330);
    await flush();
    expect(liveGroups.map(group => drawnBounds(group, 900, 600).width)).toEqual([326, 566]);
    expect(drawnBounds(sash, 900, 600).x + 6).toBe(330);
    expect(saved).toEqual([]);
    pointer('pointerup', document, 330);
    await flush();

    expect(saved).toEqual([row([36.6667, 63.3333], group(['a']), group(['b']))]);

    groupElements().forEach((group, index) => expect(group).toBe(liveGroups[index]));
    expect(sash).toHaveAttribute('aria-valuenow', '37');
    expect(groupElements().map(group => drawnBounds(group, 900, 600).width)).toEqual([326, 566]);
  });

  it('shows the new track sizes in the same task as the release settle, outside act', async () => {
    const initial = row([30, 70], group(['a']), group(['b']));
    const panels = ['a', 'b'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;

    function Controlled() {
      const [layout, setLayout] = useState<DockNode>(initial);
      return (
        <DockLayout
          label="Sash settle"
          panels={panels}
          layout={layout}
          onLayoutChange={setLayout}
          separatorLabel={({ before, after }) => `${before.join(',')}|${after.join(',')}`}
          minPanelSize={{ width: 80, height: 80 }}
        />
      );
    }

    render(<I18nProvider><Controlled /></I18nProvider>);
    const sash = await screen.findByRole('separator');
    const liveGroups = groupElements();
    pointer('pointerdown', sash, 270);
    pointer('pointermove', document, 330);
    await flush();
    expect(liveGroups.map(group => drawnBounds(group, 900, 600).width)).toEqual([326, 566]);

    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      document.dispatchEvent(Object.assign(new MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 330 }), { pointerId: 1 }));
      await new Promise<void>(resolve => { setTimeout(resolve, 0); });
      expect(liveGroups.map(group => drawnBounds(group, 900, 600).width)).toEqual([326, 566]);
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  });

  it('updates the keyboard separator value without replacing the groups', async () => {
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

    render(<I18nProvider><Controlled /></I18nProvider>);
    const sash = await screen.findByRole('separator');
    const groups = groupElements();
    expect(sash).toHaveAttribute('aria-valuenow', '40');
    fireEvent.keyDown(sash, { key: 'ArrowRight' });
    await flush();

    expect(saved).toEqual([row([45, 55], group(['a']), group(['b']))]);
    groupElements().forEach((group, index) => expect(group).toBe(groups[index]));
    expect(sash).toHaveAttribute('aria-valuenow', '45');
    expect(groupElements().map(group => drawnBounds(group, 900, 600).width)).toEqual([401, 491]);
  });
});
