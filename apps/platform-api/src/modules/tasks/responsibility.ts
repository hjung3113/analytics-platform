import type { ResponsibilityDefaultFailure } from '@ap/feature-shared';
import type { Tx } from '../../db/tx.js';
import { HttpError } from '../../lib/errors.js';
import { lockAnalyticsArea } from '../analytics-areas/index.js';
import { lockWorkspaceActor } from '../auth/index.js';
import { findResponsibilityTeam } from '../core/responsibility-read-projections.js';
import { checkFindingManage } from '../findings/authorization.js';
import { lockManagedSystem, recordResponsibilityDefaultFailure } from '../managed-systems/index.js';
import type { CheckService } from '../permissions/check-service.js';
import {
  eligibleTaskAnalyticsAreaOwnerTeam,
  isTaskResponsibilityActor,
  judgeTaskResponsibilityTeam,
  selectTaskResponsibilityTarget,
} from './domain/responsibility.js';

type Category = ResponsibilityDefaultFailure['category'];
type Rule = ResponsibilityDefaultFailure['rule'];

export function checkTaskConversionManage(
  checkService: Parameters<typeof checkFindingManage>[0],
  actor: Parameters<typeof checkFindingManage>[1],
  managedSystemId: string,
  options?: Parameters<typeof checkFindingManage>[4],
) {
  return checkFindingManage(checkService, actor, managedSystemId, { requireElevatedRole: true }, options);
}

export async function canHoldTaskResponsibility(
  checkService: Parameters<typeof checkFindingManage>[0],
  actor: Parameters<typeof checkFindingManage>[1] & { actor_type: string },
  managedSystemId: string,
  options?: Parameters<typeof checkFindingManage>[4],
): Promise<boolean> {
  if (!isTaskResponsibilityActor(actor.actor_type)) return false;
  return (await checkTaskConversionManage(checkService, actor, managedSystemId, options)).allow;
}

/** Task owns both destinations, including current finding.manage eligibility. */
type Workflow = 'task_request' | 'task';
type Resolution<W extends Workflow> = {
  actorId: string | null;
  teamId: string | null;
  default_resolved: boolean;
  managed_system_id: string;
  source_rule:
    | 'explicit'
    | 'explicit_null'
    | 'managed_system_owner'
    | 'analytics_area_owner'
    | 'workspace_fallback_queue'
    | (W extends 'task_request' ? 'managed_system_reviewer' : never);
};
export async function resolveTaskResponsibility<W extends Workflow>(args: {
  tx: Tx;
  checkService: CheckService;
  workspaceId: string;
  managedSystemId: string;
  workflow: W;
  analyticsAreaId?: string | null;
  actorId?: string | null;
  teamId?: string | null;
}): Promise<Resolution<W>> {
  const { tx, workspaceId, managedSystemId } = args;
  const actorKey =
    args.workflow === 'task_request' ? 'assigned_reviewer_actor_id' : 'assignee_actor_id';
  const teamKey =
    args.workflow === 'task_request' ? 'assigned_reviewer_team_id' : 'assignee_team_id';
  async function failure(actorId: string | null, teamId: string | null): Promise<Category | null> {
    const target = selectTaskResponsibilityTarget(actorId, teamId);
    if (target.kind === 'invalid_pair' || target.kind === 'missing') return target.kind;
    if (target.kind === 'team') {
      const team = await findResponsibilityTeam(tx, workspaceId, target.teamId);
      return judgeTaskResponsibilityTeam(team);
    }
    const candidate = await lockWorkspaceActor(tx, { workspaceId, actorId: target.actorId });
    if (!candidate) return 'foreign_workspace';
    const eligible = await canHoldTaskResponsibility(
      args.checkService,
      {
        actor_id: candidate.id,
        workspace_id: workspaceId,
        role_level: candidate.role_level,
        actor_type: candidate.actor_type,
      },
      managedSystemId,
      { tx },
    );
    return eligible ? null : 'ineligible_actor';
  }
  function result(
    actorId: string | null,
    teamId: string | null,
    source_rule: Rule | 'explicit' | 'explicit_null' | 'workspace_fallback_queue',
    default_resolved: boolean,
  ) {
    return {
      actorId,
      teamId,
      default_resolved,
      source_rule,
      managed_system_id: managedSystemId,
    } as Resolution<W>;
  }
  if (args.actorId !== undefined || args.teamId !== undefined) {
    const actorId = args.actorId ?? null;
    const teamId = args.teamId ?? null;
    const category = await failure(actorId, teamId);
    if (category && category !== 'missing')
      throw new HttpError('validation.failed', 'invalid responsibility', {
        fields:
          category === 'invalid_pair'
            ? [
                { path: [actorKey], code: 'mutually_exclusive' },
                { path: [teamKey], code: 'mutually_exclusive' },
              ]
            : [{ path: [teamId ? teamKey : actorKey], code: category }],
      });
    return result(actorId, teamId, actorId || teamId ? 'explicit' : 'explicit_null', false);
  }
  const system = await lockManagedSystem(tx, workspaceId, managedSystemId);
  if (!system) throw new HttpError('not_found.record', 'managed_system not found');
  const candidates: Array<{ rule: Rule; actorId: string | null; teamId: string | null }> = [];
  if (args.workflow === 'task_request')
    candidates.push({
      rule: 'managed_system_reviewer',
      actorId: system.default_reviewer_actor_id,
      teamId: system.default_reviewer_team_id,
    });
  candidates.push({
    rule: 'managed_system_owner',
    actorId: system.default_owner_actor_id,
    teamId: system.default_owner_team_id,
  });
  const missingFailures: ResponsibilityDefaultFailure[] = [];
  for (const candidate of candidates) {
    const category = await failure(candidate.actorId, candidate.teamId);
    if (!category) return result(candidate.actorId, candidate.teamId, candidate.rule, true);
    const diagnostic: ResponsibilityDefaultFailure = {
      workspace_id: workspaceId,
      managed_system_id: managedSystemId,
      workflow: args.workflow,
      responsibility: args.workflow === 'task_request' ? 'reviewer' : 'owner',
      rule: candidate.rule,
      category,
    };
    if (category === 'missing') missingFailures.push(diagnostic);
    else await recordResponsibilityDefaultFailure(tx, diagnostic);
  }
  const area = args.analyticsAreaId
    ? await lockAnalyticsArea(tx, workspaceId, args.analyticsAreaId)
    : null;
  const teamId = eligibleTaskAnalyticsAreaOwnerTeam(area, managedSystemId);
  const category = await failure(null, teamId);
  if (!category) return result(null, teamId, 'analytics_area_owner', true);
  const diagnostic: ResponsibilityDefaultFailure = {
    workspace_id: workspaceId,
    managed_system_id: managedSystemId,
    workflow: args.workflow,
    responsibility: args.workflow === 'task_request' ? 'reviewer' : 'owner',
    rule: 'analytics_area_owner',
    category,
  };
  if (category === 'missing') missingFailures.push(diagnostic);
  else await recordResponsibilityDefaultFailure(tx, diagnostic);
  for (const missing of missingFailures) await recordResponsibilityDefaultFailure(tx, missing);
  return result(null, null, 'workspace_fallback_queue', false);
}
