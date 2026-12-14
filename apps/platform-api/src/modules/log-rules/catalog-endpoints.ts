// The catalog reads (#1492 R-b, design log-rules §5.2) as menu-dispatch declarations: RuleSets, one RuleSet's Revision
// history, the Rule page, one Rule and the catalog status. Same read right and workspace rule as the other direct list menus
// (`platform:view`, `requiresScope: false`, the workspace is the session actor's, never a param). The dispatch outcome set
// has no `not_found`, so an unknown or other-workspace id answers `ok` with `data: null`. The reads write nothing and
// hold no rule body: only identifiers, short display text, support levels and declared targets (verbatim).

import type { EndpointResult } from '../menu-dispatch/index.js';
import {
  markTypedHandler,
  type EndpointHandlerArgs,
  type MenuEndpointDeclaration,
  type WithWireInput,
} from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import {
  catalogStatusParams,
  ruleDetailParams,
  ruleParams,
  ruleSetDetailParams,
  ruleSetParams,
} from './domain/catalog-params.js';
import type { LogRulesReadDeps } from './deps.js';
import { LOG_RULES_MENU_ID } from './menu.js';
import { getCatalogStatus, getRuleDetail, getRuleSetDetail, listRuleSets, listRules } from './repositories/catalog-read.js';

type Actor = { actor_id: string; workspace_id: string };

function declareRead<
  const Id extends string,
  Key extends string,
  Input,
  Parsed,
  Result extends EndpointResult<unknown, 'ok'>,
>(
  deps: LogRulesReadDeps,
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

export function catalogEndpoints(deps: LogRulesReadDeps) {
  return [
    markTypedHandler(declareRead(deps, 'logRules.ruleSets', ruleSetParams, async (actor, q) => ({
      outcome: 'ok' as const,
      data: await listRuleSets(deps.db, { ...q, workspaceId: actor.workspace_id }),
    }))),
    markTypedHandler(declareRead(deps, 'logRules.ruleSetDetail', ruleSetDetailParams, async (actor, ruleSetKey) => ({
      outcome: 'ok' as const,
      data: await getRuleSetDetail(deps.db, actor.workspace_id, ruleSetKey),
    }))),
    markTypedHandler(declareRead(deps, 'logRules.rules', ruleParams, async (actor, q) => ({
      outcome: 'ok' as const,
      data: await listRules(deps.db, { ...q, workspaceId: actor.workspace_id }),
    }))),
    markTypedHandler(declareRead(deps, 'logRules.ruleDetail', ruleDetailParams, async (actor, q) => ({
      outcome: 'ok' as const,
      data: await getRuleDetail(deps.db, actor.workspace_id, q),
    }))),
    markTypedHandler(declareRead(deps, 'logRules.catalogStatus', catalogStatusParams, async (actor) => ({
      outcome: 'ok' as const,
      data: await getCatalogStatus(deps.db, actor.workspace_id),
    }))),
  ] as const;
}
