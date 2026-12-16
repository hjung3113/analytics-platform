// Read side of the catalog import staging (#1195 a): `logKnowledge.importDetail`, one job with a page of its rows.
// Menu right `platform:view` like the other reads; the handler also requires `knowledge.catalog.import`
// (`forbidden` envelope of the query engine otherwise). The outcome set has no `not_found`: an unknown job and
// another workspace's job answer the same `error` with `data: null` and message `not_found`.

import { markTypedHandler, type MenuEndpointDeclaration, type ParamsJudgment } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import { importAuthorizer, UUID_PATTERN } from './import-actions.js';
import type { LogKnowledgeDeps } from './deps.js';
import { LOG_KNOWLEDGE_MENU_ID } from './catalog-menu.js';
import type { CatalogFilterFieldSpec, FilterCondition } from '../../lib/list-params/catalog-filters.js';
import { parseListParams } from '../../lib/list-params/list-params.js';
import { APPLY_STATUSES } from './domain/import-apply.js';
import { IMPORT_PLAN_STATES } from './domain/import-plan.js';
import { applyCounts } from './repositories/import-apply-repo.js';
import { type ImportJob, getVisibleJob, listRows } from './repositories/import-repo.js';
import { viewerOf } from './repositories/access-visibility.js';

export const IMPORT_ROW_SORT_IDS = ['rowNo'] as const;
export const IMPORT_ROW_FILTER_SPECS = {
  planState: { ops: ['in', 'notIn'], multiple: true, cell: 'scalar', values: 'enum', allowed: IMPORT_PLAN_STATES },
  applyStatus: { ops: ['in', 'notIn'], multiple: true, cell: 'scalar', values: 'enum', allowed: APPLY_STATUSES },
} as const satisfies Record<string, CatalogFilterFieldSpec>;

const PARAM_KEYS = ['jobId', 'page', 'pageSize', 'sorting', 'filters'] as const;

function judge(params: Record<string, unknown>) {
  if (typeof params.jobId !== 'string' || !UUID_PATTERN.test(params.jobId)) {
    return { ok: false as const, message: 'jobId must be a uuid string' };
  }
  const rest = Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'jobId'));
  const parsed = parseListParams(rest, IMPORT_ROW_SORT_IDS, IMPORT_ROW_FILTER_SPECS);
  return parsed.ok ? { ok: true as const, jobId: params.jobId, query: parsed.value } : parsed;
}

/** The job as the screen sees it: no seal hash, no internal generation. */
const publicJob = ({ validationGeneration: _g, applyPass: _p, sealedPlanHash: _s, ...rest }: ImportJob) => rest;

function asFilter<State extends string>(filter: FilterCondition | undefined, allowed: readonly State[]) {
  if (!filter || (filter.op !== 'in' && filter.op !== 'notIn')) return null;
  // The generic list parser has checked this vocabulary and returns string arrays.
  const values = filter.values;
  const vocabulary: readonly string[] = allowed;
  if (!values.every((value): value is State => vocabulary.includes(value))) {
    throw new Error('importDetail: validated filter contains an unsupported value');
  }
  return { op: filter.op, values };
}

export function importEndpoints(deps: LogKnowledgeDeps) {
  const authorizeImport = importAuthorizer(deps.checkService);
  return [
    markTypedHandler({
      spec: {
        id: 'logKnowledge.importDetail' as const,
        menuId: LOG_KNOWLEDGE_MENU_ID,
        paramKeys: PARAM_KEYS,
        permission: 'platform:view',
        requiresScope: false,
        context: {},
        mergeTimeDomain: false,
      },
      authorize: (actor, tx) =>
        holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
      validate(params): ParamsJudgment {
        const judged = judge(params);
        return judged.ok ? { ok: true } : judged;
      },
      async handle({ actor, params }) {
        const judged = judge(params);
        if (!judged.ok) return { outcome: 'error' as const, data: null, message: judged.message };
        if (!(await authorizeImport(actor, deps.db))) {
          return { outcome: 'forbidden' as const, data: null, message: 'No permission knowledge.catalog.import' };
        }
        const ws = actor.workspace_id;
        const job = await getVisibleJob(deps.db, viewerOf(actor), judged.jobId);
        if (!job) return { outcome: 'error' as const, data: null, message: 'not_found' };
        const page = await listRows(deps.db, ws, job.id, job.validationGeneration, {
          page: judged.query.page,
          pageSize: judged.query.pageSize,
          planStates: asFilter(judged.query.conditions.planState, IMPORT_ROW_FILTER_SPECS.planState.allowed),
          applyStatuses: asFilter(judged.query.conditions.applyStatus, IMPORT_ROW_FILTER_SPECS.applyStatus.allowed),
          desc: judged.query.sorting[0]?.desc ?? false,
        });
        const counts = await applyCounts(deps.db, ws, job.id, job.applyPass);
        return { outcome: 'ok' as const, data: { job: publicJob(job), rows: page.rows, total: page.total, applyCounts: counts } };
      },
    } satisfies MenuEndpointDeclaration),
  ];
}
