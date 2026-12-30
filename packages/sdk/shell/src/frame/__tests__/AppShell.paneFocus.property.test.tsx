/*
 * State                         | Events that can change it
 * Area width, drawn places      | resize, open, choose, close, Back, Forward,
 * and content width             | tab list arrives, dock code arrives, dock fails, Retry
 * Scroll offset                 | manual scroll, Tab that the dock moves, shell focus, browser clamping
 * Focused control and visibility| press with/without native focus, Tab, controls handing off focus
 * Maximized card                | size button, Escape, address/width changes, Retry
 * Dock ready / waiting / failed | delivery of list or code, dock failure, Retry
 */

import { act, fireEvent, waitFor, within } from '@testing-library/react';
import * as fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import * as shell from '../../tabs/__tests__/test-support';
import { resetLiveTabsForTests } from '../../tabs/liveTabsSession';
import { tabDockModule } from '../usePanes';
import { dock, first, geometry, group, MAIN_CARD_ID, probe, readDrawing, resize, seed, side, split } from './test-support';

vi.mock('@ap/components/dock', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components/dock')>();
  const { createElement, useMemo } = await import('react');
  const ignoreGeometryReport = () => {};
  return { ...actual, DockLayout: function ProjectedDock({ outside, ...props }: React.ComponentProps<typeof actual.DockLayout>) {
    // jsdom has no CSS layout. Keep the shell's projected card boxes as the
    // fixture's source of geometry, including when Retry remounts the dock.
    const projectedOutside = useMemo(() => outside && { ...outside, onPlaces: ignoreGeometryReport }, [outside]);
    return createElement(actual.DockLayout, { ...props, outside: projectedOutside });
  } };
});

const ids = ['s1', 's2', 's3'];
const menus = ['b', 'c', 'b-detail'];
const cardSelector = '#platform-main, [data-side-screen]';
const sizeSelector = '[data-pane-maximize]';
const areaSelector = '[data-board-window-area]';
const getArea = () => document.querySelector<HTMLElement>(areaSelector)!;
const retry = () => document.querySelector<HTMLButtonElement>('[data-shell-boundary]:not([hidden] *) button');

const widths = [1060, 810, 1208, 670] as const;
const actions = [
  'press', 'press without focus', 'right button with no release', 'release', 'Tab', 'open', 'choose', 'close',
  'Back', 'Forward', 'size', 'size without focus', 'Escape', 'scroll', 'resize',
  'delay list', 'list arrives', 'code arrives', 'dock fails', 'Retry',
  'drag divider', 'drag tab', 'drop', 'blur', 'operation key',
] as const;
type Action = typeof actions[number];
const stepArb = fc.record({
  action: fc.constantFrom(...actions),
  choice: fc.nat(11),
});
const neutralSteps = fc.array(stepArb, { minLength: 1, maxLength: 30 });
type Step = { action: Action; choice: number };

const stepOf = (action: Action) => fc.record({ action: fc.constant(action), choice: fc.nat(11) });

function shuffled(actions: readonly Action[]): fc.Arbitrary<Step[]> {
  return fc.shuffledSubarray([...actions], { minLength: 3 }).chain(order => fc.tuple(...order.map(stepOf)));
}

// Retry is only available after a failed drawing. Sample what the person can
// do on either side of that boundary, including resizing while it is down.
const recoverySteps = fc.tuple(
  fc.option(stepArb), fc.oneof(stepOf('size'), stepOf('size without focus'), stepOf('choose')),
  stepOf('dock fails'), stepOf('resize'), fc.option(stepArb),
  stepOf('Retry'), stepOf('resize'), fc.option(stepArb),
).map(steps => steps.filter(step => step !== null));

function visible(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element !== document.body && element.isConnected
    && !element.closest('[hidden], [inert]');
}

function installGeometry() {
  const cardBox = (card: HTMLElement, area: HTMLElement) => {
    const px = (edge: string) => Number.parseFloat(card.style.getPropertyValue(`--pane-${edge}`));
    return new DOMRect((px('left') || 0) - area.scrollLeft, px('top') || 0, px('width') || geometry.width, px('height') || 700);
  };
  const controlled = (control: Element, area: HTMLElement, index = 0) => {
    const id = control.getAttribute('aria-controls')?.split(' ')[index];
    const card = id ? document.getElementById(id) : null;
    return card && cardBox(card, area);
  };
  vi.mocked(Element.prototype.getBoundingClientRect).mockClear().mockImplementation(function (this: Element) {
    const area = this.closest<HTMLElement>(areaSelector);
    if (!area) return new DOMRect(0, 0, geometry.width, 700);
    const root = this.closest('[data-pane-dock]');
    if (root) {
      const frame = this.closest('[data-dock-group]');
      if (this.matches('[data-dock-separator]')) {
        const before = controlled(this, area);
        const after = controlled(this, area, 1);
        if (!before || !after) return new DOMRect();
        return this.getAttribute('aria-orientation') === 'vertical'
          ? new DOMRect(before.right, before.top, after.left - before.right, before.height)
          : new DOMRect(before.left, before.bottom, before.width, after.top - before.bottom);
      }
      if (!frame) return new DOMRect(8 - area.scrollLeft, 8, area.scrollWidth - 16, 684);
      const active = frame.querySelector('[data-tab-panel-id][aria-selected="true"]');
      const bounds = active && controlled(active, area);
      if (!bounds) return new DOMRect();
      const tab = this.closest('[data-tab-panel-id]');
      if (tab) {
        const tabs = [...frame.querySelectorAll('[data-tab-panel-id]')];
        return new DOMRect(bounds.left + 8 + 80 * tabs.indexOf(tab), bounds.top, 72, 24);
      }
      // Host cards already have the projected boxes. Reporting them from the dock
      // models the same layout before and after its live measurements take over.
      return bounds;
    }
    const card = this.closest<HTMLElement>(cardSelector);
    if (!card) return new DOMRect(0, 0, geometry.width, 700);
    const bounds = cardBox(card, area);
    if (this === card) return bounds;
    if (this.matches(sizeSelector)) return new DOMRect(bounds.right - 36, bounds.top, 28, 24);
    return new DOMRect(bounds.left + 16, bounds.top + 80, 100, 24);
  });
}

function installScrollport(area: HTMLElement) {
  const contentWidth = () => Math.max(geometry.width, Number.parseFloat(area.style.getPropertyValue('--pane-scroll-width')) || 0);
  let offset = 0;
  const writes: number[] = [];
  Object.defineProperties(area, {
    clientWidth: { get: () => geometry.width },
    offsetWidth: { get: () => geometry.width },
    scrollWidth: { get: contentWidth },
    scrollLeft: {
      get: () => Math.min(offset, contentWidth() - geometry.width),
      set: (value: number) => {
        offset = Math.min(Math.max(0, value), contentWidth() - geometry.width);
        writes.push(offset);
      },
    },
  });
  // Layout can clamp the browser's offset even without a scroll write. Once
  // clamped it stays there when the content grows again.
  return { writes, settle: () => { offset = area.scrollLeft; } };
}

function inView(element: HTMLElement | null, area: HTMLElement, offset = area.scrollLeft) {
  if (!visible(element) || !area.contains(element)) return false;
  const bounds = element.getBoundingClientRect();
  const { left } = area.getBoundingClientRect();
  const shift = area.scrollLeft - offset;
  if (bounds.width === 0) return false;
  if (bounds.width > area.clientWidth) {
    return bounds.right + shift > left && bounds.left + shift < left + area.clientWidth;
  }
  return bounds.left + shift >= left - 1 && bounds.right + shift <= left + area.clientWidth + 1;
}

function picture(area: HTMLElement) {
  const active = document.activeElement as HTMLElement | null;
  return {
    active,
    inView: inView(active, area),
    offset: area.scrollLeft,
    width: area.clientWidth,
    content: area.scrollWidth,
  };
}

function pointer(target: HTMLElement, type: 'pointerdown' | 'pointerup' | 'pointermove' | 'pointercancel',
  button = 0, dx = 0) {
  const { left, top, width, height } = target.getBoundingClientRect();
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button, buttons: type === 'pointerup' ? 0 : button === 2 ? 2 : 1,
    clientX: left + width / 2 + dx, clientY: top + Math.min(height / 2, 20) });
  fireEvent(target, Object.assign(event, { pointerId: 1, pointerType: 'mouse', isPrimary: true }));
}

function nativeFocus(target: HTMLElement) {
  target.focus({ preventScroll: true });
}

const stopSelector = 'a[href], button:enabled, input:enabled, [tabindex="0"]';

/** Where a step out of the panes lands: the stop of the page right before the area, or right after it. */
function pageStop(area: HTMLElement, shiftKey: boolean): HTMLElement | undefined {
  const side = shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  const stops = [...document.querySelectorAll<HTMLElement>(stopSelector)]
    .filter(stop => visible(stop) && stop.tabIndex >= 0 && !area.contains(stop) && Boolean(area.compareDocumentPosition(stop) & side));
  return shiftKey ? stops.at(-1) : stops[0];
}

/**
 * Where Tab goes by the contract (07 «포커스 순서»): the tab of a pane, the screen it shows, the next pane, and back with Shift. `to` is null where the
 * step leaves the panes. The browser takes the steps inside a screen, the dock all others. Undefined outside the panes. Cards tell the reading order by
 * their places.
 */
function tabStep(from: Element | null, area: HTMLElement, shiftKey: boolean): { to: HTMLElement | null; by: 'dock' | 'browser' } | undefined {
  const root = dock();
  if (!from || !root || root.hidden || !area.contains(from)) return undefined;
  const left = (card: HTMLElement) => card.getBoundingClientRect().left;
  const cards = [...area.querySelectorAll<HTMLElement>(cardSelector)].filter(visible).sort((a, b) => left(a) - left(b));
  const tabOf = (card: HTMLElement) => root.querySelector<HTMLElement>(`[role="tab"][aria-controls="${card.id}"]`);
  const stopsIn = (card: HTMLElement) => [...card.querySelectorAll<HTMLElement>(stopSelector)].filter(visible);
  const onTab = cards.findIndex(card => tabOf(card) === from);
  const at = onTab === -1 ? cards.findIndex(card => card.contains(from)) : onTab;
  const card = cards[at];
  if (!card) return undefined;
  const before = cards[at - 1];
  const after = cards[at + 1];
  const stops = stopsIn(card);
  const dockTo = (to: HTMLElement | null | undefined) => ({ to: to ?? null, by: 'dock' as const });
  if (from === tabOf(card)) return dockTo(shiftKey ? before && stopsIn(before).at(-1) : stops[0]);
  if (from === card) return dockTo(shiftKey ? tabOf(card) : stops[0]);
  const next = stops[stops.indexOf(from as HTMLElement) + (shiftKey ? -1 : 1)];
  return next ? { to: next, by: 'browser' } : dockTo(shiftKey ? tabOf(card) : after && tabOf(after));
}

function click(target: HTMLElement, withFocus: boolean) {
  pointer(target, 'pointerdown');
  if (withFocus) nativeFocus(target);
  pointer(target, 'pointerup');
  fireEvent.click(target);
}

const pick = <T,>(options: readonly T[], index: number): T | undefined => options[index % options.length];
const sideSet = () => JSON.stringify(shell.main.sides.map(pane => pane.id).sort());
const seeds = (process.env.PANE_FOCUS_SEEDS ?? '5067').split(',').map(Number);
const runs = Number(process.env.PANE_FOCUS_RUNS ?? 36);
const replay = process.env.PANE_FOCUS_PATH;

function mountTab(withHistory: boolean) {
  const arrange = () => seed(split(group(['p0']), ...ids.map(id => group([id]))), ids,
    [split(group(['p0']), group(['s1']), group(['s3']))]);
  if (!withHistory) return arrange();
  // A restored browser entry that closed one card. The old entry and its
  // arrangement are available to Back before the first generated event.
  const replace = history.replaceState.bind(history);
  const install = vi.spyOn(history, 'replaceState').mockImplementationOnce((state, unused, url) => {
    replace(state, unused, url);
    history.pushState({ ...state, apIdx: 1, apTab: {
      ...state.apTab, side: state.apTab.side.filter(({ id }: { id: string }) => id !== 's2'),
    } }, unused, url);
  });
  try { return arrange(); }
  finally { install.mockRestore(); }
}

it.each(seeds)('keeps the scroll and focus contract across interleaved pane events (seed %i)', async randomSeed => {
  const ready = tabDockModule.status();
  let status = ready;
  const listeners = new Set<() => void>();
  vi.spyOn(tabDockModule, 'status').mockImplementation(() => status);
  vi.spyOn(tabDockModule, 'subscribe').mockImplementation(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  });
  const consoleErrors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const scenario = fc.record({
    width: fc.constantFrom(...widths.slice(0, 3)),
    lateCode: fc.constantFrom(false, false, false, true),
    withHistory: fc.boolean(),
    steps: fc.oneof(
      { weight: 3, arbitrary: neutralSteps },
      // Generate multiple orderings of events that interact without an intervening user input.
      { weight: 1, arbitrary: shuffled(['size', 'size without focus', 'Tab', 'Escape', 'resize', 'dock fails', 'Retry', 'resize']) },
      { weight: 1, arbitrary: shuffled(['press', 'Tab', 'scroll', 'Back', 'delay list', 'list arrives', 'release']) },
      { weight: 1, arbitrary: shuffled(['right button with no release', 'Tab', 'Escape', 'resize', 'choose', 'Back']) },
      { weight: 2, arbitrary: shuffled(['drag divider', 'drag tab', 'Escape', 'resize', 'scroll', 'release', 'drop', 'blur', 'operation key']) },
      { weight: 2, arbitrary: recoverySteps },
    ),
  });
  await fc.assert(fc.asyncProperty(scenario, async ({ width, lateCode, withHistory, steps }) => {
    geometry.width = width;
    probe.holdList = false;
    probe.releaseList = undefined;
    probe.breakDock = false;
    probe.reports.length = 0;
    consoleErrors.mockClear();
    resetLiveTabsForTests();
    status = lateCode ? { status: 'loading' } : ready;
    const trace = [`width ${width}${lateCode ? ', waiting for code' : ''}${withHistory ? ', three cards with a four-card Back entry' : ''}`];
    const outside = document.createElement('button');
    outside.textContent = 'Outside the pane area';
    document.body.append(outside);
    const hitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null });
    installGeometry();
    const view = mountTab(withHistory);
    let retireInput: (() => void) | undefined;
    try {
      const area = getArea();
      const scrollport = installScrollport(area);
      let held: { target: HTMLElement; kind: 'pointer' | 'divider' | 'cancelled divider' | 'tab' } | undefined;
      let givenCard: HTMLElement | null = null;
      let focusRequest = shell.main.sideFocus.get();
      const unsubscribe = shell.main.sideFocus.subscribe(() => {
        const next = shell.main.sideFocus.get();
        // A press, a key or a step in the history that ends the request gives nothing.
        const ended = ['pointerdown', 'keydown', 'popstate'].includes(window.event?.type ?? '');
        if (!next && !ended && focusRequest?.focus === 'give') {
          const card = focusRequest.pane === '' ? first() : side(focusRequest.pane);
          if (card?.contains(document.activeElement)) givenCard = card;
        }
        focusRequest = next;
      });
      retireInput = unsubscribe;
      let claimedFocus: HTMLElement | undefined;
      let waitingChoice: string | undefined;
      let furthest = withHistory ? 1 : 0;
      let sawMaximized = false;
      let retired = false;
      await shell.settle();
      if (!lateCode) await waitFor(() => {
        expect(dock()).toBeTruthy();
        expect(side('s3')?.querySelector('input')).toBeTruthy();
      });
      let reportedSides = sideSet();
      let before = picture(area);

      for (const { action, choice } of steps) {
        // LiveTabs reports a new address before input can reach its size controls, except when this fixture withholds the report.
        if (probe.holdList && reportedSides !== sideSet() && (action === 'size' || action === 'size without focus' || action === 'Escape')) continue;
        // A press ends older requests. A new request can still arrive while
        // the pointer is held, just like a layout change or async delivery.
        if (held && !(['release', 'Tab', 'Escape', 'resize', 'scroll', 'drop', 'blur', 'choose', 'list arrives', 'code arrives', 'dock fails', 'Back', 'Forward', 'operation key'] as Action[]).includes(action)) continue;
        if (held?.kind === 'tab' && (action === 'Tab' || action === 'Escape' || action === 'choose')) continue;
        const heldBefore = held !== undefined;

        const cards = [first(), ...shell.main.sides.map(({ id }) => side(id))].filter(visible);
        const controls = cards.flatMap(card => [...card.querySelectorAll<HTMLElement>(`input, ${sizeSelector}`)].filter(visible));
        const sizes = cards.flatMap(card => [...card.querySelectorAll<HTMLButtonElement>(sizeSelector)].filter(visible));
        const enlarged = sizes.find(button => button.getAttribute('aria-label') === '원래 크기로');
        const historyIndex = Number(history.state.apIdx);
        const commits = probe.shellCommits;
        const errors = consoleErrors.mock.calls.length;
        const writes = scrollport.writes.length;
        givenCard = null;
        let dockMovedFocus = false;
        let focusIntent: HTMLElement | undefined;
        let buttonRestore: HTMLElement | undefined;
        let shellMayFocus = false;
        let chosen: string | undefined;
        let addressChanged = false;
        let manualOffset: number | undefined;
        let detail = '';

        await act(async () => {
          switch (action) {
            case 'press':
            case 'press without focus':
            case 'right button with no release': {
              waitingChoice = undefined;
              const pressTarget = pick([...controls.filter(control => inView(control, area)), outside], choice)!;
              const lostRelease = action === 'right button with no release';
              pointer(pressTarget, 'pointerdown', lostRelease ? 2 : 0);
              if (action === 'press') {
                focusIntent = pressTarget;
                nativeFocus(pressTarget);
              } else if (visible(before.active)) focusIntent = before.active;
              if (action === 'press' && choice % 2 !== 0) held = { target: pressTarget, kind: 'pointer' };
              else if (!lostRelease) pointer(pressTarget, 'pointerup');
              detail = [pressTarget.closest(cardSelector)?.id ?? 'outside', pressTarget.matches(sizeSelector) ? 'size' : pressTarget.tagName.toLowerCase()].join(' ');
              break;
            }
            case 'release':
              if (held && held.kind !== 'tab') {
                pointer(held.target.isConnected ? held.target : document.body, 'pointerup', 0, 24);
                held = undefined;
              }
              break;
            case 'operation key': {
              waitingChoice = undefined;
              const key = pick(['x', 'c', 'ArrowDown'], choice)!;
              fireEvent.keyDown(before.active ?? document.body, { key, ctrlKey: key === 'c' });
              detail = key === 'c' ? 'Ctrl+C' : key;
              break;
            }
            case 'drag divider':
            case 'drag tab': {
              const selector = action === 'drag divider' ? '[data-dock-separator]' : '[data-tab-panel-id][draggable="true"]';
              const target = pick([...area.querySelectorAll<HTMLElement>(`[data-pane-dock] ${selector}`)].filter(item => inView(item, area)), choice);
              if (!target) break;
              waitingChoice = undefined;
              pointer(target, 'pointerdown');
              if (action === 'drag divider') {
                pointer(target, 'pointermove', 0, 24);
                held = { target, kind: target.closest('[data-dock-resizing]') ? 'divider' : 'pointer' };
              } else {
                fireEvent.dragStart(target);
                pointer(target, 'pointercancel');
                held = { target, kind: 'tab' };
              }
              detail = target.getAttribute('aria-controls') ?? '';
              break;
            }
            case 'drop':
              if (held?.kind === 'tab') {
                // Drop outside the dock, then deliver dragend even for a detached source.
                fireEvent.drop(outside);
                fireEvent.dragEnd(held.target);
                held = undefined;
              }
              break;
            case 'blur':
              if (before.active) {
                fireEvent.blur(before.active);
                fireEvent.focusOut(before.active);
              }
              fireEvent.blur(window);
              if (held?.kind !== 'tab') held = undefined;
              break;
            case 'Tab': {
              waitingChoice = undefined;
              const dockStops = [...area.querySelectorAll<HTMLElement>('[data-pane-dock] [role="tab"][tabindex="0"], [data-pane-dock] [data-dock-separator]')].filter(visible);
              const stops = [...dockStops, ...controls, outside];
              const shiftKey = choice % 2 !== 0;
              const from = stops.indexOf(before.active!);
              const to = from < 0 ? (shiftKey ? stops.length - 1 : 0) : (from + (shiftKey ? -1 : 1) + stops.length) % stops.length;
              focusIntent = stops[to];
              // The dock moves the focus itself where the page order is not the reading order. Else the browser does, and shows it.
              const step = tabStep(before.active, area, shiftKey);
              const leaving = step?.to === null ? pageStop(area, shiftKey) : undefined;
              dockMovedFocus = !fireEvent.keyDown(before.active ?? document.body, { key: 'Tab', shiftKey });
              if (step?.to) {
                focusIntent = step.to;
                expect(dockMovedFocus, `Tab was taken by the wrong side: ${trace.join(' → ')}`).toBe(step.by === 'dock');
              }
              if (!dockMovedFocus) nativeFocus(focusIntent);
              else if (step?.to) expect(document.activeElement, `Tab went to the wrong place: ${trace.join(' → ')}`).toBe(step.to);
              else {
                expect(leaving, `the dock took a Tab with nowhere to go: ${trace.join(' → ')}`).toBeDefined();
                expect(document.activeElement, `Tab left the panes for the wrong place: ${trace.join(' → ')}`).toBe(leaving);
                focusIntent = leaving!;
              }
              detail = `${focusIntent.closest(cardSelector)?.id ?? 'outside'}${shiftKey ? ' backwards' : ''}`;
              break;
            }
            case 'open': {
              const menu = pick(menus.filter(id => !shell.main.sides.some(pane => pane.screen.menuId === id)), choice);
              if (!menu) break;
              detail = menu;
              shellMayFocus = true;
              addressChanged = await shell.beside(menu);
              if (addressChanged) claimedFocus = undefined;
              break;
            }
            case 'choose': {
              const id = pick(['', ...shell.main.sides.map(pane => pane.id)], choice)!;
              chosen = id;
              detail = id || 'main';
              shellMayFocus = true;
              shell.main.sideFocus.ask(id);
              claimedFocus = undefined;
              break;
            }
            case 'close': {
              const id = pick(shell.main.sides.map(pane => pane.id), choice);
              if (!id) break;
              detail = id;
              addressChanged = shell.main.closeSide(id);
              shellMayFocus = addressChanged;
              break;
            }
            case 'Back':
            case 'Forward': {
              if (action === 'Back' ? historyIndex <= 0 : historyIndex >= furthest) break;
              waitingChoice = undefined;
              shellMayFocus = true;
              await shell.go(() => { if (action === 'Back') history.back(); else history.forward(); });
              break;
            }
            case 'size':
            case 'size without focus': {
              const button = enlarged ?? pick(sizes, choice);
              if (!button || !inView(button, area)) break;
              const card = button.closest<HTMLElement>(cardSelector)!;
              detail = card.id;
              claimedFocus = undefined;
              if (enlarged) buttonRestore = card;
              else {
                // A new maximize is the only input that can start a new one.
                retired = false;
                sawMaximized = false;
              }
              click(button, action === 'size');
              break;
            }
            case 'Escape': {
              if (held?.kind === 'divider') {
                fireEvent.keyDown(before.active ?? document.body, { key: 'Escape' });
                held = { ...held, kind: 'cancelled divider' };
                break;
              }
              const target = before.active ?? document.body;
              const card = enlarged?.closest<HTMLElement>(cardSelector);
              if (!card?.contains(target)) {
                fireEvent.keyDown(target, { key: 'Escape' });
                break;
              }
              buttonRestore = card;
              claimedFocus = undefined;
              detail = buttonRestore.id;
              if (enlarged && choice % 2 === 0 && target !== enlarged) {
                enlarged.onfocus = () => {
                  enlarged.onfocus = null;
                  nativeFocus(outside);
                  focusIntent = outside;
                };
                detail += ' hands off';
              }
              shellMayFocus = true;
              fireEvent.keyDown(target, { key: 'Escape' });
              break;
            }
            case 'scroll':
              area.scrollLeft = (area.scrollWidth - area.clientWidth) * (choice % 4) / 3;
              manualOffset = area.scrollLeft;
              fireEvent.scroll(area);
              detail = String(area.scrollLeft);
              break;
            case 'resize': {
              const next = pick(widths, choice)!;
              resize(next);
              detail = String(next);
              break;
            }
            case 'delay list':
              probe.holdList = true;
              break;
            case 'list arrives':
              probe.holdList = false;
              probe.releaseList?.();
              probe.releaseList = undefined;
              shellMayFocus = true;
              break;
            case 'code arrives':
              status = ready;
              for (const listener of listeners) listener();
              shellMayFocus = true;
              break;
            case 'dock fails':
              if (!dock() || retry()) break;
              probe.breakDock = true;
              detail = 'render';
              // Unchanged geometry. The delivery invalidates the mounted dock.
              view.rerender(shell.app());
              break;
            case 'Retry': {
              const button = retry();
              if (!button) break;
              detail = 'activate';
              probe.breakDock = false;
              shellMayFocus = true;
              if (choice % 2 === 0) claimedFocus = undefined;
              click(button, choice % 2 === 0);
              break;
            }
          }
        });
        if ((heldBefore && !held) || action === 'size' || action === 'size without focus' || action === 'Retry') await shell.settle();
        if (!probe.holdList) reportedSides = sideSet();
        if (addressChanged) furthest = Number(history.state.apIdx);
        scrollport.settle();
        trace.push(detail ? `${action} (${detail})` : action);
        const context = trace.join(' → ');
        const after = picture(area);
        const retained = visible(before.active) && before.active === after.active;
        const previousOffset = Math.min(before.offset, after.content - after.width);
        const wrote = scrollport.writes.length > writes;
        const pointerHeld = Boolean(held);
        const focusedByShell = shellMayFocus && after.active !== before.active && area.contains(after.active);
        const restoreFocus = buttonRestore?.querySelector<HTMLElement>(sizeSelector);
        // A choice made while the dock or list is unavailable can give focus when it arrives.
        const arrivingChoice = action === 'code arrives' || action === 'list arrives' ? waitingChoice : undefined;
        const expectedChoice = chosen ?? arrivingChoice;
        const chosenCard = expectedChoice === undefined ? null : expectedChoice === '' ? first() : side(expectedChoice);
        const choiceTarget = chosenCard?.contains(after.active)
          ? chosenCard.getBoundingClientRect().width <= after.width ? chosenCard : after.active
          : null;
        if (chosen !== undefined) waitingChoice = chosen;
        if (choiceTarget || focusIntent || addressChanged) waitingChoice = undefined;
        if (focusIntent) claimedFocus = focusIntent;
        if (visible(claimedFocus ?? null)) expect(after.active === claimedFocus, `focus taken: ${context}`).toBe(true);
        else claimedFocus = undefined;
        const requestedFocus = focusedByShell && chosenCard?.contains(after.active);
        if (pointerHeld && visible(before.active) && !focusIntent && !restoreFocus && !requestedFocus) {
          expect(retained, `held focus taken: ${context}`).toBe(true);
        }
        if (restoreFocus && !focusIntent && visible(restoreFocus)) {
          expect(after.active === restoreFocus, `restore focus: ${context}`).toBe(true);
          expect(inView(restoreFocus, area), `restore visibility: ${context}`).toBe(true);
          claimedFocus = restoreFocus;
        }
        if (choiceTarget) expect(inView(choiceTarget, area), `chosen card clipped: ${context}`).toBe(true);
        const restoreRevealed = restoreFocus && after.active === restoreFocus;
        if (manualOffset === undefined && !(givenCard || restoreRevealed)) {
          expect(wrote, `unexpected horizontal scroll ${before.offset} → ${after.offset}: ${context}`).toBe(false);
          expect(after.offset, context).toBe(previousOffset);
        }
        if (manualOffset !== undefined) {
          expect(scrollport.writes.length - writes, `extra writes after manual scroll: ${context}`).toBe(1);
          expect(after.offset, `manual scroll undone: ${context}`).toBe(manualOffset);
        }

        const dockElement = dock();
        const loading = !!area.querySelector('[data-pane-loading]');
        const dockReady = dockElement && !dockElement.hidden && !loading && !retry();
        if (!loading && !document.querySelector('[data-shell-boundary]:not([hidden] *)')) {
          const nowMaximized = sizesForDrawing().some(button => button.getAttribute('aria-label') === '원래 크기로');
          if (dockReady && buttonRestore) expect(nowMaximized, `restore did not end maximize: ${context}`).toBe(false);
          if (retired) expect(nowMaximized, `retired maximize: ${context}`).toBe(false);
          if (sawMaximized && !nowMaximized) retired = true;
          sawMaximized ||= nowMaximized;
        }
        if (dockReady && action === 'Retry' && detail === 'activate') {
          const drawing = readDrawing();
          const tabs = drawing.groups.flatMap(group => group.tabs);
          expect(tabs.map(tab => tab.id).sort(), `missing tab: ${context}`)
            .toEqual([first().id, ...shell.main.sides.map(({ id }) => side(id).id)].sort());
          const active = drawing.groups.filter(group => !group.hidden).flatMap(group => group.tabs.filter(tab => tab.active));
          const front = drawing.cards.filter(card => !card.hidden && !card.inert && card.mounted);
          expect(front.map(card => card.id).sort(), `missing Retry card: ${context}`).toEqual(active.map(tab => tab.id).sort());
          expect(front.length, `empty Retry: ${context}`).toBeGreaterThan(0);
        }

        expect(probe.shellCommits - commits, `commit budget: ${context}`).toBeLessThan(40);
        const unexpected = consoleErrors.mock.calls.slice(errors).flat().map(String)
          .filter(message => /Too many re-renders|Maximum update depth exceeded/.test(message));
        expect(unexpected, `render loop: ${context}`).toEqual([]);
        before = after;
      }
    } finally {
      retireInput?.();
      probe.breakDock = false;
      probe.holdList = false;
      probe.releaseList = undefined;
      view.unmount();
      view.container.remove();
      outside.remove();
      if (hitTest) Object.defineProperty(document, 'elementFromPoint', hitTest);
      else Reflect.deleteProperty(document, 'elementFromPoint');
    }
  }), { seed: randomSeed, numRuns: runs + 3, path: replay, endOnFailure: replay !== undefined, examples: [
    [{ width: 1060, lateCode: false, withHistory: true, steps: [
      { action: 'press', choice: 4 }, { action: 'drag divider', choice: 0 }, { action: 'Escape', choice: 0 },
      { action: 'resize', choice: 1 }, { action: 'release', choice: 0 },
    ] }],
    [{ width: 810, lateCode: false, withHistory: false, steps: [
      { action: 'Tab', choice: 1 }, { action: 'Tab', choice: 1 },
    ] }],
    // The whole way through the panes and back. Random steps seldom stand where the dock has to move the focus.
    [{ width: 1060, lateCode: false, withHistory: false, steps: [
      ...Array.from({ length: 16 }, () => ({ action: 'Tab' as const, choice: 0 })), ...Array.from({ length: 16 }, () => ({ action: 'Tab' as const, choice: 1 })),
    ] }],
  ] });
}, Math.max(120_000, runs * 1_000));

function sizesForDrawing() {
  return [...getArea().querySelectorAll<HTMLElement>(sizeSelector)].filter(visible);
}

it.each([
  ['pair', 1208, split(group(['p0']), group(['s1'])), ['s1']],
  ['stacked pair', 500, split(group(['p0']), group(['s1'])), ['s1']],
  ['dock', 1208, split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']],
] as const)('follows a record place across close, Back and Forward in a %s', async (_, width, tree, sideIds) => {
  geometry.width = width;
  seed(tree, sideIds, undefined, 'p0', true);
  const port = (id: string) => id ? side(id).querySelector<HTMLElement>('[data-side-scroll]')! : first();
  const setOffset = (element: HTMLElement, top: number) => {
    fireEvent.wheel(element);
    element.scrollTop = top;
    fireEvent.scroll(element);
  };
  await waitFor(() => { expect(probe.strip?.inFront).toContain('s1'); });
  await within(side('s1')).findByRole('textbox');
  setOffset(first(), 67);
  setOffset(port('s1'), 149);
  act(() => { port('s1').closest<HTMLElement>(cardSelector)!.querySelector('input')!.focus(); });
  const close = within(first()).getByRole('button', { name: '첫 화면 닫기' });
  fireEvent.click(close);
  const check = async (promoted: boolean, offset: number) => {
    const id = promoted ? '' : 's1';
    await waitFor(() => {
      const card = id ? side(id) : first();
      expect(visible(card), `visible role: ${id || 'first'}`).toBe(true);
      expect(document.activeElement?.closest(cardSelector)?.id, `focus at ${location.pathname}`).toBe(card.id);
      expect(document.activeElement === card, `focused control: ${document.activeElement?.tagName}`).toBe(true);
      expect(port(id).scrollTop, `scroll at ${location.pathname}`).toBe(offset);
      if (!promoted) expect(first().scrollTop).toBe(0);
    });
  };
  await check(true, 149);
  const offsets = fc.sample(fc.tuple(fc.integer({ min: 151, max: 299 }), fc.integer({ min: 301, max: 499 })), { seed: width, numRuns: 2 });
  for (const [mainOffset, sideOffset] of offsets) {
    setOffset(first(), mainOffset);
    await shell.go(() => history.back());
    await check(false, mainOffset);
    setOffset(port('s1'), sideOffset);
    setOffset(first(), 67);
    await shell.go(() => history.forward());
    await check(true, sideOffset);
  }
});

it('brings a promoted screen back to the front of its old dock group', async () => {
  seed(group(['p0', 's1']), ['s1'], undefined, 'p0', true);
  const close = await within(first()).findByRole('button', { name: '첫 화면 닫기' });
  act(() => { close.focus(); });
  fireEvent.click(close);
  const field = await within(first()).findByRole('textbox', { name: 'b note' });
  act(() => { field.focus(); });
  await shell.go(() => history.back());
  await waitFor(() => {
    expect(visible(side('s1'))).toBe(true);
    expect(document.activeElement === side('s1')).toBe(true);
    expect(first().hidden).toBe(true);
  });
});

it('leaves focus and scroll in a card with the same role during promotion and traversal', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2'], undefined, 'p0', true);
  const field = await within(side('s2')).findByRole('textbox', { name: 'c note' });
  const port = side('s2').querySelector<HTMLElement>('[data-side-scroll]')!;
  act(() => { field.focus(); });
  port.scrollTop = 231;
  fireEvent.scroll(port);
  fireEvent.click(within(first()).getByRole('button', { name: '첫 화면 닫기' }));
  const check = () => {
    expect(document.activeElement === field).toBe(true);
    expect(port.scrollTop).toBe(231);
  };
  check();
  await shell.go(() => history.back());
  check();
  await shell.go(() => history.forward());
  check();
});
