import { Suspense, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChunkLoadBoundary, lazyChunk, useLazyChunk } from '../lazyChunk';

afterEach(cleanup);

function Probe({ chunk }: { chunk: ReturnType<typeof lazyChunk<{ label: string }>> }) {
  const { Component, failed, attempt, onError, retry } = useLazyChunk(chunk);
  if (failed) return <button onClick={retry}>retry</button>;
  return <ChunkLoadBoundary key={attempt} onError={onError}><Suspense fallback="loading"><Component label="loaded" /></Suspense></ChunkLoadBoundary>;
}

describe('useLazyChunk', () => {
  it('shows the failed state, then loads the component after a retry', async () => {
    let fail = true;
    const chunk = lazyChunk<{ label: string }>(() => (fail ? Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/chunk.js')) : Promise.resolve({ default: ({ label }) => <p>{label}</p> })));
    render(<Probe chunk={chunk} />);
    const button = await screen.findByRole('button', { name: 'retry' });
    fail = false;
    fireEvent.click(button);
    expect(await screen.findByText('loaded')).toBeTruthy();
  });

  it('draws a preloaded chunk in the first commit and downloads it once', async () => {
    const load = vi.fn(async () => ({ default: ({ label }: { label: string }) => <p>{label}</p> }));
    const chunk = lazyChunk(load);
    await chunk.preload();
    render(<Probe chunk={chunk} />);
    expect(screen.getByText('loaded')).toBeTruthy();
    expect(load).toHaveBeenCalledOnce();
  });

  it('reports a failed preload to its caller, and the mount that needs the chunk downloads it again', async () => {
    const load = vi.fn<() => Promise<{ default: (props: { label: string }) => ReactNode }>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module: /assets/chunk.js'))
      .mockResolvedValue({ default: ({ label }) => <p>{label}</p> });
    const chunk = lazyChunk(load);
    await expect(chunk.preload()).rejects.toThrow('chunk.js');
    render(<Probe chunk={chunk} />);
    expect(await screen.findByText('loaded')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a mount that joined an early download reports a failure of its own, not the early one', async () => {
    const fail: ((error: Error) => void)[] = [];
    const load = vi.fn(() => new Promise<never>((_, reject) => { fail.push(reject); }));
    const chunk = lazyChunk<{ label: string }>(load);
    const early = chunk.preload();
    render(<Probe chunk={chunk} />);
    expect(load).toHaveBeenCalledOnce();
    fail[0]!(new TypeError('Failed to fetch dynamically imported module: /assets/chunk.js?early'));
    await expect(early).rejects.toThrow('early');
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'retry' })).toBeNull();
    fail[1]!(new TypeError('Failed to fetch dynamically imported module: /assets/chunk.js'));
    expect(await screen.findByRole('button', { name: 'retry' })).toBeTruthy();
  });
});
