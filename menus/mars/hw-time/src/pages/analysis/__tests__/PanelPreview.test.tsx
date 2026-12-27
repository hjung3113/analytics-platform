// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ApiResponse, MenuQuery } from '@ap/contracts';
import { testSession } from '@ap/kernel/testing';
import { answer, openPanelPicker, renderOverview, requests, settle } from '../test-support';

afterEach(cleanup);

it('previews the raw table without clamping the workspace address or adding a panel', async () => {
  await renderOverview('&page=7', query => query.endpoint === 'hwTime.tableRows'
    ? { ...answer(query), data: { rows: [], total: 1 } } : answer(query));
  const before = window.location.href;
  const workspace = screen.getByTestId('workspace');
  const layout = workspace.dataset.config;
  const dialog = within(await openPanelPicker());
  const start = requests.length;
  fireEvent.change(dialog.getByPlaceholderText('패널 검색'), { target: { value: '원본 표' } });
  await waitFor(() => expect(requests.slice(start).some(query => query.endpoint === 'hwTime.tableRows')).toBe(true));
  await waitFor(() => expect(dialog.getByRole('complementary').querySelector('[data-table-size]')).not.toBeNull());
  await settle();
  expect(workspace.dataset.config).toBe(layout);
  expect(window.location.href).toBe(before);
  expect(dialog.getByRole('option', { name: '원본 표' }).hasAttribute('aria-disabled')).toBe(false);
});

it.each(['sort=unknown:asc', 'page=invalid'])('shows the first table warning for %s without requesting rows', async address => {
  await renderOverview(`&${address}`);
  const dialog = within(await openPanelPicker());
  const start = requests.length;
  fireEvent.change(dialog.getByPlaceholderText('패널 검색'), { target: { value: '원본 표' } });
  await waitFor(() => expect(dialog.getByRole('complementary').textContent).toContain('정렬·페이지 값이 올바르지 않습니다'));
  expect(requests.slice(start).filter(query => query.endpoint === 'hwTime.tableRows')).toEqual([]);
});

it('starts on page one with the first table’s validated sort', async () => {
  await renderOverview('&page=7&sort=equipmentId:asc');
  const dialog = within(await openPanelPicker());
  const start = requests.length;
  fireEvent.change(dialog.getByPlaceholderText('패널 검색'), { target: { value: '원본 표' } });
  await waitFor(() => expect(requests.slice(start).find(query => query.endpoint === 'hwTime.tableRows')?.params)
    .toMatchObject({ page: 0, sorting: [{ id: 'equipmentId', desc: false }] }));
});

it('names the Modules turned off by hand in a preview, without a recovery button', async () => {
  await renderOverview('&moduleType=PM&module=~none', answer, { waitForData: false });
  const dialog = within(await openPanelPicker(await screen.findByRole('button', { name: '패널 추가' })));
  fireEvent.change(dialog.getByPlaceholderText('패널 검색'), { target: { value: '판정 비율 도넛' } });
  const preview = within(dialog.getByRole('complementary'));
  expect(await preview.findByText('계층에서 체크 해제함: PM1 · PM2')).toBeTruthy();
  // The preview is hidden from assistive technology, so a role query would never find a button here.
  expect(preview.queryByText(/^(다시 표시|모두 보이기)$/)).toBeNull();
});

it('isolates a same-key heatmap answer and refusal from a mounted daily line', async () => {
  let phase: 'line' | 'preview' | 'refusal' = 'line';
  const keyReads: MenuQuery[] = [];
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1', query => {
    if (query.endpoint !== 'hwTime.equipmentDays') return answer(query);
    keyReads.push(query);
    const base = answer(query);
    if (phase === 'refusal') return { ...base, outcome: 'forbidden', data: null };
    return { ...base, data: { rows: [
      { equipmentId: 'PHOTO0103', date: '2026-09-19', judgement: { value: phase === 'line' ? 4 : 37, lower: null, upper: null, status: 'normal' } },
    ] } };
  });
  const builder = within(await openPanelPicker());
  fireEvent.click(builder.getByRole('button', { name: '종류로 만들기' }));
  fireEvent.click(builder.getByRole('radio', { name: '선' }));
  fireEvent.click(builder.getByRole('radio', { name: 'Motion 평균 동작시간' }));
  fireEvent.click(builder.getByRole('radio', { name: '설비' }));
  fireEvent.click(builder.getByRole('button', { name: '더하기' }));
  const line = await screen.findByTestId('made:hw-time:chart-1:motionSeconds:equipment');
  const panel = line.closest('[aria-busy]');
  const lineBefore = panel?.textContent;
  expect(line.textContent).toContain('"points":[["2026-09-19T00:00:00",4]]');
  expect(lineBefore).toBeTruthy();
  expect(panel?.getAttribute('aria-busy')).toBe('false');

  phase = 'preview';
  const dialog = within(await openPanelPicker());
  const search = dialog.getByPlaceholderText('패널 검색');
  const aside = within(dialog.getByRole('complementary'));
  const showHeatmap = () => fireEvent.change(search, { target: { value: '설비 × 날짜 히트맵' } });
  showHeatmap();
  await waitFor(() => expect(aside.getByTestId('hw-equipment-days').textContent).toContain('"value":37'));
  expect(keyReads.at(-1)).toEqual(keyReads[0]);
  expect.soft(panel?.textContent).toBe(lineBefore);

  phase = 'refusal';
  fireEvent.change(search, { target: { value: '원본 표' } });
  await waitFor(() => expect(aside.queryByTestId('hw-equipment-days')).toBeNull());
  showHeatmap();
  await waitFor(() => expect(aside.getByText('이 Scope에 접근 권한이 없습니다')).toBeTruthy());
  expect(aside.queryByTestId('hw-equipment-days')).toBeNull();
  expect.soft(panel?.textContent).toBe(lineBefore);
  expect(screen.getByTestId('made:hw-time:chart-1:motionSeconds:equipment')).toBe(line);
  expect(keyReads).toHaveLength(3);
});


it('hides the earlier session’s preview rows and cancels its pending reads', async () => {
  const permissions = ['analytics:view', 'platform:view'] as const;
  let session = testSession(permissions);
  const listeners = new Set<() => void>();
  const sessionAdapter = {
    session: () => session,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const pendingReads: { signal: AbortSignal | undefined; finish: (response: ApiResponse<unknown>) => void }[] = [];
  const fixture = {
    ...answer({ endpoint: 'hwTime.equipmentDays', context: {}, params: {} }),
    data: { rows: [{ equipmentId: 'PHOTO0103', date: '2026-09-19', judgement: { value: 4, lower: null, upper: null, status: 'normal' } }] },
  };
  let opened = 0;
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1', (query, signal) => {
    if (query.endpoint !== 'hwTime.equipmentDays') return answer(query);
    if (++opened === 2) return new Promise(resolve => { pendingReads.push({ signal, finish: resolve }); });
    return fixture;
  }, { sessionAdapter });
  const dialog = within(await openPanelPicker());
  const showHeatmap = () => fireEvent.change(dialog.getByPlaceholderText('패널 검색'), { target: { value: '설비 × 날짜 히트맵' } });
  showHeatmap();
  expect((await dialog.findByTestId('hw-equipment-days')).textContent).toContain('PHOTO0103');
  const selectTable = () => fireEvent.change(dialog.getByPlaceholderText('패널 검색'), { target: { value: '원본 표' } });
  selectTable();
  showHeatmap();
  await waitFor(() => expect(pendingReads).toHaveLength(1));
  selectTable();
  expect(pendingReads[0]?.signal?.aborted).toBe(true);
  await act(() => pendingReads[0]?.finish(fixture));
  expect(dialog.queryByTestId('hw-equipment-days')).toBeNull();
  showHeatmap();
  await dialog.findByTestId('hw-equipment-days');

  await act(async () => {
    session = testSession(permissions, { user: { id: 'u2' } });
    for (const notify of listeners) notify();
  });
  expect(screen.queryByTestId('hw-equipment-days')).toBeNull();
});
