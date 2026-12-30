import type { ApiResponse, Text } from '@ap/contracts';
import { formatFeedTime, useI18n, useMessages } from '@ap/kernel';
import { Button, ToggleGroup, ToggleGroupItem } from '@ap/ui';
import { CircleAlert, Loader2 } from 'lucide-react';
import { Component, createRef, type ReactNode } from 'react';
import { OutcomeView } from '../StateView';
import { LoadingBlock, StateMessage } from '../state/StateMessage';
import { itemAt } from '../itemAt';
import { useDetailPartLoading } from '../drawer/DetailRegions';
import { ACTIVITY_MESSAGES } from './messages';
import { revealFocused, scrollContainerOf, stickyChromeHeight, stickyChromeOf } from '../visibleArea';

export interface ActivityStreamEntry {
  id: string;
  /** ISO-8601 instant with a UTC offset or Z. */
  at: string;
  icon: ReactNode;
  title: ReactNode;
  actor: ReactNode;
  content: ReactNode;
  references?: ReactNode;
}

export interface ActivityStreamProps {
  /** Oldest first, with unique, stable IDs. Prepend earlier pages in the same category. */
  entries: readonly ActivityStreamEntry[];
  /** Categories have unique, nonempty IDs. With exactly one, the stream has nothing to filter and draws no filter. */
  categories: readonly { id: string; label: string }[];
  category: string;
  onCategoryChange: (id: string) => void;
  hasOlder: boolean;
  loadingOlder: boolean;
  olderError?: string;
  /** First-page failure or empty answer. Uses the shared outcome and its recovery instead of the status message. */
  firstFailure?: ApiResponse<unknown> | null | undefined;
  /** Older-page failure. Uses the shared outcome and its recovery in place of the older control. */
  olderFailure?: ApiResponse<unknown> | null | undefined;
  onLoadOlder: () => void;
  status: 'loading' | 'error' | 'ready';
  onRetry: () => void;
  emptyText: string;
  composer?: ReactNode;
}

type ActivityEntriesProps = Pick<ActivityStreamProps,
  'entries' | 'category' | 'hasOlder' | 'loadingOlder' | 'olderError' | 'olderFailure' | 'onLoadOlder' | 'emptyText'> & {
  lang: keyof Text;
  olderLabel: string;
};

type PrependSnapshot = {
  anchor: HTMLElement;
  scroller: Element | null;
  top: number;
  olderFocused: boolean;
  olderVisible: boolean;
};

type ActivitySnapshot = {
  prepend: PrependSnapshot | null;
  focusedControl: Element | null;
};

// The pre-commit snapshot reads the live position just before rows move, even if the reader
// scrolled while the request was pending. A layout effect alone only sees the new DOM.
class ActivityEntries extends Component<ActivityEntriesProps, object, ActivitySnapshot | null> {
  private readonly list = createRef<HTMLOListElement>();
  private readonly older = createRef<HTMLButtonElement>();
  private readonly olderNotice = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(previous: ActivityEntriesProps): ActivitySnapshot | null {
    if (previous.category !== this.props.category) return null;
    const notice = this.olderNotice.current;
    const older = this.older.current;
    const focused = (notice ?? older)?.ownerDocument.activeElement ?? null;
    const focusedControl = (previous.olderFailure || this.props.olderFailure) && previous.olderFailure !== this.props.olderFailure
      && (focused === older || notice?.contains(focused)) ? focused : null;
    const prepend = this.getPrependSnapshot(previous);
    return prepend || focusedControl ? { prepend, focusedControl } : null;
  }

  private getPrependSnapshot(previous: ActivityEntriesProps): PrependSnapshot | null {
    if (previous.entries.length === 0) return null;
    const previousFirst = itemAt(previous.entries, 0);
    if (this.props.entries.findIndex(entry => entry.id === previousFirst.id) <= 0) return null;

    const anchor = this.list.current?.firstElementChild;
    if (!(anchor instanceof HTMLElement)) return null;
    const container = scrollContainerOf(anchor);
    const older = this.older.current;
    const olderFocused = older?.matches(':focus') === true;
    let olderVisible = false;
    if (olderFocused) {
      const scrollportTop = container ? container.getBoundingClientRect().top + container.clientTop : 0;
      const scrollportBottom = scrollportTop + (container?.clientHeight ?? window.innerHeight);
      const page = older.closest<HTMLElement>('[data-platform-page]');
      const pageContainer = page ? scrollContainerOf(page) : null;
      const chrome = container === pageContainer && !stickyChromeOf(page).some(row => row.contains(older))
        ? stickyChromeHeight(page) : 0;
      const visibleTop = scrollportTop + chrome;
      const { top, bottom } = older.getBoundingClientRect();
      olderVisible = visibleTop < scrollportBottom && bottom > visibleTop && top < scrollportBottom;
    }
    return {
      anchor,
      scroller: container ?? anchor.ownerDocument.scrollingElement,
      top: anchor.getBoundingClientRect().top,
      olderFocused,
      olderVisible,
    };
  }

  componentDidUpdate(_previous: ActivityEntriesProps, _state: object, snapshot: ActivitySnapshot | null) {
    if (!snapshot) return;
    const { prepend, focusedControl } = snapshot;
    if (prepend) {
      // If native scroll anchoring has already preserved the position, the delta is zero.
      const delta = prepend.anchor.getBoundingClientRect().top - prepend.top;
      if (prepend.scroller && delta !== 0) prepend.scroller.scrollTop += delta;
    }
    const handoff = focusedControl !== null && !focusedControl.matches(':focus');
    if (!handoff && !prepend?.olderFocused) return;
    const notice = this.olderNotice.current;
    const target = notice?.querySelector<HTMLElement>('[data-outcome-retry]') ?? notice
      ?? this.older.current ?? this.list.current?.firstElementChild;
    if (!(target instanceof HTMLElement)) return;
    if (handoff || !this.props.hasOlder) target.focus({ preventScroll: true });
    if (prepend?.olderVisible && target.matches(':focus')) revealFocused(target);
  }

  render() {
    const { entries, hasOlder, loadingOlder, olderError, olderFailure, onLoadOlder, emptyText, lang, olderLabel } = this.props;
    return <>
      {olderFailure && <div ref={this.olderNotice} role="group" aria-label={olderLabel} tabIndex={-1}>
        <OutcomeView compact response={olderFailure} onRetry={onLoadOlder}>{() => null}</OutcomeView>
      </div>}
      {!olderFailure && hasOlder && <div className="flex flex-wrap items-center justify-center gap-2">
        <Button ref={this.older} type="button" size="sm" variant="outline" aria-busy={loadingOlder || undefined}
          aria-disabled={loadingOlder || undefined} className="aria-disabled:opacity-50"
          onClick={event => {
            if (loadingOlder) return;
            event.currentTarget.focus({ preventScroll: true });
            onLoadOlder();
          }}>
          {loadingOlder && <Loader2 className="size-4 animate-spin" aria-hidden />}
          {olderLabel}
        </Button>
        {olderError && <p role="alert" className="t-caption break-keep text-text-danger-label">{olderError}</p>}
      </div>}
      {entries.length === 0
        ? !olderFailure && <p role="status" className="t-caption">{emptyText}</p>
        : <ol ref={this.list} role="list" className="divide-y divide-border-subtle border-t border-border-subtle">
          {entries.map(entry => {
            const at = formatFeedTime(entry.at, lang);
            return <li key={entry.id} tabIndex={-1}
              className="flex items-start gap-2.5 py-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring">
              <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-raised text-text-secondary [&>svg]:size-4">
                {entry.icon}
              </span>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <div className="t-card-title">{entry.title}</div>
                  <div className="t-caption">{entry.actor}</div>
                  {at.title
                    ? <time className="t-caption" dateTime={entry.at} title={at.title}>{at.text}</time>
                    : <span className="t-caption">{at.text}</span>}
                </div>
                <div className="t-body">{entry.content}</div>
                {entry.references && <div className="flex flex-wrap items-center gap-1">{entry.references}</div>}
              </div>
            </li>;
          })}
        </ol>}
    </>;
  }
}

export function ActivityStream({ categories, onCategoryChange, status, firstFailure, onRetry, composer, ...listProps }: ActivityStreamProps) {
  const { lang, t } = useI18n();
  const m = useMessages(ACTIVITY_MESSAGES);
  // Inside detail regions, a stream that is still reading holds the reader's place until it has answered.
  useDetailPartLoading(status === 'loading');

  return <div className="space-y-2.5">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="t-section-title">{m('activityTitle')}</h3>
      {categories.length > 1 && <ToggleGroup type="single" role="radiogroup" aria-label={m('activityFilter')}
        value={listProps.category} orientation="horizontal" appearance="filter" size="sm" className="ml-auto"
        onValueChange={id => { if (id !== '') onCategoryChange(id); }}>
        {categories.map(({ id, label }) => <ToggleGroupItem key={id} value={id} appearance="selected-filter">{label}</ToggleGroupItem>)}
      </ToggleGroup>}
    </header>
    {composer}
    {firstFailure && <OutcomeView compact response={firstFailure} onRetry={onRetry} emptyText={listProps.emptyText}>{() => null}</OutcomeView>}
    {!firstFailure && status === 'loading' && <LoadingBlock rows={2} height={56} />}
    {!firstFailure && status === 'error' && <StateMessage compact tone="danger" icon={<CircleAlert className="size-4" aria-hidden />}
      title={m('activityLoadError')} action={<Button type="button" size="sm" variant="outline" onClick={onRetry}>{t('retry')}</Button>} />}
    {!firstFailure && status === 'ready' && <ActivityEntries {...listProps} lang={lang} olderLabel={m('activityLoadOlder')} />}
  </div>;
}
