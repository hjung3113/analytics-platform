import { StrictMode, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { focusRevealing } from '../../dock/focusTab';
import { alignUnderChrome, coveredAbove, revealFocused, visibleAreaHeight } from '../../visibleArea';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';

vi.mock('../../chart/EChartImpl', () => ({ default: () => <div role="img" aria-label="plot" /> }));

const observer = installResizeObserver();
beforeAll(() => {
  observer.resize(1200, 600);
  if (typeof window.PointerEvent === 'undefined') window.PointerEvent = class extends MouseEvent { pointerId = 1; } as unknown as typeof PointerEvent;
});
afterAll(() => { observer.restore(); });

const COVER = 100;
const HEIGHT = 48;
const EDGE = COVER + HEIGHT;
const GAP = 8;
/** What the browser would lay out, in viewport px: the primary's group, the row below it, the sideways scrolling row around the primary and the end of the workspace. */
const place = { bottom: 600, height: 400, cover: COVER, left: 0, wide: false, end: 5000 };
const rect = HTMLElement.prototype.getBoundingClientRect;
const box = (left: number, top: number, width: number, height: number) => new DOMRect(left, top, width, height);

/** Reports like the browser does once a frame: only when the target crosses the root box shrunk by the margins, or a threshold. Chrome cuts a margin down to whole px. */
class ScreenObserver {
  static all = new Set<ScreenObserver>();
  private seen = new Map<Element, string>();
  constructor(readonly callback: () => void, private options: IntersectionObserverInit) {
    if (/Infinity|NaN/.test(options.rootMargin ?? '')) throw new SyntaxError('rootMargin must be specified in pixels or percent.');
    ScreenObserver.all.add(this);
  }
  observe(target: Element) { this.seen.set(target, ''); }
  disconnect() { this.seen.clear(); ScreenObserver.all.delete(this); }
  private read(target: Element) {
    const [top = 0, , bottom = 0] = (this.options.rootMargin ?? '').split(' ').map(margin => Math.floor(Number.parseFloat(margin)));
    const own = target.getBoundingClientRect();
    const inside = Math.min(own.bottom, 800 + bottom) - Math.max(own.top, -top);
    return inside < 0 ? 'out' : inside === 0 ? 'touching' : 'in';
  }
  static frame() {
    for (const each of [...ScreenObserver.all]) for (const [target, before] of [...each.seen]) {
      const now = each.read(target);
      if (now === before) continue;
      each.seen.set(target, now);
      each.callback();
    }
  }
}
const frame = () => act(async () => { ScreenObserver.frame(); await vi.advanceTimersByTimeAsync(20); });
/** Scrolls so that the primary ends at `bottom`. */
const scrollTo = async (bottom: number) => { place.bottom = bottom; await frame(); };

beforeEach(() => {
  Object.assign(place, { bottom: 600, height: 400, cover: COVER, left: 0, wide: false, end: 5000 });
  vi.stubGlobal('IntersectionObserver', ScreenObserver);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const is = (selector: string): boolean => this.matches(selector);
    if (is('main')) return box(0, 0, 1200, 800);
    if (is('[data-page-sticky-header]')) return box(0, 0, 1200, place.cover);
    if (is('[data-query-bar]')) return box(0, place.cover, 1200, 20);
    if (is('[data-workspace-frame]')) return box(0, place.bottom - place.height, 1200, place.end - place.bottom + place.height);
    if (is('[data-dock-scrolls]')) return box(0, place.bottom - place.height, 1200, place.height);
    if (is('.dv-groupview') || is('[role="tab"][data-tab-panel-id]')) {
      const group = this.closest('.dv-groupview')!;
      const primary = group.querySelector('[data-tab-panel-id="trend"]') !== null;
      const top = primary ? place.bottom - place.height : place.bottom + GAP;
      return box(primary ? place.left : 0, top, 600, is('[role="tab"]') ? 36 : primary ? place.height : 400);
    }
    return rect.call(this);
  });
});
afterEach(() => { cleanup(); ScreenObserver.all.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const group = (...panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const rowsOf = (...children: PanelWorkspaceLayout[]): PanelWorkspaceLayout => ({ type: 'branch', dir: 'column', sizes: children.map(() => 100 / children.length), children });
const renders = { workspace: 0, strip: 0 };
const Content = ({ children }: { children?: ReactNode }) => { renders.strip += 1; return <><button type="button">되돌리기</button>{children}</>; };
const STRIP: NonNullable<PanelWorkspaceProps['primaryStrip']> = { label: { ko: '시간 범위', en: 'Time range' }, height: HEIGHT, render: () => <Content /> };
const PROPS: PanelWorkspaceProps = {
  panels: [
    { id: 'trend', title: { ko: '추세', en: 'Trend' }, primary: true, render: () => <div>probe trend</div> },
    { id: 'selector', title: { ko: '선택기', en: 'Selector' }, render: () => <div>probe selector</div> },
    { id: 'extra', title: { ko: '추가', en: 'Extra' }, render: () => { renders.workspace += 1; return <button type="button">아래 버튼</button>; } },
  ],
  presets: [{ id: 'balanced', label: { ko: '균형', en: 'Balanced' }, layout: rowsOf(group('trend', 'selector'), group('extra')) }],
  initialPreset: 'balanced', initialMode: 'stack', persistKey: 'strip', label: { ko: '작업 영역 패널', en: 'Analysis panels' },
};
const mount = async (props: Partial<PanelWorkspaceProps> = { primaryStrip: STRIP }) => {
  const element = (next: Partial<PanelWorkspaceProps>) => <I18nProvider><main style={{ overflowY: 'auto' }}>
    <div data-platform-page><div data-page-sticky-header /><div data-query-bar /><PanelWorkspace {...PROPS} {...next} /></div>
  </main></I18nProvider>;
  const view = render(element(props));
  const main = view.container.querySelector('main')!;
  Object.defineProperty(main, 'clientHeight', { configurable: true, value: 800 });
  await act(async () => { window.dispatchEvent(new Event('resize')); });
  await screen.findAllByRole('tab');
  await waitFor(() => expect(document.querySelector('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'stack'));
  await frame();
  return { ...view, main, restyle: (next: Partial<PanelWorkspaceProps>) => act(async () => { view.rerender(element(next)); }) };
};
const strip = () => screen.queryByRole('region', { name: '시간 범위' });
const tab = (id: string) => document.querySelector<HTMLElement>(`[role="tab"][data-tab-panel-id="${id}"]`)!;
const dockOf = () => document.querySelector<HTMLElement>('[data-dock-layout]')!;
const pointer = (type: string, target: EventTarget, pointerId = 1) => act(async () => {
  target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), { pointerId, pointerType: 'mouse', isPrimary: true }));
});

/** What a browser sends for a button pressed or released (`button`) or a plain move (-1) of a pointer that already has a button down. */
const move = (button: number, pointerId = 1) => act(async () => {
  window.dispatchEvent(Object.assign(new MouseEvent('pointermove', { bubbles: true, button }), { pointerId, pointerType: 'mouse' }));
});
/** Scrolls `port` so that the primary ends at `bottom`; no observer reports. */
const scrollOnly = (port: EventTarget, bottom: number) => { place.bottom = bottom; return act(async () => { port.dispatchEvent(new Event('scroll')); }); };

describe('PanelWorkspace: the strip above a primary panel that has scrolled away (#4934)', () => {
  it('row 1 and 2: crossing the edge 1px at a time shows it exactly when it covers the last of the primary, and takes it away again', async () => {
    await mount();
    expect(strip()).toBeNull();
    for (const bottom of [EDGE + 2, EDGE + 1]) { await scrollTo(bottom); expect(strip()).toBeNull(); }
    for (const bottom of [EDGE, EDGE - 1, EDGE, -900]) { await scrollTo(bottom); expect(strip()).not.toBeNull(); }
    expect(strip()!.style.getPropertyValue('--workspace-strip-top')).toBe(`${COVER}px`);
    expect(strip()!.style.getPropertyValue('--workspace-strip-height')).toBe(`${HEIGHT}px`);
    expect(strip()).toHaveClass('sticky', 'overflow-clip', 'bg-surface-canvas', 'border-b');
    await scrollTo(EDGE + 1);
    expect(strip()).toBeNull();
  });

  it('row 2: it watches the group of the primary also while another tab is in front', async () => {
    await mount();
    await userEvent.click(tab('selector'));
    expect(tab('trend')).toHaveAttribute('aria-selected', 'false');
    await scrollTo(EDGE);
    expect(strip()).not.toBeNull();
  });

  it('row 3: a primary below the visible area does not show it, also right after one above it', async () => {
    await mount();
    await scrollTo(2000);
    expect(strip()).toBeNull();
    await scrollTo(EDGE);
    expect(strip()).not.toBeNull();
    await scrollTo(2000);
    expect(strip()).toBeNull();
  });

  it('row 4: a primary scrolled out sideways does not show it, and scrolling back sideways is seen', async () => {
    await mount();
    const wide = document.createElement('div');
    wide.dataset.dockScrolls = '';
    const own = tab('trend').closest('.dv-groupview')!;
    // jsdom lays no wide row out, so the row is put around the drawn group.
    own.replaceWith(wide);
    wide.append(own);
    place.left = -700;
    await frame();
    await scrollTo(EDGE);
    expect(strip()).toBeNull();
    place.left = 0;
    await act(async () => { wide.dispatchEvent(new Event('scroll')); });
    expect(strip()).not.toBeNull();
    place.left = -700;
    await act(async () => { wide.dispatchEvent(new Event('scroll')); });
    expect(strip()).toBeNull();
    wide.replaceWith(own);
  });

  it('row 5: a maximized panel takes it away, and restoring brings it back', async () => {
    await mount();
    await scrollTo(EDGE);
    await userEvent.click(screen.getByRole('button', { name: '추가 최대화' }));
    expect(strip()).toBeNull();
    await userEvent.keyboard('{Escape}');
    await frame();
    await waitFor(() => expect(strip()).not.toBeNull());
  });

  it('row 6: Fit and a narrow workspace do not show it', async () => {
    await mount();
    await scrollTo(EDGE);
    expect(strip()).not.toBeNull();
    observer.resize(800, 600);
    await frame();
    expect(strip()).toBeNull();
    observer.resize(1200, 600);
    await frame();
    expect(strip()).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: '화면 맞춤' }));
    await frame();
    expect(strip()).toBeNull();
  });

  it('row 6: the compact arrangement does not show it', async () => {
    observer.resize(800, 600);
    try {
      const view = render(<I18nProvider><PanelWorkspace {...PROPS} compactLayout={group('trend', 'selector', 'extra')} primaryStrip={STRIP} /></I18nProvider>);
      await screen.findAllByRole('tab');
      await scrollTo(-900);
      expect(view.container.querySelector('[data-workspace-compact]')).not.toBeNull();
      expect(strip()).toBeNull();
    } finally { observer.resize(1200, 600); }
  });

  it('row 7: without a declaration the DOM, the scroll padding and the reveals stay as they were', async () => {
    const drawn = async (props: Partial<PanelWorkspaceProps>) => {
      place.bottom = -100;
      const view = await mount(props);
      const layout = dockOf();
      view.main.scrollTop = 1000;
      place.bottom = -100;
      focusRevealing(tab('extra'), layout, true);
      const revealed = view.main.scrollTop;
      const result = { dom: view.container.querySelector('[data-panel-workspace]')!.outerHTML.replace(/_r_[0-9a-z]+_/g, 'id'),
        padding: view.main.style.scrollPaddingTop, revealed, area: visibleAreaHeight(layout), watchers: ScreenObserver.all.size };
      view.unmount();
      return result;
    };
    const plain = await drawn({});
    expect(plain).toMatchObject({ padding: `${COVER}px`, revealed: 1000 - 100 + GAP - COVER, watchers: 0 });
    expect(plain.dom).not.toMatch(/primary-strip|workspace-strip/);
    expect(plain.dom).toContain('data-workspace-frame="true" class="flex min-w-0 flex-col"');
    const declared = await drawn({ primaryStrip: STRIP });
    expect(declared).toMatchObject({ padding: `${EDGE}px`, revealed: 1000 - 100 + GAP - EDGE, area: plain.area });
  });

  describe('row 8: a press inside', () => {
    it.each([
      { by: 'release', end: () => pointer('pointerup', window) },
      { by: 'cancel', end: () => pointer('pointercancel', window) },
      { by: 'lost capture', end: () => pointer('lostpointercapture', window) },
      { by: 'window blur', end: () => act(async () => { window.dispatchEvent(new Event('blur')); }) },
      { by: 'Escape', end: () => act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); }) },
      // A second button of a pressed mouse sends no pointerdown of its own.
      { by: 'a press of another button', end: () => move(2) },
    ])('keeps it until $by, then the geometry decides', async ({ end }) => {
      await mount();
      await scrollTo(EDGE);
      await pointer('pointerdown', screen.getByRole('button', { name: '되돌리기' }));
      await scrollTo(400);
      expect(strip()).not.toBeNull();
      await pointer('pointerup', window, 7);
      await frame();
      expect(strip()).not.toBeNull();
      await end();
      await frame();
      expect(strip()).toBeNull();
    });

    it('is not ended by the mouse event of the same press or by another key', async () => {
      await mount();
      await scrollTo(EDGE);
      const button = screen.getByRole('button', { name: '되돌리기' });
      await pointer('pointerdown', button);
      fireEvent.mouseDown(button, { button: 0 });
      fireEvent.keyDown(button, { key: 'Shift' });
      await scrollTo(400);
      await frame();
      expect(strip()).not.toBeNull();
    });

    it('ends with another button also when a child cancels its pointerdown, and not with a move or another pointer', async () => {
      // The browser then sends no mouse events for this pointer.
      await mount({ primaryStrip: { ...STRIP, render: () => <button type="button" onPointerDown={event => { event.preventDefault(); }}>되돌리기</button> } });
      await scrollTo(EDGE);
      await pointer('pointerdown', screen.getByRole('button', { name: '되돌리기' }));
      await scrollTo(400);
      await move(-1);
      await move(2, 7);
      await frame();
      expect(strip()).not.toBeNull();
      await move(2);
      await frame();
      expect(strip()).toBeNull();
    });

    it('does not keep it past the end of the workspace, and focus goes to the tab of the primary without scrolling', async () => {
      const { main } = await mount();
      place.end = COVER + 1;
      await scrollTo(-900);
      const button = screen.getByRole('button', { name: '되돌리기' });
      await pointer('pointerdown', button);
      act(() => { button.focus(); });
      main.scrollTop = 500;
      const focus = vi.spyOn(tab('trend'), 'focus');
      place.end = COVER;
      await frame();
      await frame();
      expect(strip()).toBeNull();
      expect(tab('trend')).toHaveFocus();
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(main.scrollTop).toBe(500);
      // The press is over: the strip that shows again is not held by it.
      place.end = 5000;
      await scrollTo(EDGE);
      expect(strip()).not.toBeNull();
      await scrollTo(400);
      expect(strip()).toBeNull();
    });

    it('stays when the primary is above again by the release', async () => {
      await mount();
      await scrollTo(EDGE);
      await pointer('pointerdown', strip()!);
      await scrollTo(400);
      await scrollTo(EDGE);
      await pointer('pointerup', window);
      await frame();
      expect(strip()).not.toBeNull();
    });

    it('delivers the click of the release', async () => {
      const clicked = vi.fn();
      await mount({ primaryStrip: { ...STRIP, render: () => <button type="button" onClick={clicked}>되돌리기</button> } });
      await scrollTo(EDGE);
      const button = screen.getByRole('button', { name: '되돌리기' });
      await pointer('pointerdown', button);
      await scrollTo(400);
      act(() => { button.dispatchEvent(Object.assign(new MouseEvent('pointerup', { bubbles: true }), { pointerId: 1 })); });
      expect(button).toBeInTheDocument();
      fireEvent.click(button);
      expect(clicked).toHaveBeenCalledTimes(1);
      await frame();
      expect(strip()).toBeNull();
    });
  });

  describe('row 9: focus inside when it goes away', () => {
    const start = async () => {
      const view = await mount();
      await scrollTo(EDGE);
      act(() => { screen.getByRole('button', { name: '되돌리기' }).focus(); });
      view.main.scrollTop = 500;
      return view;
    };

    it('moves to the tab of the primary without scrolling when the primary shows again', async () => {
      const { main } = await start();
      const focus = vi.spyOn(tab('trend'), 'focus');
      await scrollTo(EDGE + 1);
      await frame();
      expect(strip()).toBeNull();
      expect(tab('trend')).toHaveFocus();
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(main.scrollTop).toBe(500);
    });

    it.each([
      { to: 'a maximized primary', change: () => { fireEvent.click(screen.getByRole('button', { name: '추세 최대화' })); }, holder: 'trend' },
      { to: 'another maximized panel, whose tab is the one that shows', change: () => { fireEvent.click(screen.getByRole('button', { name: '추가 최대화' })); }, holder: 'extra' },
      { to: 'the narrow projection', change: () => { observer.resize(800, 600); }, holder: 'trend' },
    ])('moves to a tab on $to', async ({ change, holder }) => {
      try {
        await start();
        act(change);
        await frame();
        await frame();
        expect(strip()).toBeNull();
        await waitFor(() => expect(tab(holder)).toHaveFocus());
      } finally { observer.resize(1200, 600); }
    });

    it('leaves focus outside the strip alone', async () => {
      await mount();
      await scrollTo(EDGE);
      act(() => { screen.getByRole('button', { name: '아래 버튼' }).focus(); });
      await scrollTo(400);
      await frame();
      expect(strip()).toBeNull();
      expect(screen.getByRole('button', { name: '아래 버튼' })).toHaveFocus();
    });
  });

  it('row 10: it sticks inside a layer of the size of the workspace frame, so it ends with the workspace', async () => {
    await mount();
    await scrollTo(EDGE);
    const layer = strip()!.parentElement!;
    expect(layer).toHaveClass('absolute', 'inset-0', 'pointer-events-none');
    expect(layer.parentElement).toBe(document.querySelector('[data-workspace-frame]'));
    expect(layer.parentElement).toHaveClass('relative');
  });

  it('row 10: it is absent once the workspace ends at or above the cover, and focus inside goes to the tab of the primary without scrolling', async () => {
    const { main } = await mount();
    place.end = COVER + 1;
    await scrollTo(-900);
    expect(strip()).not.toBeNull();
    act(() => { screen.getByRole('button', { name: '되돌리기' }).focus(); });
    main.scrollTop = 500;
    const focus = vi.spyOn(tab('trend'), 'focus');
    place.end = COVER;
    await frame();
    await frame();
    expect(strip()).toBeNull();
    expect(tab('trend')).toHaveFocus();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(main.scrollTop).toBe(500);
    place.end = COVER + 1;
    await frame();
    expect(strip()).not.toBeNull();
    place.end = -300;
    await frame();
    expect(strip()).toBeNull();
  });

  it('decides with the exact cover and height, also between two whole px', async () => {
    await mount({ primaryStrip: { ...STRIP, height: 40.25 } });
    const line = COVER + 40.25;
    // Up to 0.75 above the line lies between it and the next whole px, 0.1 below between it and the one before.
    for (const [bottom, shown] of [[line + 5, false], [line + 0.5, false], [line + 0.25, false], [line, true], [line - 0.1, true], [line + 0.5, false],
      [line - 0.1, true], [line - 9, true], [line + 0.5, false], [line + 9, false], [line - 0.1, true]] as const) {
      await scrollTo(bottom);
      await act(async () => { document.querySelector('main')!.dispatchEvent(new Event('scroll')); });
      expect(strip() !== null, `primary ends at ${bottom}`).toBe(shown);
    }
  });

  describe('scrolling alone', () => {
    const LINE = COVER + 40.25;
    it.each([
      { name: 'an observer that reports nothing', stub: class { observe() {} disconnect() {} } },
      { name: 'no IntersectionObserver', stub: undefined },
    ])('decides a fractional line in both directions with $name', async ({ stub }) => {
      vi.stubGlobal('IntersectionObserver', stub);
      const { main } = await mount({ primaryStrip: { ...STRIP, height: 40.25 } });
      expect(strip()).toBeNull();
      for (const [bottom, shown] of [[LINE + 0.25, false], [LINE, true], [LINE + 0.25, false], [LINE - 0.1, true], [-900, true], [LINE + 0.1, false], [LINE + 300, false]] as const) {
        await scrollOnly(main, bottom);
        expect(strip() !== null, `primary ends at ${bottom}`).toBe(shown);
      }
      place.end = COVER + 0.25;
      await scrollOnly(main, -900);
      expect(strip()).not.toBeNull();
      place.end = COVER;
      await scrollOnly(main, -900);
      expect(strip()).toBeNull();
    });

    it('listens to the container that scrolls now, and to none before it or after the end, also when queued reports run late', async () => {
      const listening = new Map<EventTarget, Set<unknown>>();
      const of = (target: EventTarget) => { const known = listening.get(target) ?? new Set(); listening.set(target, known); return known; };
      const add = EventTarget.prototype.addEventListener;
      const remove = EventTarget.prototype.removeEventListener;
      vi.spyOn(EventTarget.prototype, 'addEventListener').mockImplementation(function (this: EventTarget, ...args: Parameters<EventTarget['addEventListener']>) {
        if (args[0] === 'scroll') of(this).add(args[1]);
        add.apply(this, args);
      });
      vi.spyOn(EventTarget.prototype, 'removeEventListener').mockImplementation(function (this: EventTarget, ...args: Parameters<EventTarget['removeEventListener']>) {
        if (args[0] === 'scroll') of(this).delete(args[1]);
        remove.apply(this, args);
      });
      const queued = () => [...ScreenObserver.all].map(each => each.callback);
      const { main, unmount } = await mount({ primaryStrip: { ...STRIP, height: 40.25 } });
      expect(of(main).size).toBe(1);
      const first = queued();
      const page = document.querySelector<HTMLElement>('[data-platform-page]')!;
      await act(async () => { page.style.overflowY = 'auto'; });
      expect([of(main).size, of(page).size]).toEqual([0, 1]);
      // Between the two whole px around the line.
      place.bottom = LINE + 0.25;
      await act(async () => { first.forEach(callback => { callback(); }); });
      expect([of(main).size, of(page).size]).toEqual([0, 1]);
      await scrollOnly(page, LINE);
      expect(strip()).not.toBeNull();
      const last = queued();
      unmount();
      place.bottom = LINE + 0.25;
      last.forEach(callback => { callback(); });
      expect([of(main).size, of(page).size]).toEqual([0, 0]);
    });

    it('draws nothing while the state stays the same', async () => {
      const draw = vi.fn(() => <Content />);
      const { main } = await mount({ primaryStrip: { ...STRIP, render: draw } });
      await scrollOnly(main, EDGE);
      expect(strip()).not.toBeNull();
      const drawn = draw.mock.calls.length;
      for (const bottom of [EDGE - 1, EDGE - 2, -300]) await scrollOnly(main, bottom);
      expect(draw).toHaveBeenCalledTimes(drawn);
    });
  });

  describe('the declared height', () => {
    it('leaves the strip out while it would take more than half of the visible height, and hands the focus over', async () => {
      const { main } = await mount();
      const seen = async (visible: number) => {
        Object.defineProperty(main, 'clientHeight', { configurable: true, value: COVER + visible });
        await act(async () => { window.dispatchEvent(new Event('resize')); });
        await frame();
      };
      await seen(2 * HEIGHT);
      await scrollTo(-900);
      expect(strip()).not.toBeNull();
      expect(main.style.scrollPaddingTop).toBe(`${EDGE}px`);
      act(() => { screen.getByRole('button', { name: '되돌리기' }).focus(); });
      await seen(2 * HEIGHT - 1);
      expect(strip()).toBeNull();
      expect(main.style.scrollPaddingTop).toBe(`${COVER}px`);
      await waitFor(() => expect(tab('trend')).toHaveFocus());
      await seen(2 * HEIGHT);
      expect(strip()).not.toBeNull();
    });

    it.each([0, 0.5, -10, 200.5, Number.NaN, Number.POSITIVE_INFINITY])('%s px declares no strip and is reported once', async height => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { main } = await mount({ primaryStrip: { ...STRIP, height } });
      await scrollTo(-900);
      expect(strip()).toBeNull();
      expect(ScreenObserver.all.size).toBe(0);
      expect(main.style.scrollPaddingTop).toBe(`${COVER}px`);
      const reports = error.mock.calls.filter(([message]) => String(message).includes('primaryStrip'));
      expect(reports).toHaveLength(1);
      expect(reports[0]![0]).toContain('between 1 and 200');
    });

    it('is reported once by a StrictMode mount, and again when it changes to another invalid one', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const reports = () => error.mock.calls.map(([message]) => String(message)).filter(message => message.includes('primaryStrip'));
      const element = (height: number) => <StrictMode><I18nProvider><PanelWorkspace {...PROPS} primaryStrip={{ ...STRIP, height }} /></I18nProvider></StrictMode>;
      const view = render(element(Number.POSITIVE_INFINITY));
      await screen.findAllByRole('tab');
      expect(reports()).toHaveLength(1);
      view.rerender(element(Number.POSITIVE_INFINITY));
      expect(reports()).toHaveLength(1);
      view.rerender(element(300));
      expect(reports()).toHaveLength(2);
      expect(reports()[1]).toContain('height 300');
    });

    it.each([1, 200])('%s px is a strip', async height => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await mount({ primaryStrip: { ...STRIP, height } });
      await scrollTo(-900);
      expect(strip()).not.toBeNull();
      // Clipped, not hidden: a hidden layer would be a scroll container, and the strip would stick to it.
      expect(strip()!.parentElement).toHaveClass('overflow-clip');
      expect(error).not.toHaveBeenCalled();
    });
  });

  describe('scroll padding', () => {
    it('counts the strip on the container that scrolls now, and leaves nothing on the one before', async () => {
      const { main, unmount, restyle } = await mount();
      expect(main.style.scrollPaddingTop).toBe(`${EDGE}px`);
      const page = document.querySelector<HTMLElement>('[data-platform-page]')!;
      await act(async () => { page.style.overflowY = 'auto'; });
      expect(page.style.scrollPaddingTop).toBe(`${EDGE}px`);
      expect(main.style.scrollPaddingTop).toBe(`${COVER}px`);
      // Withdrawn: the workspace claims the chrome where it scrolls now.
      await restyle({ primaryStrip: undefined });
      expect(page.style.scrollPaddingTop).toBe(`${COVER}px`);
      expect(main.style.scrollPaddingTop).toBe('');
      await restyle({ primaryStrip: STRIP });
      expect(page.style.scrollPaddingTop).toBe(`${EDGE}px`);
      expect(main.style.scrollPaddingTop).toBe('');
      unmount();
      expect(page.style.scrollPaddingTop).toBe('');
      expect(main.style.scrollPaddingTop).toBe('');
    });

    it.each([{ first: 'a', second: 'b', left: 60 }, { first: 'b', second: 'a', left: 40 }])('of two workspaces is the larger, and ends with the last one ($first first)', async ({ first, second, left }) => {
      const both = (ids: string[]) => <I18nProvider><main style={{ overflowY: 'auto', scrollPaddingTop: 7 }}><div data-platform-page><div data-page-sticky-header />
        {[['a', 40], ['b', 60]].filter(([id]) => ids.includes(String(id))).map(([id, height]) =>
          <PanelWorkspace key={id} {...PROPS} persistKey={`strip-${id}`} primaryStrip={{ ...STRIP, height: Number(height) }} />)}
      </div></main></I18nProvider>;
      const view = render(both(['a', 'b']));
      const main = view.container.querySelector('main')!;
      Object.defineProperty(main, 'clientHeight', { configurable: true, value: 800 });
      await act(async () => { window.dispatchEvent(new Event('resize')); });
      await waitFor(() => expect(screen.getAllByRole('tab').length).toBeGreaterThan(3));
      await frame();
      expect(main.style.scrollPaddingTop).toBe(`${COVER + 60}px`);
      await act(async () => { view.rerender(both([second])); });
      expect(main.style.scrollPaddingTop, `without ${first}`).toBe(`${COVER + left}px`);
      await act(async () => { view.rerender(both([])); });
      expect(main.style.scrollPaddingTop).toBe('7px');
    });
  });

  describe('after its end', () => {
    it('a notification that was already queued does nothing', async () => {
      const view = await mount();
      const queued = () => [...ScreenObserver.all].map(each => each.callback);
      const old = queued();
      expect(old.length).toBeGreaterThan(0);
      await view.restyle({ primaryStrip: { ...STRIP, height: 60 } });
      const live = ScreenObserver.all.size;
      // Geometry the old owner has not seen: acting on it would start an observer of its own.
      place.cover = COVER + 10;
      await act(async () => { old.forEach(callback => { callback(); }); });
      expect(ScreenObserver.all.size).toBe(live);
      expect(view.main.style.scrollPaddingTop).toBe(`${COVER + 60}px`);
      const last = queued();
      view.unmount();
      place.cover = COVER + 30;
      last.forEach(callback => { callback(); });
      expect(ScreenObserver.all.size).toBe(0);
      expect(view.main.style.scrollPaddingTop).toBe('');
    });

    it('the focus retry ends with the workspace', async () => {
      const listeners = new Set<unknown>();
      const { main, unmount } = await mount();
      await scrollTo(EDGE);
      act(() => { screen.getByRole('button', { name: '되돌리기' }).focus(); });
      const add = document.addEventListener.bind(document);
      const remove = document.removeEventListener.bind(document);
      vi.spyOn(document, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
        if (type === 'focusin') listeners.add(listener);
        add(type, listener, options);
      });
      vi.spyOn(document, 'removeEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
        if (type === 'focusin') listeners.delete(listener);
        remove(type, listener, options);
      });
      unmount();
      expect(main).not.toBeInTheDocument();
      expect(listeners.size).toBe(0);
    });

    it('a StrictMode replay leaves one live strip', async () => {
      const view = render(<StrictMode><I18nProvider><main style={{ overflowY: 'auto' }}><div data-platform-page><div data-page-sticky-header /><PanelWorkspace {...PROPS} primaryStrip={STRIP} /></div></main></I18nProvider></StrictMode>);
      const main = view.container.querySelector('main')!;
      Object.defineProperty(main, 'clientHeight', { configurable: true, value: 800 });
      await act(async () => { window.dispatchEvent(new Event('resize')); });
      await screen.findAllByRole('tab');
      await frame();
      expect(main.style.scrollPaddingTop).toBe(`${EDGE}px`);
      await scrollTo(EDGE);
      act(() => { screen.getByRole('button', { name: '되돌리기' }).focus(); });
      await scrollTo(EDGE + 1);
      await frame();
      expect(tab('trend')).toHaveFocus();
      view.unmount();
      expect(main.style.scrollPaddingTop).toBe('');
      expect(ScreenObserver.all.size).toBe(0);
    });
  });

  describe('row 11: a change without a scroll', () => {
    it('sees a taller and a lower sticky head', async () => {
      const { main } = await mount();
      await scrollTo(EDGE + 20);
      expect(strip()).toBeNull();
      place.cover = COVER + 20;
      await act(async () => { observer.resize(1200, 600); });
      expect(strip()!.style.getPropertyValue('--workspace-strip-top')).toBe(`${COVER + 20}px`);
      place.cover = COVER;
      await act(async () => { window.dispatchEvent(new Event('resize')); });
      expect(strip()).toBeNull();
      expect(main).toBeInTheDocument();
    });

    it('sees the query row that collapses under the head', async () => {
      await mount();
      await scrollTo(EDGE + 20);
      expect(strip()).toBeNull();
      await act(async () => { document.querySelector('[data-query-bar]')!.setAttribute('data-query-bar-collapsed', ''); });
      expect(strip()!.style.getPropertyValue('--workspace-strip-top')).toBe(`${COVER + 20}px`);
    });

    it('sees a row height and a primary that moves to another group', async () => {
      const view = await mount();
      await scrollTo(EDGE + 20);
      place.bottom = EDGE;
      await act(async () => { tab('extra').closest<HTMLElement>('.dv-groupview')!.style.setProperty('--dock-group-top', '1px'); });
      expect(strip()).not.toBeNull();
      await view.restyle({ primaryStrip: STRIP, panels: PROPS.panels.map(panel => ({ ...panel, primary: panel.id === 'extra' })) });
      // The new primary's group is the lower one, which is on screen.
      await frame();
      expect(strip()).toBeNull();
    });
  });

  it('adds no height, and scrolling on renders neither the workspace nor the strip', async () => {
    await mount();
    const surface = () => [...document.querySelectorAll('[data-dock-row-separator]')].map(sash => [sash.getAttribute('aria-valuenow'), sash.getAttribute('aria-valuemax')]);
    const before = surface();
    await scrollTo(EDGE);
    expect(surface()).toEqual(before);
    const at = { ...renders };
    for (const bottom of [EDGE - 1, 40, -300]) await scrollTo(bottom);
    expect(renders).toEqual(at);
  });

  describe('bringing a target into view', () => {
    it('clears the strip for a target at or below the bottom of the primary, and only the cover for one above it', async () => {
      const { main } = await mount();
      const workspace = document.querySelector<HTMLElement>('[data-panel-workspace]')!;
      place.bottom = 40;
      main.scrollTop = 1000;
      alignUnderChrome(tab('extra').closest<HTMLElement>('.dv-groupview')!, workspace);
      expect(main.scrollTop).toBe(1000 + 40 + GAP - EDGE);
      main.scrollTop = 1000;
      alignUnderChrome(tab('trend').closest<HTMLElement>('.dv-groupview')!, workspace);
      expect(main.scrollTop).toBe(1000 + 40 - 400 - COVER);
      main.scrollTop = 1000;
      revealFocused(tab('extra'));
      expect(main.scrollTop).toBe(1000 + 40 + GAP - EDGE);
      main.scrollTop = 1000;
      revealFocused(tab('trend'));
      expect(main.scrollTop).toBe(1000 + 40 - 400 - COVER);
    });

    it.each([
      { name: 'scrolls up under the strip while a row edge below the primary is dragged', props: { primaryStrip: STRIP }, moves: true },
      { name: 'scrolls up only near the cover without a strip', props: {}, moves: false },
    ])('$name', async ({ props, moves }) => {
      const { main } = await mount(props);
      const sash = document.querySelector<HTMLElement>('[data-dock-row-separator]')!;
      main.scrollTop = 1000;
      const at = (clientY: number) => ({ clientY, button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true });
      // Within 48px of the strip, and more than that below the cover.
      fireEvent.pointerDown(sash, at(300));
      fireEvent.pointerMove(sash, at(COVER + 60));
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      const { scrollTop } = main;
      fireEvent.pointerCancel(window, at(COVER + 60));
      if (moves) expect(scrollTop).toBeLessThan(1000);
      else expect(scrollTop).toBe(1000);
    });

    it('stops a target in the last px of the primary where the strip does not show yet', async () => {
      const { main } = await mount();
      place.bottom = 40;
      const [button] = document.querySelectorAll('[data-dock-panel="trend"]');
      for (const above of [1, 10, HEIGHT, HEIGHT + 1, 300]) {
        const covered = coveredAbove(button!, main, COVER, place.bottom - above);
        // Where the primary ends once the target is at that place: one px short of the edge at which the strip shows, or lower.
        expect(covered + above, `${above}px above the bottom`).toBe(above > HEIGHT ? COVER + above : EDGE + 1);
      }
      expect(coveredAbove(button!, main, COVER, place.bottom)).toBe(EDGE);
    });

    it('does not scroll for a target inside the strip', async () => {
      const { main } = await mount();
      await scrollTo(EDGE - 40);
      const button = screen.getByRole('button', { name: '되돌리기' });
      button.getBoundingClientRect = () => box(0, COVER + 10, 80, 28);
      main.scrollTop = 1000;
      revealFocused(button);
      expect(main.scrollTop).toBe(1000);
    });
  });

  describe('bottom peek height cap', () => {
    const BOTTOM_ROW = 36;
    it('caps a bottom peek to clearRow - stripHeight in Stack, clearRow without a strip, and leaves Fit uncapped', async () => {
      const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
      const baseImpl = spy.getMockImplementation()!;
      spy.mockImplementation(function (this: HTMLElement) {
        if (this.matches('[data-workspace-edge-row="bottom"]')) return box(0, 800 - BOTTOM_ROW, 1200, BOTTOM_ROW);
        return baseImpl.call(this);
      });
      const edges: NonNullable<PanelWorkspaceProps['edges']> = ['left', 'top', 'right', 'bottom'];
      const view = await mount({ primaryStrip: STRIP, edges });
      // Collapse `extra` to the bottom edge and open its peek while the strip is not yet shown.
      await userEvent.click(screen.getByRole('button', { name: '추가 동작' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: '아래로 접기' }));
      const chip = () => document.querySelector<HTMLElement>('[data-workspace-edge-row="bottom"] [data-workspace-edge-panel="extra"]')!;
      expect(chip()).not.toBeNull();
      await userEvent.click(chip());
      const peek = () => document.querySelector<HTMLElement>('[data-dock-floating="extra"]')!;
      expect(peek()).toHaveAttribute('data-dock-float-anchor', 'bottom');
      const clearRow = 800 - COVER - BOTTOM_ROW;
      expect(peek().style.getPropertyValue('--dock-group-bottom')).toBe(`${BOTTOM_ROW}px`);
      expect(peek().style.getPropertyValue('--dock-group-max-height')).toBe(`${clearRow - HEIGHT}px`);

      // Without a strip in Stack, the cap is clearRow.
      await view.restyle({ primaryStrip: undefined, edges });
      expect(peek().style.getPropertyValue('--dock-group-max-height')).toBe(`${clearRow}px`);

      // In Fit, no cap is set.
      await userEvent.click(screen.getByRole('button', { name: '높이 방식' }));
      await userEvent.click(await screen.findByRole('menuitemradio', { name: '화면 맞춤' }));
      await waitFor(() => expect(document.querySelector('[data-panel-workspace]')).toHaveAttribute('data-workspace-mode', 'fit'));
      if (!peek()) await userEvent.click(chip());
      expect(peek()).toHaveAttribute('data-dock-float-anchor', 'bottom');
      expect(peek().style.getPropertyValue('--dock-group-max-height')).toBe('');
    });

    it('leaves the strip out where a bottom chip and the strip would leave a peek less than its header and 48px', async () => {
      const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
      const baseImpl = spy.getMockImplementation()!;
      spy.mockImplementation(function (this: HTMLElement) {
        if (this.matches('[data-workspace-edge-row="bottom"]')) return box(0, 800 - BOTTOM_ROW, 1200, BOTTOM_ROW);
        return baseImpl.call(this);
      });
      const { main } = await mount({ primaryStrip: STRIP, edges: ['left', 'top', 'right', 'bottom'] });
      const seen = async (visible: number) => {
        Object.defineProperty(main, 'clientHeight', { configurable: true, value: COVER + visible });
        await act(async () => { window.dispatchEvent(new Event('resize')); });
        await frame();
      };
      const least = 42 + 48;
      await seen(HEIGHT + least - 1);
      await scrollTo(-900);
      // Nothing is collapsed down, so only the half rule counts.
      expect(strip()).not.toBeNull();
      await userEvent.click(screen.getByRole('button', { name: '추가 동작' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: '아래로 접기' }));
      await userEvent.click(document.querySelector<HTMLElement>('[data-workspace-edge-row="bottom"] [data-workspace-edge-panel="extra"]')!);
      const cap = () => document.querySelector<HTMLElement>('[data-dock-floating="extra"]')!.style.getPropertyValue('--dock-group-max-height');
      await seen(BOTTOM_ROW + HEIGHT + least);
      expect(strip()).not.toBeNull();
      expect(cap()).toBe(`${least}px`);
      await seen(BOTTOM_ROW + HEIGHT + least - 1);
      expect(strip()).toBeNull();
      expect(main.style.scrollPaddingTop).toBe(`${COVER}px`);
      expect(cap()).toBe(`${HEIGHT + least - 1}px`);
    });
  });
});
