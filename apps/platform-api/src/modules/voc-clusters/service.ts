import type {
  AddVocClusterMemberRequest,
  ApplyVocClusterPublicUpdateRequest,
  CreateVocClusterRequest,
  ListSameManagedSystemCandidatePeersResponse,
  ListVocClustersResponse,
  UpdateVocClusterRequest,
  VocClusterDto,
  VocClusterMemberDto,
  VocClusterPublicUpdateCandidateRequest,
  VocClusterPublicUpdateOutcome,
  RoleLevel,
} from '@ap/feature-shared';
import { lockRecoveryCommand } from '../../db/recovery-command-lock.js';
import type { RecoveryRecorder } from '../dashboard/recorder.js';

import type { Db } from '../../db/client.js';
import { HttpError } from '../../lib/errors.js';
import { decodeListCursor, encodeListCursor } from '../../lib/list-cursor.js';
import type { AuditService } from '../core/audit/audit-service.js';
import type { VocClusterAuditEvent } from './audit-events.js';
import type { IdempotencyService } from '../core/idempotency/idempotency-service.js';
import {
  actorFindingReadScope,
  checkFindingManage,
  isFindingInReadScope,
} from '../findings/authorization.js';
import { lockManagedSystem } from '../managed-systems/index.js';
import type { CapabilityRowsReader, CheckService } from '../permissions/check-service.js';
import { actorEffectiveScope, actorReadScope, inReporterArm } from '../voc/authorization.js';
import type { ConversationService } from '../voc/conversation-service.js';
import { type Scope, isVocVisibleToActor, selectVocForUpdate } from '../voc/index.js';
import { createVocClusterConversion } from './conversion.js';
import {
  type CreatedFindingForClusterRow,
  type VocClusterMemberRow,
  type VocClusterRow,
  deleteVocClusterMember,
  findVocClusterById,
  insertVocCluster,
  insertVocClusterMember,
  isAssignableClusterOwner,
  listCreatedFindingsForClusters,
  listSameManagedSystemCandidatePeers,
  listVocClusterMembers,
  listVocClusterMembersForClusters,
  countVocClusters,
  listVocClustersByWorkspace,
  lockVocClusterById,
  updateVocCluster,
} from './repo.js';

export interface VocClustersActor {
  actor_id: string;
  workspace_id: string;
  role_level: RoleLevel;
}

export interface VocClustersServiceDeps {
  recoveryRecorder?: RecoveryRecorder;
  db: Db;
  auditService: AuditService<VocClusterAuditEvent | 'entity_link.created' | 'entity_link.detached'>;
  checkService: CheckService;
  idempotencyService: IdempotencyService;
  postPublicUpdate?: ConversationService['postPublicUpdate'];
}

function memberToDto(row: VocClusterMemberRow): VocClusterMemberDto {
  return {
    voc_id: row.voc_id,
    added_by: row.added_by,
    added_at: row.added_at.toISOString(),
    ...(row.display_id !== undefined ? { display_id: row.display_id } : {}),
    ...(row.title !== undefined ? { title: row.title } : {}),
    ...(row.severity !== undefined ? { severity: row.severity } : {}),
    ...(row.reporter_facing_status !== undefined
      ? { reporter_facing_status: row.reporter_facing_status }
      : {}),
  };
}

function linkedFindingToDto(
  row: CreatedFindingForClusterRow,
): NonNullable<VocClusterDto['linked_findings']>[number] {
  return {
    id: row.id,
    display_id: row.display_id,
    status: row.status,
  };
}

function clusterToDto(
  row: VocClusterRow,
  members?: VocClusterMemberRow[],
  linkedFindings?: CreatedFindingForClusterRow[],
): VocClusterDto {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    display_id: row.display_id,
    title: row.title,
    summary: row.summary,
    severity: row.severity,
    confidence: row.confidence,
    rationale: row.rationale,
    owner_user_id: row.owner_user_id,
    status: row.status,
    primary_managed_system_id: row.primary_managed_system_id,
    created_by: row.created_by,
    confirmed_by: row.confirmed_by,
    confirmed_at: row.confirmed_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    member_count: row.member_count,
    ...(members !== undefined ? { members: members.map(memberToDto) } : {}),
    ...(linkedFindings !== undefined
      ? { linked_findings: linkedFindings.map(linkedFindingToDto) }
      : {}),
  };
}

async function canReadCluster(
  deps: Pick<VocClustersServiceDeps, 'db'>,
  actor: VocClustersActor,
  managedSystemId: string,
): Promise<boolean> {
  return isFindingInReadScope(
    await actorFindingReadScope(deps.db, actor, { requireElevatedRole: true }),
    managedSystemId,
  );
}

async function canManageCluster(
  deps: Pick<VocClustersServiceDeps, 'checkService'>,
  actor: VocClustersActor,
  managedSystemId: string,
  options?: Parameters<VocClustersServiceDeps['checkService']['checkCapability']>[3],
): Promise<boolean> {
  const decision = await checkFindingManage(
    deps.checkService,
    actor,
    managedSystemId,
    { requireElevatedRole: true },
    options,
  );
  return decision.allow;
}

// #696: a row the caller reported without voc.read/voc.triage on its Managed System is in the
// reporter arm; its operator-only `severity` is dropped (the key, not nulled).
function isReporterArmRow(
  effectiveScope: Scope,
  actorId: string,
  row: { reporter_id?: string; primary_managed_system_id?: string },
): boolean {
  return (
    row.primary_managed_system_id !== undefined &&
    inReporterArm({
      isReporter: row.reporter_id === actorId,
      effectiveScope,
      managedSystemId: row.primary_managed_system_id,
    })
  );
}

export function isAuthorizedMember(
  readScope: Scope,
  actorId: string,
  member: Pick<VocClusterMemberRow, 'archived_at' | 'primary_managed_system_id' | 'reporter_id'>,
  clusterManagedSystemId: string,
): boolean {
  return (
    member.archived_at === null &&
    member.primary_managed_system_id === clusterManagedSystemId &&
    member.reporter_id !== undefined &&
    isVocVisibleToActor(readScope, actorId, {
      primary_managed_system_id: member.primary_managed_system_id,
      reporter_id: member.reporter_id,
    })
  );
}

function authorizedMembers(
  readScope: Scope,
  actorId: string,
  members: VocClusterMemberRow[],
  clusterManagedSystemId: string,
): VocClusterMemberRow[] {
  return members.filter((member) =>
    isAuthorizedMember(readScope, actorId, member, clusterManagedSystemId),
  );
}

async function authorizedMembersByCluster(
  deps: Pick<VocClustersServiceDeps, 'db'>,
  actor: VocClustersActor,
  readScope: Scope,
  clusters: VocClusterRow[],
): Promise<Map<string, VocClusterMemberRow[]>> {
  const visibleByCluster = new Map<string, VocClusterMemberRow[]>();
  for (const cluster of clusters) visibleByCluster.set(cluster.id, []);
  if (clusters.length === 0) return visibleByCluster;

  const members = await listVocClusterMembersForClusters(deps.db, {
    clusterIds: clusters.map((cluster) => cluster.id),
  });
  const clusterManagedSystemById = new Map(
    clusters.map((cluster) => [cluster.id, cluster.primary_managed_system_id]),
  );
  for (const member of members) {
    const clusterManagedSystemId = clusterManagedSystemById.get(member.cluster_id);
    if (
      clusterManagedSystemId !== undefined &&
      isAuthorizedMember(readScope, actor.actor_id, member, clusterManagedSystemId)
    )
      visibleByCluster.get(member.cluster_id)?.push(member);
  }
  return visibleByCluster;
}

export function createVocClustersService(deps: VocClustersServiceDeps) {
  async function createCluster(args: {
    actor: VocClustersActor;
    input: CreateVocClusterRequest;
  }): Promise<{ status: number; body: VocClusterDto }> {
    return deps.db.transaction(async (tx) => {
      const ms = await lockManagedSystem(
        tx,
        args.actor.workspace_id,
        args.input.primary_managed_system_id,
      );
      if (!ms) throw new HttpError('not_found.record', 'managed system not found');
      if (ms.archived_at !== null) {
        throw new HttpError('conflict.parent_archived', 'managed system archived', {
          fields: [{ path: ['primary_managed_system_id'], code: 'parent_archived' }],
        });
      }

      const canManage = await canManageCluster(deps, args.actor, ms.id, { tx });
      if (!canManage) {
        throw new HttpError('permission.denied', 'finding.manage capability required');
      }

      if (
        args.input.owner_user_id !== undefined &&
        args.input.owner_user_id !== null &&
        !(await isAssignableClusterOwner(tx, {
          workspaceId: args.actor.workspace_id,
          actorId: args.input.owner_user_id,
        }))
      ) {
        throw new HttpError('validation.failed', 'owner_user_id is not an assignable user', {
          fields: [{ path: ['owner_user_id'], code: 'invalid' }],
        });
      }

      const row = await insertVocCluster(tx, {
        workspaceId: args.actor.workspace_id,
        title: args.input.title,
        summary: args.input.summary ?? null,
        severity: args.input.severity ?? null,
        confidence: args.input.confidence ?? null,
        rationale: args.input.rationale ?? null,
        ownerUserId: args.input.owner_user_id ?? null,
        primaryManagedSystemId: ms.id,
        createdBy: args.actor.actor_id,
      });
      await deps.auditService.record(tx, {
        workspace_id: args.actor.workspace_id,
        actor_id: args.actor.actor_id,
        event_type: 'voc_cluster_created',
        subject_type: 'voc_cluster',
        subject_id: row.id,
        summary: 'VOC cluster created',
        detail: {
          voc_cluster_id: row.id,
          primary_managed_system_id: row.primary_managed_system_id,
          title: row.title,
          summary_present: row.summary !== null,
          status: row.status,
        },
      });
      return { status: 201, body: clusterToDto(row) };
    });
  }

  function assertClusterListRole(actor: VocClustersActor) {
    if (actor.role_level !== 'admin' && actor.role_level !== 'developer') {
      throw new HttpError('permission.denied', 'finding.read capability required');
    }
  }

  async function countClusters({ actor, managedSystemId }: { actor: VocClustersActor; managedSystemId?: string }, readRows?: CapabilityRowsReader) {
    assertClusterListRole(actor);
    const scope = await actorFindingReadScope(deps.db, actor, { requireElevatedRole: true }, readRows);
    return countVocClusters(deps.db, { workspaceId: actor.workspace_id, scope, ...(managedSystemId === undefined ? {} : { managedSystemId }) });
  }

  async function listClusters(args: {
    actor: VocClustersActor;
    managedSystemId?: string;
  }): Promise<ListVocClustersResponse> {
    assertClusterListRole(args.actor);
    const rows = await listVocClustersByWorkspace(deps.db, {
      workspaceId: args.actor.workspace_id,
      ...(args.managedSystemId !== undefined ? { managedSystemId: args.managedSystemId } : {}),
    });
    const findingReadScope = await actorFindingReadScope(deps.db, args.actor, {
      requireElevatedRole: true,
    });
    const readableRows = rows.filter((row) =>
      isFindingInReadScope(findingReadScope, row.primary_managed_system_id),
    );
    const readScope = await actorReadScope(deps.db, args.actor);
    const membersByCluster = await authorizedMembersByCluster(
      deps,
      args.actor,
      readScope,
      readableRows,
    );
    const linkedFindings = await listCreatedFindingsForClusters(deps.db, {
      workspaceId: args.actor.workspace_id,
      clusterIds: readableRows.map((row) => row.id),
      findingReadScope,
    });
    const linkedFindingsByClusterId = new Map<string, CreatedFindingForClusterRow[]>();
    for (const finding of linkedFindings) {
      const existing = linkedFindingsByClusterId.get(finding.cluster_id) ?? [];
      existing.push(finding);
      linkedFindingsByClusterId.set(finding.cluster_id, existing);
    }
    return {
      items: readableRows.map((row) =>
        clusterToDto(
          {
            ...row,
            member_count: membersByCluster.get(row.id)?.length ?? 0,
          },
          undefined,
          linkedFindingsByClusterId.get(row.id) ?? [],
        ),
      ),
    };
  }

  async function getCluster(args: {
    actor: VocClustersActor;
    clusterId: string;
  }): Promise<VocClusterDto> {
    const row = await findVocClusterById(deps.db, {
      workspaceId: args.actor.workspace_id,
      clusterId: args.clusterId,
    });
    if (!row) throw new HttpError('not_found.record', 'voc cluster not found');
    const readable = await canReadCluster(deps, args.actor, row.primary_managed_system_id);
    if (!readable) throw new HttpError('not_found.record', 'voc cluster not found');
    const readScope = await actorReadScope(deps.db, args.actor);
    const members = authorizedMembers(
      readScope,
      args.actor.actor_id,
      await listVocClusterMembers(deps.db, { clusterId: row.id }),
      row.primary_managed_system_id,
    );
    const effectiveScope = await actorEffectiveScope(deps.db, args.actor);
    const projectedMembers = members.map((member) => {
      if (!isReporterArmRow(effectiveScope, args.actor.actor_id, member)) return member;
      const { severity: _hidden, ...rest } = member;
      return rest;
    });
    const findingReadScope = await actorFindingReadScope(deps.db, args.actor, {
      requireElevatedRole: true,
    });
    const linkedFindings = await listCreatedFindingsForClusters(deps.db, {
      workspaceId: args.actor.workspace_id,
      clusterIds: [row.id],
      findingReadScope,
    });
    return clusterToDto({ ...row, member_count: members.length }, projectedMembers, linkedFindings);
  }

  async function listCandidatePeers(args: {
    actor: VocClustersActor;
    clusterId: string;
    q?: string;
    limit: number;
    cursor?: string;
  }): Promise<ListSameManagedSystemCandidatePeersResponse> {
    const cursor = args.cursor === undefined ? undefined : decodeListCursor(args.cursor);
    const cluster = await findVocClusterById(deps.db, {
      workspaceId: args.actor.workspace_id,
      clusterId: args.clusterId,
    });
    if (!cluster) throw new HttpError('not_found.record', 'voc cluster not found');
    if (!(await canReadCluster(deps, args.actor, cluster.primary_managed_system_id))) {
      throw new HttpError('not_found.record', 'voc cluster not found');
    }

    const readScope = await actorReadScope(deps.db, args.actor);
    const rows = await listSameManagedSystemCandidatePeers(deps.db, {
      workspaceId: args.actor.workspace_id,
      clusterId: cluster.id,
      primaryManagedSystemId: cluster.primary_managed_system_id,
      readScope,
      actorId: args.actor.actor_id,
      limit: args.limit,
      ...(args.q === undefined ? {} : { q: args.q }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    const effectiveScope = await actorEffectiveScope(deps.db, args.actor);
    const hasMore = rows.length > args.limit;
    const pageRows = rows.slice(0, args.limit);
    const last = pageRows.at(-1);

    return {
      candidate_basis: 'same_managed_system_active_voc',
      candidates: pageRows.map((candidate) => ({
        voc_id: candidate.voc_id,
        display_id: candidate.display_id,
        title: candidate.title,
        ...(isReporterArmRow(effectiveScope, args.actor.actor_id, {
          reporter_id: candidate.reporter_id,
          primary_managed_system_id: cluster.primary_managed_system_id,
        })
          ? {}
          : { severity: candidate.severity }),
        reporter_facing_status: candidate.reporter_facing_status,
      })),
      page: {
        has_more: hasMore,
        ...(hasMore && last
          ? { cursor: encodeListCursor({ timestamp: last.cursor_timestamp, id: last.voc_id }) }
          : {}),
      },
    };
  }

  async function updateCluster(args: {
    actor: VocClustersActor;
    clusterId: string;
    input: UpdateVocClusterRequest;
  }): Promise<{ status: number; body: VocClusterDto }> {
    return deps.db.transaction(async (tx) => {
      const cluster = await lockVocClusterById(tx, {
        workspaceId: args.actor.workspace_id,
        clusterId: args.clusterId,
      });
      if (!cluster) throw new HttpError('not_found.record', 'voc cluster not found');

      const canManage = await canManageCluster(
        deps,
        args.actor,
        cluster.primary_managed_system_id,
        { tx },
      );
      if (!canManage) {
        throw new HttpError('permission.denied', 'finding.manage capability required');
      }

      if (
        args.input.owner_user_id !== undefined &&
        args.input.owner_user_id !== null &&
        !(await isAssignableClusterOwner(tx, {
          workspaceId: args.actor.workspace_id,
          actorId: args.input.owner_user_id,
        }))
      ) {
        throw new HttpError('validation.failed', 'owner_user_id is not an assignable user', {
          fields: [{ path: ['owner_user_id'], code: 'invalid' }],
        });
      }

      const confirmsNow = cluster.status === 'draft' && args.input.status === 'confirmed';

      const updated = await updateVocCluster(tx, {
        workspaceId: args.actor.workspace_id,
        clusterId: cluster.id,
        ...(args.input.title !== undefined ? { title: args.input.title } : {}),
        ...(args.input.summary !== undefined ? { summary: args.input.summary } : {}),
        ...(args.input.severity !== undefined ? { severity: args.input.severity } : {}),
        ...(args.input.confidence !== undefined ? { confidence: args.input.confidence } : {}),
        ...(args.input.rationale !== undefined ? { rationale: args.input.rationale } : {}),
        ...(args.input.owner_user_id !== undefined
          ? { ownerUserId: args.input.owner_user_id }
          : {}),
        ...(args.input.status !== undefined ? { status: args.input.status } : {}),
        ...(confirmsNow ? { confirmedBy: args.actor.actor_id } : {}),
      });
      const changes: Partial<{
        title: { from: string; to: string };
        summary: { from: string | null; to: string | null };
        severity: { from: VocClusterRow['severity']; to: VocClusterRow['severity'] };
        confidence: { from: VocClusterRow['confidence']; to: VocClusterRow['confidence'] };
        rationale: { from: string | null; to: string | null };
        owner_user_id: { from: string | null; to: string | null };
        status: { from: VocClusterRow['status']; to: VocClusterRow['status'] };
        confirmed_by: { from: string | null; to: string | null };
        confirmed_at: { from: string | null; to: string | null };
      }> = {};
      if (cluster.title !== updated.title) {
        changes.title = { from: cluster.title, to: updated.title };
      }
      if (cluster.summary !== updated.summary) {
        changes.summary = { from: cluster.summary, to: updated.summary };
      }
      if (cluster.severity !== updated.severity) {
        changes.severity = { from: cluster.severity, to: updated.severity };
      }
      if (cluster.confidence !== updated.confidence) {
        changes.confidence = { from: cluster.confidence, to: updated.confidence };
      }
      if (cluster.rationale !== updated.rationale) {
        changes.rationale = { from: cluster.rationale, to: updated.rationale };
      }
      if (cluster.owner_user_id !== updated.owner_user_id) {
        changes.owner_user_id = { from: cluster.owner_user_id, to: updated.owner_user_id };
      }
      if (cluster.status !== updated.status) {
        changes.status = { from: cluster.status, to: updated.status };
      }
      if (cluster.confirmed_by !== updated.confirmed_by) {
        changes.confirmed_by = { from: cluster.confirmed_by, to: updated.confirmed_by };
      }
      if (cluster.confirmed_at?.getTime() !== updated.confirmed_at?.getTime()) {
        changes.confirmed_at = {
          from: cluster.confirmed_at?.toISOString() ?? null,
          to: updated.confirmed_at?.toISOString() ?? null,
        };
      }
      if (Object.keys(changes).length > 0) {
        await deps.auditService.record(tx, {
          workspace_id: args.actor.workspace_id,
          actor_id: args.actor.actor_id,
          event_type: 'voc_cluster_updated',
          subject_type: 'voc_cluster',
          subject_id: cluster.id,
          summary: 'VOC cluster updated',
          detail: {
            voc_cluster_id: cluster.id,
            primary_managed_system_id: updated.primary_managed_system_id,
            changes,
          },
        });
      }
      const readScope = await actorReadScope(tx, args.actor);
      const visibleMembers = authorizedMembers(
        readScope,
        args.actor.actor_id,
        await listVocClusterMembers(tx, { clusterId: cluster.id }),
        cluster.primary_managed_system_id,
      );
      return {
        status: 200,
        body: clusterToDto({ ...updated, member_count: visibleMembers.length }),
      };
    });
  }

  async function addMember(args: {
    actor: VocClustersActor;
    clusterId: string;
    input: AddVocClusterMemberRequest;
  }): Promise<{ status: number; body: VocClusterMemberDto }> {
    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, args.actor.workspace_id);
      const cluster = await lockVocClusterById(tx, {
        workspaceId: args.actor.workspace_id,
        clusterId: args.clusterId,
      });
      if (!cluster) throw new HttpError('not_found.record', 'voc cluster not found');

      const canManage = await canManageCluster(
        deps,
        args.actor,
        cluster.primary_managed_system_id,
        { tx },
      );
      if (!canManage) {
        throw new HttpError('permission.denied', 'finding.manage capability required');
      }

      const voc = await selectVocForUpdate(tx, args.actor.workspace_id, args.input.voc_id);
      if (!voc || voc.archivedAt !== null) throw new HttpError('not_found.record', 'voc not found');
      const readScope = await actorReadScope(tx, args.actor);
      const sourceReadable = isAuthorizedMember(
        readScope,
        args.actor.actor_id,
        {
          primary_managed_system_id: voc.primaryManagedSystemId,
          reporter_id: voc.reporterId,
          archived_at: voc.archivedAt,
        },
        voc.primaryManagedSystemId,
      );
      if (!sourceReadable) throw new HttpError('not_found.record', 'voc not found');
      if (voc.primaryManagedSystemId !== cluster.primary_managed_system_id) {
        throw new HttpError('validation.failed', 'voc is outside cluster managed system', {
          fields: [{ path: ['voc_id'], code: 'out_of_scope' }],
        });
      }

      const recovery = await deps.recoveryRecorder?.capture(tx, args.actor.workspace_id, [
        { type: 'voc', id: voc.id },
      ]);
      const result = await insertVocClusterMember(tx, {
        clusterId: cluster.id,
        vocId: voc.id,
        addedBy: args.actor.actor_id,
      });

      if (result.inserted) {
        await deps.auditService.record(tx, {
          workspace_id: args.actor.workspace_id,
          actor_id: args.actor.actor_id,
          event_type: 'voc_cluster_member_added',
          subject_type: 'voc_cluster',
          subject_id: cluster.id,
          summary: 'VOC added to cluster',
          detail: {
            voc_cluster_id: cluster.id,
            voc_id: voc.id,
            primary_managed_system_id: cluster.primary_managed_system_id,
          },
        });
      }

      if (recovery)
        await deps.recoveryRecorder?.finish(
          tx,
          recovery,
          args.actor.actor_id,
          'voc_cluster_member_added',
        );
      return { status: result.inserted ? 201 : 200, body: memberToDto(result.row) };
    });
  }

  async function removeMember(args: {
    actor: VocClustersActor;
    clusterId: string;
    vocId: string;
  }): Promise<{ status: 204; body: null }> {
    return deps.db.transaction(async (tx) => {
      await lockRecoveryCommand(tx, args.actor.workspace_id);
      const cluster = await lockVocClusterById(tx, {
        workspaceId: args.actor.workspace_id,
        clusterId: args.clusterId,
      });
      if (!cluster) throw new HttpError('not_found.record', 'voc cluster not found');

      const canManage = await canManageCluster(
        deps,
        args.actor,
        cluster.primary_managed_system_id,
        { tx },
      );
      if (!canManage) {
        throw new HttpError('permission.denied', 'finding.manage capability required');
      }

      const membershipAndVoc = (await listVocClusterMembers(tx, { clusterId: cluster.id })).find(
        (member) => member.voc_id === args.vocId,
      );
      const readScope = await actorReadScope(tx, args.actor);
      if (
        !membershipAndVoc ||
        !isAuthorizedMember(
          readScope,
          args.actor.actor_id,
          membershipAndVoc,
          cluster.primary_managed_system_id,
        )
      ) {
        throw new HttpError('not_found.record', 'voc cluster member not found');
      }

      const recovery = await deps.recoveryRecorder?.capture(tx, args.actor.workspace_id, [
        { type: 'voc', id: args.vocId },
      ]);
      const deleted = await deleteVocClusterMember(tx, {
        clusterId: cluster.id,
        vocId: args.vocId,
      });
      if (!deleted) throw new HttpError('not_found.record', 'voc cluster member not found');

      await deps.auditService.record(tx, {
        workspace_id: args.actor.workspace_id,
        actor_id: args.actor.actor_id,
        event_type: 'voc_cluster_member_removed',
        subject_type: 'voc_cluster',
        subject_id: cluster.id,
        summary: 'VOC removed from cluster',
        detail: {
          voc_cluster_id: cluster.id,
          voc_id: args.vocId,
          primary_managed_system_id: cluster.primary_managed_system_id,
        },
      });

      if (recovery)
        await deps.recoveryRecorder?.finish(
          tx,
          recovery,
          args.actor.actor_id,
          'voc_cluster_member_removed',
        );
      return { status: 204, body: null };
    });
  }

  async function createPublicUpdateCandidate(args: {
    actor: VocClustersActor;
    clusterId: string;
    input: VocClusterPublicUpdateCandidateRequest;
  }) {
    const cluster = await findVocClusterById(deps.db, {
      workspaceId: args.actor.workspace_id,
      clusterId: args.clusterId,
    });
    if (!cluster) throw new HttpError('not_found.record', 'voc cluster not found');
    if (!(await canManageCluster(deps, args.actor, cluster.primary_managed_system_id))) {
      throw new HttpError('permission.denied', 'finding.manage capability required');
    }
    return { candidate: args.input };
  }

  async function applyPublicUpdateCandidate(args: {
    actor: VocClustersActor;
    clusterId: string;
    input: ApplyVocClusterPublicUpdateRequest;
  }): Promise<{ outcomes: VocClusterPublicUpdateOutcome[] }> {
    const postPublicUpdate = deps.postPublicUpdate;
    if (!postPublicUpdate) throw new Error('postPublicUpdate dependency is not configured');
    const cluster = await findVocClusterById(deps.db, {
      workspaceId: args.actor.workspace_id,
      clusterId: args.clusterId,
    });
    if (!cluster) throw new HttpError('not_found.record', 'voc cluster not found');
    if (!(await canManageCluster(deps, args.actor, cluster.primary_managed_system_id))) {
      throw new HttpError('permission.denied', 'finding.manage capability required');
    }
    const readScope = await actorReadScope(deps.db, args.actor);
    const members = authorizedMembers(
      readScope,
      args.actor.actor_id,
      await listVocClusterMembers(deps.db, { clusterId: cluster.id }),
      cluster.primary_managed_system_id,
    );
    const visibleIds = new Set(members.map((member) => member.voc_id));
    const outcomes: VocClusterPublicUpdateOutcome[] = [];
    for (const vocId of [...new Set(args.input.voc_ids)]) {
      if (!visibleIds.has(vocId)) {
        outcomes.push({ voc_id: vocId, status: 'skipped', reason: 'not_found' });
        continue;
      }
      try {
        await deps.db.transaction(async (tx) => {
          await lockRecoveryCommand(tx, args.actor.workspace_id);
          await postPublicUpdate({
            tx,
            actor: args.actor,
            vocId,
            input: args.input.public_update,
          });
        });
        outcomes.push({ voc_id: vocId, status: 'applied' });
      } catch (error) {
        if (error instanceof HttpError) {
          outcomes.push({ voc_id: vocId, status: 'skipped', reason: error.code });
          continue;
        }
        throw error;
      }
    }
    return { outcomes };
  }

  return {
    createCluster,
    listClusters,
    countClusters,
    getCluster,
    listCandidatePeers,
    updateCluster,
    addMember,
    removeMember,
    createPublicUpdateCandidate,
    applyPublicUpdateCandidate,
    ...createVocClusterConversion(deps, canManageCluster, isAuthorizedMember),
  };
}

export type VocClustersService = ReturnType<typeof createVocClustersService>;
