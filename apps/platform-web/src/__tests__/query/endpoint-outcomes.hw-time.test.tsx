import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { registry } from '../../menus';
import { addresses, equipmentId, HW_TIME_LAYOUT_PANELS, mount, surveyMenus } from './test-support';

surveyMenus({
  takes: family => family === 'hw-time',
  minCovered: 10,
  interactiveAddresses: (_menu, base) => {
    const drilled = base.find(({ search }) => search.has('drillModule') && search.has('drillMotion') && !search.has('pins'));
    expect(drilled).toBeDefined();
    return [{
      ...drilled!,
      setup: async () => {
        await userEvent.click(screen.getByRole('button', { name: '회차 원본 보기' }));
        await screen.findByRole('region', { name: '회차 원본' });
      },
    }];
  },
});

it('draws the panels without a pin at the drilled address, so the survey reads them there', async () => {
  const menu = registry.menuById('hw-time');
  const drilled = addresses(menu).find(({ search }) => search.has('drillModule') && search.has('drillMotion') && !search.has('pins'));
  const replies = await mount(menu, drilled!);
  const visible = [...document.querySelectorAll<HTMLElement>('[data-dock-visible="true"]')].map(panel => panel.dataset.dockPanel);
  expect(visible).toEqual(expect.arrayContaining([...HW_TIME_LAYOUT_PANELS]));
  for (const id of HW_TIME_LAYOUT_PANELS) {
    const { endpoints } = menu.panels!.find(panel => panel.id === id)!;
    for (const endpoint of endpoints) expect([...(replies.get(endpoint.id) ?? [])], id).toContain('ok');
  }
});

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
