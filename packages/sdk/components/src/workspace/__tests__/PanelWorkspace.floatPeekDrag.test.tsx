import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout } from '../PanelWorkspace';
import type { WorkspaceState } from '../state/types';
import { seedWorkspacePreference } from './workspacePreferenceSeed';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });

let storage = memoryStorage();
const KEY = 'test:float-peek-drag';
const CURRENT_KEY = `${KEY}:v2`;
const preference = () => {
  fireEvent(window, new Event('pagehide'));
  const saved = storage.getItem(CURRENT_KEY);
  return saved === null ? null : JSON.parse(saved) as WorkspaceState;
};

const group = (panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const trend = { id: 'trend', primary: true, title: { ko: '추세', en: 'Trend' }, render: () => <div>trend</div> };
const distribution = { id: 'distribution', title: { ko: '분포', en: 'Distribution' }, render: () => <div>dist</div> };
const selector = { id: 'selector', title: { ko: '선택기', en: 'Selector' }, render: () => <div>selector</div> };

const presets = [{
  id: 'base',
  label: { ko: '기본', en: 'Base' },
  layout: {
    type: 'branch' as const,
    dir: 'row' as const,
    sizes: [50, 50],
    children: [group(['trend', 'selector']), group(['distribution'])],
  },
}];

const INITIAL_BOX = { x: 8, y: 8, width: 400, height: 300 };

function pointer(type: string, target: EventTarget, clientX: number, clientY: number, pointerId = 1) {
  return act(() => {
    target.dispatchEvent(Object.assign(
      new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY }),
      { pointerId, pointerType: 'mouse', isPrimary: true },
    ));
  });
}

function Harness({ edge, withFloat = true }: { edge: 'left' | 'top'; withFloat?: boolean }) {
  if (storage.getItem(CURRENT_KEY) === null) {
    seedWorkspacePreference(
      { panelIds: ['trend', 'distribution', 'selector'], primaryId: 'trend', presets, initialPreset: 'base' },
      {
        mode: 'fit',
        commands: [
          { type: 'float', panelId: 'distribution', box: INITIAL_BOX },
          { type: 'collapse', panelId: 'selector', edge },
        ],
      },
      { key: KEY, storage },
    );
  }
  const panels = withFloat ? [trend, distribution, selector] : [trend, selector];
  return (
    <I18nProvider>
      <PanelWorkspace
        persistKey="float-peek-drag"
        persistence={{ key: KEY, storage }}
        label={{ ko: '작업공간', en: 'Workspace' }}
        initialMode="fit"
        initialPreset="base"
        presets={presets}
        panels={panels}
      />
    </I18nProvider>
  );
}

beforeEach(() => {
  storage = memoryStorage();
  observer.resize(1200, 600);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('PanelWorkspace: first floating drag survives closing a peek (#4957)', () => {
  it.each([
    { edge: 'left' as const, gesture: 'move' as const },
    { edge: 'left' as const, gesture: 'resize' as const },
    { edge: 'top' as const, gesture: 'move' as const },
    { edge: 'top' as const, gesture: 'resize' as const },
  ])('$edge peek: first $gesture drag on a floating window closes the peek and stores the new box', async ({ edge, gesture }) => {
    render(<Harness edge={edge} />);
    await screen.findAllByRole('tab');

    const chip = document.querySelector<HTMLElement>('[data-workspace-edge-panel="selector"]')!;
    await userEvent.click(chip);
    await waitFor(() => expect(document.querySelector('[data-dock-floating="selector"]')).not.toBeNull());

    const floating = document.querySelector<HTMLElement>('[data-dock-floating="distribution"]')!;
    const surface = floating.closest<HTMLElement>('[data-panel-workspace-renderer]')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1200, 600));
    vi.spyOn(floating, 'getBoundingClientRect').mockReturnValue(new DOMRect(INITIAL_BOX.x, INITIAL_BOX.y, INITIAL_BOX.width, INITIAL_BOX.height));

    const handle = gesture === 'move'
      ? floating.querySelector<HTMLElement>('[data-dock-float-handle]')!
      : floating.querySelector<HTMLElement>('[data-dock-float-resize="se"]')!;
    const startX = gesture === 'move' ? 100 : INITIAL_BOX.x + INITIAL_BOX.width;
    const startY = gesture === 'move' ? 20 : INITIAL_BOX.y + INITIAL_BOX.height;

    pointer('pointerdown', handle, startX, startY);
    expect(document.querySelector('[data-dock-floating="selector"]')).toBeNull();

    pointer('pointermove', document, startX + 80, startY + 50);
    pointer('pointerup', document, startX + 80, startY + 50);

    const saved = preference();
    const expected = gesture === 'move'
      ? { x: INITIAL_BOX.x + 80, y: INITIAL_BOX.y + 50, width: INITIAL_BOX.width, height: INITIAL_BOX.height }
      : { x: INITIAL_BOX.x, y: INITIAL_BOX.y, width: INITIAL_BOX.width + 80, height: INITIAL_BOX.height + 50 };
    expect(saved?.panels?.distribution?.place).toEqual({ at: 'float', box: expected });
  });

  it('ends a floating drag without storing a box when the pressed window is removed mid-drag', async () => {
    const view = render(<Harness edge="left" />);
    await screen.findAllByRole('tab');

    const floating = document.querySelector<HTMLElement>('[data-dock-floating="distribution"]')!;
    const surface = floating.closest<HTMLElement>('[data-panel-workspace-renderer]')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1200, 600));
    vi.spyOn(floating, 'getBoundingClientRect').mockReturnValue(new DOMRect(INITIAL_BOX.x, INITIAL_BOX.y, INITIAL_BOX.width, INITIAL_BOX.height));

    const handle = floating.querySelector<HTMLElement>('[data-dock-float-handle]')!;
    pointer('pointerdown', handle, 100, 20);
    pointer('pointermove', document, 180, 70);

    const dock = floating.closest<HTMLElement>('[data-dock-layout]')!;
    expect(dock).toHaveAttribute('data-dock-shield');

    // Removed by the menu, not by a click: a click's own pointer events would release the drag first.
    view.rerender(<Harness edge="left" withFloat={false} />);
    expect(document.querySelector('[data-dock-floating="distribution"]')).toBeNull();
    expect(dock).not.toHaveAttribute('data-dock-shield');

    pointer('pointerup', document, 180, 70);
    expect(preference()?.panels?.distribution?.place).toEqual({ at: 'float', box: INITIAL_BOX });
  });
});
