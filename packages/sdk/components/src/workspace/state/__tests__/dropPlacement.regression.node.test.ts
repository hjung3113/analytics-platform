import { expect, it } from 'vitest';
import { removePanels } from '../../../dock/engine/edit';
import type { FreeBranch, FreeGroup, FreeNode, Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import { captureDepartures, restorePlacement } from '../placement';
import type { Ctx, WorkspaceState } from '../types';

const group = (...panels: string[]): FreeGroup => ({ type: 'group', panels, active: panels[0]! });
const branch = (dir: FreeBranch['dir'], sizes: number[], ...children: FreeNode[]): FreeBranch =>
  ({ type: 'branch', dir, sizes, children });
const fit = (root: FreeNode): Layout => ({ mode: 'fit', root });
const stage = (panelIds: string[]): Ctx => ({
  spec: { primaryId: 'trend', panelIds, initialPreset: 'base', presets: [{ id: 'base', layout: group('trend') }] },
  viewport: null,
});

it('reopens a flattened slot without pulling an outside row into a concurrently edited survivor', () => {
  const survivor = branch('column', [50, 25, 25], group('unmarked'), group('target'), group('trend'));
  const original = fit(branch('column', [60, 40], branch('row', [40, 60], survivor, group('returning')), group('outside')));
  const away = removePanels(original, new Set(['unmarked', 'returning']));
  const [record] = captureDepartures(away, [], ['returning']);
  const result = restorePlacement(away.layout!, record!)!.layout;
  expect(result).toEqual(fit(branch('column', [60, 40],
    branch('row', [40, 60], branch('column', [25, 25], group('target'), group('trend')), group('returning')),
    group('outside'))));
});

it('restores a parent split and nested tab together even when the tab is requested first', () => {
  const original: WorkspaceState = { version: 2, preset: 'base',
    layout: fit(branch('row', [31, 29, 40], group('trend'), group('other', 'a', 'b'), group('c'))),
    memory: { marked: ['a', 'b', 'c'], receivers: { a: ['other'], b: ['other'], c: ['other'] } } };
  const first = applyCommand(original, { type: 'stage' }, stage(['trend', 'other', 'b', 'c']));
  const second = applyCommand(first, { type: 'stage' }, stage(['trend', 'other']));
  const returned = applyCommand(second, { type: 'stage' }, stage(['trend', 'other', 'b', 'c']));
  expect(returned.layout).toEqual(fit(branch('row', [31, 29, 40],
    group('trend'), group('other', 'b'), group('c'))));
});

it('retains an adjacent split slot when another collapsed sibling flattens', () => {
  const original: WorkspaceState = {
    version: 2, preset: 'base',
    layout: fit(branch('column', [38, 15, 47],
      branch('row', [50, 50], group('a'), group('b')),
      branch('row', [50, 50], branch('column', [50, 50], group('c'), group('d')), group('e')),
      group('trend'))),
    memory: { marked: ['a', 'e'], receivers: { a: ['b'], e: ['d'] } },
  };
  const away = applyCommand(original, { type: 'stage' }, stage(['trend', 'b', 'c', 'd']));
  const slots = away.memory?.departures?.map(({ panelId, slot }) => [panelId, 'flatten' in slot]);
  expect(slots).toEqual([['a', false], ['e', true]]);
  const returned = applyCommand(away, { type: 'stage' }, stage(['trend', 'a', 'b', 'c', 'd', 'e']));
  expect(returned.layout).toEqual(fit(branch('column', [266, 53, 52, 329],
    branch('row', [50, 50], group('a'), group('b')), group('c'), group('d'), group('trend', 'e'))));
});

it('flattens a restored outer split around a surviving branch of the same direction', () => {
  const inside = branch('row', [25, 75], group('trend'), group('b'));
  const original: WorkspaceState = {
    version: 2, preset: 'base',
    layout: fit(branch('row', [40, 60], branch('column', [50, 50], inside, group('gone')), group('a'))),
    memory: { marked: ['a'], receivers: { a: ['trend'] } },
  };
  const away = applyCommand(original, { type: 'stage' }, stage(['trend', 'b']));
  expect(away.layout).toEqual(fit(inside));
  const back = applyCommand(away, { type: 'stage' }, stage(['trend', 'a', 'b']));
  expect(back.layout).toEqual(fit(branch('row', [30, 90, 180], group('trend'), group('b'), group('a'))));
});

it('restores tab order in the original group after a root edge drop creates a split', () => {
  const original: WorkspaceState = {
    version: 2, preset: 'base', layout: fit(group('trend', 'a', 'b')),
    memory: { marked: ['a'] },
  };
  const away = applyCommand(original, { type: 'stage' }, stage(['trend', 'b']));
  const ctx = stage(['trend', 'b', 'new']);
  const floating = applyCommand(away, { type: 'float', panelId: 'new', box: { x: 0, y: 0, width: 400, height: 300 } }, ctx);
  const dropped = applyCommand(floating, { type: 'engineEdit',
    edit: { kind: 'drop', panels: ['new'], whole: false, target: { root: 'left' } } }, ctx);
  const back = applyCommand(dropped, { type: 'stage' }, stage(['trend', 'a', 'b', 'new']));
  expect(back.layout).toEqual(fit(branch('row', [500_000, 500_000], group('new'), group('trend', 'a', 'b'))));
});

it('gives space to the nearest survivor after the named split target and its former tab separate', () => {
  const ctx = stage(['trend', 'a', 'anchor', 'former-tab']);
  const original: WorkspaceState = {
    version: 2, preset: 'base',
    layout: fit(branch('column', [500_000, 500_000], group('anchor', 'former-tab', 'a'), group('trend'))),
  };
  const split = applyCommand(original, { type: 'move', panelId: 'a', target: { panelId: 'anchor', position: 'top' } }, ctx);
  const moved = applyCommand(split, { type: 'move', panelId: 'former-tab', target: { panelId: 'trend', position: 'bottom' } }, ctx);
  const away = applyCommand(moved, { type: 'stage' }, stage(['trend', 'former-tab']));
  expect(away.layout).toEqual(fit(branch('column', [500_000, 250_000], group('trend'), group('former-tab'))));
});
