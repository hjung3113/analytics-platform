import { address, drawingLog, group, probe, pushSides, readDrawing, resize, reviewer, seed, split } from './test-support';
import { act, fireEvent, waitFor } from '@testing-library/react';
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
];

const retry = () => document.querySelector<HTMLButtonElement>('[data-shell-boundary]:not([hidden] *) button');
const visibleTabs = (picture: Address) => requiresDock(picture) ? ['p0', ...addresses[picture]] : [];
const front = (picture: Address, target: Address) => [
  'platform-main',
  ...addresses[picture].filter(id => picture !== 'group' && addresses[target].includes(id)).map(id => `platform-side-${id}`),
];

it.each([...named, ...rows])('$name', async ({ name, start, path }) => {
  drawingLog.commits = [];
  vi.mocked(reloadApp).mockClear();
  const open = reviewer();
  vi.spyOn(console, 'error').mockImplementation(() => {});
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
    expect(current?.cards.filter(card => !card.hidden).map(card => card.id), visited)
      .toEqual(model.review ? [] : front(picture, model.target));
    const tabs = current?.groups.filter(group => !group.hidden && current.dockHidden === false)
      .flatMap(group => group.tabs.map(tab => tab.pane));
    expect(tabs, visited).toEqual(model.review || model.failed ? [] : visibleTabs(picture));
    expect(current?.dockHidden === false ? current.handles.length : 0, visited)
      .toBe(!model.review && !model.failed && picture === 'three' ? 2 : 0);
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
    check();
  }
  if (start === 'download' && !path.includes('revision')) {
    expect(shell.reported).toHaveBeenCalledTimes(1);
    expect(shell.reported).toHaveBeenCalledWith(expect.objectContaining({ menuId: 'a', spaceId: 'mars', path: '/mars/a' }));
  }
  view.unmount();
}, 10_000);
