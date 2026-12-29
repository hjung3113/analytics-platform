import type { RequestReads } from '../platform-port/permissions.js';
// `menuQuery` judgment (real-server-checklist §3 steps 1–10) against the server's own declarations.
// Order is contract: shape → params → permission → scope → limits →
// explicit empty set → time domain (`mergeTimeDomain`, time-domain.ts) → handler → row cap → response.
// The module that contributes an endpoint owns the data and its assessments/trust; this file owns
// only the order and the generic checks. It never reads a table.

import { apiResponseSchema, menuQueryContextSchema } from '@ap/contract-schemas';
import { chunkParamsProblem, packColumnarRows } from '@ap/contract-schemas/columnar';
import { z } from 'zod/v4';

import { MenuUpstreamError } from './forwarder.js';

import { tokenDenial } from '../permissions/check-service.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import { hasRequestScope, type ScopeGrant, type ScopeResolver } from './scope-resolver.js';
import type { MenuDispatchRegistry } from './registry.js';
import type { DeclarationFailure } from './stale-declarations.js';
import { judgeTimeDomain, wallClockMs, type SiteTimeDomains, type TimeDomainVerdict } from './time-domain.js';
import type { ContextKey, EndpointOutcome, UntypedEndpointResult, MenuEndpointDeclaration } from './types.js';

export interface QueryAnswer {
  outcome: EndpointOutcome;
  data: unknown;
  assessments: readonly unknown[];
  trust: unknown;
  message?: string;
  recovery?: UntypedEndpointResult['recovery'];
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isCalendarTime = (value: unknown): boolean => !Number.isNaN(wallClockMs(value));

/** The wire fields each applied Context key puts into `context` (`projectContext`, menu-query.ts). */
const WIRE_FIELDS: Readonly<Record<ContextKey, readonly string[]>> = {
  time: ['from', 'to'],
  roomNames: ['roomNames'],
  line: ['lineNames'],
  prcGroup: ['prcGroups'],
  condition: ['condition'],
  selection: ['selection'],
  lot: ['lotIds'],
  ppid: ['ppid'],
  recipe: ['recipeIds'],
  metric: ['metricId', 'metricVersion'],
};

/** Id-set fields: `[]` is an explicit empty set (step 6). */
const SET_FIELDS = ['roomNames', 'lineNames', 'prcGroups', 'selection', 'lotIds', 'recipeIds'] as const;

/** The context fields the endpoint applies, in wire naming, including `membershipBasis` (it travels with condition/prcGroup). */
export function appliedContextFields(declaration: MenuEndpointDeclaration): string[] {
  const { context } = declaration.spec;
  const fields: string[] = [];
  for (const [key, capability] of Object.entries(context) as [ContextKey, string][]) {
    if (capability === 'apply') fields.push(...WIRE_FIELDS[key]);
  }
  if (context.condition === 'apply' || context.prcGroup === 'apply') fields.push('membershipBasis');
  return fields;
}

export type QueryShape =
  | {
      ok: true;
      declaration: MenuEndpointDeclaration;
      context: Record<string, unknown>;
      params: Record<string, unknown>;
      scopeResolver?: ScopeResolver;
      reads?: RequestReads;
      timeDomains?: SiteTimeDomains;
    }
  | ({ ok: false; message: string } & DeclarationFailure);

/** Structured `outcome: 'error'` code for a menu endpoint intentionally not implemented on this server. */
export const ENDPOINT_NOT_IMPLEMENTED_CODE = 'endpoint_not_implemented';

const fail = (message: string): QueryShape => ({ ok: false, message });

/**
 * Whether the body meets the shared request shape (#4459): `context` and `params` are plain objects and the Context holds only wire
 * keys with values the wire schema accepts. Rules between fields and param values are not judged here.
 */
function meetsSharedQueryShape(context: unknown, params: unknown): boolean {
  return isPlain(context) && isPlain(params)
    && Object.keys(context).every((key) => Object.hasOwn(menuQueryContextSchema.shape, key))
    && menuQueryContextSchema.safeParse(context).success;
}

/** Steps 1–2: request shape, then the endpoint's own params value check. DB-free. */
export function judgeQueryShape(body: unknown, registry: MenuDispatchRegistry): QueryShape {
  if (!isPlain(body)) return fail('Malformed menu query');
  const topKeys = Object.keys(body);
  if (
    topKeys.length !== 3 ||
    !['endpoint', 'context', 'params'].every((key) => Object.hasOwn(body, key))
  ) {
    return fail('Malformed menu query');
  }
  /** A refusal that comes from this server's declaration; marked when the body meets the shared request shape (#4459). */
  const failUndeclared = (message: string): QueryShape =>
    ({ ok: false, message, ...(meetsSharedQueryShape(body.context, body.params) ? { undeclared: true as const } : {}) });
  const endpointId = typeof body.endpoint === 'string' ? body.endpoint : undefined;
  const declaration = endpointId !== undefined ? registry.endpoint(endpointId) : undefined;
  if (!declaration) {
    if (endpointId === undefined) return fail('Unknown endpoint');
    return registry.isUnimplementedEndpoint?.(endpointId) ? fail(ENDPOINT_NOT_IMPLEMENTED_CODE) : failUndeclared('Unknown endpoint');
  }
  const { spec } = declaration;


  const { context, params } = body;
  if (!isPlain(context)) return fail(`${spec.id}: context must be an object`);
  const applied = [...(spec.requiresScope ? ['scopeId'] : []), ...appliedContextFields(declaration)];
  for (const key of Object.keys(context)) {
    if (!applied.includes(key)) return failUndeclared(`${spec.id} does not apply context ${key}`);
  }
  for (const key of applied) {
    if (!Object.hasOwn(context, key) || context[key] === undefined) {
      return failUndeclared(`${spec.id} needs context ${key}`);
    }
  }
  const parsed = menuQueryContextSchema.safeParse(context);
  if (!parsed.success) return fail(`${spec.id}: context has an invalid value`);
  if (spec.context.time === 'apply' && (context.from === null || context.to === null)) {
    return fail(`${spec.id}: time needs from and to`);
  }
  if (context.metricVersion != null && context.metricId == null) {
    return fail(`${spec.id}: metricVersion needs metricId`);
  }
  if (context.membershipBasis === 'asOf' && context.condition == null && context.prcGroups == null) {
    return fail(`${spec.id}: asOf needs a condition or PRC groups`);
  }
  // Mirrors createMockAdapter (mock-server query/endpoints.ts): asOf is not supported with a condition.
  if (context.membershipBasis === 'asOf' && context.condition != null) {
    return fail('membership_basis_unsupported');
  }
  // Mirrors the mock: a limits.maxHours endpoint reads the period, so a non-calendar bound is an error.
  if (
    spec.limits?.maxHours !== undefined &&
    (!isCalendarTime(context.from) || !isCalendarTime(context.to))
  ) {
    return fail('invalid request context');
  }
  // Mirrors the mock's missingRequiredContext: null or '' in any field; a required time also needs from < to.
  const missingFields = (key: ContextKey) => WIRE_FIELDS[key].some((field) => context[field] == null || context[field] === '');
  for (const key of spec.requiredContext ?? []) {
    if (missingFields(key)) {
      return failUndeclared(`${spec.id}: required context ${key} is missing`);
    }
    if (key === 'time' && !(wallClockMs(context.from) < wallClockMs(context.to))) {
      return fail(`${spec.id}: required context time is not an increasing period`);
    }
  }

  const alternatives = spec.requiredAnyContext;
  if (alternatives?.length && alternatives.every(key => missingFields(key) || (key === 'time' && !(wallClockMs(context.from) < wallClockMs(context.to))))) {
    const message = `${spec.id}: required context: one of ${alternatives.join(', ')} must be present`;
    return alternatives.every(missingFields) ? failUndeclared(message) : fail(message);
  }

  // Step 7 judges this period; a merging read never reaches the explicit-empty answer with a period it would refuse.
  if (spec.mergeTimeDomain && !(wallClockMs(context.from) < wallClockMs(context.to))) {
    return fail(`${spec.id}: time is not an increasing calendar period`);
  }

  if (!isPlain(params)) return fail(`${spec.id}: params must be an object`);
  // Absent optional params are allowed; required values are the declaration's own `validate`.
  for (const key of Object.keys(params)) {
    if (!spec.paramKeys.includes(key)) return failUndeclared(`${spec.id} takes no param ${key}`);
  }
  if (spec.chunk !== undefined) {
    const chunkProblem = chunkParamsProblem(spec.chunk, context, params);
    if (chunkProblem !== null) return fail(chunkProblem);
  }
  const judged = declaration.validate(params);
  if (!judged.ok) return fail(judged.message);
  return {
    ok: true, declaration, context, params,
    ...(registry.scopeResolver ? { scopeResolver: registry.scopeResolver } : {}),
    ...(registry.timeDomains ? { timeDomains: registry.timeDomains } : {}),
  };
}

const answer = (
  outcome: EndpointOutcome,
  over: Partial<Omit<QueryAnswer, 'outcome'>> = {},
): QueryAnswer => ({ outcome, data: null, assessments: [], trust: null, ...over });

const WALL_CLOCK_HOUR_MS = 3_600_000;

/**
 * Step 5 (equipment): the named count and the resolved count must both be within the limit, and the core judges the
 * first. It is the raw Selection, before any intersection with the condition or room grant. What a condition or an
 * absent Selection resolves to is judged by the upstream, so passing here does not mean the request is within the limit.
 */
function exceededEquipmentLimit(declaration: MenuEndpointDeclaration, context: Record<string, unknown>): string | undefined {
  const limit = declaration.spec.limits?.maxEquipment;
  const selected = Array.isArray(context.selection) ? context.selection.length : 0;
  return limit !== undefined && selected > limit ? `fixed_equipment_limit: ${selected}/${limit}` : undefined;
}

/** Step 5 (hours): return the exceeded wall-clock cap when there is no narrowing Selection. */
function exceededHourLimit(declaration: MenuEndpointDeclaration, context: Record<string, unknown>) {
  const maxHours = declaration.spec.limits?.maxHours;
  if (maxHours === undefined || typeof context.from !== 'string' || typeof context.to !== 'string') {
    return undefined;
  }
  const hours = (wallClockMs(context.to) - wallClockMs(context.from)) / WALL_CLOCK_HOUR_MS;
  const narrowed = Array.isArray(context.selection) && context.selection.length > 0;
  return hours > maxHours && !narrowed ? maxHours : undefined;
}

/** Only the routed core timer creates this reason; caller-supplied upstream errors remain Scope denial. */
class CoreDeadlineExpired extends MenuUpstreamError {
  constructor() { super('timeout'); }
}

/**
 * Scope resolution fails closed; resolver timeouts are owned by the injected adapter. The API-token rule
 * (ADR-0116: owner grants ∩ token scope) is judged here once, before any resolver, so no resolver can skip it.
 */
export async function resolveRequestScopes(
  resolver: ScopeResolver | undefined,
  actor: PlatformActor,
  context: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<readonly ScopeGrant[] | null> {
  return (await judgeRequestScopes(resolver, actor, context, signal)).scopes;
}

type DeniedScope = NonNullable<NonNullable<UntypedEndpointResult['recovery']>['deniedScope']>;
type ScopeJudgment = { scopes: readonly ScopeGrant[]; deniedScope?: never } | { scopes: null; deniedScope?: DeniedScope };

/**
 * `resolveRequestScopes` plus the denied target, named only when the resolver answered and exactly one requested
 * Site or Room is outside the actor's grants (components §19: never guess a target). A token without `scope.read`, a
 * missing or failed resolver, a cancelled read and a denial over several rooms carry no target.
 */
async function judgeRequestScopes(
  resolver: ScopeResolver | undefined,
  actor: PlatformActor,
  context: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ScopeJudgment> {
  if (tokenDenial('scope.read')) return { scopes: null };
  let scopes: readonly ScopeGrant[] | undefined;
  try {
    scopes = await resolver?.resolve(actor, signal);
  } catch {
    if (signal?.aborted && signal.reason instanceof CoreDeadlineExpired) throw signal.reason;
    return { scopes: null };
  }
  if (signal?.aborted || scopes === undefined) return { scopes: null };
  if (scopes.length > 0 && hasRequestScope(context, scopes)) return { scopes };
  const deniedScope = deniedRequestScope(context, scopes);
  return deniedScope ? { scopes: null, deniedScope } : { scopes: null };
}

// The wire schema the SDK reads (`readQueryRecovery`): an ID it would drop is never sent (#2595 review C2).
const wireRecoverySchema = apiResponseSchema(z.unknown()).shape.recovery;

function deniedRequestScope(context: Record<string, unknown>, scopes: readonly ScopeGrant[]): DeniedScope | undefined {
  const target = deniedTarget(context, scopes);
  return target && wireRecoverySchema.safeParse({ deniedScope: target }).success ? target : undefined;
}

function deniedTarget(context: Record<string, unknown>, scopes: readonly ScopeGrant[]): DeniedScope | undefined {
  const site = context.scopeId;
  if (typeof site !== 'string' || site === '') return undefined;
  const grants = scopes.filter(grant => grant.site === site);
  if (!grants.some(grant => grant.rooms.length > 0)) return { kind: 'site', site };
  const rooms = context.roomNames;
  if (!Array.isArray(rooms)) return undefined;
  if (!rooms.every((room): room is string => typeof room === 'string' && room !== '')) return undefined;
  const [room, ...more] = [...new Set(rooms.filter(name => !grants.some(grant => grant.rooms.includes(name))))];
  return room !== undefined && more.length === 0 ? { kind: 'site_room', site, room } : undefined;
}

/**
 * Step 7 (kernel §6.3, ADR-0172): a `mergeTimeDomain` endpoint reaches its handler only when the requested Site's own
 * guarantee covers `[from, to)` in one time domain. Registration guarantees `requiresScope`, an applied time and the
 * guarantees; the reads are repeated so an unvalidated registry still fails closed.
 */
function judgeRequestTimeDomain(shape: Extract<QueryShape, { ok: true }>): TimeDomainVerdict {
  const { scopeId, from, to } = shape.context;
  const windows = typeof scopeId === 'string' ? shape.timeDomains?.get(scopeId) : undefined;
  if (!windows || typeof from !== 'string' || typeof to !== 'string') return { ok: false, message: 'time_domain_unverified' };
  return judgeTimeDomain(windows, from, to);
}

export const unavailableSessionVersion = async (): Promise<string> => {
  throw new Error('Menu dispatch sessionVersion reader is not configured');
};

/** Steps 3–10 for a request that passed `judgeQueryShape`. */
export async function runQuery(
  shape: Extract<QueryShape, { ok: true }>,
  actor: PlatformActor,
  correlationId: string,
  signal?: AbortSignal,
  sessionVersion: () => Promise<string> = unavailableSessionVersion,
  arrivedAtMs?: number,
  sessionActive?: () => Promise<boolean>,
): Promise<QueryAnswer> {
  const timeoutMs = shape.declaration.upstreamTimeoutMs;
  if (timeoutMs === undefined) return runQuerySteps(shape, actor, correlationId, signal, sessionVersion, arrivedAtMs, undefined, undefined, sessionActive);
  const deadlineAtMs = (arrivedAtMs ?? Date.now()) + timeoutMs;
  const core = new AbortController();
  const combined = AbortSignal.any([core.signal, ...(signal ? [signal] : [])]);
  const remaining = deadlineAtMs - Date.now();
  if (remaining <= 0) throw new MenuUpstreamError('timeout');
  const timer = setTimeout(() => core.abort(new CoreDeadlineExpired()), remaining);
  const checkActive = () => {
    if (core.signal.aborted || Date.now() >= deadlineAtMs) throw new MenuUpstreamError('timeout');
    if (combined.aborted) throw new MenuUpstreamError('unavailable');
  };
  let onAbort: () => void = () => {};
  try {
    checkActive();
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new MenuUpstreamError(core.signal.aborted ? 'timeout' : 'unavailable'));
      combined.addEventListener('abort', onAbort, { once: true });
      if (combined.aborted) onAbort();
    });
    const result = await Promise.race([runQuerySteps(shape, actor, correlationId, combined, sessionVersion, arrivedAtMs, deadlineAtMs, checkActive, sessionActive), aborted]);
    checkActive();
    return result;
  } finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', onAbort);
  }
}

async function runQuerySteps(
  shape: Extract<QueryShape, { ok: true }>,
  actor: PlatformActor,
  correlationId: string,
  signal: AbortSignal | undefined,
  sessionVersion: () => Promise<string>,
  arrivedAtMs?: number,
  deadlineAtMs?: number,
  checkActive: () => void = () => {},
  sessionActive?: () => Promise<boolean>,
): Promise<QueryAnswer> {
  const { declaration, context, params } = shape;
  const authorized = shape.reads
    ? await declaration.authorize(actor, undefined, shape.reads)
    : await declaration.authorize(actor);
  checkActive();
  if (!authorized) {
    return answer('forbidden', { message: `No permission ${declaration.spec.permission}` });
  }
  const scopeGrants = shape.reads?.scopeGrants;
  const scopeResolver: ScopeResolver | undefined = scopeGrants
    ? { resolve: (_actor, scopeSignal) => scopeGrants(scopeSignal) }
    : shape.scopeResolver;
  const judgment: ScopeJudgment = declaration.spec.requiresScope
    ? await judgeRequestScopes(scopeResolver, actor, context, signal)
    : { scopes: [] };
  checkActive();
  const { scopes } = judgment;
  if (scopes === null) return answer('forbidden', judgment.deniedScope ? { recovery: { deniedScope: judgment.deniedScope } } : {});
  const equipmentRefusal = exceededEquipmentLimit(declaration, context);
  if (equipmentRefusal !== undefined) return answer('too_large', { message: equipmentRefusal });
  const hourLimit = exceededHourLimit(declaration, context);
  if (hourLimit !== undefined) {
    // The wire field expresses a whole-hour window. Round down to keep it within the declared limit.
    const maxHours = Math.floor(hourLimit);
    return answer('too_large', Number.isSafeInteger(maxHours) && maxHours > 0 ? { recovery: { maxHours } } : {});
  }
  if (SET_FIELDS.some((field) => Array.isArray(context[field]) && context[field].length === 0)) {
    return answer('empty');
  }
  let timeDomainId: string | undefined;
  if (declaration.spec.mergeTimeDomain) {
    const verdict = judgeRequestTimeDomain(shape);
    // The deadline or a cancellation that landed after Scope resolution still stops the handler from starting.
    checkActive();
    if (signal?.aborted) return answer('error', { message: 'time_domain_unverified' });
    if (!verdict.ok) return answer('error', { message: verdict.message });
    timeDomainId = verdict.timeDomainId;
  }
  const result = await declaration.handle({ actor, context, params, correlationId, scopes, sessionVersion, ...(timeDomainId === undefined ? {} : { timeDomainId }), ...(arrivedAtMs === undefined ? {} : { arrivedAtMs }), ...(deadlineAtMs === undefined ? {} : { deadlineAtMs }), ...(signal ? { signal } : {}), ...(sessionActive ? { sessionActive } : {}) });
  const willPackColumns = declaration.spec.columns !== undefined && (result.outcome === 'ok' || result.outcome === 'empty') && !result.preColumnar;
  const data = willPackColumns && result.outcome === 'empty' && result.data === null
    ? []
    : result.data;
  const { maxRows } = declaration.spec.limits ?? {};
  if (maxRows !== undefined && (result.outcome === 'ok' || (result.outcome === 'empty' && result.rowsRead !== undefined) || willPackColumns)) {
    if (!Array.isArray(data)) {
      // Declared a row cap but did not return rows: a declaration misuse, not a data answer.
      return answer('error', { message: `${declaration.spec.id} declares maxRows but returned no rows` });
    }
    if ((result.rowsRead ?? data.length) > maxRows) return answer('too_large');
  }
  if (willPackColumns && declaration.spec.columns !== undefined) {
    if (!Array.isArray(data)) throw new MenuUpstreamError('unavailable');
    const packed = packColumnarRows(data, declaration.spec.columns);
    if (packed === null) throw new MenuUpstreamError('unavailable');
    return answer(packed.count === 0 ? 'empty' : 'ok', {
      data: packed,
      assessments: result.assessments ?? [],
      trust: result.trust ?? null,
      ...(result.message !== undefined ? { message: result.message } : {}),
      ...(result.recovery !== undefined ? { recovery: result.recovery } : {}),
    });
  }
  return answer(result.outcome, {
    data: result.data ?? null,
    assessments: result.assessments ?? [],
    trust: result.trust ?? null,
    ...(result.message !== undefined ? { message: result.message } : {}),
    ...(result.recovery !== undefined ? { recovery: result.recovery } : {}),
  });
}
