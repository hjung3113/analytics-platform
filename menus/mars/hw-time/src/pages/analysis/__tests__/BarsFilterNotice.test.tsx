// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { MenuQuery } from '@ap/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { answer, renderOverview } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

const panel = async (id: string) => within(await screen.findByRole('region', { name: `panel ${id}` }));
const seriesOf = (node: HTMLElement) => (JSON.parse(node.textContent!) as { series: { id: string }[] }).series.map(item => item.id);
const recover = { name: '필터에서 다시 표시' };

it.each([
  ['step 1 without any Module', '&module=~none', 'current', 'hw-current', /^PM1 · PM2 .*LK2이 표시 조건에서 빠져 있음$/, 'PM'],
  ['step 2 without a Motion of its type', '&moduleType=TR&motion=PM/Chuck', 'current', 'hw-current', 'Extend · Pick · Place · Rotate이 표시 조건에서 빠져 있음', 'Pick'],
  ['step 3 without its Motion', '&moduleType=PM&drillMotion=Pump&motion=PM/Chuck', 'current', 'hw-current', 'Pump이 표시 조건에서 빠져 있음', 'Pump'],
  ['step 4 without its Module', '&moduleType=PM&drillMotion=Pump&drillModule=PM1&module=PM2', 'current', 'hw-current', 'PM1이 표시 조건에서 빠져 있음', 'Pump'],
  ['the previous step', '&moduleType=PM&drillMotion=Pump&module=TR1', 'previous', 'hw-previous', 'PM1 · PM2이 표시 조건에서 빠져 있음', 'Chuck'],
  ['every Motion of a Module', '&moduleType=PM&drillMotion=Pump&drillModule=PM1&module=PM2&pins=moduleMotions', 'moduleMotions', 'hw-module-motions', 'PM1이 표시 조건에서 빠져 있음', 'Chuck'],
])('explains and restores bars hidden by the checks: %s', async (_name, page, id, chart, text, series) => {
  await renderOverview(page, answer, { waitForData: false });
  const body = await panel(id);
  expect(await body.findByText(text)).toBeTruthy();
  expect(body.queryByTestId(chart)).toBeNull();
  // Panels hidden by the same checks share one action above the workspace.
  fireEvent.click(body.queryByRole('button', recover) ?? screen.getByRole('button', recover));
  await waitFor(() => expect(seriesOf(body.getByTestId(chart))).toContain(series));
  expect(body.queryByText(text)).toBeNull();
});

it('keeps the bars while a check of the step is still on', async () => {
  await renderOverview('&moduleType=TR&motion=TR/Pick');
  const body = await panel('current');
  expect(seriesOf(body.getByTestId('hw-current'))).toEqual(['Pick']);
  expect(body.queryByText(/표시 조건에서 빠져 있음/)).toBeNull();
});

it('does not blame the checks for a step without measurements', async () => {
  const unmeasured = (request: MenuQuery) => {
    const response = answer(request);
    return request.endpoint === 'hwTime.matrix' ? { ...response, data: { ...(response.data as object), cells: [] } } : response;
  };
  await renderOverview('&moduleType=TR&motion=PM/Chuck', unmeasured);
  const body = await panel('current');
  expect(body.getByTestId('hw-current')).toBeTruthy();
  expect(body.queryByText(/표시 조건에서 빠져 있음/)).toBeNull();
});
