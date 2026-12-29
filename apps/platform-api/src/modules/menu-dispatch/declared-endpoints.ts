// Deployment rows become executable declarations here; policy stays in the platform permission
// table and data validation stays with the owner. The real registry still checks all specs and ids.
import {
  type CapabilityRegistry,
  type CheckService,
  capabilitiesOf,
  createCapabilityRegistry,
  declaredCapabilityProblems,
} from '../permissions/check-service.js';
import { holdsPlatformPermission, PLATFORM_PERMISSION_TABLE } from '../platform-port/permissions.js';
import { legacyLimits, DeclarationBundleError, unimplementedEndpointProblems, validateDeclarationBundle, type DeclarationBundle, type DeclarationBundleInput } from './declarations-file.js';
import type { MenuForwarder } from './forwarder.js';
import { connectorFactories as defaultFactories } from './connectors/index.js';
import type { ConnectorFactories, RoutingLog } from './connectors/types.js';
import type { TargetSecrets } from './bundle/secrets.js';
import { validateParamValues } from './binding-values.js';
import { routedBootProblems } from './routing.js';
import { handleRouted } from './routed-handler.js';
import { MAX_ROWS_REASON } from './bundle/validation.js';
import { assertBundleMatchesMenuSnapshot, fillEndpointsFromSnapshot, parseMenuSnapshot, type MenuDeclarationSnapshot } from './menu-snapshot.js';
import type { MenuDispatchContribution, MenuPermissionDeclaration } from './types.js';

/**
 * The check service the declared endpoints judge with. A factory receives the bundle's capability registry (production:
 * `createCheckService({ db, capabilities })`), so the server and this contribution share one registry (ADR-0157 decision 7).
 * A ready service is accepted when the bundle declares no capability, or when it was built from the same registry.
 */
export type DeclaredCheckService = CheckService | ((capabilities: CapabilityRegistry) => CheckService);

/**
 * Assemble loaded bundle data; refuse inconsistent programmatic bundles too, before registration. `snapshot` is the
 * menu declaration snapshot (ADR-0156): required on both assembly paths, so a programmatic bundle meets the same rules;
 * its endpoint rows may be partial and are filled from the snapshot by the same function as the file path (node 1900b).
 */
export function declaredContribution({ bundle: input, snapshot, forwarder, checkService: checkServiceInput, connectorFactories = defaultFactories, targetSecrets, timeoutMs = 27000, log }: {
  bundle: DeclarationBundleInput;
  snapshot: MenuDeclarationSnapshot;
  forwarder?: MenuForwarder;
  checkService: DeclaredCheckService;
  connectorFactories?: ConnectorFactories;
  targetSecrets?: Readonly<Record<string, TargetSecrets>>;
  timeoutMs?: number;
  log?: (entry: RoutingLog) => void;
}): MenuDispatchContribution {
  const declarations = parseMenuSnapshot(snapshot);
  const filled = fillEndpointsFromSnapshot(input.endpoints, declarations);
  if (filled.problems.length > 0) throw new DeclarationBundleError(filled.problems);
  const bundle: DeclarationBundle = { ...input, endpoints: filled.endpoints };
  if (Object.values(bundle.endpointOwners).some((owner) => typeof owner !== 'string')) validateDeclarationBundle(bundle);
  const problems: string[] = [];
  if (!forwarder && Object.values(bundle.endpointOwners).some((owner) => typeof owner === 'string')) problems.push('declared endpoints require a forwarder');
  problems.push(...routedBootProblems(bundle, connectorFactories));
  for (const row of bundle.endpoints) {
    if (new Set(row.kinds).size !== (row.kinds?.length ?? 0)) problems.push(`endpoint ${row.id}: kinds must not contain duplicates`);
    if (row.limits?.maxRows !== undefined && typeof bundle.endpointOwners[row.id] === 'string') problems.push(`endpoint ${row.id}: ${MAX_ROWS_REASON}`);
  }
  if (bundle.actions.length > 0) problems.push('declared actions are refused: writes through a declaration bundle are not implemented (ADR-0148, deferred); the forwarder serves menu-query only');

  problems.push(...unimplementedEndpointProblems(bundle));
  const ids = new Map<string, number>();
  for (const row of bundle.endpoints) ids.set(row.id, (ids.get(row.id) ?? 0) + 1);
  for (const [id, count] of ids) {
    if (count > 1) problems.push(`endpoint ${id}: declared ${count} times`);
  }
  for (const id of Object.keys(bundle.endpointOwners)) {
    if (!ids.has(id)) problems.push(`owner table names endpoint ${id}, which is not declared`);
  }
  // ADR-0157: the bundle's declared capabilities become this contribution's registry (platform ∪ declared). The registry is
  // built only from valid rows; every problem is reported at once.
  const capabilityProblems = declaredCapabilityProblems(bundle.capabilities ?? []);
  if (capabilityProblems.length > 0) throw new DeclarationBundleError(capabilityProblems);
  const capabilities = createCapabilityRegistry(bundle.capabilities ?? []);
  const checkService = typeof checkServiceInput === 'function' ? checkServiceInput(capabilities) : checkServiceInput;
  if (capabilities.declaredList().length > 0 && capabilitiesOf(checkService) !== capabilities) {
    throw new DeclarationBundleError(['declared capabilities require a check service built from the bundle registry']);
  }
  const permissions: MenuPermissionDeclaration[] = bundle.permissions.map((row) => {
    if (row.capability === 'scope.read' || !capabilities.has(row.capability)) {
      throw new DeclarationBundleError([`permission ${row.permission}: ${row.capability} is not a platform capability nor declared in the bundle's capabilities`]);
    }
    if (capabilities.meta(row.capability).grantScope === 'site_room') {
      throw new DeclarationBundleError([`permission ${row.permission}: ${row.capability} is a site_room capability and cannot open a menu permission (it has no workspace-wide grant)`]);
    }
    return { permission: row.permission, capability: row.capability };
  });
  for (const row of bundle.endpoints) {
    if (!Object.hasOwn(bundle.endpointOwners, row.id)) problems.push(`endpoint ${row.id}: no owner-table row`);
    if (!permissions.some((entry) => entry.permission === row.permission) &&
        !PLATFORM_PERMISSION_TABLE.some((entry) => entry.permission === row.permission)) {
      problems.push(`endpoint ${row.id}: permission ${row.permission} is neither declared in the bundle nor a kernel permission`);
    }
  }
  if (problems.length > 0) throw new DeclarationBundleError(problems);
  assertBundleMatchesMenuSnapshot(bundle, declarations);

  return {
    permissions,
    declarationSnapshot: { endpointIds: declarations.endpoints.map(({ id }) => id), digest: declarations.digest },
    // Carried when the bundle has a `capabilities` field. Without it the server uses the platform-only registry and still
    // syncs the audit table (to nothing) on boot.
    ...(bundle.capabilities === undefined ? {} : { capabilities }),
    ...(bundle.unimplementedEndpoints === undefined ? {} : { unimplementedEndpoints: bundle.unimplementedEndpoints, unimplementedMustStayAbsent: true as const }),
    endpoints: bundle.endpoints.map(({ limits, requiredContext, requiredAnyContext, chunk, columns, ...spec }) => {
      const path = bundle.endpointOwners[spec.id];
      if (path === undefined) throw new DeclarationBundleError([`endpoint ${spec.id}: no owner-table row`]);
      const routed = typeof path !== 'string';
      return {
        spec: {
          ...spec,
          ...(requiredContext === undefined ? {} : { requiredContext }),
          ...(requiredAnyContext === undefined ? {} : { requiredAnyContext }),
          ...(chunk === undefined ? {} : { chunk }),
          ...(columns === undefined ? {} : { columns }),
          ...(limits === undefined ? {} : { limits: { ...legacyLimits(limits), ...(routed && limits.maxRows !== undefined ? { maxRows: limits.maxRows } : {}) } }),
        },
        ...(routed ? { upstreamTimeoutMs: timeoutMs } : {}),
        authorize: (actor, tx, reads) => holdsPlatformPermission(checkService, actor, spec.permission, { ...(tx ? { tx } : {}), ...(reads ? { reads } : {}), menuPermissions: permissions }),
        // Step 2: routed calls judge typed values here; legacy envelope values stay upstream-owned.
        validate: (params) => routed ? validateParamValues(spec.paramTypes ?? {}, params) : { ok: true },
        handle: (args) => {
          if (typeof path !== 'string') return handleRouted({ ...spec, ...(limits ? { limits } : {}), ...(chunk === undefined ? {} : { chunk }), ...(columns === undefined ? {} : { columns }) }, path, bundle, { connectorFactories, timeoutMs, ...(forwarder ? { forwarder } : {}), ...(targetSecrets ? { targetSecrets } : {}), ...(log ? { log } : {}) }, args);
          if (!forwarder) throw new DeclarationBundleError(['declared endpoints require a forwarder']);
          const maxEquipment = limits?.maxEquipment;
          return forwarder.forward({
            endpointId: spec.id,
            path,
            args,
            ...(maxEquipment === undefined ? {} : { limits: { maxEquipment } }),
            ...(columns === undefined ? {} : { columns }),
            ...(chunk === undefined ? {} : { chunk: true }),
          });
        },
      };
    }),
  };
}
