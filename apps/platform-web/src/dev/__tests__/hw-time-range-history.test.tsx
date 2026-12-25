// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ENDPOINTS } from '../mock-assembly';

await vi.hoisted(async () => {
  const support = await import('../../__tests__/dev/test-support');
  support.mockEchartsCanvas();
  support.shareWorkspaceMock();
});

vi.mock('@ap/components', async original => {
  const components = await original<typeof import('@ap/components')>();
  return { ...components, PanelWorkspace: ({ panels }: import('@ap/components').PanelWorkspaceProps) =>
    <>{panels.map(panel => <div key={panel.id} data-testid={panel.id}>{panel.render()}</div>)}</> };
});

const previousRole = getRole();
beforeEach(() => {
  setRole('engineer');
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  return stubCompactTableGeometry(1200);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setRole(previousRole);
  window.history.replaceState(null, '', '/');
});

/** The routed menu, so that leaving HW Time unmounts it and Back mounts a new one. */
function Routed() {
  const { route, navigate } = usePlatform();
  const Screen = route?.menu.component;
  return <>
    <button onClick={() => navigate('/mars/equipment?v=1&scopeId=MEM')}>Leave</button>
    {Screen && <Suspense fallback={null}><Screen key={route.menu.id} params={{}} /></Suspense>}
  </>;
}

const trendRange = () => new URLSearchParams(window.location.search).get('trendRange');
const label = () => screen.getByTestId('default-trend').querySelector('[data-motion-range]')?.textContent;
const summary = () => screen.getByRole('region', { name: '분석 선택 요약' }).textContent;
/** The picked days and the run count of the summary, and the runs of the equipment list. Every one of them follows the range. */
const answers = async () => {
  await waitFor(() => expect(summary()).toMatch(/[1-9][\d,]*회차/), { timeout: 5000 });
  const rows = await within(screen.getByTestId('motion-equipment')).findAllByRole('row', {}, { timeout: 5000 });
  return [summary(), ...rows.map(row => row.textContent)];
};

it.each([
  { days: 'one day', from: '2026-12-03', to: '2026-12-11', keys: ['End'], range: '12-10/12-10', shown: '12-10' },
  { days: 'several days', from: '2026-12-03', to: '2026-12-11', keys: ['ArrowRight', 'ArrowRight'], range: '12-05/12-10', shown: '12-05 → 12-10' },
  { days: 'days over the year boundary', from: '2026-12-29', to: '2027-01-03', keys: ['ArrowRight', 'ArrowRight'], range: '12-31/01-02', shown: '2026-12-31 → 2027-01-02' },
])('restores $days moved on the trend after leaving the menu and going Back', async ({ from, to, keys, range, shown }) => {
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
  window.history.replaceState(null, '', `/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=${from}T00:00:00&to=${to}T00:00:00&moduleType=PM&drillMotion=Pump&drillModule=PM1`);
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}><Routed /></PlatformProvider></I18nProvider>);
  const start = await screen.findByRole('slider', { name: '구간 시작' }, { timeout: 5000 });
  const whole = await answers();
  const push = vi.spyOn(window.history, 'pushState');
  for (const key of keys) fireEvent.keyDown(start, { key });
  expect(label()).toBe(shown);
  expect(trendRange()).toBeNull();
  expect(push).not.toHaveBeenCalled();
  fireEvent.keyUp(start, { key: keys[0] });
  const ranged = await answers();
  expect(ranged).not.toEqual(whole);

  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  await waitFor(() => expect(screen.queryByTestId('default-trend')).toBeNull());
  act(() => window.history.back());
  await screen.findByRole('slider', { name: '구간 시작' }, { timeout: 5000 });
  await waitFor(() => expect(label()).toBe(shown));
  expect(await answers()).toEqual(ranged);
  expect(trendRange()).toBe(range);
  // One entry for the range and one for leaving.
  expect(push).toHaveBeenCalledTimes(2);

  act(() => window.history.back());
  await waitFor(() => expect(trendRange()).toBeNull());
  expect(await answers()).toEqual(whole);
}, 20_000);
