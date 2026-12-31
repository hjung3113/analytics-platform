import { useState } from 'react';
import type * as React from 'react';
import { HOME_INBOX_COPY } from '../lib/copy/home';
import { Button } from '@ap/ui';

// Same control placement and states as the shipped Entity Link inventory (#4819). Its one rule: it never moves focus,
// and it does not leave the page while it holds focus. Busy is `aria-disabled`, so the button keeps keyboard focus while
// it loads and a press does nothing. When the last page arrives while it has focus, it stays `aria-disabled`, saying
// everything is loaded, until focus leaves it; without focus it leaves at once.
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
  // True while the button has focus: the last page keeps the control mounted only for that long.
  const [focused, setFocused] = useState(false);
  const gone = !hasMore;
  if (gone && !focused) return null;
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
        }}
        onClick={() => {
          if (loadingMore || gone) return;
          onLoadMore();
        }}
      >
        {loadingMore
          ? HOME_INBOX_COPY.loadingMore
          : gone
            ? HOME_INBOX_COPY.allLoaded
            : failed
              ? HOME_INBOX_COPY.retry
              : HOME_INBOX_COPY.loadMore}
      </Button>
    </div>
  );
}
