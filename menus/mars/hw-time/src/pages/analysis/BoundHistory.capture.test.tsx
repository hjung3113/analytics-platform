// @vitest-environment jsdom
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { answer, renderOverview, requests } from './test-support';

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

it('shows translated fields, seconds and a synthetic name while preserving raw audit data and actor title', async () => {
  const event = {
    id: 'synthetic-htm-bound-change', at: '2026-09-19T09:00:00Z', actor: 'synthetic-engineer', action: 'update', source: 'user',
    target: { type: 'htm-bound', id: 'PM/PM1/Pump', scopeId: 'MEM' },
    changes: { upper: ['6', '7'], lower: ['1', '2'] }, actorName: { ko: '합성 작업자', en: 'Synthetic engineer' },
  };
  const original = structuredClone(event);
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=boundHistory', request =>
    request.endpoint === 'hwTime.boundHistory' ? { ...answer(request), data: [event] } : answer(request));
  const timeline = within(screen.getByRole('region', { name: '합성 HTM 기준 변경 이력' }));
  expect(timeline.getByText('합성 작업자').getAttribute('title')).toBe('synthetic-engineer');
  expect(timeline.getAllByRole('term').map(term => term.textContent)).toEqual(['HTM 상한', 'HTM 하한']);
  expect(timeline.getAllByRole('definition').map(value => value.textContent)).toEqual(['6.00 초 → 7.00 초', '1.00 초 → 2.00 초']);
  expect(timeline.queryByText(/HTM 기준 키/)).toBeNull();
  expect(event).toEqual(original);
});

it('shows the HTM key of each bound, with PPID and Recipe only when the bound has them, and keeps events without a key', async () => {
  const event = { id: 'synthetic-htm-bound-change-0', at: '2026-09-19T09:00:00Z', actor: 'synthetic-engineer', action: 'update', source: 'user', target: { type: 'htm-bound', id: 'PM/PM1/Pump', scopeId: 'MEM' }, changes: { upper: ['6', '7'] } };
  const keyA = { maker: 'Synthetic Maker A', model: 'Model A', module: 'PM1', motion: 'Pump' };
  const keyB = { ...keyA, maker: 'Synthetic Maker B', model: 'Model B' };
  const ppidOnly = { ...event, id: 'synthetic-htm-bound-change-1', changes: { upper: ['7', '8'] }, htm: { ...keyA, ppid: 'SPLIT-A' } };
  const recipeOnly = { ...event, id: 'synthetic-htm-bound-change-2', changes: { upper: ['8', '9'] }, htm: { ...keyA, recipe: 'SPLIT-A' } };
  const both = { ...event, id: 'synthetic-htm-bound-change-3', changes: { upper: ['9', '10'] }, htm: { ...keyB, ppid: 'SPLIT-B', recipe: 'SPLIT-C' } };
  const withoutSplit = { ...event, id: 'synthetic-htm-bound-change-4', changes: { upper: ['10', '11'] }, htm: { ...keyB, ppid: null, recipe: null } };
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=boundHistory', request =>
    request.endpoint === 'hwTime.boundHistory' ? { ...answer(request), data: [both, recipeOnly, withoutSplit, event, ppidOnly] } : answer(request));
  const timeline = within(screen.getByRole('region', { name: '합성 HTM 기준 변경 이력' }));
  const rows = timeline.getAllByRole('listitem').filter(row => within(row).queryByRole('definition'));
  expect(rows).toHaveLength(5);
  for (const [after, key] of [
    ['7.00 초', null],
    ['8.00 초', 'Synthetic Maker A · Model A · PM1 · Pump · PPID: SPLIT-A'],
    ['9.00 초', 'Synthetic Maker A · Model A · PM1 · Pump · Recipe: SPLIT-A'],
    ['10.00 초', 'Synthetic Maker B · Model B · PM1 · Pump · PPID: SPLIT-B · Recipe: SPLIT-C'],
    ['11.00 초', 'Synthetic Maker B · Model B · PM1 · Pump'],
  ] as const) {
    const row = rows.find(item => within(item).getByRole('definition').textContent?.endsWith(after))!;
    if (key) {
      expect.soft(within(row).queryByText(`HTM 기준 키: ${key}`)).not.toBeNull();
      expect.soft(timeline.queryByRole('listitem', { description: `HTM 기준 키: ${key}` })).toBe(row);
    } else {
      expect.soft(within(row).queryByText(/HTM 기준 키/)).toBeNull();
    }
  }
  expect(timeline.getAllByRole('list')).toHaveLength(1);
});
