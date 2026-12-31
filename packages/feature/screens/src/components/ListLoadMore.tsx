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
  onLoadMore,
  buttonRef,
}: {
  hasMore: boolean;
  loadingMore: boolean;
  failed: boolean;
  onLoadMore: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
}) {
  // True while the button has focus: without a next page the control stays mounted only for that long.
  const [focused, setFocused] = useState(false);
  // Focus left the button when there was no page to ask for: its place stays until there is one again.
  const [placeKept, setPlaceKept] = useState(false);
  const gone = !hasMore;
  if (!gone && placeKept) setPlaceKept(false);
  if (gone && !focused) {
    // The footer below without its line and its button: the same border, padding and small Button height.
    return placeKept ? <div aria-hidden="true" className="border-t border-transparent py-2"><div className="h-8" /></div> : null;
  }
  return (
    <div className="flex justify-center border-t border-border-subtle py-2">
      <Button
        ref={buttonRef}
        variant="ghost"
        size="sm"
        aria-disabled={loadingMore || gone || undefined}
        className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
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
          if (loadingMore || gone) return;
          onLoadMore();
        }}
      >
        {loadingMore
          ? HOME_INBOX_COPY.loadingMore
          : failed && !gone
            ? HOME_INBOX_COPY.retry
            : HOME_INBOX_COPY.loadMore}
      </Button>
    </div>
  );
}
