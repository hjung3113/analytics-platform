// Read side of the log lifecycle (#1444 c): `log_lifecycle.*` tables plus a direct read join on `knowledge.*` for the
// model list (documented in 02 §Approved cross-module surfaces; writes validate through the log-knowledge port). Every
// statement is scoped to the session's workspace. Nothing here writes.

import type { DevelopmentEventKind, OpenProjectStage, ProjectKind, ProjectStage, RoundStatus } from '@ap/feature-shared/enums';
import { type SQL, and, asc, count, desc, eq, exists, ilike, inArray, isNotNull, isNull, like, not, notInArray, or, sql } from 'drizzle-orm';
import { type AnyPgColumn, alias } from 'drizzle-orm/pg-core';

import { actors } from '../../../db/schema/core.js';
import { equipmentModels, modelProcesses, processCategories, softwareVersions, vendors } from '../../../db/schema/knowledge.js';
import { developmentEvents, developmentProjects, roundEvidenceRefs, validationRounds } from '../../../db/schema/log-lifecycle.js';
import type { Tx } from '../../../db/tx.js';
import type { FilterCondition } from '../../../lib/list-params/catalog-filters.js';
import type { ListQuery, Page } from '../../../lib/list-params/types.js';
import { escapeLikePattern } from '../../../lib/sql-like.js';
import { latestParentAttachmentActivitySql } from '../../attachments/index.js';
import { type Viewer, ref, visibleModelSql, visibleSoftwareSql, toCodeKey } from '../../log-knowledge/index.js';
import type { EventQuery } from '../domain/lifecycle-params.js';
import { canSetStage, reopenTarget, STAGES } from '../domain/stage-transitions.js';
import { stageBeforeLastCancel } from './lifecycle-write.js';

import { projectVisibleSql, roundVisibleSql } from './access-visibility.js';

const iso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();

const p = developmentProjects;
const r = validationRounds;
const m = equipmentModels;

export interface ModelRow {
  id: string;
  code: string;
  name: string;
  active: boolean;
  version: string;
  vendorId: string;
  vendorName: string;
  processes: { id: string; name: string }[];
  createdAt: string;
  updatedAt: string;
  validation: string;
  pendingRequests: number;
  gateDecision: string | null;
  /** Open project, or latest closed project when includeClosedProjects is opted into; null = none. */
  project: {
    projectId: string;
    stage: ProjectStage;
    kind: ProjectKind;
    ownerActorId: string;
    latestRound: { id: string; seq: number; status: RoundStatus } | null;
  } | null;
}

const order = (expr: SQL | AnyPgColumn, descending: boolean): SQL => (descending ? desc(expr) : asc(expr));
const orderNullsLast = (expr: SQL, descending: boolean): SQL => (descending ? sql`${expr} desc nulls last` : sql`${expr} asc nulls last`);

/** Single server discriminator for Round-scoped project events, shared by visibility, redaction, history and activity rank. */
const ROUND_SCOPED_PROJECT_EVENT_KINDS = ['round_logs_opened', 'round_log_file_deleted', 'result_sent'] as const satisfies readonly DevelopmentEventKind[];
const isRoundScopedProjectEventSql = (kind: SQL | AnyPgColumn): SQL =>
  sql`${kind} in (${sql.join(ROUND_SCOPED_PROJECT_EVENT_KINDS.map((k) => sql`${k}`), sql`, `)})`;

/** Visibility predicate shared by `listProjectEvents` and `projectActivitySql` so hidden SW or Round events stay unobservable. */
function visibleProjectEventSql(
  viewer: Viewer,
  cols: { workspaceId: SQL; projectId: SQL; kind: SQL; before: SQL; after: SQL },
): SQL {
  const roundScoped = isRoundScopedProjectEventSql(cols.kind);
  return sql`(
    ((${cols.before}->>'softwareId') is null or ${visibleSoftwareSql(viewer, sql`(${cols.before}->>'softwareId')::uuid`)})
    and ((${cols.after}->>'softwareId') is null or ${visibleSoftwareSql(viewer, sql`(${cols.after}->>'softwareId')::uuid`)})
    and (${cols.kind} <> 'gate_decided' or exists (
      select 1 from log_lifecycle.gate_decision event_gd
      join log_lifecycle.validation_round event_r on event_r.workspace_id = event_gd.workspace_id and event_r.id = event_gd.round_id
      where event_gd.workspace_id = ${cols.workspaceId} and event_r.project_id = ${cols.projectId}
        and event_gd.id::text = ${cols.after}->>'gateDecisionId' and ${roundVisibleSql(viewer, sql`event_r.id`)}
    ))
    and (not (${roundScoped}) or exists (
      select 1 from log_lifecycle.validation_round logs_round
      where logs_round.workspace_id = ${cols.workspaceId} and logs_round.project_id = ${cols.projectId}
        and logs_round.id::text = ${cols.after}->>'roundId' and ${roundVisibleSql(viewer, sql`logs_round.id`)}
    ))
  )`;
}

/**
 * Latest write timestamp visible to `viewer` for the selected development project `p` (null when the model has no
 * selected project). Every child branch applies the same Round/software/issue visibility predicates as the detail reads,
 * so hidden activity cannot be observed through list order. Reading never touches these timestamps.
 */
function projectActivitySql(viewer: Viewer): SQL<Date | null> {
  const projectWs = ref(p.workspaceId);
  const projectId = ref(p.id);
  const projectCreatedAt = ref(p.createdAt);
  const visibleEvent = visibleProjectEventSql(viewer, {
    workspaceId: sql`act_e.workspace_id`,
    projectId: sql`act_e.project_id`,
    kind: sql`act_e.kind`,
    before: sql`act_e.before`,
    after: sql`act_e.after`,
  });
  return sql<Date | null>`case when ${projectId} is null then null else greatest(
    ${projectCreatedAt},
    (select max(act_e.at) from log_lifecycle.development_event act_e
      where act_e.workspace_id = ${projectWs} and act_e.project_id = ${projectId} and ${visibleEvent}),
    ${latestParentAttachmentActivitySql(projectWs, 'development_project', projectId)},
    (select max(greatest(
      act_r.created_at,
      act_r.updated_at,
      ${latestParentAttachmentActivitySql(sql`act_r.workspace_id`, 'validation_round', sql`act_r.id`)},
      (select max(act_gd.at) from log_lifecycle.gate_decision act_gd
        where act_gd.workspace_id = act_r.workspace_id and act_gd.round_id = act_r.id),
      (select max(act_er.at) from log_lifecycle.round_evidence_ref act_er
        where act_er.workspace_id = act_r.workspace_id and act_er.round_id = act_r.id),
      (select max(act_rc.created_at) from log_lifecycle.round_comment act_rc
        where act_rc.workspace_id = act_r.workspace_id and act_rc.round_id = act_r.id),
      (select max(greatest(
        act_q.created_at,
        act_q.updated_at,
        act_q.ended_at,
        (select max(greatest(
          act_a.started_at,
          act_a.ended_at,
          (select max(act_op.created_at) from log_lifecycle.attempt_opinion act_op
            where act_op.workspace_id = act_a.workspace_id and act_op.attempt_id = act_a.id),
          (select max(act_dg.created_at) from log_lifecycle.attempt_diagnostic act_dg
            where act_dg.workspace_id = act_a.workspace_id and act_dg.attempt_id = act_a.id)
        )) from log_lifecycle.execution_attempt act_a
          where act_a.workspace_id = act_q.workspace_id and act_a.request_id = act_q.id),
        (select max(act_vs.recorded_at) from log_lifecycle.vf_review_snapshot act_vs
          where act_vs.workspace_id = act_q.workspace_id and act_vs.request_id = act_q.id),
        (select max(act_vd.recorded_at) from log_lifecycle.vf_item_decision act_vd
          where act_vd.workspace_id = act_q.workspace_id and act_vd.request_id = act_q.id),
        (select max(greatest(act_vf.created_at, act_vf.cancelled_at)) from log_lifecycle.vf_followup_request act_vf
          where act_vf.workspace_id = act_q.workspace_id and act_vf.request_id = act_q.id),
        (select max(act_vl.created_at) from log_lifecycle.vf_item_issue_link act_vl
          join log_lifecycle.validation_issue act_vli
            on act_vli.workspace_id = act_vl.workspace_id and act_vli.id = act_vl.issue_id
          where act_vl.workspace_id = act_q.workspace_id and act_vl.request_id = act_q.id
            and act_vli.project_id = ${projectId}
            and ${roundVisibleSql(viewer, sql`act_vli.first_round_id`)})
      )) from log_lifecycle.execution_request act_q
        where act_q.workspace_id = act_r.workspace_id and act_q.round_id = act_r.id)
    )) from log_lifecycle.validation_round act_r
      where act_r.workspace_id = ${projectWs} and act_r.project_id = ${projectId}
        and ${roundVisibleSql(viewer, sql`act_r.id`)}),
    (select max(greatest(
      act_i.created_at,
      (select max(greatest(
        act_o.created_at,
        (select max(act_oe.created_at) from log_lifecycle.validation_issue_evidence_ref act_oe
          where act_oe.workspace_id = act_o.workspace_id and act_oe.occurrence_id = act_o.id)
      )) from log_lifecycle.validation_issue_occurrence act_o
        where act_o.workspace_id = act_i.workspace_id and act_o.issue_id = act_i.id
          and ${roundVisibleSql(viewer, sql`act_o.round_id`)}),
      (select max(act_ic.created_at) from log_lifecycle.validation_issue_comment act_ic
        where act_ic.workspace_id = act_i.workspace_id and act_ic.issue_id = act_i.id),
      (select max(act_ie.created_at) from log_lifecycle.validation_issue_event act_ie
        where act_ie.workspace_id = act_i.workspace_id and act_ie.issue_id = act_i.id),
      (select max(act_it.created_at) from log_lifecycle.validation_issue_transition act_it
        where act_it.workspace_id = act_i.workspace_id and act_it.issue_id = act_i.id),
      (select max(act_ia.created_at) from log_lifecycle.validation_issue_attachment_event act_ia
        where act_ia.workspace_id = act_i.workspace_id and act_ia.issue_id = act_i.id)
    )) from log_lifecycle.validation_issue act_i
      where act_i.workspace_id = ${projectWs} and act_i.project_id = ${projectId}
        and ${roundVisibleSql(viewer, sql`act_i.first_round_id`)})
  ) end`;
}

function columnFilter(column: AnyPgColumn, condition: FilterCondition | undefined, as: (v: string) => unknown = (v) => v): SQL | undefined {
  if (!condition) return undefined;
  const values = condition.values.map(as);
  return condition.op === 'notIn' ? notInArray(column, values) : inArray(column, values);
}

/** Stage of the selected project (open by default). Negative operators exclude models without one (ADR-0105). */
function stageFilter(condition: FilterCondition | undefined): SQL | undefined {
  if (!condition) return undefined;
  switch (condition.op) {
    case 'in':
      return columnFilter(p.stage, condition);
    case 'notIn':
      return and(isNotNull(p.id), columnFilter(p.stage, condition));
    case 'isEmpty':
      return isNull(p.id);
    case 'isNotEmpty':
    default:
      return isNotNull(p.id);
  }
}

function processFilter(tx: Tx, condition: FilterCondition | undefined): SQL | undefined {
  if (!condition) return undefined;
  const mapped = (processIds?: readonly string[]) =>
    exists(
      tx
        .select({ one: sql`1` })
        .from(modelProcesses)
        .where(
          and(
            eq(modelProcesses.workspaceId, m.workspaceId),
            eq(modelProcesses.modelId, m.id),
            processIds ? inArray(modelProcesses.processId, [...processIds]) : undefined,
          ),
        ),
    );
  switch (condition.op) {
    case 'in':
      return mapped(condition.values);
    case 'notIn':
      return and(mapped(), not(mapped(condition.values)));
    case 'isEmpty':
      return not(mapped());
    case 'isNotEmpty':
    default:
      return mapped();
  }
}

function textFilter(q: string | null): SQL | undefined {
  if (q === null) return undefined;
  const key = toCodeKey(q);
  if (key === '' && q.trim() === '') return undefined;
  return or(like(m.codeKey, `${escapeLikePattern(key)}%`), ilike(m.name, `%${escapeLikePattern(q.trim())}%`));
}

/** One Round summary for both lists; completed results use the Gate's decisive-attempt ordering. */
function roundValidationSql(workspaceId: SQL, roundId: SQL): SQL<string> {
  const latestRequestState = sql`(select eq.state from log_lifecycle.execution_request eq where eq.workspace_id = ${workspaceId} and eq.round_id = ${roundId} order by eq.created_at desc, eq.id desc limit 1)`;
  const latestVerdict = sql`(select ea.verdict from log_lifecycle.execution_attempt ea join log_lifecycle.execution_request eq on eq.workspace_id = ea.workspace_id and eq.id = ea.request_id where eq.workspace_id = ${workspaceId} and eq.round_id = ${roundId} and ea.outcome = 'succeeded' order by ea.ended_at desc, ea.started_at desc, ea.id desc limit 1)`;
  return sql<string>`case when ${latestRequestState} in ('queued','claimed') then ${latestRequestState} else coalesce(${latestVerdict}, 'none') end`;
}

/** Every knowledge model as a base row with its open project and that project's latest round. */
export async function listModels(tx: Tx, q: ListQuery & { includeClosedProjects?: boolean }, viewer: Viewer): Promise<Page<ModelRow>> {
  // The latest Round alone supplies validation; the human Gate remains a separate axis.
  const latestRoundId = sql`(select lr.id from log_lifecycle.validation_round lr where lr.workspace_id = ${m.workspaceId} and lr.project_id = ${p.id} and ${roundVisibleSql(viewer, sql`lr.id`)} order by lr.seq desc limit 1)`;
  const validation = roundValidationSql(ref(m.workspaceId), latestRoundId);
  const pendingRequests = sql<number>`(select count(*)::int from log_lifecycle.execution_request eq join log_lifecycle.validation_round lr on lr.workspace_id = eq.workspace_id and lr.id = eq.round_id where eq.workspace_id = ${m.workspaceId} and lr.project_id = ${p.id} and ${roundVisibleSql(viewer, sql`lr.id`)} and eq.state in ('queued','claimed'))`;
  const gateDecision = sql<string | null>`(select gd.decision from log_lifecycle.gate_decision gd where gd.workspace_id = ${m.workspaceId} and gd.round_id = ${latestRoundId} order by gd.at desc, gd.id desc limit 1)`;

  const where = and(
    eq(m.workspaceId, q.workspaceId),
    visibleModelSql(viewer, ref(m.id)),
    columnFilter(m.active, q.conditions.active, (v) => v === 'true'),
    columnFilter(m.id, q.conditions.id),
    columnFilter(m.vendorId, q.conditions.vendorId),
    processFilter(tx, q.conditions.processes),
    stageFilter(q.conditions.stage),
    textFilter(q.q),
    q.conditions.validation ? (q.conditions.validation.op === 'notIn' ? notInArray(validation, q.conditions.validation.values) : inArray(validation, q.conditions.validation.values)) : undefined,
  );
  const projectChoice = q.includeClosedProjects
    ? eq(p.id, sql`(select dp.id from ${p} dp where dp.workspace_id = ${m.workspaceId} and dp.model_id = ${m.id} and ${projectVisibleSql(viewer, sql`dp.id`)} order by (dp.stage not in ('completed','cancelled')) desc, dp.created_at desc, dp.id desc limit 1)`)
    : sql`${p.stage} not in ('completed','cancelled')`;
  const round = <Column extends 'id' | 'seq' | 'status'>(column: Column) =>
    sql<(typeof r.$inferSelect)[Column] | null>`(select lr.${sql.raw(column)} from ${r} lr where lr.workspace_id = ${m.workspaceId} and lr.project_id = ${p.id} and ${roundVisibleSql(viewer, sql`lr.id`)} order by lr.seq desc limit 1)`;
  const softwareCount = sql<number>`(select count(*)::int from ${softwareVersions} s where s.workspace_id = ${m.workspaceId} and s.model_id = ${m.id} and s.active and ${visibleSoftwareSql(viewer, sql`s.id`)})`;
  const sortByActivity = q.sorting.some((s) => s.id === 'projectActivity');
  const projectActivity = sortByActivity ? projectActivitySql(viewer) : undefined;
  const sortable: Record<string, SQL | AnyPgColumn> = {
    code: m.codeKey,
    name: m.name,
    vendorName: vendors.name,
    active: m.active,
    softwareCount,
    stage: p.stage,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
  const orderByClauses = [
    ...q.sorting.map((s) =>
      s.id === 'projectActivity'
        ? orderNullsLast(projectActivity as SQL, s.desc)
        : order(sortable[s.id] as SQL | AnyPgColumn, s.desc),
    ),
    ...(sortByActivity && !q.sorting.some((s) => s.id === 'code') ? [asc(m.codeKey)] : []),
    asc(m.id),
  ];
  const rows = await tx
    .select({
      row: m,
      validation, pendingRequests, gateDecision,
      vendorName: vendors.name,
      project: p,
      roundId: round('id'),
      roundSeq: round('seq'),
      roundStatus: round('status'),
    })
    .from(m)
    .innerJoin(vendors, and(eq(vendors.workspaceId, m.workspaceId), eq(vendors.id, m.vendorId)))
    .leftJoin(
      p,
      and(eq(p.workspaceId, m.workspaceId), eq(p.modelId, m.id), projectVisibleSql(viewer, ref(p.id)), projectChoice),
    )
    .where(where)
    // `id` makes every order total, so offset pages neither repeat nor skip rows while rows and grants stay unchanged.
    .orderBy(...orderByClauses)
    .limit(q.pageSize)
    .offset(q.page * q.pageSize);
  const [totalRow] = await tx
    .select({ n: count() })
    .from(m)
    .innerJoin(vendors, and(eq(vendors.workspaceId, m.workspaceId), eq(vendors.id, m.vendorId)))
    .leftJoin(
      p,
      and(eq(p.workspaceId, m.workspaceId), eq(p.modelId, m.id), projectVisibleSql(viewer, ref(p.id)), projectChoice),
    )
    .where(where);
  const ids = rows.map((x) => x.row.id);
  const mapped =
    ids.length === 0
      ? []
      : await tx
          .select({ modelId: modelProcesses.modelId, id: processCategories.id, name: processCategories.name })
          .from(modelProcesses)
          .innerJoin(
            processCategories,
            and(eq(processCategories.workspaceId, modelProcesses.workspaceId), eq(processCategories.id, modelProcesses.processId)),
          )
          .where(and(eq(modelProcesses.workspaceId, q.workspaceId), inArray(modelProcesses.modelId, ids)))
          .orderBy(asc(processCategories.name), asc(processCategories.id));
  return {
    total: Number(totalRow?.n ?? 0),
    rows: rows.map(({ row, vendorName, project, roundId, roundSeq, roundStatus, validation, pendingRequests, gateDecision }) => ({
      id: row.id,
      validation, pendingRequests: Number(pendingRequests), gateDecision,
      code: row.code,
      name: row.name,
      active: row.active,
      version: String(row.rowVersion),
      vendorId: row.vendorId,
      vendorName,
      processes: mapped.filter((x) => x.modelId === row.id).map(({ id, name }) => ({ id, name })),
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
      project: project
        ? {
            projectId: project.id,
            stage: project.stage,
            kind: project.kind,
            ownerActorId: project.ownerActorId,
            latestRound:
              roundId == null || roundStatus == null
                ? null
                : { id: String(roundId), seq: Number(roundSeq), status: roundStatus },
          }
        : null,
    })),
  };
}

export interface ProjectDetail {
  id: string;
  modelId: string;
  model: { code: string; name: string; vendorName: string } | null;
  softwareId: string | null;
  softwareLabel: string | null;
  kind: ProjectKind;
  stage: ProjectStage;
  owner: { id: string; displayName: string };
  targetDate: string | null;
  /** What `projectSetStage` accepts now (never `completed`: that is the Gate's) and what `projectReopen` would restore. */
  nextStages: ProjectStage[];
  reopenTo: OpenProjectStage | null;
  openRound: { id: string; seq: number } | null;
  version: string;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}

/** One project; null when it does not exist in the workspace. */
export async function getProjectDetail(tx: Tx, workspaceId: string, projectId: string, viewer: Viewer): Promise<ProjectDetail | null> {
  const owner = alias(actors, 'owner');
  const [found] = await tx
    .select({ project: p, ownerName: owner.displayName, code: m.code, name: m.name, vendorName: vendors.name, softwareLabel: sql<string | null>`(select s.version_label from ${softwareVersions} s where s.workspace_id = ${p.workspaceId} and s.id = ${p.softwareId})` })
    .from(p)
    .leftJoin(owner, and(eq(owner.id, p.ownerActorId), eq(owner.workspaceId, p.workspaceId)))
    .leftJoin(m, and(eq(m.workspaceId, p.workspaceId), eq(m.id, p.modelId)))
    .leftJoin(vendors, and(eq(vendors.workspaceId, m.workspaceId), eq(vendors.id, m.vendorId)))
    .where(and(eq(p.workspaceId, workspaceId), eq(p.id, projectId), projectVisibleSql(viewer, ref(p.id))))
    .limit(1);
  if (!found) return null;
  const x = found.project;
  const [open] = await tx
    .select({ id: r.id, seq: r.seq })
    .from(r)
    .where(and(eq(r.workspaceId, workspaceId), eq(r.projectId, x.id), eq(r.status, 'open'), roundVisibleSql(viewer, ref(r.id))))
    .limit(1);
  const before = x.stage === 'cancelled' ? await stageBeforeLastCancel(tx, workspaceId, x.id) : null;
  return {
    id: x.id,
    modelId: x.modelId,
    model: found.code === null || found.name === null ? null : { code: found.code, name: found.name, vendorName: found.vendorName ?? '' },
    softwareId: x.softwareId,
    softwareLabel: found.softwareLabel,
    kind: x.kind,
    stage: x.stage,
    owner: { id: x.ownerActorId, displayName: found.ownerName ?? '' },
    targetDate: x.targetDate,
    nextStages: STAGES.filter((to) => canSetStage(x.stage, to) === 'ok'),
    reopenTo: reopenTarget(x.stage, before),
    openRound: open ?? null,
    version: String(x.rowVersion),
    createdBy: x.createdBy,
    createdAt: iso(x.createdAt),
    updatedBy: x.updatedBy,
    updatedAt: iso(x.updatedAt),
  };
}

export interface ProjectEventRow {
  id: string;
  seq: number;
  kind: DevelopmentEventKind;
  actor: { id: string; displayName: string };
  at: string;
  before: unknown;
  after: unknown;
  reason: string | null;
}

type ProjectEventPageRow = { total: number } & ({ id: null } | (
  Omit<ProjectEventRow, 'seq' | 'actor'> & { visible_seq: number; actor_id: string; actor_name: string | null }
));

/** Visible history of one project, newest first, with ordinals assigned before paging. */
export async function listProjectEvents(tx: Tx, workspaceId: string, q: EventQuery, viewer: Viewer): Promise<Page<ProjectEventRow>> {
  const e = developmentEvents;
  const actorAlias = 'event_actor';
  const actor = alias(actors, actorAlias);
  const roundScoped = isRoundScopedProjectEventSql(e.kind);
  const where = and(
    eq(e.workspaceId, workspaceId),
    eq(e.projectId, q.projectId),
    projectVisibleSql(viewer, ref(e.projectId)),
    visibleProjectEventSql(viewer, {
      workspaceId: ref(e.workspaceId),
      projectId: ref(e.projectId),
      kind: ref(e.kind),
      before: ref(e.before),
      after: ref(e.after),
    }),
  );
  // The page and count share one visibility evaluation, including the statement-time grant deadline.
  const { rows } = await tx.execute<ProjectEventPageRow>(sql`
    with visible as materialized (
      select ${e.id}, ${e.seq}, ${e.kind}, ${e.actorId}, ${e.at}, ${e.before}, ${e.reason},
        case when ${roundScoped} then ${e.after} - 'softwareId' else ${e.after} end as "after",
        ${actor.displayName} as actor_name, (row_number() over (order by ${e.seq}))::int as visible_seq
      from ${e}
      left join ${actors} as ${sql.identifier(actorAlias)} on ${actor.id} = ${e.actorId} and ${actor.workspaceId} = ${e.workspaceId}
      where ${where}
    ), totals as (
      select count(*)::int as total from visible
    )
    select totals.total, page.*
    from totals
    left join lateral (
      select * from visible order by seq desc limit ${q.pageSize} offset ${q.page * q.pageSize}
    ) page on true
    order by page.seq desc
  `);
  return {
    total: rows[0]?.total ?? 0,
    rows: rows.flatMap(event => event.id === null ? [] : [{
      id: event.id,
      seq: event.visible_seq,
      kind: event.kind,
      actor: { id: event.actor_id, displayName: event.actor_name ?? '' },
      at: iso(event.at),
      before: event.before,
      after: event.after,
      reason: event.reason,
    }]),
  };
}

export interface RoundSummary {
  validation?: string;
  gateDecision?: string | null;
  id: string;
  projectId: string;
  seq: number;
  stage: OpenProjectStage;
  status: RoundStatus;
  sampleCount: number;
  sampleManifestDigest: string;
  specPin: unknown;
  note: string | null;
  version: string;
  createdBy: string;
  createdAt: string;
  closedBy: string | null;
  closedAt: string | null;
}
/** An evidence location handed to a round (#1474): a body-free pointer with the status the round gave it. */
export interface RoundEvidenceRefRow {
  seq: number;
  fileRef: string;
  line: number;
  fileSha256: string;
  note: string | null;
  status: string;
  originKind: string;
  originId: string;
  handedOffBy: string;
  at: string;
}
export interface RoundDetail extends Omit<RoundSummary, 'sampleCount'> {
  ownerModelId: string | null;
  ownerSoftwareId: string | null;
  /** Files in the user's order (`order` 1..n) and the owner of the source. */
  sampleSet: { files: { fileRef: string; order: number; sha256: string }[]; sourceOwner: string };
  /** Evidence locations handed to this round, newest first (a round holds at most 1000). */
  evidenceRefs: RoundEvidenceRefRow[];
}

type RoundDbRow = typeof validationRounds.$inferSelect;
const filesOf = (row: RoundDbRow) => {
  const set = row.sampleSet as { files?: { fileRef: string; order: number; sha256: string }[]; sourceOwner?: string };
  return { files: [...(set.files ?? [])].sort((a, b) => a.order - b.order), sourceOwner: set.sourceOwner ?? '' };
};
const baseRound = (row: RoundDbRow) => ({
  id: row.id,
  projectId: row.projectId,
  seq: row.seq,
  stage: row.stage,
  status: row.status,
  sampleManifestDigest: row.sampleManifestDigest,
  specPin: row.specPin ?? null,
  note: row.note,
  version: String(row.rowVersion),
  createdBy: row.createdBy,
  createdAt: iso(row.createdAt),
  closedBy: row.closedBy,
  closedAt: row.closedAt ? iso(row.closedAt) : null,
});

/** The rounds of one project, newest first. */
export async function listRounds(tx: Tx, workspaceId: string, projectId: string, viewer: Viewer): Promise<{ rows: RoundSummary[] }> {
  const rows = await tx
    .select({ row: r,
      validation: roundValidationSql(ref(r.workspaceId), ref(r.id)),
      gateDecision: sql<string | null>`(select gd.decision from log_lifecycle.gate_decision gd where gd.workspace_id = ${sql.raw('"validation_round"."workspace_id"')} and gd.round_id = ${sql.raw('"validation_round"."id"')} order by gd.at desc, gd.id desc limit 1)`,
    })
    .from(r)
    .where(and(eq(r.workspaceId, workspaceId), eq(r.projectId, projectId), roundVisibleSql(viewer, ref(r.id))))
    .orderBy(desc(r.seq));
  return { rows: rows.map(({ row, validation, gateDecision }) => ({ ...baseRound(row), sampleCount: filesOf(row).files.length, validation, gateDecision })) };
}

/** One round with its ordered sample list; null when it does not exist in the workspace. */
export async function getRoundDetail(tx: Tx, workspaceId: string, roundId: string, viewer: Viewer): Promise<RoundDetail | null> {
  const [row] = await tx
    .select()
    .from(r)
    .where(and(eq(r.workspaceId, workspaceId), eq(r.id, roundId), roundVisibleSql(viewer, ref(r.id))))
    .limit(1);
  if (!row) return null;
  const refs = await tx
    .select()
    .from(roundEvidenceRefs)
    .where(and(eq(roundEvidenceRefs.workspaceId, workspaceId), eq(roundEvidenceRefs.roundId, roundId)))
    .orderBy(desc(roundEvidenceRefs.seq));
  const evidenceRefs = refs.map((x) => ({
    seq: x.seq,
    fileRef: x.fileRef,
    line: x.line,
    fileSha256: x.fileSha256,
    note: x.note,
    status: x.status,
    originKind: x.originKind,
    originId: x.originId,
    handedOffBy: x.handedOffBy,
    at: iso(x.at),
  }));
  return { ...baseRound(row), ownerModelId: row.ownerModelId, ownerSoftwareId: row.ownerSoftwareId, sampleSet: filesOf(row), evidenceRefs };
}

/** The pinned Source and model binding for a visible Round, without its evidence locations. */
export async function getRoundSourceBinding(tx: Tx, workspaceId: string, roundId: string, viewer: Viewer) {
  const [row] = await tx
    .select()
    .from(r)
    .where(and(eq(r.workspaceId, workspaceId), eq(r.id, roundId), roundVisibleSql(viewer, ref(r.id))))
    .limit(1);
  return row ? { sampleSet: filesOf(row), ownerModelId: row.ownerModelId } : null;
}

/** Whether the round exists in the workspace (the attachment parent reader and the evidence list share it). */
export async function roundInWorkspace(tx: Tx, workspaceId: string, roundId: string, viewer: Viewer): Promise<boolean> {
  const [row] = await tx
    .select({ id: r.id })
    .from(r)
    .where(and(eq(r.workspaceId, workspaceId), eq(r.id, roundId), roundVisibleSql(viewer, ref(r.id))))
    .limit(1);
  return row !== undefined;
}
