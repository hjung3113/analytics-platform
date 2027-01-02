import { type ComponentProps, type HTMLAttributes, type ReactNode, type RefObject, useLayoutEffect, useRef } from 'react';
import { ListShell } from '@ap/ui';

import type { ListView } from '../lib/query/list-view';
import { ListNotice } from '../lib/query/ReadContent';
import { ListLoadMore } from '../ui/components/ListLoadMore';
import { ListStateMessage } from './ListStateMessage';
import { useFocusHandOver } from './useFocusHandOver';
import { RereadFailedNotice, type RereadNoticeCopy } from './RereadFailedNotice';

export interface ListParts {
  /** What `listView` says about the list. The frame alone turns it into a notice, a body and a next page control. */
  view: ListView;
  /** What stands over the rows and stays still: toolbar, tabs, filters, a summary. The notice comes under it. */
  head?: ReactNode;
  /** The pieces of the body. Text is drawn in the common look; a state without a piece draws `children`. */
  waiting?: ReactNode;
  failed?: ReactNode;
  refused?: ReactNode;
  empty?: ReactNode;
  /** The rows. */
  children?: ReactNode;
  /** The next page, for a list that has one. `error` is told above the control when that page failed. */
  more?: Partial<ComponentProps<typeof ListLoadMore>> & { onLoadMore: () => void; error?: ReactNode };
  /** In place of `more`: a next page control its caller composes. It has the same last place in every state. */
  footer?: ReactNode;
  /** Another value is another list: it starts at its top. */
  resetScroll?: string;
  /** The words of the notice, where the common ones do not fit. */
  copy?: RereadNoticeCopy | undefined;
  /** The box that holds the body. It takes the focus when the notice leaves with it. */
  regionRef?: RefObject<HTMLDivElement | null>;
  region?: HTMLAttributes<HTMLElement> & Record<`data-${string}`, string>;
}

/** A piece of the caller's own: the focus on its retry goes to the frame around the list when it leaves, as `ListStateMessage` does by itself. */
function FailedPiece({ children }: { children: ReactNode }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useFocusHandOver(ref);
  return <div ref={ref} className="contents">{children}</div>;
}

/** `ListLoadMore` is always drawn, last: it alone knows when it may go, because it may hold the focus. Only a refusal replaces the whole list with its card, which takes the focus. */
function ListBody({ view, waiting = null, failed, refused, empty, children, more, footer }: ListParts): ReactNode {
  const { error, ...own } = more ?? {};
  const next = { ...view.more, ...own };
  const pieces = {
    waiting: typeof waiting === 'string' ? <div className="p-4 text-sm text-text-muted">{waiting}</div> : waiting ?? children,
    failed: typeof failed === 'string'
      ? <ListStateMessage variant="error" title={failed} body="잠시 후 다시 시도하세요." action={{ label: '다시 시도', onClick: view.retry }} />
      : failed === undefined ? children : <FailedPiece>{failed}</FailedPiece>,
    refused: refused ?? children,
    empty: empty ?? children,
    rows: children,
  };
  return (
    <>
      {pieces[view.body]}
      {next.hasMore && next.failed ? error : null}
      {more && view.body !== 'refused' && <ListLoadMore {...next} onLoadMore={more.onLoadMore} />}
      {footer}
    </>
  );
}

function useTopOfList(body: RefObject<HTMLElement | null>, resetScroll: string | undefined) {
  useLayoutEffect(() => {
    const box = body.current?.parentElement;
    if (box && resetScroll !== undefined) box.scrollTop = 0;
  }, [resetScroll, body]);
}

/** A list that fills its screen: toolbar, tabs and `head`, the notice, then the one box that scrolls (#5016). */
export function ListFrame({ toolbar, tabs, detailPanel, ...parts }: ListParts & Pick<ComponentProps<typeof ListShell>, 'toolbar' | 'tabs' | 'detailPanel'>): ReactNode {
  const ownRef = useRef<HTMLDivElement>(null);
  const regionRef = parts.regionRef ?? ownRef;
  useTopOfList(regionRef, parts.resetScroll);
  return (
    <ListShell
      {...(toolbar ? { toolbar } : {})}
      {...(tabs ? { tabs } : {})}
      {...(detailPanel !== undefined ? { detailPanel } : {})}
      notice={<>{parts.head}<ListNotice view={parts.view} detailRef={regionRef} copy={parts.copy} /></>}
      list={<div ref={regionRef} tabIndex={-1} {...parts.region}><ListBody {...parts} /></div>}
    />
  );
}

/** A list inside a page or a pane, in the same order. With `scroll` its body has a box of its own; without it the page scrolls. */
export function ListSection({ sectionRef, scroll, ...parts }: Omit<ListParts, 'regionRef'> & {
  sectionRef?: RefObject<HTMLElement | null>;
  scroll?: ComponentProps<'div'> & { 'data-testid'?: string };
}): ReactNode {
  const ownRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const ref = sectionRef ?? ownRef;
  const { view, head, copy, region } = parts;
  useTopOfList(bodyRef, parts.resetScroll);
  // Only a named section is a landmark.
  const Box = region?.['aria-label'] || region?.['aria-labelledby'] ? 'section' : 'div';
  return (
    <Box ref={ref as RefObject<HTMLDivElement | null>} tabIndex={-1} {...region}>
      {head}
      {scroll ? <ListNotice view={view} detailRef={ref} copy={copy} />
        : view.notice && <div className="mb-3"><RereadFailedNotice failure={view.notice} detailRef={ref} copy={copy} framed /></div>}
      {scroll ? <div {...scroll}><div ref={bodyRef} className="contents"><ListBody {...parts} /></div></div> : <ListBody {...parts} />}
    </Box>
  );
}
