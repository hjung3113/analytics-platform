// @vitest-environment jsdom
import { Suspense } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ENDPOINTS } from '../mock-assembly';

await vi.hoisted(async () => { (await import('../../__tests__/dev/test-support')).shareWorkspaceMock(); });

vi.mock('@ap/components', async original => {
  const components = await original<typeof import('@ap/components')>();
  return { ...components, PanelWorkspace: ({ panels }: import('@ap/components').PanelWorkspaceProps) =>
    <>{panels.map(panel => <div key={panel.id} data-testid={panel.id}>{panel.render()}</div>)}</> };
});

const previousRole = getRole();
afterEach(() => { cleanup(); setRole(previousRole); window.history.replaceState(null, '', '/'); });

function renderDayLink(checked: string) {
  setRole('engineer');
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
  const query = vi.spyOn(adapter, 'menuQuery');
  window.history.replaceState(null, '', `/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&moduleType=PM&drillMotion=Pump&motionBasis=day&module=${checked}&pins=equipmentDays`);
  const Screen = registry.matchRoute('/mars/hw-time')!.menu.component!;
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}><Suspense fallback={null}><Screen params={{}} /></Suspense></PlatformProvider></I18nProvider>);
  return (endpoint = 'hwTime.equipmentDays') => query.mock.calls.some(([request]) => request.endpoint === endpoint);
}

// #3347: a partial Module selection keeps the day drill; the hierarchy-aware panel shows it unavailable and reads nothing.
it('keeps the day drill with a partial Module selection and withholds the day read', async () => {
  const readDays = renderDayLink('PM1');
  expect(await screen.findByText('PM2 · PM3 · PM4이 표시 조건에서 빠져 있음')).toBeTruthy();
  const params = new URLSearchParams(window.location.search);
  expect([params.get('drillMotion'), params.get('motionBasis')]).toEqual(['Pump', 'day']);
  expect(readDays()).toBe(false);
});

it('recovers the day drill and closes its added panel read with no Module checked', async () => {
  const readDays = renderDayLink('~none');
  expect(await screen.findByText('나누기 기준을 사용할 수 없어 이전 단계로 이동했습니다.')).toBeTruthy();
  expect(new URLSearchParams(window.location.search).has('drillMotion')).toBe(false);
  expect(within(screen.getByTestId('equipmentDays')).getByRole('status')).toBeTruthy();
  await waitFor(() => expect(readDays('hwTime.matrix')).toBe(true));
  expect(readDays()).toBe(false);
});
