/*
 * State                         | Events that can change it
 * Area width, drawn places      | resize, open, choose, close, Back, Forward,
 * and content width             | tab list arrives, dock code arrives, dock fails, Retry
 * Scroll offset                 | manual scroll, keyboard focus, shell focus, moved layout
 * Focused control and visibility| press with/without native focus, Tab, controls handing off focus
 * Last input and held pointer   | press, hold, right button with no release, release, Tab, Escape
 * Maximized card                | size button, Escape, address/width changes, Retry
 * Dock ready / waiting / failed | delivery of list or code, dock failure, Retry
 */

import { act, fireEvent } from '@testing-library/react';
import * as fc from 'fast-check';
import { expect, it, vi } from 'vitest';
import * as shell from '../../tabs/__tests__/test-support';
import { resetLiveTabsForTests } from '../../tabs/liveTabsSession';
import { tabDockModule } from '../usePanes';
import { dock, first, geometry, group, probe, readDrawing, resize, seed, side, split } from './test-support';

const ids = ['s1', 's2', 's3'];
const menus = ['b', 'c', 'b-detail'];
const cardSelector = '#platform-main, [data-side-screen]';
const sizeSelector = '[data-pane-maximize]';
const areaSelector = '[data-board-window-area]';
const getArea = () => document.querySelector<HTMLElement>(areaSelector)!;
const retry = () => document.querySelector<HTMLButtonElement>('[data-shell-boundary]:not([hidden] *) button');

const widths = [1060, 810, 1208, 670] as const;
const actions = [
  'press', 'press without focus', 'hold', 'right button with no release', 'release', 'Tab', 'open', 'choose', 'close',
  'Back', 'Forward', 'size', 'size without focus', 'Escape', 'scroll', 'resize',
  'delay list', 'list arrives', 'code arrives', 'dock fails', 'Retry',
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
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    if (this.closest('[data-pane-dock]')) return new DOMRect();
    const card = this.closest<HTMLElement>(cardSelector);
    if (!card) return new DOMRect(0, 0, geometry.width, 700);
    const area = card.parentElement!;
    const width = Number.parseFloat(card.style.getPropertyValue('--pane-width')) || geometry.width;
    const left = (Number.parseFloat(card.style.getPropertyValue('--pane-left')) || 0) - area.scrollLeft;
    if (this === card) return new DOMRect(left, 0, width, 700);
    if (this.matches(sizeSelector)) return new DOMRect(left + width - 36, 0, 28, 24);
    return new DOMRect(left + 16, 80, 100, 24);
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
  if (element.matches(cardSelector) && bounds.width > area.clientWidth) {
    return bounds.right + shift > left && bounds.left + shift < left + area.clientWidth;
  }
  return bounds.left + shift >= left - 1 && bounds.right + shift <= left + area.clientWidth + 1;
}

function picture(area: HTMLElement) {
  const drawing = readDrawing();
  const active = document.activeElement as HTMLElement | null;
  return {
    drawing,
    active,
    inView: inView(active, area),
    offset: area.scrollLeft,
    width: area.clientWidth,
    content: area.scrollWidth,
    places: JSON.stringify([drawing.basis, drawing.stack, drawing.cards.filter(card => !card.hidden).map(card => [card.id, card.box])]),
  };
}

function pointer(target: HTMLElement, type: 'pointerdown' | 'pointerup', button = 0) {
  const event = new MouseEvent(type, { bubbles: true, button, buttons: type === 'pointerup' ? 0 : button === 2 ? 2 : 1 });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  fireEvent(target, event);
}

function nativeFocus(target: HTMLElement) {
  target.focus({ preventScroll: true });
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
      { weight: 1, arbitrary: shuffled(['press', 'Tab', 'scroll', 'Back', 'delay list', 'hold', 'list arrives', 'release']) },
      { weight: 1, arbitrary: shuffled(['right button with no release', 'Tab', 'Escape', 'resize', 'choose', 'Back']) },
      { weight: 2, arbitrary: recoverySteps },
    ),
  });
  await fc.assert(fc.asyncProperty(scenario, async ({ width, lateCode, withHistory, steps }) => {
    geometry.width = width;
    probe.holdList = false;
    probe.releaseList = undefined;
    probe.breakDock = false;
    probe.reports.length = 0;
    resetLiveTabsForTests();
    status = lateCode ? { status: 'loading' } : ready;
    const trace = [`width ${width}${lateCode ? ', waiting for code' : ''}${withHistory ? ', three cards with a four-card Back entry' : ''}`];
    const outside = document.createElement('button');
    outside.textContent = 'Outside the pane area';
    document.body.append(outside);
    installGeometry();
    const view = mountTab(withHistory);
    try {
      const area = getArea();
      const scrollport = installScrollport(area);
      let held: { target: HTMLElement; releaseExpected: boolean } | undefined;
      let claimedFocus: HTMLElement | undefined;
      let lastInput: 'key' | 'pointer' | null = null;
      let furthest = withHistory ? 1 : 0;
      let sawMaximized = false;
      let retired = false;
      await shell.settle();
      let reportedSides = sideSet();

      for (const { action, choice } of steps) {
        // LiveTabs reports a new address before input can reach its size controls, except when this fixture withholds the report.
        if (probe.holdList && reportedSides !== sideSet() && (action === 'size' || action === 'size without focus' || action === 'Escape')) continue;
        const before = picture(area);
        const cards = [first(), ...shell.main.sides.map(({ id }) => side(id))].filter(visible);
        const controls = cards.flatMap(card => [...card.querySelectorAll<HTMLElement>(`input, ${sizeSelector}`)].filter(visible));
        const pressTarget = pick([...controls.filter(control => inView(control, area)), outside], choice)!;
        const sizes = cards.flatMap(card => [...card.querySelectorAll<HTMLButtonElement>(sizeSelector)].filter(visible));
        const enlarged = sizes.find(button => button.getAttribute('aria-label') === '원래 크기로');
        const historyIndex = Number(history.state.apIdx);
        const commits = probe.shellCommits;
        const errors = consoleErrors.mock.calls.length;
        const writes = scrollport.writes.length;
        let focusIntent: HTMLElement | undefined;
        let buttonRestore: HTMLElement | undefined;
        let shellMayFocus = false;
        let chosen: string | undefined;
        let addressChanged = false;
        let manualOffset: number | undefined;
        let detail = '';

        // A press ends older requests. A new request can still arrive while
        // the pointer is held, just like a layout change or async delivery.
        if (held && !(['release', 'Tab', 'Escape', 'resize', 'choose', 'list arrives', 'code arrives', 'dock fails', 'Back', 'Forward'] as Action[]).includes(action)) continue;

        await act(async () => {
          switch (action) {
            case 'press':
            case 'press without focus':
            case 'hold':
            case 'right button with no release': {
              const lostRelease = action === 'right button with no release';
              pointer(pressTarget, 'pointerdown', lostRelease ? 2 : 0);
              lastInput = 'pointer';
              if (action === 'press' || (action === 'hold' && choice % 2 === 0)) {
                focusIntent = pressTarget;
                nativeFocus(pressTarget);
              } else if (visible(before.active)) focusIntent = before.active;
              if (action === 'hold' || lostRelease) held = { target: pressTarget, releaseExpected: !lostRelease };
              else pointer(pressTarget, 'pointerup');
              detail = [pressTarget.closest(cardSelector)?.id ?? 'outside', pressTarget.matches(sizeSelector) ? 'size' : pressTarget.tagName.toLowerCase()].join(' ');
              break;
            }
            case 'release':
              if (held?.releaseExpected) {
                pointer(held.target.isConnected ? held.target : document.body, 'pointerup');
                held = undefined;
              }
              break;
            case 'Tab': {
              const stops = [...controls, outside];
              const shiftKey = choice % 2 !== 0;
              const from = stops.indexOf(before.active!);
              const to = from < 0 ? (shiftKey ? stops.length - 1 : 0) : (from + (shiftKey ? -1 : 1) + stops.length) % stops.length;
              focusIntent = stops[to];
              fireEvent.keyDown(before.active ?? document.body, { key: 'Tab', shiftKey });
              nativeFocus(focusIntent);
              lastInput = 'key';
              held = undefined;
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
              lastInput = 'pointer';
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
              lastInput = 'key';
              held = undefined;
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
              lastInput = 'pointer';
              break;
            }
          }
        });
        if (!probe.holdList) reportedSides = sideSet();
        if (addressChanged) furthest = Number(history.state.apIdx);
        scrollport.settle();
        trace.push(detail ? `${action} (${detail})` : action);
        const context = trace.join(' → ');
        const after = picture(area);
        const changed = before.places !== after.places || before.content !== after.content || before.width !== after.width;
        const retained = visible(before.active) && before.active === after.active;
        const keptInView = retained && before.inView && changed;
        const previousOffset = Math.min(before.offset, after.content - after.width);
        const wouldClip = !inView(after.active, area, previousOffset);
        const wrote = scrollport.writes.length > writes;
        const pointerHeld = Boolean(held);
        const keyboardFocus = action === 'Tab' && lastInput === 'key' && after.active !== before.active;
        const focusedByShell = shellMayFocus && after.active !== before.active && area.contains(after.active);
        const restoreFocus = buttonRestore?.querySelector<HTMLElement>(sizeSelector);
        const chosenCard = chosen === undefined ? null : chosen === '' ? first() : side(chosen);
        const revealChoice = chosenCard?.contains(after.active) && wouldClip;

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
        if (action !== 'scroll' && !pointerHeld && keptInView) {
          expect(after.inView, `retained focus clipped: ${context}`).toBe(true);
        }
        const otherShellFocus = focusedByShell && chosen === undefined;
        if (action !== 'scroll' && !(keyboardFocus || otherShellFocus || revealChoice || restoreFocus || (keptInView && wouldClip && !pointerHeld))) {
          expect(wrote, `unexpected horizontal scroll ${before.offset} → ${after.offset}: ${context}`).toBe(false);
          expect(after.offset, context).toBe(previousOffset);
        }
        if (manualOffset !== undefined) {
          expect(scrollport.writes.length - writes, `extra writes after manual scroll: ${context}`).toBe(1);
          expect(after.offset, `manual scroll undone: ${context}`).toBe(manualOffset);
        }

        const dockReady = dock() && !after.drawing.dockHidden && !after.drawing.retry && !after.drawing.loading;
        if (!after.drawing.visibleNotice && !after.drawing.loading) {
          const nowMaximized = sizesForDrawing().some(button => button.getAttribute('aria-label') === '원래 크기로');
          if (dockReady && buttonRestore) expect(nowMaximized, `restore did not end maximize: ${context}`).toBe(false);
          if (retired) expect(nowMaximized, `retired maximize: ${context}`).toBe(false);
          if (sawMaximized && !nowMaximized) retired = true;
          sawMaximized ||= nowMaximized;
        }
        if (dockReady && action === 'Retry' && detail === 'activate') {
          const tabs = after.drawing.groups.flatMap(group => group.tabs);
          expect(tabs.map(tab => tab.id).sort(), `missing tab: ${context}`)
            .toEqual([first().id, ...shell.main.sides.map(({ id }) => side(id).id)].sort());
          const active = after.drawing.groups.filter(group => !group.hidden).flatMap(group => group.tabs.filter(tab => tab.active));
          const front = after.drawing.cards.filter(card => !card.hidden && !card.inert && card.mounted);
          expect(front.map(card => card.id).sort(), `missing Retry card: ${context}`).toEqual(active.map(tab => tab.id).sort());
          expect(front.length, `empty Retry: ${context}`).toBeGreaterThan(0);
        }

        expect(probe.shellCommits - commits, `commit budget: ${context}`).toBeLessThan(40);
        const unexpected = consoleErrors.mock.calls.slice(errors).flat().map(String)
          .filter(message => /Too many re-renders|Maximum update depth exceeded/.test(message));
        expect(unexpected, `render loop: ${context}`).toEqual([]);
      }
    } finally {
      probe.breakDock = false;
      probe.holdList = false;
      probe.releaseList = undefined;
      view.unmount();
      outside.remove();
    }
  }), { seed: randomSeed, numRuns: runs, path: process.env.PANE_FOCUS_PATH });
}, seeds.length === 1 && runs <= 48 ? 30_000 : Math.max(120_000, runs * 1_000));

function sizesForDrawing() {
  return [...getArea().querySelectorAll<HTMLElement>(sizeSelector)].filter(visible);
}
