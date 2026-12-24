// #4381: when a screen of source runs shows its table and when it takes the focus, over every order of up to four actions.
import { describe, expect, it } from 'vitest';
import { emptyGlobal } from '@ap/contracts';
import { arriveAtRuns, NO_RUNS, runsScreenId, type RunsPage, type RunsRequest } from '../runsArrival';

/** The runs of PM1, PM2 (checked) and PM3 (its check is off), or no runs. */
type World = { module: string | null; page: object; unchecked: ReadonlySet<string>; request: RunsRequest | null };
const START: World = { module: 'PM1', page: {}, unchecked: new Set(['PM3']), request: null };
const go = (world: World, module: string | null): World => ({ ...world, module, page: {} });
const check = (world: World, on: boolean): World => {
  if (!world.module) return world;
  const unchecked = new Set(world.unchecked);
  unchecked[on ? 'delete' : 'add'](world.module);
  return { ...world, unchecked, page: {} };
};
const ACTIONS = {
  'another Module': world => go(world, world.module === 'PM2' ? 'PM4' : 'PM2'),
  'a Module whose check is off': world => go(world, 'PM3'),
  'step up': world => go(world, null),
  'back to the first screen': world => ({ ...go(world, 'PM1'), unchecked: START.unchecked }),
  'check off': world => check(world, false),
  'check on': world => check(world, true),
  'ask here': world => ({ ...world.module ? world : go(world, 'PM1'), request: { screen: world.module ?? 'PM1' } }),
  'ask elsewhere': world => ({ ...go(world, world.module), request: { screen: 'PM9' } }),
} satisfies Record<string, (world: World) => World>;
type Action = keyof typeof ACTIONS;
const NAMES = Object.keys(ACTIONS) as Action[];

const pageOf = ({ module, page, unchecked, request }: World): RunsPage =>
  ({ screen: module, page, canRender: module !== null && !unchecked.has(module), request });

/** The rule of the state table over a whole history: a claim is an arrival or a request here, and the first page of its visit that can render pays it. */
function expected(pages: readonly RunsPage[]) {
  return pages.map((now, at) => {
    if (now.screen === null || !now.canRender) return null;
    let start = at;
    while (start > 0 && pages[start - 1]!.screen === now.screen) start--;
    const paidBefore = pages.slice(start, at).reduce((last, page, index) => page.canRender ? start + index : last, start - 1);
    const open = pages.slice(paidBefore + 1, at + 1);
    const requests = open.filter((page, index) => page.request !== (pages[paidBefore + index]?.request ?? null) && page.request?.screen === now.screen);
    if (requests.some(page => page.page === now.page)) return 'focus';
    return requests.length > 0 || paidBefore < start ? 'show' : null;
  });
}

function actual(pages: readonly RunsPage[]) {
  let state = NO_RUNS;
  return pages.map(page => {
    const { next, act } = arriveAtRuns(state, page);
    state = next;
    return act;
  });
}

const sequences = (length: number): Action[][] => length === 0 ? [[]] : sequences(length - 1).flatMap(before => NAMES.map(name => [...before, name]));

it.each([1, 2, 3, 4])('follows the rule in every order of %i actions', length => {
  const wrong = sequences(length).flatMap(names => {
    const worlds = [START];
    for (const name of names) worlds.push(ACTIONS[name](worlds.at(-1)!));
    const pages = worlds.map(pageOf);
    const [got, want] = [actual(pages), expected(pages)];
    return JSON.stringify(got) === JSON.stringify(want) ? [] : [{ names, got, want }];
  });
  expect(wrong.slice(0, 3)).toEqual([]);
});

describe('single cases of the table', () => {
  const page = {};
  const at = (screen: string | null, canRender: boolean, more: Partial<RunsPage> = {}): RunsPage => ({ screen, canRender, page, request: null, ...more });
  const request = { screen: 'PM1' };

  it.each([
    ['Back from a Module whose runs cannot render', [at('PM1', true), at('PM3', false), at('PM1', true)], ['show', null, 'show']],
    ['its check off and on', [at('PM1', true), at('PM1', false), at('PM1', true)], ['show', null, null]],
    ['a target that is read later on the same page', [at('PM1', false, { request }), at('PM1', true, { request })], [null, 'focus']],
    ['a request, then a check, then the target', [at('PM1', false, { request }), at('PM1', false, { request, page: {} }), at('PM1', true, { request, page: {} })], [null, null, 'show']],
    ['a request taken by a step up, then Back', [at('PM1', true), at(null, false, { request }), at('PM1', true, { request })], ['show', null, 'show']],
    ['asking twice', [at('PM1', true, { request }), at('PM1', true, { request: { screen: 'PM1' } })], ['focus', 'focus']],
  ] as const)('%s', (_name, pages, acts) => {
    expect(actual(pages)).toEqual(acts);
  });
});

it('names a screen by its conditions, steps and basis, and a step that is not there in one way', () => {
  const name = (type: string | null, motion: string | null, module: string | null, basis: string | null = null, context = emptyGlobal) => runsScreenId(context, { type, motion, module }, basis);
  expect(name('', '', '')).toBe(name(null, null, null));
  expect(new Set([
    name(null, null, null), name('PM', null, null), name('PM', 'Chuck', null), name('PM', 'Chuck', 'PM1'), name('PM', 'Chuck', 'PM1', 'day'),
    name('PM', 'Chuck', 'PM1', null, { ...emptyGlobal, lineNames: ['L1'] }),
  ]).size).toBe(6);
});
