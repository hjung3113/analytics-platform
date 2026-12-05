import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react';
import type { ApiResponse } from '@ap/contracts';
import { useMessages } from '@ap/kernel';
import { Button, cn } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import type { PlatformDataTableProps } from './PlatformDataTable';

export function useTablePager({ viewport, section, loading, success, shown, effectivePage, pageCount, groupedOutcome, outcomeBannerId }: {
  viewport: RefObject<HTMLDivElement | null>;
  section: RefObject<HTMLElement | null>;
  loading: boolean;
  success: boolean;
  shown: ApiResponse<unknown> | null;
  effectivePage: number;
  pageCount: number;
  groupedOutcome: boolean;
  outcomeBannerId: string | undefined;
}) {
  const outcome = useRef<HTMLDivElement>(null);
  const previousButton = useRef<HTMLButtonElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const focusedPager = useRef<'previous' | 'next' | null>(null);
  /** The "다시 시도" button owned focus (outcome container onFocus/onBlur, recorded before any mutation):
   * consumed by the settle effect to hand focus onward when the response removes or keeps the button (#338 UX fold). */
  const focusedRetry = useRef(false);
  // #338 UX fold: while loading the failure is not decided yet — a Context/identity change empties `shown`
  // before the response settles, and a native disable would then drop a focused button (its blur clears the
  // ownership refs, so the settle move could not recover). `aria-disabled` already marks the group busy.
  // Boundary targets come from `effectivePage` alone: during a Context change `shownPage` collapses to it
  // (이전 from page 2 → page 0 request in flight), which would natively disable the focused button mid-flight.
  const previousDisabled = !loading && (!success || effectivePage === 0);
  const nextDisabled = !loading && (!success || effectivePage + 1 >= pageCount);
  useLayoutEffect(() => {
    if (loading) return;
    // Retry-button ownership (recorded by the outcome container's onFocus/onBlur before any mutation): when
    // the settled response removed the button, focus follows where it went — ok → row viewport; still
    // retryable → the button itself (a no-op while it kept focus, restores it if the remount dropped it);
    // otherwise (forbidden·too_large·empty — a successful empty renders the outcome state, no viewport) →
    // the section. A user blur before the settle cleared the ref,
    // so nothing is stolen from a focus that moved away.
    if (focusedRetry.current) {
      if (success && shown?.outcome === 'ok') { focusedRetry.current = false; viewport.current?.focus(); return; }
      const retry = groupedOutcome && outcomeBannerId
        ? document.getElementById(outcomeBannerId)?.querySelector<HTMLButtonElement>('[data-outcome-retry]')
        : outcome.current?.querySelector<HTMLButtonElement>('[data-outcome-retry]');
      if (retry) { retry.focus(); return; }
      focusedRetry.current = false;
      section.current?.focus();
      return;
    }
    // Focus/blur events record ownership before the mutation phase can disable the button.
    // Do not infer ownership from activeElement here: native disabled may already have cleared it.
    const owned = focusedPager.current;
    if (!owned || !(owned === 'previous' ? previousDisabled : nextDisabled)) return;
    focusedPager.current = null;
    const opposite = owned === 'previous' ? nextButton.current : previousButton.current;
    const retryButton = outcome.current?.querySelector<HTMLButtonElement>('[data-outcome-retry]');
    const target = opposite && !opposite.disabled ? opposite : retryButton ?? section.current;
    target?.focus();
    // groupedOutcome: joining or leaving a group swaps the state message (and its retry button) without any other change here (#1175).
  }, [loading, previousDisabled, nextDisabled, shown, success, groupedOutcome, outcomeBannerId, section, viewport]);

  return {
    previousButton, nextButton, previousDisabled, nextDisabled,
    onPagerFocus: (button: 'previous' | 'next') => { focusedPager.current = button; },
    onPagerBlur: () => { focusedPager.current = null; },
    outcome,
    onOutcomeFocus: (event: FocusEvent<HTMLDivElement>) => { focusedRetry.current = event.target.hasAttribute('data-outcome-retry'); },
    onOutcomeBlur: () => { focusedRetry.current = false; },
  };
}

export function TablePager({ pager, pageOwnedToolbar, externalPagination, fill, loading, effectivePage, onPageChange }: {
  pager: ReturnType<typeof useTablePager>;
  pageOwnedToolbar: boolean;
  externalPagination: PlatformDataTableProps<unknown>['externalPagination'];
  fill?: boolean;
  loading: boolean;
  effectivePage: number;
  onPageChange: (page: number) => void;
}) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const { previousButton, nextButton, previousDisabled, nextDisabled } = pager;
  return (!pageOwnedToolbar || !externalPagination || externalPagination.controls != null) && <div className={cn("flex items-center justify-end gap-2 border-t border-border-subtle p-2", fill && "shrink-0")}>
      {externalPagination ? externalPagination.controls : <><Button ref={previousButton} variant="secondary" size="toolbar" disabled={previousDisabled}
        aria-disabled={loading || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onFocus={() => pager.onPagerFocus('previous')} onBlur={pager.onPagerBlur}
        onClick={() => {
          if (loading) return;
          onPageChange(effectivePage - 1);
        }}>{m('tablePreviousPage')}</Button>
      <Button ref={nextButton} variant="secondary" size="toolbar" disabled={nextDisabled}
        aria-disabled={loading || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onFocus={() => pager.onPagerFocus('next')} onBlur={pager.onPagerBlur}
        onClick={() => {
          if (loading) return;
          onPageChange(effectivePage + 1);
        }}>{m('tableNextPage')}</Button></>}
    </div>;
}
