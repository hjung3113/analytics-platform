import { FINDING_SEVERITY_LABELS } from '../../../../lib/copy/enum-labels';
import { HostLink } from '../../../../lib/host/host-seam';
import { shortId } from '../../../../lib/identity';
import { ReporterStatusBadge } from '../../../../ui/index';
import { Button, cn } from '@ap/ui';
import { Trash2 } from 'lucide-react';
import type * as React from 'react';
import type { VocClusterMemberPresentation } from '../types';

function memberDisplay(member: VocClusterMemberPresentation): {
  primary: string;
  secondary: string | null;
} {
  if (member.title?.trim()) {
    return {
      primary: member.title,
      secondary: member.display_id?.trim() ? member.display_id : shortId(member.voc_id),
    };
  }
  if (member.display_id?.trim()) {
    return { primary: member.display_id, secondary: shortId(member.voc_id) };
  }
  return { primary: 'VOC', secondary: shortId(member.voc_id) };
}

export function VocClusterMemberRow({
  member,
  last,
  canRemove,
  removeDisabled,
  onRemove,
  isRemoving,
  removeButtonRef,
  embedded = false,
}: {
  member: VocClusterMemberPresentation;
  last: boolean;
  canRemove: boolean;
  removeDisabled?: boolean;
  onRemove: () => void;
  isRemoving: boolean;
  removeButtonRef?: React.Ref<HTMLButtonElement>;
  embedded?: boolean;
}): React.ReactElement {
  const display = memberDisplay(member);
  const reporterStatus = member.reporter_facing_status as
    | Parameters<typeof ReporterStatusBadge>[0]['status']
    | undefined;

  return (
    <div
      className={cn(
        'flex items-center justify-between gap-3 py-2.5',
        !embedded && 'px-4',
        !last && 'border-b border-border-subtle',
      )}
      data-testid={`cluster-member-row-${member.voc_id}`}
    >
      <div className="min-w-0 flex-1">
        <div className={cn('text-sm text-text-primary', embedded ? 'break-words' : 'truncate')}>
          <HostLink
            to={`/vocs?view=inbox&selected=${member.voc_id}`}
            className="text-accent-primary underline underline-offset-2 hover:text-accent-primary/80"
            data-testid={`cluster-member-link-${member.voc_id}`}
          >
            {display.primary === member.display_id
              ? <span className="whitespace-nowrap shrink-0" title={display.primary}>{display.primary}</span>
              : display.primary}
          </HostLink>
        </div>
        <p className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-text-muted">
          <span className="whitespace-nowrap shrink-0 max-w-full truncate" title={display.secondary ?? shortId(member.voc_id)}>{display.secondary ?? shortId(member.voc_id)}</span>
          {member.severity ? ` · ${FINDING_SEVERITY_LABELS[member.severity]}` : ''}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {reporterStatus && <ReporterStatusBadge status={reporterStatus} />}
        {canRemove ? (
          <Button
            ref={removeButtonRef}
            variant="ghost"
            size="sm"
            onClick={onRemove}
            disabled={removeDisabled || isRemoving}
            data-testid={`cluster-member-remove-${member.voc_id}`}
            aria-label="VOC 제거"
          >
            <Trash2 className="h-3.5 w-3.5 text-text-muted" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
