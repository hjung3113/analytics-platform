import { cleanup, render, waitFor } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { DockviewApi } from 'dockview-react';
import { afterEach, expect, it, vi } from 'vitest';
import { DockLayoutBase } from '../DockLayout';
import { dockTheme } from '../dockPresentation';
import { drawPx } from '../engine/draw';
import { engineGroupLimits } from '../engineModel';
import { decodeV1Tree } from '../percent';
import { column, group, installResizeObserver, row } from './harness';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function groupBounds(element: HTMLElement, width: number, height: number) {
  // Splitview writes its local track bounds to inline styles. Read those real writes in jsdom.
  let x = 0;
  let y = 0;
  for (let view = element.parentElement; view && !view.classList.contains('dv-shell'); view = view.parentElement) {
    if (!view.classList.contains('dv-view')) continue;
    x += parseFloat(view.style.left) || 0;
    y += parseFloat(view.style.top) || 0;
  }
  return { x, y, width, height };
}

it('redraws nested track bounds on shrink, growth and maximize exit while retaining the live groups', async () => {
  const observer = installResizeObserver();
  const layout = row([27, 73], group(['a']), column([37, 63], group(['b']), row([62, 38], group(['c']), group(['d']))));
  const minPanelSize = { width: 80, height: 60 };
  const panels = ['a', 'b', 'c', 'd', 'float'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));
  const floating = { panels: [{ panelId: 'float', x: 680, y: 420, width: 260, height: 180 }], onDismissPeek: vi.fn() };
  const fromJSON = vi.spyOn(DockviewApi.prototype, 'fromJSON');
  const tree = { mode: 'fit' as const, root: decodeV1Tree(layout)! };
  const dock = (maximizedPanelId: string | null) => <I18nProvider>
    <DockLayoutBase label="Resize adapter" panels={panels} layout={tree} minPanelSize={minPanelSize}
      onEdit={vi.fn()} separatorLabel={() => 'Resize'} floating={floating} maximizedPanelId={maximizedPanelId} />
  </I18nProvider>;

  try {
    const view = render(dock(null));
    await waitFor(() => expect(fromJSON).toHaveBeenCalledTimes(1));
    const api = fromJSON.mock.contexts[0] as DockviewApi;
    const original = panels.map(({ id }) => api.getPanel(id)!);
    const groups = original.map(panel => panel.group);
    const newGroup = vi.fn();
    const subscription = api.onDidAddGroup(newGroup);
    try {
      function checkTracks(width: number, height: number) {
        const expected = drawPx(tree, { width, height }, () => engineGroupLimits(minPanelSize), dockTheme(true).gap);
        const actual = Object.fromEntries(original.slice(0, -1).map(({ id, group: live }) =>
          [id, groupBounds(live.element, live.width, live.height)]));
        expect(actual).toEqual(Object.fromEntries(expected.groups.map(({ group: item, box }) => [item.active, box])));
      }
      function checkFloat(left: number, top: number) {
        expect(api.toJSON().floatingGroups?.[0]?.position).toEqual({ left, top, width: 260, height: 180 });
      }

      observer.resize(507, 317);
      checkTracks(507, 317);
      checkFloat(247, 137);

      observer.resize(1031, 679);
      checkTracks(1031, 679);
      checkFloat(680, 420);

      view.rerender(dock('c'));
      expect(api.hasMaximizedGroup()).toBe(true);
      observer.resize(617, 443);
      checkFloat(357, 263);
      view.rerender(dock(null));
      expect(api.hasMaximizedGroup()).toBe(false);
      checkTracks(617, 443);
      checkFloat(357, 263);

      expect(fromJSON).toHaveBeenCalledTimes(1);
      expect(newGroup).not.toHaveBeenCalled();
      expect(api.groups).toHaveLength(groups.length);
      original.forEach((panel, index) => {
        expect(api.getPanel(panel.id)).toBe(panel);
        expect(panel.group).toBe(groups[index]);
      });
    } finally {
      subscription.dispose();
    }
  } finally {
    cleanup();
    observer.restore();
  }
});
