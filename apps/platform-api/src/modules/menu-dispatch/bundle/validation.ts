import { sameBinding } from '../binding-values.js';
import { bindingProblems, scalarOnlyProblems, type ParamType } from './bindings.js';
import { type Call, callBindings, callKind, isEnvelope, statementProblems } from './calls.js';
import { type Routing, routeCall, selectRoutes } from './routing.js';
import type { Target } from './targets.js';
import type { ContextKey } from '../types.js';

/** Preserved verbatim for legacy string owners (ADR-0146). */
export const MAX_ROWS_REASON = 'limits.maxRows is refused on a declared endpoint: the engine would map an upstream ok to too_large, a Fastify-made outcome (ADR-0095 prohibition 7)';

interface EndpointRow {
  id: string;
  requiresScope: boolean;
  context: Partial<Record<ContextKey, unknown>>;
  paramKeys: readonly string[];
  paramTypes?: Record<string, ParamType> | undefined;
  limits?: { maxRows?: number | undefined } | undefined;
  kinds?: readonly string[] | undefined;
  chunk?: { maxMinutes: number } | undefined;
  columns?: { dictionary: readonly string[] } | undefined;
}

function mappedScalarProblems(call: Call): string[] {
  if (!('mode' in call) || call.mode !== 'mapped') return [];
  return scalarOnlyProblems([...Object.values(call.pathParams ?? {}), ...Object.values(call.query ?? {})]);
}

/** Audience binds a token to one envelope destination, independently of path and Scope. */
export function envelopeAudienceProblems(bundle: {
  endpointOwners: Readonly<Record<string, string | Routing>>;
  targets?: Readonly<Record<string, Target>> | undefined;
}): string[] {
  const problems: string[] = [];
  const audiences = new Map<string, { id: string; destination: string }>();
  if (Object.values(bundle.endpointOwners).some((owner) => typeof owner === 'string')) {
    audiences.set('analytics', { id: 'legacy-default', destination: '' });
  }
  for (const owner of Object.values(bundle.endpointOwners)) {
    if (typeof owner === 'string') continue;
    for (const route of owner.routes) {
      const call = route.call ?? owner.call;
      if (!call || !isEnvelope(call)) continue;
      for (const id of route.targets) {
        const target = bundle.targets?.[id];
        if (target?.kind !== 'http') continue;
        const aud = target.aud ?? 'analytics';
        const destination = new URL(target.baseUrl).href.replace(/\/+$/, '');
        const prior = audiences.get(aud);
        if (prior && prior.destination !== destination) problems.push(`envelope audience collision between targets ${prior.id} and ${id}`);
        else if (!prior) audiences.set(aud, { id, destination });
      }
    }
  }
  return [...new Set(problems)];
}


const PROBE_ROOM = 'syn-resolve-keys-probe-room';
/**
 * A key lives in exactly one room and one target, so when a site can select two or more legs the leg
 * without the key answers `forbidden` and refuses the whole request (#2039, ADR-0153). Reuses the
 * runtime `selectRoutes` over the declared rooms; a rooms-undefined route always carries the whole
 * room set, so a single probe room stands in when no route declares rooms.
 */
function resolveKeysFanOutProblems(owner: Routing): string[] {
  const sites = [...new Set(owner.routes.flatMap((route) => route.sites ?? []))];
  return [...(sites.length ? sites : [null as string | null])].flatMap((site) => {
    const declared = [...new Set(owner.routes.flatMap((route) => site === null || route.sites?.includes(site) ? route.rooms ?? [] : []))];
    const selected = selectRoutes(owner, site, declared.length ? declared : [PROBE_ROOM]);
    if (!selected.ok || selected.legs.length < 2) return [];
    return [`resolve-keys can select ${selected.legs.length} legs${site === null ? '' : ` for site ${site}`}: a key lives in one room and one target, so a multi-leg lookup is always forbidden (ADR-0153)`];
  });
}
export function routingProblems(bundle: {
  endpoints: readonly EndpointRow[];
  endpointOwners: Readonly<Record<string, string | Routing>>;
  targets?: Readonly<Record<string, Target>> | undefined;
}): string[] {
  const problems = envelopeAudienceProblems(bundle);
  const targetSites = new Map<string, Set<string>>();
  for (const owner of Object.values(bundle.endpointOwners)) {
    if (typeof owner === 'string') continue;
    for (const route of owner.routes) for (const id of route.targets) {
      const sites = targetSites.get(id) ?? new Set<string>();
      for (const site of route.sites ?? []) sites.add(site);
      targetSites.set(id, sites);
    }
  }
  for (const endpoint of bundle.endpoints) {
    const owner = Object.hasOwn(bundle.endpointOwners, endpoint.id) ? bundle.endpointOwners[endpoint.id] : undefined;
    const at = `endpoint ${endpoint.id}`;
    const add = (problem: string) => problems.push(`${at}: ${problem}`);
    if (owner === undefined) continue;
    if (typeof owner === 'string') {
      if (endpoint.limits?.maxRows !== undefined) add(MAX_ROWS_REASON);
      continue;
    }
    // The endpoint-level call is the default for routes without their own. A default no route uses is refused: it has no target,
    // so no dialect to judge it by, and an unused declaration must not boot unjudged (ADR-0153, 1839a1 field shapes).
    const overridden = owner.routes.every((route) => route.call !== undefined);
    if (owner.call === undefined && !overridden) { add('call is required for routes without their own call'); continue; }
    if (owner.call !== undefined && overridden) add('call is overridden by every route; remove the unused default');
    const calls = owner.routes.map((route) => routeCall(owner, route));
    const core = calls.some((call) => !isEnvelope(call));
    const paged = endpoint.paramKeys.some((key) => ['page', 'pageSize', 'cursor'].includes(key));
    const isChunk = endpoint.chunk !== undefined;
    if (core) {
      if (endpoint.requiresScope && !owner.scopeCheck) add('requiresScope core-answered endpoint needs scopeCheck');
      if (paged) {
        if (!endpoint.paramKeys.includes('page') || !endpoint.paramKeys.includes('pageSize') || endpoint.paramKeys.includes('cursor')) add('paged core-answered endpoint requires page and pageSize; cursor is not supported');
        if (!owner.merge?.sort) add('paged core-answered endpoint needs merge.sort with a unique final field');
        if (owner.merge?.maxWindow === undefined) add('paged core-answered endpoint needs merge.maxWindow');
        if (endpoint.limits?.maxRows !== undefined) add('limits.maxRows is refused on a paged core-answered endpoint');
      } else if (endpoint.limits?.maxRows === undefined) add('non-paged core-answered endpoint needs limits.maxRows');
      if (endpoint.paramKeys.includes('filters')) add('filters is refused on a core-answered endpoint');
    }
    if (isChunk && core) {
      if (!owner.versionCheck) add('core-answered chunk endpoint needs versionCheck');
      if (owner.unroutedRooms === 'skip') add('unroutedRooms skip is refused on a core-answered chunk endpoint');
      for (const key of ['from', 'to', 'version']) {
        const param = endpoint.paramTypes?.[key];
        if (param?.type !== 'string' || param.enum !== undefined) add(`chunk paramTypes.${key} must be string without an enum`);
      }
    }
    if ((!isChunk || !core) && owner.versionCheck) add('versionCheck is only allowed on a core-answered chunk endpoint');
    if (isChunk) {
      if (owner.merge !== undefined) add('merge is refused on a chunk endpoint');
      if (owner.scopeCheck?.mode === 'drop-rows') add('scopeCheck.mode drop-rows is refused on a chunk endpoint');
      for (const key of ['from', 'to']) {
        const param = endpoint.paramTypes?.[key];
        if (param?.type === 'string' && param.maxLength !== undefined && param.maxLength < 19) {
          add(`chunk paramTypes.${key}.maxLength must be at least 19`);
        }
      }
      const chunkSites = endpoint.requiresScope ? [...new Set(owner.routes.flatMap((route) => route.sites ?? []))] : [null];
      for (const site of chunkSites) {
        const siteRoutes = owner.routes.filter((route) => site === null || route.sites?.includes(site));
        const pairs = siteRoutes.reduce((sum, route) => sum + route.targets.length, 0);
        if (pairs > 1) add(`chunk endpoint may select only one target${site === null ? '' : ` for site ${site}`}`);
      }
    }
    if (endpoint.columns !== undefined && paged) add('columns is refused on a paged endpoint');
    if (paged && owner.scopeCheck?.mode === 'drop-rows') add('scopeCheck.mode drop-rows is refused on a paged endpoint');
    if (paged && owner.merge?.partial !== undefined) add('merge.partial is refused on a paged endpoint');
    if (endpoint.limits?.maxRows !== undefined && calls.some(isEnvelope)) add('limits.maxRows is refused on an envelope destination');
    if (owner.merge?.partial === 'coverage' && !endpoint.kinds?.includes('coverage')) add('merge.partial coverage requires coverage in kinds');
    if (owner.merge?.sort && owner.merge.sort.at(-1)?.unique !== true) add('merge.sort last field must declare unique: true');
    for (const key of Object.keys(endpoint.paramTypes ?? {})) {
      if (!endpoint.paramKeys.includes(key)) add(`paramTypes ${key}: key is not in paramKeys`);
    }
    for (const call of [...(owner.call ? [owner.call] : []), ...owner.routes.flatMap((route) => route.call ? [route.call] : [])]) {
      for (const problem of bindingProblems(callBindings(call), endpoint)) add(problem);
      for (const problem of mappedScalarProblems(call)) add(problem);
      if ('mode' in call && call.mode === 'mapped' && call.response.total !== undefined && !paged) add('response.total is only allowed on a paged endpoint');
    }
    if (owner.scopeCheck?.mode === 'resolve-keys') {
      for (const problem of bindingProblems([...callBindings(owner.scopeCheck.lookup), owner.scopeCheck.keys], endpoint)) add(problem);
      for (const problem of mappedScalarProblems(owner.scopeCheck.lookup)) add(problem);
      const check = owner.scopeCheck;
      const keyless = typeof check.keys !== 'string' && Array.isArray(check.keys.const) && check.keys.const.length === 0;
      if (!keyless && !callBindings(check.lookup).some((binding) => sameBinding(binding, check.keys))) add('scopeCheck.lookup must bind scopeCheck.keys');
      if (isEnvelope(owner.scopeCheck.lookup)) add('scopeCheck.lookup must be a non-envelope call');
      for (const problem of resolveKeysFanOutProblems(owner)) add(problem);
    }
    if (owner.versionCheck) {
      for (const problem of bindingProblems(callBindings(owner.versionCheck.lookup), endpoint)) add(problem);
      for (const problem of mappedScalarProblems(owner.versionCheck.lookup)) add(problem);
      if (isEnvelope(owner.versionCheck.lookup)) add('versionCheck.lookup must be a non-envelope call');
    }

    for (const [index, route] of owner.routes.entries()) {
      const prefix = `route ${index}`;
      const call = routeCall(owner, route);
      if (isChunk && !isEnvelope(call)) {
        const bindings = callBindings(call);
        for (const bound of ['params.from', 'params.to']) {
          if (!bindings.includes(bound)) add(`${prefix}: chunk data call must bind ${bound}`);
        }
      }
      const check = owner.scopeCheck;
      if (check?.mode === 'resolve-keys' && !isEnvelope(call)) {
        const keyless = typeof check.keys !== 'string' && Array.isArray(check.keys.const) && check.keys.const.length === 0;
        if (!keyless && !callBindings(call).some((binding) => sameBinding(binding, check.keys))) add(`${prefix}: resolve-keys call must bind scopeCheck.keys`);
      }
      if (endpoint.requiresScope && route.sites === undefined) add(`${prefix}: requiresScope route needs sites`);
      if (!endpoint.requiresScope && (route.sites !== undefined || route.rooms !== undefined)) add(`${prefix}: scope-free route cannot declare sites or rooms`);
      if (new Set(route.targets).size !== route.targets.length) add(`${prefix}: duplicate target id`);
      if (new Set(route.sites).size !== (route.sites?.length ?? 0) || new Set(route.rooms).size !== (route.rooms?.length ?? 0)) add(`${prefix}: duplicate site or room`);
      if (isEnvelope(call) && route.targets.length > 1) add(`${prefix}: envelope call cannot select more than one target`);
      for (const id of route.targets) {
        const target = Object.hasOwn(bundle.targets ?? {}, id) ? bundle.targets?.[id] : undefined;
        if (!target) { add(`${prefix}: unknown target id ${id}`); continue; }
        if (callKind(call) !== target.kind) add(`${prefix}: call kind does not match target ${id}`);
        if (owner.scopeCheck?.mode === 'resolve-keys' && callKind(owner.scopeCheck.lookup) !== target.kind) add(`${prefix}: scopeCheck.lookup kind does not match target ${id}`);
        if (owner.versionCheck && callKind(owner.versionCheck.lookup) !== target.kind) add(`${prefix}: versionCheck.lookup kind does not match target ${id}`);
        if (target.kind === 'sql') {
          for (const problem of statementProblems(call, target.dialect)) add(`${prefix}: target ${id}: call ${problem}`);
          if (owner.scopeCheck?.mode === 'resolve-keys') {
            for (const problem of statementProblems(owner.scopeCheck.lookup, target.dialect)) add(`${prefix}: target ${id}: scopeCheck.lookup ${problem}`);
          }
          if (owner.versionCheck) {
            for (const problem of statementProblems(owner.versionCheck.lookup, target.dialect)) add(`${prefix}: target ${id}: versionCheck.lookup ${problem}`);
          }
        }
        if (!isEnvelope(call) && endpoint.requiresScope && owner.scopeCheck) {
          const bindings = callBindings(call);
          const multiSite = (targetSites.get(id)?.size ?? 0) > 1;
          if (owner.scopeCheck.mode === 'verify-rows') {
            if (!bindings.includes('scope.rooms')) add(`${prefix}: verify-rows call must bind scope.rooms`);
            if (multiSite && !bindings.includes('scope.site')) add(`${prefix}: multi-site verify-rows call must bind scope.site`);
          }
          if (multiSite && owner.scopeCheck.mode !== 'resolve-keys' && owner.scopeCheck.siteField === undefined) add(`${prefix}: multi-site scopeCheck needs siteField`);
          if (owner.scopeCheck.mode === 'resolve-keys' && typeof owner.scopeCheck.keys !== 'string' && Array.isArray(owner.scopeCheck.keys.const) && owner.scopeCheck.keys.const.length === 0 && !bindings.includes('scope.rooms')) {
            add(`${prefix}: resolve-keys without keys must bind scope.rooms in the main call`);
          }
        }
      }
      for (let prior = 0; prior < index; prior++) {
        const other = owner.routes[prior];
        if (!other || !route.sites?.some((site) => other.sites?.includes(site))) continue;
        if ((route.rooms === undefined) !== (other.rooms === undefined)) add(`${prefix}: site mixes routes with and without rooms`);
        else if (route.rooms === undefined || route.rooms.some((room) => other.rooms?.includes(room))) add(`${prefix}: overlapping rooms for one site`);
      }
    }
  }
  return [...new Set(problems)];
}
