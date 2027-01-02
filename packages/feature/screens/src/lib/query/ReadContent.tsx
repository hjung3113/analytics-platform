import type { ReactNode, RefObject } from 'react';

import { RereadFailedNotice, rereadFailure, type RereadNoticeCopy, type RereadQuery } from '../../components/RereadFailedNotice';
import type { ListView } from './list-view';
import type { ReadResult } from './use-read';
import { withdrawsRecord } from './refused-read';

type ContentRead<T> = Pick<ReadResult<T>, 'shown' | 'confirmed' | 'failed'> | {
  data: T | undefined;
  isError: boolean;
  isSuccess: boolean;
  isPlaceholderData?: boolean;
};

export function ReadContent<T>({
  read,
  pending,
  failed,
  children,
}: {
  read: ContentRead<T>;
  pending?: ReactNode | (() => ReactNode);
  failed?: ReactNode | (() => ReactNode);
  children: (content: { shown: T; confirmed: T | undefined }) => ReactNode;
}): ReactNode {
  if ('shown' in read) {
    if (read.shown !== undefined) return children({ shown: read.shown, confirmed: read.confirmed });
  } else if (read.data !== undefined) {
    return children({ shown: read.data, confirmed: read.isSuccess && !read.isPlaceholderData ? read.data : undefined });
  }
  const fallback = ('failed' in read ? read.failed : read.isError) ? failed : pending;
  return typeof fallback === 'function' ? fallback() : fallback;
}

/** The one notice of a list that could not be read again. Draw it above the scroll area of the rows, in `notice` of a `ListShell`. */
export function ListNotice({ view, detailRef, copy }: {
  view: Pick<ListView, 'notice'>;
  detailRef: RefObject<HTMLElement | null>;
  copy?: RereadNoticeCopy | undefined;
}): ReactNode {
  return view.notice && (
    <div className="shrink-0 border-b border-border-subtle bg-surface-canvas px-4 py-2">
      <RereadFailedNotice failure={view.notice} detailRef={detailRef} copy={copy} framed />
    </div>
  );
}

/** The record's scroll boundary draws one notice for the retained reads it contains. */
export function ReadContentRegion({
  reads,
  detailRef,
  noticeCopy,
  failedSecondaryReads = [],
  className,
  children,
}: {
  reads: RereadQuery[];
  failedSecondaryReads?: RereadQuery[];
  noticeCopy?: RereadNoticeCopy | undefined;
  detailRef: RefObject<HTMLDivElement | null>;
  className?: string;
  children: ReactNode;
}): ReactNode {
  const secondary = failedSecondaryReads.filter((read) => !withdrawsRecord(read.error));
  const keptFailures = reads.filter((read) =>
    'shown' in read ? read.rereadFailed : read.data !== undefined && read.isRefetchError !== false,
  );
  const failure = rereadFailure(...new Set([...keptFailures, ...secondary]));
  return (
    <div ref={detailRef} tabIndex={-1} className={className}>
      {failure && <RereadFailedNotice failure={failure} detailRef={detailRef} copy={noticeCopy} />}
      {children}
    </div>
  );
}
