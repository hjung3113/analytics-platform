import { Skeleton } from '@ap/ui';
import type { ComponentProps } from 'react';

export function LoadingSkeletonLines({ rows, appearance = 'default' }: {
  rows: number;
  appearance?: ComponentProps<typeof Skeleton>['appearance'];
}) {
  return Array.from({ length: rows }, (_, index) => (
    // eslint-disable-next-line shadcn/no-inline-styles -- each skeleton has a row-dependent width
    <Skeleton key={index} appearance={appearance} className="h-5" style={{ width: `${90 - index * 12}%` }} />
  ));
}
