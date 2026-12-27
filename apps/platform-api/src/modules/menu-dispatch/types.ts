import type { RequestReads } from '../platform-port/permissions.js';
// Server-side declarations of the menu ports (`menuQuery` / `menuAction`). The shapes mirror
// `EndpointSpec` / `ActionSpec` of `@ap/contracts` (packages/sdk/contracts/src/menu/menu-query.ts,
// adapter/action.ts) as plain data: platform-api source may not import that package at runtime
// (check-boundaries rule 11, ADR-0073). A module contributes declarations; the dispatch engine
// owns the judgment order (docs/integration/real-server-checklist.md §3) and never any business write.

import type { CapabilityName } from '@ap/feature-shared/core';
import type { ActionHandlerResult as TypedActionHandlerResult, EndpointResult as TypedEndpointResult } from './handler-results.js';

import type { CapabilityRegistry } from '../permissions/check-service.js';
import type { ScopeGrant } from './scope-resolver.js';
import type { Tx } from '../../db/tx.js';
import type { PlatformActor } from '../platform-port/permissions.js';

// Compatibility exports for the held log-knowledge and log-lifecycle modules.
export type {
  UntypedActionHandlerResult as ActionHandlerResult,
  UntypedEndpointResult as EndpointResult,
} from './handler-results.js';
export type { EndpointOutcome, UntypedActionHandlerResult, UntypedEndpointResult } from './handler-results.js';
export type { ClosedWire, WireDrift, WithWireInput } from './wire-shape.js';

/** `ContextKey` of the contract: the capability names a manifest/endpoint declares. */
export const CONTEXT_KEYS = [
  'time',
  'roomNames',
  'line',
  'prcGroup',
  'condition',
  'selection',
  'lot',
  'ppid',
  'recipe',
  'metric',
] as const;
export type ContextKey = (typeof CONTEXT_KEYS)[number];

export interface EndpointDeclarationSpec {
  /** '<group>.<name>', globally unique transport key. */
  id: string;
  /** Owning menu manifest id. */
  menuId: string;
  /** Runtime allow-list of `params` keys; list every key, including optional ones. */
  paramKeys: readonly string[];
  /** The endpoint's own data permission name (declared; never read from the request). */
  permission: string;
  /** Requires an injected Scope resolver at startup. */
  requiresScope: boolean;
  /** Applied Context keys. A key that is absent is unsupported; `reference` is carried, not a filter. */
  context: Partial<Record<ContextKey, 'apply' | 'reference'>>;
  /** Applied Context keys that must be non-null (empty sets stay present). */
  requiredContext?: readonly ContextKey[];
  requiredAnyContext?: readonly ContextKey[];
  /** `maxEquipment` judges the explicit Selection here; the upstream judges the equipment it resolves. */
  limits?: { maxHours?: number; maxRows?: number; maxEquipment?: number };
  /**
   * Merges several equipment on one wall-clock axis (kernel §6.3): step 7 needs a server-owned proof before the handler.
   * Registered only with `requiresScope`, an applied time and the deployment's Site guarantees (ADR-0172).
   */
  mergeTimeDomain: boolean;
  /** Time-windowed chunk read: params must include `from`, `to`, `version`; requires `context.time: 'apply'` and `limits.maxRows`. */
  chunk?: { maxMinutes: number };
  /** Columnar wire packing after row-cap judgment; allowed on any non-paged row-array endpoint. */
  columns?: { dictionary: readonly string[] };
}

export type ParamsJudgment = { ok: true } | { ok: false; message: string };

export interface EndpointHandlerArgs {
  /** Request arrival epoch milliseconds, before authentication and Scope resolution. */
  arrivedAtMs?: number;
  /** Absolute core deadline shared by routed authorization, Scope and connector work. */
  deadlineAtMs?: number;
  actor: PlatformActor;
  /** Full grant set resolved for this request; scope-free endpoints receive an empty set. */
  scopes: readonly ScopeGrant[];
  /** Lazy bootstrap-equivalent revision. Available when the host injects a session reader. */
  sessionVersion(): Promise<string>;
  /** Only the applied Context keys, by their wire names (`from`, `to`, `lineNames`, …). */
  context: Record<string, unknown>;
  params: Record<string, unknown>;
  correlationId: string;
  /** The `timeDomainId` step 7 proved for `[from, to)`; present only on a `mergeTimeDomain` endpoint. */
  timeDomainId?: string;
  /** Fires when the client abandons the request (connection closed before the answer was sent). Absent for a caller that cannot cancel. */
  signal?: AbortSignal;
  /** Re-checks whether a cookie session is still active for this workspace and actor; absent outside HTTP or on token calls. */
  sessionActive?: () => Promise<boolean>;
}

export interface MenuEndpointDeclaration<T = unknown> {
  /** Routed core budget; absent for legacy string forwarding and module-owned handlers. */
  upstreamTimeoutMs?: number;
  spec: EndpointDeclarationSpec;
  /** Maps the declared permission to a platform permission or a capability check. */
  authorize(actor: PlatformActor, tx?: Tx, reads?: RequestReads): Promise<boolean>;
  /** Value check of `params` (keys are already judged). A refusal is an `error`, not an empty result. */
  validate(params: Record<string, unknown>): ParamsJudgment;
  handle(args: EndpointHandlerArgs): Promise<TypedEndpointResult<T>>;
}

export interface FieldError {
  path: readonly string[];
  code: string;
}

export interface ActionDeclarationSpec {
  id: string;
  menuId: string;
  /** Runtime allow-list of `input` keys; list every key, including optional ones. */
  inputKeys: readonly string[];
  permission: string;
  /** Requires an injected Scope resolver at startup. */
  requiresScope: boolean;
  /** `version`: the request carries `expectedVersion`; a mismatch answers `conflict`. */
  concurrency: 'none' | 'version';
  /** Opt in when the action publishes the Kernel-generated key as a UUIDv4 domain ID. */
  idempotencyKeyFormat?: 'uuid-v4';
  /** Endpoint ids of the same menu the Kernel reads again after the write. */
  invalidates: readonly string[];
}

/**
 * Thrown by `currentVersion` or `handle` for a refusal only the database can judge (a duplicate key, an
 * unknown or inactive parent). The engine catches it outside the transaction: the throw rolls the write
 * back, and the answer is `invalid` with these field errors (nothing is recorded for replay).
 */
export class MenuActionInvalidError extends Error {
  readonly fieldErrors: readonly FieldError[];
  constructor(fieldErrors: readonly FieldError[]) {
    super(`invalid: ${fieldErrors.map((e) => `${e.path.join('.')}/${e.code}`).join(', ')}`);
    this.name = 'MenuActionInvalidError';
    this.fieldErrors = fieldErrors;
  }
}

/** A missing or inaccessible target judged by the write handler. */
export class MenuActionNotFoundError extends Error {
  constructor() {
    super('action target not found');
    this.name = 'MenuActionNotFoundError';
  }
}

/**
 * Thrown by `handle` when a lock it waited on let the actor's permission lapse (it re-judged on the same transaction). The engine
 * catches it outside the transaction like `MenuActionInvalidError`: nothing is written or recorded, and the answer is `forbidden`.
 */
export class MenuActionForbiddenError extends Error {
  constructor() {
    super('forbidden');
    this.name = 'MenuActionForbiddenError';
  }
}

export interface ActionHandlerContext {
  correlationId: string;
  /** Validated lowercase dispatcher key; correlationId is tracing metadata, not command identity. */
  idempotencyKey: string;
  /** Validated requested site; null for scope-free actions. Never inferred from the grants. */
  scopeId: string | null;
  scopes: readonly ScopeGrant[];
  signal?: AbortSignal;
}

export type ReplayVisibility = 'visible' | 'missing' | 'forbidden';
export interface ReplayTarget { kind: string; id: string }
export type ReplayJudge = (tx: Tx, actor: PlatformActor, id: string) => Promise<ReplayVisibility>;

/** Every string-valued path of an ok answer's data (for example items[].id), classified. */
export interface ReceiptPaths {
  /** Paths replayTargets reads and judges. */
  targets?: readonly string[];
  /** ID-capable paths that are not judged, each with its reason. */
  metadata?: Readonly<Record<string, string>>;
  /** Wire formats that exclude UUID spelling, such as enums, counters, hashes and timestamps. */
  fixed?: readonly string[];
}

export interface MenuActionDeclaration<T = unknown> {
  spec: ActionDeclarationSpec;
  receiptPaths: ReceiptPaths;
  /** Pure declaration of objects named by the request and receipt data, in judgment order. */
  replayTargets(input: Record<string, unknown>, receipt: unknown): readonly ReplayTarget[];
  /**
   * Judged before replay, again on the transaction after the idempotency lock, after step 7's version read with the re-read
   * actor, and as the final pre-commit and matched-replay authority check when `authorizeAtCommit` is absent (#4174).
   * `input` is the raw request input (not yet validated: read it defensively) for a right that depends on it, e.g. the receiver
   * of a handoff, so a cached replay is judged too. Because the engine also calls `authorize` after `handle`, `authorize` must
   * not read state that the action itself changes; otherwise declare `authorizeAtCommit`.
   * After shape and key checks, an action may opt in to concealing a viewer-bound target by throwing
   * `MenuActionNotFoundError` before checking permission. This returns `not_found` before Scope resolution.
   * The same refusal applies after the lock wait. Other actions follow permission then Scope then replay.
   */
  authorize(actor: PlatformActor, tx: Tx, input?: Record<string, unknown>): Promise<boolean>;
  /** Optional preflight visibility deferred until a fingerprint mismatch is known, to preserve the original refusal. */
  authorizeKeyMismatch?(actor: PlatformActor, tx: Tx, input: Record<string, unknown>): Promise<boolean>;
  /** Value check of `input` (keys are already judged); an empty list means valid. */
  validate(input: Record<string, unknown>): readonly FieldError[];
  /** Required for `concurrency: 'version'`. `null` = the target does not exist (`not_found`). Lock the target here. */
  currentVersion?(tx: Tx, actor: PlatformActor, input: Record<string, unknown>, ctx: ActionHandlerContext): Promise<string | null>;
  /** The write. Same transaction as the idempotency record; the handler writes its own audit rows. */
  handle(
    tx: Tx,
    actor: PlatformActor,
    input: Record<string, unknown>,
    ctx: ActionHandlerContext,
  ): Promise<TypedActionHandlerResult<T>>;
  /**
   * Optional override for the final pre-commit and matched-replay judgment (#3431, #4174). Declare only when the right after the
   * write differs from `authorize` (for example when `authorize` reads state the action itself changes, performs target visibility
   * checks already judged under locks, or returns a distinct refusal). Every action gets the pre-commit judgment as the LAST
   * statement of its write transaction (after `handle`, its audit rows and the idempotency record) and on matched replay: token
   * active → actor re-read on `tx` → `authorizeAtCommit ?? authorize`. `false` answers `forbidden`; a throw of
   * `MenuActionInvalidError` / `MenuActionForbiddenError` answers as it does from `handle`. Either way the transaction rolls back.
   * It states the action's full right as it must hold AFTER the write, so it must not read state the action itself changes.
   */
  authorizeAtCommit?(actor: PlatformActor, tx: Tx, input: Record<string, unknown>): Promise<boolean>;
}

/**
 * A menu permission a module declares (#1667): bootstrap and the access directory list `permission` for exactly the actors who hold
 * `capability` by the module's write decision — the capability check, then the Admin bypass declared once in
 * `CAPABILITY_META.adminModuleBypass`. A User who may never hold the capability is already refused by the check service
 * (`NOT_FOR_USER_ROLE`), so neither rule is repeated here. Data, not a callback, so the platform port can resolve every
 * declared permission of an actor from one batched read.
 */
export interface MenuPermissionDeclaration {
  /** The menu permission name the endpoints/actions declare (`<namespace>:<name>`). Unique across the registry and never a kernel permission. */
  permission: string;
  /** A platform capability or one the deployment bundle declares (ADR-0157); the server's registry must hold it. */
  capability: CapabilityName;
}

/** What one module contributes to the dispatch registry. */
export interface MenuDispatchContribution {
  endpoints?: readonly MenuEndpointDeclaration[];
  /** Client-declared endpoint ids intentionally not implemented on this server yet; answered with `endpoint_not_implemented` unless another contribution registers them. */
  unimplementedEndpoints?: readonly string[];
  /**
   * Set by the declaration-bundle contribution (#4459): registration is refused when any contribution implements an id of its
   * `unimplementedEndpoints`, so an operator's list cannot go stale. A module's own list stays overridable.
   */
  unimplementedMustStayAbsent?: true;
  actions?: readonly MenuActionDeclaration[];

  replayJudges?: Readonly<Record<string, ReplayJudge>>;
  /** The menu permissions this module's declarations use; a new menu permission is added here, not in `platform-port/permissions.ts`. */
  permissions?: readonly MenuPermissionDeclaration[];
  /**
   * The capability registry this contribution's declarations judge with (ADR-0157): only the declaration-bundle contribution
   * carries one. The server adopts it as its single registry, so its check, token and permission services and this
   * contribution's own check service read the same vocabulary.
   */
  capabilities?: CapabilityRegistry;
  /**
   * The menu declaration snapshot this contribution was checked against (#4459, ADR-0156): only the declaration-bundle contribution
   * carries it, on both assembly paths. The registry requires every id to be served and gives both ports the digest.
   */
  declarationSnapshot?: { readonly endpointIds: readonly string[]; readonly digest: string };
}

export type ActionOutcome = 'ok' | 'invalid' | 'conflict' | 'forbidden' | 'not_found' | 'error';

/** The write envelope on the wire (`ActionResponse`, packages/sdk/contracts/src/adapter/action.ts). */
export interface ActionAnswer {
  outcome: ActionOutcome;
  data: unknown;
  version: string | null;
  fieldErrors: readonly FieldError[];
  replayed: boolean;
  correlationId: string;
  message?: string;
}

type HandlerDeclaration = {
  spec: { id: string };
  handle: (...args: never[]) => Promise<{ data: unknown }>;
};

type HandlerData<D extends HandlerDeclaration> = Awaited<ReturnType<D['handle']>>['data'];

const typedHandlers = new WeakMap<HandlerDeclaration['handle'], Set<string>>();

/** Mark the actual handler for its registered ID, after TypeScript has resolved its return type. */
export function markTypedHandler<D extends HandlerDeclaration>(
  declaration: D & (unknown extends HandlerData<D> ? never : unknown),
): D {
  const ids = typedHandlers.get(declaration.handle) ?? new Set<string>();
  ids.add(declaration.spec.id);
  typedHandlers.set(declaration.handle, ids);
  return declaration;
}

export function hasTypedHandler(declaration: HandlerDeclaration): boolean {
  return typedHandlers.get(declaration.handle)?.has(declaration.spec.id) ?? false;
}
