import { screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { registry } from '../../menus';
import { addresses, equipmentId, mount, surveyMenus } from './test-support';

surveyMenus({ takes: family => family === 'hw-time', minCovered: 10 });

it('renders the HW Time mock PM fixture’s unjudgeable marker in the source table row', async () => {
  // The SDK table virtualizes its rows. JSDOM gives every element a zero-sized layout by default.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'row' ? 32 : 420;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(960);
  const menu = registry.menuById('hw-time');
  const pin = addresses(menu).find(({ search }) => search.get('pins') === 'table' && !search.has('drillModule'));
  expect(pin).toBeDefined();
  const replies = await mount(menu, pin!);
  await waitFor(() => {
    expect([...(replies.get('hwTime.tableRows') ?? [])]).toContain('ok');
    // Dockview keeps its mounted panel overlay hidden without browser layout.
    const row = screen.getAllByRole('row', { hidden: true }).find(candidate => within(candidate).queryByText(equipmentId) !== null);
    expect(row).toBeDefined();
    expect(within(row!).getByText('Recipe 미구분 — 판정 불가', { exact: true })).toBeInTheDocument();
  });
});
