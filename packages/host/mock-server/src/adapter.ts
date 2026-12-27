/**
 * Mock implementation of the kernel port (@ap/contracts PlatformAdapter). The kernel never imports mock/*;
 * The app's mock assembly (apps/platform-web/src/dev/mock-assembly.tsx, ADR-0009) hands the object returned by
 * createMockAdapter to main.tsx through `#platform-assembly`; production builds never contain it. A real server adapter replaces this file, not the kernel.
 */
import type { AuditEvent, EquipmentAxisDescriptor, ContextKey, MenuMeta, Permission, PlatformAdapter, Session } from '@ap/contracts';
import { AUDIT_TYPE_TOKEN, instantEpochMs, requiredContextError, SITE_BOUND_CONTEXT_KEYS } from '@ap/contracts';
import { createSelectionPorts } from './query/selection-ports';
import { contextShapeError } from './access/context-validation';
import { checkScope, sleep, defaultDelay, getEntity, getRole, matchesCondition, recordUsage, reportClientError, setAdapterLatency, subscribeServer, usageNextScreens, usageSummary, validateScope, type EndpointOutcome } from './server';
import { auditTrail, entityAudit } from './audit/audit';
import { AUDIT_EVENTS } from './audit/audit-fixtures';
import { accessDirectory } from './access/access';
import { ANNOTATION_PERMISSION, deleteAnnotation, listAnnotations, saveAnnotation } from './audit/annotations';
import { DEFAULT_RANGE_TO, EQUIPMENT, PUBLISHED_METRICS, SITES, installWorld, type RoleId, type World } from './world';
import { MockRegistrationError, serveEndpoint, type AnyMockEndpoint } from './query/endpoints';
import { deleteNotice, importPreferences, listNotices, lookupPeople, patchPreferences, readPreferences, restoreNotice, saveNotice, uploadFile } from './services/services';
import { serveAction, type AnyMockAction } from './actions/actions';
import { MOCK_PEOPLE, type DirectoryPerson } from './services/people';

const siteBoundContextKeys = new Set<ContextKey>(SITE_BOUND_CONTEXT_KEYS);

/** Short async hop so the shell exercises its loading path, as it would against a real server. */


// One Session object per role per world, so the kernel's store snapshot only changes when the role does.
function sessionsOf(world: World) {
  const sessions = new Map<RoleId, Session>();
  return (role: RoleId): Session => {
    let session = sessions.get(role);
    if (!session) {
      const u = world.users[role];
      session = {
        user: { id: u.role, name: u.name, title: u.title, permissions: u.permissions },
        scopes: SITES.filter(s => u.grants[s.id]?.length).map(s => ({ id: s.id, label: s.label, grantedRooms: u.grants[s.id].length, totalRooms: s.rooms.length })),
      };
      sessions.set(role, session);
    }
    return session;
  };
}

/**
 * Menu-owned audit seeds (ADR-0048) are checked once at registration, like endpoints: a declared target type,
 * a canonical instant, no id collision, and no site on a metric (a metric has none — `entityAudit` rejects one).
 */
function checkAuditSeeds(seeds: readonly AuditEvent[]): void {
  const seen = new Set(AUDIT_EVENTS.map(event => event.id));
  for (const event of seeds) {
    if (seen.has(event.id)) throw new MockRegistrationError(`audit seed ${event.id}: duplicate id`);
    seen.add(event.id);
    if (!AUDIT_TYPE_TOKEN.test(event.target.type) || event.target.type === 'equipment') {
      throw new MockRegistrationError(`audit seed ${event.id}: target type ${event.target.type} is not a seedable audit type`);
    }
    if (event.target.type === 'metric' && event.target.scopeId !== null) throw new MockRegistrationError(`audit seed ${event.id}: a metric has no scope`);
    try { instantEpochMs(event.at); } catch { throw new MockRegistrationError(`audit seed ${event.id}: at must be an instant with a zone`); }
  }
}

/** A directory an assembly registers: every person has an id and a name, and no id appears twice. */
function checkDirectory(directory: readonly DirectoryPerson[]): void {
  const seen = new Set<string>();
  for (const person of directory) {
    if (!person.userId || !person.displayName) throw new MockRegistrationError(`person ${person.userId || '(no id)'}: id and display name are required`);
    if (seen.has(person.userId)) throw new MockRegistrationError(`person ${person.userId}: duplicate id`);
    seen.add(person.userId);
  }
}

export function createMockAdapter(o: {
  endpoints: readonly AnyMockEndpoint[];
  /** Pin outcomes for this adapter's menu reads without notifying server subscribers. */
  endpointOutcomes?: ReadonlyMap<string, EndpointOutcome>;
  equipmentAxes?: readonly EquipmentAxisDescriptor[];
  /** Declared writes (ADR-0054); registered like endpoints. */
  actions?: readonly AnyMockAction[];
  registry: { menus: readonly (Omit<MenuMeta, 'group' | 'permission'> & { permission: string })[] };
  /** Audit events of menu-owned destinations, from the app's mock assembly (ADR-0048). */
  auditEvents?: readonly AuditEvent[];
  /**
   * The app's permission vocabulary (`registry.permissions`: kernel + declared). The mock roles are built from it:
   * admin holds all, engineer all but console/feature menus, viewer only its explicit grants. Omit for the sample four.
   * When given, an endpoint or action may also declare any permission of this list (not only a registered menu's own
   * permission), e.g. a publishing right that is no menu's entry permission; omitted, only a menu's permission is accepted.
   */
  permissions?: readonly Permission[];
  /**
   * One fixed delay in ms (no jitter) for every call that names no `latency` of its own, instead of the defaults (reads 120–180 ms,
   * writes and services 80 ms, Scope check 350 ms). For suites that send thousands of requests one at a time (#1680:
   * server conformance); omitted, the defaults apply. Like the world, it is process-wide: the latest adapter's value wins.
   */
  latency?: number;
  /**
   * The permissions that guard chart annotations (#1863). Default: the sample menus' `analytics:view`, so repo menus
   * are unchanged. An app whose annotate-enabled menus hold other permissions (a kit) injects them here; like the
   * real server's gate, a session holding any one of them may read and write annotations. Captured per adapter:
   * another assembly's option never changes this adapter's gate.
   */
  annotationPermissions?: readonly Permission[];
  /**
   * The people `lookupPeople` answers from; omitted, `MOCK_PEOPLE`. An assembly that adds people (a menu mock's actors) gives
   * the same list to its saved-view store's `seed.directory`, so search and lookup name a person alike.
   */
  people?: readonly DirectoryPerson[];
  /**
   * Serve each endpoint's `probeSample` in place of a seeded empty answer. Only for an outcome check that needs a non-empty
   * control; default false, so a dev or demo server shows the seed as it is.
   */
  probeSamples?: boolean;
}): PlatformAdapter {
  const endpointOutcomes = new Map(o.endpointOutcomes);
  const probeSamples = o.probeSamples === true;
  if (o.latency !== undefined && !(Number.isFinite(o.latency) && o.latency >= 0)) throw new MockRegistrationError('latency must be a finite number ≥ 0');
  setAdapterLatency(o.latency);
  // #1863: the annotation policy is this adapter's own, captured at creation — creating another assembly must
  // neither lift nor reset it. Omitted or empty: the sample menus' `analytics:view`.
  const annotationPermissions = o.annotationPermissions === undefined || o.annotationPermissions.length === 0
    ? [ANNOTATION_PERMISSION]
    : [...o.annotationPermissions];
  const world = installWorld(o.permissions);
  const sessionFor = sessionsOf(world);
  const seeds = o.auditEvents ?? [];
  checkAuditSeeds(seeds);
  const people = o.people ?? MOCK_PEOPLE;
  checkDirectory(people);
  // An endpoint or action permission is some registered menu's own permission, or (opt-in) a member of the app
  // vocabulary: a write right that is no menu's entry permission still registers, and a typo is still caught.
  const permissionDeclared = (permission: string): boolean =>
    o.registry.menus.some(menu => menu.permission === permission) || (o.permissions?.some(p => p === permission) ?? false);
  const endpoints = new Map<string, AnyMockEndpoint>();
  for (const endpoint of o.endpoints) {
    const { spec } = endpoint;
    if (endpoints.has(spec.id)) throw new MockRegistrationError(`endpoint ${spec.id}: duplicate id`);
    if (endpoint.probeSample && !endpoint.isEmpty) throw new MockRegistrationError(`endpoint ${spec.id}: probeSample needs isEmpty`);

    const owner = o.registry.menus.find(menu => menu.id === spec.menuId);
    if (!owner) throw new MockRegistrationError(`endpoint ${spec.id}: menu ${spec.menuId} is not registered`);
    if (!permissionDeclared(spec.permission)) {
      throw new MockRegistrationError(`endpoint ${spec.id}: permission ${spec.permission} is not declared by any menu`);
    }

    const requiredError = requiredContextError(spec.requiredContext ?? [], spec.context);
    if (requiredError) throw new MockRegistrationError(`endpoint ${spec.id}: ${requiredError}`);
    const alternatives = spec.requiredAnyContext ?? [];
    const alternativeError = requiredContextError(alternatives, spec.context);
    if (alternativeError) throw new MockRegistrationError(`endpoint ${spec.id}: requiredAnyContext: ${alternativeError}`);
    if (owner.query?.mode === 'apply') {
      const menuAlternatives = owner.query.required?.anyContext;
      if (menuAlternatives?.length && menuAlternatives.every(key => spec.context[key] === 'apply')) {
        const endpointAlternatives = new Set(alternatives);
        if (endpointAlternatives.size !== menuAlternatives.length || menuAlternatives.some(key => !endpointAlternatives.has(key))) {
          throw new MockRegistrationError(`endpoint ${spec.id}: requiredAnyContext differs from menu ${spec.menuId}`);
        }
      }
      const menuRequired = new Set(owner.query.required?.context ?? []);
      const endpointRequired = new Set(spec.requiredContext ?? []);
      for (const key of new Set([...menuRequired, ...endpointRequired])) {
        if (spec.context[key] === 'apply' && menuRequired.has(key) !== endpointRequired.has(key)) {
          throw new MockRegistrationError(`endpoint ${spec.id}: required Context ${key} differs from menu ${spec.menuId}`);
        }
      }
    }
    const unsupportedContext = Object.entries(spec.context).find(([key, capability]) =>
      capability === 'apply' && owner.context[key as keyof typeof owner.context] !== 'apply');
    if (unsupportedContext) {
      throw new MockRegistrationError(`endpoint ${spec.id}: menu ${spec.menuId} does not apply context ${unsupportedContext[0]}`);
    }
    if (owner.requiresScope && !spec.requiresScope) {
      throw new MockRegistrationError(`endpoint ${spec.id}: menu ${spec.menuId} requires scope`);
    }

    if (!spec.requiresScope) {
      const siteBoundContext = Object.entries(spec.context).find(([key, capability]) =>
        capability === 'apply' && siteBoundContextKeys.has(key as ContextKey));
      if (siteBoundContext) {
        throw new MockRegistrationError(`endpoint ${spec.id}: scope-free endpoint cannot apply site-bound context ${siteBoundContext[0]}`);
      }
    }

    // Rule 7 (#175): a row cap judges the whole result, so it makes sense only on a non-paged row-array endpoint.
    if (spec.limits?.maxRows !== undefined) {
      const { maxRows } = spec.limits;
      if (!Number.isInteger(maxRows) || maxRows <= 0) {
        throw new MockRegistrationError(`endpoint ${spec.id}: limits.maxRows must be a positive integer`);
      }
      if ('page' in spec.paramKeys || 'pageSize' in spec.paramKeys || 'cursor' in spec.paramKeys) {
        throw new MockRegistrationError(`endpoint ${spec.id}: limits.maxRows is declared on a paged endpoint (page·pageSize·cursor paramKeys are all paging; rows are bounded by paging)`);
      }
    }

    if (spec.limits?.maxEquipment !== undefined) {
      const { maxEquipment } = spec.limits;
      if (!Number.isInteger(maxEquipment) || maxEquipment <= 0) {
        throw new MockRegistrationError(`endpoint ${spec.id}: limits.maxEquipment must be a positive integer`);
      }
      if (!spec.requiresScope) throw new MockRegistrationError(`endpoint ${spec.id}: limits.maxEquipment needs requiresScope`);
    }

    const paged = 'page' in spec.paramKeys || 'pageSize' in spec.paramKeys || 'cursor' in spec.paramKeys;
    if (spec.chunk !== undefined) {
      const { maxMinutes } = spec.chunk;
      if (!Number.isSafeInteger(maxMinutes) || maxMinutes <= 0) {
        throw new MockRegistrationError(`endpoint ${spec.id}: chunk.maxMinutes must be a positive integer`);
      }
      if (spec.context.time !== 'apply') {
        throw new MockRegistrationError(`endpoint ${spec.id}: chunk needs context.time = apply`);
      }
      if (spec.limits?.maxRows === undefined) {
        throw new MockRegistrationError(`endpoint ${spec.id}: chunk needs limits.maxRows`);
      }
      for (const key of ['from', 'to', 'version'] as const) {
        if (!(key in spec.paramKeys)) {
          throw new MockRegistrationError(`endpoint ${spec.id}: chunk needs paramKey ${key}`);
        }
      }
      if (paged) {
        throw new MockRegistrationError(`endpoint ${spec.id}: chunk is refused on a paged endpoint (page·pageSize·cursor)`);
      }
    }

    if (spec.columns !== undefined && paged) {
      throw new MockRegistrationError(`endpoint ${spec.id}: columns is refused on a paged endpoint (page·pageSize·cursor)`);
    }

    endpoints.set(spec.id, endpoint);
  }

  const actions = new Map<string, AnyMockAction>();
  for (const action of o.actions ?? []) {
    const { spec } = action;
    if (actions.has(spec.id)) throw new MockRegistrationError(`action ${spec.id}: duplicate id`);
    const owner = o.registry.menus.find(menu => menu.id === spec.menuId);
    if (!owner) throw new MockRegistrationError(`action ${spec.id}: menu ${spec.menuId} is not registered`);
    if (!permissionDeclared(spec.permission)) {
      throw new MockRegistrationError(`action ${spec.id}: permission ${spec.permission} is not declared by any menu`);
    }
    if (owner.requiresScope && !spec.requiresScope) throw new MockRegistrationError(`action ${spec.id}: menu ${spec.menuId} requires scope`);
    const foreign = spec.invalidates.find(query => endpoints.get(query.id)?.spec.menuId !== spec.menuId);
    if (foreign) throw new MockRegistrationError(`action ${spec.id}: invalidates ${foreign.id}, which is not a registered endpoint of menu ${spec.menuId}`);
    if (spec.concurrency === 'version' && !action.version) throw new MockRegistrationError(`action ${spec.id}: concurrency version needs a version handler`);
    actions.set(spec.id, action);
  }

  return {
    ...createSelectionPorts(o.equipmentAxes),
    session: () => sessionFor(getRole()),
    validateScope: (scopeId, signal) => validateScope(getRole(), scopeId, signal),
    publishedMetrics: () => PUBLISHED_METRICS,
    defaultRangeTo: () => DEFAULT_RANGE_TO,
    contextOptions: async (scopeId, signal) => {
      const role = getRole();
      await sleep(defaultDelay(80), signal);
      // Only values present on equipment the session may see: a forbidden or partly granted site must not leak
      // groups, teams or models from denied rooms.
      const granted = checkScope(role, scopeId).grantedRooms;
      const rows = EQUIPMENT.filter(e => e.site === scopeId && granted.includes(e.room));
      const makerModel = new Map(rows.map(e => [`${e.maker}/${e.model}`, { maker: e.maker, model: e.model }]));
      return {
        stgroup: [...new Set(rows.map(e => e.stgroup))].sort(),
        team: [...new Set(rows.map(e => e.team))].sort(),
        makerModel: [...makerModel.values()].sort((a, b) => `${a.maker}${a.model}`.localeCompare(`${b.maker}${b.model}`)),
      };
    },
    evaluateSelection: async ({ scopeId, roomNames, lineNames, prcGroups, membershipBasis, condition, selection }, signal) => {
      const role = getRole();
      await sleep(defaultDelay(80), signal);
      const invalidContext = contextShapeError({ roomNames, lineNames, prcGroups, membershipBasis, condition, selection });
      if (invalidContext) throw new Error(invalidContext);
      if (membershipBasis === 'asOf' && condition !== null) throw new Error('membership_basis_unsupported');
      // PRC-only asOf uses current membership in this mock (no history data).
      // Grants come from the session on the server, not from anything the client sends.
      const granted = checkScope(role, scopeId).grantedRooms;
      const inCondition = EQUIPMENT
        .filter(e => e.site === scopeId && granted.includes(e.room) && (roomNames === null || roomNames.includes(e.room)) && (lineNames === null || lineNames.includes(e.line)) && (prcGroups === null || prcGroups.includes(e.prcGroup)) && matchesCondition(e, condition))
        .map(e => ({ equipmentId: e.equipmentId, room: e.room, model: e.model }));
      const outOfCondition = (selection ?? []).filter(id => !inCondition.some(e => e.equipmentId === id));
      return { inCondition, outOfCondition };
    },
    subscribe: subscribeServer,
    getEntity: (ref, signal) => getEntity(ref, signal),
    menuQuery: (req, signal) => serveEndpoint(endpoints, req, signal, { endpointOutcomes, probeSamples }),
    menuAction: (req, signal) => serveAction(actions, req, signal),
    // opts (test role pin, latency) stay server-side: the adapter passes the port arguments only.
    auditTrail: (query, signal) => auditTrail(query, signal, { seeds }),
    entityAudit: (req, signal) => entityAudit(req, signal, { seeds }),
    accessDirectory: (query, signal) => accessDirectory(query, signal),
    listAnnotations: (ref, signal) => listAnnotations(ref, signal, undefined, annotationPermissions),
    saveAnnotation: (input, signal) => saveAnnotation(input, signal, undefined, annotationPermissions),
    deleteAnnotation: (ref, signal) => deleteAnnotation(ref, signal, undefined, annotationPermissions),
    readPreferences: signal => readPreferences(signal),
    patchPreferences: (patch, signal) => patchPreferences(patch, signal),
    importPreferences: (input, signal) => importPreferences(input, signal),
    lookupPeople: (ids, signal) => lookupPeople(ids, signal, undefined, people),
    listNotices: signal => listNotices(signal),
    saveNotice: (input, signal) => saveNotice(input, signal),
    deleteNotice: (input, signal) => deleteNotice(input, signal),
    restoreNotice: (input, signal) => restoreNotice(input, signal),
    uploadFile: (input, signal) => uploadFile(input, signal),
    // Fire-and-forget telemetry: the kernel never awaits these and passes no AbortSignal.
    recordUsage: events => recordUsage(events),
    reportClientError: report => reportClientError(report),
    usageSummary: (range, signal) => usageSummary(range, signal),
    usageNextScreens: (query, signal) => usageNextScreens(query, signal),
    // opts (test role pin, latency) stay server-side: the adapter passes the port arguments only.
  };
}
