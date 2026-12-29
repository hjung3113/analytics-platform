// @vitest-environment jsdom
// #4493: an edit changes the kept arrangement by what the person changed, and nothing else. What only the screen of a step did (space lent to
// the neighbours of a hidden panel, a tab in front by itself, the place of a panel nobody placed) is not stored with the next edit.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import { memoryStorage } from '@ap/kernel/testing';
import type { HwTimeMotionDays } from '../../../endpoints';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const step3 = '&moduleType=PM&drillMotion=Chuck';
const step4 = `${step3}&drillModule=PM1`;
let storage: Storage;
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const days: HwTimeMotionDays = {
  bounds: { lower: null, upper: null }, bins: [{ start: 2, end: 3, count: 1 }],
  days: [{ date: '2026-09-19', equipment: [{ equipmentId: 'PHOTO0103', count: 1, sumSeconds: 2 }], binCounts: [1] }],
};
const respond = (request: MenuQuery) => request.endpoint === 'hwTime.motionDays' ? { ...answer({ ...request, endpoint: 'hwTime.runs' }), data: days } : answer(request);
async function open(query: string) {
  fireEvent(window, new Event('pagehide'));
  cleanup();
  await renderOverview(query, respond, { realWorkspace: true });
  await settle();
}

const dock = () => document.querySelector<HTMLElement>('[data-panel-workspace]')!;
const tab = (id: string) => dock().querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`);
const isFront = (id: string) => tab(id)!.getAttribute('aria-selected') === 'true';
/** The tab groups in order, with the tab in front marked. */
const groups = ({ fronts = false } = {}) => [...dock().querySelectorAll('[role="tablist"]')].map(list => [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')]
  .map(({ dataset: { tabPanelId: id } }) => `${id}${fronts && isFront(id!) ? '*' : ''}`).join('+'));
const separators = () => [...dock().querySelectorAll<HTMLElement>('[role="separator"]')];
/** The rows in Stack mode: the height of each, and where each tab group stands, such as `1/row/0 tree` for the left part of the second row. */
const rows = () => ({
  heights: [...dock().querySelectorAll('[data-dock-row-separator]')].map(line => Number(line.getAttribute('aria-valuenow'))),
  places: [...dock().querySelectorAll<HTMLElement>('[data-dock-group]')].map(({ dataset: { dockGroup } }) => {
    const [path, panels] = JSON.parse(dockGroup!) as [string, string[]];
    return `${path.replace('row/', '')} ${panels.join('+')}`;
  }),
});
/** The widths of every split in the stored arrangement, in percent. A border in Stack mode tells no share in jsdom, which measures nothing. */
function storedWidths(): number[][] {
  const [state] = Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!)!).filter(value => value.includes('wholeLayout') || value.includes('preset'))
    .map(value => JSON.parse((JSON.parse(value) as [string, string][])[0]![1]) as { layout: unknown });
  const widths = (node: unknown): number[][] => {
    if (typeof node !== 'object' || node === null) return [];
    const { dir, sizes } = node as { dir?: string; sizes?: number[] };
    const own = dir === 'row' && sizes ? [sizes.map(size => Math.round(100 * size / sizes.reduce((total, other) => total + other, 0)))] : [];
    return [...own, ...Object.values(node).flatMap(widths)];
  };
  return widths(state!.layout);
}
const layout = () => ({
  groups: groups({ fronts: true }), widths: storedWidths(),
  shares: separators().map(line => `${line.getAttribute('aria-label')} ${line.getAttribute('aria-valuenow')}`),
});
async function command(id: string, name: string | RegExp) {
  fireEvent.keyDown(tab(id)!, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name }));
  await settle();
}
async function drill(name: string) {
  if (!isFront('tree')) {
    fireEvent.keyDown(tab('tree')!, { key: 'Enter' });
    await settle();
  }
  fireEvent.click(within(screen.getByRole('tree', { name: '계층' })).getAllByText(name, { exact: true })[0]!);
  await settle();
  await settle();
}
const toStep3 = async () => { await drill('Chuck'); await waitFor(() => { expect(tab('motion-breakdown')).toBeNull(); }); };
const toStep4 = async () => { await drill('PM1'); await waitFor(() => { expect(tab('motion-breakdown')).not.toBeNull(); }); };

async function splitByMenu() {
  await command('motion-distribution', '설비 목록 묶음으로 옮기기');
  await command('motion-distribution', '오른쪽으로 나누기');
}
async function mode(name: string) {
  fireEvent.keyDown(screen.getByRole('button', { name: '높이 방식' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitemradio', { name }));
  await settle();
}
/** The browser drags tabs itself in this mode only. Drag the tab to the right edge of the equipment list. jsdom has no geometry, so the target gets one. */
async function splitByDrop() {
  await mode('아래로 쌓기');
  const source = tab('motion-distribution')!;
  const target = tab('motion-equipment')!.closest('[data-dock-group]')!.querySelector<HTMLElement>(':scope > .dv-content-container')!;
  vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 300));
  fireEvent.dragStart(source);
  fireEvent(target, new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 595, clientY: 150 }));
  fireEvent.dragEnd(source);
  await settle();
}
const reopenHidden = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: '숨긴 패널 1' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: /구간 분포/ }));
  await settle();
};
const awayAndBack: [string, () => Promise<void>][] = [
  ['hidden and shown', async () => { await command('motion-distribution', '숨기기'); await reopenHidden(); }],
  ['hidden, left for step 3 and shown', async () => { await command('motion-distribution', '숨기기'); await toStep3(); await toStep4(); await reopenHidden(); }],
  ['floated, collapsed and pinned open', async () => {
    await command('motion-distribution', '띄우기');
    await command('motion-distribution', '왼쪽으로 접기');
    fireEvent.click(document.querySelector('[data-workspace-edge-panel="motion-distribution"]')!);
    fireEvent.click(await screen.findByRole('button', { name: '고정해서 펼치기' }));
    await settle();
  }],
];
it.each([['the menu', splitByMenu], ['a native drop', splitByDrop]].flatMap(([how, split]) => awayAndBack.map(([what, leave]) => [how, what, split, leave] as const)))(
  'the distribution split beside the equipment list with %s keeps every width when it is %s', async (_, __, split, leave) => {
    await open(step4);
    await (split as () => Promise<void>)();
    // jsdom measures nothing, so a border may still tell the share it had before. The stored widths are read when the page opens again.
    await open(step4);
    const placed = layout();
    expect(groups()).toEqual(['tree+previous', 'motion-breakdown+current', 'motion-equipment', 'motion-distribution', 'default-trend']);
    await leave();
    await open(step4);
    expect(layout()).toEqual(placed);
  }, 60_000);

it.each(['live', 'reloaded'])('the tab chosen at step 4 stays in front when a border is moved at step 3, %s', async how => {
  await open(step3);
  await toStep4();
  // The menu names a group by its front tab.
  fireEvent.keyDown(tab('tree')!, { key: 'Enter' });
  await settle();
  await command('current', '계층 묶음으로 옮기기');
  await command('previous', '오른쪽으로 나누기');
  await command('motion-distribution', '현재 단계 묶음으로 옮기기');
  const placed = groups({ fronts: true });
  expect(placed[0]).toBe('tree+current+motion-distribution*');
  // Back and Forward, because a drill in the hierarchy would bring its tab to the front.
  act(() => { window.history.back(); });
  await waitFor(() => { expect(tab('motion-breakdown')).toBeNull(); });
  await settle();
  expect(groups({ fronts: true })).toEqual(['tree+current*', 'previous*']);
  fireEvent.keyDown(separators().at(-1)!, { key: 'ArrowRight' });
  await settle();
  if (how === 'reloaded') {
    await open(step3);
    await open(step4);
  } else {
    act(() => { window.history.forward(); });
    await waitFor(() => { expect(tab('motion-breakdown')).not.toBeNull(); });
    await settle();
  }
  expect(groups({ fronts: true })).toEqual(placed);
}, 60_000);

it.each(['live', 'reloaded'])('a panel added after a height mode switch stands beside the distribution when the first mode returns, %s', async how => {
  await open(step3);
  await mode('아래로 쌓기');
  await toStep4();
  const picker = within(await openPanelPicker());
  fireEvent.click(picker.getByRole('option', { name: '분포' }));
  await settle();
  const seen = groups();
  expect(seen).toContain('motion-distribution+scatter');
  if (how === 'reloaded') await open(`${step4}&pins=scatter`);
  await mode('화면 맞춤');
  expect(groups()).toEqual(seen);
}, 60_000);

/** Step 4 with «현재 단계» beside «HTM 추세» and «구간 분포» below it, so that step 3 shows a part of that row only. */
async function partOfTrendRow() {
  await command('current', 'HTM 추세 묶음으로 옮기기');
  await command('current', '오른쪽으로 나누기');
  await command('motion-distribution', '현재 단계 묶음으로 옮기기');
  await command('motion-distribution', '아래로 나누기');
}
/** Step 4 with «계층» at the right of «HTM 추세», below a row that step 3 lacks. */
async function belowTheAnswers() {
  await command('tree', 'HTM 추세 묶음으로 옮기기');
  await command('tree', '오른쪽으로 나누기');
  await command('previous', '아래 새 줄로 옮기기');
  await command('current', '아래 새 줄로 옮기기');
}
async function dropAtLeftEdge(id: string) {
  const root = tab(id)!.closest<HTMLElement>('[data-dock-layout]')!;
  const box = vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 600));
  fireEvent.dragStart(tab(id)!);
  fireEvent(tab('tree')!.closest('[data-dock-group]')!.querySelector(':scope > .dv-content-container')!, new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 1, clientY: 300 }));
  fireEvent.dragEnd(tab(id)!);
  box.mockRestore();
  await settle();
}
describe.each(['live', 'reloaded'])('a panel placed at step 3 stands at step 4 where the same command puts it there, %s', how => {
  const ownRow = [
    { heights: [680, 400, 680], places: ['0 tree', '1 current', '2 previous'] },
    { heights: [680, 400, 680], places: ['0/row/0 tree', '0/row/1 motion-breakdown', '0/row/2 motion-equipment', '1/row/0 default-trend', '1/row/1/column/0 current', '1/row/1/column/1 motion-distribution', '2 previous'] },
  ] satisfies [ReturnType<typeof rows>, ReturnType<typeof rows>];
  it.each<[string, () => Promise<void>, () => Promise<void>, ReturnType<typeof rows>, ReturnType<typeof rows>]>([
    ['a new last row', partOfTrendRow, () => command('previous', '아래 새 줄로 옮기기'), ...ownRow],
    ['a split below a panel that is a row by itself', partOfTrendRow, async () => {
      await command('previous', /Chuck .* 묶음으로 옮기기/u);
      await command('previous', '아래로 나누기');
    }, ...ownRow],
    ['the left edge', belowTheAnswers, () => dropAtLeftEdge('current'), { heights: [400, 680], places: ['0/row/0 current', '0/row/1 tree', '1 previous'] },
      { heights: [680, 400, 680], places: ['0/row/0 motion-breakdown', '0/row/1 motion-distribution', '0/row/2 motion-equipment', '1/row/0 current', '1/row/1 default-trend', '1/row/2 tree', '2 previous'] }],
  ])('%s', async (_, arrange, place, there, here) => {
    await open(step4);
    await mode('아래로 쌓기');
    await arrange();
    if (how === 'live') await toStep3();
    else await open(step3);
    await place();
    expect(rows()).toEqual(there);
    if (how === 'live') await toStep4();
    else await open(step4);
    expect(rows()).toEqual(here);
    await open(step3);
    expect(rows()).toEqual(there);
  }, 60_000);
});

it('gives the space of the distribution that step 3 lacks to both panels it was taken from, live and reloaded', async () => {
  await open(step4);
  await command('motion-distribution', '계층 묶음으로 옮기기');
  await command('motion-distribution', '오른쪽으로 나누기');
  await command('previous', '오른쪽으로 나누기');
  await open(step4);
  const placed = layout();
  expect(groups().slice(0, 3)).toEqual(['tree', 'previous', 'motion-distribution']);
  // The tree and the previous step are as wide as each other at step 4, so also at step 3.
  const between = () => separators().map(line => Number(line.getAttribute('aria-valuenow')));
  expect(between()[1]).toBe(50);
  await toStep3();
  expect(groups()).toEqual(['tree', 'previous', 'current']);
  expect(between()).toEqual([50, 29]);
  await open(step3);
  expect(between()).toEqual([50, 29]);
  await open(step4);
  expect(layout()).toEqual(placed);
}, 60_000);

/** Drag a tab, or with `whole` its group by the handle, into the group of `target`. jsdom has no geometry, so the target gets one. */
async function dropInto(id: string, target: string, { whole }: { whole: boolean }) {
  const frameOf = (panel: string) => tab(panel)!.closest<HTMLElement>('[data-dock-group]')!;
  const source = whole ? frameOf(id).querySelector<HTMLElement>('.dv-void-container')! : tab(id)!;
  const content = frameOf(target).querySelector<HTMLElement>(':scope > .dv-content-container')!;
  const box = vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 300));
  fireEvent.dragStart(source);
  fireEvent(content, new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 300, clientY: 150 }));
  fireEvent.dragEnd(source);
  box.mockRestore();
  await settle();
}
/** Step 4 from step 3, so that Back and Forward go between them: a drill in the hierarchy would bring its tab to the front. */
async function arrangeAtStep4(name: string, arrange: () => Promise<void>) {
  fireEvent(window, new Event('pagehide'));
  cleanup();
  storage.clear();
  await open(step3);
  await toStep4();
  await arrange();
  await mode(name);
}
async function goToStep(step: 3 | 4) {
  act(() => { if (step === 3) window.history.back(); else window.history.forward(); });
  await waitFor(() => { expect(tab('motion-breakdown') === null).toBe(step === 3); });
  await settle();
}
/** «계층», «현재 단계» and «구간 분포» in one group with the last in front, and «앞 단계» at its right. */
async function threeInOneGroup() {
  fireEvent.keyDown(tab('tree')!, { key: 'Enter' });
  await settle();
  await command('current', '계층 묶음으로 옮기기');
  await command('previous', '오른쪽으로 나누기');
  await command('motion-distribution', '현재 단계 묶음으로 옮기기');
}
/** «계층» and «현재 단계» in one group, and at its right «앞 단계» and «구간 분포» with the last in front. */
async function twoGroupsOfTwo() {
  fireEvent.keyDown(tab('tree')!, { key: 'Enter' });
  await settle();
  await command('current', '계층 묶음으로 옮기기');
  await command('previous', '오른쪽으로 나누기');
  await command('motion-distribution', '앞 단계 묶음으로 옮기기');
}
describe.each(['화면 맞춤', '아래로 쌓기'])('%s: a group dragged by its handle at step 3 stands at step 4 as when it is dragged there', name => {
  it.each<[string, string, () => Promise<void>, [string, string], string[], string]>([
    ['live, with two of its three tabs on screen', 'live', threeInOneGroup, ['current', 'previous'], ['tree+current*', 'previous*'], 'previous+tree+current+motion-distribution*'],
    ['reloaded, with two of its three tabs on screen', 'reloaded', threeInOneGroup, ['current', 'previous'], ['tree+current*', 'previous*'], 'previous+tree+current+motion-distribution*'],
    ['live, with one of its two tabs on screen', 'live', twoGroupsOfTwo, ['previous', 'tree'], ['tree+current*', 'previous*'], 'tree+current+previous+motion-distribution*'],
    ['reloaded, with one of its two tabs on screen', 'reloaded', twoGroupsOfTwo, ['previous', 'tree'], ['tree+current*', 'previous*'], 'tree+current+previous+motion-distribution*'],
  ])('%s', async (_, how, arrange, [id, target], there, group) => {
    await arrangeAtStep4(name, arrange);
    await dropInto(id, target, { whole: true });
    const expected = groups({ fronts: true });
    expect(expected).toContain(group);

    await arrangeAtStep4(name, arrange);
    await goToStep(3);
    if (how === 'reloaded') await open(step3);
    expect(groups({ fronts: true })).toEqual(there);
    await dropInto(id, target, { whole: true });
    expect(groups()).toHaveLength(1);
    if (how === 'reloaded') {
      await open(step3);
      await open(step4);
    } else await goToStep(4);
    expect(groups({ fronts: true })).toEqual(expected);
  }, 90_000);
});

// In «화면 맞춤» a tab is moved by the pointer, which jsdom cannot measure; the rule is the same there (`stepVisits.node.test.ts`).
it('a tab dragged by itself at step 3 leaves the absent tab of its group where it is', async () => {
  await arrangeAtStep4('아래로 쌓기', twoGroupsOfTwo);
  await goToStep(3);
  await dropInto('previous', 'tree', { whole: false });
  await goToStep(4);
  expect(groups().slice(0, 2)).toEqual(['tree+current+previous', 'motion-distribution']);
}, 60_000);
