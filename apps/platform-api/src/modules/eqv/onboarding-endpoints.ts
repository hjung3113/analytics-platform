// The Onboarding reads (#1658, ADR-0139). Right: the module permission `eqv:view` (capability `eqv.view`), like the Studio reads. `requiresScope: false`, no Context, no time
// domain. Every param is validated; an unknown or hidden target answers `empty`, the same for a missing equipment and for an equipment whose
// Hub model the actor cannot see. Documents are re-validated on the way out and a stored row that fails is "not found" plus a log line (ids only).
import { bindingsFileSchema, mappingVersionSchema, observedInventorySchema, validateBindings, verifyMappingHash } from '@eqv/core';

import type { Db } from '../../db/client.js';
import type { EndpointResult } from '../menu-dispatch/index.js';
import {
  markTypedHandler,
  type EndpointHandlerArgs,
  type MenuEndpointDeclaration,
  type WithWireInput,
} from '../menu-dispatch/types.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import { type EqvDeps, eqvAuthorize } from './authorize.js';
import { bundledTemplateRows } from './domain/bundled-templates.js';
import type { MappingScopeRef } from './domain/mapping-checks.js';
import {
  aliasRulesParams,
  baselineInventoryParams,
  equipmentParams,
  mappingVersionParams,
  noParams,
  observedInventoryParams,
  typeDictionaryParams,
} from './domain/read-params.js';
import { windowHashOf } from './domain/window-checks.js';
import { EQV_ONBOARDING_MENU_ID, EQV_VIEW_CAPABILITY, EQV_VIEW_PERMISSION } from './menu.js';
import { buildFleetRows } from './onboarding-fleet.js';
import { equipmentScope, scopeAddressable, type ModelLookup } from './onboarding-scope.js';
import * as read from './repositories/onboarding-read.js';
import * as windowRead from './repositories/window-read.js';

const empty = () => ({ outcome: 'empty' as const, data: null });
function found<T>(data: T | null) {
  return data === null ? empty() : { outcome: 'ok' as const, data };
}

/** The newest-first list holds at most this many Mapping Versions. */
export const MAPPING_VERSION_LIST_MAX = 500;

export interface OnboardingDeps extends EqvDeps {
  db: Db;
  knowledgeLookup: ModelLookup;
  log?: (message: string) => void;
}

function declareRead<
  const Id extends string,
  Key extends string,
  Input,
  Parsed,
  Result extends EndpointResult<unknown, 'ok' | 'empty'>,
>(
  deps: OnboardingDeps,
  id: Id,
  contract: WithWireInput<{
    keys: readonly Key[];
    parse: (params: Record<string, unknown>) => { ok: true; value: Parsed } | { ok: false; message: string };
  }, Input>,
  run: (args: { workspaceId: string; actor: PlatformActor; params: Parsed }) => Promise<Result>,
) {
  const declarationSpec = {
    id,
    menuId: EQV_ONBOARDING_MENU_ID,
    paramKeys: contract.keys,
    permission: EQV_VIEW_PERMISSION,
    requiresScope: false,
    context: {},
    mergeTimeDomain: false,
  } as const;
  return {
    spec: declarationSpec as WithWireInput<typeof declarationSpec, Input>,
    authorize: eqvAuthorize(deps, EQV_VIEW_CAPABILITY),
    validate(params: Record<string, unknown>) {
      const parsed = contract.parse(params);
      return parsed.ok ? { ok: true as const } : parsed;
    },
    async handle(args: EndpointHandlerArgs) {
      const parsed = contract.parse(args.params);
      if (!parsed.ok) return { outcome: 'error' as const, data: null, message: parsed.message };
      return run({ workspaceId: args.actor.workspace_id, actor: args.actor, params: parsed.value });
    },
  } satisfies MenuEndpointDeclaration<Result['data'] | null>;
}

export function onboardingEndpoints(deps: OnboardingDeps) {
  const log = deps.log ?? ((m: string) => console.error(m));

  /** Runs `body` only for an equipment the actor can address. */
  function withEquipment<P extends { equipmentId: string }, Result extends EndpointResult<unknown, 'ok' | 'empty'>>(
    body: (a: { workspaceId: string; equipmentId: string; params: P }) => Promise<Result>,
  ) {
    return async ({ workspaceId, actor, params }: { workspaceId: string; actor: PlatformActor; params: P }) => {
      const { equipmentId } = params;
      if (!(await equipmentScope(deps.db, deps.knowledgeLookup, actor, equipmentId))) return empty();
      return body({ workspaceId, equipmentId, params });
    };
  }

  const readScoped = <Scope extends MappingScopeRef>(get: (ws: string, scope: Scope) => Promise<{ document: unknown; version: number } | null>) =>
    async ({ workspaceId, actor, params }: { workspaceId: string; actor: PlatformActor; params: Scope }) => {
      if (!(await scopeAddressable(deps.db, deps.knowledgeLookup, actor, params))) return empty();
      const row = await get(workspaceId, params);
      // The alias_rules and type_dictionary CHECKs require a JSON object.
      return found(row ? { document: row.document as Record<string, unknown>, version: String(row.version) } : null);
    };

  return [
    markTypedHandler(declareRead(deps, 'eqv.aliasRules', aliasRulesParams, readScoped((ws, scope) => read.getAliasRulesRow(deps.db, ws, scope)))),
    markTypedHandler(declareRead(deps, 'eqv.typeDictionary', typeDictionaryParams, readScoped((ws, scope) => read.getTypeDictionaryRow(deps.db, ws, scope)))),
    markTypedHandler(declareRead(deps, 'eqv.equipmentScopes', equipmentParams, async ({ actor, params }) =>
      found(await equipmentScope(deps.db, deps.knowledgeLookup, actor, params.equipmentId)),
    )),
    markTypedHandler(declareRead(
      deps,
      'eqv.mappingVersions',
      equipmentParams,
      withEquipment(async ({ workspaceId, equipmentId }) => ({
        outcome: 'ok' as const,
        data: { rows: await read.listMappingVersions(deps.db, workspaceId, equipmentId, MAPPING_VERSION_LIST_MAX) },
      })),
    )),
    markTypedHandler(declareRead(
      deps,
      'eqv.mappingVersion',
      mappingVersionParams,
      withEquipment(async ({ workspaceId, equipmentId, params }) => {
        const row = await read.getMappingVersionRow(deps.db, workspaceId, equipmentId, params.hash);
        if (!row) return empty();
        const parsed = mappingVersionSchema.safeParse(row.document);
        if (!parsed.success || parsed.data.hash !== row.hash || !(await verifyMappingHash(parsed.data))) {
          log(`eqv mapping read: stored Mapping Version ${row.hash} of ${equipmentId} failed its hash check in workspace ${workspaceId}`);
          return empty();
        }
        return { outcome: 'ok' as const, data: { layoutRevision: row.layoutRevision, publishedAt: row.publishedAt.toISOString(), document: parsed.data } };
      }),
    )),
    markTypedHandler(declareRead(
      deps,
      'eqv.bindings',
      equipmentParams,
      withEquipment(async ({ workspaceId, equipmentId }) => {
        const rows = await read.listBindingRows(deps.db, workspaceId, equipmentId);
        const file = {
          schemaVersion: '0.4' as const,
          equipmentId,
          bindings: rows.map((r) => ({
            layoutId: r.layoutId,
            mappingHash: r.mappingHash,
            layoutRevision: r.layoutRevision,
            effectiveFrom: r.effectiveFrom,
            ...(r.effectiveTo === null ? {} : { effectiveTo: r.effectiveTo }),
          })),
        };
        const checked = validateBindings(file);
        if (!checked.ok || !bindingsFileSchema.safeParse(file).success) {
          log(`eqv bindings read: stored Bindings of ${equipmentId} failed validation in workspace ${workspaceId}`);
          return empty();
        }
        // The version is the row count: the same number `publishMapping` compares.
        return { outcome: 'ok' as const, data: { document: checked.file, version: String(rows.length) } };
      }),
    )),
    markTypedHandler(declareRead(
      deps,
      'eqv.baselineInventory',
      baselineInventoryParams,
      withEquipment(async ({ workspaceId, equipmentId, params }) => {
        const row = await read.getBaselineRow(deps.db, workspaceId, equipmentId, params.mappingHash);
        if (!row) return empty();
        const parsed = observedInventorySchema.safeParse(row.document);
        if (!parsed.success) {
          log(`eqv baseline read: stored Baseline of ${equipmentId} (${row.mappingHash}) failed validation in workspace ${workspaceId}`);
          return empty();
        }
        return { outcome: 'ok' as const, data: { document: parsed.data } };
      }),
    )),
    // Sample Window·Fleet PR: the four reads the menu declared as pending. Same permission and rules as the reads above.
    markTypedHandler(declareRead(deps, 'eqv.fleet', noParams, async ({ actor }) => ({
      outcome: 'ok' as const,
      data: { rows: await buildFleetRows({ db: deps.db, knowledgeLookup: deps.knowledgeLookup, log }, actor) },
    }))),
    markTypedHandler(declareRead(
      deps,
      'eqv.sampleWindows',
      equipmentParams,
      withEquipment(async ({ workspaceId, equipmentId }) => ({
        outcome: 'ok' as const,
        data: { rows: await windowRead.listWindowRows(deps.db, workspaceId, equipmentId) },
      })),
    )),
    markTypedHandler(declareRead(
      deps,
      'eqv.observedInventory',
      observedInventoryParams,
      withEquipment(async ({ workspaceId, equipmentId, params }) => {
        const row = await windowRead.getWindowRow(deps.db, workspaceId, equipmentId, windowHashOf(params.windowHash));
        if (!row) return empty();
        const parsed = observedInventorySchema.safeParse(row.inventory);
        if (!parsed.success) {
          log(`eqv window read: stored Inventory of ${equipmentId} (${row.hash}) failed validation in workspace ${workspaceId}`);
          return empty();
        }
        return { outcome: 'ok' as const, data: parsed.data };
      }),
    )),
    markTypedHandler(declareRead(deps, 'eqv.bundledTemplates', noParams, async () => ({ outcome: 'ok' as const, data: { rows: bundledTemplateRows() } }))),
  ] as const;
}
