import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { shortId } from '../../../../lib/identity';
/**
 * VocRow — single-select row of `VocList` outside the inbox view, which draws `VocInboxTable`. The platform mounts only
 * the inbox view, so today only tests and the test host render this row.
 *
 * Mirrors docs/design/history/feedbackops-prototype/screen-voc.jsx `VocRow`: a title line (id · title), a meta line
 * (reporter-status badge · severity badge · managed system · area/"No area" ·
 * time · linked finding), and trailing identities.
 *
 * SELECTED STATE: prototype uses a 2px left accent bar (`.object-row.selected::before`,
 * `--color-neon-lime`) plus a tinted row background — NOT a full ring. Mirrored here.
 *
 * Absent severity is reporter-hidden; null is operator-visible but unassigned.
 * The badge names severity; the left bar appears only on the selected row (same as SDK `ObjectRow`),
 * so unselected rows carry no stripe.
 *
 * HOOK-IN-MAP NOTE: VocRow calls no data hooks. VocList lifts the managed-system,
 * actor (owner/reporter), and analytics-area lookups to single map queries and
 * passes per-row results via props. Avoids rules-of-hooks issues + N fetches.
 *
 * DATA-DEFERRED (#89): `linked finding ref` is not present on VocListItem — the
 * `↔ FIN-xxx` chip renders only if a linkedFindingId is ever supplied (today never).
 */

import type { VocListItem } from '@ap/feature-shared';
import {
  ManagedSystemPill,
  ReporterStatusBadge,
  SeverityBadge,
  UnassignedBadge,
} from '../../../../ui/index';
import { type AvatarUser, RowSelectionBar, UserAvatar, UserChip, cn } from '@ap/ui';
import { Paperclip } from 'lucide-react';
import * as React from 'react';

import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { useFocusHandOver } from '../../../../components/useFocusHandOver';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface VocRowProps {
  voc: VocListItem;
  selected: boolean;
  onSelect: () => void;
  /**
   * Permission-limited mode. When true, the row body is replaced by a peek
   * (display_id + reporter status only). Triggered when the actor has only
   * `summary_visible` decision on this VOC.
   */
  permissionLimited?: boolean;
  /** Hides the internal unassigned-ownership cue in a reporter-only My VOCs row. */
  showOwnerMissing?: boolean;
  /**
   * Reporter perspective (platform 내 VOC): the row shows no operator cue whatever the item
   * carries — no severity bar or badge, no Analytics Area cue, no owner or reporter identity.
   */
  reporterView?: boolean;
  /**
   * Optional resolver for the MS pill — caller (VocList) calls useManagedSystem
   * per row and passes the result in. Decouples primitive from the hook.
   */
  managedSystem?: { name: string; mark: string; archived: boolean } | null;
  /** Resolved team owner name; the persisted owner id determines assignment. */
  ownerTeamName?: string | null;
  /** Resolved owner identity (from the workspace-actors map). Null = not resolvable. */
  owner?: AvatarUser | null;
  /** Resolved reporter identity (from the workspace-actors map). Null = not resolvable. */
  reporter?: AvatarUser | null;
  actorsPending?: boolean | undefined;
  /** Resolved analytics-area display name. Null = no area linked (amber "No area"). */
  areaName?: string | null;
  className?: string;
}

// ---------------------------------------------------------------------------
// VocRow
// ---------------------------------------------------------------------------

export function VocRow({
  voc,
  selected,
  onSelect,
  permissionLimited,
  showOwnerMissing = true,
  reporterView = false,
  managedSystem,
  owner,
  ownerTeamName,
  reporter,
  actorsPending = false,
  areaName,
  className,
}: VocRowProps) {
  const rowRef = React.useRef<HTMLDivElement>(null);
  useFocusHandOver(rowRef);
  const ownerMissing = voc.owner_user_id === null && voc.owner_team_id === null;
  const showIdentities = permissionLimited !== true && !reporterView;

  let ownerIdentity: React.ReactNode;
  if (showIdentities) {
    if (showOwnerMissing && ownerMissing) {
      ownerIdentity = <UnassignedBadge />;
    } else if (voc.owner_team_id != null) {
      ownerIdentity = (
        <span className="row-meta text-xs">
          {`${RESPONSIBILITY_COPY.teamMark} · ${ownerTeamName ?? `팀 ${shortId(voc.owner_team_id)}`}`}
        </span>
      );
    } else if (owner != null || voc.owner_user_id) {
      ownerIdentity = owner != null
        ? <UserAvatar user={owner} size="sm" />
        : <UserChip user={null} pending={actorsPending} size="sm" />;
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      onSelect();
    }
  };

  return (
    <div
      ref={rowRef}
      role="row"
      aria-selected={selected}
      data-list-row=""
      data-selected={selected ? '' : undefined}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={handleKeyDown}
      className={cn(
        // Base layout — prototype .object-row: min-height 60px, padding 10px 20px, gap 12px
        'group/voc-row relative flex w-full items-center gap-3 px-5 py-2.5 min-h-row-default text-left cursor-pointer',
        // Row divider — prototype .object-row { border-bottom: 1px solid var(--border-subtle) }
        'border-b border-border-subtle',
        // Hover only on unselected rows so the selected surface stays under the pointer (#2485)
        !selected && 'hover:bg-surface-row-hover',
        // Selected: tinted background
        selected && 'bg-surface-row-selected',
        // Permission-limited
        permissionLimited === true && 'opacity-60',
        className,
      )}
    >
      {/* LEFT EDGE BAR — selected row only, the shared 2px selection bar; severity is named by the badge. */}
      {selected && <RowSelectionBar data-testid="voc-row-left-bar" />}

      {/* TITLE + META column */}
      <div className="flex-1 min-w-0 flex flex-col justify-center gap-0.5">
        {permissionLimited === true ? (
          // Permission-limited peek: display_id + status only
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <span className="row-meta font-mono text-xs whitespace-nowrap shrink-0 max-w-full truncate" title={voc.display_id}>{voc.display_id}</span>
            <ReporterStatusBadge status={voc.reporter_facing_status} />
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="font-mono text-xs text-text-disabled whitespace-nowrap shrink-0 max-w-full truncate" title={voc.display_id}>
                {voc.display_id}
              </span>
              <span className="min-w-0 flex-1 font-medium text-text-primary truncate">{voc.title}</span>
              {voc.attachment_count > 0 && (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-text-muted/10 px-1.5 py-0.5 text-xs font-medium text-text-secondary in-data-selected:text-text-primary shrink-0"
                  aria-label={`첨부 ${voc.attachment_count}개`}
                >
                  <Paperclip className="h-2.5 w-2.5" aria-hidden="true" />
                  {voc.attachment_count}
                </span>
              )}
            </div>
            <div className="row-meta flex items-center gap-2 text-xs overflow-hidden">
              <ReporterStatusBadge status={voc.reporter_facing_status} />
              {voc.severity != null && !reporterView && <SeverityBadge severity={voc.severity} />}
              {managedSystem !== null && managedSystem !== undefined && (
                <ManagedSystemPill
                  name={managedSystem.name}
                  mark={managedSystem.mark}
                  archived={managedSystem.archived}
                />
              )}
              {areaName !== null && areaName !== undefined && areaName.length > 0 ? (
                <span className="contents">
                  <RowDot />
                  {areaName}
                </span>
              ) : voc.analytics_area_id === null && !reporterView ? (
                <span className="contents text-text-warning-label">
                  <RowDot />
                  분석 영역 없음
                </span>
              ) : null}
              <span className="contents">
                <RowDot />
                <span><FeatureTimestamp at={voc.created_at} notation="list" /></span>
              </span>
            </div>
          </>
        )}
      </div>

      {showIdentities && (
        <div className="flex items-center gap-2 shrink-0">
          {ownerIdentity}
          {reporter !== null && reporter !== undefined && <UserAvatar user={reporter} size="sm" />}
        </div>
      )}
    </div>
  );
}

VocRow.displayName = 'VocRow';

/** 2px muted dot separator — mirrors prototype `.row-meta .dot`. */
function RowDot() {
  return (
    <span
      className="inline-block h-0.5 w-0.5 shrink-0 rounded-full bg-text-muted/60"
      aria-hidden="true"
    />
  );
}
