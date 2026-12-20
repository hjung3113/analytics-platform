import { cleanup, render, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { DockLayoutBase } from '../DockLayout';
import { DOCK_GAP } from '../layoutGeometry';
import { drawnBounds } from './drawnBounds';
import { drawPx } from '../engine/draw';
import { engineGroupLimits } from '../engineModel';
import { decodeV1Tree } from '../percent';
import { column, group, installResizeObserver, row } from './harness';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });


it('redraws nested track bounds on shrink, growth and maximize exit while retaining the live groups', async () => {
  const observer = installResizeObserver();
  const layout = row([27, 73], group(['a']), column([37, 63], group(['b']), row([62, 38], group(['c']), group(['d']))));
  const minPanelSize = { width: 80, height: 60 };
  const panels = ['a', 'b', 'c', 'd', 'float'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));
  const floating = { panels: [{ panelId: 'float', x: 680, y: 420, width: 260, height: 180 }], onDismissPeek: vi.fn() };
  const tree = { mode: 'fit' as const, root: decodeV1Tree(layout)! };
  const dock = (maximizedPanelId: string | null) => <I18nProvider>
    <DockLayoutBase label="Resize adapter" panels={panels} layout={tree} minPanelSize={minPanelSize}
      onEdit={vi.fn()} separatorLabel={() => 'Resize'} floating={floating} maximizedPanelId={maximizedPanelId} />
  </I18nProvider>;

  try {
    const view = render(dock(null));
    const panel = (id: string) => view.container.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`)!;
    const frame = (id: string) => panel(id)?.closest<HTMLElement>('[data-dock-group]')!;
    await waitFor(() => expect(panel('a')).toBeInTheDocument());
    const bodies = panels.map(({ id }) => panel(id));
    const groups = panels.map(({ id }) => frame(id));
    function checkTracks(width: number, height: number) {
      const expected = drawPx(tree, { width, height }, () => engineGroupLimits(minPanelSize), DOCK_GAP);
      const actual = Object.fromEntries(panels.slice(0, -1).map(({ id }) => [id, drawnBounds(frame(id), width, height)]));
      expect(actual).toEqual(Object.fromEntries(expected.groups.map(({ group: item, box }) => [item.active, box])));
    }
    function checkFloat(x: number, y: number, width: number, height: number) {
      expect(drawnBounds(frame('float'), width, height)).toEqual({ x, y, width: 260, height: 180 });
    }

    observer.resize(507, 317);
    checkTracks(507, 317);
    checkFloat(247, 137, 507, 317);

    observer.resize(1031, 679);
    checkTracks(1031, 679);
    checkFloat(680, 420, 1031, 679);

    view.rerender(dock('c'));
    expect(frame('a')).toHaveAttribute('hidden');
    expect(drawnBounds(frame('c'), 1031, 679)).toEqual({ x: 0, y: 0, width: 1031, height: 679 });
    observer.resize(617, 443);
    checkFloat(357, 263, 617, 443);
    view.rerender(dock(null));
    expect(frame('a')).not.toHaveAttribute('hidden');
    checkTracks(617, 443);
    checkFloat(357, 263, 617, 443);

    expect(view.container.querySelectorAll('[data-dock-group]')).toHaveLength(groups.length);
    panels.forEach(({ id }, index) => {
      expect(panel(id)).toBe(bodies[index]);
      expect(frame(id)).toBe(groups[index]);
    });
  } finally {
    cleanup();
    observer.restore();
  }
});
