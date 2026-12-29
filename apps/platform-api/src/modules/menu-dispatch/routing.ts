import { envelopeAudienceProblems } from './bundle/validation.js';
import { isEnvelope } from './bundle/calls.js';
import type { DeclarationBundle } from './declarations-file.js';
import { routeCall, selectRoutes, type SelectedLeg } from './bundle/routing.js';
import type { ValueMap } from './bundle/targets.js';
import { mssqlCallProblems } from './connectors/sql/mssql.js';
import type { ConnectorFactories } from './connectors/types.js';
import type { EndpointHandlerArgs } from './types.js';

export { selectRoutes, type SelectedLeg };

export function allowedRooms(appliesRooms: boolean, args: EndpointHandlerArgs): string[] {
  const granted = [...new Set(args.scopes.filter((grant) => grant.site === args.context.scopeId).flatMap((grant) => [...grant.rooms]))];
  const requested = args.context.roomNames;
  return appliesRooms && Array.isArray(requested) ? [...new Set(requested as string[])] : granted;
}
/** Route-level axes override target-level axes; missing entries in an explicit axis fail closed. */
export function effectiveValueMap(target: ValueMap | undefined, route: ValueMap | undefined): ValueMap {
  return { ...target, ...route };
}
export function mapValue(value: string, map: Record<string, string> | undefined, inverse = false): string | undefined {
  if (!map) return value;
  return inverse ? Object.entries(map).find(([, mapped]) => mapped === value)?.[0] : Object.hasOwn(map, value) ? map[value] : undefined;
}
export function routedBootProblems(bundle: DeclarationBundle, factories: ConnectorFactories, scopeCatalog?: Readonly<Record<string, readonly string[]>>): string[] {
  const problems = envelopeAudienceProblems(bundle);
  for (const endpoint of bundle.endpoints) {
    const owner = bundle.endpointOwners[endpoint.id];
    if (!owner || typeof owner === 'string') continue;
    const sites = endpoint.requiresScope ? [...new Set(owner.routes.flatMap((route) => route.sites ?? []))] : [null];
    for (const site of sites) {
      const routes = owner.routes.filter((route) => site === null || route.sites?.includes(site));
      if (routes.some((route) => isEnvelope(routeCall(owner, route))) && routes.reduce((count, route) => count + route.targets.length, 0) > 1) problems.push('envelope call cannot select more than one target');
    }
    for (const route of owner.routes) for (const id of route.targets) {
      const target = bundle.targets?.[id];
      if (target && !factories[target.kind]) problems.push(`connector kind ${target.kind} is not available`);
      if (target?.kind === 'sql') {
        if (target.dialect === 'mssql') {
          problems.push(...mssqlCallProblems(routeCall(owner, route), endpoint.paramTypes));
          if (owner.scopeCheck?.mode === 'resolve-keys') problems.push(...mssqlCallProblems(owner.scopeCheck.lookup, endpoint.paramTypes));
          if (owner.versionCheck) problems.push(...mssqlCallProblems(owner.versionCheck.lookup, endpoint.paramTypes));
        } else if (
          'procedure' in routeCall(owner, route) ||
          (owner.scopeCheck?.mode === 'resolve-keys' && 'procedure' in owner.scopeCheck.lookup) ||
          (owner.versionCheck !== undefined && 'procedure' in owner.versionCheck.lookup)
        ) {
          problems.push('sql procedure calls are not available for dialect postgres');
        }
      }
    }
    if (scopeCatalog && owner.unroutedRooms !== 'skip') {
      for (const [site, rooms] of Object.entries(scopeCatalog)) {
        const split = owner.routes.filter((route) => route.sites?.includes(site) && route.rooms !== undefined);
        if (!split.length) continue;
        for (const room of rooms) if (!split.some((route) => route.rooms?.includes(room))) problems.push(`endpoint ${endpoint.id}: site ${site}: room ${room} is not covered by a route`);
      }
    }
  }
  return [...new Set(problems)];
}
