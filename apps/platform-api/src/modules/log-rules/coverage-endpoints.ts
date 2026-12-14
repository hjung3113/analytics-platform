// The coverage reads (#1494 R-d, design log-rules §3.3/§5.2) as menu-dispatch declarations on the `log-rules` menu:
// `logRules.coverage` (one model, optionally one software version) and `logRules.coverageSummary` (state counts for a
// list of models). Read right `platform:view`; the current actor also passes the knowledge object visibility rule. Unknown model / software, or one of another workspace, answers `ok`
// with `data: null` (the dispatch has no not_found). Nothing is written and no rule body exists to return.

import type { EndpointResult } from '../menu-dispatch/index.js';
import {
  markTypedHandler,
  type EndpointHandlerArgs,
  type MenuEndpointDeclaration,
  type WithWireInput,
} from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import {
  DECLARED_REF_CAP,
  coverageParams,
  coverageSummaryParams,
  modelOptionParams,
  softwareOptionParams,
} from './domain/coverage-params.js';
import { sortRequirements } from './domain/coverage.js';
import type { LogRulesContributionDeps } from './deps.js';
import { computeModelCoverage } from './coverage-service.js';
import { LOG_RULES_MENU_ID } from './menu.js';
import { loadCoverageCatalog } from './repositories/coverage-read.js';

type Actor = { actor_id: string; workspace_id: string };

function declareRead<
  const Id extends string,
  Key extends string,
  Input,
  Parsed,
  Result extends EndpointResult<unknown, 'ok'>,
>(
  deps: LogRulesContributionDeps,
  id: Id,
  contract: WithWireInput<{
    keys: readonly Key[];
    parse: (params: Record<string, unknown>) => { ok: true; value: Parsed } | { ok: false; message: string };
  }, Input>,
  run: (actor: Actor, params: Parsed) => Promise<Result>,
) {
  const declarationSpec = {
    id,
    menuId: LOG_RULES_MENU_ID,
    paramKeys: contract.keys,
    permission: 'platform:view',
    requiresScope: false,
    context: {},
    mergeTimeDomain: false,
  } as const;
  return {
    spec: declarationSpec as WithWireInput<typeof declarationSpec, Input>,
    authorize: (actor, tx) => holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate(params: Record<string, unknown>) {
      const parsed = contract.parse(params);
      return parsed.ok ? { ok: true as const } : parsed;
    },
    async handle(args: EndpointHandlerArgs) {
      const parsed = contract.parse(args.params);
      if (!parsed.ok) return { outcome: 'error' as const, data: null, message: parsed.message };
      return run(args.actor, parsed.value);
    },
  } satisfies MenuEndpointDeclaration<Result['data'] | null>;
}

export function coverageEndpoints(deps: LogRulesContributionDeps) {
  const knowledge = { knowledge: deps.knowledgeLookup };
  return [
    markTypedHandler(declareRead(deps, 'logRules.coverage', coverageParams, async (actor, q) => {
      // One transaction: the catalog snapshot and the model-locked spec read; the single lock is taken last.
      const result = await deps.db.transaction((tx) => computeModelCoverage(knowledge, tx, actor.workspace_id, q.modelId, q.softwareId, actor.actor_id));
      if (!result.computable) {
        if (result.reason === 'model_unknown') return { outcome: 'ok' as const, data: null };
        return { outcome: 'ok' as const, data: result };
      }
      const sorted = sortRequirements(result.requirements);
      const rows = sorted.slice(q.page * q.pageSize, (q.page + 1) * q.pageSize).map((r) => ({
        key: r.key,
        state: r.state,
        declaredCount: r.declaredBy.length,
        declaredBy: r.declaredBy.slice(0, DECLARED_REF_CAP),
      }));
      return {
        outcome: 'ok' as const,
        data: {
          computable: true as const,
          specPin: result.specPin,
          coverageDigest: result.coverageDigest,
          counts: result.counts,
          ruleSetRevisions: result.ruleSetRevisions,
          rows,
          total: sorted.length,
          page: q.page,
          pageSize: q.pageSize,
        },
      };
    })),
    // Picker options (#1496 R-f): ids and display text of models / software versions, paged and searchable. `platform:view`
    // like every log-knowledge read with object visibility applied; an unknown or hidden model answers an empty list.
    markTypedHandler(declareRead(deps, 'logRules.modelOptions', modelOptionParams, async (actor, q) => {
      const { rows, total } = await deps.knowledgeLookup.listModels(deps.db, actor.workspace_id, q, actor.actor_id);
      return {
        outcome: 'ok' as const,
        data: {
          rows: rows.map((row) => ({
            id: row.id,
            code: row.code,
            name: row.name,
            active: row.active,
            vendorName: row.vendorName,
          })),
          total,
          page: q.page,
          pageSize: q.pageSize,
        },
      };
    })),
    markTypedHandler(declareRead(deps, 'logRules.softwareOptions', softwareOptionParams, async (actor, modelId) => {
      const rows = await deps.knowledgeLookup.listSoftware(deps.db, actor.workspace_id, modelId, actor.actor_id);
      return {
        outcome: 'ok' as const,
        data: {
          rows: rows.map((row) => ({
            id: row.id,
            versionLabel: row.versionLabel,
            name: row.name,
            active: row.active,
          })),
        },
      };
    })),
    markTypedHandler(declareRead(deps, 'logRules.coverageSummary', coverageSummaryParams, async (actor, modelIds) => {
      // The catalog is read once; each model is then read on the pool handle so its model lock lives only for that
      // model's own transaction (no lock held while waiting for the next: two summaries cannot deadlock).
      const catalog = await loadCoverageCatalog(deps.db, actor.workspace_id);
      const rows = [];
      for (const modelId of modelIds) {
        const result = await computeModelCoverage(knowledge, deps.db, actor.workspace_id, modelId, null, actor.actor_id, catalog);
        rows.push(
          result.computable
            ? { modelId, computable: true as const, counts: result.counts, coverageDigest: result.coverageDigest }
            : { modelId, computable: false as const, reason: result.reason },
        );
      }
      return { outcome: 'ok' as const, data: { rows } };
    })),
  ] as const;
}
