// @vitest-environment jsdom
import { Suspense } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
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
  return stubCompactTableGeometry(1200);
});
afterEach(() => {
  cleanup();
  setRole(previousRole);
  window.history.replaceState(null, '', '/');
});

it('shows a numeric AL value across PHOTO, ETCH and CVD and drills to AL1 rows', async () => {
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
  window.history.replaceState(null, '', '/mars/hw-time?view=overview&v=1&scopeId=MEM&roomNames=PHOTO&roomNames=ETCH&roomNames=CVD&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
  const Screen = registry.matchRoute('/mars/hw-time')!.menu.component!;
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}><Suspense fallback={null}><Screen params={{}} /></Suspense></PlatformProvider></I18nProvider>);

  const current = within(await screen.findByTestId('current'));
  fireEvent.click(await current.findByRole('button', { name: '표로 보기' }));
  const table = within(await current.findByRole('table'));
  const al = table.getByRole<HTMLTableCellElement>('columnheader', { name: /^AL/ });
  const row = within(table.getByRole('row', { name: /CVD0150/ }));
  expect.soft(row.getAllByRole('cell')[al.cellIndex]?.textContent).toMatch(/^\d+\.\d{2}$/);

  const tree = within(screen.getByRole('tree', { name: '계층' }));
  fireEvent.click(tree.getByText('AL', { exact: true }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('moduleType')).toBe('AL'));
  const drill = within(await screen.findByRole('region', { name: 'AL · 설비–Module별 Motion' }));
  if (!drill.queryByRole('table')) fireEvent.click(await drill.findByRole('button', { name: '표로 보기' }));
  const drillTable = within(await drill.findByRole('table'));
  const measure = drillTable.getByRole<HTMLTableCellElement>('columnheader', { name: /^Equalize/ });
  const drillRow = within(drillTable.getByRole('row', { name: /CVD0150.*AL1/ }));
  expect(drillRow.getAllByRole('cell')[measure.cellIndex]?.textContent).toMatch(/^\d+\.\d{2}$/);
});
