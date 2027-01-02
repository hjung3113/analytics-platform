import { useState } from 'react';
import type * as React from 'react';
import { HOME_INBOX_COPY } from '../lib/copy/home';
import { Button } from '@ap/ui';

// Same control placement and states as the shipped Entity Link inventory (#4819). It never moves focus, and a change of
// focus never changes the layout. Busy is `aria-disabled`, so the button keeps keyboard focus while it loads and a press
// does nothing. When there is no page to ask for while it has focus, it stays `aria-disabled` under the same name; once
// focus leaves, the button goes and its place stays empty: a press elsewhere takes focus at pointer down, and a footer
// that closed then would move the pressed row away before the pointer is up (#5131). Without focus it leaves at once.
// It never says that everything is loaded: no next page also means a replaced list that has not answered or failed.
export function ListLoadMore({
  hasMore,
  loadingMore,
  failed,
  unavailable = false,
  onLoadMore,
  buttonRef,
  label = HOME_INBOX_COPY.loadMore,
  divider = true,
}: {
  hasMore: boolean;
  loadingMore: boolean;
  failed: boolean;
  /** In place, but the whole list has to be read again first. */
  unavailable?: boolean;
  onLoadMore: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
  /** What a press asks for, in the words of the screen. */
  label?: string;
  /** The line above the button, for rows that run on to it. Off under a framed list and in a form. */
  divider?: boolean;
}) {
  // True while the button has focus: without a next page the control stays mounted only for that long.
  const [focused, setFocused] = useState(false);
  // Focus left the button when there was no page to ask for: its place stays until there is one again.
  const [placeKept, setPlaceKept] = useState(false);
  const gone = !hasMore;
  if (!gone && placeKept) setPlaceKept(false);
  if (gone && !focused) {
    // The footer below without its line and its button: the same border, padding and small Button height.
    return placeKept ? <div aria-hidden="true" className={divider ? 'border-t border-transparent py-2' : 'py-2'}><div className="h-8" /></div> : null;
  }
  return (
    <div className={divider ? 'flex justify-center border-t border-border-subtle py-2' : 'flex justify-center py-2'}>
      <Button
        type="button"
        ref={buttonRef}
        variant="ghost"
        size="sm"
        aria-disabled={loadingMore || gone || unavailable || undefined}
        // eslint-disable-next-line shadcn/no-restyle -- no hover fill while busy: the button must stay a pointer target so a second press keeps focus (#4819)
        className="aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          // Switching to another window blurs the button while `document.activeElement` stays on it: focus has not left.
          if (document.activeElement === event.currentTarget) return;
          setFocused(false);
          setPlaceKept(gone);
        }}
        // One hold is one press: the button keeps focus after a page, so the key's repeats would ask for page after page.
        onKeyDown={(event) => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}
        onClick={() => {
          if (loadingMore || gone || unavailable) return;
          onLoadMore();
        }}
      >
        {loadingMore
          ? HOME_INBOX_COPY.loadingMore
          : failed && !gone
            ? HOME_INBOX_COPY.retry
            : label}
      </Button>
    </div>
  );
}
