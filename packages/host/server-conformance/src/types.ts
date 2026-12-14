import type {
  AddressStateStore, ActionResponse, AnyActionSpec, AnyEndpointSpec, ClientErrorReport, EntityRef, GlobalContext, Permission, PlatformAdapter, SavedViewStore, ShareSnapshotStore, UsageEvent,
} from '@ap/contracts';
import type { OptionPortSamples } from './plan/ports/selection-ports';
import type { SavedViewPortSamples } from './plan/ports/saved-views';
import type { AddressStatePortSamples } from './plan/ports/address-states';
export type { AddressStatePortSamples } from './plan/ports/address-states';
import type { ShareSnapshotPortSamples } from './plan/ports/share-snapshots';
export type { OptionPortSamples } from './plan/ports/selection-ports';
export type { SavedViewPortSamples } from './plan/ports/saved-views';
export type { ShareSnapshotPortSamples } from './plan/ports/share-snapshots';

/** One `SavedViewStore` member — the saved-view port is not a `PlatformAdapter` method (ADR-0099, #1131). */
export type SavedViewPortMethod = keyof SavedViewStore;
export type ShareSnapshotPortMethod = keyof ShareSnapshotStore;
/** Adapter members are gated by `implemented`; injected store members are gated by their samples. */
export type AddressStatePortMethod = keyof AddressStateStore;
export type ConformanceUse = PortMethod | SavedViewPortMethod | ShareSnapshotPortMethod | AddressStatePortMethod;

export type ConformanceCase = {
  spec: AnyEndpointSpec;
  /** Params the granted actor's request succeeds with (`ok` or `empty`). Must be a plain object. */
  params: Record<string, unknown>;
  /** Valid applied Context sample values, merged with the harness Scope/period before projection. */
  context?: Partial<GlobalContext>;
  /**
   * Params whose result exceeds the spec's declared `limits.maxRows`. The check is derived when both the declaration
   * and this sample exist; it expects `too_large` with no data (#175). A declaration without this sample plans a
   * skipped check instead of silently dropping the rule.
   */
  oversizeParams?: Record<string, unknown>;
  /**
   * Applied Context samples for a spec with `limits.maxEquipment` (#4057): `atLimit` resolves to exactly that many
   * equipment, `overLimit` to one more. Narrow those two by something the server resolves (room, line, condition) where the
   * endpoint applies one: the Platform core judges a named Selection itself, so a Selection sample never reaches an
   * upstream's own count. `overSelected` names more than the limit in `selection` while other Context narrows it to within
   * the limit; both counts must be within it, so it is refused. A declaration without this sample, or without
   * `overSelected` on an endpoint that applies `selection`, plans a skipped check.
   */
  equipmentLimit?: { atLimit: Partial<GlobalContext>; overLimit: Partial<GlobalContext>; overSelected?: Partial<GlobalContext> };
};

/**
 * One declared write (ADR-0054, checklist §3–§4) and an `input` the granted actor's request succeeds with. The kit mints
 * its own idempotency keys. A `concurrency: 'version'` action also needs `currentVersion`: the target's current
 * version, read before each fresh successful write.
 */
export type ActionCase = {
  spec: AnyActionSpec;
  input: Record<string, unknown>;
  currentVersion?: () => Promise<string>;
};

/**
 * Sample inputs for the port checks (#152): destinations, charts and events the granted actor may use — a
 * readable destination, an annotable chart, a valid usage entry, a valid client error report, and a second
 * site the actor also holds a grant in.
 */
export type PortSamples = {
  options?: OptionPortSamples;
  /** A declared endpoint plus app-owned axis values that demonstrate narrowing. */
  condition?: { endpoint: string; axisA: { id: string; values: readonly [string, string] }; axisB: { id: string; value: string }; nonHistoryAxisId: string };
  /**
   * A destination the granted actor may read: a site-scoped type at `ref.scopeId: context.scopeId` whose room is
   * granted (a siteless type like 지표 cannot pass the site/Scope checks — checklist §4); `permission` is that
   * type's view permission. `ungrantedRoomRef` (optional, 06 §22 room re-check): a real destination at
   * `context.scopeId` in a room the granted account does NOT hold. Present → the getEntity/entityAudit room
   * re-checks run; absent → they plan visible skipped checks instead of silently dropping the rule (#175 pattern).
   */
  entity: { ref: EntityRef; permission: Permission; ungrantedRoomRef?: EntityRef };
  /** A chart the granted actor may annotate, the permission it needs, and a valid range on that chart's axis — naive wall-clock on a time axis, category labels on a category axis (06 §16). */
  annotation: { chartId: string; from: string; to: string; permission: Permission };
  /**
   * Identity fields (menuId·spaceId·path·sessionId) of a usage event the granted account may record; `name`, `at` and dwell fields are ignored — the kit builds its own entry/dwell.
   * The global-menu check clones this sample with `spaceId: null` (null is always valid on this port, so a missing separate global sample does not skip it).
   */
  usage: UsageEvent;
  /** A valid client error report. The global-menu check clones it with `spaceId: null` rather than skipping. */
  clientError: ClientErrorReport;
  /** A second site the granted actor holds a grant in (annotation isolation). */
  otherGrantedScopeId: string;
  /**
   * Optional: the `userId` of a person the granted session can see (it may be the session's own id). The lookupPeople check
   * requires `lookupPeople([id, unknown])` to return exactly that person with the exact `GroupMember` shape; without it the
   * check can only prove shape and absence, so an always-empty implementation passes — it ends as a run-time skip with this reason.
   */
  visiblePersonId?: string;
  /**
   * The saved-view store port (ADR-0099) with its two actors: `user`, a plain owner without the approval right, and
   * `admin`, the approver (`console:access`). Absent → every saved-view check stays a visible skip (#1131).
   */
  savedViews?: SavedViewPortSamples;
  shareSnapshots?: ShareSnapshotPortSamples;
  /** State-mode checks are opt-in when the deployment supplies a sample. */
  addressStates?: AddressStatePortSamples;
};

/** One `PlatformAdapter` member — the unit a server declares as implemented (#674). */
export type PortMethod = keyof PlatformAdapter;

export type ServerConformanceHarness = {
  adapter: PlatformAdapter;
  /**
   * The port methods this server implements (#674). Absent = every method. A check that calls a method outside the
   * list is planned as skipped with ` — not implemented: <methods>` in its id: the gap stays visible (a readiness
   * table), never a pass and never a failure.
   */
  implemented?: readonly PortMethod[];
  /**
   * False when the server grants no sites yet (`session().scopes` is `[]` — the feature backend until site·room
   * grants exist, ADR-0069 decision 8). Every check that needs a granted site is then planned as skipped with
   * ` — no site grants` — every check of a Scope-requiring endpoint or action among them (each request carries
   * `context.scopeId`) — so `context.scopeId`, `foreignScopeId` and `ports.otherGrantedScopeId` are placeholders no run
   * check sends. Default true.
   */
  siteGrants?: boolean;
  cases: readonly ConformanceCase[];
  /** Applied Context values a granted request uses: a granted site and an absolute period inside every endpoint limit. */
  context: { scopeId: string; from: string; to: string };
  /** A site the granted actor holds no grant for — one the server knows: an unknown id answers `unknown_scope`, not `forbidden`, and fails the foreign-site check (checklist §4). */
  foreignScopeId: string;
  ports: PortSamples;
  /** Declared writes to derive the menuAction checks from. Absent or empty plans one visible skipped check (`actions: no sample`). */
  actions?: readonly ActionCase[];
  /**
   * Deadline in milliseconds for each asynchronous adapter or saved-view store call. Defaults to 60,000 ms.
   * The active batch settles after a call times out, then checks that have not started are reported as failed.
   * An explicit check `timeoutMs` can still end the whole check sooner.
   * If a harness raises this above about 55 seconds, also raise the suite timeout (default 120 seconds)
   * with the third argument to `describeServerConformance`.
   */
  callTimeoutMs?: number;
  /**
   * Withdraw the granted actor's access to the sampled destination in the current session and return a cleanup that
   * restores the grant. The kit calls this as the granted actor between two identical getEntity requests, after all
   * other checks. The hook and its cleanup must settle: the kit awaits both and applies no deadline to either.
   * Without the hook, the withdrawal check is visibly skipped.
   */
  withdrawGrant?: (ref: EntityRef) => Promise<() => void | Promise<void>>;
  /**
   * Run `fn` as the granted actor: every case permission plus `ports.entity.permission`,
   * `ports.annotation.permission` and every action permission, holding grants at `context.scopeId` and `ports.otherGrantedScopeId`.
   * It need not hold `console:access`.
   */
  asGranted<T>(fn: () => Promise<T>): Promise<T>;
  /**
   * Run `fn` as the granted actor minus `permission`. Called with every case permission plus
   * `ports.entity.permission`, `ports.annotation.permission`, every action permission and `console:access` — a permission the
   * granted account does not hold (e.g. `console:access`) means the granted account itself, so a team
   * provisioning one account per removed permission needs exactly that set (checklist §4).
   */
  withoutPermission<T>(permission: Permission, fn: () => Promise<T>): Promise<T>;
  /** Run `fn` as an actor holding `console:access` (the console reads) — a different account from the granted one in practice. */
  asConsole<T>(fn: () => Promise<T>): Promise<T>;
  /**
   * Run `fn` as a second user, distinct from the granted one, who can annotate: `ports.annotation.permission` and a
   * grant at `context.scopeId`. The author-only delete check uses it as "another user" — a refusal only proves
   * authorship when this account is allowed to annotate, so the kit first proves it can (#399).
   */
  asOtherAnnotator<T>(fn: () => Promise<T>): Promise<T>;
  /**
   * Checks this server is known not to meet yet, each by its check id and the reason (#2894). The id is the check's own
   * name without a plan-time skip suffix (` — not implemented: …`, ` — no site grants`, …), so a declaration stays valid
   * when an `implemented` or sample change starts skipping the check; it is then reported `skipped`. A declared check that
   * fails is reported as `known-limitation`, not `failed`; one that passes fails the run (remove the stale declaration); a
   * declaration naming no planned check throws before anything runs. Absent = none: results are unchanged.
   */
  knownLimitations?: readonly KnownLimitation[];
};

/** A check the server is known not to meet: its id (without a plan-time skip suffix) and a non-empty reason (#2894). */
export type KnownLimitation = { id: string; reason: string };

/** One check: `run` resolves to null when the adapter conforms, otherwise to the reason it does not. */
export type ConformanceCheck = {
  id: string;
  /** The id before a plan-time skip appended its reason; `knownLimitations` names checks by it (#2894). Absent = `id`. */
  baseId?: string;
  /**
   * 'granted' checks run concurrently as the granted actor; 'console' checks run concurrently as the console
   * actor after the granted batch; 'sequential' checks run one at a time after the console batch and before
   * the permission checks — their `run` switches actors itself (never inside a concurrent batch: the mock's
   * role is global, so a mid-batch switch would race the other checks); 'permission' checks run one at a
   * time to check a missing permission or grant; 'skipped' checks never run (#175: a maxRows declaration with no oversize
   * sample) — they surface in the plan and as `it.skip` in the vitest suite so the gap stays visible.
   */
  mode: 'granted' | 'console' | 'sequential' | 'permission' | 'skipped';
  /**
   * True for checks whose method does not answer an envelope: the non-envelope methods (checklist §2:
   * `session`, `subscribe`, `validateScope`) and the fire-and-forget `recordUsage`/`reportClientError` (they
   * may reject) — a throw there is not "refusing to answer an envelope", so the failure message says the
   * method threw/rejected instead.
   */
  nonEnvelope?: boolean;
  /** Own deadline for this check (ms), beside the suite's: a check that builds or sends a large body names it. A check still running at the deadline fails by name. */
  timeoutMs?: number;
  /** The port methods `run` calls — `PlatformAdapter` members are gated by `harness.implemented`, store members by their sample's presence; a missing method turns the check into a skipped one. */
  uses?: readonly ConformanceUse[];
  /** The check needs a granted site; `harness.siteGrants: false` turns it into a skipped one. */
  needsSites?: boolean;
  /**
   * null = conforms, a string = the reason it does not, `{ skipped }` = the run found a precondition missing (a visible skip, never a pass).
   * Checks with an explicit `timeoutMs` use the supplied adapter so the runner can clear their call timers at check end.
   */
  run: (deadlineAdapter?: PlatformAdapter) => Promise<string | null | ConformanceSkipped>;
};
/** A check that decided at run time it has nothing to judge (e.g. a server that does not page `entityAudit`). */
export type ConformanceSkipped = { skipped: string };

/**
 * The four compatibility states (#1706, #2894): `passed`; `known-limitation` — failed, and the harness declared it with a
 * reason (`failure` keeps the check's message); `failed`; `skipped` — not tested (planned but not run, e.g. no oversize
 * sample, or a run-time precondition missing). Only `passed` is a pass. `failure` is null unless `failed` or `known-limitation`.
 */
export type ConformanceResult = {
  id: string;
  status: 'passed' | 'failed' | 'skipped' | 'known-limitation';
  failure: string | null;
  /** Why a run-time skip happened (plan-time skips say it in the id), or the declared reason of a known limitation. */
  reason?: string;
};
