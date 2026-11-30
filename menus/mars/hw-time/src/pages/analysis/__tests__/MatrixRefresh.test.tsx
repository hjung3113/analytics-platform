// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useMenuQuery } from '@ap/kernel';
import { afterEach, expect, it } from 'vitest';
import { hwTimeOverview } from '../../../endpoints';
import { answer, renderOverview } from '../test-support';

afterEach(cleanup);

function RefreshMatrices() {
  const pm = useMenuQuery(hwTimeOverview.matrix, { moduleType: 'PM' });
  const tr = useMenuQuery(hwTimeOverview.matrix, { moduleType: 'TR' });
  return <button onClick={() => { pm.refetch(); tr.refetch(); }}>Refresh matrices</button>;
}

it('keeps the overview busy while PM refreshes after TR fails', async () => {
  let finishPmRefresh!: () => void;
  const pmRefresh = new Promise<void>(resolve => { finishPmRefresh = resolve; });
  let refreshing = false;
  let trFailed = false;
  await renderOverview('', async request => {
    const result = answer(request);
    if (!refreshing || request.endpoint !== hwTimeOverview.matrix.id) return result;
    const { moduleType } = request.params as { moduleType: string };
    if (moduleType === 'PM') await pmRefresh;
    if (moduleType === 'TR' && !trFailed) {
      trFailed = true;
      return { ...result, outcome: 'error', data: null, recovery: { retryable: true } };
    }
    return result;
  }, { children: <RefreshMatrices /> });

  const current = within(screen.getByRole('region', { name: 'panel current' }));
  const refreshBand = () => current.queryByRole('status', { name: '같은 조건으로 갱신 중' });
  refreshing = true;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh matrices' }));
  const error = await current.findByRole('alert');
  expect(error.textContent).toContain('데이터를 불러오지 못했습니다');
  expect.soft(error.closest('[aria-busy="true"]')).toBeTruthy();
  expect.soft(refreshBand()).toBeTruthy();

  fireEvent.click(within(error).getByRole('button', { name: '다시 시도' }));
  await current.findByTestId('hw-current');
  expect(refreshBand()).toBeTruthy();
  finishPmRefresh();
  await waitFor(() => expect(refreshBand()).toBeNull());
});
