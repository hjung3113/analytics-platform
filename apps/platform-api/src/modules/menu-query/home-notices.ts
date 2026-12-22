// `home.notices` as a menu-dispatch declaration (ADR-0095 §1, #1106). Behaviour is the one the route
// had before the registry: no Context key, one param `targetScopeId` (string or null), the endpoint's
// own `notice:view` (data access, not the Home menu's `platform:view`, Q5), then the notice read.
// Every other endpoint id is an `error`, not a proxy to a fake.

import type { Db } from '../../db/client.js';
import { CORE_AUDIT_EVENTS, createAuditService } from '../core/audit/index.js';
import type { EndpointResult } from '../menu-dispatch/index.js';
import {
  markTypedHandler,
  type EndpointHandlerArgs,
  type MenuDispatchContribution,
  type MenuEndpointDeclaration,
  type WithWireInput,
} from '../menu-dispatch/types.js';
import type { CheckService } from '../permissions/check-service.js';
import { createPlatformNoticeService } from '../platform-notices/index.js';
import { holdsPlatformPermission, type PlatformActor } from '../platform-port/permissions.js';
import { unsafeText } from '../../lib/text-safety.js';

export const HOME_NOTICES_ENDPOINT = 'home.notices';

export interface HomeNoticesDeps {
  db: Db;
  checkService: CheckService;
  now?: () => Date;
}

type Fail = { ok: false; message: string };
type ReadParams<Key extends string, Value> = {
  keys: readonly Key[];
  parse: (params: Record<string, unknown>) => { ok: true; value: Value } | Fail;
};

/** Check the key list against the phantom wire type and return the original parser unchanged. */
function readParams<Input>() {
  return <Key extends keyof Input & string, Value>(
    contract: ReadParams<Key, Value> & (Exclude<keyof Input, Key> extends never ? unknown : never),
  ): WithWireInput<ReadParams<Key, Value>, Input> => contract;
}

type HomeNoticesWire = { targetScopeId: string | null };

const homeNoticesParams = readParams<HomeNoticesWire>()({
  keys: ['targetScopeId'] as const,
  parse: (params) => {
    const target = params.targetScopeId;
    return target !== null && (typeof target !== 'string' || unsafeText(target))
      ? { ok: false, message: 'targetScopeId must be a string or null' }
      : { ok: true, value: { targetScopeId: target } };
  },
});

function declareRead<
  const Id extends string,
  Key extends string,
  Input,
  Parsed,
  Result extends EndpointResult<unknown, 'ok' | 'empty'>,
>(
  deps: HomeNoticesDeps,
  id: Id,
  contract: WithWireInput<ReadParams<Key, Parsed>, Input>,
  run: (actor: PlatformActor, params: Parsed) => Promise<Result>,
) {
  const declarationSpec = {
    id,
    menuId: 'home',
    paramKeys: contract.keys,
    permission: 'notice:view',
    requiresScope: false,
    context: {},
    mergeTimeDomain: false,
  } as const;
  return {
    spec: declarationSpec as WithWireInput<typeof declarationSpec, Input>,
    authorize: (actor, tx) =>
      holdsPlatformPermission(deps.checkService, actor, 'notice:view', tx ? { tx } : {}),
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

export function homeNoticesContribution(deps: HomeNoticesDeps) {
  const notices = createPlatformNoticeService({
    db: deps.db,
    checkService: deps.checkService,
    audit: createAuditService(CORE_AUDIT_EVENTS),
    ...(deps.now ? { now: deps.now } : {}),
  });
  return {
    endpoints: [
      markTypedHandler(declareRead(deps, HOME_NOTICES_ENDPOINT, homeNoticesParams, (actor, params) =>
        notices.homeNotices(actor, params.targetScopeId),
      )),
    ] as const,
  } satisfies MenuDispatchContribution;
}
