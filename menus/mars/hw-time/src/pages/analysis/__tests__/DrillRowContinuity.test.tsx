// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { answer, renderOverview, requests, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  requests.length = 0;
});

const equipment = 'PHOTO0105';
const row = (chart: string): string | null => JSON.parse(screen.getByTestId(chart).textContent!).activeCategory;

it.each([
  { start: '', source: equipment, current: `${equipment} · PM1` },
  { start: '&moduleType=PM&drillMotion=Chuck', source: `${equipment} · PM2`, current: equipment },
])('reveals the point’s equipment on both sides of a direct drill from $source and restores it on Back', async ({ start, source, current }) => {
  await renderOverview(start);
  fireEvent.doubleClick(screen.getByRole('button', { name: `activate hw-current ${source}` }));
  await settle();

  expect(row('hw-previous')).toBe(source);
  expect(row('hw-current')).toBe(current);
  expect(new URLSearchParams(location.search).has('motionEquipment')).toBe(false);
  expect(requests.some(request => Object.hasOwn(request.params ?? {}, 'motionEquipment'))).toBe(false);

  await act(async () => { history.back(); await new Promise(resolve => setTimeout(resolve, 60)); });
  expect(row('hw-current')).toBe(source);
});

it('carries the chosen Module row from 나누기 to the daily Motion heatmap', async () => {
  await renderOverview('&moduleType=PM', request => request.endpoint === 'hwTime.equipmentDays'
    ? { ...answer(request), data: { rows: [{ equipmentId: equipment, date: '2026-09-20', judgement: { value: 1, status: 'normal' } }] } }
    : answer(request), { realChart: 'hw-current' });
  const chart = within(screen.getByRole('region', { name: 'hw-current' }));
  const source = `${equipment} · PM2`;
  fireEvent.change(chart.getByRole('combobox', { name: '차트 지점 선택' }), { target: { value: JSON.stringify(['Chuck', source]) } });
  fireEvent.click(chart.getByRole('button', { name: '이 지점만 선택' }));
  fireEvent.keyDown(chart.getByRole('button', { name: '나누기' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: '일별' }));

  expect(row('hw-previous')).toBe(source);
  const day = JSON.parse((await screen.findByTestId('hw-equipment-days')).textContent!);
  expect(day.revealRow).toBe(equipment);
  expect(day.yLabels).toContain(equipment);
  expect(new URLSearchParams(location.search).has('motionEquipment')).toBe(false);
});

it.each([
  ['ko', '분석 선택 요약', /^설비 \d+대 · .+ · \d+회차$/],
  ['en', 'Analysis selection summary', /^\d+ equipment · .+ · \d+ runs$/],
] as const)('describes the run population while a bar is marked in %s', async (lang, region, wording) => {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  const mark = JSON.stringify(['["current"]', 'point', JSON.stringify(['Chuck', equipment])]);
  await renderOverview(`&moduleType=PM&drillMotion=Chuck&drillModule=PM1&markFrame=${encodeURIComponent(mark)}`, answer, { realChart: 'hw-current' });

  const chart = within(screen.getByRole('region', { name: 'hw-current' }));
  expect(chart.getByRole('region', { name: lang === 'ko' ? '선택 요약' : 'Selection summary' }).textContent).toContain(equipment);
  const summary = screen.getByRole('region', { name: region }).querySelector('[aria-live="polite"]');
  expect(summary?.textContent).toMatch(wording);
  expect(new URLSearchParams(location.search).has('motionEquipment')).toBe(false);
});

it('keeps the source row when moving up through the drill path and strips the Module at root', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Chuck');
  const source = `${equipment} · PM2`;
  fireEvent.doubleClick(screen.getByRole('button', { name: `activate hw-current ${source}` }));
  await settle();
  expect(row('hw-current')).toBe(equipment);

  const nav = within(screen.getByRole('navigation', { name: '드릴 경로' }));
  fireEvent.click(nav.getByRole('button', { name: /Chuck/ }));
  await settle();
  expect(new URLSearchParams(location.search).get('drillModule')).toBeNull();
  expect(row('hw-current')).toBe(source);
  expect(row('hw-previous')).toBe(source);

  fireEvent.click(nav.getByRole('button', { name: '전체' }));
  await settle();
  expect(new URLSearchParams(location.search).get('moduleType')).toBeNull();
  expect(new URLSearchParams(location.search).get('row')).toBe(equipment);
  expect(row('hw-current')).toBe(equipment);
});

it('keeps the source row when moving up through the hierarchy and clears it on an unrelated jump', async () => {
  await renderOverview('&moduleType=PM&drillMotion=Chuck');
  const source = `${equipment} · PM2`;
  fireEvent.doubleClick(screen.getByRole('button', { name: `activate hw-current ${source}` }));
  await settle();

  const tree = within(screen.getByRole('region', { name: 'panel tree' }));
  fireEvent.click(tree.getByText('Chuck'));
  await settle();
  expect(new URLSearchParams(location.search).get('drillModule')).toBeNull();
  expect(row('hw-current')).toBe(source);

  fireEvent.click(tree.getByText('PM'));
  await settle();
  expect(new URLSearchParams(location.search).get('drillMotion')).toBeNull();
  expect(row('hw-current')).toBe(source);

  // Unrelated jump to a sibling type clears the carried row.
  fireEvent.click(tree.getByText('TR'));
  await settle();
  expect(new URLSearchParams(location.search).get('moduleType')).toBe('TR');
  expect(new URLSearchParams(location.search).get('row')).toBeNull();
  expect(row('hw-current')).toBeNull();
});
