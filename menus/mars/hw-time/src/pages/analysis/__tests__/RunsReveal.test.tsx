// @vitest-environment jsdom
// #4381: a screen of source runs shows its table each time it is reached, and only the person's own request takes the focus. In the real workspace.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { usePlatform } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TABLE_VIEW_KEY, TABLE_VIEW_RUNS } from '../../../shared/workbenchAddress';
import { answer, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const module = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  HTMLElement.prototype.hasPointerCapture ??= () => false;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

let write: ReturnType<typeof usePlatform>['setPage'];
function Writer() { ({ setPage: write } = usePlatform()); return null; }
async function open(search: string) {
  await renderOverview(search, answer, { realWorkspace: true, children: <Writer /> });
  await settle();
}
const dock = () => document.querySelector<HTMLElement>('[data-panel-workspace]')!;
const tab = (id: string) => dock().querySelector<HTMLElement>(`[role="tab"][data-tab-panel-id="${id}"]`);
const body = (id: string) => dock().querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
const groups = () => [...dock().querySelectorAll('[role="tablist"]')].map(list => [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')].map(item => item.dataset.tabPanelId).join('+'));
const view = () => new URLSearchParams(location.search).get('tableView');
/** What a person sees of the runs in one panel. */
const runsIn = (id: string) => body(id)?.dataset.dockVisible === 'true' && within(body(id)!).queryByRole('region', { name: '회차 원본' }) ? 'shown' : tab(id) ? 'covered' : 'none';
const focusIn = (id: string) => [tab(id), body(id)].some(part => part?.contains(document.activeElement));
const maximized = () => screen.queryByRole('button', { name: '원래 크기로' }) !== null;
const click = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const showRuns = () => click('회차 원본 보기');
const pointRuns = () => click('point action hw-current runs');
const stepUp = () => click('Motion: Chuck');
async function toFront(id: string) {
  if (tab(id)!.getAttribute('aria-selected') === 'true') return;
  fireEvent.keyDown(tab(id)!, { key: 'Enter' });
  await settle();
}
async function traverse(direction: 'back' | 'forward', arrived: string | null) {
  act(() => { window.history[direction](); });
  await waitFor(() => expect(view()).toBe(arrived));
  await settle();
}
async function pickRecent() {
  fireEvent.keyDown(screen.getByRole('button', { name: '최근 본 화면' }), { key: 'Enter' });
  fireEvent.click(within(await screen.findByRole('menu', { name: '최근 본 화면' })).getByRole('menuitem', { name: /회차 원본/ }));
  await settle();
}
async function command(id: string, name: string) {
  fireEvent.keyDown(tab(id)!, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name }));
  await settle();
}

describe.each([
  { table: 'the temporary table', slot: 'run-source', search: module },
  { table: 'the pinned raw table', slot: 'table', search: `${module}&pins=table` },
])('$table', ({ slot, search }) => {
  const cover = {
    hidden: () => command(slot, '숨기기'),
    'behind a maximized panel': async () => { await toFront('current'); await click(/현재 단계 최대화$/); },
  };
  const seen = () => ({ runs: runsIn(slot), maximized: maximized(), focus: focusIn(slot) });
  const arrived = { runs: 'shown', maximized: false, focus: false };
  const asked = { runs: 'shown', maximized: false, focus: true };

  describe.each(Object.keys(cover) as (keyof typeof cover)[])('%s', how => {
    /** Leaves the runs with a step up, the table covered on both screens. */
    async function leaveCovered() {
      await open(search);
      await showRuns();
      await cover[how]();
      expect(seen().runs).not.toBe('shown');
      await stepUp();
      if (how !== 'hidden' && !maximized()) await click(/^계층 최대화$/);
    }

    it('is shown by Back and Forward, and the focus stays', async () => {
      await leaveCovered();
      await traverse('back', 'runs');
      expect(seen()).toEqual(arrived);
      await cover[how]();
      await traverse('back', null);
      await traverse('forward', 'runs');
      expect(seen()).toEqual(arrived);
    });

    it('is shown by a pick in «최근 본 화면», and the focus is not on it', async () => {
      await leaveCovered();
      await pickRecent();
      expect([view(), seen()]).toEqual(['runs', arrived]);
    });

    it('is shown with the focus by the same point action again, without a Back step', async () => {
      await open(search);
      await toFront('current');
      await pointRuns();
      expect(seen()).toEqual(asked);
      const { href } = location;
      const pushed = vi.spyOn(history, 'pushState');
      await toFront('current');
      await cover[how]();
      await pointRuns();
      expect(seen()).toEqual(asked);
      expect([pushed.mock.calls, location.href]).toEqual([[], href]);
    });

    it('is shown with the focus by «회차 원본 보기» again, without a Back step', async () => {
      await open(search);
      await showRuns();
      const pushed = vi.spyOn(history, 'pushState');
      await cover[how]();
      await showRuns();
      expect([seen(), pushed.mock.calls]).toEqual([asked, []]);
    });

    it('stays so while the person changes a selection on the same screen', async () => {
      await open(search);
      await showRuns();
      await cover[how]();
      const before = seen();
      act(() => write({ row: 'PHOTO0105' }));
      await settle();
      act(() => write({ trend: 'PM2/Chuck' }));
      await settle();
      expect([view(), seen()]).toEqual(['runs', before]);
    });
  });

  it('comes back to the group the person moved it to', async () => {
    await open(search);
    await showRuns();
    await command(slot, '구간 분포 묶음으로 옮기기');
    const placed = groups();
    expect(placed).toContain(`motion-distribution+${slot}`);
    await stepUp();
    await traverse('back', 'runs');
    expect([seen(), groups()]).toEqual([arrived, placed]);
    await command(slot, '숨기기');
    await showRuns();
    expect([seen(), groups()]).toEqual([asked, placed]);
  });

  it('is shown by Back from a Module whose check is off', async () => {
    await open(`${search}&module=PM1`);
    await showRuns();
    await command(slot, '숨기기');
    act(() => write({ drillModule: 'PM2', [TABLE_VIEW_KEY]: TABLE_VIEW_RUNS }));
    await settle();
    expect(runsIn(slot)).not.toBe('shown');
    act(() => { window.history.back(); });
    await waitFor(() => expect(new URLSearchParams(location.search).get('drillModule')).toBe('PM1'));
    await settle();
    expect([view(), seen()]).toEqual(['runs', arrived]);
  });

  it('takes the focus when it is asked for on the overview, where the address has no step', async () => {
    await open(`&trend=PM1/Chuck${search.replace(module, '')}`);
    await showRuns();
    expect([view(), seen()]).toEqual(['runs', asked]);
  });

  it('leaves no request behind: a step up written with it takes it, and Back then moves no focus', async () => {
    await open(search);
    await toFront('current');
    act(() => {
      screen.getByRole('button', { name: 'point action hw-current runs' }).click();
      write({ drillModule: null });
    });
    await settle();
    expect([view(), runsIn(slot)]).not.toContain('runs');
    await traverse('back', 'runs');
    expect(seen()).toEqual(arrived);
  });
});

it('moves no focus when the page that follows a request is the runs of another Module', async () => {
  await open(module);
  await toFront('current');
  act(() => {
    screen.getByRole('button', { name: 'point action hw-current runs' }).click();
    write({ drillModule: 'PM2', [TABLE_VIEW_KEY]: TABLE_VIEW_RUNS });
  });
  await settle();
  expect([new URLSearchParams(location.search).get('drillModule'), runsIn('run-source'), focusIn('run-source')]).toEqual(['PM2', 'shown', false]);
});

it('keeps the pinned table hidden while its Module is checked off and on', async () => {
  await open(`${module}&pins=table`);
  await showRuns();
  await command('table', '숨기기');
  act(() => write({ module: ['PM2'] }));
  await settle();
  act(() => write({ module: null }));
  await settle();
  expect([view(), runsIn('table')]).toEqual(['runs', 'none']);
});

it('adds no Back step for a point action whose screen is shown already, in whatever order the address has its page keys', async () => {
  await open(`&tableView=runs&motionEquipment=PHOTO0103&row=PHOTO0103${module}`);
  await toFront('current');
  const pushed = vi.spyOn(history, 'pushState');
  await pointRuns();
  expect([pushed.mock.calls, runsIn('run-source'), focusIn('run-source')]).toEqual([[], 'shown', true]);
});

it('does not steal focus on Back when a move command hand-off fires late after a step up (#4831)', async () => {
  await open(module);
  await showRuns();
  fireEvent.keyDown(tab('run-source')!, { key: 'F10', shiftKey: true });
  const moveItem = await screen.findByRole('menuitem', { name: '구간 분포 묶음으로 옮기기' });
  const held = new Map<number, () => void>();
  let nextId = 10_000_000;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const setSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
    if (delay === 0 && typeof fn === 'function' && fn.name === 'attempt') {
      const id = ++nextId;
      held.set(id, () => fn(...args));
      return id as unknown as ReturnType<typeof setTimeout>;
    }
    return realSetTimeout(fn, delay, ...args);
  }) as typeof setTimeout);
  const clearSpy = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((id?: ReturnType<typeof setTimeout>) => {
    if (typeof id === 'number' && held.delete(id)) return;
    realClearTimeout(id);
  }) as typeof clearTimeout);
  fireEvent.click(moveItem);
  await settle();
  setSpy.mockRestore();
  expect(groups()).toContain('motion-distribution+run-source');
  expect(held.size).toBe(1);
  await stepUp();
  await traverse('back', 'runs');
  act(() => { for (const run of [...held.values()]) run(); });
  clearSpy.mockRestore();
  expect({ runs: runsIn('run-source'), maximized: maximized(), focus: focusIn('run-source') })
    .toEqual({ runs: 'shown', maximized: false, focus: false });
});
