/**
 * Mock request validation + response envelope (docs/06 §19): exclusive `outcome` plus declared `assessments[]`.
 * Every page query goes through `serve()` so Scope/room grants are re-validated per request (§6.2).
 */
import { MENU_ID_PATTERN, missingRequiredContext, packColumnarRows, parseDateTime, periodHours, readQueryRecovery, shift, type AnyEndpointSpec, type ApiResponse, type ClientErrorReport, type Assessment, type AssessmentKind, type ColumnsSpec, type Condition, type EntityRef, type GlobalContext, type Permission, type QueryRecovery, type ScopeCheck, type SpaceId, type Trust, type UsageEvent, type UsageNextDestination, type UsageNextQuery, type UsageNextScreens, type UsageRange, type UsageSummary, type UsageVia, menuPermission } from '@ap/contracts';
import { EQUIPMENT, SITES, TIME_DOMAIN_ASSERTIONS, activeWorld, type Equipment, type RoleId, type TimeDomainAssertion } from './world';

export function requiredContextProblem(
  spec: Pick<AnyEndpointSpec, 'requiredContext' | 'requiredAnyContext'>,
  context: Partial<GlobalContext>,
): string | null {
  const missing = missingRequiredContext(spec.requiredContext ?? [], context);
  if (missing.length) return `required Context ${missing.join(', ')} is missing`;
  const alternatives = spec.requiredAnyContext;
  if (alternatives?.length && missingRequiredContext(alternatives, context).length === alternatives.length) {
    return `required Context: one of ${alternatives.join(', ')} must be present`;
  }
  return null;
}

/**
 * Server-side state the dev tools can flip: the signed-in role (a stand-in for SSO) and the response scenario.
 * Listeners hear both; the platform adapter forwards them to the kernel (mock/adapter.ts).
 */
export type Scenario = 'normal' | 'slow' | 'empty' | 'error' | 'forbidden' | 'too_large' | 'timeout' | 'partial' | 'unknown_status' | 'malformed' | 'scope_error';
export type EndpointOutcome = Extract<Scenario, 'empty' | 'too_large' | 'forbidden'>;
const ROLE_KEY = 'platform:role';
function storedRole(): RoleId {
  try { const raw = localStorage.getItem(ROLE_KEY); const role = raw ? JSON.parse(raw) : null; return role in activeWorld().users ? role : 'engineer'; } catch { return 'engineer'; }
}
let role: RoleId = storedRole();
let scenario: Scenario = 'normal';
const endpointOutcomes = new Map<string, EndpointOutcome>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());
export const getRole = () => role;
export function setRole(next: RoleId) {
  role = next;
  try { localStorage.setItem(ROLE_KEY, JSON.stringify(next)); } catch { /* memory-only */ }
  notify();
}
export const getScenario = () => scenario;
export function setScenario(next: Scenario) { scenario = next; notify(); }
/** Pin an outcome for one menu query endpoint. Null restores the global scenario. */
export function setEndpointOutcome(endpointId: string, outcome: EndpointOutcome | null) {
  if (outcome === null) endpointOutcomes.delete(endpointId);
  else endpointOutcomes.set(endpointId, outcome);
  notify();
}
export function subscribeServer(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

let correlation = 4100;
let partialCounter = 0;
/** Shared by every endpoint module (server.ts itself, my-voc.ts): one counter, one format `corr-…`. */
export const nextCorrelation = () => `corr-${(correlation++).toString(16)}-${Math.random().toString(16).slice(2, 6)}`;
/** §19: under the partial scenario every other widget query fails. One shared counter for every endpoint
 *  that consults partial (serve, getEntity, entityAudit) — endpoints that do not apply partial never call it. */
export function partialFails(s: Scenario): boolean {
  return s === 'partial' && partialCounter++ % 2 === 1;
}
/**
 * Default delay of a read, near a same-region server (#917: the old 450–650 ms made every drill step and menu change feel
 * slow in the demo). `latency` overrides the base only; the `slow` scenario still adds its fixed 2.2 s and jitter stays.
 */
export const DEFAULT_QUERY_LATENCY_MS = 120;
export const QUERY_LATENCY_JITTER_MS = 60;
let adapterLatency: number | undefined;
/**
 * Internal: `createMockAdapter({ latency })` sets one fixed delay (no jitter) for every read, write and service call that names
 * no `latency` of its own; `undefined` restores the defaults below. The `slow` scenario still adds its 2.2 s.
 */
export const setAdapterLatency = (ms: number | undefined) => { adapterLatency = ms; };
/** The default delay `ms` of a call site, or the adapter-wide latency when one is set. */
export const defaultDelay = (ms: number): number => adapterLatency ?? ms;
export const queryDelay = (latency: number | undefined, s: Scenario) =>
  (latency === undefined && adapterLatency !== undefined ? adapterLatency : (latency ?? DEFAULT_QUERY_LATENCY_MS) + Math.random() * QUERY_LATENCY_JITTER_MS)
  + (s === 'slow' ? 2200 : 0);
/** One abortable delay for server reads and adapter helpers; release the listener on either outcome. */
export const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const abort = () => {
    clearTimeout(id);
    signal?.removeEventListener('abort', abort);
    reject(new DOMException('aborted', 'AbortError'));
  };
  if (signal?.aborted) { reject(new DOMException('aborted', 'AbortError')); return; }
  const id = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  signal?.addEventListener('abort', abort, { once: true });
});

export function checkScope(role: RoleId, scopeId: string | null): ScopeCheck {
  if (!scopeId) return { status: 'unknown_scope', grantedRooms: [] };
  if (!SITES.some(s => s.id === scopeId)) return { status: 'unknown_scope', grantedRooms: [] };
  const grants = activeWorld().users[role].grants[scopeId];
  return grants?.length ? { status: 'valid', grantedRooms: grants } : { status: 'forbidden', grantedRooms: [] };
}

export async function validateScope(role: RoleId, scopeId: string, signal?: AbortSignal): Promise<ScopeCheck> {
  // Pin the scenario at send time, like the other request paths — a switch mid-wait must not change this outcome.
  const s = scenario;
  await sleep(defaultDelay(350), signal);
  // scope_error: only Scope validation fails (#167); every other request behaves as `normal`.
  if (s === 'scope_error') throw new Error('Scope check failed (scenario)');
  return checkScope(role, scopeId);
}

export function matchesCondition(e: Equipment, c: Condition | null): boolean {
  if (!c) return true;
  const values: Record<string, string> = { stgroup: e.stgroup, team: e.team, maker: e.maker, model: e.model };
  return Object.entries(c).every(([axis, ids]) => Object.hasOwn(values, axis) && ids.includes(values[axis]));
}

/** Equipment the request may analyse: Scope → granted rooms → room filter → Condition → Selection. */
export function resolveEquipment(g: GlobalContext, role: RoleId = getRole()): { rows: Equipment[]; forbidden: string | null; deniedScope?: QueryRecovery['deniedScope'] } {
  const scope = checkScope(role, g.scopeId);
  if (scope.status !== 'valid') {
    if (scope.status === 'forbidden' && g.scopeId) return { rows: [], forbidden: `No grant for scope ${g.scopeId}`, deniedScope: { kind: 'site', site: g.scopeId } };
    return { rows: [], forbidden: `Unknown scope ${g.scopeId}` };
  }
  if (g.roomNames?.length) {
    const denied = g.roomNames.filter(r => !scope.grantedRooms.includes(r));
    if (denied.length) {
      const deniedScope = denied.length === 1 && g.scopeId && SITES.find(site => site.id === g.scopeId)?.rooms.includes(denied[0])
        ? { kind: 'site_room' as const, site: g.scopeId, room: denied[0] }
        : undefined;
      return { rows: [], forbidden: `No grant for room_name ${denied.join(', ')}`, ...(deniedScope ? { deniedScope } : {}) };
    }
  }
  let rows = EQUIPMENT.filter(e => e.site === g.scopeId && scope.grantedRooms.includes(e.room));
  if (g.roomNames !== null) rows = rows.filter(e => g.roomNames!.includes(e.room));
  if (g.lineNames !== null) rows = rows.filter(e => g.lineNames!.includes(e.line));
  // The mock has no PRC membership history: asOf with PRC alone uses current membership.
  if (g.prcGroups !== null) rows = rows.filter(e => g.prcGroups!.includes(e.prcGroup));
  rows = rows.filter(e => matchesCondition(e, g.condition));
  if (g.selection !== null) {
    const outside = g.selection.filter(id => !EQUIPMENT.some(e => e.equipmentId === id && e.site === g.scopeId && scope.grantedRooms.includes(e.room)));
    if (outside.length) return { rows: [], forbidden: `Selection outside scope/grants: ${outside.join(', ')}` };
    rows = rows.filter(e => g.selection!.includes(e.equipmentId));
  }
  return { rows, forbidden: null };
}

export type ServeOptions<T> = {
  endpointId?: string;
  endpointOutcome?: EndpointOutcome;
  /** Tests pin a role; pages omit it and the server uses the signed-in session, as a real server would. */
  role?: RoleId;
  global: GlobalContext;
  /**
   * The endpoint's access rule, like a real server's per-endpoint ACL. The server decides with the
   * request's pinned role; the client route gate is only UX.
   */
  permission: Permission;
  /** Additional permissions the actor must hold on top of `permission` (e.g. handler-level capability gates). */
  extraPermissions?: readonly Permission[];
  /** Kinds this query contract declares (§19); every one is answered exactly once. */
  kinds?: AssessmentKind[];
  requiresScope?: boolean;
  /** Reject unbounded analytics: prototype max period in hours when no fixed Selection narrows it. */
  maxHours?: number;
  /**
   * Declared row cap for non-paged endpoints: compared against the whole result the handler returns (not a
   * page), so a selection narrowed by ids passes. A non-array under a declared cap is a declaration misuse.
   */
  maxRows?: number;
  /** Columnar wire packing applied after the row-cap judgment. */
  columns?: ColumnsSpec;
  /** @internal Engine-only; menu handlers declare maxFixedEquipment on their endpoint. */
  maxFixedEquipment?: number;
  /** @internal The declaration's `limits.maxEquipment`: the named Selection and the resolved equipment must both be within it. */
  maxEquipment?: number;
  latency?: number;
  signal?: AbortSignal;
  metricVersion?: string;
  /** @internal Engine-only; menu handlers declare metricVersion on their endpoint instead. */
  metricVersionOf?: () => string | undefined;
  /** @internal Engine-only; menu handlers declare sourceLogicVersions on their endpoint instead. */
  sourceLogicVersionsOf?: () => string[] | undefined;
  /** Logical source shown in Data Trust (e.g. 'master.equipment'); defaults to the productivity mart. */
  source?: string;
  /**
   * Default true. Set false when this query does not merge equipment onto one time axis
   * (master list, catalog, notices, one occurrence). §6.3.
   */
  mergeTimeDomain?: boolean;
  /**
   * Default true: a mart read — Data Trust is attached and the mart dev scenarios (empty, partial, too_large,
   * unknown_status) apply. False for a non-mart source (e.g. a feature read): trust stays null and only
   * transport scenarios (slow, timeout, error, forbidden, malformed) apply, so a dev scenario never fakes a
   * confirmed zero or a mart status the source does not have.
   */
  mart?: boolean;
  /** `role` is the request's pinned session actor, for sources keyed by who asks (my VOCs). */
  compute: (ctx: { equipment: Equipment[]; role: RoleId; can: (permission: string) => boolean }) => T | Promise<T>;
  isEmpty?: (data: T) => boolean;
  /** @internal Replaces an empty answer the seed gave (`isEmpty`, or zero rows for a `columns` endpoint); never the empty or malformed scenario's (MP-03). */
  probeSample?: (ctx: { equipment: Equipment[]; role: RoleId }) => T;
  /** @internal Menu-owned Data Trust verdict, after successful non-empty computation. */
  provisionalOf?: (data: T) => boolean;
  /** @internal Menu-owned metadata for the returned result. */
  responseMetadata?: (data: T) => MockResponseMetadata;
};

export type MockResponseMetadata = {
  trust: Trust | null;
  /** First evidence for a declared kind wins. Missing evidence yields an unknown assessment. */
  assessments?: readonly Assessment[];
};

export type TimeDomainMergeResult =
  | { ok: true; timeDomainId: string }
  | { ok: false; code: 'time_domain_unverified' | 'time_domain_mismatch'; message: string };

const wallMs = (value: string) => parseDateTime(value, 'time').getTime();

/** §6.3. No scopeId argument. Call only when [from, to) exists. Length 1 is a coverage check, not a rejection by itself. */
export function evaluateTimeDomainMerge(
  equipmentIds: readonly string[],
  from: string,
  to: string,
  assertions: readonly TimeDomainAssertion[],
): TimeDomainMergeResult {
  const fromMs = wallMs(from);
  const toMs = wallMs(to);
  const unverified: string[] = [];
  const domains = new Set<string>();
  for (const equipmentId of equipmentIds) {
    const slices = assertions
      .filter(a => a.equipmentId === equipmentId)
      .map(a => ({
        domain: a.timeDomainId,
        start: Math.max(wallMs(a.validFrom), fromMs),
        end: Math.min(wallMs(a.validTo), toMs),
      }))
      .filter(s => s.start < s.end)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    let cursor = fromMs;
    const local = new Set<string>();
    for (const slice of slices) {
      if (slice.start > cursor) break;
      local.add(slice.domain);
      if (slice.end > cursor) cursor = slice.end;
    }
    if (cursor < toMs || local.size === 0) unverified.push(equipmentId);
    else for (const domain of local) domains.add(domain);
  }
  if (unverified.length) {
    const ids = [...new Set(unverified)].sort();
    return { ok: false, code: 'time_domain_unverified', message: `time_domain_unverified: ${ids.join(', ')}` };
  }
  const domainIds = [...domains].sort();
  if (domainIds.length !== 1) {
    return { ok: false, code: 'time_domain_mismatch', message: `time_domain_mismatch: ${domainIds.join(', ')}` };
  }
  return { ok: true, timeDomainId: domainIds[0] };
}

const OBSERVED = '2026-09-26T08:58:00+09:00';
const unknownAssessment = (kind: AssessmentKind): Assessment => ({ kind, state: 'unknown', reason: 'source_unavailable' });

/** A paged result (`PageResult`): an object with a `rows` array and a numeric `total`. */
function isPageResult(value: unknown): value is { rows: unknown[]; total: number } {
  return typeof value === 'object' && value !== null && Array.isArray((value as { rows?: unknown }).rows) && typeof (value as { total?: unknown }).total === 'number';
}

/** Shared successful-response tail (declared assessments §19 + Trust envelope). Private; serve() and getEntity() only. */
function finish<T>(args: {
  correlationId: string;
  data: T;
  empty: boolean;
  scenario: Scenario;
  verifiedDomain?: string | null;
  kinds?: AssessmentKind[];
  metricVersion?: string;
  sourceLogicVersions?: string[];
  source?: string;
  provisional: boolean;
  /** False: not mart data, so no Data Trust (see ServeOptions.mart). */
  mart?: boolean;
}): ApiResponse<T> {
  const kinds = args.kinds ?? ['collection', 'processing_delay', 'coverage'];
  const assessments: Assessment[] = kinds.map(kind => {
    if (args.scenario === 'unknown_status' || kind === 'collection') return unknownAssessment(kind);
    if (kind === 'processing_delay') return { kind, state: 'clear', statusSource: 'mart-watermark', observedAt: OBSERVED };
    if (kind === 'coverage') return { kind, state: 'clear', statusSource: 'coverage-service', observedAt: OBSERVED, detail: '98.7%' };
    if (kind === 'time_domain' && args.verifiedDomain) return { kind, state: 'clear', statusSource: 'time-domain-registry', observedAt: OBSERVED, detail: args.verifiedDomain };
    return unknownAssessment(kind);
  });
  return {
    correlationId: args.correlationId,
    outcome: args.empty ? 'empty' : 'ok',
    data: args.data,
    assessments,
    trust: args.mart === false ? null : {
      updatedAt: '2026-09-26T09:02:00+09:00', dataThrough: '2026-09-26T08:00:00+09:00', coverage: args.scenario === 'unknown_status' ? null : 0.987,
      metricVersion: args.metricVersion, provisional: args.provisional, source: args.source ?? 'mart.productivity_hourly',
      ...(args.sourceLogicVersions ? { sourceLogicVersions: args.sourceLogicVersions } : {}),
    },
  };
}

function fixedEquipmentLimitMessage(count: number, limit: number): string {
  return `fixed_equipment_limit: ${count}/${limit}`;
}

export async function serve<T>(o: ServeOptions<T>): Promise<ApiResponse<T>> {
  // Pin the request's identity at send time, like a session cookie on the request: a role switch while it is
  // in flight must not re-evaluate it with the new user's grants.
  const endpointOutcome = o.endpointOutcome ?? (o.endpointId === undefined ? undefined : endpointOutcomes.get(o.endpointId));
  const globalScenario = scenario;
  const s = endpointOutcome ? 'normal' : globalScenario;
  const requestRole = o.role ?? role;
  const permissions: readonly string[] = activeWorld().users[requestRole].permissions;
  const can = (permission: string) => permissions.includes(permission);
  const correlationId = nextCorrelation();
  await sleep(queryDelay(o.latency, s), o.signal);
  const base = { correlationId, data: null, trust: null, assessments: [] as Assessment[] };
  // Menu permission (§17): the same rule as menu visibility and route access, re-validated per request
  // with the pinned role. A missing permission outranks every response scenario.
  const requiredPermissions = o.extraPermissions ? [o.permission, ...o.extraPermissions] : [o.permission];
  const missingPermission = requiredPermissions.find(perm => !can(perm));
  if (missingPermission) return { ...base, outcome: 'forbidden', message: `No permission ${missingPermission}` };
  if (s === 'timeout') return { ...base, outcome: 'timeout', recovery: { retryable: true }, message: '조회가 30초 제한을 넘었습니다' };
  if (s === 'error') return { ...base, outcome: 'error', recovery: { retryable: true }, message: '상류 mart 쿼리가 실패했습니다' };
  // Every other widget query fails so pages can show a local failure next to healthy widgets (§19 Partial widget failure).
  const mart = o.mart !== false;
  // A forced mart reply still takes its turn in the global partial sequence.
  if (mart && partialFails(globalScenario) && !endpointOutcome) return { ...base, outcome: 'error', recovery: { retryable: true }, message: '위젯 쿼리가 실패했습니다(부분 실패 시나리오)' };
  const requiresScope = o.requiresScope ?? true;
  // A handler that declares no Scope gets no equipment: its rows would not be filtered by the caller's grants, so they must never reach the response.
  const resolved = requiresScope ? resolveEquipment(o.global, requestRole) : { rows: [] as Equipment[], forbidden: null };
  if (s === 'forbidden' || resolved.forbidden || endpointOutcome === 'forbidden') {
    const site = o.global.scopeId;
    const deniedScope = resolved.forbidden ? resolved.deniedScope
      : s === 'forbidden' && requiresScope && site ? { kind: 'site' as const, site } : undefined;
    return { ...base, outcome: 'forbidden', message: resolved.forbidden ?? '권한이 회수되었습니다(시나리오)', ...(deniedScope ? { recovery: { deniedScope } } : {}) };
  }
  if (endpointOutcome === 'too_large') return { ...base, outcome: 'too_large', message: '조회 범위가 한도를 넘습니다(시나리오)' };
  // 06 §19 exception: an explicit empty on any set key is answered without reading the source (#146).
  const explicitEmptySet = [o.global.selection, o.global.roomNames, o.global.lineNames, o.global.prcGroups, o.global.lotIds, o.global.recipeIds].some(set => set?.length === 0);
  if (endpointOutcome === 'empty') {
    return {
      ...base,
      outcome: 'empty',
      ...(o.columns !== undefined && !explicitEmptySet ? { data: packColumnarRows([], o.columns) as T } : {}),
      assessments: explicitEmptySet ? base.assessments : [...new Set(o.kinds)].map(unknownAssessment),
    };
  }
  const { maxFixedEquipment } = o;
  const selectedCount = o.global.selection?.length ?? 0;
  if (maxFixedEquipment !== undefined && selectedCount > maxFixedEquipment) {
    return {
      ...base, outcome: 'too_large',
      message: fixedEquipmentLimitMessage(selectedCount, maxFixedEquipment),
    };
  }
  // Unlike the fixed cap above, this also counts what the request resolves to, whether or not a Selection names it (#4057).
  // The named count goes first and before narrowing, as the Platform core judges it: the core cannot resolve a condition.
  if (o.maxEquipment !== undefined) {
    const over = selectedCount > o.maxEquipment ? selectedCount : resolved.rows.length;
    if (over > o.maxEquipment) return { ...base, outcome: 'too_large', message: fixedEquipmentLimitMessage(over, o.maxEquipment) };
  }
  const hours = periodHours(o.global);
  if ((mart && s === 'too_large') || (o.maxHours && hours !== null && hours > o.maxHours && (o.global.selection === null || o.global.selection.length > 40))) {
    // A forced scenario has no real overrun, so it must not quote the period against the limit (#740 UX-1).
    const forced = mart && s === 'too_large' && !(o.maxHours && hours !== null && hours > o.maxHours);
    return { ...base, outcome: 'too_large', message: forced ? '조회 범위가 한도를 넘습니다(시나리오)' : `기간 ${hours ?? '?'}시간이 좁힌 고정 설비 선택 없이 ${o.maxHours ?? '—'}시간 한도를 넘습니다`, ...(!forced && o.maxHours ? { recovery: { maxHours: o.maxHours } } : {}) };
  }
  if (explicitEmptySet) {
    return { ...base, outcome: 'empty' };
  }
  let verifiedDomain: string | null = null;
  if (o.mergeTimeDomain !== false && o.global.from && o.global.to && resolved.rows.length >= 1) {
    const { from, to } = o.global;
    const equipmentIds = resolved.rows.map(e => e.equipmentId);
    const verdict = evaluateTimeDomainMerge(equipmentIds, from, to, TIME_DOMAIN_ASSERTIONS);
    if (!verdict.ok) {
      if (equipmentIds.length >= 2) {
        const affected = verdict.code === 'time_domain_unverified'
          ? equipmentIds.filter(id => {
            const result = evaluateTimeDomainMerge([id], from, to, TIME_DOMAIN_ASSERTIONS);
            return !result.ok && result.code === 'time_domain_unverified';
          })
          : [];
        const affectedSet = new Set(affected);
        const remaining = equipmentIds.filter(id => !affectedSet.has(id));
        const canExclude = affected.length > 0 && remaining.length > 0
          && evaluateTimeDomainMerge(remaining, from, to, TIME_DOMAIN_ASSERTIONS).ok;
        const recoverableHours = 24;
        const shorterFrom = shift(to, -recoverableHours);
        const canShorten = shorterFrom > from && evaluateTimeDomainMerge(equipmentIds, shorterFrom, to, TIME_DOMAIN_ASSERTIONS).ok;
        if (canExclude && maxFixedEquipment !== undefined && remaining.length > maxFixedEquipment) {
          // Withhold only the exclusion the endpoint would refuse; an independent period shortcut stays (#3064).
          // Without equipment ids in the recovery, the kernel keeps this message and its count.
          return {
            ...base, outcome: 'error', message: `${verdict.code} · ${fixedEquipmentLimitMessage(remaining.length, maxFixedEquipment)}`,
            ...(canShorten ? { recovery: { maxHours: recoverableHours } } : {}),
          };
        }
        const recovery = readQueryRecovery({
          ...(canExclude ? { affectedEquipmentIds: affected, authorizedEquipmentIds: equipmentIds } : {}),
          ...(canShorten ? { maxHours: recoverableHours } : {}),
        });
        return { ...base, outcome: 'error', message: verdict.code, ...(recovery ? { recovery } : {}) };
      }
    } else {
      verifiedDomain = verdict.timeDomainId;
    }
  }

  const equipment = mart && s === 'empty' ? [] : resolved.rows;
  // malformed: an ok envelope whose data does not match the declared shape, so a page that trusts it throws while rendering.
  const seeded = s === 'malformed' ? ({} as T) : await o.compute({ equipment, role: requestRole, can });
  o.signal?.throwIfAborted();
  // A probe sample stands in for an empty the seed gave, never for one a scenario made; row cap and metadata then judge the sample.
  const computed = o.probeSample && s !== 'malformed' && !(mart && s === 'empty')
    && (o.columns !== undefined ? Array.isArray(seeded) && seeded.length === 0 : o.isEmpty?.(seeded) === true)
    ? o.probeSample({ equipment, role: requestRole })
    : seeded;
  // The empty scenario is a successful zero: a page result whose handler ignores equipment must not keep its rows or total (#1175 UX-1).
  const data = mart && s === 'empty' && isPageResult(computed) ? ({ ...computed, rows: [], total: 0 } as T) : computed;
  // Declared row cap (checklist §3-9), judged on what the handler returns — the whole result, so a selection
  // narrowed by ids passes. A non-array under a declared cap is a declaration misuse, not a data answer.
  // The malformed dev scenario is skipped: it simulates a broken server answer that must reach the client (#101).
  if (o.maxRows !== undefined && s !== 'malformed') {
    if (!Array.isArray(data)) return { ...base, outcome: 'error', message: 'endpoint declares limits.maxRows but the handler did not return an array' };
    if (data.length > o.maxRows) return { ...base, outcome: 'too_large', message: `Result has ${data.length} rows, over the declared maxRows ${o.maxRows}` };
  }
  let wireData: T = data;
  let columnarEmpty: boolean | undefined;
  if (o.columns !== undefined && s !== 'malformed') {
    const rowsToPack = mart && s === 'empty' ? [] : data;
    if (!Array.isArray(rowsToPack)) return { ...base, outcome: 'error', message: 'unavailable' };
    const packed = packColumnarRows(rowsToPack, o.columns);
    if (packed === null) return { ...base, outcome: 'error', message: 'unavailable' };
    wireData = packed as T;
    columnarEmpty = packed.count === 0;
  }
  const empty = columnarEmpty ?? ((mart && s === 'empty') || (s !== 'malformed' && o.isEmpty?.(data) === true));
  if (mart && o.responseMetadata) {
    const envelope = { correlationId, data: wireData, outcome: empty ? 'empty' : 'ok' } as const;
    const kinds = [...new Set(o.kinds)];
    if (s === 'malformed') return { ...envelope, trust: null, assessments: kinds.map(unknownAssessment) };
    const { trust, assessments: evidence } = o.responseMetadata(data);
    if (s === 'unknown_status') return {
      ...envelope,
      trust: trust && { ...trust, coverage: null },
      assessments: kinds.map(unknownAssessment),
    };
    return {
      ...envelope,
      trust,
      assessments: kinds.map(kind => evidence?.find(item => item.kind === kind) ?? unknownAssessment(kind)),
    };
  }
  const metricVersion = o.metricVersionOf ? o.metricVersionOf() : o.metricVersion;
  return finish({
    correlationId,
    data: wireData,
    empty,
    scenario: mart ? s : 'normal',
    mart,
    verifiedDomain,
    kinds: o.kinds,
    metricVersion,
    sourceLogicVersions: mart && !empty && s !== 'malformed' ? o.sourceLogicVersionsOf?.() : undefined,
    source: o.source,
    provisional: mart && !empty && s !== 'malformed' && o.provisionalOf
      ? o.provisionalOf(data)
      : hours !== null && hours <= 24,
  });
}

export type GetEntityOptions = { role?: RoleId; latency?: number };

/**
 * Single destination row (docs/06 §22). Not an analysis path: no GlobalContext, no Selection substitute, and the
 * endpoint's permission is a server-side map (`equipment` → `equipment:view`), never a client argument.
 */
export async function getEntity(ref: EntityRef, signal?: AbortSignal, opts?: GetEntityOptions): Promise<ApiResponse<unknown>> {
  // Pin identity at send time, like serve(): a role switch while in flight must not re-evaluate this request.
  const s = scenario;
  const requestRole = opts?.role ?? role;
  const correlationId = nextCorrelation();
  await sleep(queryDelay(opts?.latency, s), signal);
  const base = { correlationId, data: null, trust: null, assessments: [] as Assessment[] };
  // 1. Unknown entity type.
  if (ref.type !== 'equipment') return { ...base, outcome: 'error', message: 'Unknown entity type' };
  // 2. Endpoint permission. A missing permission outranks every response scenario.
  if (!activeWorld().users[requestRole].permissions.includes(menuPermission('equipment:view'))) return { ...base, outcome: 'forbidden', message: 'No permission equipment:view' };
  // 3. Scenario early returns, same as serve() (shared partialCounter).
  if (s === 'timeout') return { ...base, outcome: 'timeout', recovery: { retryable: true }, message: '조회가 30초 제한을 넘었습니다' };
  if (s === 'error') return { ...base, outcome: 'error', recovery: { retryable: true }, message: '상류 mart 쿼리가 실패했습니다' };
  if (partialFails(s)) return { ...base, outcome: 'error', recovery: { retryable: true }, message: '위젯 쿼리가 실패했습니다(부분 실패 시나리오)' };
  // 4. Site gate first (same messages as resolveEquipment): never search equipment for an ungranted or unknown scope.
  const scope = checkScope(requestRole, ref.scopeId);
  if (scope.status !== 'valid') return { ...base, outcome: 'forbidden', message: scope.status === 'forbidden' ? `No grant for scope ${ref.scopeId}` : `Unknown scope ${ref.scopeId}` };
  // 5. Lookup only inside the requested site: other sites are invisible, whatever the id says.
  const row = EQUIPMENT.find(e => e.site === ref.scopeId && e.equipmentId === ref.id);
  // 6. Room gate. Beats scenario empty/too_large; the message must not leak id, room, maker, model, team, line, stgroup.
  if (row && !scope.grantedRooms.includes(row.room)) return { ...base, outcome: 'forbidden', message: 'No grant for equipment' };
  // 7–8. Dev-tools scenarios (no period on this port, so too_large is reachable only by flipping the scenario).
  if (s === 'forbidden') return { ...base, outcome: 'forbidden', message: '권한이 회수되었습니다(시나리오)' };
  if (s === 'too_large') return { ...base, outcome: 'too_large', message: '기간 ?시간이 좁힌 고정 설비 선택 없이 —시간 한도를 넘습니다' };
  // 9. A miss (scenario empty, other site, or unknown id) is a successful zero with the same trust + assessments as serve.
  if (s === 'empty' || !row) return finish({ correlationId, data: null, empty: true, scenario: s, provisional: false });
  // 10. Hit: that one object, not an array. No period on this port, so trust.provisional is false.
  return finish({ correlationId, data: row, empty: false, scenario: s, provisional: false });
}

/**
 * Menu usage telemetry (docs/05 메뉴 활용률 계측; 06 §4). Module-level store: it survives `setRole`, so an
 * admin reading aggregates still sees engineer visits. Aggregates use entries only and `receivedAt`, so a
 * lying client `at` cannot move "last used"; dwell never changes visits, distinct users or lastUsedAt.
 */
export type StoredUsageEvent = UsageEvent & { userId: string; receivedAt: number };

const usageEvents: StoredUsageEvent[] = [];

/** True when the id is not a string, or carries anything the manifest route pattern must not: empty, `?`, `#`, `&`, whitespace, Unicode control-category characters, too long. */
function invalidUsageId(value: string, max: number): boolean {
  return typeof value !== 'string' || !value || value.length > max || /[?#&\s\p{C}]/u.test(value);
}

/**
 * A `fromMenuId`: the Registry's own id rule (non-empty, no whitespace, none of `? # & /`) plus `=` (no `key=value`) and control characters, at most 80
 * code points. Trade-off: a Registry id containing `=` is rejected. Shared with the console and other port inputs in `@ap/contracts`.
 */
export { MENU_ID_PATTERN } from '@ap/contracts';

/** The server does not know the app's spaces (ADR-0072): a space id is null or an id of the same shape as a menu id. */
function validSpaceId(spaceId: unknown): spaceId is SpaceId | null {
  return spaceId === null || (typeof spaceId === 'string' && !invalidUsageId(spaceId, 80));
}

/** Declared wire fields (docs/05 v1) — anything else a client sends is an unknown key. */
const USAGE_KEYS = ['name', 'menuId', 'spaceId', 'path', 'at', 'sessionId'] as const;
/** Optional on any event (absent = legacy main); not counted as required. */
const USAGE_OPTIONAL_KEYS = ['source', 'stayId', 'via', 'fromMenuId'] as const;

/** True when the event is not exactly the declared wire shape for its name (unknown or missing keys). */
function hasUnknownUsageKeys(e: UsageEvent): boolean {
  const required: readonly string[] = e.name === 'dwell' ? [...USAGE_KEYS, 'dwellMs', 'enteredAt'] : USAGE_KEYS;
  const keys = Object.keys(e);
  return keys.some(k => !required.includes(k) && !(USAGE_OPTIONAL_KEYS as readonly string[]).includes(k)) || required.some(k => !keys.includes(k));
}

/** `source` absent/main/board; `stayId` (opaque token) only with `source: 'board'`. */
function invalidUsageProvenance(e: UsageEvent): boolean {
  if ('source' in e && e.source !== 'main' && e.source !== 'board') return true;
  if ('stayId' in e) return e.source !== 'board' || invalidUsageId(e.stayId as string, 80);
  return false;
}

/** Closed `UsageVia` set; a Record keeps it complete (a new member fails typecheck until listed here, #605). */
const USAGE_VIA_SET: Record<UsageVia, true> = { sidebar: true, 'my-menus': true, switcher: true, palette: true, board: true, return: true, crossLink: true, drill: true, history: true, direct: true, link: true, paneOpen: true, paneReplace: true };
const PANE_VIAS: readonly string[] = ['paneOpen', 'paneReplace'];

/** `via`/`fromMenuId` (#605): entry only; main: a main-screen `via`, board: `paneOpen`/`paneReplace` (each key optional); `fromMenuId` a menu id or null. */
function invalidUsageNavigation(e: UsageEvent): boolean {
  if (!('via' in e) && !('fromMenuId' in e)) return false;
  if (e.name !== 'entry') return true;
  const board = e.source === 'board';
  if ('via' in e && !(typeof e.via === 'string' && Object.hasOwn(USAGE_VIA_SET, e.via) && PANE_VIAS.includes(e.via) === board)) return true;
  return 'fromMenuId' in e && e.fromMenuId !== null && (typeof e.fromMenuId !== 'string' || !MENU_ID_PATTERN.test(e.fromMenuId));
}

/**
 * Records a batch of events. Any signed-in session may record (engineers must be counted), so this endpoint
 * never checks console:access. Whole-call reject: one invalid event stores nothing (accepted: 0) — bad
 * clients must not poison the log piecemeal. An event must be exactly the declared wire shape: unknown
 * keys (query strings, recent URLs, Context values) are rejected wholesale, not stored, and every field
 * is shape-checked (string ids, finite `at`/`enteredAt`, `dwellMs` a nonnegative integer). The server
 * stamps userId and receivedAt; stored rows carry only the projected wire fields.
 */
export async function recordUsage(events: readonly UsageEvent[], opts?: { role?: RoleId }): Promise<{ accepted: number }> {
  if (events.length > 20) return { accepted: 0 };
  const invalid = events.some(e =>
    hasUnknownUsageKeys(e)
    || invalidUsageId(e.menuId, 80)
    || invalidUsageId(e.path, 200)
    || invalidUsageId(e.sessionId, 80)
    || invalidUsageProvenance(e)
    || invalidUsageNavigation(e)
    || !validSpaceId(e.spaceId)
    || typeof e.name !== 'string' || (e.name !== 'entry' && e.name !== 'dwell')
    || typeof e.at !== 'number' || !Number.isFinite(e.at)
    || (e.name === 'dwell' && (typeof e.enteredAt !== 'number' || !Number.isFinite(e.enteredAt)
      || typeof e.dwellMs !== 'number' || e.dwellMs < 0 || !Number.isInteger(e.dwellMs))));
  if (invalid) return { accepted: 0 };
  const userId = activeWorld().users[opts?.role ?? role].role;
  const receivedAt = Date.now();
  for (const e of events) {
    if (e.name === 'dwell') {
      // Same (userId, sessionId, menuId, enteredAt) dwell replaces the previous one — the final dwell wins.
      // A board dwell with a stayId is keyed (userId, sessionId, menuId, source, stayId) instead: two panes may share enteredAt.
      const previous = usageEvents.findIndex(x => x.name === 'dwell' && x.userId === userId && x.sessionId === e.sessionId && x.menuId === e.menuId
        && (e.stayId !== undefined ? x.source === e.source && x.stayId === e.stayId : x.stayId === undefined && x.enteredAt === e.enteredAt));
      if (previous >= 0) usageEvents.splice(previous, 1);
    }
    usageEvents.push({
      name: e.name, menuId: e.menuId, spaceId: e.spaceId, path: e.path, at: e.at, sessionId: e.sessionId,
      ...(e.name === 'dwell' && { dwellMs: e.dwellMs, enteredAt: e.enteredAt }),
      ...(e.source !== undefined && { source: e.source }),
      ...(e.stayId !== undefined && { stayId: e.stayId }),
      ...(e.via !== undefined && { via: e.via }),
      ...(e.fromMenuId !== undefined && { fromMenuId: e.fromMenuId }),
      userId, receivedAt,
    });
  }
  return { accepted: events.length };
}

/** Pure aggregate over stored events. Entries only; zero-visit menus are omitted here (the screen left-joins). */
export function aggregateUsage(events: readonly StoredUsageEvent[], range: UsageRange): UsageSummary {
  const inRange = events.filter(e =>
    e.name === 'entry'
    && ('preset' in range || (e.receivedAt >= range.from && e.receivedAt < range.to)));
  const byMenu = new Map<string, { visits: number; users: Set<string>; last: number; mainEntries: number; mainUsers: Set<string>; palette: number; paletteUsers: Set<string>; otherUsers: Set<string> }>();
  // Main entries per `fromMenuId` that carried history/return, split by destination (a cell): the numerator of 「뒤로 나감」 is the sum of the cells with >= 3 distinct users.
  const backCells = new Map<string, Map<string, { n: number; users: Set<string> }>>();
  for (const e of inRange) {
    const agg = byMenu.get(e.menuId) ?? { visits: 0, users: new Set<string>(), last: 0, mainEntries: 0, mainUsers: new Set<string>(), palette: 0, paletteUsers: new Set<string>(), otherUsers: new Set<string>() };
    agg.visits += 1;
    agg.users.add(e.userId);
    if (e.receivedAt > agg.last) agg.last = e.receivedAt;
    if (isMainUsageEntry(e)) {
      agg.mainEntries += 1;
      agg.mainUsers.add(e.userId);
      if (e.via === 'palette') { agg.palette += 1; agg.paletteUsers.add(e.userId); } else agg.otherUsers.add(e.userId);
      if (e.fromMenuId && e.via !== undefined && BACK_VIAS.includes(e.via)) {
        const cells = backCells.get(e.fromMenuId) ?? new Map<string, { n: number; users: Set<string> }>();
        const cell = cells.get(e.menuId) ?? { n: 0, users: new Set<string>() };
        cell.n += 1;
        cell.users.add(e.userId);
        cells.set(e.menuId, cell);
        backCells.set(e.fromMenuId, cells);
      }
    }
    byMenu.set(e.menuId, agg);
  }
  const covered = openInflowEvents(inRange.filter(isMainUsageEntry));
  return {
    preset: 'preset' in range ? 'all' : 'range',
    menus: [...byMenu.entries()].map(([menuId, agg]) => {
      // The mask is the menu's main-entry users (1–2 users, or none, answer null), or 1–2 entries that no open inflow cell covers (`uncoveredEntries`). A numerator built from < 3 people counts as 0 (never differenced back out).
      const shown = agg.mainUsers.size >= USAGE_MASK_K && uncoveredOpen(agg.mainEntries - (covered.get(menuId) ?? 0));
      const back = [...(backCells.get(menuId)?.values() ?? [])].reduce((sum, c) => sum + (c.users.size >= USAGE_MASK_K ? c.n : 0), 0);
      return {
        menuId, visits: agg.visits, distinctUsers: agg.users.size, lastUsedAt: agg.last,
        entries: shown ? agg.mainEntries : null,
        backRate: shown ? Math.min(1, back / agg.mainEntries) : null,
        // Both sides of the split (palette / not palette) are empty or >= 3 people; else `entries x (1 - rate)` would give a small group's size.
        searchEntryRate: shown && splitOpen(agg.paletteUsers.size) && splitOpen(agg.otherUsers.size) ? agg.palette / agg.mainEntries : null,
      };
    }),
  };
}

/** Mask k: a number built from fewer distinct people than this never leaves the server aggregate (ADR-0020 supplement, #605). */
export const USAGE_MASK_K = 3;
/** One side of a split is safe to show when nobody is on it or at least k distinct people are. */
const splitOpen = (users: number): boolean => users === 0 || users >= USAGE_MASK_K;
const BACK_VIAS: readonly UsageVia[] = ['history', 'return'];
/** `uncovered(M)` = entries(M) − events of open inflow cells into M; 1 or 2 would be recovered by a client subtracting the visible inflow (cross-menu subtraction), so M is masked then. */
const uncoveredOpen = (uncovered: number): boolean => uncovered === 0 || uncovered >= USAGE_MASK_K;
/**
 * Events of the open inflow cells per destination. An inflow cell is (from menu X, kind) at destination M with the same definition as the outflow
 * cells of X (back/return, else same menu, else moved): open when >= 3 distinct actors. Main entries with a `fromMenuId` only.
 */
function openInflowEvents(main: readonly StoredUsageEvent[]): Map<string, number> {
  const cells = new Map<string, { dest: string; n: number; users: Set<string> }>();
  for (const e of main) {
    if (!e.fromMenuId) continue;
    const kind = e.via !== undefined && BACK_VIAS.includes(e.via) ? 'b' : e.menuId === e.fromMenuId ? 's' : 'm';
    const key = `${e.menuId}\u0000${e.fromMenuId}\u0000${kind}`;
    const cell = cells.get(key) ?? { dest: e.menuId, n: 0, users: new Set<string>() };
    cell.n += 1;
    cell.users.add(e.userId);
    cells.set(key, cell);
  }
  const covered = new Map<string, number>();
  for (const c of cells.values()) if (c.users.size >= USAGE_MASK_K) covered.set(c.dest, (covered.get(c.dest) ?? 0) + c.n);
  return covered;
}
/** The main screen's entry (`source` absent or `main`); board pane entries are another provenance and never count here. */
const isMainUsageEntry = (e: StoredUsageEvent): boolean => e.name === 'entry' && e.source !== 'board';
const USAGE_NEXT_LIMIT = 20;

/**
 * Where people went right after `menuId` (#605). Main source only. A "next" entry of M is a main entry whose `fromMenuId` is M, split into
 * disjoint kinds: back/return (`via` history/return, any destination), else same menu (destination M), else moved. `noMove` is the rest of M's entries.
 * Mask k = 3 works on cells: a cell is one kind at one destination. Every number in the answer is a sum of cells with >= 3 distinct users, so no
 * difference of two numbers (summary vs rows, rows vs rows, includeBack on vs off) can isolate a group of fewer than 3 people. Cells under 3 users
 * are only counted (`hiddenDestinations`) and fall into `noMove`. `masked` means the menu has 1–2 distinct main-entry users, or 1–2 main entries that no open inflow cell covers (cross-menu subtraction, see `uncoveredOpen`); no main entry at all is an
 * honest empty answer (`masked: false`, `entries: 0`).
 */
export function aggregateUsageNext(events: readonly StoredUsageEvent[], menuId: string, includeBack = false): UsageNextScreens {
  const empty = { moved: 0, sameMenu: 0, backOrReturn: 0, noMove: 0 };
  const main = events.filter(isMainUsageEntry);
  const own = main.filter(e => e.menuId === menuId);
  if (own.length === 0) return { menuId, entries: 0, masked: false, summary: empty, next: [], hiddenDestinations: 0 };
  if (new Set(own.map(e => e.userId)).size < USAGE_MASK_K || !uncoveredOpen(own.length - (openInflowEvents(main).get(menuId) ?? 0))) {
    return { menuId, entries: 0, masked: true, summary: empty, next: [], hiddenDestinations: 0 };
  }
  type Kind = 'moved' | 'sameMenu' | 'backOrReturn';
  type Cell = { kind: Kind; dest: string; events: StoredUsageEvent[]; users: Set<string> };
  const cells = new Map<string, Cell>();
  for (const e of main) {
    if (e.fromMenuId !== menuId) continue;
    const back = e.via !== undefined && BACK_VIAS.includes(e.via);
    const kind: Kind = back ? 'backOrReturn' : e.menuId === menuId ? 'sameMenu' : 'moved';
    const key = `${kind}\u0000${e.menuId}`;
    const cell = cells.get(key) ?? { kind, dest: e.menuId, events: [], users: new Set<string>() };
    cell.events.push(e);
    cell.users.add(e.userId);
    cells.set(key, cell);
  }
  const summary = { ...empty };
  for (const c of cells.values()) if (c.users.size >= USAGE_MASK_K) summary[c.kind] += c.events.length;
  summary.noMove = Math.max(0, own.length - summary.moved - summary.sameMenu - summary.backOrReturn);
  // The ranked set: moved cells only, or with includeBack every cell. A destination is named only through an open cell.
  const inSet = [...cells.values()].filter(c => includeBack || c.kind === 'moved');
  const byDest = new Map<string, Cell[]>();
  for (const c of inSet) byDest.set(c.dest, [...(byDest.get(c.dest) ?? []), c]);
  const rows: UsageNextDestination[] = [];
  let hidden = 0;
  const KIND_ORDER: readonly Kind[] = ['moved', 'sameMenu', 'backOrReturn'];
  for (const [dest, all] of byDest) {
    const open = KIND_ORDER.flatMap(k => all.filter(c => c.kind === k && c.users.size >= USAGE_MASK_K));
    if (open.length === 0) { hidden += 1; continue; }
    // Merge the open cells in kind order; a later cell joins only if it adds >= 3 people the row does not have yet ("new people" test),
    // so the user-count difference between includeBack on and off is never 1 or 2.
    const users = new Set<string>();
    const merged: Cell[] = [];
    for (const c of open) {
      const fresh = [...c.users].filter(u => !users.has(u)).length;
      if (merged.length > 0 && fresh < USAGE_MASK_K) continue;
      c.users.forEach(u => users.add(u));
      merged.push(c);
    }
    const events = merged.flatMap(c => c.events);
    // Vias are all-or-nothing: one via kind under 3 users would be differenced out of the others and the count.
    const byVia = new Map<UsageVia, { n: number; users: Set<string> }>();
    for (const e of events) {
      const via: UsageVia = e.via ?? 'link';
      const v = byVia.get(via) ?? { n: 0, users: new Set<string>() };
      v.n += 1;
      v.users.add(e.userId);
      byVia.set(via, v);
    }
    const vias: Partial<Record<UsageVia, number>> = [...byVia.values()].every(v => v.users.size >= USAGE_MASK_K)
      ? Object.fromEntries([...byVia.entries()].map(([via, v]) => [via, v.n]))
      : {};
    rows.push({ menuId: dest, count: events.length, distinctUsers: users.size, vias });
  }
  return {
    menuId,
    entries: own.length,
    masked: false,
    summary,
    next: rows.sort((a, b) => b.count - a.count || (a.menuId < b.menuId ? -1 : a.menuId > b.menuId ? 1 : 0)).slice(0, USAGE_NEXT_LIMIT),
    hiddenDestinations: hidden,
  };
}

/** Test-only store reset (docs/05: manual deletion is a real-adapter concern). Not on the adapter, no UI. */
export function resetUsage() { usageEvents.length = 0; }

/** Read-only store snapshot for tests (e.g. the dwell replace rule). */
export function storedUsage(): readonly StoredUsageEvent[] { return usageEvents; }

export type StoredClientError = ClientErrorReport & { userId: string; receivedAt: number };
const clientErrors: StoredClientError[] = [];
const CLIENT_ERROR_KEYS = ['correlationId', 'menuId', 'spaceId', 'path', 'name'] as const;
const CLIENT_ERROR_CAP = 200;

/**
 * Contained render failures (issue #101). Any signed-in session may report — the person who hit the failure is
 * rarely console:access. Same posture as recordUsage: exactly the declared wire shape (unknown keys rejected,
 * so a client cannot smuggle a URL or Context value in), identifier-shaped `name` and an app-relative `path` (no absolute or protocol-relative URL), no free-text message, whole-call reject, the server
 * stamps userId and receivedAt. Bounded log: the oldest rows drop first.
 */
export async function reportClientError(report: ClientErrorReport, opts?: { role?: RoleId }): Promise<{ accepted: boolean }> {
  const keys = typeof report === 'object' && report !== null ? Object.keys(report) : [];
  const text = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
  const invalid = keys.length !== CLIENT_ERROR_KEYS.length || keys.some(k => !(CLIENT_ERROR_KEYS as readonly string[]).includes(k))
    || !text(report.correlationId, 80) || !report.correlationId.startsWith('client-')
    || invalidUsageId(report.menuId, 80) || invalidUsageId(report.path, 200) || !/^\/(?!\/)/.test(report.path)
    || !validSpaceId(report.spaceId)
    || typeof report.name !== 'string' || !/^[A-Za-z_$][\w$]{0,79}$/.test(report.name);
  if (invalid) return { accepted: false };
  clientErrors.push({ ...report, userId: activeWorld().users[opts?.role ?? role].role, receivedAt: Date.now() });
  if (clientErrors.length > CLIENT_ERROR_CAP) clientErrors.splice(0, clientErrors.length - CLIENT_ERROR_CAP);
  return { accepted: true };
}

/** Read-only store snapshot for tests. Not on the adapter: the console has no client-error read yet. */
export function storedClientErrors(): readonly StoredClientError[] { return clientErrors; }
export function resetClientErrors() { clientErrors.length = 0; }

export type UsageSummaryOptions = { role?: RoleId; latency?: number };

/**
 * Console aggregate read (docs/05 열람 권한). console:access on the pinned role is checked BEFORE any dev
 * scenario (same order as serve(): a missing permission outranks every scenario). Scope, time-domain and
 * partial do not apply to this endpoint. Nothing matched is a successful zero — outcome 'ok' with
 * `menus: []`, never 'empty' (empty would trip the outcome state and hide the zero rows).
 */
export async function usageSummary(range: UsageRange, signal?: AbortSignal, opts?: UsageSummaryOptions): Promise<ApiResponse<UsageSummary>> {
  const s = scenario;
  const requestRole = opts?.role ?? role;
  const correlationId = nextCorrelation();
  await sleep(opts?.latency ?? defaultDelay(80), signal);
  const base = { correlationId, data: null, trust: null, assessments: [] as Assessment[] };
  if (!activeWorld().users[requestRole].permissions.includes('console:access')) return { ...base, outcome: 'forbidden', message: 'No permission console:access' };
  if (s === 'timeout') return { ...base, outcome: 'timeout', recovery: { retryable: true }, message: '조회가 30초 제한을 넘었습니다' };
  if (s === 'error') return { ...base, outcome: 'error', recovery: { retryable: true }, message: '상류 mart 쿼리가 실패했습니다' };
  if (s === 'forbidden') return { ...base, outcome: 'forbidden', message: '권한이 회수되었습니다(시나리오)' };
  if ('from' in range && range.from >= range.to) return { ...base, outcome: 'error', message: 'Invalid usage range' };
  return { ...base, outcome: 'ok', data: aggregateUsage(usageEvents, range) };
}

/**
 * Next-screens aggregate (#605). Same gates and order as `usageSummary` (console:access first, then dev scenarios), then the request shape:
 * `menuId` must match `MENU_ID_PATTERN`, `includeBack` absent or boolean (anything else is outcome `error`). A well-formed menu with no
 * data is `ok` with `masked: false` with `entries: 0` (`masked: true` only for 1–2 distinct main-entry users), never `empty`. No audit row is written.
 */
export async function usageNextScreens(query: UsageNextQuery, signal?: AbortSignal, opts?: UsageSummaryOptions): Promise<ApiResponse<UsageNextScreens>> {
  const s = scenario;
  const requestRole = opts?.role ?? role;
  const correlationId = nextCorrelation();
  await sleep(opts?.latency ?? defaultDelay(80), signal);
  const base = { correlationId, data: null, trust: null, assessments: [] as Assessment[] };
  if (!activeWorld().users[requestRole].permissions.includes('console:access')) return { ...base, outcome: 'forbidden', message: 'No permission console:access' };
  if (s === 'timeout') return { ...base, outcome: 'timeout', recovery: { retryable: true }, message: '조회가 30초 제한을 넘었습니다' };
  if (s === 'error') return { ...base, outcome: 'error', recovery: { retryable: true }, message: '상류 mart 쿼리가 실패했습니다' };
  if (s === 'forbidden') return { ...base, outcome: 'forbidden', message: '권한이 회수되었습니다(시나리오)' };
  const q: unknown = query;
  const menuId = typeof q === 'object' && q !== null ? (q as { menuId?: unknown }).menuId : undefined;
  const includeBack = typeof q === 'object' && q !== null ? (q as { includeBack?: unknown }).includeBack : undefined;
  if (typeof menuId !== 'string' || !MENU_ID_PATTERN.test(menuId) || (includeBack !== undefined && typeof includeBack !== 'boolean')) {
    return { ...base, outcome: 'error', message: 'Invalid usage next-screens query' };
  }
  return { ...base, outcome: 'ok', data: aggregateUsageNext(usageEvents, menuId, includeBack === true) };
}

/**
 * Deterministic demo events for the usage console (#605): one user pool, `receivedAt` fixed. Opt-in — nothing calls it on import, so
 * every other test and the E2E keep an empty store. Hard cases by menu: `seed-solo` (< 3 users, masked), `seed-empty` (no data at
 * all), `seed-tail` (long tail: 4 destinations of >= 3 users, 2 of < 3), `seed-back` (back/return heavy), `seed-loop` (self-loop),
 * `seed-dominant` (one dominant next). Appends to the store; call `resetUsage()` first for a clean set.
 */
export function seedUsageNext(receivedAt = Date.UTC(2026, 10, 1), menuIds: Readonly<Record<string, string>> = {}): void {
  const users = ['seed-u1', 'seed-u2', 'seed-u3', 'seed-u4', 'seed-u5', 'seed-u6'];
  const spaceId = null;
  let n = 0;
  const add = (userId: string, menuId: string, via: UsageVia, fromMenuId: string | null) => {
    n += 1;
    const destination = menuIds[menuId] ?? menuId;
    const from = fromMenuId === null ? null : menuIds[fromMenuId] ?? fromMenuId;
    usageEvents.push({ name: 'entry', menuId: destination, spaceId, path: `/${destination}`, at: receivedAt + n, sessionId: `${userId}-tab`, source: 'main', via, fromMenuId: from, userId, receivedAt: receivedAt + n });
  };
  // `from` stays the menu id of the screen before; each helper writes the menu's own entry (N) and, per move, the destination entry.
  const visit = (menuId: string, who: readonly string[], palette = 0) => who.forEach((u, i) => add(u, menuId, i < palette ? 'palette' : 'sidebar', null));
  const next = (from: string, to: string, who: readonly string[], via: UsageVia = 'link') => who.forEach(u => add(u, to, via, from));
  // seed-solo: two people only → masked.
  visit('seed-solo', users.slice(0, 2));
  next('seed-solo', 'seed-tail', users.slice(0, 2));
  // seed-tail: 24 entries by 6 people (4 of them via palette), 4 visible destinations with >= 3 users (6/5/4/3), two hidden with 1–2 users.
  visit('seed-tail', [...users, ...users, ...users, ...users], 4);
  next('seed-tail', 'seed-d1', users, 'sidebar');
  next('seed-tail', 'seed-d2', users.slice(0, 5), 'crossLink');
  next('seed-tail', 'seed-d3', users.slice(0, 4), 'palette');
  next('seed-tail', 'seed-d4', users.slice(0, 3));
  next('seed-tail', 'seed-d5', users.slice(0, 2));
  next('seed-tail', 'seed-d6', users.slice(0, 1));
  // seed-back: most next entries are back/return.
  visit('seed-back', [...users, ...users, ...users]);
  next('seed-back', 'seed-d1', users, 'history');
  next('seed-back', 'seed-d2', users.slice(0, 4), 'return');
  next('seed-back', 'seed-d3', users.slice(0, 3), 'sidebar');
  // seed-loop: same-menu self-loop next to a moved destination.
  visit('seed-loop', users);
  next('seed-loop', 'seed-loop', users.slice(0, 4), 'link');
  next('seed-loop', 'seed-d1', users.slice(0, 3), 'sidebar');
  // seed-dominant: one dominant next.
  visit('seed-dominant', [...users, ...users, ...users]);
  next('seed-dominant', 'seed-d1', users, 'crossLink');
  next('seed-dominant', 'seed-d1', users, 'crossLink');
  next('seed-dominant', 'seed-d2', users.slice(0, 3), 'drill');
}
