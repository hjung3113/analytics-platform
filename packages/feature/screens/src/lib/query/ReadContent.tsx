import type { ReactNode, RefObject } from 'react';

import { RereadFailedNotice, rereadFailure, type RereadNoticeCopy, type RereadQuery } from '../../components/RereadFailedNotice';
import { withdrawsRecord } from './refused-read';

type ContentRead<T> = {
  data: T | undefined;
  isError: boolean;
  isSuccess: boolean;
  error: unknown;
  isRefetchError?: boolean;
};

function canShow<T>(read: ContentRead<T>): boolean {
  return !read.isError || read.isRefetchError === false || !withdrawsRecord(read.error);
}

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
  if (read.data !== undefined && canShow(read)) {
    return children({ shown: read.data, confirmed: read.isSuccess ? read.data : undefined });
  }
  const fallback = read.isError ? failed : pending;
  return typeof fallback === 'function' ? fallback() : fallback;
}

/** The record's scroll boundary draws one notice for the retained reads it contains. */
export function ReadContentRegion({
  reads,
  detailRef,
  noticeCopy,
  className,
  children,
}: {
  reads: RereadQuery[];
  noticeCopy?: RereadNoticeCopy | undefined;
  detailRef: RefObject<HTMLDivElement | null>;
  className?: string;
  children: ReactNode;
}): ReactNode {
  const keptFailures = reads.filter(
    (read) => read.isError && read.data !== undefined &&
      read.isRefetchError !== false && !withdrawsRecord(read.error),
  );
  const failure = rereadFailure(...keptFailures);
  return (
    <div ref={detailRef} tabIndex={-1} className={className}>
      {failure && <RereadFailedNotice failure={failure} detailRef={detailRef} copy={noticeCopy} />}
      {children}
    </div>
  );
}
