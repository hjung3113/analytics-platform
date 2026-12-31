import { useCallback, useLayoutEffect, useRef } from 'react';
import type * as React from 'react';
import { HOME_INBOX_COPY } from '../lib/copy/home';
import { Button, isFocusUnclaimed } from '@ap/ui';

// Same control placement and states as the shipped Entity Link inventory (#4819): busy through `aria-disabled`, so the
// button keeps keyboard focus while it loads, and a load started from it hands focus to the first newly loaded row when
// the last page removes it. A focus the user moved in the meantime is left alone.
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
  const button = useRef<HTMLButtonElement | null>(null);
  const setButton = useCallback(
    (node: HTMLButtonElement | null) => {
      button.current = node;
      if (typeof buttonRef === 'function') buttonRef(node);
      else if (buttonRef) buttonRef.current = node;
    },
    [buttonRef],
  );
  const footer = useRef<HTMLDivElement>(null);
  // Armed by a press until a render sees the load out: a second press before the caller reports loading joins that load.
  const inFlight = useRef(false);
  // The list and its row count when a press started from the focused button: the row at that index is the first newly loaded one.
  const owed = useRef<{ list: HTMLElement; rows: number } | null>(null);
  // Ends the watch for a press elsewhere, which is the user moving focus while the load runs.
  const unwatch = useRef<(() => void) | null>(null);
  const shown = useRef(false);

  const dropOwed = () => {
    owed.current = null;
    unwatch.current?.();
    unwatch.current = null;
  };

  useLayoutEffect(() => () => { unwatch.current?.(); }, []);

  useLayoutEffect(() => {
    const left = shown.current && !hasMore;
    shown.current = hasMore;
    if (loadingMore) return;
    inFlight.current = false;
    const pending = owed.current;
    if (pending === null) return;
    dropOwed();
    if (!left || !isFocusUnclaimed() || !pending.list.isConnected) return;
    const row = pending.list.querySelectorAll<HTMLElement>('[data-list-row]')[pending.rows];
    if (row === undefined) return;
    // The row is the tab stop, or it holds the one control that opens it.
    const stop = row.matches('button, a[href], [tabindex]') ? row : row.querySelector<HTMLElement>('button, a[href], [tabindex]');
    stop?.focus();
  });

  if (!hasMore) return null;
  return (
    <div ref={footer} className="flex justify-center border-t border-border-subtle py-2">
      <Button
        ref={setButton}
        variant="ghost"
        size="sm"
        aria-disabled={loadingMore || undefined}
        className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
        onClick={() => {
          if (inFlight.current || loadingMore) return;
          inFlight.current = true;
          const current = button.current;
          if (current !== null && document.activeElement === current) {
            const list = footer.current?.parentElement ?? null;
            if (list !== null) {
              owed.current = { list, rows: list.querySelectorAll('[data-list-row]').length };
              // A press anywhere but this control while the load runs: focus the user moved, even to an empty place.
              const press = (event: PointerEvent) => {
                if (!footer.current?.contains(event.target as Node)) dropOwed();
              };
              document.addEventListener('pointerdown', press, true);
              unwatch.current = () => { document.removeEventListener('pointerdown', press, true); };
            }
          }
          onLoadMore();
        }}
      >
        {loadingMore
          ? HOME_INBOX_COPY.loadingMore
          : failed
            ? HOME_INBOX_COPY.retry
            : HOME_INBOX_COPY.loadMore}
      </Button>
    </div>
  );
}
