// @vitest-environment jsdom
// #4493: HW Time writes one stored layout from two forms of its workspace, `classic` (steps 1 to 3) and `motion` (step 4). What a person
// arranged in one form is read back after a visit to the other. `workspaceForms4493` and `baseline4493.workspace` hold the default layouts.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import { memoryStorage } from '@ap/kernel/testing';
import type { HwTimeMotionDays } from '../../../endpoints';
import { answer, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const INDEX = 'platform:workspace:preference:v2:["u1","hw-time","hw-time-v2"]:scopes';
/** The entry of the Scope with no saved view. */
const SCOPE = JSON.stringify(['MEM', null]);
const step3 = '&moduleType=PM&drillMotion=Chuck';
const search = (step: 3 | 4, table = false) => `${step3}${step === 4 ? '&drillModule=PM1' : ''}${table ? '&pins=table' : ''}`;

let storage: Storage;
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const days: HwTimeMotionDays = {
  bounds: { lower: null, upper: null }, bins: [{ start: 2, end: 3, count: 1 }],
  days: [{ date: '2026-09-19', equipment: [{ equipmentId: 'PHOTO0103', count: 1, sumSeconds: 2 }], binCounts: [1] }],
};
const respond = (request: MenuQuery) => request.endpoint === 'hwTime.motionDays' ? { ...answer({ ...request, endpoint: 'hwTime.runs' }), data: days } : answer(request);
async function mount(query: string) {
  await renderOverview(query, respond, { realWorkspace: true });
  await settle();
}
async function reload(query: string) {
  fireEvent(window, new Event('pagehide'));
  cleanup();
  await mount(query);
}

const dock = () => document.querySelector<HTMLElement>('[data-panel-workspace]')!;
const tab = (id: string) => dock().querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`);
const groupOf = (id: string) => {
  const list = tab(id)?.closest('[role="tablist"]');
  return list ? [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')].map(item => item.dataset.tabPanelId!).sort().join('+') : null;
};
const groups = () => [...dock().querySelectorAll('[role="tablist"]')].map(list => [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')].map(item => item.dataset.tabPanelId).join('+'));
const separators = () => [...dock().querySelectorAll<HTMLElement>('[role="separator"]')];
const shares = () => separators().map(line => `${line.getAttribute('aria-label')} ${line.getAttribute('aria-valuenow')}`);
const hiddenCount = () => /\d+/.exec(screen.queryByRole('button', { name: /숨긴 패널/ })?.textContent ?? '')?.[0] ?? '0';
const layout = () => ({ groups: groups(), shares: shares(), floating: [...document.querySelectorAll<HTMLElement>('[data-dock-floating]')].length, hidden: hiddenCount() });
/** What a person sees of one panel. */
const shown = (id: string) => !tab(id) ? `not shown, ${hiddenCount()} hidden` : tab(id)!.closest('[data-dock-floating]') ? 'floating' : `docked ${groupOf(id)}`;
const separator = (label: RegExp) => separators().find(line => label.test(line.getAttribute('aria-label') ?? ''));
const share = (label: RegExp) => separator(label)?.getAttribute('aria-valuenow') ?? 'no such border';

async function command(id: string, name: string | RegExp) {
  fireEvent.keyDown(tab(id)!, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name }));
  await settle();
}
async function resize(label: RegExp, key: string) {
  for (let press = 0; press < 3; press++) {
    fireEvent.keyDown(separator(label)!, { key });
    await settle();
  }
}
/** Through the hierarchy, bringing its tab to the front first when another panel covers it. */
async function drill(name: string) {
  if (tab('tree')!.getAttribute('aria-selected') !== 'true') {
    fireEvent.keyDown(tab('tree')!, { key: 'Enter' });
    await settle();
  }
  fireEvent.click(within(screen.getByRole('tree', { name: '계층' })).getAllByText(name, { exact: true })[0]!);
  await settle();
  await settle();
}
const toStep3 = async () => { await drill('Chuck'); await waitFor(() => { expect(tab('motion-breakdown')).toBeNull(); }); };
const toStep4 = async () => { await drill('PM1'); await waitFor(() => { expect(tab('motion-breakdown')).not.toBeNull(); }); };
const stored = () => {
  fireEvent(window, new Event('pagehide'));
  return new Map(JSON.parse(storage.getItem(INDEX) ?? '[]') as [string, string][]).get(SCOPE);
};

/**
 * What an edit at step 3 does not touch: the groups in order, less the panel it took out, the rows' heights, and the width between two
 * answers. An answer that shares its group is left out: its track is one of step 3, or gave step 3 its width.
 */
const untouched = (seen: ReturnType<typeof layout>, taken: string[]) => ({
  hidden: seen.hidden, floating: seen.floating,
  groups: seen.groups.map(group => group.split('+').filter(id => !taken.includes(id)).join('+')).filter(Boolean),
  shares: seen.shares.filter(line => / 높이 \d+$/.test(line)
    || (/^구간 분포 · 설비 목록 /.test(line) && ['motion-distribution', 'motion-equipment'].every(id => seen.groups.includes(id)))),
});

const TREE_BORDER = /^계층 · .* 너비$/;
type Gesture = { panel: string; what: string; act: () => Promise<void>; read: () => string; made: RegExp; table?: boolean; at3?: boolean; edit?: () => Promise<void> };
const widenTree = () => resize(TREE_BORDER, 'ArrowRight');
const floatPrevious = () => command('previous', '띄우기');
const hide = (panel: string, more: Partial<Gesture> = {}): Gesture =>
  ({ panel, what: 'hidden', act: () => command(panel, '숨기기'), read: () => shown(panel), made: /^not shown, 1 hidden$/, ...more });
const float = (panel: string, more: Partial<Gesture> = {}): Gesture =>
  ({ panel, what: 'floated', act: () => command(panel, '띄우기'), read: () => shown(panel), made: /^floating$/, ...more });
const move = (panel: string, to: string, more: Partial<Gesture> = {}): Gesture =>
  ({ panel, what: `moved to «${to}»`, act: () => command(panel, `${to} 묶음으로 옮기기`), read: () => shown(panel), made: /^docked .*\+/, ...more });
const size = (panel: string, what: string, label: RegExp, key: string, more: Partial<Gesture> = {}): Gesture =>
  ({ panel, what, act: () => resize(label, key), read: () => share(label), made: /^\d+$/, ...more });

describe('A. arranged at step 4', () => {
  // `motion-breakdown` is the current result of step 4, so its menu has no «숨기기» and no «띄우기».
  it.each([
    hide('motion-distribution'), hide('motion-equipment'), hide('previous', { at3: true }), hide('current', { edit: floatPrevious }), hide('default-trend'), hide('table', { table: true, at3: true }),
    float('motion-distribution'), float('motion-equipment'), float('previous', { at3: true }), float('current', { edit: floatPrevious }), float('default-trend'), float('table', { table: true, at3: true }),
    move('motion-breakdown', '설비 목록'), move('motion-distribution', '설비 목록'), move('motion-equipment', '계층'),
    move('previous', '설비 목록'), move('previous', '설비별 평균'),
    move('default-trend', '계층'), move('default-trend', '구간 분포'),
    move('table', '계층', { table: true, at3: true }), move('table', 'HTM 추세', { table: true }), move('table', '구간 분포', { table: true }),
    size('motion-breakdown', 'its right border moved', /^설비별 평균 · 구간 분포 .*너비$/, 'ArrowRight'),
    size('motion-distribution', 'its right border moved', /^구간 분포 · 설비 목록 .*너비$/, 'ArrowRight'),
    size('previous', 'its right border moved', TREE_BORDER, 'ArrowLeft', { at3: true, edit: floatPrevious }),
    size('default-trend', 'its row resized', /· HTM 추세 .*높이$/, 'ArrowUp'),
  ])('$panel $what is still so after step 3, live, reloaded there and edited there', async ({ act, read, made, table = false, at3 = false, edit = widenTree }) => {
    const seen: Record<string, string> = {};
    let done = '';
    for (const path of ['live', 'reloaded', 'edited']) {
      storage.clear();
      await mount(search(4, table));
      const before = read();
      await act();
      done = read();
      expect(done).not.toBe(before);
      expect(done).toMatch(made);
      const left = layout();
      await toStep3();
      if (at3 && path === 'live') seen.step3 = read();
      if (path === 'reloaded') await reload(search(3, table));
      if (path === 'edited') await edit();
      await toStep4();
      seen[path] = read();
      const back = layout();
      const taken = path === 'edited' && edit === floatPrevious ? ['previous'] : [];
      if (path !== 'edited') expect.soft(back, path).toEqual(left);
      else expect.soft(untouched(back, taken), path).toEqual({ ...untouched(left, taken), floating: left.floating + taken.length });
      cleanup();
    }
    expect(seen).toEqual({ ...(at3 && { step3: done }), live: done, reloaded: done, edited: done });
  }, 60_000);
});

it.each([['hidden', '숨기기'], ['floated', '띄우기']])('the current step %s at step 4 stands beside the hierarchy at step 3, live and reloaded', async (_, name) => {
  await mount(search(4));
  await command('current', name);
  await toStep3();
  const beside = { ...layout(), front: tab('tree')!.getAttribute('aria-selected') };
  expect(beside).toMatchObject({ groups: ['tree+previous', 'current'], floating: 0, hidden: '0', front: 'true' });
  await reload(search(3));
  expect({ ...layout(), front: tab('tree')!.getAttribute('aria-selected') }).toEqual(beside);
}, 60_000);

describe('B. arranged at step 3', () => {
  it.each([
    ['hides the previous step', () => command('previous', '숨기기'), { groups: ['tree', 'current'], hidden: '1' }],
    ['floats the previous step', () => command('previous', '띄우기'), { floating: 1 }],
    ['moves the current step into the hierarchy group', () => command('current', '계층 묶음으로 옮기기'), { groups: ['tree+current', 'previous'] }],
    ['moves the previous step into the current group', () => command('previous', /^PM · Chuck .*묶음으로 옮기기$/), { groups: ['tree', 'current+previous'] }],
    ['resizes the hierarchy', () => resize(TREE_BORDER, 'ArrowRight'), { groups: ['tree', 'previous', 'current'] }],
  ])('a person %s: the same after step 4, live, reloaded there and edited there', async (_, act, made) => {
    const seen: Record<string, unknown> = {};
    let done: unknown;
    for (const path of ['live', 'reloaded', 'edited']) {
      storage.clear();
      await mount(search(3));
      const before = layout();
      await act();
      done = layout();
      expect(done).not.toEqual(before);
      expect(done).toMatchObject(made);
      await toStep4();
      if (path === 'reloaded') await reload(search(4));
      if (path === 'edited') await resize(/ · 구간 분포 .*너비$/, 'ArrowRight');
      await toStep3();
      seen[path] = layout();
      cleanup();
    }
    expect(seen).toEqual({ live: done, reloaded: done, edited: done });
  }, 60_000);
});

describe('D. a stored value this version does not read', () => {
  const announced = () => [...document.querySelectorAll('[role="alert"], [role="status"]')].map(item => item.textContent);
  const other = JSON.stringify(['MEM', 'another-view']);
  const version1 = JSON.stringify({ version: 1, preset: 'step', layout: { type: 'group', panels: ['current', 'tree', 'previous'], active: 'current' }, hidden: ['previous'], collapsed: {} });
  const laterVersion = JSON.stringify({ version: 3, preset: 'step', layout: { mode: 'fit', root: { type: 'group', panels: ['current', 'tree', 'previous'], active: 'current' } } });
  it.each([
    ['an index that is not JSON', INDEX, '{', []],
    ['an entry that is not JSON', INDEX, JSON.stringify([[SCOPE, '{'], [other, '{}']]), [other]],
    ['an entry of version 1', INDEX, JSON.stringify([[SCOPE, version1], [other, '{}']]), [other]],
    ['an entry of a later version', INDEX, JSON.stringify([[SCOPE, laterVersion], [other, '{}']]), [other]],
    ['a layout of the time each step had its own', 'platform:workspace:v1:u1:hw-time:hw-time-s4-v1:scopes', JSON.stringify([[SCOPE, version1]]), []],
  ])('%s opens the default at both steps without a message, and stays until an edit', async (_, key, value, kept) => {
    const seen: unknown[] = [];
    for (const seed of [false, true]) {
      storage.clear();
      if (seed) storage.setItem(key, value);
      await mount(search(4));
      const at4 = [layout(), announced()];
      await toStep3();
      seen.push([at4, layout(), announced()]);
      await toStep4();
      fireEvent(window, new Event('pagehide'));
      if (seed) expect(storage.getItem(key)).toBe(value);
      else cleanup();
    }
    expect(seen[1]).toEqual(seen[0]);
    await command('previous', '숨기기');
    expect(JSON.parse(stored()!)).toMatchObject({ version: 2, panels: { previous: { place: { at: 'hidden' } } } });
    const scopes = (JSON.parse(storage.getItem(INDEX)!) as [string, string][]).map(([scope]) => scope);
    expect(scopes).toEqual([SCOPE, ...kept]);
    if (key !== INDEX) expect(storage.getItem(key)).toBe(value);
  });
});
