import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { eachTabsApp, main, settle, start, stubLayout } from './test-support';

/** The code of «이 조건을 모든 칸에 적용» comes with the opening of the menu, not with the pick (#4523). */
const code = vi.hoisted(() => ({ asked: 0, answers: [] as ((ok: boolean) => void)[] }));
vi.mock('@ap/kernel/host', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/kernel/host')>();
  const createScreenModule: typeof actual.createScreenModule = load => actual.createScreenModule(!load.toString().includes('tabConditions') ? load : async () => {
    code.asked += 1;
    const ok = await new Promise<boolean>(answer => { code.answers.push(answer); });
    if (!ok) throw new TypeError('Failed to fetch dynamically imported module: /assets/tab-conditions.js');
    return load();
  });
  return { ...actual, createScreenModule };
});

eachTabsApp();
beforeEach(stubLayout);

const more = () => within(screen.getByRole('main')).getByRole('button', { name: '더보기' });
const item = () => screen.getByRole('button', { name: '이 조건을 모든 칸에 적용' });
const menu = () => screen.queryByRole('group', { name: '기타 페이지 동작' });
const from = () => new URLSearchParams(main.sides[0].screen.query).get('from');
const answer = async (ok: boolean) => { await act(async () => { code.answers.shift()!(ok); }); await settle(); };

it('is off while its code is on the way or did not come, asks again with the next opening, and turns on in the open menu', async () => {
  await start('/mars/a?v=1&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00');
  await act(async () => { main.setSide({ menuId: 'b', params: {}, query: '?v=1&from=2026-08-01T00:00:00&to=2026-08-02T00:00:00' }); });
  await waitFor(() => { expect(more()).toBeTruthy(); });
  await settle();
  expect(code.asked).toBe(0);

  act(() => { fireEvent.click(more()); });
  await settle();
  expect([code.asked, item().getAttribute('aria-disabled')]).toEqual([1, 'true']);
  expect(item()).toHaveAccessibleDescription('확인하는 중');
  fireEvent.click(item());
  expect([from(), menu() !== null]).toEqual(['2026-08-01T00:00:00', true]);

  await answer(false);
  expect(item()).toHaveAccessibleDescription('이 기능을 불러오지 못했습니다. 메뉴를 다시 열어 주세요.');
  expect([item().getAttribute('aria-disabled'), code.asked, document.querySelector('[data-toast-item]')]).toEqual(['true', 1, null]);
  fireEvent.keyDown(menu()!, { key: 'Escape' });
  await waitFor(() => { expect(menu()).toBeNull(); });

  act(() => { fireEvent.click(more()); });
  await settle();
  expect(code.asked).toBe(2);
  expect(item()).toHaveAccessibleDescription('확인하는 중');
  const row = item();
  await answer(true);
  await waitFor(() => { expect(row).not.toHaveAttribute('aria-disabled'); });
  expect(row.isConnected).toBe(true);
  // Nothing that was pressed before is done now.
  expect(from()).toBe('2026-08-01T00:00:00');
  fireEvent.click(row);
  expect(from()).toBe('2026-09-01T00:00:00');
});
