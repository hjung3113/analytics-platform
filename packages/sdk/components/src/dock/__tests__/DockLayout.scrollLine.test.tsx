// @vitest-environment jsdom
import { StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { readFileSync } from 'node:fs';
import { DockLayoutBase } from '../DockLayout';
import { dockGeometry, drawDock, drawnLayout, measureDock } from '../layoutGeometry';
import { moveTarget } from '../dockMoveGeometry';
import { revealDockFocus, revealDockGroup } from '../../visibleArea';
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
      lineScroll: new Map([['root', { left: 100, top: 0 }]]),
    });
    expect(scrolled.groups[0]!.box.x).toBe(-100);
    expect(scrolled.groups[1]!.box.x).toBe(124);

    // Scroll larger than maxScroll (134) clamps to 134.
    const clamped = measureDock(geometry, { width: 306, height: 400 }, {
      lineScroll: new Map([['root', { left: 500, top: 0 }]]),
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

describe('maximize exit reveal', () => {
  it('reveals the maximized panel after exiting maximize', async () => {
    const layout = row([50, 50], group(['a']), group(['b']));
    const { container, controls } = mountDock({ layout, ids: ['a', 'b'], props: { minPanelSize: { width: 220, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);

    const split = container.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
    mockScrollLine(split);
    controls.setMaximized('b');
    split.scrollLeft = 0;

    controls.setMaximized(null);
    const restored = container.querySelector<HTMLElement>('[data-dock-split][data-dock-scrolls]')!;
    expect(restored.scrollLeft).toBe(238);
  });
});

describe('revealDockGroup horizontal reveal', () => {
  it('reveals the whole group when cut, aligns left edge when wider than view, and leaves page scroll untouched', () => {
    const page = document.createElement('div');
    page.style.overflowY = 'auto';
    page.scrollTop = 75;
    const scroller = document.createElement('div');
    scroller.setAttribute('data-dock-scrolls', '');
    scroller.scrollTop = 20;
    const groupEl = document.createElement('div');
    groupEl.setAttribute('data-dock-group', 'g1');
    scroller.append(groupEl);
    page.append(scroller);
    document.body.append(page);

    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 306 });
    Object.defineProperty(scroller, 'scrollWidth', { configurable: true, value: 600 });
    Object.defineProperty(scroller, 'clientLeft', { configurable: true, value: 0 });
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      left: 0, right: 306, top: 0, bottom: 400, width: 306, height: 400, x: 0, y: 0, toJSON: () => ({}),
    });

    // Cut on the right: [200, 420] inside [0, 306] -> scrollLeft increases by 114; vertical scrollers untouched.
    scroller.scrollLeft = 0;
    const groupRect = vi.spyOn(groupEl, 'getBoundingClientRect').mockReturnValue({
      left: 200, right: 420, top: 0, bottom: 400, width: 220, height: 400, x: 200, y: 0, toJSON: () => ({}),
    });
    revealDockGroup(groupEl);
    expect(scroller.scrollLeft).toBe(114);
    expect(scroller.scrollTop).toBe(20);
    expect(page.scrollTop).toBe(75);

    // Already in view: [40, 260] inside [0, 306] -> no movement.
    scroller.scrollLeft = 80;
    groupRect.mockReturnValue({
      left: 40, right: 260, top: 0, bottom: 400, width: 220, height: 400, x: 40, y: 0, toJSON: () => ({}),
    });
    revealDockGroup(groupEl);
    expect(scroller.scrollLeft).toBe(80);

    // Wider than view: [150, 550] (width 400 > 306) -> aligns left edge (+150).
    scroller.scrollLeft = 0;
    groupRect.mockReturnValue({
      left: 150, right: 550, top: 0, bottom: 400, width: 400, height: 400, x: 150, y: 0, toJSON: () => ({}),
    });
    revealDockGroup(groupEl);
    expect(scroller.scrollLeft).toBe(150);

    page.remove();
  });

  it('reveals on Tab keyup and tab click, but not on pointer focus or clicking a text field', async () => {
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
    const lastTab = lastGroup.querySelector<HTMLElement>('[role="tab"]')!;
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
    // The field runs past the right edge of the line, as its group does.
    vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(236, 40, 204, 24));

    // Pointer focus or clicking a text field inside the group must not move scrollLeft.
    scroller.scrollLeft = 0;
    fireEvent.focus(lastTab);
    fireEvent.focus(input);
    fireEvent.click(input);
    expect(scroller.scrollLeft).toBe(0);

    // Choosing a tab (click) reveals its group.
    fireEvent.click(lastTab);
    expect(scroller.scrollLeft).toBe(142);

    // Keyboard Tab keyup on a focused control inside the group moves the line just far enough for the control.
    scroller.scrollLeft = 0;
    scroller.style.overflowX = 'auto';
    fireEvent.keyUp(input, { key: 'Tab' });
    expect(scroller.scrollLeft).toBe(134);
  });
});

function contact(target: HTMLElement | Window, type: string, pointerId = 13, pointerType = 'mouse', buttons = 0, clientX = 0, clientY = 0) {
  fireEvent(target, Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, buttons, clientX, clientY, detail: type === 'click' ? 1 : 0 }), {
    pointerId, pointerType, isPrimary: true,
  }));
}

function mousePress(target: HTMLElement, type = 'pointerdown') {
  contact(target, type, 13, 'mouse', type === 'pointerdown' ? 1 : 0);
}

function mockScrollLine(scroller: HTMLElement) {
  Object.defineProperties(scroller, { clientWidth: { configurable: true, value: 306 }, scrollWidth: { configurable: true, value: 600 } });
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
      const line = view.container.querySelector<HTMLElement>('[data-dock-split]')!;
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
    view.rerender(dock(requested ? 'a' : 'b'));
    line.scrollLeft = 0;
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 306 });
    view.rerender(dock(null, requested, 180));
    expect(line).not.toHaveAttribute('data-dock-scrolls');
    observer.resize(306, 400);
    expect(line).toHaveAttribute('data-dock-scrolls');
    expect(line.scrollLeft).toBe(238);
  });

  it('recovers focus in the restore commit and preserves the next focus when width catches up', async () => {
    const layout = fitFixture(twoGroups);
    const dock = (maximizedPanelId: string | null) => <I18nProvider>
      <DockLayoutBase panels={panels} layout={layout} maximizedPanelId={maximizedPanelId}
        label="배치" separatorLabel={() => '경계'} onEdit={() => {}} minPanelSize={minimum} />
    </I18nProvider>;
    const view = render(dock('a'));
    await screen.findByRole('tab', { name: 'a' });
    observer.resize(400, 400);
    const root = view.container.querySelector<HTMLElement>('[data-dock-layout]')!;
    Object.defineProperty(root, 'clientWidth', { value: 306 });
    view.rerender(dock(null));
    expect(screen.getByRole('tab', { name: 'a' })).toHaveFocus();
    const next = screen.getByRole('tab', { name: 'b' });
    act(() => next.focus());
    observer.resize(306, 400);
    expect(next).toHaveFocus();
  });

  it('counts a reveal of the maximized panel before the later restore commit', async () => {
    const layout = fitFixture(twoGroups);
    const dock = (maximizedPanelId: string | null, reveal?: { panelId: string; seq: number }) => <I18nProvider>
      <DockLayoutBase panels={panels} layout={layout} maximizedPanelId={maximizedPanelId} reveal={reveal}
        label="배치" separatorLabel={() => '경계'} onEdit={() => {}} minPanelSize={minimum} />
    </I18nProvider>;
    const view = render(dock('b'));
    await screen.findByRole('tab', { name: 'b' });
    observer.resize(306, 400);
    const reveal = { panelId: 'b', seq: 1 };
    view.rerender(dock('b', reveal));
    view.rerender(dock(null, reveal));
    expect(screen.getByRole('tab', { name: 'b' })).toHaveFocus();
  });

  it('does not read live dock width on a draw with no reveal or restore', async () => {
    const { container } = mountDock({ layout: twoGroups });
    const tab = await screen.findByRole('tab', { name: '패널 a' });
    observer.resize(800, 400);
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    const width = vi.fn(() => 800);
    Object.defineProperty(root, 'clientWidth', { get: width });
    act(() => tab.focus());
    expect(width).not.toHaveBeenCalled();
  });

  it('leaves bare tab strips alone and reveals a managed Tab only on keyup', async () => {
    const { container } = mountDock({ layout: twoGroups, props: { minPanelSize: minimum } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);
    const line = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(line);
    const a = screen.getByRole('tab', { name: '패널 a' });
    const b = screen.getByRole('tab', { name: '패널 b' });
    fireEvent.click(b.closest('[role="tablist"]')!);
    expect(line.scrollLeft).toBe(0);
    act(() => a.focus());
    fireEvent.keyDown(a, { key: 'Tab' });
    if (document.activeElement !== b) {
      const previous = document.activeElement!;
      fireEvent.keyDown(previous, { key: 'Tab' });
    }
    expect(b).toHaveFocus();
    expect(line.scrollLeft).toBe(0);
    fireEvent.keyUp(b, { key: 'Tab' });
    expect(line.scrollLeft).toBe(238);
  });

  it('focuses the clipped group menu without moving the line', async () => {
    const open = vi.fn();
    const { container } = mountDock({ layout: twoGroups, props: {
      minPanelSize: minimum,
      renderGroupActions: ({ active }) => <button data-dock-group-menu aria-haspopup="dialog" onClick={open}>{active} menu</button>,
    } });
    const b = await screen.findByRole('tab', { name: '패널 b' });
    observer.resize(306, 400);
    const line = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(line);
    fireEvent.contextMenu(b);
    expect(open).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'b menu' })).toHaveFocus();
    expect(line.scrollLeft).toBe(0);
  });

  it('takes the classic scrollbar height from the probe, even when a line reports a different gutter', async () => {
    const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-dock-scrollbar-probe') ? 50 : 400;
    });
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return this.hasAttribute('data-dock-scrollbar-probe') ? 38 : 400;
    });
    mountDock({ layout: row([30, 70], group(['a']), column([50, 50], group(['b']), group(['c']))), props: { minPanelSize: minimum } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);
    expect(offsetHeight.mock.contexts.some(element => element instanceof HTMLElement && element.hasAttribute('data-dock-scrollbar-probe'))).toBe(true);
    expect(screen.getByRole('separator', { name: 'column:b|c' })).toHaveAttribute('aria-valuemax', '61');
  });

  it('clips the native landing paint at both scrollbar edges without changing the drop target', async () => {
    const { container } = mountDock({ layout: twoGroups, props: { minPanelSize: minimum } });
    const from = await screen.findByRole('tab', { name: '패널 a' });
    observer.resize(306, 400);
    const line = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(line);
    Object.defineProperty(line, 'clientHeight', { value: 388 });
    line.scrollLeft = 124;
    const target = screen.getByRole('tab', { name: '패널 b' }).closest('[data-dock-group]')!.querySelector('.dv-content-container')!;
    fireEvent.dragStart(from);
    fireEvent(target, new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 254, clientY: 220 }));
    const marker = container.querySelector<HTMLElement>('[data-dock-native-target]')!;
    expect(marker.hidden).toBe(false);
    expect(marker.style.clipPath).toBe('inset(0px 114px 12px 0px)');
    expect(marker.style.width).toBe('220px');
  });

  it('resets scrolling lines to the left end on layoutScope and scrollScope changes', async () => {
    const layout = fitFixture(twoGroups);
    const scopeA = {};
    const scopeB = {};
    const dock = (layoutScope: string, scrollScope: object) => <I18nProvider>
      <DockLayoutBase panels={panels} layout={layout} onEdit={() => {}} label="배치" separatorLabel={() => '경계'}
        minPanelSize={minimum} layoutScope={layoutScope} scrollScope={scrollScope} />
    </I18nProvider>;
    const view = render(dock('s1', scopeA));
    await screen.findAllByRole('tab');
    observer.resize(306, 400);
    const line = view.container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    line.scrollLeft = 120;
    line.scrollTop = 18;
    view.rerender(dock('s2', scopeA));
    expect(line.scrollLeft).toBe(0);
    expect(line.scrollTop).toBe(0);
    line.scrollLeft = 90;
    line.scrollTop = 12;
    view.rerender(dock('s2', scopeB));
    expect(line.scrollLeft).toBe(0);
    expect(line.scrollTop).toBe(0);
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

  it('does not edit a locked separator with any of its resize keys', async () => {
    const { calls } = mountDock({ layout: twoGroups, props: { minPanelSize: { width: 220, height: 150 } } });
    await screen.findAllByRole('tab');
    observer.resize(306, 400);
    const separator = screen.getByRole('separator', { name: 'row:a|b,c' });
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) fireEvent.keyDown(separator, { key });
    expect(calls.layout).toEqual([]);
  });

  it('reads a new reveal on maximize exit before restoring scroll or focus', async () => {
    const dock = (maximizedPanelId: string | null, reveal?: { panelId: string; seq: number }) => <I18nProvider>
      <DockLayoutBase panels={panels} layout={fitFixture(twoGroups)} maximizedPanelId={maximizedPanelId} reveal={reveal}
        onEdit={() => {}} label="배치" separatorLabel={() => '경계'} minPanelSize={{ width: 220, height: 150 }} />
    </I18nProvider>;
    const view = render(dock(null));
    await screen.findByRole('tab', { name: 'a' });
    observer.resize(306, 400);
    const split = view.container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(split);
    view.rerender(dock('a'));
    split.scrollLeft = 0;
    view.rerender(dock(null, { panelId: 'b', seq: 1 }));
    expect(split.scrollLeft).toBe(238);
    expect(document.activeElement === screen.getByRole('tab', { name: 'a' })).toBe(false);
  });

  it.each(['mouse', 'touch', 'pen'])('reveals the destination after a %s drop in Stack mode', async pointerType => {
    const before = stackFixture(row([30, 70], group(['a', 'c']), group(['b'])));
    const after = stackFixture(row([30, 70], group(['a']), group(['b', 'c'], 'c')));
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
      fireEvent.dragStart(from);
      mousePress(from, 'pointercancel');
      fireEvent.drop(target);
    } else {
      const hitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target });
      try {
        contact(from, 'pointerdown', 13, pointerType, 1, 50, 15);
        contact(window, 'pointermove', 13, pointerType, 1, 280, 15);
        contact(window, 'pointerup', 13, pointerType, 0, 280, 15);
      } finally {
        if (hitTest) Object.defineProperty(document, 'elementFromPoint', hitTest);
        else Reflect.deleteProperty(document, 'elementFromPoint');
      }
    }
    expect(dropped).toHaveBeenCalledWith(expect.objectContaining({ panels: ['c'], target: { panelId: 'b', position: 'center' } }));
    expect(screen.getByRole('tab', { name: 'c', selected: true })).toBeVisible();
    expect(split.scrollLeft).toBe(238);
  });

  it('reads the line after a wider tab chosen by an arrow key is drawn', async () => {
    function Fit() {
      const [active, setActive] = useState('a');
      return <DockLayoutBase panels={panels.map(panel => ({ ...panel, minWidth: panel.id === 'c' ? 800 : 200 }))} label="배치" separatorLabel={() => '경계'}
        layout={fitFixture(row([50, 50], group(['b']), group(['a', 'c'], active)))} minPanelSize={minimum}
        onEdit={edit => { if (edit.kind === 'activate') setActive(edit.panelId); }} />;
    }
    const { container } = render(<I18nProvider><Fit /></I18nProvider>);
    const a = await screen.findByRole('tab', { name: 'a' });
    observer.resize(900, 400);
    const line = container.querySelector<HTMLElement>('[data-dock-split]')!;
    expect(line).not.toHaveAttribute('data-dock-scrolls');
    Object.defineProperties(line, { clientWidth: { value: 900 }, scrollWidth: { value: 1000 } });
    vi.spyOn(line, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 400));
    vi.spyOn(a.closest('[data-dock-group]')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(204, 0, 796, 400));
    act(() => { a.focus(); });
    fireEvent.keyDown(a, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'c', selected: true })).toHaveFocus();
    expect(line.scrollLeft).toBe(100);
  });

  it.each([true, false])('leaves the focus where the consumer puts it while it answers an arrow key (accepts: %s)', async accepts => {
    function Fit() {
      const [active, setActive] = useState('a');
      const [answered, setAnswered] = useState(false);
      const next = useRef<HTMLButtonElement>(null);
      useLayoutEffect(() => { if (answered) next.current?.focus(); }, [answered]);
      return <><button ref={next}>다음</button>
        <DockLayoutBase panels={panels} label="배치" separatorLabel={() => '경계'} minPanelSize={minimum}
          layout={fitFixture(row([50, 50], group(['b']), group(['a', 'c'], active)))}
          onEdit={edit => { if (edit.kind !== 'activate') return; setAnswered(true); if (accepts) setActive(edit.panelId); }} /></>;
    }
    render(<I18nProvider><Fit /></I18nProvider>);
    const a = await screen.findByRole('tab', { name: 'a' });
    act(() => { a.focus(); });
    fireEvent.keyDown(a, { key: 'ArrowRight' });
    expect(screen.getByRole('button', { name: '다음' })).toHaveFocus();
  });

  it('reveals the tab chosen by an arrow key also when the answer rebuilds its group', async () => {
    function Fit() {
      const [moved, setMoved] = useState(false);
      return <DockLayoutBase panels={panels} label="배치" separatorLabel={() => '경계'} minPanelSize={minimum}
        layout={fitFixture(moved ? row([50, 50], group(['c', 'a']), group(['b'])) : row([50, 50], group(['c']), group(['a', 'b'], 'a')))}
        onEdit={edit => { if (edit.kind === 'activate') setMoved(true); }} />;
    }
    const { container } = render(<I18nProvider><Fit /></I18nProvider>);
    const a = await screen.findByRole('tab', { name: 'a' });
    observer.resize(306, 400);
    const line = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(line);
    line.scrollLeft = 0;
    act(() => { a.focus(); });
    const before = screen.getByRole('tab', { name: 'b' });
    fireEvent.keyDown(a, { key: 'ArrowRight' });
    expect(before.isConnected).toBe(false);
    expect(screen.getByRole('tab', { name: 'b', selected: true })).toBeVisible();
    expect(line.scrollLeft).toBeGreaterThan(0);
  });

  it.each(['touch', 'pen'])('moves the focus to a movable tab on a %s tap', async pointerType => {
    const layout = fitFixture(row([30, 70], group(['a']), group(['b'])));
    const { container } = render(<I18nProvider><DockLayoutBase panels={panels} layout={layout} label="배치" separatorLabel={() => '경계'}
      minPanelSize={minimum} pointerMove={{ project: () => null, scope: {} }} onEdit={() => {}} /></I18nProvider>);
    const tab = await screen.findByRole('tab', { name: 'b' });
    // The claimed press prevents the browser's own focus, so the click gives it.
    fireEvent(tab, Object.assign(new MouseEvent('click', { bubbles: true, detail: 1 }), { pointerType }));
    expect(container.ownerDocument.activeElement === tab).toBe(true);
  });

  it('selects another tab with the mouse immediately after a touch drag', async () => {
    const before = fitFixture(row([30, 70], group(['a', 'c'], 'a'), group(['b'])));
    const after = fitFixture(row([30, 70], group(['a']), group(['b', 'c'], 'c')));
    const activated: string[] = [];
    const scope = {};
    function Fit() {
      const [layout, setLayout] = useState(before);
      return <DockLayoutBase panels={panels} layout={layout} label="배치" separatorLabel={() => '경계'}
        minPanelSize={minimum} pointerMove={{ project: () => after, scope }}
        onEdit={edit => {
          if (edit.kind === 'activate') {
            activated.push(edit.panelId);
            setLayout(current => current.mode === 'fit'
              ? { mode: 'fit', root: row([30, 70], group(['a']), group(['b', 'c'], edit.panelId)) }
              : current);
          }
          if (edit.kind === 'drop') setLayout(after);
        }} />;
    }
    const { container } = render(<I18nProvider><Fit /></I18nProvider>);
    const from = await screen.findByRole('tab', { name: 'c' });
    observer.resize(306, 400);
    const split = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
    mockScrollLine(split);
    const surface = container.querySelector<HTMLElement>('[data-panel-workspace-renderer]')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 306, 400));
    const root = container.querySelector<HTMLElement>('[data-dock-layout]')!;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 306, 400));
    const groupB = split.querySelectorAll<HTMLElement>('[data-dock-group]')[1]!;
    const headerB = groupB.querySelector<HTMLElement>('.dv-tabs-and-actions-container')!;
    vi.spyOn(headerB, 'getBoundingClientRect').mockReturnValue(new DOMRect(200, 0, 106, 36));
    vi.spyOn(groupB, 'getBoundingClientRect').mockReturnValue(new DOMRect(200, 0, 220, 400));

    // Touch drag tab 'c' onto group 'b'.
    contact(from, 'pointerdown', 21, 'touch', 1, 40, 15);
    contact(window, 'pointermove', 21, 'touch', 1, 250, 15);
    contact(window, 'pointerup', 21, 'touch', 0, 250, 15);
    expect(screen.getByRole('tab', { name: 'c', selected: true })).toBeVisible();

    // Immediately select inactive tab 'b' with the mouse.
    activated.length = 0;
    const tabB = screen.getByRole('tab', { name: 'b' });
    contact(tabB, 'pointerdown', 1, 'mouse', 1, 210, 15);
    expect(activated).toEqual(['b']);
    expect(screen.getByRole('tab', { name: 'b', selected: true })).toBeVisible();
  });

  it('reveals a mouse-moved panel at once while a finger rests on the dock and another line is wheeled', async () => {
    const before = stackFixture(column(
      [50, 50],
      row([30, 70], group(['a', 'c']), group(['b'])),
      row([50, 50], group(['d']), group(['e'])),
    ));
    const after = stackFixture(column(
      [50, 50],
      row([30, 70], group(['a']), group(['b', 'c'], 'c')),
      row([50, 50], group(['d']), group(['e'])),
    ));
    const fivePanels = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, title: id, render: () => null }));
    function TwoLines() {
      const [layout, setLayout] = useState(before);
      return <DockLayoutBase panels={fivePanels} layout={layout} label="배치" separatorLabel={() => '경계'}
        minPanelSize={minimum} rows={{ heights: [400], minimums: [150], maximum: 600 }}
        onEdit={edit => { if (edit.kind === 'drop') setLayout(after); }} />;
    }
    const { container } = render(<I18nProvider><TwoLines /></I18nProvider>);
    const from = await screen.findByRole('tab', { name: 'c' });
    observer.resize(306, 400);
    const lines = [...container.querySelectorAll<HTMLElement>('[data-dock-scrolls]')];
    expect(lines).toHaveLength(2);
    const [upper, lower] = [lines[0]!, lines[1]!];
    mockScrollLine(upper);

    // A finger rests on the dock while the mouse moves tab 'c' to group 'b' and the lower line is wheeled.
    contact(lower, 'pointerdown', 42, 'touch', 1, 20, 220);
    const target = screen.getByRole('tab', { name: 'b' });
    mousePress(from);
    fireEvent.dragStart(from);
    lower.scrollLeft = 40;
    fireEvent.scroll(lower);
    fireEvent.drop(target);

    // Upper line moved at once without waiting for the touch contact to end; lower line kept its scroll.
    expect(upper.scrollLeft).toBe(238);
    expect(lower.scrollLeft).toBe(40);
    contact(window, 'pointerup', 42, 'touch');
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

  it('clamps projection to the right edge of nested tracks drawn outside their allocated width', () => {
    const tree = fitFixture(row([50, 50], group(['a']), column([50, 50], group(['b']), row([50, 50], group(['c']), group(['d'])))));
    const geometry = dockGeometry(tree, panelMap(['a', 'b', 'c', 'd'], 100), { width: 100, height: 100 });
    const { groups } = measureDock(geometry, { width: 250, height: 400 }, {
      lineScroll: new Map([['root', { left: 100, top: 0 }]]),
    });
    const last = groups.at(-1)!.box;
    expect(last.x + last.width).toBe(250);
  });

  it('keeps a fitting dock at 0 panel re-renders on resize (interactive and narrow)', async () => {
    const renders = vi.fn();
    const counted = ['a', 'b'].map(id => ({ id, title: id, render: () => { renders(); return null; } }));
    const layout = fitFixture(row([50, 50], group(['a']), group(['b'])));
    const { rerender } = render(<I18nProvider>
      <DockLayoutBase panels={counted} layout={layout} onEdit={() => {}} label="배치" separatorLabel={() => '경계'}
        minPanelSize={{ width: 200, height: 150 }} />
    </I18nProvider>);
    await screen.findAllByRole('tab');
    observer.resize(800, 500);
    const before = renders.mock.calls.length;
    observer.resize(900, 500);
    expect(renders.mock.calls.length).toBe(before);

    rerender(<I18nProvider>
      <DockLayoutBase panels={counted} layout={layout} onEdit={() => {}} label="배치" separatorLabel={() => '경계'}
        minPanelSize={{ width: 200, height: 150 }} narrow />
    </I18nProvider>);
    const beforeNarrow = renders.mock.calls.length;
    act(() => { observer.resize(700, 500); });
    expect(renders.mock.calls.length).toBe(beforeNarrow);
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
    lineScroll: new Map([['root', { left: 500, top: 500 }]]),
  }).groups.at(-1)!.box;
  expect(scrolled.x + scrolled.width).toBe(294);
  expect(scrolled.y + scrolled.height).toBe(388);
  expect(readFileSync(`${process.cwd()}/src/dock/dock.css`, 'utf8')).toMatch(/\[data-dock-split\]\[data-dock-scrolls\] \{[^}]*overflow-y: auto/);
});

describe('revealDockFocus', () => {
  afterEach(() => { document.body.replaceChildren(); });

  /** An area of 760 px around a dock line of 300 px around `boxes` of 280 px, each with 2,000 px in it. The control is 35 px wide. */
  function draw({ control, pane = 1300, boxes = 0, tab = false, overflow = 'auto' }: { control: number; pane?: number; boxes?: number; tab?: boolean; overflow?: string }) {
    const nested = Array.from({ length: boxes }).reduce<string>(inner => `<div data-box style="overflow-x: ${overflow}">${inner}</div>`, `<button${tab ? ' role="tab"' : ''}></button>`);
    document.body.innerHTML = `<div data-dock-reveal-x><div data-dock-layout><div data-dock-scrolls style="overflow-x: auto"><div data-dock-group>${nested}</div></div></div></div>`;
    const button = document.querySelector('button')!;
    const scrollers = [...document.querySelectorAll<HTMLElement>('[data-dock-reveal-x], [data-dock-scrolls], [data-box]')];
    const width = (box: Element) => box.hasAttribute('data-dock-reveal-x') ? 760 : box.hasAttribute('data-dock-scrolls') ? 300 : 280;
    for (const box of scrollers) {
      const room = box.hasAttribute('data-dock-scrolls') ? pane + 180 : 2000;
      let left = 0;
      Object.defineProperties(box, { clientWidth: { value: width(box) }, scrollWidth: { value: room }, scrollLeft: { get: () => left, set: (to: number) => { left = Math.min(Math.max(0, to), room - width(box)); } } });
    }
    const scrolled = (element: Element) => scrollers.filter(box => box !== element && box.contains(element)).reduce((sum, box) => sum + box.scrollLeft, 0);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const size = this === button ? 35 : this.hasAttribute('data-dock-group') ? pane : width(this);
      return new DOMRect((this === button ? control : 0) - scrolled(this), 0, size, 24);
    });
    const [area, line, ...inner] = scrollers;
    const shows = () => scrollers.every(box => {
      const [own, view] = [button.getBoundingClientRect(), box.getBoundingClientRect()];
      return own.left >= view.left && own.right <= view.left + box.clientWidth;
    });
    return { button, shows, area: area!, line: line!, offsets: () => [...[...inner].reverse(), line!, area!].map(box => box.scrollLeft) };
  }

  it.each([0, 1, 2])('shows a hidden control through %i boxes in the pane, and asking again moves nothing', boxes => {
    const { button, shows, offsets } = draw({ control: 1200, boxes });
    revealDockFocus(button);
    expect(shows()).toBe(true);
    const settled = offsets();
    expect(settled.at(-1)).toBe(0);
    revealDockFocus(button);
    expect(offsets()).toEqual(settled);
  });

  it('leaves a control that shows where it is', () => {
    const { button, line, offsets } = draw({ control: 1200 });
    line.scrollLeft = 1000;
    revealDockFocus(button);
    expect(offsets()).toEqual([1000, 0]);
  });

  it('does not move the area after a control that a box which cannot scroll hides', () => {
    const { button, offsets } = draw({ control: 1200, boxes: 1, overflow: 'hidden' });
    revealDockFocus(button);
    expect(offsets()).toEqual([0, 0, 0]);
  });

  it.each([{ control: 90, line: 60, to: 0 }, { control: 400, line: 0, to: 135 }])('a tab at $control px brings its wide pane, but stays in view', ({ control, line: at, to }) => {
    const { button, line, shows } = draw({ control, tab: true });
    line.scrollLeft = at;
    revealDockFocus(button);
    expect([line.scrollLeft, shows()]).toEqual([to, true]);
  });
});
