/** The cells the inbox and the triage queue draw alike. Each belongs in a `ListTable` that declares the same column IDs. */
import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { shortId } from '../../../../lib/identity';
import { ReporterStatusBadge, SEVERITY_LABELS, SeverityBadge } from '../../../../ui/index';
import type { VocListItem } from '@ap/feature-shared';
import { ListTableCell, Skeleton, cn, personFallbackLabel } from '@ap/ui';
import type * as React from 'react';

/** A block box: inline boxes would align the mark and word above the other columns. */
const BADGE_BOX = 'flex w-fit';

export function VocTitleCell({ title }: { title: string }): React.ReactElement {
  return (
    <ListTableCell column="title">
      <span className="line-clamp-2 user-text text-sm font-medium text-text-primary" title={title}>
        {title}
      </span>
    </ListTableCell>
  );
}

/** `missing` is read out for a VOC without a severity and is not drawn on the lower line. */
export function VocSeverityCell({ severity, missing }: { severity: VocListItem['severity']; missing?: string }): React.ReactElement {
  return (
    <ListTableCell column="severity" layout={severity != null ? 'fact' : 'column'}>
      {severity != null ? (
        <SeverityBadge severity={severity} appearance="plain" ariaLabel={SEVERITY_LABELS[severity]} className={BADGE_BOX} />
      ) : missing}
    </ListTableCell>
  );
}

export function VocStatusCell({ status, badgeClassName }: {
  status: VocListItem['reporter_facing_status'];
  /** How a filled badge stands between the facts of the narrow lower line. */
  badgeClassName: string;
}): React.ReactElement {
  return (
    <ListTableCell column="status" layout="fact" className="before:top-1/2">
      <ReporterStatusBadge status={status} appearance="list" className={cn(BADGE_BOX, badgeClassName)} />
    </ListTableCell>
  );
}

/** Who owns the VOC, or null when nobody does or the answer does not say. */
export function vocOwnerText(
  voc: Pick<VocListItem, 'owner_user_id' | 'owner_team_id'>,
  names: { user: string | null | undefined; team: string | null | undefined; pending: boolean },
): string | null {
  if (voc.owner_team_id != null) {
    return `${RESPONSIBILITY_COPY.teamMark} · ${names.team ?? `팀 ${shortId(voc.owner_team_id)}`}`;
  }
  return voc.owner_user_id != null ? personFallbackLabel({ displayName: names.user, pending: names.pending }) : null;
}

/** Placeholders with the line heights of a row whose title takes one line. */
export function VocSkeletonCells(): React.ReactElement {
  return (
    <>
      <ListTableCell column="title" className="flex h-5 items-center">
        <Skeleton className="h-3.5 w-2/3" shape="rounded" />
      </ListTableCell>
      <ListTableCell column="severity">
        <Skeleton className="h-3 w-12" shape="rounded" />
      </ListTableCell>
      <ListTableCell column="status">
        <Skeleton className="h-3 w-16" shape="rounded" />
      </ListTableCell>
      <ListTableCell column="facts" className="col-span-full row-start-2 flex h-4 items-center">
        <Skeleton className="h-2.5 w-1/3" shape="rounded" />
      </ListTableCell>
    </>
  );
}
