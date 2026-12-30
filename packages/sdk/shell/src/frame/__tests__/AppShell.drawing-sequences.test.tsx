import { address, dock, drawingLog, first, geometry, group, MAIN_CARD_ID, probe, pushSides, readDrawing, resize, reviewer, seed, side, split } from './test-support';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { expect, it, vi } from 'vitest';
import * as shell from '../../tabs/__tests__/test-support';
import { reloadApp } from '../reload';
import { tabDockModule } from '../usePanes';

vi.mock('../reload', () => ({ reloadApp: vi.fn() }));

type Address = 'one' | 'plain' | 'group' | 'three';
const addresses: Record<Address, readonly string[]> = { one: [], plain: ['s2'], group: ['s1'], three: ['s1', 's2'] };
const steps = ['throw', 'recover', 'one', 'plain', 'group', 'three', 'open', 'close', 'retry', 'revision', 'switch'] as const;
type Step = typeof steps[number];
type Start = 'cold' | 'warm' | 'download';
type Model = {
  target: Address;
  good: Address | null;
  fault: 'render' | 'download' | null;
  failed: boolean;
  review: boolean;
};
const requiresDock = (target: Address) => target === 'group' || target === 'three';
function initial(start: Start): Model {
  return {
    target: start === 'warm' ? 'plain' : 'three',
    good: start === 'warm' ? 'plain' : null,
    fault: start === 'warm' ? null : start === 'cold' ? 'render' : 'download',
    failed: start !== 'warm',
    review: false,
  };
}

function advance(previous: Model, step: Step): Model | undefined {
  if ((step === 'open' && previous.review) || (step === 'close' && !previous.review)
    || (step === 'retry' && (!previous.failed || previous.review))
    || step === previous.target
    || (step === 'throw' && previous.fault !== null)
    || (step === 'recover' && previous.fault !== 'render')) return;
  const next = { ...previous };
  if (step === 'one' || step === 'plain' || step === 'group' || step === 'three') next.target = step;
  if (step === 'throw' && next.fault !== 'download') next.fault = 'render';
  if (step === 'recover' && next.fault !== 'download') next.fault = null;
  if (step === 'open' || step === 'close') next.review = step === 'open';
  if (step === 'switch') next.good = null;
  if (step === 'switch' || step === 'revision') next.review = false;
  if (!requiresDock(next.target) || step === 'retry' || step === 'revision' || step === 'switch') next.failed = false;
  if (!next.review && !next.failed) {
    next.failed = requiresDock(next.target) && next.fault !== null;
    if (!next.failed) next.good = next.target;
  }
  return next;
}

const length = 2;
function* sequences(model: Model, prefix: Step[] = []): Generator<Step[]> {
  if (prefix.length) yield prefix;
  if (prefix.length === length) return;
  for (const step of steps) {
    const next = advance(model, step);
    if (next) yield* sequences(next, [...prefix, step]);
  }
}

const rows = (['cold', 'warm', 'download'] as const).flatMap(start =>
  [...sequences(initial(start))].map(path => ({ name: `${start} / ${path.join(' / ')}`, start, path })));
const named: { name: string; start: Start; path: Step[] }[] = [
  { name: 'C10', start: 'warm', path: ['three', 'throw', 'open', 'one', 'recover', 'three', 'close'] },
  { name: 'C14', start: 'cold', path: ['recover', 'group'] },
  { name: 'C15', start: 'warm', path: ['three', 'throw', 'open', 'one', 'three', 'one', 'three', 'close', 'open', 'one', 'three', 'close'] },
  { name: 'concealed destination', start: 'warm', path: ['open', 'three', 'throw', 'recover', 'close'] },
  { name: 'remaining cards fill the failed dock after a close', start: 'warm', path: ['three', 'throw', 'group'] },
  { name: 'renewal keeps the plain pair after a grouped dock download failure', start: 'download', path: ['plain', 'group', 'revision'] },
  { name: 'renewal keeps the plain pair after a three-screen dock download failure', start: 'download', path: ['plain', 'three', 'revision'] },
];

const retry = () => document.querySelector<HTMLButtonElement>('[data-shell-boundary]:not([hidden] *) button');
const visibleTabs = (picture: Address) => requiresDock(picture) ? ['p0', ...addresses[picture]] : [];
const front = (picture: Address, target: Address) => [
  'platform-main',
  ...addresses[picture].filter(id => picture !== 'group' && addresses[target].includes(id)).map(id => `platform-side-${id}`),
];
const cardTargets: Readonly<Partial<Record<string, string>>> = { p0: 'platform-main', s1: 'platform-side-s1', s2: 'platform-side-s2' };
const handleTargets = ['platform-main platform-side-s1', 'platform-side-s1 platform-side-s2'];

function cardBoxes(picture: Address, width: number, target: Address): number[][] {
  // The fixture is 700px tall, with an 8px frame, 8px gaps and a 40px grouped tab strip.
  if (picture === 'group') return [[9, 49, width - 18, 642]];
  if (picture !== 'three') return [];
  const inner = width - 16;
  if (target === 'group') {
    const half = Math.round(inner / 2);
    return [[8, 8, half - 4, 684], [8 + half + 4, 8, inner - half - 4, 684]];
  }
  const third = Math.round(inner / 3);
  const gap = 8 / 3;
  return [
    [8, 8, third - 2 * gap, 684],
    [8 + third + gap, 8, third - 2 * gap, 684],
    [8 + 2 * (third + gap), 8, inner - 2 * third - 2 * gap, 684],
  ];
}

it.each([...named, ...rows])('$name', async ({ name, start, path }) => {
  drawingLog.commits = [];
  vi.mocked(reloadApp).mockClear();
  const open = reviewer();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // jsdom has no dock layout. Keep the projected card boxes instead of
  // letting the fixture's uniform DOM rectangles overwrite them.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.closest('[data-pane-dock]') ? new DOMRect() : new DOMRect(0, 0, geometry.width, 700);
  });
  let model = initial(start);
  probe.breakDock = start === 'cold';
  if (start === 'download') vi.spyOn(tabDockModule, 'status').mockReturnValue({ status: 'failed', error: new Error('fixture dock download failed') });
  const view = seed(split(group(['p0']), group(['s1']), group(['s2'])), addresses.three,
    [group(['p0', 's1']), split(group(['p0']), group(['s2']))], 'p0', true, addresses[model.target]);
  let close: HTMLElement | undefined;
  let width = 1208;
  let reloads = 0;
  let visited = name;
  const check = () => {
    const commits = drawingLog.commits!.splice(0);
    for (const commit of commits) {
      if (commit.visibleNotice) {
        expect(commit.retry, visited).toBe(true);
        expect(commit.review, visited).toBe(false);
      }
    }
    const picture = model.failed ? model.good ?? 'one' : model.target;
    const current = readDrawing();
    expect(current?.visibleNotice, visited).toBe(!model.review && model.failed);
    const cards = current.cards.filter(card => !card.hidden);
    expect(cards.map(card => card.id), visited).toEqual(model.review ? [] : front(picture, model.target));
    const boxes = cardBoxes(picture, width, model.target);
    cards.forEach(({ box }, index) => {
      if (!boxes.length) expect(box, visited).toEqual(['', '', '', '']);
      else expect(box.map(value => Number.parseFloat(value)), visited)
        .toEqual(boxes[index].map(value => expect.closeTo(value, 3)));
    });
    expect(current.basis, visited).toBe(!model.review && picture === 'plain' ? 'calc((100% - 8px) * 0.5)' : '');
    const tabs = current?.groups.filter(group => !group.hidden && current.dockHidden === false)
      .flatMap(group => group.tabs.map(({ id, pane }) => [pane, id]));
    expect(tabs, visited).toEqual(model.review || model.failed ? []
      : visibleTabs(picture).map(pane => [pane, cardTargets[pane]]));
    expect(current?.dockHidden === false ? current.handles.length : 0, visited)
      .toBe(!model.review && !model.failed && picture === 'three' ? 2 : 0);
    expect(current.dockHidden === false ? current.handles : [], visited)
      .toEqual(!model.review && !model.failed && picture === 'three' ? handleTargets : []);
    expect(current?.splitter, visited).toBe(!model.review && picture === 'plain');
  };
  await waitFor(() => {
    const current = readDrawing();
    expect(start === 'warm' ? current.splitter : current.visibleNotice).toBe(true);
  });
  check();
  for (const step of path) {
    const reportsBefore = shell.reported.mock.calls.length;
    const wasReview = model.review;
    model = advance(model, step)!;
    visited += ` → ${step}`;
    if (step === 'throw') { probe.breakDock = true; resize(--width); }
    if (step === 'recover') probe.breakDock = false;
    if (step === 'one' || step === 'plain' || step === 'group' || step === 'three') {
      await act(async () => {
        pushSides(addresses[step].map(id => ({ id, screen: address(id === 's1' ? 'b' : 'c') })));
      });
    }
    if (step === 'open') close = await open();
    if (step === 'close') fireEvent.click(close!);
    if (step === 'retry') {
      fireEvent.click(retry()!);
      if (start === 'download') expect(reloadApp).toHaveBeenCalledTimes(++reloads);
    }
    if (step === 'revision') shell.publish();
    if (step === 'switch') {
      const from = history.state;
      const to = { ...from, apIdx: from.apIdx + 1, apTab: { ...from.apTab, tab: 'other' } };
      await act(async () => {
        history.pushState(to, '');
        window.dispatchEvent(new PopStateEvent('popstate', { state: to }));
      });
      await shell.go(() => history.back());
    }
    await shell.settle();
    if (wasReview && model.review) expect.soft(shell.reported.mock.calls.length, visited).toBe(reportsBefore);
    if (name === 'concealed destination' && model.review) expect(readDrawing().dockHidden, visited).toBeUndefined();
    if (!model.review && (model.failed ? model.good : model.target) === 'plain' && readDrawing().basis) {
      await waitFor(() => expect(readDrawing().splitter, visited).toBe(true));
    }
    check();
  }
  if (start === 'download' && !path.includes('revision')) {
    expect(shell.reported).toHaveBeenCalledTimes(1);
    expect(shell.reported).toHaveBeenCalledWith(expect.objectContaining({ menuId: 'a', spaceId: 'mars', path: '/mars/a' }));
  }
  view.unmount();
}, 10_000);

it('keeps the last drawing when renewal precedes the grouped pair report', async () => {
  const basis = 'calc((100% - 8px) * 0.5)';
  drawingLog.commits = [];
  vi.spyOn(tabDockModule, 'status').mockReturnValue({ status: 'failed', error: new Error('fixture dock download failed') });
  seed(split(group(['p0']), group(['s1']), group(['s2'])), addresses.three,
    [group(['p0', 's1']), split(group(['p0']), group(['s2']))], 'p0', false, addresses.plain);
  await waitFor(() => expect(readDrawing().splitter).toBe(true));
  drawingLog.commits.length = 0;

  probe.holdList = true;
  await act(async () => { pushSides([{ id: 's1', screen: address('b') }, { id: 's2', screen: address('c') }]); });
  await waitFor(() => expect(readDrawing()).toMatchObject({ basis, retry: true }));
  probe.releaseList = undefined;
  await act(async () => { pushSides([{ id: 's1', screen: address('b') }]); });
  await waitFor(() => expect(probe.releaseList).toBeTypeOf('function'));
  expect(readDrawing()).toMatchObject({ basis, retry: true });

  shell.publish();
  await shell.settle();
  expect(readDrawing().visibleNotice).toBe(false);

  probe.holdList = false;
  await act(async () => { probe.releaseList?.(); });
  const current = readDrawing();
  expect(drawingLog.commits.length).toBeGreaterThan(0);
  for (const commit of drawingLog.commits) {
    expect(commit).toMatchObject({ basis, loading: false });
    expect(commit.cards.find(card => card.id === MAIN_CARD_ID)?.hidden).toBe(false);
  }
  expect(current).toMatchObject({ basis, splitter: true, visibleNotice: true, retry: true });
  expect(current.cards.filter(card => !card.hidden).map(card => card.id)).toEqual([MAIN_CARD_ID]);
});

const skipLink = () => screen.getByRole('link', { name: '본문으로 건너뛰기' });
const cover = () => document.querySelector('[data-pane-loading]');
function holdDock() {
  const ready = tabDockModule.status();
  let snapshot: ReturnType<typeof tabDockModule.status> = { status: 'loading' };
  const listeners = new Set<() => void>();
  vi.spyOn(tabDockModule, 'status').mockImplementation(() => snapshot);
  vi.spyOn(tabDockModule, 'subscribe').mockImplementation(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  });
  return () => act(() => {
    snapshot = ready;
    for (const listener of listeners) listener();
  });
}

it('keeps the early main inert until the dock is drawn', async () => {
  const release = holdDock();
  seed(split(group(['p0']), group(['s1']), group(['s2'])), addresses.three);
  await waitFor(() => expect(first()).toBeVisible());
  expect(cover()).toBeInTheDocument();
  expect(first()).toHaveAttribute('inert');
  release();
  await waitFor(() => expect(cover()).not.toBeInTheDocument());
  expect(first()).not.toHaveAttribute('inert');
});

it.each([
  { name: 'the first screen', firstInFront: true, pressElsewhere: false },
  { name: 'a side screen in front of main', firstInFront: false, pressElsewhere: false },
  { name: 'the first screen also after a press that moved no focus', firstInFront: true, pressElsewhere: true },
])('the loading skip link hands focus to $name', async ({ firstInFront, pressElsewhere }) => {
  const release = holdDock();
  const active = firstInFront ? 'p0' : 's1';
  seed(split(group(['p0', 's1'], active), group(['s2'])), addresses.three, undefined, active);
  const user = userEvent.setup();
  await waitFor(() => expect(cover()).toBeInTheDocument());
  await user.tab();
  expect(skipLink()).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(cover()).toHaveFocus();
  if (pressElsewhere) {
    fireEvent.pointerDown(skipLink());
    expect(cover()).toHaveFocus();
  }
  release();
  await waitFor(() => expect(cover()).not.toBeInTheDocument());
  await waitFor(() => expect(firstInFront ? first() : side('s1')).toHaveFocus());
});

it.each(['pointer while loading', 'pointer on a drawn dock'])('the skip link shows a card outside the area: %s', async when => {
  const release = when === 'pointer while loading' ? holdDock() : () => {};
  seed(split(group(['s1']), group(['s2']), group(['p0'])), addresses.three);
  if (when === 'pointer while loading') await waitFor(() => expect(cover()).toBeInTheDocument());
  else await waitFor(() => expect(side('s1')).toBeVisible());
  const area = first().parentElement!;
  Object.defineProperties(area, { clientWidth: { value: 850 }, scrollWidth: { value: 1020 } });
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    return this === first() ? new DOMRect(680 - area.scrollLeft, 0, 330, 700) : new DOMRect(0, 0, geometry.width, 700);
  });
  resize(850);
  fireEvent.pointerDown(skipLink());
  fireEvent.click(skipLink());
  if (when === 'pointer while loading') {
    expect(cover()).toHaveFocus();
    expect(area.scrollLeft).toBe(0);
  }
  release();
  await waitFor(() => expect(first()).toHaveFocus());
  expect(area.scrollLeft).toBe(160);
});

/** Two tabs with a dock each, the second in front and the first one entry back. */
async function onSecondTab() {
  seed(split(group(['s1']), group(['s2']), group(['p0'])), addresses.three, undefined, 'p0', true);
  await act(async () => { shell.main.open('other', '/mars/a?v=1', { side: shell.main.sides }); });
  await waitFor(() => expect(shell.main.tab).toBe('other'));
  const area = first().parentElement!;
  Object.defineProperties(area, { clientWidth: { value: 850 }, scrollWidth: { value: 1020 } });
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
    return this === first() ? new DOMRect(680 - area.scrollLeft, 0, 330, 700) : new DOMRect(0, 0, geometry.width, 700);
  });
  resize(850);
  return area;
}

it.each([
  ['the skip link', false, true], ['the skip link, and then the person presses a key', true, false],
])('a cover that takes the focus along as Back shows another tab gives it to the first card there, unscrolled: %s', async (_, acts, gets) => {
  const release = holdDock();
  const area = await onSecondTab();
  await waitFor(() => expect(cover()).toBeInTheDocument());
  fireEvent.pointerDown(skipLink());
  fireEvent.click(skipLink());
  expect(cover()).toHaveFocus();
  await shell.go(() => { history.back(); });
  expect(shell.main.tab).toBe('tab');
  if (acts) {
    // The person goes on to another control before the screens are there.
    act(() => { skipLink().focus(); });
    fireEvent.keyDown(skipLink(), { key: 'Shift' });
  }
  release();
  await waitFor(() => expect(cover()).not.toBeInTheDocument());
  if (gets) await waitFor(() => expect(first()).toHaveFocus());
  await shell.settle();
  expect(first()).toBeVisible();
  expect(document.activeElement).toBe(gets ? first() : skipLink());
  expect(area.scrollLeft).toBe(0);
});

it('a divider that is covered before anything is drawn again gives the focus to a screen beside it', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), ['s1', 's2']);
  await waitFor(() => { expect(dock()?.querySelectorAll('[data-dock-separator]')).toHaveLength(2); });
  const divider = [...dock()!.querySelectorAll<HTMLElement>('[data-dock-separator]')].find(handle => !handle.getAttribute('aria-controls')!.includes('platform-main'))!;
  act(() => { divider.focus(); });
  expect(divider).toHaveFocus();
  // A browser takes the focus from a hidden control; jsdom does not.
  divider.hidden = true;
  act(() => { divider.blur(); });
  await waitFor(() => { expect(side('s1')).toHaveFocus(); });
});

it.each([['s1', 's2', 's1'], ['s2', 's1', 's2']])('a divider that goes with the dock as the pane beside it closes gives the focus to the other pane beside it (%s stays)', async (_, closes, stays) => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), addresses.three);
  await waitFor(() => expect(side('s2')).toBeVisible());
  const divider = [...dock()!.querySelectorAll<HTMLElement>('[data-dock-separator]')].find(({ attributes }) => attributes.getNamedItem('aria-controls')!.value === 'platform-side-s1 platform-side-s2')!;
  act(() => { divider.focus(); });
  expect(divider).toHaveFocus();
  await act(async () => { shell.main.closeSide(closes); });
  await waitFor(() => expect(dock()).toBeNull());
  await waitFor(() => expect(side(stays)).toHaveFocus());
});

it('a popup of a side screen that goes with its button gives the focus to that screen', async () => {
  let drop = () => {};
  function Popup() {
    const [shown, setShown] = useState(true);
    drop = () => { setShown(false); };
    return shown && createPortal(<button type="button">in the popup</button>, document.body);
  }
  shell.inPage.draw = name => name === 'b' && <Popup />;
  seed(split(group(['p0']), group(['s1'])), addresses.group);
  const inside = await screen.findByRole('button', { name: 'in the popup' });
  expect(side('s1').contains(inside)).toBe(false);
  act(() => { inside.focus(); });
  await act(async () => { drop(); });
  await waitFor(() => expect(side('s1')).toHaveFocus());
});

it('skips to the working card of a drawn dock', async () => {
  seed(split(group(['p0']), group(['s1']), group(['s2'])), addresses.three);
  await waitFor(() => expect(side('s1')).toBeVisible());
  const working = side('s1');
  act(() => working.focus());
  act(() => skipLink().focus());
  await userEvent.keyboard('{Enter}');
  expect(working).toHaveFocus();
});

it('skips to main in a one-screen tab without changing the address or history', async () => {
  seed(group(['p0']), []);
  const before = [location.href, history.length];
  const user = userEvent.setup();
  await user.tab();
  expect(skipLink()).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(first()).toHaveFocus();
  expect([location.href, history.length]).toEqual(before);
});
