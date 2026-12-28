import { Button, Callout } from '@ap/ui';
import type { UseQueryResult } from '@tanstack/react-query';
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

export type RereadQuery = Pick<UseQueryResult<unknown>, 'isError' | 'isFetching' | 'errorUpdateCount' | 'refetch'>;

/** The failure of the reads behind a detail that is on screen, or null when none of them failed. */
export function rereadFailure(...reads: RereadQuery[]): RereadFailure | null {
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

/**
 * The same for a detail that is not on screen because its first read failed: `onRetry` asks again for each of `reads` that failed.
 * It is `retrying` until all of them answered. TanStack Query puts a read without an answer back to pending when it runs again, so the
 * query alone cannot tell a retry from a first load. `id` is the record: a retry does not carry over to the next one.
 */
export function useReadAgain(
  id: string,
  ...reads: Pick<UseQueryResult<unknown>, 'data' | 'isError' | 'errorUpdateCount' | 'refetch'>[]
): RereadFailure {
  const [retryingId, setRetryingId] = React.useState<string | null>(null);
  return {
    count: reads.reduce((sum, read) => sum + read.errorUpdateCount, 0),
    retrying: retryingId === id,
    onRetry: () => {
      setRetryingId(id);
      const failed = reads.filter((read) => read.isError || read.data === undefined);
      void Promise.all(failed.map((read) => read.refetch())).then(() => {
        setRetryingId((current) => (current === id ? null : current));
      });
    },
  };
}

/** The one «다시 시도» of a failed detail read. It keeps its focus while the read runs, asks once, and hands focus back if it unmounts while focused. */
export function ReadAgainButton({
  failure: { retrying, onRetry },
  returnFocus,
  ref,
}: {
  failure: RereadFailure;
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
      다시 시도
    </Button>
  );
}

/**
 * How a loaded value is shown when a re-read cannot reach the server:
 * - `'banner'`: keep the value visible with the failure notice above it.
 * - `'cover'`: cover the value with the notice, kept mounted with any typed text, until the server answers.
 */
export const REREAD_FAILED_PRESENTATION: 'banner' | 'cover' = 'banner';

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
}: {
  failure: RereadFailure;
  detailRef: React.RefObject<HTMLElement | null>;
  surface?: 'card' | 'canvas';
  framed?: boolean;
}): React.ReactElement {
  const surfaceBg = surface === 'canvas' ? 'bg-surface-canvas' : 'bg-surface-card';
  return (
    <div
      role="alert"
      data-voc-reread-notice={framed ? undefined : ''}
      className={
        REREAD_FAILED_PRESENTATION === 'cover'
          ? `absolute inset-0 z-30 flex items-start justify-center p-4 ${surfaceBg}`
          : framed
            ? undefined
            : `sticky top-[var(--page-sticky-offset,0px)] z-20 -mx-1 mb-2 shrink-0 px-1 py-2 ${surfaceBg}`
      }
    >
      <Callout
        tone="amber"
        icon={<TriangleAlert className="size-3.5" aria-hidden />}
        action={
          // The button is taller than a line of text: it reaches into the padding, so its middle is that of the first line.
          <div className="-my-1.5 flex">
            <ReadAgainButton failure={failure} returnFocus={detailRef} />
          </div>
        }
      >
        <span key={failure.count} className="break-keep">최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.</span>
      </Callout>
    </div>
  );
}
