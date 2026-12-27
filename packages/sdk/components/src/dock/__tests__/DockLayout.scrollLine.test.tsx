// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { readFileSync } from 'node:fs';
import { DockLayoutBase } from '../DockLayout';
import { dockGeometry, drawDock, drawnLayout, measureDock } from '../layoutGeometry';
import { moveTarget } from '../dockMoveGeometry';
import { revealDockGroup } from '../../visibleArea';
import { hasPressedPointer, holdPointer } from '../../workspace/pointerOwner';
import { programmaticFocus } from '../programmaticFocus';
import { column, fitFixture, group, installResizeObserver, mountDock, row, stackFixture } from './harness';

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

function contact(target: HTMLElement | Window, type: string, pointerId = 13, pointerType = 'mouse', buttons = 0) {
  fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, buttons, detail: type === 'click' ? 1 : 0 }), {
    pointerId, pointerType, isPrimary: true,
  }));
}

function mousePress(target: HTMLElement, type = 'pointerdown') {
  contact(target, type, 13, 'mouse', type === 'pointerdown' ? 1 : 0);
}

function mockScrollLine(scroller: HTMLElement) {
  Object.defineProperties(scroller, { clientWidth: { value: 306 }, scrollWidth: { value: 600 } });
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 306, 400));
  const nativeRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.parentElement === scroller && this.hasAttribute('data-dock-group')) {
      const first = this.querySelector('[data-tab-panel-id]')?.getAttribute('data-tab-panel-id');
      return new DOMRect((first === 'a' ? 0 : 324) - scroller.scrollLeft, 0, 220, 400);
    }
    return nativeRect.call(this);
  });
}

describe('scrolling dock interactions', () => {
  const twoGroups = row([30, 70], group(['a']), group(['b', 'c']));
  const panels = ['a', 'b', 'c'].map(id => ({ id, title: id, render: () => null }));
  const minimum = { width: 220, height: 150 };

  it('reveals a cold request after the first measurement in StrictMode', async () => {
    const late = installResizeObserver({ deferred: true });
    try {
      const view = render(<StrictMode><I18nProvider>
        <DockLayoutBase panels={panels} layout={fitFixture(twoGroups)} reveal={{ panelId: 'b', seq: 1 }}
          label="배치" separatorLabel={() => '경계'} onEdit={() => {}} minPanelSize={minimum} />
      </I18nProvider></StrictMode>);
      await screen.findAllByRole('tab');
      const line = view.container.querySelector<HTMLElement>('[data-dock-line]')!;
      mockScrollLine(line);
      expect(line).not.toHaveAttribute('data-dock-scrolls');
      late.resize(306, 400);
      expect(line).toHaveAttribute('data-dock-scrolls');
      expect(line.scrollLeft).toBe(238);
    } finally { late.restore(); }
  });

  it.each([false, true])('waits for the restored line to be measured (new request: %s)', async requested => {
    const layout = fitFixture(twoGroups);
    const dock = (maximizedPanelId: string | null, request = false, width = 220) => <I18nProvider>
      <DockLayoutBase panels={panels} layout={layout} maximizedPanelId={maximizedPanelId}
        reveal={request ? { panelId: 'b', seq: 1 } : null} label="배치" separatorLabel={() => '경계'} onEdit={() => {}} minPanelSize={{ ...minimum, width }} />
    </I18nProvider>;
    const view = render(dock(null));
    await screen.findAllByRole('tab');
    observer.resize(400, 400);
    const line = view.container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    const root = line.closest<HTMLElement>('[data-dock-layout]')!;
    mockScrollLine(line);
    line.scrollLeft = 120;
    fireEvent.scroll(line);
    view.rerender(dock('a'));
    line.scrollLeft = 0;
    Object.defineProperty(root, 'clientWidth', { value: 306 });
    view.rerender(dock(null, requested, 180));
    expect(line).not.toHaveAttribute('data-dock-scrolls');
    observer.resize(306, 400);
    expect(line).toHaveAttribute('data-dock-scrolls');
    expect(line.scrollLeft).toBe(requested ? 238 : 120);
  });

  it.each(['another contact', 'a rebuilt group'])('keeps the tab press through %s', async change => {
    const { calls, controls } = mountDock({ layout: twoGroups, ids: ['a', 'b', 'c', 'd'], props: { minPanelSize: minimum },
      inner: id => id === 'a' ? <button type="button">다른 동작</button> : null,
    });
    const from = await screen.findByRole('tab', { name: '패널 c' });
    observer.resize(306, 400);
    mousePress(from);
    if (change === 'another contact') {
      const action = screen.getByRole('button', { name: '다른 동작' });
      contact(action, 'pointerdown', 42, 'touch', 1);
      contact(action, 'pointerup', 42, 'touch');
      contact(action, 'click', 42, 'touch');
    } else {
      controls.setLayout(row([30, 70], group(['a']), group(['b', 'c', 'd'])));
    }
    const to = screen.getByRole('tab', { name: '패널 c' });
    mousePress(to, 'pointerup');
    contact(to, 'click');
    expect(calls.activate).toEqual(['c']);
  });

  it('keeps the right group in view when its active tab is hidden', async () => {
    const { container, controls } = mountDock({
      layout: row([30, 70], group(['a']), group(['b', 'c'], 'c')), props: { minPanelSize: minimum },
    });
    await screen.findByRole('tab', { name: '패널 c', selected: true });
    observer.resize(306, 400);
    controls.setTitleSuffix(' 갱신');
    const line = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(line);
    line.scrollLeft = 238;
    fireEvent.scroll(line);
    controls.setLayout(row([30, 70], group(['a']), group(['b'])));
    expect(screen.getByRole('tab', { name: '패널 b 갱신', selected: true })).toBeVisible();
    expect(container.querySelector<HTMLElement>('[data-dock-scrolls]')?.scrollLeft).toBe(238);
  });

  it('refreshes nested separator limits after the horizontal scrollbar changes size', async () => {
    let thickness = 12;
    const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!.get!;
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-dock-scrollbar-probe')) return 50;
      if (this.hasAttribute('data-dock-scrolls')) return 400;
      return offsetHeight.call(this);
    });
    const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!.get!;
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      if (this.hasAttribute('data-dock-scrollbar-probe')) return 50 - thickness;
      if (this.hasAttribute('data-dock-scrolls')) return 400 - thickness;
      return clientHeight.call(this);
    });
    mountDock({ layout: row([30, 70], group(['a']), column([50, 50], group(['b']), group(['c']))), props: { minPanelSize: minimum } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);
    const separator = screen.getByRole('separator', { name: 'column:b|c' });
    const before = Number(separator.getAttribute('aria-valuemax'));
    thickness = 32;
    observer.resize(305, 400);
    expect(Number(separator.getAttribute('aria-valuemax'))).toBeLessThan(before);
  });

  it.each([306, 800])('activates a mouse tab at the expected time at %ipx', async width => {
    const { calls } = mountDock({ layout: twoGroups, props: { minPanelSize: { width: 220, height: 150 } } });
    const tab = await screen.findByRole('tab', { name: '패널 c' });
    observer.resize(width, 400);
    mousePress(tab);
    expect(calls.activate).toEqual(width === 306 ? [] : ['c']);
    mousePress(tab, 'pointerup');
    contact(tab, 'click');
    expect(calls.activate).toEqual(['c']);
  });

  it('does not edit a locked separator with any of its resize keys', async () => {
    const { calls } = mountDock({ layout: twoGroups, props: { minPanelSize: { width: 220, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);
    const separator = screen.getByRole('separator', { name: 'row:a|b,c' });
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) fireEvent.keyDown(separator, { key });
    expect(calls.layout).toEqual([]);
  });

  it('reads a new reveal on maximize exit before restoring scroll or focus', async () => {
    const panels = ['a', 'b', 'c'].map(id => ({ id, title: id, render: () => null }));
    const dock = (maximizedPanelId: string | null, reveal?: { panelId: string; seq: number }) => <I18nProvider>
      <DockLayoutBase panels={panels} layout={fitFixture(twoGroups)} maximizedPanelId={maximizedPanelId} reveal={reveal}
        onEdit={() => {}} label="배치" separatorLabel={() => '경계'} minPanelSize={{ width: 220, height: 150 }} />
    </I18nProvider>;
    const view = render(dock(null));
    await screen.findByRole('tab', { name: 'a' });
    observer.resize(306, 400);
    const split = view.container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(split);
    split.scrollLeft = 120;
    fireEvent.scroll(split);
    view.rerender(dock('a'));
    split.scrollLeft = 0;
    view.rerender(dock(null, { panelId: 'b', seq: 1 }));
    expect(split.scrollLeft).toBe(238);
    expect(document.activeElement === screen.getByRole('tab', { name: 'a' })).toBe(false);
  });

  it.each(['mouse', 'touch', 'pen'])('reveals the destination after a %s drop in Stack mode', async pointerType => {
    const before = stackFixture(row([30, 70], group(['a', 'c']), group(['b'])));
    const after = stackFixture(row([30, 70], group(['a']), group(['b', 'c'], 'c')));
    const panels = ['a', 'b', 'c'].map(id => ({ id, title: id, render: () => null }));
    const dropped = vi.fn();
    function Stack() {
      const [layout, setLayout] = useState(before);
      return <DockLayoutBase panels={panels} layout={layout} label="배치" separatorLabel={() => '경계'}
        minPanelSize={{ width: 220, height: 150 }} rows={{ heights: [400], minimums: [150], maximum: 600 }}
        onEdit={edit => { if (edit.kind === 'drop') { dropped(edit); setLayout(after); } }} />;
    }
    const { container } = render(<I18nProvider><Stack /></I18nProvider>);
    const from = await screen.findByRole('tab', { name: 'c' });
    observer.resize(306, 400);
    const split = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(split);
    const target = screen.getByRole('tab', { name: 'b' });
    if (pointerType === 'mouse') {
      mousePress(from);
      expect(from).toHaveAttribute('aria-selected', 'false');
      fireEvent.dragStart(from);
      mousePress(from, 'pointercancel');
      fireEvent.drop(target);
    } else {
      const hitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target });
      const pointer = (type: string, target: HTMLElement | Window, clientX: number) => fireEvent(target,
        Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX }), {
          pointerId: 13, pointerType, isPrimary: true,
        }));
      try {
        pointer('pointerdown', from, 50);
        pointer('pointermove', window, 280);
        pointer('pointerup', window, 280);
      } finally {
        if (hitTest) Object.defineProperty(document, 'elementFromPoint', hitTest);
        else Reflect.deleteProperty(document, 'elementFromPoint');
      }
    }
    expect(dropped).toHaveBeenCalledWith(expect.objectContaining({ panels: ['c'], target: { panelId: 'b', position: 'center' } }));
    expect(screen.getByRole('tab', { name: 'c', selected: true })).toBeVisible();
    expect(split.scrollLeft).toBe(238);
  });

  it.each([false, true])('reveals only a committed drop after a second contact ends (accepted: %s)', async accepted => {
    const before = stackFixture(row([30, 70], group(['a']), group(['b', 'c'], 'c')));
    const after = stackFixture(row([30, 70], group(['a', 'c'], 'c'), group(['b'])));
    const dropped = vi.fn();
    function Stack() {
      const [layout, setLayout] = useState(before);
      return <DockLayoutBase panels={panels} layout={layout} label="배치" separatorLabel={() => '경계'} minPanelSize={minimum}
        rows={{ heights: [400], minimums: [150], maximum: 600 }}
        onEdit={edit => { if (edit.kind === 'drop') { dropped(edit); if (accepted) setLayout(after); } }} />;
    }
    const view = render(<I18nProvider><Stack /></I18nProvider>);
    const from = await screen.findByRole('tab', { name: 'c' });
    observer.resize(306, 400);
    const line = view.container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(line);
    // The source is clipped in the refused case. The accepted move needs a scroll from the other end.
    line.scrollLeft = accepted ? 238 : 0;
    const target = screen.getByRole('tab', { name: 'a' });
    mousePress(from);
    fireEvent.dragStart(from);
    mousePress(from, 'pointercancel');
    if (accepted) contact(line, 'pointerdown', 42, 'touch', 1);
    fireEvent.drop(target);
    expect(dropped).toHaveBeenCalledWith(expect.objectContaining({ panels: ['c'], target: { panelId: 'a', position: 'center' } }));
    expect(line.scrollLeft).toBe(accepted ? 238 : 0);
    contact(window, 'pointerup', 42, 'touch');
    expect(line.scrollLeft).toBe(0);
  });

  it('does not restore a saved position to a different line at the same path', async () => {
    const { container, controls } = mountDock({ layout: twoGroups, ids: ['a', 'b', 'c', 'd'], props: { minPanelSize: { width: 220, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);
    const split = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    split.scrollLeft = 120;
    fireEvent.scroll(split);
    controls.setMaximized('a');
    split.scrollLeft = 0;
    controls.setLayout(row([30, 70], group(['a']), group(['d'])));
    controls.setMaximized(null);
    expect(split.scrollLeft).toBe(0);
  });

  it.each(['buttonless move', 'primary replacement', 'layoutScope', 'gestureScope'] as const)('recovers a press on %s and keeps asynchronous reveal still during the press', async end => {
    const panels = ['a', 'b', 'c'].map(id => ({ id, title: id, render: () => null }));
    const layout = fitFixture(twoGroups);
    const scope = {};
    const dock = (switched: boolean) => <I18nProvider>
      <DockLayoutBase panels={panels} layout={layout} onEdit={() => {}} label="배치" separatorLabel={() => '경계'}
        minPanelSize={{ width: 220, height: 150 }}
        layoutScope={switched && end === 'layoutScope' ? 'other' : 'initial'}
        gestureScope={switched && end === 'gestureScope' ? undefined : scope} />
    </I18nProvider>;
    const view = render(dock(false));
    const tab = await screen.findByRole('tab', { name: 'b' });
    observer.resize(306, 400);
    const split = view.container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(split);
    mousePress(tab);
    revealDockGroup(tab);
    const held = split.scrollLeft;
    if (end === 'buttonless move' || end === 'primary replacement') {
      const root = split.closest<HTMLElement>('[data-dock-layout]')!;
      const release = end === 'buttonless move' ? holdPointer(root) : undefined;
      contact(tab, 'lostpointercapture', 13, 'mouse', 1);
      release?.();
      revealDockGroup(tab);
      expect(split.scrollLeft).toBe(0);
      if (end === 'buttonless move') contact(window, 'pointermove');
      else {
        contact(tab, 'pointerdown', 14, 'mouse', 1);
        contact(window, 'pointerup', 14);
      }
    }
    else {
      if (end === 'layoutScope') split.scrollLeft = 120;
      view.rerender(dock(true));
      expect(split.scrollLeft).toBe(0);
    }
    split.scrollLeft = 0;
    revealDockGroup(tab);
    expect({ held, released: split.scrollLeft }).toEqual({ held: 0, released: 238 });
  });

  it('reveals a nested dock tab only in its own line', async () => {
    const innerPanels = ['x', 'y'].map(id => ({ id, title: id, render: () => null }));
    const { container } = mountDock({ layout: twoGroups, props: { minPanelSize: { width: 220, height: 150 } },
      inner: id => id === 'b' ? <DockLayoutBase panels={innerPanels} layout={fitFixture(group(['x', 'y']))}
        label="안쪽 배치" separatorLabel={() => '경계'} onEdit={() => {}} /> : null,
    });
    const inner = await screen.findByRole('tab', { name: 'x' });
    observer.resize(306, 400);
    const split = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(split);
    vi.spyOn(inner.closest('[data-dock-group]')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(324, 0, 220, 400));
    revealDockGroup(inner);
    expect(split.scrollLeft).toBe(0);
  });

  it('does not reveal when clicking an action inside a tab', async () => {
    const { container } = mountDock({ layout: twoGroups, props: {
      minPanelSize: { width: 220, height: 150 },
      renderTab: id => id === 'b' ? <button type="button">패널 닫기</button> : null,
    } });
    const button = await screen.findByRole('button', { name: '패널 닫기' });
    observer.resize(306, 400);
    const split = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(split);
    fireEvent.click(button);
    expect(split.scrollLeft).toBe(0);
  });

  it('ignores a release click retargeted from an embedded action to its tab', async () => {
    const { calls, container } = mountDock({ layout: twoGroups, props: {
      minPanelSize: minimum, renderTab: id => id === 'c' ? <button type="button">패널 닫기</button> : null,
    } });
    const button = await screen.findByRole('button', { name: '패널 닫기' });
    observer.resize(306, 400);
    const line = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(line);
    const tab = button.closest<HTMLElement>('[role="tab"]')!;
    mousePress(button);
    mousePress(tab, 'pointerup');
    contact(tab, 'click');
    expect(calls.activate).toEqual([]);
    expect(line.scrollLeft).toBe(0);
  });

  it('aligns the clipped left edge of an oversized group only on explicit reveal', () => {
    const split = document.createElement('div');
    split.dataset.dockScrolls = '';
    const group = document.createElement('div');
    group.dataset.dockGroup = '';
    split.append(group);
    mockScrollLine(split);
    split.scrollLeft = 100;
    vi.spyOn(group, 'getBoundingClientRect').mockReturnValue(new DOMRect(-10, 0, 316, 400));
    revealDockGroup(group, { recovery: true });
    expect(split.scrollLeft).toBe(100);
    revealDockGroup(group);
    expect(split.scrollLeft).toBe(90);
  });

  it('clamps projection to the right edge of nested tracks drawn outside their allocated width', () => {
    const tree = fitFixture(row([50, 50], group(['a']), column([50, 50], group(['b']), row([50, 50], group(['c']), group(['d'])))));
    const geometry = dockGeometry(tree, panelMap(['a', 'b', 'c', 'd'], 100), { width: 100, height: 100 });
    const { groups } = measureDock(geometry, { width: 250, height: 400 }, { scrollLeft: new Map([['root', 100]]) });
    const last = groups.at(-1)!.box;
    expect(last.x + last.width).toBe(250);
  });
});

it('keeps a nested column reachable when its minimum height exceeds the line client height', () => {
  const geometry = dockGeometry(
    fitFixture(row([50, 50], group(['a']), column([50, 50], group(['b']), group(['c'])))),
    panelMap(['a', 'b', 'c']), { width: 220, height: 200 },
  );
  const viewport = { width: 306, height: 400 };
  const end = measureDock(geometry, viewport, { scrollbarHeight: 12 }).groups.at(-1)!.box;
  expect(end.y + end.height).toBe(400);
  const scrolled = measureDock(geometry, viewport, {
    scrollbarHeight: 12,
    scrollbarWidth: 12,
    lineScroll: new Map([[JSON.stringify(['root', ['a', 'b', 'c']]), { left: 500, top: 500 }]]),
  }).groups.at(-1)!.box;
  expect(scrolled.x + scrolled.width).toBe(294);
  expect(scrolled.y + scrolled.height).toBe(388);
  expect(readFileSync(`${process.cwd()}/src/dock/dock.css`, 'utf8')).toMatch(/\[data-dock-split\]\[data-dock-scrolls\] \{[^}]*overflow-y: auto/);
});
