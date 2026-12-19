// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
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
