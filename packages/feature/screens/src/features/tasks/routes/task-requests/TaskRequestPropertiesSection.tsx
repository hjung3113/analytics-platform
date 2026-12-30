import { TASK_REQUEST_COPY } from '../../../../lib/copy/task-requests';
import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { shortId } from '../../../../lib/identity';
import type { TaskRequestDto } from '@ap/feature-shared';
import { ManagedSystemPill, UnassignedBadge } from '../../../../ui/index';
import { FieldList, FieldRow, PanelSectionTitle, UserChip, personFallbackLabel, personLoginId } from '@ap/ui';
import { ResponsibilityEditor } from '../../components/ResponsibilityEditor';

import type { NameMaps } from './TaskRequestRow';

export function TaskRequestPropertiesSection({
  item,
  names,
  reviewer,
  assign,
}: {
  assign: ((actorId: string | null, teamId: string | null, key: string) => Promise<unknown>) | undefined;
  item: TaskRequestDto;
  names: NameMaps;
  reviewer: NameMaps['actorsById'][string] | undefined;
}) {
  const approved = item.status === 'approved' || item.status === 'converted';
  const approvalValue = item.reviewer_actor_id === item.requester_actor_id ? TASK_REQUEST_COPY.selfApproved : TASK_REQUEST_COPY.peerApproved;
  const deciderId = item.reviewer_actor_id ?? reviewer?.id;
  const deciderName = personFallbackLabel({
    id: deciderId,
    displayName: reviewer?.display_name,
    email: reviewer?.email,
    unavailableText: '',
  });
  const deciderLoginId = personLoginId(reviewer?.email);
  const deciderSub =
    deciderLoginId !== undefined && deciderLoginId !== deciderName ? deciderLoginId : undefined;
  const deciderPending = deciderName === '' && names.actorsPending === true;
  const assignedActor = item.assigned_reviewer_actor_id;
  const assignedName = assignedActor ? personFallbackLabel({
    id: assignedActor,
    displayName: names.actorsById[assignedActor]?.display_name,
    email: names.actorsById[assignedActor]?.email,
    pending: names.actorsPending,
  }) : undefined;
  return (
    <section data-anchor="properties" className="border-t border-border-subtle px-4 py-4">
      <PanelSectionTitle>속성</PanelSectionTitle>
      <FieldList>
        <FieldRow label="시스템" inset="none">
          <span className="flex flex-col gap-1">
            <ManagedSystemPill
              name={
                names.managedSystemsById[item.primary_managed_system_id]?.name ?? '시스템'
              }
            />
            {!names.managedSystemsById[item.primary_managed_system_id] && (
              <span className="font-mono text-xs text-text-muted">
                {shortId(item.primary_managed_system_id)}
              </span>
            )}
          </span>
        </FieldRow>
        <FieldRow label={RESPONSIBILITY_COPY.reviewer} inset="none">
          <ResponsibilityEditor
            key={`${item.workspace_id}:${item.primary_managed_system_id}:${item.id}`}
            label={RESPONSIBILITY_COPY.reviewer}
            actorId={assignedActor}
            teamId={item.assigned_reviewer_team_id}
            workspaceId={item.workspace_id}
            managedSystemId={item.primary_managed_system_id}
            canEdit={assign !== undefined}
            readOnlyValue={assignedName === undefined ? undefined : <span>{assignedName}</span>}
            teamCandidates={[
              ...new Set(
                [
                  names.managedSystemsById[item.primary_managed_system_id]?.defaultReviewerTeamId,
                  names.managedSystemsById[item.primary_managed_system_id]?.defaultOwnerTeamId,
                ].filter((id): id is string => id !== undefined),
              ),
            ]}
            onSave={(actorId, teamId, key) => Promise.resolve(assign?.(actorId, teamId, key))}
          />
        </FieldRow>
        <FieldRow label={RESPONSIBILITY_COPY.decider} inset="none">
          {item.reviewer_actor_id || reviewer ? (
            <UserChip
              user={deciderName ? { display_name: deciderName } : null}
              pending={deciderPending}
              {...(deciderSub !== undefined ? { sub: deciderSub } : {})}
            />
          ) : item.assigned_reviewer_actor_id || item.assigned_reviewer_team_id ? (
            <span className="text-text-muted">{RESPONSIBILITY_COPY.undecided}</span>
          ) : (
            <UnassignedBadge label="검토자 없음" />
          )}
        </FieldRow>
        <FieldRow label="본인 승인" inset="none">
          {approved
            ? approvalValue
            : <span className="text-text-muted">{TASK_REQUEST_COPY.notApproved}</span>}
        </FieldRow>
      </FieldList>
    </section>
  );
}
