import { QueryClient, QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { HOME_INBOX_COPY } from '../../../lib/copy/home';
import { ListLoadMore } from '../ListLoadMore';

// #5131: «더 불러오기» never moves focus, and it does not leave the page while it holds focus. Busy is `aria-disabled`,
// so the button keeps keyboard focus while it loads and a press does nothing. When the last page arrives while it has
// focus, it stays `aria-disabled` under the same name until focus leaves it; without focus it leaves at once.

type Props = { hasMore: boolean; loadingMore: boolean; onLoadMore: () => void; failed?: boolean };

function list(rows: string[], props: Props) {
  return (
    <div>
      {rows.map((id) => <div key={id} role="row" data-list-row="" tabIndex={0}>{id}</div>)}
      <ListLoadMore failed={false} {...props} />
    </div>
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('ListLoadMore focus continuity (#5131)', () => {
  it('stays focusable while loading and keeps focus on the button through a load that leaves another page', () => {
    const onLoadMore = vi.fn();
    const view = render(list(['a'], { hasMore: true, loadingMore: false, onLoadMore }));
    const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    button.focus();
    fireEvent.click(button);

    view.rerender(list(['a'], { hasMore: true, loadingMore: true, onLoadMore }));
    const busy = screen.getByRole('button', { name: HOME_INBOX_COPY.loadingMore });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    expect(document.activeElement === busy).toBe(true);
    fireEvent.click(busy);
    expect(onLoadMore).toHaveBeenCalledOnce();

    view.rerender(list(['a', 'b'], { hasMore: true, loadingMore: false, onLoadMore }));
    expect(document.activeElement === screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore })).toBe(true);
  });

  it('keeps the focused button after the last page, unavailable under the same name, until focus leaves it, and then keeps its place', () => {
    const onLoadMore = vi.fn();
    const tree = (props: Props) => (
      <>
        <button type="button">outside</button>
        {list(['a'], props)}
      </>
    );
    const view = render(tree({ hasMore: true, loadingMore: false, onLoadMore }));
    const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    button.focus();
    fireEvent.click(button);

    view.rerender(tree({ hasMore: false, loadingMore: false, onLoadMore }));

    const done = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    expect(done === button).toBe(true);
    expect(done).toHaveAttribute('aria-disabled', 'true');
    expect(done).not.toBeDisabled();
    expect(document.activeElement === done).toBe(true);
    // Enter on an `aria-disabled` button still fires click: the press does nothing.
    fireEvent.click(done);
    expect(onLoadMore).toHaveBeenCalledOnce();

    // Tabbing away: the next control takes focus, and the control leaves with it.
    const next = screen.getByRole('button', { name: 'outside' });
    const footer = button.parentElement;
    const before = footer?.previousElementSibling ?? null;
    act(() => { next.focus(); });
    expect(button.isConnected).toBe(false);
    // Its place stays, empty: a press takes focus at pointer down, so nothing may move then.
    expect(before?.nextElementSibling).toHaveAttribute('aria-hidden', 'true');
    expect(before?.nextElementSibling?.textContent).toBe('');
    // The place is given back when there is a page to ask for again, and does not come back by itself.
    view.rerender(tree({ hasMore: true, loadingMore: false, onLoadMore }));
    expect(screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore })).toBeEnabled();
    view.rerender(tree({ hasMore: false, loadingMore: false, onLoadMore }));
    expect(before?.nextElementSibling ?? null).toBeNull();
    expect(document.activeElement === next).toBe(true);
  });

  it('takes one press from a held Enter, so the next page waits for a new press', () => {
    const view = render(list(['a'], { hasMore: true, loadingMore: true, onLoadMore: vi.fn() }));
    view.rerender(list(['a', 'b'], { hasMore: true, loadingMore: false, onLoadMore: vi.fn() }));
    const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    button.focus();
    // The browser clicks a button for each Enter keydown that is not prevented (`fireEvent` returns false when it is).
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(button, { key: 'Tab', repeat: true })).toBe(true);
  });

  it('leaves at once after the last page when it has no focus', () => {
    const view = render(list(['a', 'b'], { hasMore: true, loadingMore: false, onLoadMore: vi.fn() }));
    const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    expect(document.activeElement === document.body).toBe(true);

    view.rerender(list(['a', 'b', 'c'], { hasMore: false, loadingMore: false, onLoadMore: vi.fn() }));

    expect(button.isConnected).toBe(false);
    expect(view.container.querySelector('[aria-hidden="true"]')).toBeNull();
    expect(document.activeElement === document.body).toBe(true);
  });

  it('does not count a window switch as leaving: focus stays after the window blurs and the last page arrives', () => {
    const onLoadMore = vi.fn();
    const view = render(list(['a'], { hasMore: true, loadingMore: false, onLoadMore }));
    const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    button.focus();
    fireEvent.click(button);
    view.rerender(list(['a'], { hasMore: true, loadingMore: true, onLoadMore }));
    const busy = screen.getByRole('button', { name: HOME_INBOX_COPY.loadingMore });

    // Switching to another window blurs the focused element while `document.activeElement` stays on it.
    fireEvent.blur(busy);
    fireEvent.focusOut(busy);
    expect(document.activeElement === busy).toBe(true);

    view.rerender(list(['a', 'c'], { hasMore: false, loadingMore: false, onLoadMore }));

    const done = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    expect(done).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement === done).toBe(true);

    // A real departure still ends it.
    act(() => { done.blur(); });
    expect(done.isConnected).toBe(false);
    expect(document.activeElement === document.body).toBe(true);
  });

  it('keeps focus through a failed load and lets the same button retry', () => {
    const onLoadMore = vi.fn();
    const view = render(list(['a'], { hasMore: true, loadingMore: false, onLoadMore }));
    const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    button.focus();
    fireEvent.click(button);
    view.rerender(list(['a'], { hasMore: true, loadingMore: true, onLoadMore }));

    view.rerender(list(['a'], { hasMore: true, loadingMore: false, onLoadMore, failed: true }));

    const retry = screen.getByRole('button', { name: HOME_INBOX_COPY.retry });
    expect(retry === button).toBe(true);
    expect(retry).not.toHaveAttribute('aria-disabled');
    expect(document.activeElement === retry).toBe(true);
    fireEvent.click(retry);
    expect(onLoadMore).toHaveBeenCalledTimes(2);

    view.rerender(list(['a', 'c'], { hasMore: false, loadingMore: false, onLoadMore }));

    const done = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    expect(document.activeElement === done).toBe(true);
    act(() => { done.blur(); });
    expect(done.isConnected).toBe(false);
  });

  it.each([
    ['to another control', (outside: HTMLElement) => { outside.focus(); }],
    // Chromium moves focus to the body when a press lands on an empty place.
    ['to an empty place', () => { fireEvent.pointerDown(document.body); (document.activeElement as HTMLElement).blur(); }],
  ])('does not take back focus the user moved %s in the meantime', (_kind, move) => {
    const onLoadMore = vi.fn();
    const tree = (rows: string[], hasMore: boolean, loadingMore: boolean) => (
      <>
        <button type="button">outside</button>
        {list(rows, { hasMore, loadingMore, onLoadMore })}
      </>
    );
    const view = render(tree(['a'], true, false));
    screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore }).focus();
    fireEvent.click(screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore }));
    move(screen.getByRole('button', { name: 'outside' }));
    const more = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    const target = document.activeElement;
    expect(target === screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore })).toBe(false);

    view.rerender(tree(['a', 'c'], false, false));

    expect(more.isConnected).toBe(false);
    expect(document.activeElement === target).toBe(true);
  });

  it.each([
    ['is still unanswered', { failed: false }],
    ['failed', { failed: true }],
  ])('claims nothing while it has focus and the list that replaced this one %s', (_kind, { failed }) => {
    const onLoadMore = vi.fn();
    const view = render(list(['a'], { hasMore: true, loadingMore: false, onLoadMore }));
    const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    button.focus();

    view.rerender(list([], { hasMore: false, loadingMore: false, onLoadMore, failed }));

    expect(button).toHaveAccessibleName(HOME_INBOX_COPY.loadMore);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement === button).toBe(true);
    fireEvent.click(button);
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('moves nothing after a press that did not start from the button', () => {
    const view = render(list(['a'], { hasMore: true, loadingMore: false, onLoadMore: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore }));
    expect(document.activeElement === document.body).toBe(true);

    view.rerender(list(['a', 'c'], { hasMore: false, loadingMore: false, onLoadMore: vi.fn() }));

    expect(document.activeElement === document.body).toBe(true);
  });
});

type Page = { items: string[]; next?: string };

/** A paged search whose second page is still loading when the reader moves to a search visited before. */
function Search({ secondPage }: { secondPage: Promise<Page> }) {
  const [q, setQ] = useState('a');
  const pages = useInfiniteQuery({
    queryKey: ['rows', q],
    queryFn: ({ pageParam }) => (pageParam === 'a2' ? secondPage : Promise.resolve({ items: ['a1'], next: 'a2' })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page) => last.next,
    retry: false,
  });
  const rows = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <>
      <button type="button" onClick={() => setQ('b')}>search b</button>
      {list(rows, { hasMore: pages.hasNextPage, loadingMore: pages.isFetchingNextPage, onLoadMore: () => void pages.fetchNextPage() })}
    </>
  );
}

describe('ListLoadMore under a replaced query (#5131)', () => {
  it('keeps focus on the button when a filter change lands on a cached last page', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The other search was visited before: its three rows are the last page, already in the cache.
    client.setQueryData(['rows', 'b'], { pages: [{ items: ['b1', 'b2', 'b3'] }], pageParams: [undefined] });
    const secondPage = deferred<Page>();
    render(
      <QueryClientProvider client={client}>
        <Search secondPage={secondPage.promise} />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole('button', { name: HOME_INBOX_COPY.loadMore });
    await screen.findByText('a1');
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));

    // The filter commits while the button still has focus: the pending list is replaced by the cached one.
    fireEvent.click(screen.getByRole('button', { name: 'search b' }));
    await screen.findByText('b3');

    const done = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    expect(done === button).toBe(true);
    expect(done).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement === done).toBe(true);
    expect(document.activeElement === screen.getByText('b2')).toBe(false);

    act(() => { done.blur(); });
    expect(done.isConnected).toBe(false);

    await act(async () => { secondPage.resolve({ items: ['a2'] }); await secondPage.promise; });
    client.clear();
  });
});
