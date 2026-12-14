// ProgressNoteEntry — one progress-note timeline row (#377).
//
// Row anatomy mirrors the VOC TimelineEntry rhythm (actor chip + time, kind
// badge, rich body) but is a dedicated component: ConversationTimeline/TimelineEntry
// are bound to VOC public/internal tabs and VOC kind labels, and the
// status_change row carries from → to status badges that VOC entries don't have.
//
// Status badges are rendered by the consumer through renderStatusBadge — the
// Finding panel passes FitBadge + its Korean status labels, the Task panel
// passes InternalTaskBadge (which owns its own labels). Status vocabulary stays
// on the owning surface instead of being duplicated here.

import { useMentionLabelResolver } from '../../../lib/cross-system/useMentionLabelResolver';
import { ATTACHMENT_FALLBACK_LABEL } from '../../../lib/copy/attachments';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { isTipTapDocBlank } from '@ap/feature-shared';
import type { FindingStatus, TaskStatus } from '@ap/feature-shared';
import { OutlineBadge } from '../../../ui/index';
import { personFallbackLabel, RichContentRenderer, type TipTapDoc, UserChip } from '@ap/ui';
import type * as React from 'react';
import type { ProgressNoteDto } from './useProgressNotes';

export type RenderStatusBadge =
  | ((status: FindingStatus | TaskStatus) => React.ReactNode)
  | undefined;

export interface ProgressNoteEntryProps {
  entry: ProgressNoteDto;
  kindBadgeLabel: string;
  actorFallbackName: string;
  actorDisplayName?: string | undefined;
  actorsPending?: boolean | undefined;
  renderStatusBadge: RenderStatusBadge;
  isLast: boolean;
}

// The server sanitizes every stored body through the TipTap pipeline, but a
// status_change row created without a reason stores a blank doc — render only
// bodies with actual content.
function hasBody(doc: unknown): boolean {
  return doc !== null && doc !== undefined && !isTipTapDocBlank(doc as TipTapDoc);
}

export function ProgressNoteEntry({
  entry,
  kindBadgeLabel,
  actorFallbackName,
  actorDisplayName,
  actorsPending = false,
  renderStatusBadge,
  isLast,
}: ProgressNoteEntryProps): React.ReactElement {
  const resolveMentionLabel = useMentionLabelResolver();
  const actorName = personFallbackLabel({ id: entry.actor_id, displayName: actorDisplayName, unavailableText: '' });

  return (
    <div
      className={`flex flex-col gap-1 border-b border-border-subtle py-2${isLast ? ' border-b-0' : ''}`}
      data-testid="progress-note-entry"
    >
      {/* Top row: actor chip + kind badge */}
      <div className="flex items-center justify-between gap-2">
        <UserChip user={actorName ? { display_name: actorName } : null} pending={actorsPending} unavailableLabel={actorFallbackName} size="sm" />
        <div className="flex items-center gap-2">
          <FeatureTimestamp at={entry.created_at} notation="feed" className="text-xs text-text-muted" />
          <OutlineBadge>{kindBadgeLabel}</OutlineBadge>
        </div>
      </div>

      {/* status_change transition pair — badges come from the owning surface */}
      {entry.kind === 'status_change' &&
        entry.from_status !== null &&
        entry.to_status !== null &&
        renderStatusBadge !== undefined && (
          <div className="mt-1 flex items-center gap-2 pl-8">
            {renderStatusBadge(entry.from_status)}
            <span className="text-xs text-text-muted">→</span>
            {renderStatusBadge(entry.to_status)}
          </div>
        )}

      {/* Rich body — internal mode keeps mention nodes renderable */}
      {hasBody(entry.body_rich_content) && (
        <div className="pl-8">
          <RichContentRenderer
            doc={entry.body_rich_content as TipTapDoc}
            mode="internal"
            attachmentFallbackLabel={ATTACHMENT_FALLBACK_LABEL}
            resolveMentionLabel={resolveMentionLabel}
          />
        </div>
      )}
    </div>
  );
}
