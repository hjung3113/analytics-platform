// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MenuQuery } from '@ap/contracts';
import { memoryStorage } from '@ap/kernel/testing';
import type { HwTimeMotionDays, HwTimeRuns } from '../../../endpoints';
import { answerDeclarations } from '../../../panels';
import { answer, openPanelPicker, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

const step = '&moduleType=PM&drillMotion=Chuck&drillModule=PM1';
const chartId = 'hw-overview-runs-trend';
const days: HwTimeMotionDays = {
  bounds: { lower: null, upper: null }, bins: [{ start: 2, end: 3, count: 10 }, { start: 3, end: 4, count: 20 }],
  days: [
    { date: '2026-09-19', equipment: [{ equipmentId: 'PHOTO0103', count: 10, sumSeconds: 20 }], binCounts: [10, 0] },
    { date: '2026-09-20', equipment: [{ equipmentId: 'PHOTO0103', count: 20, sumSeconds: 60 }], binCounts: [0, 20] },
  ],
};
function respond(request: MenuQuery) {
  const response = answer(request);
  if (request.endpoint === 'hwTime.motionDays') return { ...response, outcome: 'ok' as const, data: days };
  if (request.endpoint !== 'hwTime.runs') return response;
  const runs = response.data as HwTimeRuns;
  return { ...response, data: { ...runs, daily: [...runs.daily, ...runs.daily.map(row => ({ ...row, at: '2026-09-20T00:00:00' }))] } };
}
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

const panel = (id: string) => within(screen.getByRole('region', { name: `panel ${id}` }));
const counts = () => JSON.parse(panel('motion-distribution').getByTestId('hw-motion-distribution').textContent!).bins.map((bin: { count: number }) => bin.count);
const equipmentCount = () => panel('motion-equipment').getByRole('cell', { name: /^(10|20|30)$/ }).textContent;

it('feeds a range dragged on the trend to every answer through its declared input', async () => {
  await renderOverview(step, respond, { realChart: chartId });
  expect([counts(), equipmentCount()]).toEqual([[10, 20], '30']);
  const whole = panel('motion-breakdown').getByTestId('hw-motion-breakdown').textContent;
  const start = await screen.findByRole('slider', { name: '구간 시작' });
  fireEvent.keyDown(start, { key: 'ArrowRight' });
  fireEvent.keyUp(start, { key: 'ArrowRight' });
  await waitFor(() => expect(new URLSearchParams(location.search).get('trendRange')).toBe('09-20/09-20'));
  await settle();
  expect([counts(), equipmentCount()]).toEqual([[0, 20], '20']);
  expect(panel('motion-breakdown').getByTestId('hw-motion-breakdown').textContent).not.toBe(whole);
});

it('offers no answer in «패널 추가»', async () => {
  await renderOverview(step, respond, { realChart: chartId });
  const options = within(await openPanelPicker()).getAllByRole('option').map(option => option.getAttribute('aria-label') ?? option.textContent ?? '');
  expect(options.some(name => name.startsWith('원본 표'))).toBe(true);
  for (const { title } of Object.values(answerDeclarations)) expect(options.filter(name => name.startsWith(title.ko))).toEqual([]);
});
