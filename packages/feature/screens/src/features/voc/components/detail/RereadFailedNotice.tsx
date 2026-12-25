import type { UseQueryResult } from '@tanstack/react-query';
import { Button } from '@ap/ui';
import * as React from 'react';

const LINE = 'flex items-center justify-center gap-2 text-sm text-text-muted';

export interface RereadFailure {
  /** Failures so far: a further one is announced again. */
  count: number;
  /** A read that failed is running again. */
  retrying: boolean;
  onRetry: () => void;
}

/** The failure of the reads behind a detail that is on screen, or null when none of them failed. */
export function rereadFailure(
  ...reads: Pick<UseQueryResult<unknown>, 'isError' | 'isFetching' | 'errorUpdateCount' | 'refetch'>[]
): RereadFailure | null {
  const failed = reads.filter((read) => read.isError);
  if (failed.length === 0) return null;
  return {
    count: reads.reduce((sum, read) => sum + read.errorUpdateCount, 0),
    retrying: failed.some((read) => read.isFetching),
    onRetry: () => {
      for (const read of failed) void read.refetch();
    },
  };
}

/** Without a scroll: the person stays where they are reading. */
function focusDetail(detailRef: React.RefObject<HTMLElement | null>): void {
  detailRef.current?.focus({ preventScroll: true });
}

/**
 * Stands above a detail that stays on screen after a failed re-read. It is announced and never takes focus (#4757). When it leaves with
 * the focus on its button, the detail gets the focus: `detailRef` is the detail's own container, with `tabIndex={-1}`.
 * It sticks to the top of the scroll area for as long as its parent box is in view, so draw it as a child of the box that holds
 * the whole detail. It is 4px wider than the content on each side, over focus rings and letter edges that stand out of it.
 * `framed`: the host draws it outside the scroll area, on a surface of its own.
 */
export function RereadFailedNotice({
  failure: { count, retrying, onRetry },
  detailRef,
  framed = false,
}: {
  failure: RereadFailure;
  detailRef: React.RefObject<HTMLElement | null>;
  framed?: boolean;
}): React.ReactElement {
  const retryButton = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    const button = retryButton.current;
    // Runs before the button leaves the document, so it still has the focus here.
    return () => {
      if (button !== null && button === document.activeElement) focusDetail(detailRef);
    };
  }, [detailRef]);

  return (
    <div
      role="alert"
      className={
        framed ? LINE : `sticky top-[var(--page-sticky-offset,0px)] z-20 -mx-1 mb-2 shrink-0 border-b border-border-subtle bg-surface-card px-1 py-2 ${LINE}`
      }
    >
      <span key={count}>데이터를 불러오지 못했습니다.</span>
      <Button
        ref={retryButton}
        type="button"
        variant="ghost"
        size="sm"
        aria-busy={retrying || undefined}
        aria-disabled={retrying || undefined}
        className="aria-disabled:opacity-50"
        onClick={() => {
          if (!retrying) onRetry();
        }}
      >
        다시 시도
      </Button>
    </div>
  );
}
