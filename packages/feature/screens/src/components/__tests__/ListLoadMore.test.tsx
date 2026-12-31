import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { HOME_INBOX_COPY } from '../../lib/copy/home';
import { ListLoadMore } from '../ListLoadMore';

// #5131: «더 불러오기» keeps keyboard focus while it loads, hands it to the first newly loaded row when the last page
// removes it, never takes back a focus the user moved, and sends one request per press.

const rowKinds = {
  // The row is the tab stop (VocRow, ObjectRow, the public VOC list button).
  row: (id: string) => <div key={id} role="row" data-list-row="" tabIndex={0}>{id}</div>,
  // The row itself is not focusable; its opener button is (ListTable's open column).
  opener: (id: string) => (
    <div key={id} role="row" data-list-row=""><span>{id}</span><button type="button">open {id}</button></div>
  ),
} as const;

function list(rows: string[], kind: keyof typeof rowKinds, props: { hasMore: boolean; loadingMore: boolean; onLoadMore: () => void }) {
  return (
    <div>
      {rows.map(rowKinds[kind])}
      <ListLoadMore {...props} failed={false} />
    </div>
  );
}

describe('ListLoadMore focus continuity (#5131)', () => {
  it('stays focusable while loading and keeps focus on the button through a load that leaves another page', () => {
    const onLoadMore = vi.fn();
    const view = render(list(['a'], 'row', { hasMore: true, loadingMore: false, onLoadMore }));
    const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
    button.focus();
    fireEvent.click(button);

    view.rerender(list(['a'], 'row', { hasMore: true, loadingMore: true, onLoadMore }));
    const busy = screen.getByRole('button', { name: HOME_INBOX_COPY.loadingMore });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).not.toBeDisabled();
    expect(document.activeElement === busy).toBe(true);
    fireEvent.click(busy);
    expect(onLoadMore).toHaveBeenCalledOnce();

    view.rerender(list(['a', 'b'], 'row', { hasMore: true, loadingMore: false, onLoadMore }));
    expect(document.activeElement === screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore })).toBe(true);
  });

  it.each(Object.keys(rowKinds) as Array<keyof typeof rowKinds>)(
    'moves focus to the first newly loaded row (kind: %s) when the last page removes the button',
    (kind) => {
      const view = render(list(['a', 'b'], kind, { hasMore: true, loadingMore: false, onLoadMore: vi.fn() }));
      const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });
      button.focus();
      fireEvent.click(button);

      view.rerender(list(['a', 'b', 'c', 'd'], kind, { hasMore: true, loadingMore: true, onLoadMore: vi.fn() }));
      view.rerender(list(['a', 'b', 'c', 'd'], kind, { hasMore: false, loadingMore: false, onLoadMore: vi.fn() }));

      expect(screen.queryByRole('button', { name: HOME_INBOX_COPY.loadMore }) === null).toBe(true);
      const first = screen.getByText('c');
      expect(document.activeElement === (kind === 'row' ? first : first.parentElement?.querySelector('button'))).toBe(true);
    },
  );

  it.each([
    ['to another control', (outside: HTMLElement) => { outside.focus(); }],
    // Chromium moves focus to the body when a press lands on an empty place.
    ['to an empty place', () => { fireEvent.pointerDown(document.body); (document.activeElement as HTMLElement).blur(); }],
  ])('does not take back focus the user moved %s in the meantime', (_kind, move) => {
    const onLoadMore = vi.fn();
    const tree = (rows: string[], hasMore: boolean, loadingMore: boolean) => (
      <>
        <button type="button">outside</button>
        {list(rows, 'row', { hasMore, loadingMore, onLoadMore })}
      </>
    );
    const view = render(tree(['a'], true, false));
    screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore }).focus();
    fireEvent.click(screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore }));
    move(screen.getByRole('button', { name: 'outside' }));
    const target = document.activeElement;
    expect(target === screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore })).toBe(false);

    view.rerender(tree(['a', 'c'], false, false));

    expect(screen.queryByRole('button', { name: HOME_INBOX_COPY.loadMore }) === null).toBe(true);
    expect(document.activeElement === target).toBe(true);
  });

  it('moves nothing after a press that did not start from the button', () => {
    const view = render(list(['a'], 'row', { hasMore: true, loadingMore: false, onLoadMore: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore }));
    expect(document.activeElement === document.body).toBe(true);

    view.rerender(list(['a', 'c'], 'row', { hasMore: false, loadingMore: false, onLoadMore: vi.fn() }));

    expect(document.activeElement === document.body).toBe(true);
  });

  it('sends one request for a repeated press during the load', async () => {
    const onLoadMore = vi.fn();
    function Queue() {
      const [loading, setLoading] = useState(false);
      return list(['a'], 'row', {
        hasMore: true,
        loadingMore: loading,
        onLoadMore: () => { onLoadMore(); setLoading(true); },
      });
    }
    render(<Queue />);
    const button = screen.getByRole('button', { name: HOME_INBOX_COPY.loadMore });

    // Two presses before React reports `loadingMore` (traps.md: a double-submit lock needs both inside one act).
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });

    expect(onLoadMore).toHaveBeenCalledOnce();
  });
});
