// Capability vocabulary for the Permission module.
//
// Naming: `{module}.{action}` — keep names module-prefixed so the registry
// remains scannable and the permission UI can group by module.
//
// Sensitive marker: certain capabilities require a reason on request per
// docs/architecture/platform-api/05-permission-policy.md ## Sensitive Permissions.
// `workspace.admin` is the concrete Slice 1 implementation of the policy
// doc's "Admin permission" entry and is therefore Sensitive — a request for
// it must carry a non-empty reason and the audit detail must mark it
// `sensitive: true`. See F-014 in `.review/SLICE-1-REVIEW.md`.

import { ROLE_LEVEL_VALUES, type RoleLevel } from './actors.js';

export const CAPABILITIES = [
  'scope.read',
  'saved_view.approve',
  'workspace.read',
  'workspace.admin',
  'voc.triage',
  'voc.read',
  'voc.read_public',
  'voc.create',
  'finding.read',
  'finding.manage',
  'task_request.self_approve',
  'survey.read',
  'survey.manage',
  'survey.read_personal_responses',
  'survey.export',
  'knowledge.catalog.manage',
  'knowledge.catalog.import',
  'knowledge.item.publish',
  'knowledge.spec.publish',
  'improvement.manage',
  'lifecycle.project.manage',
  'lifecycle.round.manage',
  'lifecycle.issue.contribute',
  'lifecycle.issue.link',
  'lifecycle.issue.triage',
  'lifecycle.gate.decide',
  'lifecycle.item.decide',
  'lifecycle.followup.request',
  'knowledge.draft.create',
  'explorer.source.read',
  'validation.catalog.report',
  'explorer.export',
  'explorer.investigate',
  'explorer.handoff',
  'dataset.manage',
  'dataset.baseline.approve',
  'dataset.suite.run',
  'knowledge.access.manage',
  'eqv.view',
  'eqv.layout.edit',
  'eqv.layout.publish',
  'eqv.rules.edit',
  'eqv.dictionary.global_edit',
  'eqv.mapping.publish',
  'eqv.window.import',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/**
 * How the workspace-admin role is satisfied *above* the generic
 * `roleSatisfies` layer in `modules/permissions/check-service.ts`.
 *
 * `roleSatisfies` only covers the Slice 1 role-derived set (`workspace.read`,
 * `workspace.admin`, `voc.triage`, `voc.read`). Several domain modules layer an
 * additional admin bypass on top of it, and those bypasses are part of the
 * access contract — not local shortcuts. This field is the single declaration
 * of that layering so the advisory `GET /me/permissions/check` decision cannot
 * drift from what the enforcing route will actually do (issue #372).
 *
 * - `none` — admin gets nothing beyond `roleSatisfies` for this capability.
 * - `unless_denied` — admin is allowed unless an explicit deny applies; the
 *   module runs the scoped check first and returns it when the reason is
 *   `explicit_deny`. See `modules/surveys/authorization.ts`.
 * - `always` — the module short-circuits on `role_level === 'admin'` before
 *   consulting Permission at all. See `modules/findings/authorization.ts` and
 *   `modules/task-requests/service.ts`.
 */
export type AdminModuleBypass = 'none' | 'unless_denied' | 'always';
/** Grant unit of a capability: workspace (default, including Managed System scopes) or site_room (Site / Site·room only). */
export type CapabilityGrantScope = 'workspace' | 'site_room';

export const FINDING_SCREEN_ROLE_FLOOR = 'developer' satisfies RoleLevel;

export interface CapabilityMeta {
  /** When true, permission_requests must include a non-empty reason. */
  sensitive: boolean;
  /** Admin-role satisfaction layered above `roleSatisfies`. */
  adminModuleBypass: AdminModuleBypass;
  /** Minimum role for the associated screens. This hint does not limit where the grant itself applies. */
  screenRoleFloor?: RoleLevel;
  /**
   * ADR-0116 decision 4: high-risk capability that only a human login session may exercise. An API token is
   * refused (`permission.session_required`) even when the capability is in its scopes, and it cannot be
   * listed as a scope at issue. Single declaration; `check-service` and token issue both read it.
   */
  sessionOnly?: true;
  /**
   * #1491 (ADR-0122): the mirror of `sessionOnly`. Only an API token may exercise the capability; a human login
   * session is refused (`token_required`) even when its actor holds a grant. The effective right of a token call is
   * still the token owner's current grant ∩ the token's scopes (ADR-0116), so the capability stays an ordinary
   * grant on the system Actor (or issuer) and an ordinary scope on the token.
   */
  tokenOnly?: true;
}

/**
 * Authoritative per-capability metadata. The shape is intentionally an object
 * (not a Set/list of sensitive caps) so future entries can carry additional
 * fields — display labels, default expiry policy, audit hooks — without
 * another rename.
 */
export const CAPABILITY_META: Readonly<Record<Capability, CapabilityMeta>> = {
  // The four role-derived Slice 1 capabilities are satisfied by `roleSatisfies`
  // itself, so no module layers anything on top: `adminModuleBypass: 'none'`.
  // ADR-0154: carrier for site/room grants; no role or module bypass.
  'scope.read': { sensitive: false, adminModuleBypass: 'none' },
  // Saved View independently checks console:access; this capability only represents the space delegation.
  'saved_view.approve': { sensitive: true, adminModuleBypass: 'none', sessionOnly: true },
  'workspace.read': { sensitive: false, adminModuleBypass: 'none' },
  'workspace.admin': { sensitive: true, adminModuleBypass: 'none', sessionOnly: true },
  // voc.triage: NOT sensitive — Developers may request it for a specific MS.
  'voc.triage': { sensitive: false, adminModuleBypass: 'none' },
  // voc.read: NOT sensitive — Developers may request it for a specific MS to view VOCs.
  'voc.read': { sensitive: false, adminModuleBypass: 'none' },
  // voc.read_public (ADR-0110 decision 3): the public part of a VOC (`/vocs/public`). Requestable by every
  // role for one Managed System; it never widens voc.read, the operator surfaces or the FO ADR-0031 rule.
  'voc.read_public': { sensitive: false, adminModuleBypass: 'none' },
  // voc.create (#1358, ADR-0113): files a VOC in one Managed System whose `voc_create_mode` is `restricted`. Not sensitive.
  // `canCreateVoc` lets Admin through unless an explicit deny applies, so the advisory check mirrors `unless_denied`.
  'voc.create': { sensitive: false, adminModuleBypass: 'unless_denied' },
  // Finding point authorization short-circuits on the admin role before
  // consulting Permission (`modules/findings/authorization.ts`).
  'finding.read': { sensitive: false, adminModuleBypass: 'always', screenRoleFloor: FINDING_SCREEN_ROLE_FLOOR },
  'finding.manage': { sensitive: false, adminModuleBypass: 'always', screenRoleFloor: FINDING_SCREEN_ROLE_FLOOR },
  // Self-approval is sensitive because it bypasses normal reviewer separation.
  // `hasSelfApprovalCapability` still short-circuits on the admin role.
  'task_request.self_approve': { sensitive: true, adminModuleBypass: 'always', sessionOnly: true },
  // survey.read: NOT sensitive — Developers may request scoped read access for a Managed System.
  // FO ADR-0033 §C: Admin may bypass, but an explicit deny still wins.
  'survey.read': { sensitive: false, adminModuleBypass: 'unless_denied' },
  // Survey creation and management are sensitive actions for a Managed System.
  // FO ADR-0033 §C: same Admin bypass as survey.read, explicit deny dominant.
  'survey.manage': { sensitive: true, adminModuleBypass: 'unless_denied' },
  // Workspace Admin does not bypass this by role alone; explicit permission is required.
  // See docs/product/features/07-survey-system.md and FO ADR-0033 §C ("no role bypass, including Admin").
  'survey.read_personal_responses': { sensitive: true, adminModuleBypass: 'none' },
  // Workspace Admin does not bypass this by role alone; explicit permission is required.
  // See docs/product/features/07-survey-system.md and FO ADR-0033 §C ("no role bypass, including Admin").
  'survey.export': { sensitive: true, adminModuleBypass: 'none' },
  // Log knowledge catalog (ADR-0107 decision 3): workspace-scoped (no Managed System), not sensitive;
  // the Admin role always holds them.
  'knowledge.catalog.manage': { sensitive: false, adminModuleBypass: 'always' },
  'knowledge.catalog.import': { sensitive: false, adminModuleBypass: 'always' },
  // Log knowledge items (ADR-0109): same shape as the catalog rights; writes a published item.
  'knowledge.item.publish': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
  // Log knowledge model specs (ADR-0111): same shape; seals (publishes) a model spec revision.
  'knowledge.spec.publish': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
  // Improvement items (#1328 b): workspace-scoped, not sensitive; writes items. User role refused (supported-scope policy).
  'improvement.manage': { sensitive: false, adminModuleBypass: 'always' },
  // Log lifecycle (#1444 c): workspace-scoped, not sensitive; development projects and validation rounds. User role refused (supported-scope policy).
  'lifecycle.project.manage': { sensitive: false, adminModuleBypass: 'always' },
  'lifecycle.round.manage': { sensitive: false, adminModuleBypass: 'always' },
  // Human discussion rights are explicit grants for every role, including User and Admin.
  'lifecycle.issue.contribute': { sensitive: false, adminModuleBypass: 'none', sessionOnly: true },
  'lifecycle.issue.link': { sensitive: false, adminModuleBypass: 'none', sessionOnly: true },
  // Issue state changes (#1808 H3): explicit grant, no role bypass; unlike the two above, a User recipient is refused (supported-scope policy).
  'lifecycle.issue.triage': { sensitive: false, adminModuleBypass: 'none', sessionOnly: true },
  // ADR-0181: explicit human Workspace grants for VF review decisions and follow-up requests.
  'lifecycle.item.decide': { sensitive: true, adminModuleBypass: 'none', sessionOnly: true },
  'lifecycle.followup.request': { sensitive: true, adminModuleBypass: 'none', sessionOnly: true },
  // Log lifecycle Gate (#1446 e, ADR-0116 decision 4): the business approval of a stage. A human decision: sensitive (a request states a reason, and the
  // permission rows stay out of the audit projection allow-list) and session-only (a token, personal or service, is refused before any write).
  // Admin passes through the module bypass; a User role is refused by the supported-scope policy; Developer holds it only by an explicit grant.
  'lifecycle.gate.decide': { sensitive: true, adminModuleBypass: 'always', sessionOnly: true },
  // Log knowledge drafts (#1198 a): workspace-scoped, not sensitive; a human submits a draft of a new or revised item. Admin always; Developer and User by grant (owner answer #1198 Q2).
  'knowledge.draft.create': { sensitive: false, adminModuleBypass: 'always' },
  // Log explorer source read (#1469, design log-explorer §4): reads original log text through the Source adapter. Workspace-wide grant; the Source owner (`sourceOwner`) is judged per request on top (`SourceOwnerAccess`). No Admin role bypass: the text belongs to its Source owner. A token may carry it, with the daily body budget (#1472). Sensitive: a request states a reason, and the permission rows stay out of the platform audit projection allow-list (adding it there is a migration, not part of this node).
  'explorer.source.read': { sensitive: true, adminModuleBypass: 'none' },
  // Log explorer export (#1472, design log-explorer §4.1): hands original log text out of the platform as a CSV/JSONL download. Its own right, never implied by `explorer.source.read` (a read-only token cannot export). Same shape as the read: workspace-wide grant plus the Source owner rule, no Admin bypass, sensitive, may be a token scope.
  'explorer.export': { sensitive: true, adminModuleBypass: 'none' },
  // Log explorer investigation (#1472 registers the token scope; the investigation actions are node b): workspace-scoped, no Admin bypass. Sensitive for the same reason as the read: it is granted with a stated reason and stays out of the audit projection allow-list (no migration).
  'explorer.investigate': { sensitive: true, adminModuleBypass: 'none' },
  // Log explorer evidence-location handoff (#1474 X-h, design log-explorer §4.1): hands body-free pointers to a Round or a knowledge draft. Its own right so a token or person can investigate without handing off; the receiver re-judges its own capability. Workspace-scoped, sensitive, no Admin bypass (same shape as `explorer.investigate`), may be a token scope.
  'explorer.handoff': { sensitive: true, adminModuleBypass: 'none' },
  // Validation catalog report (#1491, ADR-0122): the Validator posts its rule catalog snapshot over a service token.
  // Token-only (never a human session) and no Admin bypass: the token owner needs the grant itself.
  'validation.catalog.report': { sensitive: false, adminModuleBypass: 'none', tokenOnly: true },
  // Log test datasets (#1477 D-a): workspace-scoped, not sensitive, session-only (design §9 defers token calls); datasets, their revisions and candidates. User role refused (supported-scope policy).
  'dataset.manage': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
  // Log test dataset baseline approval (#1478 D-b, design log-test-datasets §5): workspace-scoped, sensitive (a stated reason; permission rows stay out of the audit projection allow-list), session-only. No Admin role bypass (the approval boundary is a grant, like the sensitive log explorer rights). Self-approval is allowed and recorded. User role refused (supported-scope policy).
  'dataset.baseline.approve': { sensitive: true, adminModuleBypass: 'none', sessionOnly: true },
  // Log test dataset suite runs (#1479 D-c, design log-test-datasets §5): workspace-scoped, NOT sensitive (a run spends worker capacity but exposes no data the actor could not read: the same shape as `lifecycle.round.manage`), session-only (design §9 defers token calls). The Admin role holds it; a Developer by grant; a User never (the CURRENT role is checked on every run, like `dataset.baseline.approve`). A per-user cap on concurrent runs bounds the capacity it can spend.
  'dataset.suite.run': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
  // Log knowledge object access (#1504 S-a, ADR-0124): sets `access_mode` and adds/revokes allow/deny rules of a model, SW version or Item. Workspace-scoped, session-only (ADR-0116 decision 4: a permission grant is never token-callable). Admin holds it by role but has NO read bypass: reads judge the rules like anyone's. Sensitive: a grant states a reason and its permission rows stay out of the platform audit projection allow-list (adding it there is a migration, not part of this node).
  'knowledge.access.manage': { sensitive: true, adminModuleBypass: 'always', sessionOnly: true },
  // Equipment visualization server module (#1645, ADR-0135): workspace-scoped, not sensitive. `eqv.view` reads Layouts, Revisions and Templates; the
  // Admin role holds all three. Layout editing and publishing (publishing is also the approval, ADR-0135) are session-only like `knowledge.item.publish`.
  // Real-server Site Scope is enforced by these capabilities alone until #1087.
  'eqv.view': { sensitive: false, adminModuleBypass: 'always' },
  'eqv.layout.edit': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
  'eqv.layout.publish': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
  // Equipment Onboarding (#1658, ADR-0139): alias rules and Type Dictionary edits below global scope (`eqv.rules.edit`), any global-scope write
  // (`eqv.dictionary.global_edit`: a global row changes every equipment) and Mapping publish (`eqv.mapping.publish`, which also writes the Binding).
  // Workspace-scoped, not sensitive, session-only like `eqv.layout.publish`.
  'eqv.rules.edit': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
  'eqv.dictionary.global_edit': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
  'eqv.mapping.publish': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
  // Sample Window import, replace and retire and equipment registration (#1658): workspace-scoped, session-only like the other eqv writes.
  'eqv.window.import': { sensitive: false, adminModuleBypass: 'always', sessionOnly: true },
};

/**
 * Which Managed System a grant or request of each platform capability names (#3837). `none`: workspace-wide only, the
 * request carries no system; `optional`: one system or the whole workspace; `required`: exactly one system. The server's
 * supported-scope policy and the permission request screen both read this one declaration, so a new capability cannot
 * be added without stating its scope (a hand copy on the screen once missed three and every such request was refused).
 * `scope.read` (a Site·공정 target, ADR-0154) and `saved_view.approve` (a direct space grant) never name a Managed System,
 * so they are not in the table: `managedSystemScopeOf` answers `null` for them and the policy offers no candidate.
 */
export type ManagedSystemScope = 'none' | 'optional' | 'required';
/** The two platform capabilities that never name a Managed System. */
export const NO_MANAGED_SYSTEM_CAPABILITIES = ['scope.read', 'saved_view.approve'] as const satisfies readonly Capability[];
type NoManagedSystemCapability = (typeof NO_MANAGED_SYSTEM_CAPABILITIES)[number];
const takesNoManagedSystem = (capability: Capability): capability is NoManagedSystemCapability =>
  (NO_MANAGED_SYSTEM_CAPABILITIES as readonly Capability[]).includes(capability);
export type ManagedSystemScopedCapability = Exclude<Capability, NoManagedSystemCapability>;
export const CAPABILITY_MANAGED_SYSTEM_SCOPE: Readonly<Record<ManagedSystemScopedCapability, ManagedSystemScope>> = {
  'workspace.read': 'none',
  'workspace.admin': 'none',
  'voc.triage': 'required',
  'voc.read': 'required',
  'voc.read_public': 'required',
  'voc.create': 'required',
  'finding.read': 'required',
  'finding.manage': 'required',
  'task_request.self_approve': 'required',
  'survey.read': 'required',
  'survey.manage': 'required',
  'survey.read_personal_responses': 'required',
  'survey.export': 'optional',
  'knowledge.catalog.manage': 'none',
  'knowledge.catalog.import': 'none',
  'knowledge.item.publish': 'none',
  'knowledge.spec.publish': 'none',
  'improvement.manage': 'none',
  'lifecycle.project.manage': 'none',
  'lifecycle.round.manage': 'none',
  'lifecycle.issue.contribute': 'none',
  'lifecycle.issue.link': 'none',
  'lifecycle.issue.triage': 'none',
  'lifecycle.gate.decide': 'none',
  'lifecycle.item.decide': 'none',
  'lifecycle.followup.request': 'none',
  'knowledge.draft.create': 'none',
  'explorer.source.read': 'none',
  'validation.catalog.report': 'none',
  'explorer.export': 'none',
  'explorer.investigate': 'none',
  'explorer.handoff': 'none',
  'dataset.manage': 'none',
  'dataset.baseline.approve': 'none',
  'dataset.suite.run': 'none',
  'knowledge.access.manage': 'none',
  'eqv.view': 'none',
  'eqv.layout.edit': 'none',
  'eqv.layout.publish': 'none',
  'eqv.rules.edit': 'none',
  'eqv.dictionary.global_edit': 'none',
  'eqv.mapping.publish': 'none',
  'eqv.window.import': 'none',
};

/** The Managed System scope of a platform capability, or `null` for the two that are never requested or granted with one. */
export function managedSystemScopeOf(capability: Capability): ManagedSystemScope | null {
  return takesNoManagedSystem(capability) ? null : CAPABILITY_MANAGED_SYSTEM_SCOPE[capability];
}

/**
 * Whether a person may ask for the capability through an ordinary permission request (#3837). The server refuses the
 * rest and the request screen does not offer them: `workspace.admin` comes only through the approval path, `scope.read`
 * through a Site·공정 target request (ADR-0154) and `saved_view.approve` only as a direct space grant.
 */
export function isOrdinarilyRequestable(capability: Capability): boolean {
  return capability !== 'workspace.admin' && capability !== 'scope.read' && capability !== 'saved_view.approve';
}

/** ADR-0107: a User cannot receive these (request, approval, direct grant); Admin-only restrictions are judged below. */
export const NOT_FOR_USER_ROLE: ReadonlySet<Capability> = new Set([
  'knowledge.catalog.manage',
  'knowledge.catalog.import',
  'knowledge.item.publish',
  'knowledge.spec.publish',
  'improvement.manage',
  'lifecycle.project.manage',
  'lifecycle.round.manage',
  'explorer.investigate',
  'explorer.handoff',
  'dataset.manage',
  'dataset.baseline.approve',
  'lifecycle.gate.decide',
  'lifecycle.issue.triage',
  'dataset.suite.run',
  'knowledge.access.manage',
  'eqv.layout.edit',
  'eqv.layout.publish',
  'eqv.rules.edit',
  'eqv.dictionary.global_edit',
  'eqv.mapping.publish',
  'eqv.window.import',
]);

/** True when the User role may never exercise this capability, whatever grant rows exist (#1531). */
export function isNotForUserRole(capability: Capability): boolean {
  return NOT_FOR_USER_ROLE.has(capability);
}

/**
 * Whether an actor of this Role Level may ever hold the platform capability: a User never holds the `NOT_FOR_USER_ROLE`
 * ones (ADR-0107) and only an Admin holds `knowledge.access.manage`. The server refuses a request, approval or direct
 * grant that breaks it; the permission request screen offers only what the requester may hold (#3837).
 */
export function roleLevelMayHold(capability: Capability, roleLevel: string | undefined): boolean {
  if (roleLevel === 'user' && NOT_FOR_USER_ROLE.has(capability)) return false;
  return capability !== 'knowledge.access.manage' || roleLevel === 'admin';
}

export function isCapability(value: string): value is Capability {
  return (CAPABILITIES as readonly string[]).includes(value);
}

/** Whether the role meets the screen prerequisite, assuming a valid grant. */
export function grantOpensScreensFor(capability: string, roleLevel: RoleLevel): boolean {
  const floor = isCapability(capability) ? CAPABILITY_META[capability].screenRoleFloor : undefined;
  return floor === undefined || ROLE_LEVEL_VALUES.indexOf(roleLevel) <= ROLE_LEVEL_VALUES.indexOf(floor);
}

export function isSensitiveCapability(cap: Capability): boolean {
  return CAPABILITY_META[cap].sensitive;
}

export function adminModuleBypassFor(cap: Capability): AdminModuleBypass {
  return CAPABILITY_META[cap].adminModuleBypass;
}

export function isSessionOnlyCapability(cap: Capability): boolean {
  return CAPABILITY_META[cap].sessionOnly === true;
}

export function isTokenOnlyCapability(cap: Capability): boolean {
  return CAPABILITY_META[cap].tokenOnly === true;
}

/** Platform capabilities granted per Site or process (ADR-0192): they take only `site`/`site_room` grants and never open a menu. */
const SITE_ROOM_CAPABILITIES: ReadonlySet<Capability> = new Set<Capability>(['scope.read']);

export function grantScopeFor(cap: Capability): CapabilityGrantScope {
  return SITE_ROOM_CAPABILITIES.has(cap) ? 'site_room' : 'workspace';
}

/** Capability names an API token may carry as scopes: non-session-only capabilities. */
export const TOKEN_SCOPE_CAPABILITIES: readonly Capability[] = CAPABILITIES.filter(
  (cap) => !isSessionOnlyCapability(cap),
);

/**
 * Scopes an API token may carry that are NOT capabilities (ADR-0117 decision 9): they exist only on a token, are never
 * a grant, request or role right, and no human session holds them. `validation.worker` lets a token call the
 * validation queue's worker REST (claim, heartbeat, result, fail); only a service token may carry it.
 */
export const TOKEN_ONLY_SCOPES = ['validation.worker'] as const;
export type TokenOnlyScope = (typeof TOKEN_ONLY_SCOPES)[number];

export function isTokenOnlyScope(value: string): value is TokenOnlyScope {
  return (TOKEN_ONLY_SCOPES as readonly string[]).includes(value);
}

/**
 * ADR-0157 decision 3: a capability a deployment's declaration bundle declares lives only under this reserved prefix, so a
 * new platform name never collides with a deployed declaration and a removed declaration never reads as a platform grant.
 * `CAPABILITIES` and `TOKEN_ONLY_SCOPES` never use it (pinned by a test).
 */
export const DECLARED_CAPABILITY_PREFIX = 'ext.';
/** Upper bound of a declared capability id (`permission.*.capability` columns are `text`; the cap keeps ids readable). */
export const DECLARED_CAPABILITY_ID_MAX = 64;
/** Upper bound of a declared capability's display name; screens render it as plain text only (ADR-0157 decision 9). */
export const DECLARED_CAPABILITY_DISPLAY_NAME_MAX = 80;
/** `ext.` then two or more dot-separated segments of lower-case letters, digits and `_` (e.g. `ext.widget.annotate`). */
export const DECLARED_CAPABILITY_ID_PATTERN = /^ext(?:\.[a-z0-9_]+){2,}$/;

/** A capability name under the reserved prefix. Whether a deployment declares it is the server's registry question. */
export type DeclaredCapabilityId = `ext.${string}`;
/** The storage vocabulary of a server: a platform capability or a declared one (ADR-0157 decision 7). */
export type CapabilityName = Capability | DeclaredCapabilityId;

/** True when the value follows the declared-capability grammar (prefix, charset, length). Not a declaration check. */
export function isDeclaredCapabilityId(value: string): value is DeclaredCapabilityId {
  return value.length <= DECLARED_CAPABILITY_ID_MAX && DECLARED_CAPABILITY_ID_PATTERN.test(value);
}
