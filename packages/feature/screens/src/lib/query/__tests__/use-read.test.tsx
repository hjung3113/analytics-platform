import {
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ReadContent, ReadContentRegion } from '../ReadContent';
import { ApiError } from '../../api/types';
import { UnauthenticatedError } from '../../api/unauthenticated';
import { retireRefusedAnswers } from '../refused-read';
import { hasFetchedAnswer, setTaskBoardProjection } from '../read-retention';
import {
  useCheckInfiniteQuery,
  useCheckQuery,
} from '../use-read';

function apiErr(status: number, message: string): ApiError {
  return new ApiError(status, { code: 'internal.unexpected', message });
}

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  retireRefusedAnswers(client);
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe('ReadContent and read hooks (#5016)', () => {
  it('shows placeholder data without confirming it for writes', () => {
    const { wrapper } = createWrapper();
    function Reader() {
      const read = useCheckQuery({
        queryKey: ['placeholder'],
        queryFn: () => Promise.resolve('Confirmed answer'),
        enabled: false,
        placeholderData: 'Placeholder answer',
      });
      return <ReadContent read={read}>{({ shown, confirmed }) =>
        <button type="button" disabled={confirmed === undefined}>{shown}</button>
      }</ReadContent>;
    }
    render(<Reader />, { wrapper });
    expect(screen.getByRole('button', { name: 'Placeholder answer' })).toBeDisabled();
  });

  it('exposes shared answers through the narrower read result', async () => {
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useCheckQuery({
      queryKey: ['result-shape'], queryFn: () => Promise.resolve('Answer'),
    }), { wrapper });
    await waitFor(() => expect(result.current.confirmed).toBe('Answer'));
    expect(result.current.shown).toBe('Answer');
    for (const key of ['data', 'status', 'isError', 'isSuccess']) expect(result.current).not.toHaveProperty(key);
  });

  it('draws a manual answer but requires a fetch to confirm it', async () => {
    const { wrapper, client } = createWrapper();
    const queryKey = ['manual-answer'];
    client.setQueryData(queryKey, 'Receipt');
    const { result } = renderHook(() => useCheckQuery({
      queryKey,
      queryFn: () => Promise.resolve('Server answer'),
      enabled: false,
    }), { wrapper });
    expect(result.current.shown).toBe('Receipt');
    expect(result.current.confirmed).toBeUndefined();

    await act(() => result.current.refetch());
    await waitFor(() => expect(result.current.confirmed).toBe('Server answer'));
    act(() => { client.setQueryData(queryKey, 'Another receipt'); });
    await waitFor(() => expect(result.current.shown).toBe('Another receipt'));
    expect(result.current.confirmed).toBeUndefined();
  });

  it.each(['confirmed', 'manual', 'failed'] as const)(
    'keeps a %s query at its previous confirmation after a Task Board projection',
    async (previous) => {
      const { client } = createWrapper();
      const queryKey = ['task-board-projection'];
      const options = {
        queryKey,
        queryFn: () => Promise.resolve('Server answer'),
      };
      await client.fetchQuery(options);
      if (previous === 'manual') client.setQueryData(queryKey, 'Manual answer');
      const outage = apiErr(503, 'Unavailable');
      if (previous === 'failed') {
        await expect(client.fetchQuery({
          ...options, queryFn: () => Promise.reject(outage),
        })).rejects.toBe(outage);
      }

      const hash = client.defaultQueryOptions(options).queryHash;
      setTaskBoardProjection<string>(client, queryKey, () => 'Projected position');
      expect(client.getQueryData(queryKey)).toBe('Projected position');
      expect(hasFetchedAnswer(client, hash)).toBe(previous === 'confirmed');
      expect(client.getQueryState(queryKey)?.error).toBe(previous === 'failed' ? outage : null);

      client.setQueryData(queryKey, 'Ordinary manual write');
      expect(hasFetchedAnswer(client, hash)).toBe(false);
    },
  );

  it('keeps content on a failed reread, closes actions, and retries via one notice', async () => {
    const { client, wrapper } = createWrapper();
    const key = ['content', 'basic'];
    const fn = vi.fn<() => Promise<{ title: string }>>()
      .mockResolvedValueOnce({ title: 'Initial' })
      .mockRejectedValueOnce(apiErr(503, 'Service Unavailable'))
      .mockResolvedValueOnce({ title: 'Recovered' });

    function Reader() {
      const read = useCheckQuery({ queryKey: key, queryFn: fn });
      const detailRef = React.useRef<HTMLDivElement>(null);
      return (
        <ReadContentRegion reads={[read]} detailRef={detailRef}>
          <ReadContent read={read} failed={<p>Read failed</p>}>
            {({ shown, confirmed }) => <button type="button" disabled={!confirmed}>{shown.title}</button>}
          </ReadContent>
        </ReadContentRegion>
      );
    }

    render(<Reader />, { wrapper });
    expect(await screen.findByRole('button', { name: 'Initial' })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => { await client.invalidateQueries({ queryKey: key }); });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Initial' })).toBeDisabled();
    expect(client.getQueryState(key)).toMatchObject({
      status: 'error',
      error: expect.any(ApiError),
      data: { title: 'Initial' },
    });

    act(() => { screen.getByRole('button', { name: '다시 시도' }).click(); });
    expect(await screen.findByRole('button', { name: 'Recovered' })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps content on 401 and closes content on 409 refusal; a later 503 stays closed', async () => {
    const { client, wrapper } = createWrapper();
    const key = ['content', 'refusal-then-outage'];
    const fn = vi.fn<() => Promise<string>>()
      .mockResolvedValueOnce('Kept answer')
      .mockRejectedValueOnce(new UnauthenticatedError())
      .mockRejectedValueOnce(apiErr(409, 'Conflict'))
      .mockRejectedValueOnce(apiErr(503, 'Outage after refusal'));

    function Reader() {
      const read = useCheckQuery({ queryKey: key, queryFn: fn });
      return (
        <ReadContent read={read} failed={<p>Read failed</p>}>
          {({ shown, confirmed }) => <button type="button" disabled={!confirmed}>{shown}</button>}
        </ReadContent>
      );
    }

    render(<Reader />, { wrapper });
    expect(await screen.findByRole('button', { name: 'Kept answer' })).toBeEnabled();
    await act(async () => { await client.invalidateQueries({ queryKey: key }); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Kept answer' })).toBeDisabled());
    await act(async () => { await client.invalidateQueries({ queryKey: key }); });
    expect(await screen.findByText('Read failed')).toBeInTheDocument();
    expect(screen.queryByText('Kept answer')).not.toBeInTheDocument();
    expect(client.getQueryData(key)).toBeUndefined();
    await act(async () => { await client.invalidateQueries({ queryKey: key }); });
    expect(screen.getByText('Read failed')).toBeInTheDocument();
    expect(client.getQueryState(key)).toMatchObject({ status: 'error', error: { status: 503 } });
    expect(client.getQueryData(key)).toBeUndefined();
  });

  it('reports error on first-read 503 and returns the failure from refetch()', async () => {
    const { wrapper } = createWrapper();
    const fn = vi.fn<() => Promise<string>>().mockRejectedValue(apiErr(503, 'Down'));
    const { result } = renderHook(
      () => useCheckQuery({ queryKey: ['content', 'first-fail'], queryFn: fn }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.shown).toBeUndefined();
    expect(result.current.confirmed).toBeUndefined();
    expect(result.current.error).toBeInstanceOf(ApiError);
    await act(async () => {
      const refetched = await result.current.refetch();
      expect(refetched.error).toBeInstanceOf(ApiError);
    });
  });

  it('adds no extra render on a successful background refresh', async () => {
    const { client, wrapper } = createWrapper();
    let resolveRefetch!: (value: string) => void;
    const fn = vi.fn<() => Promise<string>>()
      .mockResolvedValueOnce('same')
      .mockImplementationOnce(() => new Promise<string>((resolve) => { resolveRefetch = resolve; }));
    let renders = 0;

    function Reader() {
      const read = useCheckQuery({ queryKey: ['content', 'tracked'], queryFn: fn });
      return (
        <ReadContent read={read} failed="error">
          {({ shown }) => { renders += 1; return <div>{shown}</div>; }}
        </ReadContent>
      );
    }

    render(<Reader />, { wrapper });
    expect(await screen.findByText('same')).toBeInTheDocument();
    const settledRenders = renders;
    act(() => { void client.invalidateQueries({ queryKey: ['content', 'tracked'] }); });
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
    expect(renders).toBe(settledRenders);
    act(() => { resolveRefetch('same'); });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(renders).toBe(settledRenders);
  });

  it('draws loaded pages through directional failures and shows a notice only for a whole reread', async () => {
    const { client, wrapper } = createWrapper();
    const key = ['content', 'infinite-both-dirs'];
    const fn = vi.fn<({ pageParam }: { pageParam: number }) => Promise<{ items: string[]; next?: number; prev?: number }>>()
      .mockResolvedValueOnce({ items: ['Kept page'], next: 3, prev: 1 })
      .mockRejectedValueOnce(apiErr(422, 'Next page rejected'))
      .mockRejectedValueOnce(apiErr(503, 'Previous page failed'))
      .mockRejectedValueOnce(apiErr(503, 'Whole reread failed'));

    function Reader() {
      const read = useCheckInfiniteQuery({
        queryKey: key,
        initialPageParam: 2,
        getNextPageParam: (last) => last.next,
        getPreviousPageParam: (first) => first.prev,
        queryFn: fn,
      });
      const detailRef = React.useRef<HTMLDivElement>(null);
      return (
        <ReadContentRegion reads={[read]} detailRef={detailRef}>
          <ReadContent read={read} failed="Read failed">
            {({ shown, confirmed }) => <button type="button" disabled={!confirmed}>{shown.pages[0]?.items[0]}</button>}
          </ReadContent>
          <button type="button" onClick={() => void read.fetchNextPage()}>Next</button>
          <button type="button" onClick={() => void read.fetchPreviousPage()}>Previous</button>
          {read.isFetchNextPageError && <p>Next page failed</p>}
          {read.isFetchPreviousPageError && <p>Previous page failed</p>}
        </ReadContentRegion>
      );
    }

    render(<Reader />, { wrapper });
    expect(await screen.findByRole('button', { name: 'Kept page' })).toBeEnabled();
    for (const direction of ['Next', 'Previous']) {
      act(() => { screen.getByRole('button', { name: direction }).click(); });
      expect(await screen.findByText(`${direction} page failed`)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Kept page' })).toBeDisabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    }

    await act(async () => { await client.invalidateQueries({ queryKey: key }); });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Kept page' })).toBeDisabled();
  });
});
