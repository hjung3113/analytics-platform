// @vitest-environment jsdom
// #4493: what the workspace states about its own edits, in the wide and in the compact form, through HW Time's own controls.
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import { memoryStorage } from '@ap/kernel/testing';
import type { HwTimeMotionDays } from '../../../endpoints';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const page = globalThis as { __platformObserve?: boolean };
let edits: string[][];
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  edits = [];
  page.__platformObserve = true;
  vi.spyOn(performance, 'mark').mockImplementation((name, options) => {
    if (name === 'platform:workspace-edit') edits.push((options?.detail as { commands: string[] }).commands);
    return {} as PerformanceMark;
  });
});
afterEach(() => {
  cleanup();
  delete page.__platformObserve;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const days: HwTimeMotionDays = {
  bounds: { lower: null, upper: null }, bins: [{ start: 2, end: 3, count: 1 }],
  days: [{ date: '2026-09-19', equipment: [{ equipmentId: 'PHOTO0103', count: 1, sumSeconds: 2 }], binCounts: [1] }],
};
const respond = (request: MenuQuery) => request.endpoint === 'hwTime.motionDays' ? { ...answer({ ...request, endpoint: 'hwTime.runs' }), data: days } : answer(request);
const dock = () => document.querySelector('[data-panel-workspace]')!;
const tab = (id: string) => dock().querySelector(`[role="tab"][data-tab-panel-id="${id}"]`)!;
const groupOf = (id: string) => [...tab(id).closest('[role="tablist"]')!.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('data-tab-panel-id'));
async function command(id: string, action: string) {
  fireEvent.keyDown(tab(id), { key: 'F10', shiftKey: true });
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
  await settle();
}

it('states an edit of the compact form once, and not the change of form around it', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Chuck&drillModule=PM1', respond, { realWorkspace: true, showDetail: true });
  fireEvent.click(await screen.findByRole('button', { name: /PHOTO0103.*상세/ }));
  await settle();
  expect(dock().hasAttribute('data-workspace-compact')).toBe(true);
  expect(edits).toEqual([]);
  await command('tree', '설비 목록 묶음으로 옮기기');
  expect(groupOf('tree')).toContain('motion-equipment');
  // Opening the menu of a tab behind another one brings that tab forward first.
  expect(edits).toEqual([['engineEdit:activate'], ['move']]);
  fireEvent.click(await screen.findByRole('button', { name: '상세 닫기' }));
  await settle();
  expect(dock().hasAttribute('data-workspace-compact')).toBe(false);
  expect(edits).toHaveLength(2);
});

it('names every command one commit answered', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Chuck&drillModule=PM1', respond, { realWorkspace: true });
  await command('motion-equipment', '숨기기');
  fireEvent.keyDown(screen.getByRole('button', { name: '숨긴 패널 1' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: /설비 목록/ }));
  await settle();
  expect(edits).toEqual([['hide'], ['show', 'activate']]);
});

it.each([['wide', false], ['compact', true]])('states a deleted panel once in the %s form', async (_, detail) => {
  await renderOverview('&moduleType=PM&drillMotion=Chuck&drillModule=PM1', respond, { realWorkspace: true, showDetail: true });
  if (detail) {
    fireEvent.click(await screen.findByRole('button', { name: /PHOTO0103.*상세/ }));
    await settle();
  }
  expect(dock().hasAttribute('data-workspace-compact')).toBe(detail);
  fireEvent.click(within(await openPanelPicker()).getByRole('option', { name: '판정 비율 도넛' }));
  await settle();
  edits.length = 0;
  await command('donut', '삭제');
  expect(dock().querySelector('[data-tab-panel-id="donut"]')).toBeNull();
  expect(edits).toEqual([['delete']]);
});
