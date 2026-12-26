import { ApiError } from '../../../lib/api/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ManagedSystemScopeControl } from '../ManagedSystemScopeControl';

const fetchSystems = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api/registry-reads', () => ({ fetchManagedSystems: fetchSystems }));
vi.mock('../../../lib/api/me', () => ({ useMeBridge: () => ({ data: undefined }) }));

it('shows a catalog failure and retries instead of presenting an empty scope', async () => {
  fetchSystems.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: [], total: 0 });
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><ManagedSystemScopeControl onChange={vi.fn()} /></QueryClientProvider>);
  expect(screen.queryByTestId('scope-selector')).not.toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('시스템을 불러오지 못했습니다.');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(await screen.findByTestId('scope-selector')).toBeInTheDocument();
});

it.each([false, true])('retains retry focus pending and hands it to the selector unless moved elsewhere (%s)', async (moveFocus) => {
  fetchSystems.mockReset();
  let resolve!: (value: { items: []; total: number }) => void;
  fetchSystems.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><ManagedSystemScopeControl onChange={vi.fn()} /><button type="button">Elsewhere</button></QueryClientProvider>);
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  retry.focus();
  fireEvent.click(retry);
  expect(retry.isConnected).toBe(true);
  expect(document.activeElement).toBe(retry);
  expect(retry).toHaveAttribute('aria-disabled', 'true');
  expect(retry.className).not.toContain('aria-disabled:pointer-events-none');
  const callsWhileBusy = fetchSystems.mock.calls.length;
  fireEvent.click(retry);
  expect(fetchSystems).toHaveBeenCalledTimes(callsWhileBusy);
  if (moveFocus) screen.getByRole('button', { name: 'Elsewhere' }).focus();
  await act(async () => resolve({ items: [], total: 0 }));
  const selector = await screen.findByTestId('scope-selector');
  expect(document.activeElement).toBe(moveFocus ? screen.getByRole('button', { name: 'Elsewhere' }) : selector);
});

it('shows the rate-limit wait when the catalog read returns 429', async () => {
  fetchSystems.mockRejectedValueOnce(new ApiError(429, {
    code: 'rate_limited.actor', message: 'slow down', detail: { retry_after_seconds: 7 },
  }));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><ManagedSystemScopeControl onChange={vi.fn()} /></QueryClientProvider>);
  expect(await screen.findByRole('alert')).toHaveTextContent('요청이 너무 많습니다. 7초 후 다시 시도해 주세요.');
});
