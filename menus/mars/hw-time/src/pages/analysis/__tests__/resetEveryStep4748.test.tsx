// @vitest-environment jsdom
// #4748: the four steps keep one arrangement. «기본 배치» opens every step as it is declared, whichever step it is pressed at.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import { createFakeSavedViewStore, memoryStorage, useSavedViews } from '@ap/kernel/testing';
import type { HwTimeMotionDays } from '../../../endpoints';
import { answer, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const STEPS = { 1: '', 2: '&moduleType=PM', 3: '&moduleType=PM&drillMotion=Chuck', 4: '&moduleType=PM&drillMotion=Chuck&drillModule=PM1' } as const;
type Step = keyof typeof STEPS;
const every = [1, 2, 3, 4] as const;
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
const pagehide = () => { fireEvent(window, new Event('pagehide')); };
async function open(step: Step) {
  pagehide();
  cleanup();
  await renderOverview(STEPS[step], respond, { realWorkspace: true });
  await settle();
}
const dock = () => document.querySelector<HTMLElement>('[data-panel-workspace]')!;
const borders = () => [...dock().querySelectorAll<HTMLElement>('[role="separator"][aria-orientation="vertical"]')];
const shown = () => ({
  mode: dock().querySelector('[data-dock-row-separator]') ? 'stack' : 'fit',
  groups: [...dock().querySelectorAll('[role="tablist"]')].map(list => [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')].map(tab => tab.dataset.tabPanelId).join('+')),
  columns: borders().map(border => Number(border.getAttribute('aria-valuenow'))),
  hidden: screen.getByRole('button', { name: /^숨긴 패널/ }).textContent, collapsed: document.querySelectorAll('[data-workspace-edge-panel]').length,
});
/** Another step on the page that is open. */
async function go(step: Step) {
  act(() => {
    const at = new URLSearchParams(location.search), to = new URLSearchParams(STEPS[step].slice(1));
    for (const key of ['moduleType', 'drillMotion', 'drillModule']) { if (to.has(key)) at.set(key, to.get(key)!); else at.delete(key); }
    window.history.pushState(null, '', `?${at}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitFor(() => { expect(new URLSearchParams(location.search).get('drillModule')).toBe(step === 4 ? 'PM1' : null); });
  await settle();
  await settle();
}
async function command(id: string, name: string | RegExp) {
  fireEvent.keyDown(dock().querySelector(`[role="tab"][data-tab-panel-id="${id}"]`)!, { key: 'F10', shiftKey: true });
  fireEvent.click((await screen.findAllByRole('menuitem', { name }))[0]!);
  await settle();
}
async function widen() {
  for (let i = 0; i < 6; i++) fireEvent.keyDown(borders()[0]!, { key: 'ArrowRight' });
  await settle();
}
async function heights(name: '화면 맞춤' | '아래로 쌓기') {
  fireEvent.keyDown(screen.getByRole('button', { name: '높이 방식' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitemradio', { name }));
  await settle();
}
async function reset() {
  fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
  await settle();
}
const untouched: Partial<Record<'fit' | 'stack', Record<Step, ReturnType<typeof shown>>>> = {};
async function declared(mode: 'fit' | 'stack') {
  const known = untouched[mode];
  if (known) return known;
  const seen = {} as Record<Step, ReturnType<typeof shown>>;
  for (const step of every) {
    storage.clear();
    await open(step);
    if (mode === 'stack') { await heights('아래로 쌓기'); await reset(); }
    seen[step] = shown();
  }
  cleanup();
  storage.clear();
  untouched[mode] = seen;
  return seen;
}

describe.each(['fit', 'stack'] as const)('«기본 배치», %s', mode => {
  const edits = {
    'a width': widen,
    'a move': (step: Step) => command('tree', step === 4 ? '구간 분포 묶음으로 옮기기' : / 묶음으로 옮기기$/u),
    'a hidden panel': () => command('tree', '숨기기'),
    'a collapsed panel': () => command('tree', '왼쪽으로 접기'),
  };
  it.each([['a width', 3, 4], ['a width', 4, 3], ['a width', 4, 1], ['a move', 3, 4], ['a hidden panel', 3, 4], ['a collapsed panel', 3, 4]] as const)(
    'opens every step as declared after %s at step %i, pressed at step %i', async (what, edited, pressed) => {
      const as = await declared(mode);
      expect(as[3].groups).toEqual(['tree', 'previous', 'current']);
      expect(as[4].groups).toEqual(['tree+previous', 'motion-breakdown+current', 'motion-distribution', 'motion-equipment', 'default-trend']);
      await open(edited);
      if (mode === 'stack') await heights('아래로 쌓기');
      await edits[what](edited);
      await go(pressed);
      await reset();
      expect(shown()).toEqual(as[pressed]);
      for (const step of every) { await go(step); expect({ step, ...shown() }).toEqual({ step, ...as[step] }); }
      for (const step of every) { await open(step); expect({ step, ...shown() }).toEqual({ step, ...as[step] }); }
    }, 60_000);

  it('opens every step of a saved view as declared, and keeps the view unchanged and free of the arrangement', async () => {
    const as = await declared(mode);
    const savedViews = createFakeSavedViewStore([]);
    function View() {
      const { status, selected, saveAs } = useSavedViews();
      return <><output data-testid="view">{`${status}:${selected?.view.name}`}</output><button onClick={() => void saveAs({ name: '뷰', kind: 'menu-view' })}>save</button></>;
    }
    const view = () => screen.getByTestId('view').textContent;
    await renderOverview(STEPS[3], respond, { realWorkspace: true, savedViews, children: <View /> });
    await waitFor(() => { expect(view()).toContain('ready'); });
    await settle();
    if (mode === 'stack') await heights('아래로 쌓기');
    await widen();
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() => { expect(view()).toBe('ready:뷰'); });
    await settle();
    const address = [...new URLSearchParams(location.search)], sent = JSON.stringify(await savedViews.list({ userId: 'u1', menuId: 'hw-time' }));
    await go(4);
    await reset();
    await go(3);
    expect(shown()).toEqual(as[3]);
    expect([[...new URLSearchParams(location.search)], view()]).toEqual([address, 'ready:뷰']);
    expect(JSON.stringify(await savedViews.list({ userId: 'u1', menuId: 'hw-time' }))).toBe(sent);
    // The unscoped arrangement and the one of the view are two records of this browser.
    pagehide();
    const scopes = Array.from({ length: storage.length }, (_, at) => storage.key(at)!).filter(key => key.endsWith(':scopes')).map(key => storage.getItem(key)!);
    expect(scopes.flatMap(text => (JSON.parse(text) as [string, string][]).map(([, saved]) => (JSON.parse(saved) as { layout: object }).layout))).toContainEqual({ mode });
  }, 60_000);
});
