// @vitest-environment jsdom
// #4493: an edit changes the kept arrangement by what the person changed, and nothing else. What only the screen of a step did (space lent to
// the neighbours of a hidden panel, a tab in front by itself, the place of a panel nobody placed) is not stored with the next edit.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
/** The widths of every split in the stored arrangement, in percent. A border in Stack mode tells no share in jsdom, which measures nothing. */
function storedWidths(): number[][] {
  const [state] = Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!)!).filter(value => value.includes('preferredSeen'))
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
