// Registration and startup validation of the menu ports' server declarations
// (real-server-checklist §3 «등록 검증»). A failing validation throws, which stops `buildServer`.
// Checks the server can make without the app's menu Registry: duplicate ids, `invalidates` entries
// are registered endpoints of the same menu, a `version` action has `currentVersion`, `limits`
// rules, scope-free endpoints applying no site-bound Context (rule 6), every menu declaration snapshot
// endpoint served or listed as unimplemented (ADR-0156 decision 4), the injected Scope resolver gate, and the time-domain gate (step 7 needs Scope, an applied time and the deployment's Site guarantees).
//
// Action replay size bound: an `ok` answer is stored whole in `core.idempotency_keys` for replay, up to
// 128 KiB of JSON (`MENU_ACTION_REPLAY_MAX_BYTES`). A handler whose `data` is larger gets its transaction
// rolled back and the answer `error` (`response too large to record`), so a handler's `data` must fit.

import type {
  ActionDeclarationSpec,
  ContextKey,
  EndpointDeclarationSpec,
  MenuActionDeclaration,
  MenuDispatchContribution,
  MenuEndpointDeclaration,
  MenuPermissionDeclaration,
  ReplayJudge,
} from './types.js';
import { PLATFORM_PERMISSION_TABLE } from '../platform-port/permissions.js';
import { isReceiptPathKey } from './receipt-path-validation.js';
import type { ScopeResolver } from './scope-resolver.js';
import { siteTimeDomainProblems, siteTimeDomainsOf, type SiteTimeDomainAssertion, type SiteTimeDomains } from './time-domain.js';
import { CONTEXT_KEYS } from './types.js';

export interface MenuDispatchRegistry {
  readonly scopeResolver?: ScopeResolver;
  /** Validated Site-wide time-domain guarantees (ADR-0172); absent = `mergeTimeDomain` endpoints are refused at startup. */
  readonly timeDomains?: SiteTimeDomains;
  /** Digest of the menu declaration snapshot the contributions were checked against; absent = no snapshot, `X-Platform-Declarations` is ignored (#4459). */
  readonly declarationsDigest?: string;
  endpoint(id: string): MenuEndpointDeclaration | undefined;
  /** True when `id` is declared as intentionally unimplemented on this server (distinct from an unknown endpoint id). */
  isUnimplementedEndpoint?(id: string): boolean;
  action(id: string): MenuActionDeclaration | undefined;
  replayJudge(kind: string): ReplayJudge | undefined;
  readonly endpointIds: readonly string[];
  readonly actionIds: readonly string[];
  /** Every module's menu permissions, in registration order. */
  readonly permissions: readonly MenuPermissionDeclaration[];
}

/** Paging params: `limits.maxRows` is refused beside them (checklist rule 7, #175). */
const PAGING_KEYS = ['page', 'pageSize', 'cursor'] as const;

/**
 * Site-bound Context keys: a scope-free endpoint may not apply them (checklist §3 rule 6). `@ap/contracts` is a devDependency here, so this is a local
 * copy of `SITE_BOUND_CONTEXT_KEYS`; `registry.test.ts` pins it against `vocab.json`.
 */
export const SITE_BOUND_KEYS = ['roomNames', 'line', 'prcGroup', 'condition', 'selection', 'lot', 'recipe', 'ppid'] as const;

const SCOPE_BLOCKER =
  'the server has no Scope resolver yet (#1087); site/room grants cannot be judged';

export class MenuDispatchRegistrationError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`menu dispatch registration refused:\n- ${problems.join('\n- ')}`);
    this.name = 'MenuDispatchRegistrationError';
  }
}

const TIME_DOMAIN_BLOCKER =
  'step 7 (§6.3) needs the deployment\'s Site time-domain guarantees (timeDomainAssertions), and none are supplied';

function endpointProblems(
  spec: EndpointDeclarationSpec,
  scopeResolver?: ScopeResolver,
  timeDomains?: SiteTimeDomains,
): string[] {
  const at = `endpoint ${spec.id}`;
  const problems: string[] = [];
  if (spec.requiresScope && !scopeResolver) problems.push(`${at}: requiresScope is refused — ${SCOPE_BLOCKER}`);
  if (spec.mergeTimeDomain) {
    if (!scopeResolver) {
      problems.push(`${at}: mergeTimeDomain is refused — step 7 (§6.3) proves the time domain of the requested Site, and ${SCOPE_BLOCKER}`);
    }
    if (!timeDomains) problems.push(`${at}: mergeTimeDomain is refused — ${TIME_DOMAIN_BLOCKER}`);
    if (!spec.requiresScope) problems.push(`${at}: mergeTimeDomain needs requiresScope (the proof is for the requested Site)`);
    if (spec.context.time !== 'apply') problems.push(`${at}: mergeTimeDomain needs context.time = apply`);
  }
  if (!spec.requiresScope) {
    for (const key of SITE_BOUND_KEYS) {
      if (spec.context[key] === 'apply') {
        problems.push(`${at}: a scope-free endpoint cannot apply site-bound context ${key}`);
      }
    }
  }
  for (const key of spec.requiredContext ?? []) {
    if (spec.context[key] !== 'apply') problems.push(`${at}: requiredContext ${key} is not applied`);
  }
  for (const key of spec.requiredAnyContext ?? []) {
    if (!CONTEXT_KEYS.includes(key) || spec.context[key] !== 'apply') problems.push(`${at}: requiredAnyContext ${key} is not applied`);
  }
  for (const key of Object.keys(spec.context)) {
    if (!CONTEXT_KEYS.includes(key as ContextKey)) problems.push(`${at}: unknown context key ${key}`);
  }
  const { limits } = spec;
  if (limits?.maxRows !== undefined) {
    if (!Number.isSafeInteger(limits.maxRows) || limits.maxRows <= 0) {
      problems.push(`${at}: limits.maxRows must be a positive integer`);
    }
    if (PAGING_KEYS.some((key) => spec.paramKeys.includes(key))) {
      problems.push(`${at}: limits.maxRows is refused on a paged endpoint (page/pageSize/cursor)`);
    }
  }
  if (limits?.maxEquipment !== undefined) {
    if (!Number.isSafeInteger(limits.maxEquipment) || limits.maxEquipment <= 0) {
      problems.push(`${at}: limits.maxEquipment must be a positive integer`);
    }
    if (!spec.requiresScope) problems.push(`${at}: limits.maxEquipment needs requiresScope`);
  }
  if (limits?.maxHours !== undefined) {
    if (!Number.isFinite(limits.maxHours) || limits.maxHours <= 0) {
      problems.push(`${at}: limits.maxHours must be a positive number`);
    }
    if (spec.context.time !== 'apply') problems.push(`${at}: limits.maxHours needs context.time = apply`);
  }
  if (spec.chunk !== undefined) {
    if (!Number.isSafeInteger(spec.chunk.maxMinutes) || spec.chunk.maxMinutes <= 0) {
      problems.push(`${at}: chunk.maxMinutes must be a positive integer`);
    }
    if (spec.context.time !== 'apply') problems.push(`${at}: chunk needs context.time = apply`);
    if (limits?.maxRows === undefined) problems.push(`${at}: chunk needs limits.maxRows`);
    for (const key of ['from', 'to', 'version'] as const) {
      if (!spec.paramKeys.includes(key)) problems.push(`${at}: chunk needs paramKey ${key}`);
    }
    if (PAGING_KEYS.some((key) => spec.paramKeys.includes(key))) {
      problems.push(`${at}: chunk is refused on a paged endpoint (page/pageSize/cursor)`);
    }
  }
  if (spec.columns !== undefined) {
    if (PAGING_KEYS.some((key) => spec.paramKeys.includes(key))) {
      problems.push(`${at}: columns is refused on a paged endpoint (page/pageSize/cursor)`);
    }
  }
  if (new Set(spec.paramKeys).size !== spec.paramKeys.length) {
    problems.push(`${at}: duplicate paramKeys`);
  }
  return problems;
}

function actionProblems(
  spec: ActionDeclarationSpec,
  declaration: MenuActionDeclaration,
  endpointMenus: ReadonlyMap<string, string>,
  scopeResolver?: ScopeResolver,
): string[] {
  const at = `action ${spec.id}`;
  const problems: string[] = [];
  if (spec.requiresScope && !scopeResolver) problems.push(`${at}: requiresScope is refused — ${SCOPE_BLOCKER}`);
  if (typeof declaration.replayTargets !== 'function') problems.push(`${at}: replayTargets is required`);
  if (!declaration.receiptPaths) {
    problems.push(`${at}: receiptPaths is required`);
  } else {
    const { targets = [], metadata = {}, fixed = [] } = declaration.receiptPaths;
    for (const [path, reason] of Object.entries(metadata)) {
      if (!reason.trim()) problems.push(`${at}: receipt.${path} needs a metadata reason`);
    }
    for (const path of new Set([...targets, ...Object.keys(metadata), ...fixed])) {
      const valid = path.split('.').every((segment, index) => {
        const key = segment.replace(/(?:\[\])+$/, '');
        // A leading array marker describes receipt data that is itself an array.
        return isReceiptPathKey(key) || (index === 0 && key === '' && segment !== '');
      });
      if (!valid) problems.push(`${at}: invalid receipt path ${JSON.stringify(path)}`);
      const classes = [targets.includes(path), Object.hasOwn(metadata, path), fixed.includes(path)];
      if (classes.filter(Boolean).length > 1) problems.push(`${at}: receipt.${path} has multiple classifications`);
    }
  }
  if (spec.concurrency === 'version' && typeof declaration.currentVersion !== 'function') {
    problems.push(`${at}: concurrency 'version' needs a currentVersion reader`);
  }
  for (const id of spec.invalidates) {
    const menuId = endpointMenus.get(id);
    if (menuId === undefined) problems.push(`${at}: invalidates ${id}, which is not a registered endpoint`);
    else if (menuId !== spec.menuId) {
      problems.push(`${at}: invalidates ${id}, which belongs to menu ${menuId}, not ${spec.menuId}`);
    }
  }
  if (new Set(spec.inputKeys).size !== spec.inputKeys.length) problems.push(`${at}: duplicate inputKeys`);
  return problems;
}

/** Builds the registry from what modules contribute; throws `MenuDispatchRegistrationError` on any problem. */
export function createMenuDispatchRegistry(
  contributions: readonly MenuDispatchContribution[],
  options: {
    scopeResolver?: ScopeResolver;
    timeDomainAssertions?: readonly SiteTimeDomainAssertion[];
  } = {},
): MenuDispatchRegistry {
  const endpoints = new Map<string, MenuEndpointDeclaration>();
  const unimplementedEndpoints = new Set<string>();
  const mustStayAbsent = new Set<string>();
  const actions = new Map<string, MenuActionDeclaration>();
  const replayJudges = new Map<string, ReplayJudge>();
  const permissions = new Map<string, MenuPermissionDeclaration>();
  const problems: string[] = [];
  for (const contribution of contributions) {
    const ownEndpoints = new Set<string>();
    for (const declaration of contribution.endpoints ?? []) {
      const { id } = declaration.spec;
      ownEndpoints.add(id);
      if (endpoints.has(id)) problems.push(`endpoint ${id}: registered twice`);
      else endpoints.set(id, declaration);
    }
    for (const id of contribution.unimplementedEndpoints ?? []) {
      if (contribution.unimplementedMustStayAbsent && !ownEndpoints.has(id)) mustStayAbsent.add(id);
      if (ownEndpoints.has(id)) problems.push(`endpoint ${id}: listed as both implemented and unimplemented`);
      else if (unimplementedEndpoints.has(id)) problems.push(`unimplemented endpoint ${id}: listed twice`);
      else unimplementedEndpoints.add(id);
    }
    for (const declaration of contribution.actions ?? []) {
      const { id } = declaration.spec;
      if (actions.has(id)) problems.push(`action ${id}: registered twice`);
      else actions.set(id, declaration);
    }
    for (const [kind, judge] of Object.entries(contribution.replayJudges ?? {})) {
      if (replayJudges.has(kind)) problems.push(`replay judge ${kind}: registered twice`);
      else replayJudges.set(kind, judge);
    }
    for (const declaration of contribution.permissions ?? []) {
      const { permission } = declaration;
      if (permissions.has(permission)) problems.push(`permission ${permission}: registered twice`);
      else if (PLATFORM_PERMISSION_TABLE.some((entry) => entry.permission === permission)) {
        problems.push(`permission ${permission}: is a kernel permission, not a module's`);
      }
      else permissions.set(permission, declaration);
    }
  }
  // `[]` is the same as none: an empty guarantee list proves nothing.
  const assertions = options.timeDomainAssertions ?? [];
  const assertionProblems = siteTimeDomainProblems(assertions);
  problems.push(...assertionProblems);
  const timeDomains = assertions.length > 0 && assertionProblems.length === 0 ? siteTimeDomainsOf(assertions) : undefined;
  const endpointMenus = new Map([...endpoints].map(([id, d]) => [id, d.spec.menuId]));
  for (const id of endpoints.keys()) {
    unimplementedEndpoints.delete(id);
    if (mustStayAbsent.has(id)) problems.push(`endpoint ${id}: is in the declaration bundle's unimplementedEndpoints but this server implements it — remove it from the list`);
  }
  // ADR-0156 decision 4 (#4459): judged after every contribution, because the snapshot also holds what server modules serve. Actions
  // are not checked: a bundle cannot supply one (ADR-0148, deferred), so the refusal would have no way out.
  const snapshots = contributions.flatMap(({ declarationSnapshot }) => declarationSnapshot ?? []);
  const [declarationsDigest, ...otherDigests] = new Set(snapshots.map(({ digest }) => digest));
  if (otherDigests.length > 0) problems.push(`contributions were built from different menu declaration snapshots: ${[declarationsDigest, ...otherDigests].join(', ')}`);
  const missing = [...new Set(snapshots.flatMap(({ endpointIds }) => endpointIds))].filter((id) => !endpoints.has(id) && !unimplementedEndpoints.has(id));
  if (missing.length > 0) {
    // One line for all ids, ending in a JSON array an operator can copy into the bundle.
    problems.push(`the menu declaration snapshot has ${missing.length} endpoint(s) this server does not serve — decide for each id: add it to the declaration bundle's endpoints and endpointOwners, or, only when it is absent on purpose, to its unimplementedEndpoints (same JSON array format): ${JSON.stringify(missing)}`);
  }
  for (const declaration of endpoints.values()) problems.push(...endpointProblems(declaration.spec, options.scopeResolver, timeDomains));
  for (const declaration of actions.values()) {
    problems.push(...actionProblems(declaration.spec, declaration, endpointMenus, options.scopeResolver));
  }
  if (problems.length > 0) throw new MenuDispatchRegistrationError(problems);
  return {
    ...(options.scopeResolver ? { scopeResolver: options.scopeResolver } : {}),
    ...(timeDomains ? { timeDomains } : {}),
    ...(declarationsDigest === undefined ? {} : { declarationsDigest }),
    endpoint: (id) => endpoints.get(id),
    isUnimplementedEndpoint: (id) => unimplementedEndpoints.has(id),
    action: (id) => actions.get(id),

    replayJudge: (kind) => replayJudges.get(kind),
    endpointIds: [...endpoints.keys()],
    actionIds: [...actions.keys()],
    permissions: [...permissions.values()],
  };
}
