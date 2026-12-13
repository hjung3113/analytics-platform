// The eqv reads as menu-dispatch declarations (#1645, ADR-0135). Right: `eqv:view` (capability `eqv.view`, Admin through the module
// bypass). `requiresScope: false` and no site-bound Context: real-server Site Scope is enforced by the capability alone until #1087.
// The workspace is the session actor's, never a param. `eqv.topview-context` and `eqv.topview-events` are step 9's.
import type { Db } from '../../db/client.js';
import { type Viewer, viewerOf } from '../log-knowledge/index.js';
import type { EndpointResult } from '../menu-dispatch/index.js';
import {
  markTypedHandler,
  type EndpointHandlerArgs,
  type MenuEndpointDeclaration,
  type ParamsJudgment,
  type UntypedEndpointResult,
  type WithWireInput,
} from '../menu-dispatch/types.js';
import { type EqvDeps, eqvAuthorize } from './authorize.js';
import { isLayoutId } from './domain/layout-checks.js';
import { layoutIdParams, layoutRevisionParams, noParams } from './domain/read-params.js';
import { EQV_FOCUS_MENU_ID, EQV_STUDIO_MENU_ID, EQV_VIEW_CAPABILITY, EQV_VIEW_PERMISSION } from './menu.js';
import * as read from './repositories/eqv-read.js';

type Params = Record<string, unknown>;
const bad = (message: string): ParamsJudgment => ({ ok: false, message });

function found<T>(data: T | null) {
  return data === null
    ? { outcome: 'empty' as const, data: null }
    : { outcome: 'ok' as const, data };
}

function declareRead<
  const Id extends string,
  const MenuId extends string,
  Key extends string,
  Input,
  Parsed,
  Result extends EndpointResult<unknown, 'ok' | 'empty'>,
>(
  deps: EqvDeps & { db: Db },
  id: Id,
  menuId: MenuId,
  contract: WithWireInput<{
    keys: readonly Key[];
    parse: (params: Params) => { ok: true; value: Parsed } | { ok: false; message: string };
  }, Input>,
  run: (workspaceId: string, params: Parsed, viewer: Viewer) => Promise<Result>,
) {
  const declarationSpec = {
    id,
    menuId,
    paramKeys: contract.keys,
    permission: EQV_VIEW_PERMISSION,
    requiresScope: false,
    context: {},
    mergeTimeDomain: false,
  } as const;
  return {
    spec: declarationSpec as WithWireInput<typeof declarationSpec, Input>,
    authorize: eqvAuthorize(deps, EQV_VIEW_CAPABILITY),
    validate(params: Params) {
      const parsed = contract.parse(params);
      return parsed.ok ? { ok: true as const } : parsed;
    },
    async handle(args: EndpointHandlerArgs) {
      const parsed = contract.parse(args.params);
      if (!parsed.ok) return { outcome: 'error' as const, data: null, message: parsed.message };
      return run(args.actor.workspace_id, parsed.value, viewerOf(args.actor));
    },
  } satisfies MenuEndpointDeclaration<Result['data'] | null>;
}

function declareLegacy<const Id extends string, const MenuId extends string, const Key extends string>(
  deps: EqvDeps & { db: Db },
  id: Id,
  menuId: MenuId,
  paramKeys: readonly Key[],
  validate: (params: Params) => ParamsJudgment,
  run: (workspaceId: string, params: Params, viewer: Viewer) => Promise<UntypedEndpointResult>,
) {
  return {
    spec: { id, menuId, paramKeys, permission: EQV_VIEW_PERMISSION, requiresScope: false, context: {}, mergeTimeDomain: false } as const,
    authorize: eqvAuthorize(deps, EQV_VIEW_CAPABILITY),
    validate,
    handle: async (args: EndpointHandlerArgs): Promise<UntypedEndpointResult> => run(args.actor.workspace_id, args.params, viewerOf(args.actor)),
  } satisfies MenuEndpointDeclaration;
}

export function eqvEndpoints(deps: EqvDeps & { db: Db }) {
  const S = EQV_STUDIO_MENU_ID;
  return [
    markTypedHandler(declareRead(deps, 'eqv.layouts', S, noParams, async (ws) => ({ outcome: 'ok' as const, data: { rows: await read.listDrafts(deps.db, ws) } }))),
    markTypedHandler(declareRead(deps, 'eqv.layoutDraft', S, layoutIdParams, async (ws, p) => found(await read.getDraft(deps.db, ws, p.layoutId)))),
    markTypedHandler(declareRead(deps, 'eqv.layoutRevisions', S, layoutIdParams, async (ws, p) => ({
      outcome: 'ok' as const,
      data: { rows: await read.listRevisions(deps.db, ws, p.layoutId) },
    }))),
    markTypedHandler(declareRead(deps, 'eqv.layoutRevision', S, layoutRevisionParams, async (ws, p) => found(await read.getRevision(deps.db, ws, p.layoutId, p.revision)))),
    markTypedHandler(declareRead(deps, 'eqv.templates', S, noParams, async (ws) => ({ outcome: 'ok' as const, data: { rows: await read.listTemplates(deps.db, ws) } }))),
    // Left untyped on the legacy list: `getTemplate` spreads the full table row (`workspaceId`, `createdBy`), disagreeing with `TemplateRead`.
    declareLegacy(
      deps,
      'eqv.template',
      S,
      ['templateId'] as const,
      (p) => (isLayoutId(p.templateId) ? { ok: true } : bad('templateId must be a template id')),
      async (ws, p) => found(await read.getTemplate(deps.db, ws, String(p.templateId))),
    ),
    markTypedHandler(declareRead(deps, 'eqv.equipment-options', EQV_FOCUS_MENU_ID, noParams, async (_ws, _p, viewer) => ({
      outcome: 'ok' as const,
      data: { options: await read.equipmentOptions(deps.db, viewer) },
    }))),
  ] as const;
}
