import { Button, Callout } from '@ap/ui';
import type { RefetchOptions, UseQueryResult } from '@tanstack/react-query';
import type { ReadResult } from '../lib/query/use-read';
import { TriangleAlert } from 'lucide-react';
import * as React from 'react';
import { useFocusHandOver } from './useFocusHandOver';

export interface RereadFailure {
  /** Failures so far: a further one is announced again. */
  count: number;
  /** A read that failed is running again. */
  retrying: boolean;
  onRetry: () => void;
}

export type RereadNoticeCopy = { message: string; retry: string };

export type RereadQuery =
  | Pick<ReadResult<unknown, unknown>, 'shown' | 'failed' | 'rereadFailed' | 'isFetching' | 'errorUpdateCount' | 'refetch' | 'error'>
  | (Pick<UseQueryResult<unknown>, 'isError' | 'isFetching' | 'errorUpdateCount'> & { refetch: (options?: RefetchOptions) => Promise<unknown> } &
    Partial<Pick<UseQueryResult<unknown>, 'data' | 'isRefetchError'>> & { error?: unknown });

/**
 * Asks reads again after one press: one fetch for each. Two readers of one key are one read, so the second joins the fetch the first started.
 */
export function readAgain(reads: readonly { refetch: (options?: RefetchOptions) => Promise<unknown> }[]): void {
  for (const read of reads) void read.refetch({ cancelRefetch: false });
}

/** The failure of the reads behind a detail that is on screen, or null when none of them failed. */
export function rereadFailure(...reads: RereadQuery[]): RereadFailure | null {
  // Exclude paging errors (next/previous page): when data is present, TanStack Query sets `isRefetchError` to false
  // only for directional page fetches, keeping whole re-read failures and data-less secondary read failures included.
  const failed = reads.filter((read) =>
    'shown' in read ? read.failed || read.rereadFailed :
      read.isError && (read.data === undefined || read.isRefetchError !== false),
  );
  if (failed.length === 0) return null;
  return {
    count: reads.reduce((sum, read) => sum + (read.errorUpdateCount ?? 0), 0),
    retrying: failed.some((read) => read.isFetching),
    onRetry: () => readAgain(failed),
  };
}

/** The one «다시 시도» of a failed detail read. It keeps its focus while the read runs, asks once, and hands focus back if it unmounts while focused. */
export function ReadAgainButton({
  failure: { retrying, onRetry },
  label = '다시 시도',
  returnFocus,
  ref,
}: {
  failure: RereadFailure;
  label?: string;
  /** Where focus moves if this button unmounts while focused; defaults to the nearest focusable frame (`[tabindex="-1"]`). */
  returnFocus?: React.RefObject<HTMLElement | null>;
  ref?: React.Ref<HTMLButtonElement>;
}): React.ReactElement {
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  const setRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      buttonRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  useFocusHandOver(buttonRef, returnFocus && (() => returnFocus.current));

  return (
    <Button
      ref={setRef}
      type="button"
      variant="secondary"
      size="sm"
      aria-busy={retrying || undefined}
      aria-disabled={retrying || undefined}
      className="shrink-0 aria-disabled:opacity-50"
      onClick={() => {
        if (!retrying) onRetry();
      }}
    >
      {label}
    </Button>
  );
}

/**
 * Stands above a detail that stays on screen after a failed re-read. It is announced and never takes focus (#4757). When it leaves with
 * the focus on its button, the detail gets the focus: `detailRef` is the detail's own container, with `tabIndex={-1}`.
 * It sticks to the top of the scroll area for as long as its parent box is in view, so draw it as a child of the box that holds
 * the whole detail. It is 4px wider than the content on each side, over focus rings and letter edges that stand out of it, and
 * opaque, because the tint of the Callout lets the content below show through.
 * `surface`: what the detail stands on, so that the opaque line does not show as a frame around the band: a white `card` or the `canvas` of a page.
 * `framed`: the host draws it outside the scroll area, on a surface of its own.
 */
export function RereadFailedNotice({
  failure,
  detailRef,
  surface = 'card',
  framed = false,
  copy,
}: {
  failure: RereadFailure;
  detailRef: React.RefObject<HTMLElement | null>;
  surface?: 'card' | 'canvas';
  framed?: boolean;
  copy?: RereadNoticeCopy | undefined;
}): React.ReactElement {
  return (
    <div
      role="alert"
      data-voc-reread-notice={framed ? undefined : ''}
      className={
        framed
          ? undefined
          : `sticky top-[var(--page-sticky-offset,0px)] z-20 -mx-1 mb-2 shrink-0 px-1 py-2 ${surface === 'canvas' ? 'bg-surface-canvas' : 'bg-surface-card'}`
      }
    >
      <Callout
        tone="amber"
        icon={<TriangleAlert className="size-3.5" aria-hidden />}
        action={
          // The button is taller than a line of text: it reaches into the padding, so its middle is that of the first line.
          <div className="-my-1.5 flex">
            <ReadAgainButton failure={failure} returnFocus={detailRef} {...(copy ? { label: copy.retry } : {})} />
          </div>
        }
      >
        <span key={failure.count} className="break-keep">{copy?.message ?? '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.'}</span>
      </Callout>
    </div>
  );
}
