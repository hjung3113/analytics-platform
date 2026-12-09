import type { ApiResponse } from '@ap/contracts';
import { I18nProvider } from '@ap/kernel';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivityStream, type ActivityStreamEntry, type ActivityStreamProps } from '../../index';
import { itemAt } from '../../itemAt';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const earlier: ActivityStreamEntry = {
  id: 'earlier',
  at: '2026-12-07T00:10:00Z',
  icon: <span>Earlier icon</span>,
  title: 'Earlier title',
  actor: 'Earlier actor',
  content: 'Earlier body',
};
const recent: ActivityStreamEntry = {
  ...earlier,
  id: 'recent',
  at: '2026-12-07T00:18:00Z',
  title: 'Recent title',
  content: 'Recent body',
  references: <a href="#source">Source reference</a>,
};
const options = {
  categories: [{ id: 'all', label: 'All' }, { id: 'comments', label: 'Comments' }],
  category: 'all',
  hasOlder: false,
  loadingOlder: false,
  status: 'ready',
  emptyText: 'No matching activity',
  onCategoryChange: () => {},
  onLoadOlder: () => {},
  onRetry: () => {},
} satisfies Omit<ActivityStreamProps, 'entries'>;

function precedes(before: HTMLElement, after: HTMLElement) {
  expect(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

describe('ActivityStream', () => {
  it('places the controlled filter, composer, older control and caller-ordered entries in reading order', () => {
    const onCategoryChange = vi.fn();
    const onLoadOlder = vi.fn();
    const props = {
      ...options,
      entries: [earlier, recent],
      hasOlder: true,
      composer: <button type="button">Composer slot</button>,
      onCategoryChange,
      onLoadOlder,
    };
    const { rerender } = render(<ActivityStream {...props} />, { wrapper: I18nProvider });
    const filter = screen.getByRole('radiogroup', { name: '활동 필터' });
    const all = within(filter).getByRole('radio', { name: 'All', checked: true });
    const comments = within(filter).getByRole('radio', { name: 'Comments', checked: false });
    fireEvent.click(all);
    expect(onCategoryChange).not.toHaveBeenCalled();
    fireEvent.click(comments);
    expect(onCategoryChange).toHaveBeenCalledExactlyOnceWith('comments');
    expect(all).toBeChecked();
    rerender(<ActivityStream {...props} category="comments" />);
    expect(comments).toBeChecked();
    expect(filter.parentElement).toContainElement(screen.getByRole('heading', { name: '활동' }));

    const composer = screen.getByRole('button', { name: 'Composer slot' });
    const older = screen.getByRole('button', { name: '이전 활동' });
    const list = screen.getByRole('list');
    precedes(filter, composer);
    precedes(composer, older);
    precedes(older, list);
    const items = within(list).getAllByRole('listitem');
    expect(items.map(item => item.textContent)).toEqual([
      expect.stringContaining('Earlier title'),
      expect.stringContaining('Recent title'),
    ]);
    const first = within(itemAt(items, 0));
    expect(first.getByText('Earlier icon')).toBeInTheDocument();
    expect(first.getByText('Earlier actor')).toBeInTheDocument();
    const time = first.getByTitle('2026-12-07 09:10');
    expect(time).toHaveAttribute('datetime', earlier.at);
    precedes(time, first.getByText('Earlier body'));
    precedes(within(list).getByText('Recent body'), within(list).getByRole('link', { name: 'Source reference' }));
    fireEvent.click(older);
    expect(onLoadOlder).toHaveBeenCalledOnce();
  });

  it('keeps loaded entries and retries with the same control after an older-page failure', () => {
    const onLoadOlder = vi.fn();
    const props = { ...options, entries: [recent], hasOlder: true, onLoadOlder };
    const { rerender } = render(<ActivityStream {...props} loadingOlder />, { wrapper: I18nProvider });
    const older = screen.getByRole('button', { name: '이전 활동' });
    older.focus();
    rerender(<ActivityStream {...props} olderError="Could not load earlier entries" />);

    expect(screen.getByRole('alert')).toHaveTextContent('Could not load earlier entries');
    expect(older).toHaveFocus();
    expect(screen.getByRole('list')).toHaveTextContent('Recent body');
    fireEvent.click(older);
    expect(onLoadOlder).toHaveBeenCalledOnce();
    rerender(<ActivityStream {...props} loadingOlder />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    { status: 'loading', role: 'status', copy: '불러오는 중', retry: false },
    { status: 'error', role: 'alert', copy: '활동을 불러오지 못했습니다.', retry: true },
    { status: 'ready', role: 'status', copy: options.emptyText, retry: false },
  ] as const)('shows the $status state', ({ status, role, copy, retry }) => {
    const onRetry = vi.fn();
    render(<ActivityStream {...options} entries={status === 'ready' ? [] : [recent]} status={status} onRetry={onRetry} />, { wrapper: I18nProvider });
    expect(screen.getByRole(role)).toHaveTextContent(copy);
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    if (retry) {
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      expect(onRetry).toHaveBeenCalledOnce();
    }
  });

  it.each([
    ['first', 'forbidden', false, '이 Scope에 접근 권한이 없습니다'],
    ['older', 'too_large', false, '조회 범위가 너무 큽니다'],
    ['older', 'timeout', false, '조회 시간이 초과되었습니다'],
    ['first', 'timeout', true, '조회 시간이 초과되었습니다'],
    ['older', 'timeout', true, '조회 시간이 초과되었습니다'],
  ] as const)('renders the SDK outcome for %s page %s (retryable=%s)', (page, outcome, retryable, title) => {
    const response: ApiResponse<never> = { outcome, data: null, trust: null, assessments: [], correlationId: 'activity-read',
      recovery: { retryable: retryable || outcome !== 'timeout' } };
    const onRetry = vi.fn();
    const onLoadOlder = vi.fn();
    const failure = page === 'first' ? { firstFailure: response } : { olderFailure: response };
    render(<ActivityStream {...options} {...failure} entries={page === 'first' ? [] : [recent]}
      status={page === 'first' ? 'error' : 'ready'} hasOlder={page === 'older'}
      onRetry={onRetry} onLoadOlder={onLoadOlder} composer={<textarea aria-label="Draft" defaultValue="typed comment" />} />, { wrapper: I18nProvider });
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Draft' })).toHaveValue('typed comment');
    if (page === 'older') expect(screen.getByRole('list')).toHaveTextContent('Recent body');
    expect(screen.queryByRole('button', { name: '이전 활동' })).toBeNull();
    if (retryable) {
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      expect(onRetry).toHaveBeenCalledTimes(page === 'first' ? 1 : 0);
      expect(onLoadOlder).toHaveBeenCalledTimes(page === 'older' ? 1 : 0);
    } else {
      expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    }
  });

  it.each([true, false])('hands focus from older-page failure through Retry to the next control or row (hasOlder=%s)', hasOlder => {
    const failure: ApiResponse<never> = { outcome: 'timeout', data: null, trust: null, assessments: [], correlationId: 'older-read', recovery: { retryable: true } };
    const onLoadOlder = vi.fn();
    const props = { ...options, entries: [recent], hasOlder: true, onLoadOlder };
    const { rerender } = render(<ActivityStream {...props} loadingOlder />, { wrapper: I18nProvider });
    screen.getByRole('button', { name: '이전 활동' }).focus();
    rerender(<ActivityStream {...props} olderFailure={failure} />);

    const retry = screen.getByRole('button', { name: '다시 시도' });
    expect.soft(retry).toHaveFocus();
    retry.focus();
    fireEvent.click(retry);
    expect(onLoadOlder).toHaveBeenCalledOnce();
    rerender(<ActivityStream {...props} loadingOlder />);
    const loading = screen.getByRole('button', { name: '이전 활동' });
    expect.soft(loading).toHaveFocus();
    expect(loading).toHaveAttribute('aria-busy', 'true');

    rerender(<ActivityStream {...props} entries={[earlier, recent]} hasOlder={hasOlder} />);
    const target = hasOlder ? screen.getByRole('button', { name: '이전 활동' }) : screen.getByText('Earlier title').closest('li');
    expect(target).toHaveFocus();
  });

  it('focuses the older-page notice when the focused control is replaced without a recovery action', () => {
    const failure: ApiResponse<never> = { outcome: 'too_large', data: null, trust: null, assessments: [], correlationId: 'older-read' };
    const props = { ...options, entries: [recent], hasOlder: true };
    const { rerender } = render(<ActivityStream {...props} loadingOlder />, { wrapper: I18nProvider });
    screen.getByRole('button', { name: '이전 활동' }).focus();
    rerender(<ActivityStream {...props} olderFailure={failure} />);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toHaveTextContent('조회 범위가 너무 큽니다');
  });

  it.each([{ hasOlder: true }, { hasOlder: false }])('preserves the scroll anchor and hands off focus with hasOlder=$hasOlder', ({ hasOlder }) => {
    const onLoadOlder = vi.fn();
    const props = { ...options, onLoadOlder };
    const view = (entries: ActivityStreamEntry[], more: boolean, loadingOlder = false) =>
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <ActivityStream {...props} entries={entries} hasOlder={more} loadingOlder={loadingOlder} />
      </div>;
    const { rerender } = render(view([recent], true), { wrapper: I18nProvider });
    const scroller = screen.getByTestId('scroller');
    scroller.scrollTop = 100;
    const older = screen.getByRole('button', { name: '이전 활동' });
    const anchor = screen.getByRole('listitem');
    const top = () => 120 + (anchor.previousElementSibling ? 56 : 0) - scroller.scrollTop;
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, top(), 100, 56));

    older.focus();
    fireEvent.click(older);
    rerender(view([recent], true, true));
    expect(older).toHaveFocus();
    expect(older).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(older);
    expect(onLoadOlder).toHaveBeenCalledOnce();

    scroller.scrollTop += 8; // The reader scrolled while the request was in flight.
    const previousTop = top();
    rerender(view([earlier, recent], hasOlder));
    expect(top()).toBe(previousTop);
    expect(scroller.scrollTop).toBe(164);
    if (hasOlder) {
      expect(older).toHaveFocus();
    } else {
      expect(older).not.toBeInTheDocument();
      expect(screen.getByText('Earlier title').closest('li')).toHaveFocus();
    }
  });

  it('leaves focus on the filter when the reader moves there during an older-page request', () => {
    const { rerender } = render(<ActivityStream {...options} entries={[recent]} hasOlder loadingOlder />, { wrapper: I18nProvider });
    const choice = screen.getByRole('radio', { name: 'All' });
    choice.focus();
    rerender(<ActivityStream {...options} entries={[earlier, recent]} />);
    expect(choice).toHaveFocus();
  });

  it.each([{ hasOlder: true }, { hasOlder: false }])('reveals the focused prepend target with hasOlder=$hasOlder', ({ hasOlder }) => {
    const view = (entries: ActivityStreamEntry[], more: boolean) =>
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <ActivityStream {...options} entries={entries} hasOlder={more} />
      </div>;
    const { rerender } = render(view([recent], true), { wrapper: I18nProvider });
    const scroller = screen.getByTestId('scroller');
    const older = screen.getByRole('button', { name: '이전 활동' });
    const anchor = screen.getByRole('listitem');
    const viewport = new DOMRect(0, 20, 200, 180);
    vi.spyOn(scroller, 'clientHeight', 'get').mockReturnValue(viewport.height);
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(viewport);
    scroller.scrollTop = 100;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === anchor) {
        return new DOMRect(0, 160 + (anchor.previousElementSibling ? 56 : 0) - scroller.scrollTop, 100, 56);
      }
      if (this === older || this === anchor.previousElementSibling) {
        return new DOMRect(0, 124 - scroller.scrollTop, 100, 28);
      }
      return new DOMRect();
    });
    older.focus();
    expect(older.getBoundingClientRect().top).toBeGreaterThanOrEqual(viewport.top);

    rerender(view([earlier, recent], hasOlder));

    const target = hasOlder ? older : screen.getByText('Earlier title').closest('li');
    expect(target).toHaveFocus();
    const box = target?.getBoundingClientRect();
    expect(box?.top).toBe(viewport.top);
    expect(box?.bottom).toBeLessThanOrEqual(viewport.bottom);
    expect(scroller.scrollTop).toBe(104);
  });

  it('keeps the reading position when the focused older button scrolls out of view during loading', () => {
    const onLoadOlder = vi.fn();
    const view = (entries: ActivityStreamEntry[], loadingOlder = false) =>
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <ActivityStream {...options} entries={entries} hasOlder loadingOlder={loadingOlder} onLoadOlder={onLoadOlder} />
      </div>;
    const { rerender } = render(view([recent]), { wrapper: I18nProvider });
    const scroller = screen.getByTestId('scroller');
    const older = screen.getByRole('button', { name: '이전 활동' });
    const anchor = screen.getByRole('listitem');
    const viewport = new DOMRect(0, 20, 200, 180);
    vi.spyOn(scroller, 'clientHeight', 'get').mockReturnValue(viewport.height);
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(viewport);
    const anchorTop = () => 160 + (anchor.previousElementSibling ? 56 : 0) - scroller.scrollTop;
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, anchorTop(), 100, 56));
    vi.spyOn(older, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 124 - scroller.scrollTop, 100, 28));

    scroller.scrollTop = 100;
    older.focus();
    expect(older.getBoundingClientRect().top).toBeGreaterThanOrEqual(viewport.top);
    fireEvent.click(older);
    expect(onLoadOlder).toHaveBeenCalledOnce();
    rerender(view([recent], true));
    scroller.scrollTop = 140;
    expect(older.getBoundingClientRect().bottom).toBeLessThan(viewport.top);
    const previousTop = anchorTop();

    rerender(view([earlier, recent]));

    expect(scroller.scrollTop).toBe(196);
    expect(anchorTop()).toBe(previousTop);
    expect(older).toHaveFocus();
  });

  it('keeps the reading position when sticky page chrome hides the focused older button', () => {
    const onLoadOlder = vi.fn();
    const view = (entries: ActivityStreamEntry[], loadingOlder = false) =>
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <div data-platform-page>
          <header data-page-sticky-header>Page title</header>
          <ActivityStream {...options} entries={entries} hasOlder loadingOlder={loadingOlder} onLoadOlder={onLoadOlder} />
        </div>
      </div>;
    const { rerender } = render(view([recent]), { wrapper: I18nProvider });
    const scroller = screen.getByTestId('scroller');
    const header = screen.getByText('Page title');
    const older = screen.getByRole('button', { name: '이전 활동' });
    const anchor = screen.getByRole('listitem');
    const viewport = new DOMRect(0, 20, 200, 180);
    const stickyHeader = new DOMRect(0, viewport.top, 200, 48);
    const prependedHeight = 56;
    vi.spyOn(scroller, 'clientHeight', 'get').mockReturnValue(viewport.height);
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(viewport);
    vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(stickyHeader);
    const anchorTop = () => 216 + (anchor.previousElementSibling ? prependedHeight : 0) - scroller.scrollTop;
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, anchorTop(), 100, prependedHeight));
    vi.spyOn(older, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 164 - scroller.scrollTop, 100, 28));

    scroller.scrollTop = 80;
    expect(older.getBoundingClientRect().top).toBeGreaterThanOrEqual(stickyHeader.bottom);
    fireEvent.click(older);
    expect(onLoadOlder).toHaveBeenCalledOnce();
    rerender(view([recent], true));
    scroller.scrollTop = 140;
    const button = older.getBoundingClientRect();
    expect(button.top).toBeGreaterThan(viewport.top);
    expect(button.bottom).toBeLessThan(stickyHeader.bottom);
    const previousTop = anchorTop();
    const anchoredScrollTop = scroller.scrollTop + prependedHeight;

    rerender(view([earlier, recent]));

    expect(scroller.scrollTop).toBe(anchoredScrollTop);
    expect(anchorTop()).toBe(previousTop);
    expect(older).toHaveFocus();
  });

  it('draws no filter for a single category and keeps it for two or more (#3809)', () => {
    const single = [{ id: 'history', label: 'History' }];
    const { rerender } = render(<ActivityStream {...options} categories={single} category="history" entries={[earlier]} />, { wrapper: I18nProvider });
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByRole('heading', { name: '활동' })).toBeVisible();
    expect(screen.getByText('Earlier body')).toBeVisible();

    rerender(<ActivityStream {...options} categories={[...single, { id: 'comments', label: 'Comments' }]} category="history" entries={[earlier]} />);
    const filter = screen.getByRole('radiogroup', { name: '활동 필터' });
    expect(within(filter).getAllByRole('radio').map(radio => radio.textContent)).toEqual(['History', 'Comments']);
  });

  it('shows feed time with the full local instant on the same element', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-07T00:15:00Z'));
    render(<ActivityStream {...options} entries={[earlier]} />, { wrapper: I18nProvider });
    const time = screen.getByText('5분 전');
    expect(time).toHaveAttribute('datetime', earlier.at);
    expect(time).toHaveAttribute('title', '2026-12-07 09:10');
  });

  it('shows an unavailable marker without a full-time title for an invalid instant', () => {
    render(<ActivityStream {...options} entries={[{ ...earlier, at: 'not an instant' }]} />, { wrapper: I18nProvider });
    const time = screen.getByText('—');
    expect(time).not.toHaveAttribute('title');
    expect(time).not.toHaveAttribute('datetime');
  });
});
