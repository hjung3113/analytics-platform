// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { MenuQuery } from '@ap/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import type { HwTimeMatrix, HwTimeModuleType } from '../../../endpoints';
import { answer, renderOverview } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

const panel = async (id: string) => within(await screen.findByRole('region', { name: `panel ${id}` }));
/** The series with a measured value. A series without one draws no bar. */
const barsOf = (node: HTMLElement) => (JSON.parse(node.textContent!) as { series: { id: string; points: [string, number | null][] }[] }).series
  .filter(item => item.points.some(([, value]) => value !== null)).map(item => item.id);
/** Answers with the given value for a Module–Motion pair of every equipment. */
const reading = (value: number | null, motion: string, module?: string) => (request: MenuQuery) => {
  const response = answer(request);
  if (request.endpoint !== 'hwTime.matrix') return response;
  const data = response.data as HwTimeMatrix;
  return { ...response, data: { ...data, cells: data.cells.map(cell => (module && cell.moduleId !== module) || !cell.motions[motion] ? cell
    : { ...cell, motions: { ...cell.motions, [motion]: { ...cell.motions[motion], value } } }) } };
};
/** Two types that name their Modules alike; each has a measured value on another one of them. */
const sharedModules = (request: MenuQuery) => {
  const modules = ['Shared1', 'Shared2'];
  const types: HwTimeModuleType[] = ['TA', 'TB'].map(id => ({ id, modules, motions: ['Chuck'], modulesByMotion: { Chuck: modules } }));
  if (request.endpoint === 'hwTime.hierarchy') return { ...answer(request), data: types };
  if (request.endpoint !== 'hwTime.matrix') return answer(request);
  const response = answer({ ...request, params: { moduleType: 'PM' } });
  const base = response.data as HwTimeMatrix;
  const measured = (request.params as { moduleType: string }).moduleType === 'TA' ? 'Shared1' : 'Shared2';
  const cells = base.cells.map(cell => {
    const moduleId = cell.moduleId.replace('PM', 'Shared');
    return { ...cell, moduleId, motions: { Chuck: { ...cell.motions.Chuck, value: moduleId === measured ? 5 : null } } };
  });
  return { ...response, data: { ...base, modules, motions: base.motions.slice(0, 1), cells } };
};
/** Panels hidden by checks share the actions above the workspace once there are two of them. */
const recover = (body: Awaited<ReturnType<typeof panel>>, text: string | RegExp) => {
  const action = { name: /^(다시 표시|모두 보이기)$/ };
  const band = () => within(screen.getAllByRole('group', { name: '체크 해제로 가려진 결과' }).find(node => within(node).queryByText(text))!);
  fireEvent.click(body.queryByRole('button', action) ?? band().getByRole('button', action));
};

it.each([
  ['step 1 without any Module', '&module=~none', 'current', 'hw-current', '계층에서 체크 해제함: PM1 · PM2 · TR1 · TR2 · LK1 · LK2', 'PM'],
  ['step 1 without any Motion', '&motion=~none', 'current', 'hw-current', '계층에서 모두 체크 해제함', 'PM'],
  ['step 2 without a Motion of its type', '&moduleType=TR&motion=PM/Chuck', 'current', 'hw-current', '계층에서 체크 해제함: TR', 'Pick'],
  ['step 3 without its Motion', '&moduleType=PM&drillMotion=Pump&motion=PM/Chuck', 'current', 'hw-current', '계층에서 체크 해제함: Pump', 'Pump'],
  ['step 4 without its Module', '&moduleType=PM&drillMotion=Pump&drillModule=PM1&module=TR1', 'current', 'hw-current', '계층에서 체크 해제함: PM1', 'Pump'],
  ['the previous step', '&moduleType=PM&drillMotion=Pump&module=TR1', 'previous', 'hw-previous', '계층에서 체크 해제함: PM1 · PM2', 'Chuck'],
  ['every Motion of a Module', '&moduleType=PM&drillMotion=Pump&drillModule=PM1&module=PM2&pins=moduleMotions', 'moduleMotions', 'hw-module-motions', '계층에서 체크 해제함: PM1', 'Chuck'],
])('explains and restores bars hidden by the checks: %s', async (_name, page, id, chart, text, series) => {
  await renderOverview(page, answer, { waitForData: false });
  const body = await panel(id);
  expect(await body.findByText(text)).toBeTruthy();
  expect(body.queryByTestId(chart)).toBeNull();
  recover(body, text);
  await waitFor(() => expect(barsOf(body.getByTestId(chart))).toContain(series));
  expect(body.queryByText(text)).toBeNull();
});

// A type whose checkbox is off gets every Motion back, so LK has no average while its Pump is unmeasured.
it.each([
  ['step 2, where the only checked Motion has no measurement', '&moduleType=PM&motion=PM/Pump', reading(null, 'Pump'), '계층에서 체크 해제함: Chuck · Dechuck · Vent · Transfer', ['Chuck', 'Dechuck', 'Vent', 'Transfer']],
  ['step 2, where an unchecked Motion has no measurement', '&moduleType=PM&motion=TR/Pick', reading(null, 'Vent'), '계층에서 체크 해제함: PM', ['Chuck', 'Dechuck', 'Pump', 'Transfer']],
  ['step 1, where the only checked Motion has no measurement', '&motion=PM/Pump', reading(null, 'Pump'), '계층에서 체크 해제함: Chuck · Dechuck · Vent · Transfer · TR · LK', ['TR']],
  ['step 1, where one Module lacks one Motion', '&module=~none&motion=~none', reading(null, 'Chuck', 'PM2'), '계층에서 모두 체크 해제함', ['TR', 'LK']],
])('names the unchecked values that were measured, and brings bars back: %s', async (_name, page, respond, text, bars) => {
  await renderOverview(page, respond, { waitForData: false });
  const body = await panel('current');
  expect(await body.findByText(text)).toBeTruthy();
  recover(body, text);
  await waitFor(() => expect(barsOf(body.getByTestId('hw-current'))).toEqual(bars));
});

it.each([
  ['a drilled Motion without any measurement', '&moduleType=PM&drillMotion=Pump&motion=PM/Chuck', reading(null, 'Pump')],
  ['a button that would bring an unmeasured Module along in every type', '&module=~none', sharedModules],
  ['a checked Motion measured as zero', '&moduleType=PM&motion=PM/Pump', reading(0, 'Pump')],
])('keeps the chart when turning the checks back on draws no other bar: %s', async (_name, page, respond) => {
  await renderOverview(page, respond);
  const body = await panel('current');
  expect(body.getByTestId('hw-current')).toBeTruthy();
  expect(body.queryByText(/계층에서 (모두 )?체크 해제함/)).toBeNull();
});

it('shares one line between bars of one type and of every type when one Module they share brings both back', async () => {
  // Both types are measured on Shared1 only.
  const respond = (request: MenuQuery) => sharedModules(request.endpoint === 'hwTime.matrix' ? { ...request, params: { moduleType: 'TA' } } : request);
  await renderOverview('&moduleType=TA&module=~none', respond, { waitForData: false });
  const bodies = [await panel('previous'), await panel('current')];
  const text = '계층에서 체크 해제함: Shared1';
  for (const body of bodies) expect(await body.findByText(text)).toBeTruthy();
  const lines = screen.getAllByRole('group', { name: '체크 해제로 가려진 결과' }).filter(node => within(node).queryByText(text));
  expect(lines).toHaveLength(1);
  fireEvent.click(within(lines[0]!).getByRole('button', { name: '다시 표시' }));
  await waitFor(() => expect(barsOf(bodies[0]!.getByTestId('hw-previous'))).toEqual(['TA', 'TB']));
  expect(barsOf(bodies[1]!.getByTestId('hw-current'))).toEqual(['Chuck']);
  expect(screen.queryByText(text)).toBeNull();
});

it('says the same for the same checks when two types list their shared Modules in another order', async () => {
  const respond = (request: MenuQuery) => {
    if (request.endpoint !== 'hwTime.hierarchy') return sharedModules(request);
    const types: HwTimeModuleType[] = [['TA', ['Shared1', 'Shared2']], ['TB', ['Shared2', 'Shared1']]].map(([id, modules]) => ({
      id: id as string, modules: modules as string[], motions: ['Chuck'], modulesByMotion: { Chuck: modules as string[] } }));
    return { ...answer(request), data: types };
  };
  // Every pair is measured, so each panel misses both Modules.
  const measured = (request: MenuQuery) => {
    const response = respond(request);
    if (request.endpoint !== 'hwTime.matrix') return response;
    const data = response.data as HwTimeMatrix;
    return { ...response, data: { ...data, cells: data.cells.map(cell => ({ ...cell, motions: { Chuck: { ...cell.motions.Chuck, value: 5 } } })) } };
  };
  await renderOverview('&moduleType=TB&module=~none', measured, { waitForData: false });
  const text = '계층에서 체크 해제함: Shared1 · Shared2';
  for (const id of ['previous', 'current']) expect(await (await panel(id)).findByText(text)).toBeTruthy();
  expect(screen.getAllByRole('group', { name: '체크 해제로 가려진 결과' })).toHaveLength(1);
});

it('brings a Motion back to the legend as the person left it: off, and able to be turned on', async () => {
  const onlyChuck = (request: MenuQuery) => ['Dechuck', 'Pump', 'Vent', 'Transfer'].reduce((respond, motion) => {
    if (request.endpoint !== 'hwTime.matrix') return respond;
    const data = respond.data as HwTimeMatrix;
    return { ...respond, data: { ...data, cells: data.cells.map(cell => ({ ...cell, motions: { ...cell.motions, [motion]: { ...cell.motions[motion], value: null } } })) } };
  }, answer(request));
  await renderOverview('&moduleType=PM', onlyChuck, { realChart: 'hw-current' });
  const body = await panel('current');
  const legend = (checked: boolean) => body.getByRole('checkbox', { name: /^Chuck\b/, checked });
  fireEvent.click(legend(true));
  await waitFor(() => expect(legend(false)).toBeTruthy());
  fireEvent.click(within(screen.getByRole('tree', { name: '계층' })).getByRole('checkbox', { name: 'Chuck' }));
  const text = '계층에서 체크 해제함: Chuck';
  expect(await body.findByText(text)).toBeTruthy();
  recover(body, text);
  await waitFor(() => expect(legend(false)).toBeTruthy());
  expect(body.queryByText(text)).toBeNull();
  fireEvent.click(legend(false));
  await waitFor(() => expect(legend(true)).toBeTruthy());
});

it('keeps the bars while a check of the step is still on', async () => {
  await renderOverview('&moduleType=TR&motion=TR/Pick');
  const body = await panel('current');
  expect(barsOf(body.getByTestId('hw-current'))).toEqual(['Pick']);
  expect(body.queryByText(/계층에서 (모두 )?체크 해제함/)).toBeNull();
});

it('does not blame the checks for a step without measurements', async () => {
  const unmeasured = (request: MenuQuery) => {
    const response = answer(request);
    return request.endpoint === 'hwTime.matrix' ? { ...response, data: { ...(response.data as object), cells: [] } } : response;
  };
  await renderOverview('&moduleType=TR&motion=PM/Chuck', unmeasured);
  const body = await panel('current');
  expect(body.getByTestId('hw-current')).toBeTruthy();
  expect(body.queryByText(/계층에서 (모두 )?체크 해제함/)).toBeNull();
});
