// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DockLayoutBase } from '../DockLayout';
import { dockGeometry, drawDock, drawnLayout, measureDock } from '../layoutGeometry';
import { moveTarget } from '../dockMoveGeometry';
import { revealDockGroup } from '../../visibleArea';
import { hasPressedPointer } from '../../workspace/pointerOwner';
import { programmaticFocus } from '../programmaticFocus';
import { column, fitFixture, group, installResizeObserver, mountDock, row } from './harness';

const observer = installResizeObserver();
beforeEach(() => { observer.resize(900, 600); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
afterAll(observer.restore);

const panelMap = (ids: string[], minWidth?: number) =>
  new Map(ids.map(id => [id, { id, title: `패널 ${id}`, minWidth, render: () => null }]));

describe('horizontal line scroll flag (data-dock-scrolls)', () => {
  it('sets no flag when a horizontal split fits, and keeps drawn CSS lengths and classes unchanged', async () => {
    const layout = row([50, 50], group(['a']), group(['b']));
    const { container } = mountDock({ layout, ids: ['a', 'b'], props: { minPanelSize: { width: 200, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(600, 400);

    const splits = [...container.querySelectorAll<HTMLElement>('[data-dock-split]')];
    expect(splits).toHaveLength(1);
    expect(splits[0]!.hasAttribute('data-dock-scrolls')).toBe(false);
    expect(splits[0]!.className).toBe('');

    const drawing = drawDock(fitFixture(layout), panelMap(['a', 'b']), { width: 200, height: 150 }, null, []);
    const baseline = drawnLayout(drawing.groups, drawing.roots);
    expect(baseline.splits).toHaveLength(1);
    expect(splits[0]!.style.getPropertyValue('--dock-group-width')).toBe(baseline.splits[0]!.box.width);
    expect(splits[0]!.style.getPropertyValue('--dock-group-height')).toBe(baseline.splits[0]!.box.height);
  });

  it('marks the outermost horizontal split when minimums exceed the measured width', async () => {
    const layout = row([50, 50], group(['a']), group(['b']));
    const { container } = mountDock({ layout, ids: ['a', 'b'], props: { minPanelSize: { width: 220, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);

    const splits = [...container.querySelectorAll<HTMLElement>('[data-dock-split]')];
    expect(splits).toHaveLength(1);
    expect(splits[0]!.hasAttribute('data-dock-scrolls')).toBe(true);
    expect(splits[0]!.className).toContain('scrollbar-panel');
  });

  it('marks only the nested horizontal split inside a column, not the column itself', async () => {
    const layout = column([40, 60], group(['a']), row([50, 50], group(['b']), group(['c'])));
    const { container } = mountDock({ layout, ids: ['a', 'b', 'c'], props: { minPanelSize: { width: 220, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(306, 500);

    const splits = [...container.querySelectorAll<HTMLElement>('[data-dock-split]')];
    expect(splits).toHaveLength(2);
    // Outer column split does not scroll horizontally; inner horizontal split does.
    expect(splits[0]!.hasAttribute('data-dock-scrolls')).toBe(false);
    expect(splits[1]!.hasAttribute('data-dock-scrolls')).toBe(true);
  });

  it('sets no flag for floating-only groups, maximized view, or one-group narrow display', async () => {
    const layout = row([50, 50], group(['a']), group(['b']));
    const { container, controls } = mountDock({
      layout,
      ids: ['a', 'b'],
      props: { minPanelSize: { width: 220, height: 150 } },
    });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);
    expect(container.querySelectorAll('[data-dock-scrolls]')).toHaveLength(1);

    // Maximized: expanded split is display:contents and must not carry data-dock-scrolls.
    controls.setMaximized('a');
    expect(container.querySelectorAll('[data-dock-scrolls]')).toHaveLength(0);
    controls.setMaximized(null);
    expect(container.querySelectorAll('[data-dock-scrolls]')).toHaveLength(1);

    cleanup();

    // One-group narrow display and floating-only layer: no horizontal split carries data-dock-scrolls.
    const panels = ['a', 'b'].map(id => ({ id, title: `패널 ${id}`, render: () => <div>{id}</div> }));
    const narrow = render(
      <I18nProvider>
        <DockLayoutBase
          panels={panels}
          layout={fitFixture(layout)}
          onEdit={() => {}}
          label="테스트 배치"
          separatorLabel={({ dir, before, after }) => `${dir}:${before.join(',')}|${after.join(',')}`}
          minPanelSize={{ width: 220, height: 150 }}
          narrow
          floating={{
            panels: [{ panelId: 'b', x: 10, y: 10, width: 240, height: 200 }],
            onDismissPeek: () => {},
          }}
        />
      </I18nProvider>,
    );
    await screen.findByRole('tab', { name: '패널 a' });
    observer.resize(306, 400);
    expect(narrow.container.querySelectorAll('[data-dock-scrolls]')).toHaveLength(0);
    expect(narrow.container.querySelector('[data-dock-floats]')).not.toBeNull();
  });

  it('announces locked separator bounds (min === now === max) on an overflowing horizontal split', async () => {
    const layout = row([50, 50], group(['a']), group(['b']));
    mountDock({ layout, ids: ['a', 'b'], props: { minPanelSize: { width: 220, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);

    const separator = await screen.findByRole('separator');
    const min = Number(separator.getAttribute('aria-valuemin'));
    const now = Number(separator.getAttribute('aria-valuenow'));
    const max = Number(separator.getAttribute('aria-valuemax'));
    expect(min).toBe(now);
    expect(max).toBe(now);
  });
});

describe('measureDock scrollbar height and scroll offset', () => {
  it('subtracts scrollbarHeight from children and nested column splits inside a scrolling horizontal split', () => {
    const layout = fitFixture(row([50, 50], group(['a']), column([50, 50], group(['b']), group(['c']))));
    const geometry = dockGeometry(layout, panelMap(['a', 'b', 'c']), { width: 220, height: 100 });

    const withoutBar = measureDock(geometry, { width: 306, height: 400 });
    const withBar = measureDock(geometry, { width: 306, height: 400 }, { scrollbarHeight: 12 });

    expect(withBar.splits[0]!.scrolls).toBe(true);
    expect(withBar.groups[0]!.box.height).toBe(withoutBar.groups[0]!.box.height - 12);
    // Nested column tracks sum to height - scrollbarHeight.
    const nestedColumn = withBar.splits[1]!;
    expect(nestedColumn.axis).toBe('height');
    expect(nestedColumn.tracks[0]! + nestedColumn.tracks[1]!).toBe(388);
    expect(withBar.groups[1]!.box.height + withBar.groups[2]!.box.height + 8).toBe(388);

    // A line that fits does not subtract scrollbarHeight.
    const fits = measureDock(geometry, { width: 600, height: 400 }, { scrollbarHeight: 12 });
    expect(fits.splits[0]!.scrolls).toBe(false);
    expect(fits.groups[0]!.box.height).toBe(400);
  });

  it('subtracts the line scrollLeft clamped to the projected line max scroll range', () => {
    const layout = fitFixture(row([50, 50], group(['a']), group(['b'])));
    const geometry = dockGeometry(layout, panelMap(['a', 'b']), { width: 220, height: 150 });
    // Total width = 440, view width = 306 => max scroll = 134.
    const scrolled = measureDock(geometry, { width: 306, height: 400 }, {
      scrollLeft: new Map([['root', 100]]),
    });
    expect(scrolled.groups[0]!.box.x).toBe(-100);
    expect(scrolled.groups[1]!.box.x).toBe(124);

    // Scroll larger than maxScroll (134) clamps to 134.
    const clamped = measureDock(geometry, { width: 306, height: 400 }, {
      scrollLeft: new Map([['root', 500]]),
    });
    expect(clamped.groups[0]!.box.x).toBe(-134);
    expect(clamped.groups[1]!.box.x).toBe(90);
  });
});

describe('drag target clipping outside visible line', () => {
  it('rejects drop targets outside the visible clip box of a scrolling line', () => {
    const clip = { x: 0, y: 0, width: 306, height: 400 };
    const geometry = {
      bounds: { x: 0, y: 0, width: 600, height: 400 },
      floating: [],
      groups: [
        {
          box: { x: 0, y: 0, width: 220, height: 400 },
          header: { x: 0, y: 0, width: 220, height: 40 },
          tabs: [{ id: 'a', box: { x: 0, y: 0, width: 100, height: 40 } }],
          clip,
        },
        {
          box: { x: 228, y: 0, width: 220, height: 400 },
          header: { x: 228, y: 0, width: 220, height: 40 },
          tabs: [{ id: 'b', box: { x: 228, y: 0, width: 100, height: 40 } }],
          clip,
        },
      ],
    };
    // Inside clip (x=260) hits group b.
    expect(moveTarget({ x: 260, y: 200 }, geometry, 'a')).not.toBeNull();
    // Outside clip (x=350, still inside group b's unclipped box [228, 448]) is no target.
    expect(moveTarget({ x: 350, y: 200 }, geometry, 'a')).toBeNull();
  });
});

describe('horizontal scroll restore across maximize', () => {
  it('restores scrollLeft after exiting maximize', async () => {
    const layout = row([50, 50], group(['a']), group(['b']));
    const { container, controls } = mountDock({ layout, ids: ['a', 'b'], props: { minPanelSize: { width: 220, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);

    const split = container.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
    expect(split).not.toBeNull();
    split.scrollLeft = 120;
    fireEvent.scroll(split);

    controls.setMaximized('a');
    // Simulates browser resetting scrollLeft on display: contents.
    split.scrollLeft = 0;

    controls.setMaximized(null);
    const restored = container.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
    expect(restored.scrollLeft).toBe(120);
  });
});

describe('revealDockGroup horizontal reveal', () => {
  it('reveals the whole group when cut, aligns left edge when wider than view, and keeps scroll on recovery when already in view', () => {
    const scroller = document.createElement('div');
    scroller.setAttribute('data-dock-scrolls', '');
    const groupEl = document.createElement('div');
    groupEl.setAttribute('data-dock-group', 'g1');
    scroller.append(groupEl);
    document.body.append(scroller);

    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 306 });
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 600 });
    Object.defineProperty(scroller, 'clientLeft', { configurable: true, value: 0 });
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      left: 0, right: 306, top: 0, bottom: 400, width: 306, height: 400, x: 0, y: 0, toJSON: () => ({}),
    });

    // Cut on the right: [200, 420] inside [0, 306] -> scrollLeft increases by 114.
    scroller.scrollLeft = 0;
    const groupRect = vi.spyOn(groupEl, 'getBoundingClientRect').mockReturnValue({
      left: 200, right: 420, top: 0, bottom: 400, width: 220, height: 400, x: 200, y: 0, toJSON: () => ({}),
    });
    revealDockGroup(groupEl);
    expect(scroller.scrollLeft).toBe(114);

    // Already in view: [40, 260] inside [0, 306] -> recovery focus does not move scrollLeft.
    scroller.scrollLeft = 80;
    groupRect.mockReturnValue({
      left: 40, right: 260, top: 0, bottom: 400, width: 220, height: 400, x: 40, y: 0, toJSON: () => ({}),
    });
    programmaticFocus(() => { revealDockGroup(groupEl); }, 'recovery');
    expect(scroller.scrollLeft).toBe(80);

    // Wider than view: [150, 550] (width 400 > 306) -> aligns left edge (+150).
    scroller.scrollLeft = 0;
    groupRect.mockReturnValue({
      left: 150, right: 550, top: 0, bottom: 400, width: 400, height: 400, x: 150, y: 0, toJSON: () => ({}),
    });
    revealDockGroup(groupEl);
    expect(scroller.scrollLeft).toBe(150);

    scroller.remove();
  });

  it('reveals on keyboard focus (:focus-visible) and tab click, but not on pointer focus', async () => {
    const layout = row([50, 50], group(['a']), group(['b']));
    const { container } = mountDock({ layout, ids: ['a', 'b'], props: { minPanelSize: { width: 220, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);

    const scroller = container.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
    const lastGroup = scroller.querySelectorAll<HTMLElement>('[data-dock-group]')[1]!;
    const lastTab = lastGroup.querySelector<HTMLElement>('[role="tab"]')!;
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 306 });
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 448 });
    Object.defineProperty(scroller, 'clientLeft', { configurable: true, value: 0 });
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      left: 0, right: 306, top: 0, bottom: 400, width: 306, height: 400, x: 0, y: 0, toJSON: () => ({}),
    });
    vi.spyOn(lastGroup, 'getBoundingClientRect').mockReturnValue({
      left: 228, right: 448, top: 0, bottom: 400, width: 220, height: 400, x: 228, y: 0, toJSON: () => ({}),
    });

    // Pointer focus (:focus-visible = false) must not move scrollLeft.
    const nativeMatches = Element.prototype.matches;
    const matchesSpy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      if (selector === ':focus-visible') return false;
      return nativeMatches.call(this, selector);
    });
    scroller.scrollLeft = 0;
    fireEvent.focus(lastTab);
    expect(scroller.scrollLeft).toBe(0);

    // Choosing a tab (click) reveals its group after release.
    fireEvent.click(lastTab);
    expect(scroller.scrollLeft).toBe(142);

    // Keyboard focus (:focus-visible = true) reveals the group.
    matchesSpy.mockImplementation(function (this: Element, selector: string) {
      if (selector === ':focus-visible') return true;
      return nativeMatches.call(this, selector);
    });
    scroller.scrollLeft = 0;
    fireEvent.focus(lastTab);
    expect(scroller.scrollLeft).toBe(142);
  });

  it.each(['mouse', 'touch', 'pen'] as const)(
    'does not move the scrolling line when a %s press focuses a text field matching :focus-visible, and still reveals on Tab after release',
    async pointerType => {
      const layout = row([50, 50], group(['a']), group(['b']));
      const panels = [
        { id: 'a', title: '패널 a', render: () => <button type="button">앞 버튼</button> },
        { id: 'b', title: '패널 b', render: () => <input type="text" aria-label="패널 b 검색" /> },
      ];
      const { container } = render(
        <I18nProvider>
          <DockLayoutBase
            panels={panels}
            layout={fitFixture(layout)}
            onEdit={() => {}}
            label="테스트 배치"
            separatorLabel={({ dir, before, after }) => `${dir}:${before.join(',')}|${after.join(',')}`}
            minPanelSize={{ width: 220, height: 150 }}
          />
        </I18nProvider>,
      );
      await screen.findAllByRole('tab');
      observer.resize(306, 400);

      const scroller = container.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
      const lastGroup = scroller.querySelectorAll<HTMLElement>('[data-dock-group]')[1]!;
      const input = screen.getByRole('textbox', { name: '패널 b 검색' });
      Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 306 });
      Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 448 });
      Object.defineProperty(scroller, 'clientLeft', { configurable: true, value: 0 });
      vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
        left: 0, right: 306, top: 0, bottom: 400, width: 306, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });
      vi.spyOn(lastGroup, 'getBoundingClientRect').mockReturnValue({
        left: 228, right: 448, top: 0, bottom: 400, width: 220, height: 400, x: 228, y: 0, toJSON: () => ({}),
      });

      // Browsers match :focus-visible on text inputs even when focused by a pointer press.
      const nativeMatches = Element.prototype.matches;
      vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
        if (selector === ':focus-visible') return true;
        return nativeMatches.call(this, selector);
      });

      const pointerEvent = (type: string) => Object.assign(
        new MouseEvent(type, { bubbles: true }),
        { pointerId: 7, pointerType, isPrimary: true },
      );
      scroller.scrollLeft = 0;
      input.dispatchEvent(pointerEvent('pointerdown'));
      fireEvent.focus(input);
      expect(scroller.scrollLeft).toBe(0);

      window.dispatchEvent(pointerEvent('pointerup'));
      fireEvent.click(input);
      expect(scroller.scrollLeft).toBe(0);

      // Tab into the same field after release reveals the group.
      fireEvent.blur(input);
      fireEvent.focus(input);
      expect(scroller.scrollLeft).toBe(142);
    },
  );

  it.each(['pointercancel', 'window-blur'] as const)(
    'ends the press guard on %s so a later Tab into the text field reveals the group',
    async endKind => {
      const layout = row([50, 50], group(['a']), group(['b']));
      const panels = [
        { id: 'a', title: '패널 a', render: () => <button type="button">앞 버튼</button> },
        { id: 'b', title: '패널 b', render: () => <input type="text" aria-label="패널 b 검색" /> },
      ];
      const { container } = render(
        <I18nProvider>
          <DockLayoutBase
            panels={panels}
            layout={fitFixture(layout)}
            onEdit={() => {}}
            label="테스트 배치"
            separatorLabel={({ dir, before, after }) => `${dir}:${before.join(',')}|${after.join(',')}`}
            minPanelSize={{ width: 220, height: 150 }}
          />
        </I18nProvider>,
      );
      await screen.findAllByRole('tab');
      observer.resize(306, 400);

      const scroller = container.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
      const lastGroup = scroller.querySelectorAll<HTMLElement>('[data-dock-group]')[1]!;
      const input = screen.getByRole('textbox', { name: '패널 b 검색' });
      Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 306 });
      Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 448 });
      Object.defineProperty(scroller, 'clientLeft', { configurable: true, value: 0 });
      vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
        left: 0, right: 306, top: 0, bottom: 400, width: 306, height: 400, x: 0, y: 0, toJSON: () => ({}),
      });
      vi.spyOn(lastGroup, 'getBoundingClientRect').mockReturnValue({
        left: 228, right: 448, top: 0, bottom: 400, width: 220, height: 400, x: 228, y: 0, toJSON: () => ({}),
      });

      const nativeMatches = Element.prototype.matches;
      vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
        if (selector === ':focus-visible') return true;
        return nativeMatches.call(this, selector);
      });

      const pointerEvent = (type: string) => Object.assign(
        new MouseEvent(type, { bubbles: true }),
        { pointerId: 9, pointerType: 'touch', isPrimary: true },
      );
      scroller.scrollLeft = 0;
      input.dispatchEvent(pointerEvent('pointerdown'));
      fireEvent.focus(input);
      expect(scroller.scrollLeft).toBe(0);

      if (endKind === 'pointercancel') {
        window.dispatchEvent(pointerEvent('pointercancel'));
      } else {
        window.dispatchEvent(new Event('blur'));
      }

      fireEvent.blur(input);
      fireEvent.focus(input);
      expect(scroller.scrollLeft).toBe(142);
    },
  );

  it('clears the active press guard on unmount', async () => {
    const layout = row([50, 50], group(['a']), group(['b']));
    const panels = [
      { id: 'a', title: '패널 a', render: () => <button type="button">앞 버튼</button> },
      { id: 'b', title: '패널 b', render: () => <input type="text" aria-label="패널 b 검색" /> },
    ];
    const { container, unmount } = render(
      <I18nProvider>
        <DockLayoutBase
          panels={panels}
          layout={fitFixture(layout)}
          onEdit={() => {}}
          label="테스트 배치"
          separatorLabel={({ dir, before, after }) => `${dir}:${before.join(',')}|${after.join(',')}`}
          minPanelSize={{ width: 220, height: 150 }}
        />
      </I18nProvider>,
    );
    await screen.findAllByRole('tab');
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const input = screen.getByRole('textbox', { name: '패널 b 검색' });
    input.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerId: 11, pointerType: 'mouse', isPrimary: true }));
    expect(hasPressedPointer(root)).toBe(true);
    unmount();
    expect(hasPressedPointer(root)).toBe(false);
  });
});
