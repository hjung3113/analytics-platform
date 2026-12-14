import type { MilestoneDto } from '@ap/feature-shared';
import type { AvatarUser } from '@ap/ui';
import { ObjectRow, UserChip, personFallbackLabel } from '@ap/ui';
import { Flag } from 'lucide-react';
import {
  MilestoneManagedSystemPill,
  MilestoneOutlineBadge,
  MilestoneOwnerAvatar,
} from './MilestoneIdentity';
import { MilestoneStatusBadge } from './MilestoneStatusBadge';

export interface MilestoneRowProps {
  milestone: MilestoneDto;
  /** Resolved Managed System name; raw UUIDs are never rendered (lookup done by the route). */
  managedSystemName: string;
  /** Resolved Analytics Area name; the badge is omitted when the area is absent or unresolved. */
  areaName?: string;
  owner?: AvatarUser;
  ownerPending?: boolean;
  selected?: boolean;
  onSelect?: (id: string) => void;
}

// Row anatomy per the approved B2c plan and the prototype's three-line
// hierarchy (screen-milestones.jsx MilestoneRow): line 1 = flag · display id ·
// title · status · Managed System · optional Analytics Area; line 2 = one-line
// why; line 3 = released ratio · target date. The source-Finding
// chip and per-row evidence count are intentionally omitted (the list DTO
// carries neither); the mini timeline is Slice C.
export function MilestoneRow({
  milestone,
  managedSystemName,
  areaName,
  owner,
  ownerPending = false,
  selected = false,
  onSelect,
}: MilestoneRowProps) {
  return (
    <ObjectRow
      icon={<Flag className="h-4 w-4" aria-hidden="true" />}
      id={milestone.display_id}
      selected={selected}
      density="expanded"
      {...(onSelect !== undefined ? { onClick: () => onSelect(milestone.id) } : {})}
      title={
        // Prototype .row-title (styles.css): 13px title at weight 600, badges
        // on a visible 8px axis; truncation stays on the title text.
        <span className="inline-flex min-w-0 max-w-full items-center gap-2 align-middle">
          <span className="min-w-0 truncate text-sm font-semibold">{milestone.title}</span>
          <MilestoneStatusBadge status={milestone.status} />
          <MilestoneManagedSystemPill name={managedSystemName} />
          {areaName !== undefined && <MilestoneOutlineBadge>{areaName}</MilestoneOutlineBadge>}
        </span>
      }
      trailing={owner && personFallbackLabel({ id: milestone.owner_actor_id, displayName: owner.display_name, unavailableText: '' })
        ? <MilestoneOwnerAvatar name={owner.display_name} />
        : milestone.owner_actor_id ? <UserChip user={null} pending={ownerPending} size="sm" /> : null}
    >
      <div className="max-w-[540px] truncate text-xs text-text-secondary" title={milestone.why}>
        {milestone.why}
      </div>
      <div className="flex flex-wrap items-center gap-2.5 text-xs text-text-muted">
        <span className="tabular-nums">
          배포됨 {milestone.progress.released_done}/{milestone.progress.total}
        </span>
        <span className="h-1 w-1 rounded-full bg-text-muted/60" aria-hidden="true" />
        <span className="inline-flex items-center gap-1">
          <Flag className="h-2.5 w-2.5" aria-hidden="true" />
          <span className="tabular-nums">{milestone.target_date}</span>
        </span>
      </div>
    </ObjectRow>
  );
}
