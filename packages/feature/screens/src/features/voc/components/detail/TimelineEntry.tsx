// TimelineEntry — single conversation entry with kind chip + rich body.

import { useMentionLabelResolver } from '../../../../lib/cross-system/useMentionLabelResolver';
import type { ActorDirectoryState } from '../../../../lib/cross-system/actorDirectoryState';
import { ATTACHMENT_FALLBACK_LABEL } from '../../../../lib/copy/attachments';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { ConversationEntry } from '@ap/feature-shared';
import { OutlineBadge, type ReporterFacingStatusEnum, ReporterStatusBadge } from '../../../../ui/index';
import {
  RichContentRenderer,
  type RichContentRendererProps,
  type TipTapDoc,
  UserChip,
  personFallbackLabel,
} from '@ap/ui';
import type * as React from 'react';
import { AttachmentChipList } from './AttachmentChip';

// ── Korean labels ────────────────────────────────────────────────────────────

const KIND_LABELS: Record<ConversationEntry['kind'], string> = {
  public_update: '담당자 답변',
  reporter_reply: '신고자 답글',
  internal_comment: '내부 코멘트',
};

// The entry is history, so no «현재»: a later update may move the status.
const STATUS_UNCHANGED_LABEL = '답변 추가 · 상태 그대로';

// Surface per entry kind: the SDK default (`public-update` for reporter_visible) would strip
// a Reporter Reply's attachmentRef before the name lookup.
const RENDERER_SURFACE: Record<
  ConversationEntry['kind'],
  NonNullable<RichContentRendererProps['surface']>
> = {
  public_update: 'public-update',
  reporter_reply: 'reporter-reply',
  internal_comment: 'internal-comment',
};

// ── Props ────────────────────────────────────────────────────────────────────

export interface TimelineActor {
  display_name?: string | null | undefined;
  email?: string | null | undefined;
}

export interface TimelineEntryProps {
  entry: ConversationEntry;
  actorDisplayName?: string | undefined;
  actor?: TimelineActor | undefined;
  actorDirectoryState?: ActorDirectoryState | undefined;
  /** The signed-in actor, used as the display-name fallback when `actorDisplayName` is absent. */
  meActor?: { id: string; display_name: string; email?: string | null | undefined } | null | undefined;
}

// ── Component ────────────────────────────────────────────────────────────────

export function TimelineEntry({
  entry,
  actorDisplayName,
  actor,
  actorDirectoryState,
  meActor,
}: TimelineEntryProps): React.ReactElement {
  const selfActor = meActor?.id === entry.actor_id ? meActor : undefined;
  let usableActorName = '';
  let actorPending = false;
  if (actorDirectoryState === 'failed') {
    usableActorName = selfActor
      ? personFallbackLabel({
          id: entry.actor_id,
          displayName: selfActor.display_name,
          email: selfActor.email,
          unavailableText: '',
        })
      : '';
  } else if (actorDirectoryState === 'pending') {
    const carriedName = personFallbackLabel({
      id: entry.actor_id,
      displayName: actorDisplayName,
      unavailableText: '',
    });
    const selfName = selfActor
      ? personFallbackLabel({
          id: entry.actor_id,
          displayName: selfActor.display_name,
          email: selfActor.email,
          unavailableText: '',
        })
      : '';
    usableActorName = carriedName || selfName;
    actorPending = usableActorName === '';
  } else {
    const carriedName = personFallbackLabel({
      id: entry.actor_id,
      displayName: actorDisplayName,
      unavailableText: '',
    });
    usableActorName = personFallbackLabel({
      id: entry.actor_id,
      displayName: carriedName || actor?.display_name || selfActor?.display_name,
      email: actor?.email ?? selfActor?.email,
      unavailableText: '',
    });
  }
  const actorUser = usableActorName ? { display_name: usableActorName } : null;

  const rendererMode = entry.kind === 'internal_comment' ? 'internal' : 'reporter_visible';
  // Only internal comments carry mentions; reporter-visible entries never fetch the actor list.
  const resolveMentionLabel = useMentionLabelResolver({ enabled: rendererMode === 'internal' });
  const rendererSurface = RENDERER_SURFACE[entry.kind];

  const hasStatusTransition =
    entry.kind === 'public_update' &&
    typeof entry.reporter_facing_status_before === 'string' &&
    typeof entry.reporter_facing_status_after === 'string';

  return (
    // Focusable by script only: the entry a finished load added takes over focus from the removed control.
    // The ring sits on a pseudo-element that reaches into the host's side padding, so it does not cover the kind badge.
    <div
      tabIndex={-1}
      className="relative flex flex-col gap-1 py-2 border-b border-border-subtle last:border-b-0 outline-hidden focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-y-0 focus-visible:after:-inset-x-1.5 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-focus-ring"
    >
      {/* Top row: actor chip + kind badge */}
      <div className="flex items-center justify-between gap-2">
        <UserChip user={actorUser} pending={actorPending} size="sm" />
        <div className="flex items-center gap-2">
          <FeatureTimestamp at={entry.created_at} notation="feed" className="text-xs text-text-muted" />
          <OutlineBadge>{KIND_LABELS[entry.kind]}</OutlineBadge>
        </div>
      </div>

      {/* Rich body */}
      <div className="pl-8">
        <RichContentRenderer
          doc={entry.body_rich_content as TipTapDoc}
          mode={rendererMode}
          surface={rendererSurface}
          attachments={entry.attachments}
          attachmentFallbackLabel={ATTACHMENT_FALLBACK_LABEL}
          resolveMentionLabel={resolveMentionLabel}
        />
        {/* PLAN-22 §Bug-2 (2026-05-22): per-entry linked attachments. */}
        <AttachmentChipList attachments={entry.attachments} />
      </div>

      {/* Status transition pair (public_update only). A body-only answer stores
          before = after (#2531): one badge, no arrow. */}
      {hasStatusTransition &&
      entry.reporter_facing_status_before === entry.reporter_facing_status_after ? (
        <div className="pl-8 flex items-center gap-2 mt-1">
          <span className="text-text-muted text-xs">{STATUS_UNCHANGED_LABEL}</span>
          <ReporterStatusBadge
            status={entry.reporter_facing_status_after as ReporterFacingStatusEnum}
          />
        </div>
      ) : hasStatusTransition ? (
        <div className="pl-8 flex items-center gap-2 mt-1">
          <ReporterStatusBadge
            status={entry.reporter_facing_status_before as ReporterFacingStatusEnum}
          />
          <span className="text-text-muted text-xs">→</span>
          <ReporterStatusBadge
            status={entry.reporter_facing_status_after as ReporterFacingStatusEnum}
          />
        </div>
      ) : null}
    </div>
  );
}
