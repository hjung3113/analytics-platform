import { chunkParamsProblem, emptyGlobal, projectContext } from '@ap/contracts';
import type { ApiResponse, ColumnarRows, EndpointSpec, GlobalContext } from '@ap/contracts';
import { nextCorrelation, requiredContextProblem, serve, type EndpointOutcome, type MockResponseMetadata } from '../server';
import { contextShapeError } from '../access/context-validation';
import type { Equipment, RoleId } from '../world';

type ColumnarRowsBrand = Exclude<keyof ColumnarRows, 'count' | 'columns'>;
type MockHandlerData<T> = 0 extends (1 & T)
  ? T
  : [T] extends [never]
    ? T
    : [ColumnarRowsBrand] extends [keyof T]
      ? readonly object[]
      : T;

/** A menu's mock handler for one declared endpoint. Lives in the menu's `src/mock/` from step 5 on. */
export type MockEndpoint<P, T, Result extends MockHandlerData<T> | Promise<MockHandlerData<T>> = MockHandlerData<T>> = {
  spec: EndpointSpec<P, T>;
  /**
   * Receives only neutralized input: equipment already resolved by the engine, `context` with non-applied keys reset to
   * "no constraint", and `actor` — the session actor pinned when the request arrived (sources keyed by who asks).
   * The dispatcher supplies `can` for the pinned permission vocabulary. Direct test calls may omit it.
   * Throw `MockRequestError` to refuse a request only the data can judge (e.g. a cursor issued to another actor).
   */
  handle: (input: { equipment: Equipment[]; context: GlobalContext; params: P; actor: RoleId; can?: (permission: string) => boolean; signal?: AbortSignal | undefined }) => Result;
  isEmpty?: (data: MockHandlerData<T>) => boolean;
  /** Overrides period-based Data Trust for non-empty, well-formed mart responses. */
  provisional?: (input: { data: MockHandlerData<T>; params: P; context: GlobalContext }) => boolean;
  /** Supplies Trust and optional assessment evidence for a well-formed mart result, including an empty result. */
  responseMetadata?: (data: MockHandlerData<T>) => MockResponseMetadata;
  /** Caps submitted fixed equipment and any fixed selection proposed by time-domain recovery. */
  maxFixedEquipment?: number;
  /** Trust source shown in Data Trust; defaults like serve(). */
  source?: string;
  /**
   * An additional permission the actor must hold on top of the spec's permission, for a read the real server judges in its
   * handler on top of the declared right (e.g. manager-only picker lists or capability-gated queues): the same `forbidden`
   * answer, before any scenario.
   */
  requires?: EndpointSpec<P, T>['permission'];
  /** False for a non-mart source: no Data Trust and no mart dev scenarios (ServeOptions.mart). Default true. */
  mart?: boolean;
  /** Server-attached metricVersion display value (§2.4 step 9); may depend on the request params. */
  metricVersion?: (input: { context: GlobalContext; params: P }) => string | undefined;
  /** Server-attached parser logic versions of the queried range (Trust.sourceLogicVersions); undefined = unknown, field omitted. */
  sourceLogicVersions?: (input: { context: GlobalContext; params: P }) => string[] | undefined;
  /**
   * Param value check the shape rules cannot express (e.g. a metricVersion the series does not have, #123).
   * Returns an error message to reject the request as `error`, or null. Runs after the shape checks, before
   * permission and data — like an unknown params key, a bad value is a malformed request, not an empty answer.
   */
  validate?: (input: { context: GlobalContext; params: P }) => string | null;
  /**
   * A well-formed answer for a request whose seeded answer is empty (`isEmpty`, or zero rows for a `columns` endpoint), served in its place only by an adapter created
   * with `probeSamples: true`. An outcome check compares a forced outcome with this answer; a dev server never opts in, so the
   * seed stays what a person sees. The outcome engine consumes this sample synchronously.
   */
  probeSample?: (input: { equipment: Equipment[]; context: GlobalContext; params: P; actor: RoleId }) => MockHandlerData<T>;
};

export const defineMockEndpoint = <P, T>(
  spec: EndpointSpec<P, T>,
  impl: Omit<MockEndpoint<P, T>, 'spec'>,
): MockEndpoint<P, T> => ({ spec, ...impl });

/** Opts a query handler into asynchronous work with the request's abort signal. */
export const defineMockAsyncEndpoint = <P, T>(
  spec: EndpointSpec<P, T>,
  impl: Omit<MockEndpoint<P, T, Promise<MockHandlerData<T>>>, 'spec'>,
): MockEndpoint<P, T, Promise<MockHandlerData<T>>> => ({ spec, ...impl });

/** Heterogeneous list (P invariant, see AnyEndpointSpec). */
export type AnyMockEndpoint = MockEndpoint<any, any>;

/** Thrown by a handler to refuse a request for a reason only the data can judge. */
export class MockRequestError extends Error {
  constructor(message: string, readonly outcome: 'error' | 'too_large' | 'ok' | 'timeout' = 'error') {
    super(message);
    this.name = 'MockRequestError';
  }
}

export class MockRegistrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MockRegistrationError';
  }
}

const requestKeys = ['endpoint', 'context', 'params'] as const;
const contextKeys = new Set<keyof GlobalContext>([
  'scopeId', 'from', 'to', 'roomNames', 'lineNames', 'prcGroups', 'membershipBasis', 'condition', 'selection', 'lotIds', 'ppid', 'recipeIds', 'metricId', 'metricVersion',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requestError(message: string, outcome: MockRequestError['outcome'] = 'error'): ApiResponse<unknown> {
  return { outcome, message, data: null, assessments: [], trust: null, correlationId: nextCorrelation() };
}

/**
 * Runs a menu query using the server-owned endpoint declaration. Shape errors return immediately;
 * valid requests enter `serve()` and follow its permission, scenario, scope and data pipeline.
 */
export async function serveEndpoint(
  endpoints: ReadonlyMap<string, AnyMockEndpoint>,
  req: unknown,
  signal?: AbortSignal,
  opts?: { role?: RoleId; latency?: number; endpointOutcomes?: ReadonlyMap<string, EndpointOutcome>; probeSamples?: boolean },
): Promise<ApiResponse<unknown>> {
  if (!isPlainObject(req)) return requestError('request must be a plain object');

  const actualKeys = Object.keys(req);
  const unexpected = actualKeys.find(key => !(requestKeys as readonly string[]).includes(key));
  if (unexpected) return requestError(`unexpected request key ${unexpected}`);
  const missing = requestKeys.find(key => !Object.prototype.hasOwnProperty.call(req, key));
  if (missing) return requestError(`missing request key ${missing}`);
  if (typeof req.endpoint !== 'string') return requestError('request endpoint must be a string');
  if (!isPlainObject(req.context)) return requestError('request context must be a plain object');
  if (!isPlainObject(req.params)) return requestError('request params must be a plain object');

  const endpoint = endpoints.get(req.endpoint);
  if (!endpoint) return requestError(`unknown endpoint ${req.endpoint}`);

  const unknownContextKey = Object.keys(req.context).find(key => !contextKeys.has(key as keyof GlobalContext));
  if (unknownContextKey) return requestError(`unknown context key ${unknownContextKey}`);
  const unknownParamKey = Object.keys(req.params).find(key => !Object.prototype.hasOwnProperty.call(endpoint.spec.paramKeys, key));
  if (unknownParamKey) return requestError(`unknown params key ${unknownParamKey}`);

  const appliedContext = projectContext(endpoint.spec, emptyGlobal);
  const appliedContextKeys = new Set(Object.keys(appliedContext));
  const nonAppliedContextKey = Object.keys(req.context).find(key => !appliedContextKeys.has(key));
  if (nonAppliedContextKey) {
    return requestError(`context key ${nonAppliedContextKey} is not applied by ${endpoint.spec.id}`);
  }

  const missingAppliedContextKey = Object.keys(appliedContext).find(
    key => (req.context as Record<string, unknown>)[key] === undefined,
  );
  if (missingAppliedContextKey) {
    return requestError(`missing context key ${missingAppliedContextKey} for ${endpoint.spec.id}`);
  }

  const invalidContext = contextShapeError(req.context);
  if (invalidContext) return requestError(invalidContext);
  const basis = req.context.membershipBasis;
  if (basis === 'asOf' && req.context.condition != null) return requestError('membership_basis_unsupported');

  if (endpoint.spec.context.time === 'apply') {
    for (const key of ['from', 'to'] as const) {
      if (typeof req.context[key] !== 'string') {
        return requestError(`context key ${key} must be a non-null string for ${endpoint.spec.id}`);
      }
    }
  }

  if (endpoint.spec.context.metric === 'apply' && req.context.metricVersion !== null && req.context.metricId === null) {
    return requestError('context key metricVersion requires metricId (06 §6.1)');
  }

  const requiredError = requiredContextProblem(endpoint.spec, req.context);
  if (requiredError !== null) return requestError(requiredError);

  if (endpoint.spec.chunk !== undefined) {
    const chunkProblem = chunkParamsProblem(endpoint.spec.chunk, req.context, req.params);
    if (chunkProblem !== null) return requestError(chunkProblem);
  }

  // Build handler input from the validated projection; emptyGlobal keeps non-applied fields neutral.
  // No non-applied request key reaches scope resolution, time-domain checks, or the handler.
  const requestedContext = { ...emptyGlobal, ...req.context } as GlobalContext;
  const projected = projectContext(endpoint.spec, requestedContext);
  const global: GlobalContext = { ...emptyGlobal, ...projected };

  try {
    // Inside the boundary: a validator that throws on a malformed runtime value is still an error envelope.
    const invalid = endpoint.validate?.({ context: global, params: req.params });
    if (invalid) return requestError(invalid);
    return await serve({
      endpointId: endpoint.spec.id,
      endpointOutcome: opts?.endpointOutcomes?.get(endpoint.spec.id),
      permission: endpoint.spec.permission,
      extraPermissions: endpoint.requires ? [endpoint.requires] : undefined,
      kinds: [...endpoint.spec.kinds],
      requiresScope: endpoint.spec.requiresScope,
      maxHours: endpoint.spec.limits?.maxHours,
      maxRows: endpoint.spec.limits?.maxRows,
      columns: endpoint.spec.columns,
      maxFixedEquipment: endpoint.maxFixedEquipment,
      maxEquipment: endpoint.spec.limits?.maxEquipment,
      mergeTimeDomain: endpoint.spec.mergeTimeDomain,
      global,
      role: opts?.role,
      latency: opts?.latency,
      signal,
      source: endpoint.source,
      mart: endpoint.mart,
      metricVersionOf: endpoint.metricVersion ? () => endpoint.metricVersion!({ context: global, params: req.params }) : undefined,
      sourceLogicVersionsOf: endpoint.sourceLogicVersions ? () => endpoint.sourceLogicVersions!({ context: global, params: req.params }) : undefined,
      isEmpty: endpoint.isEmpty,
      provisionalOf: endpoint.provisional ? data => endpoint.provisional!({ data, params: req.params, context: global }) : undefined,
      responseMetadata: endpoint.responseMetadata,
      compute: ({ equipment, role, can }) => endpoint.handle({ equipment, context: global, params: req.params, actor: role, can, signal }),
      probeSample: opts?.probeSamples && endpoint.probeSample
        ? ({ equipment, role }) => endpoint.probeSample!({ equipment, context: global, params: req.params, actor: role })
        : undefined,
    });
  } catch (error) {
    // Cancellation is control flow for callers; malformed applied Context is a request error.
    if (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError') throw error;
    if (error instanceof MockRequestError) return requestError(error.message, error.outcome);
    return requestError('invalid request context');
  }
}
