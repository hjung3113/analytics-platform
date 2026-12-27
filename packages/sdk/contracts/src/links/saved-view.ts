import type { SavedViewKind, ViewVisibility } from './saved-view-policy.js';
import { invalidMenuViewPanels, type MenuViewPanels } from './menu-view-panels.js';
import { CUSTOM_GROUP_FIXED_MAX } from './custom-group.js';
import { forbiddenKey, isForbiddenSavedViewKey, malformedTextPath, nonSerializable } from './saved-view-json.js';
import type { GlobalContext, Pair } from './url.js';
import type { Result } from './result.js';
import { isTableViewStates, type TableViewState } from './table-view-state.js';

/** Anything JSON.stringify round-trips; saved payloads never hold functions, undefined or cycles. */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export const CUSTOM_GROUP_AXIS = 'customGroup';
export { CUSTOM_GROUP_FIXED_MAX } from './custom-group.js';
export type CustomGroupTarget = { rule: Readonly<Record<string, readonly string[]>> } | { fixed: readonly string[] };

/**
 * Serializable partial map of the supported Context keys. `scopeId` is never a key here: the Scope a content version was saved in is
 * `savedScopeId` on the view (metadata, #2175), and restore still re-validates the current Scope on the server.
 * A relative period (`hours` back from the server anchor) and an absolute `from`/`to` are different rules.
 */
export type SavedViewContext = Partial<Pick<GlobalContext, 'from' | 'to' | 'condition' | 'selection' | 'membershipBasis' | 'lineNames' | 'prcGroups' | 'roomNames'>> & {
  relativePeriod?: { hours: number };
};

/**
 * The Scope the content (the current or approved copy, or an official view's pending proposal) was saved in, or absent when it was saved with no Scope or
 * before this field existed (#2175). Metadata, never authority: nothing checks it against a grant. Restore uses it only to leave Site-bound values out of
 * another Scope (`@ap/kernel` `siteBoundDropped`). Max length: `SAVED_SCOPE_ID_MAX`.
 */
export const SAVED_SCOPE_ID_MAX = 200;
export type SavedViewBase = { id: string; schemaVersion: 1; kind: SavedViewKind; name: string; ownerId: string; version: number; updatedAt: number };
export type ConditionSetView = SavedViewBase & { kind: 'condition-set'; context: SavedViewContext; savedScopeId?: string };
export type CustomGroupView = SavedViewBase & { kind: 'custom-group'; savedScopeId: string; target: CustomGroupTarget };
export type MenuView = SavedViewBase & {
  kind: 'menu-view';
  /** The owner put this view in My Menus. Absence means no nav entry. */
  myMenu?: true;
  menuId: string;
  menuSchemaVersion: number;
  context: SavedViewContext;
  savedScopeId?: string;
  /** Page-owned URL keys, in the existing URL codec shape. */
  page: Pair[] | Record<string, string[]>;
  chartOptions: Record<string, JsonValue>;
  /** Engine-neutral arrangement; never an engine's raw JSON. */
  layout: JsonValue;
  /** Null uses the panels declared by this menu. */
  panels: MenuViewPanels | null;
  /** The stored panel configuration could not be read and is represented by null. */
  panelsUnreadable?: true;
  tables?: Record<string, TableViewState>;
};

export type { SavedViewKind, ViewVisibility } from './saved-view-policy.js';
export { projectSavedViewVisibility } from './saved-view-policy.js';

export type ViewApproval = 'none' | 'pending' | 'approved' | 'rejected';
/** Visibility and approval are separate fields; a personal default is a user setting (`getDefaultId`), not a view field. */
export type ViewSharing = { visibility: ViewVisibility; approval: ViewApproval; approvalNote?: string };
export type SavedView = (ConditionSetView | MenuView | CustomGroupView) & ViewSharing;

/** What a caller proposes to save; the store assigns id, owner, version, time and starts private with approval `none`. */
export type ConditionSetDraft = { schemaVersion: 1; kind: 'condition-set'; name: string; context: SavedViewContext; savedScopeId?: string };
export type MenuViewDraft = Omit<MenuView, 'id' | 'ownerId' | 'version' | 'updatedAt' | 'panelsUnreadable'>;
export type CustomGroupDraft = Omit<CustomGroupView, 'id' | 'ownerId' | 'version' | 'updatedAt'>;
export type SavedViewDraft = ConditionSetDraft | MenuViewDraft | CustomGroupDraft;

import { summarizeOfficialViewEdit as editSummary, summarizeOfficialViewRequest as requestSummary, type OfficialViewSummarySource } from './saved-view-policy.js';

// Stored menu drafts can carry unreadable legacy panel JSON. Summaries compare it without reinterpreting it.
type ApprovalDraft = ConditionSetDraft | (Omit<MenuViewDraft, 'panels'> & { panels?: unknown }) | CustomGroupDraft;
/** What the summary reads: a draft (the parameter the SDK entry always took), or a store's own record of one. */
type ApprovalSummarySource = Exclude<ApprovalDraft, CustomGroupDraft> | OfficialViewSummarySource;

/** Describe the fields that reapproving an official view would publish. The parameters stay the draft types (#3294 review: `Parameters<>` consumers read draft fields). */
export function summarizeOfficialViewEdit(approved: Exclude<ApprovalDraft, CustomGroupDraft>, proposed: ApprovalDraft): string[] {
  return editSummary(approved, proposed);
}

/**
 * The change summary of an official application: `summarizeOfficialViewEdit` against the approved copy, or, for a first
 * publication (`approved` is `null`: the view is not official now), one line naming the view.
 */
export function summarizeOfficialViewRequest(approved: ApprovalSummarySource | null, proposed: ApprovalDraft | OfficialViewSummarySource): string[] {
  return requestSummary(approved, proposed);
}

export type { OfficialViewSummarySource };

/** `menuSchemaVersion` is for menu views only: a migration that rewrote the content raises it in the same write. */
/** `savedScopeId: null` clears the recorded Scope (an overwrite made with no current Scope). `myMenu: false` clears the nav entry. */
export type SavedViewPatch = { name?: string; myMenu?: boolean; target?: CustomGroupTarget; menuSchemaVersion?: number; context?: SavedViewContext; savedScopeId?: string | null; page?: MenuView['page']; chartOptions?: MenuView['chartOptions']; layout?: JsonValue; panels?: MenuView['panels']; tables?: MenuView['tables'] };

export type ViewGroup = { id: string; kind: 'org-team' | 'custom'; name: string; memberCount: number; managerIds?: string[] };
/** `affiliation` tells same-named people apart in people search and member lists. */
export type GroupMember = {
  userId: string;
  displayName: string;
  affiliation: string;
  /** Search and group responses only. A confirmed login ID or full address for an internal namesake. */
  disambiguation?: string;
  /** Editable group responses only. The member editor may use this in place of the directory display name. */
  personDisplayName?: string;
};

/** Per-object actions the store computes; the UI is built from these, never from a single role. */
export type ViewCapabilities = { canView: boolean; canCopy: boolean; canEdit: boolean; canShare: boolean; canApprove: boolean; canRevoke: boolean; canWithdraw?: boolean; reason?: string };
/** An org team has `canEditMembers: false`. */
export type GroupCapabilities = { canView: boolean; canEditMembers: boolean; canRename: boolean; canDelete: boolean };

/** Out of permission: no name, no content, only why. */
export type DeniedSavedView = { id: string; denied: true; reason: string };
export type SavedViewEntry = { denied?: false; view: SavedView; capabilities: ViewCapabilities };
export type SavedViewListItem = SavedViewEntry | DeniedSavedView;
export type ViewGroupEntry = { group: ViewGroup; members: readonly GroupMember[]; capabilities: GroupCapabilities };

export type { Result } from './result.js';

/** The application behind an approval state. The store knows it; the view itself does not. */
export type ApprovalRequestInfo = {
  viewId: string;
  requestedBy: string;
  requestedAt: number;
  /** The view version the approval would publish. */
  targetVersion: number;
  /** Plain lines for what the application changes. */
  changes: readonly string[];
  /** Registry Space of the approval stage, when the menu belongs to one. */
  approverSpace?: string;
  /** Previous approved menu copy, only when the store authorizes reading it independently. */
  approvedCopy?: Extract<SavedView, { kind: 'menu-view' }>;
  rejectReason?: string;
};

/** `menuId: null` lists condition sets unless `kind: 'custom-group'` is supplied. */
export type SavedViewKey = { userId: string; menuId: string | null; kind?: 'custom-group' };
export type ExpectedVersion = { expectedVersion: number };

export type SavedViewDeletionReceipt = { id: string; version: number };
export type SavedViewRestoreReceipt = SavedViewDeletionReceipt & { notRestored: number };

type PersonPresentationOptions = { personPresentation: true };

/** Async port injected into the provider like QueryHistoryStore (not a server adapter). */
export type SavedViewStore = {
  list(key: SavedViewKey): Promise<readonly SavedViewListItem[]>;
  /** Marked menu views the actor owns or receives through people or group sharing. Own first, then shared, each by updatedAt descending and id ascending. An absent method means an empty list. */
  listMyMenus?(userId: string): Promise<readonly SavedViewEntry[]>;
  get(id: string): Promise<SavedViewListItem | null>;
  /** With `idempotencyKey` (UUIDv4), a repeat of the same draft answers the saved view as it is now, or `invalid`/`not-found` if it was deleted since; stores may ignore it. */
  save(input: SavedViewDraft, opts?: { idempotencyKey?: string }): Promise<Result<SavedViewEntry>>;
  update(id: string, patch: SavedViewPatch, opts: ExpectedVersion): Promise<Result<SavedViewEntry>>;
  /** Undo-capable stores return the tombstone version. Legacy stores may return null. */
  remove(id: string, opts?: { expectedVersion?: number; idempotencyKey?: string }): Promise<Result<SavedViewDeletionReceipt | null>>;
  /** Restores an owned tombstone. expectedVersion is the version from the deletion receipt. */
  restore?(id: string, opts: ExpectedVersion & { idempotencyKey: string }): Promise<Result<SavedViewRestoreReceipt>>;
  setDefault(key: SavedViewKey, id: string | null): Promise<Result<null>>;
  getDefaultId(key: SavedViewKey): Promise<string | null>;
  setVisibility(id: string, visibility: ViewVisibility, opts: ExpectedVersion): Promise<Result<SavedViewEntry>>;
  /** Takes no visibility: asking for approval never changes who can see the view. */
  requestOfficial(id: string, opts: ExpectedVersion): Promise<Result<SavedViewEntry>>;
  /** Withdraws the owner's pending official request. Absent on stores without withdrawal support. */
  withdraw?(id: string, opts: ExpectedVersion): Promise<Result<SavedViewEntry>>;
  decide(id: string, decision: 'approve' | 'reject', note: string | undefined, opts: ExpectedVersion): Promise<Result<SavedViewEntry>>;
  revoke(id: string, opts: ExpectedVersion): Promise<Result<SavedViewEntry>>;
  /** Applications of this key's views, only for their requester or someone who can approve or revoke them. */
  listApprovalRequests(key: SavedViewKey): Promise<readonly ApprovalRequestInfo[]>;
  listGroups(options?: PersonPresentationOptions): Promise<readonly ViewGroupEntry[]>;
  createGroup(input: { name: string; memberIds: string[] }, options?: PersonPresentationOptions): Promise<Result<ViewGroupEntry>>;
  updateGroup(id: string, patch: { name?: string; addMembers?: string[]; removeMembers?: string[] }, options?: PersonPresentationOptions): Promise<Result<ViewGroupEntry>>;
  searchPeople(query: string, signal: AbortSignal, options?: PersonPresentationOptions): Promise<readonly GroupMember[]>;
};

/** People search by free text, in the shape of `SavedViewStore.searchPeople`; the menu platform and the people pickers share it. */
export type PeopleSearch = SavedViewStore['searchPeople'];

export type ChangeLine = { key: string; before: JsonValue; after: JsonValue; note?: string };
export type MigrateResult = { ok: true; view: MenuViewDraft; preview: ChangeLine[] } | { ok: false; reason: string };

/** A menu declares what it can save; Kernel consumes it. */
export type SavedViewSupport = {
  menuId: string;
  menuSchemaVersion: number;
  contextKeys: readonly string[];
  pageKeys: readonly string[];
  /** Turns page-key values into a serializable form. */
  serialize?(page: Record<string, unknown>): Record<string, JsonValue>;
  /** Meaning-preserving upgrade of a view saved at `from`; the preview is shown before the user confirms. */
  migrate?(from: number, view: MenuViewDraft): MigrateResult;
};

export type ApprovalAction = 'request' | 'approve' | 'reject' | 'revoke' | 'withdraw';
/**
 * Allowed transitions: none→pending, pending→approved|rejected, approved→none, rejected→pending (re-application is also
 * `request`). `withdraw` is the owner taking back a pending request: a first request returns to none, an edit of an
 * approved view returns to its approved copy; the store picks the target, so the row lists both.
 */
export const APPROVAL_TRANSITIONS: Readonly<Record<ApprovalAction, { from: readonly ViewApproval[]; to: readonly ViewApproval[] }>> = {
  request: { from: ['none', 'rejected'], to: ['pending'] },
  approve: { from: ['pending'], to: ['approved'] },
  reject: { from: ['pending'], to: ['rejected'] },
  revoke: { from: ['approved'], to: ['none'] },
  withdraw: { from: ['pending'], to: ['none', 'approved'] },
};
/** Visibility is not an input. */
export function canTransition(approval: ViewApproval, action: ApprovalAction): boolean {
  return APPROVAL_TRANSITIONS[action].from.includes(approval);
}

export { isForbiddenSavedViewKey } from './saved-view-json.js';

const invalid = (detail: string): Result<never> => ({ ok: false, reason: 'invalid', detail });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
const isNullOr = (check: (v: unknown) => boolean) => (v: unknown) => v === null || check(v);
const CONTEXT_SHAPES: Record<string, (v: unknown) => boolean> = {
  from: isNullOr(v => typeof v === 'string'),
  to: isNullOr(v => typeof v === 'string'),
  selection: isNullOr(isStringArray),
  lineNames: isNullOr(isStringArray),
  prcGroups: isNullOr(isStringArray),
  roomNames: isNullOr(isStringArray),
  membershipBasis: v => v === null || v === 'asOf',
  condition: isNullOr(v => isObject(v) && Object.values(v).every(axis => isStringArray(axis) && axis.length > 0)),
  relativePeriod: v => isObject(v) && Object.keys(v).length === 1 && typeof v.hours === 'number' && Number.isFinite(v.hours),
};

function invalidContext(context: Record<string, unknown>): string | null {
  for (const [k, v] of Object.entries(context)) {
    const shape = Object.hasOwn(CONTEXT_SHAPES, k) ? CONTEXT_SHAPES[k] : undefined;
    if (!shape) return `context.${k} is not a savable key`;
    if (!shape(v)) return `context.${k} has the wrong shape`;
  }
  return null;
}

/** Both page representations (pairs and key map) keep applied keys regardless of name and validate the value shape. */
function invalidPage(page: unknown): string | null {
  if (Array.isArray(page)) {
    for (const [i, pair] of page.entries()) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') return `page[${i}] must be a [key, value] pair`;
    }
    return null;
  }
  for (const [k, v] of Object.entries(page as Record<string, unknown>)) {
    if (!isStringArray(v)) return `page.${k} must be a string array`;
  }
  return null;
}

/**
 * Pure check of a draft before it is saved, including the versioned menu panel configuration and its connections.
 * `allowMalformedText` is for reading rows stored before the text rule (#2991): a store keeps and shows them, and only a new save or edit is refused.
 */
export function validateSavedView(input: unknown): Result<SavedViewDraft>;
export function validateSavedView(input: unknown, options: { allowMalformedText?: boolean }): Result<SavedViewDraft>;
export function validateSavedView(input: unknown, options?: unknown): Result<SavedViewDraft> {
  if (!isObject(input)) return invalid('view must be an object');
  // A callback caller (`drafts.map(validateSavedView)`) passes an index here: only an explicit `true` opts out.
  const badText = isObject(options) && options.allowMalformedText === true ? null : malformedTextPath(input);
  if (badText) return invalid(`${badText} holds NUL or an unpaired surrogate`);
  if ('panelsUnreadable' in input) return invalid('panelsUnreadable is read-only');
  if (input.schemaVersion !== 1) return invalid('unknown schemaVersion');
  if (typeof input.name !== 'string' || input.name.trim() === '') return invalid('name is empty');
  if ('savedScopeId' in input && (typeof input.savedScopeId !== 'string' || input.savedScopeId === '' || input.savedScopeId.length > SAVED_SCOPE_ID_MAX)) return invalid('savedScopeId must be a non-empty Scope id');
  if (input.kind !== 'custom-group') {
    if (!isObject(input.context)) return invalid('context must be an object');
    const badContext = invalidContext(input.context);
    if (badContext) return invalid(badContext);
    if ('target' in input) return invalid('target is only for custom groups');
  }
  const menuOnly = ['page', 'chartOptions', 'layout', 'panels', 'tables', 'myMenu'];
  if (input.kind === 'custom-group') {
    if ('visibility' in input && (!isObject(input.visibility) || (input.visibility.kind !== 'private' && input.visibility.kind !== 'groups'))) return invalid('custom groups allow private or groups visibility only');
    if ('approval' in input && input.approval !== 'none') return invalid('custom groups have no official approval');
    if (typeof input.savedScopeId !== 'string' || input.savedScopeId === '') return invalid('savedScopeId is required');
    if (['context', 'menuId', 'menuSchemaVersion', ...menuOnly].some(k => k in input)) return invalid('a custom group has no view content');
    const target = input.target;
    if (!isObject(target) || Object.keys(target).length !== 1) return invalid('target must contain rule or fixed');
    const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
    if ('fixed' in target) {
      if (!Array.isArray(target.fixed) || target.fixed.length < 1 || target.fixed.length > CUSTOM_GROUP_FIXED_MAX || !target.fixed.every(nonEmpty) || new Set(target.fixed).size !== target.fixed.length) return invalid('invalid fixed ids');
    } else if ('rule' in target) {
      if (!isObject(target.rule) || !Object.entries(target.rule).every(([axis, values]) => nonEmpty(axis) && axis !== CUSTOM_GROUP_AXIS && Array.isArray(values) && values.length > 0 && values.every(nonEmpty))) return invalid('invalid rule axes');
    } else return invalid('target must contain rule or fixed');
  } else if (input.kind === 'condition-set') {
    const extra = [...menuOnly, 'menuId', 'menuSchemaVersion'].find(k => k in input);
    if (extra) return invalid(`a condition set has no ${extra}`);
  } else if (input.kind === 'menu-view') {
    if ('myMenu' in input && input.myMenu !== true) return invalid('myMenu must be true');
    if (typeof input.menuId !== 'string' || input.menuId === '') return invalid('menuId is required');
    if (typeof input.menuSchemaVersion !== 'number' || !Number.isInteger(input.menuSchemaVersion)) return invalid('menuSchemaVersion is required');
    if (!Array.isArray(input.page) && !isObject(input.page)) return invalid('page must be pairs or a key map');
    const badPage = invalidPage(input.page);
    if (badPage) return invalid(badPage);
    if (!isObject(input.chartOptions)) return invalid('chartOptions must be an object');
    if ('tables' in input && !isTableViewStates(input.tables)) return invalid('tables has the wrong shape');
    if (!('layout' in input) || !('panels' in input)) return invalid('layout and panels are required');
    if (input.panels !== null) {
      const badPanels = invalidMenuViewPanels(input.panels);
      if (badPanels) return invalid(badPanels);
    }
  } else return invalid('unknown kind');
  for (const [k, v] of Object.entries(input)) {
    const bad = nonSerializable(v, k, [input], { requireDenseArrays: k === 'panels' });
    if (bad) return invalid(bad);
    if (isForbiddenSavedViewKey(k)) return invalid(`${k} must not be saved`);
    const key = k === 'chartOptions' || k === 'layout' ? forbiddenKey(v, k) : null;
    if (key) return invalid(`${key} must not be saved`);
  }
  return { ok: true, value: input as SavedViewDraft };
}
