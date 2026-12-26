// @vitest-environment jsdom
// #3451, #4493: a panel a person added and placed, which the address of another step does not name, comes back to its place when it is added again.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import { memoryStorage } from '@ap/kernel/testing';
import { answer, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const step3 = '&moduleType=PM&drillMotion=Chuck';
const step4 = `${step3}&drillModule=PM1&trend=PM2/Chuck`;
const HISTOGRAM = '분포 · 히스토그램';
const distribution = { total: 1, equipment: 1, bounds: { lower: null, upper: null }, bins: [{ start: 2, end: 3, count: 1 }] };
const respond = (request: MenuQuery) => request.endpoint === 'hwTime.distribution' ? { ...answer({ ...request, endpoint: 'hwTime.runs' }), data: distribution } : answer(request);
let storage: Storage;
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  storage = memoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const dock = () => document.querySelector<HTMLElement>('[data-panel-workspace]')!;
const tab = (id: string) => dock().querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`);
const groups = () => [...dock().querySelectorAll('[role="tablist"]')].map(list => [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')].map(item => item.dataset.tabPanelId).join('+'));
const separators = () => [...dock().querySelectorAll<HTMLElement>('[role="separator"]')].map(line => line.getAttribute('aria-label'));
async function open(query: string) {
  fireEvent(window, new Event('pagehide'));
  cleanup();
  await renderOverview(query, respond, { realWorkspace: true });
  await settle();
}
async function add(title: string) {
  fireEvent.click(await screen.findByRole('button', { name: /패널 추가/ }));
  fireEvent.click(within(await screen.findByRole('dialog', { name: '패널 추가' })).getByRole('option', { name: title }));
  await settle();
}
async function command(id: string, name: string) {
  fireEvent.keyDown(tab(id)!, { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name }));
  await settle();
}

it('a histogram split below comes back below after the address of step 3 and resizes there', async () => {
  await open(step4);
  await add(HISTOGRAM);
  await command('distribution', '아래로 나누기');
  const placed = { groups: groups(), separators: separators() };
  expect(placed.groups).toContain('distribution');
  fireEvent(window, new Event('pagehide'));
  await open(step3);
  expect(tab('distribution')).toBeNull();
  for (const label of [/^계층 · .* 너비$/, / 너비$/]) {
    const lines = [...dock().querySelectorAll<HTMLElement>('[role="separator"]')].filter(line => label.test(line.getAttribute('aria-label') ?? ''));
    fireEvent.keyDown(lines.at(-1)!, { key: 'ArrowRight' });
    await settle();
  }
  fireEvent(window, new Event('pagehide'));
  fireEvent.click(within(screen.getByRole('tree', { name: '계층' })).getAllByText('PM1', { exact: true })[0]!);
  await waitFor(() => { expect(new URLSearchParams(window.location.search).get('drillModule')).toBe('PM1'); });
  await settle();
  fireEvent(window, new Event('pagehide'));
  await open(step4);
  await add(HISTOGRAM);
  expect({ groups: groups(), separators: separators() }).toEqual(placed);
}, 60_000);

it.each(['unpinned', 'pinned'])('an %s raw table comes back beside the hierarchy after an address that does not name it', async how => {
  const own = how === 'pinned' ? `${step4}&pins=table` : step4;
  await open(`${step4}&pins=table`);
  await command('table', '계층 묶음으로 옮기기');
  await command('table', '아래로 나누기');
  const placed = groups();
  expect(placed.slice(0, 2)).toEqual(['tree', 'table']);
  if (how === 'unpinned') {
    fireEvent.click(screen.getByRole('button', { name: '원본 표 고정', pressed: true }));
    await settle();
  }
  await open(`${step3}&drillModule=PM1`);
  expect(tab('table')).toBeNull();
  // An edit stores the layout that has no table on screen.
  fireEvent.keyDown([...dock().querySelectorAll('[role="separator"]')].find(line => / 너비$/.test(line.getAttribute('aria-label') ?? ''))!, { key: 'ArrowRight' });
  await settle();
  await open(own);
  if (how === 'unpinned') {
    expect(tab('table')).toBeNull();
    await add('원본 표');
  }
  expect(groups()).toEqual(placed);
}, 60_000);

it('a histogram the person deleted opens at its declared place when it is added again', async () => {
  await open(step4);
  await add(HISTOGRAM);
  const declared = groups();
  await command('distribution', '아래로 나누기');
  expect(groups()).not.toEqual(declared);
  await command('distribution', '삭제');
  await open(`${step3}&drillModule=PM1`);
  await open(step4);
  await add(HISTOGRAM);
  expect(groups()).toEqual(declared);
}, 60_000);
