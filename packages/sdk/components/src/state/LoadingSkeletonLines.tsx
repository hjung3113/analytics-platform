import { Skeleton } from '@ap/ui';

export function LoadingSkeletonLines({ rows }: { rows: number }) {
  return Array.from({ length: rows }, (_, index) => (
    // eslint-disable-next-line shadcn/no-inline-styles -- each skeleton has a row-dependent width
    <Skeleton key={index} className="h-5" style={{ width: `${90 - index * 12}%` }} />
  ));
}
