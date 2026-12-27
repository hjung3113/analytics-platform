import {
  canTransition, projectSavedViewVisibility, readMenuViewPanels, summarizeOfficialViewRequest, validateSavedView,
  type ApprovalRequestInfo, type GroupCapabilities, type GroupMember, type Result, type SavedView, type SavedViewDraft, type SavedViewEntry, type SavedViewKey,
  type SavedViewDeletionReceipt, type SavedViewRestoreReceipt, type SavedViewListItem, type SavedViewPatch, type SavedViewStore, type ViewCapabilities, type ViewGroupEntry, type ViewVisibility,
} from '@ap/contracts';
import { ROLE_KEY, defaultSavedViewSeed, type Actor, type GroupRecord, type SavedViewSeed } from './saved-view-seed';
import { searchDirectory } from '../services/people';

// Not the feature `savedViewsSlot` (sidebar list): this is the SDK saved-view port's browser-local simulation of a server ACL (#1011).
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & Partial<Pick<Storage, 'key' | 'length'>>;
type Locks = { request<T>(name: string, callback: () => T | Promise<T>): Promise<T> };
const tuple = (...parts: (string | null)[]) => JSON.stringify([1, ...parts]);
export const savedViewsStorageKey = (ownerId: string, menuId: string | null) => 'platform:saved-views:v1:' + tuple(ownerId, menuId);
const DEFAULT_KEY_PREFIX = 'platform:saved-view-default:v1:';
export const savedViewDefaultStorageKey = (userId: string, menuId: string | null) => DEFAULT_KEY_PREFIX + tuple(userId, menuId);
const defaultActorsKey = (menuId: string | null) => 'platform:saved-view-default-actors:v1:' + tuple(menuId);
const receiptKey = (actorId: string, key: string) => 'platform:saved-view-receipt:v1:' + tuple(actorId, key);
const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const savedViewGroupsStorageKey = () => 'platform:saved-view-groups:v1:' + tuple();
/** One origin lock serializes every mutation of every key (views, defaults, groups) across tabs. */
const LOCK = 'platform:saved-views:v1';
const MY_MENU_BUCKETS = 'platform:saved-views:v1:my-menu-buckets';
type MenuBucket = [ownerId: string, menuId: string];
const isMenuBucket = (value: unknown): value is MenuBucket =>
  Array.isArray(value) && value.length === 2 && value.every(part => typeof part === 'string');
const readMyMenuBuckets = (storage: StoragePort) => readEnvelope<MenuBucket>(storage, MY_MENU_BUCKETS, 'buckets', isMenuBucket);
const REVOKE_NOTE = '공식 등록이 회수되어 개인 비공개로 돌아왔습니다.';

const fail = (reason: 'conflict' | 'forbidden' | 'unavailable' | 'invalid', detail?: string): Result<never> => ({ ok: false, reason, ...(detail ? { detail } : {}) });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** JSON array elements in index order, turning holes and undefined slots into null as JSON.stringify does. */
const jsonArrayElements = (items: readonly unknown[]): unknown[] => Array.from(items, item => item ?? null);

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${jsonArrayElements(value).map(canonicalJson).join(',')}]`;
  if (isObject(value)) {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Saved content is JSON: array order matters, object key order does not. An array hole is stored as null, so it compares as null. */
function sameContent(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    const leftItems = jsonArrayElements(left);
    const rightItems = jsonArrayElements(right);
    return leftItems.length === rightItems.length && leftItems.every((item, index) => sameContent(item, rightItems[index]));
  }
  if (!isObject(left) || !isObject(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && sameContent(left[key], right[key]));
}

type Read<T> = { future: boolean; value: T | null };
/** `value: null` means never written (the seed applies). Malformed envelopes read as empty. */
function readStoredEnvelope(storage: StoragePort, name: string): Read<Record<string, unknown>> {
  const raw = storage.getItem(name);
  if (raw === null) return { future: false, value: null };
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return { future: false, value: {} }; }
  if (!isObject(parsed)) return { future: false, value: {} };
  if (typeof parsed.schemaVersion === 'number' && parsed.schemaVersion > 1) return { future: true, value: {} };
  return { future: false, value: parsed.schemaVersion === 1 ? parsed : {} };
}

function readItems<T>(value: unknown, item: (v: unknown) => boolean, decode: (v: unknown) => unknown = v => v): T[] {
  return Array.isArray(value) ? value.map(decode).filter(item) as T[] : [];
}

function readEnvelope<T>(storage: StoragePort, name: string, field: string, item: (v: unknown) => boolean): Read<T[]> {
  const { future, value } = readStoredEnvelope(storage, name);
  return { future, value: value && readItems<T>(value[field], item) };
}
const finiteJson = (v: unknown): boolean => typeof v === 'number' ? Number.isFinite(v) : typeof v === 'object' && v !== null ? Object.values(v).every(finiteJson) : true;
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
const APPROVALS: readonly string[] = ['none', 'pending', 'approved', 'rejected'];
const visibilityOk = (v: unknown) => isObject(v) && (v.kind === 'private' || v.kind === 'official' || (v.kind === 'people' && isStrings(v.userIds)) || (v.kind === 'groups' && isStrings(v.groupIds)));
/** Stored JSON is not trusted: payload, sharing enums, version and the bucket identity (id = owner|menu|seq) are all checked before a row is used. */
const viewShape = (v: unknown, ownerId: string, menuId: string | null): v is Record<string, unknown> => {
  if (!isObject(v) || typeof v.id !== 'string' || v.ownerId !== ownerId) return false;
  const at = parseId(v.id); if (!at || at.ownerId !== ownerId || at.menuId !== menuId) return false;
  if (typeof v.version !== 'number' || !Number.isFinite(v.version) || typeof v.updatedAt !== 'number') return false;
  if (!visibilityOk(v.visibility) || typeof v.approval !== 'string' || !APPROVALS.includes(v.approval)) return false;
  if (v.approvalNote !== undefined && typeof v.approvalNote !== 'string') return false;
  const { pending: _p, ...content } = v; void _p;
  // Stored panels predate the format. Validate the rest of the row while retaining the raw JSON.
  // A number like `1e400` parses to Infinity and could not survive a later write.
  if (content.kind === 'menu-view' && !finiteJson(content.panels)) return false;
  const readable = content.kind === 'menu-view' ? { ...content, panels: null } : content;
  // A row stored before the shared text rule (#2991) is still read and kept, so an unrelated write never drops it; saving and editing check the text.
  if (!validateSavedView(readable, { allowMalformedText: true }).ok) return false;
  return viewMenuId(content as { kind: string; menuId?: string }) === menuId;
};
/**
 * Rows written before condition-set drafts refused the menu-only `menuId` and `menuSchemaVersion` (#3259) drop those two
 * fields on read, in the row and its pending copy, so the strict check that guards writes never discards an old row.
 */
const withoutConditionSetMenuFields = (v: unknown): unknown => {
  if (!isObject(v) || v.kind !== 'condition-set') return v;
  const { menuId: _menuId, menuSchemaVersion: _version, ...rest } = v; void _menuId; void _version;
  return isObject(rest.pending) ? { ...rest, pending: withoutConditionSetMenuFields(rest.pending) } : rest;
};
const storedView = (ownerId: string, menuId: string | null) => (v: unknown) => viewShape(v, ownerId, menuId) && (v.pending === undefined || viewShape(v.pending, ownerId, menuId));
const storedGroup = (v: unknown) => isObject(v) && typeof v.id === 'string' && (v.kind === 'org-team' || v.kind === 'custom') && typeof v.name === 'string' && isStrings(v.memberIds) && isStrings(v.managerIds);

/** The current user comes from the mock session role the app already keeps in `platform:role`; a missing or obsolete role falls back to the seed's first actor. */
const storedActor = (storage: StoragePort, actors: SavedViewSeed['actors'], fallbackRole: string): Actor => {
  let role = fallbackRole;
  try { const raw = storage.getItem(ROLE_KEY); const parsed = raw ? JSON.parse(raw) : null; if (typeof parsed === 'string' && Object.hasOwn(actors, parsed)) role = parsed; } catch { /* keep the fallback role */ }
  return actors[role];
};

const parseId = (id: string): { ownerId: string; menuId: string | null } | null => {
  const parts = id.split('|');
  return parts.length === 3 && parts[0] !== '' ? { ownerId: parts[0], menuId: parts[1] === '' ? null : parts[1] } : null;
};
const viewMenuId = (v: { kind: string; menuId?: string }) => (v.kind === 'menu-view' ? (v.menuId ?? null) : null);

const isMember = (g: GroupRecord, a: Actor) => g.memberIds.includes(a.userId);
const isManager = (g: GroupRecord, a: Actor) => g.managerIds.includes(a.userId);
const sharedGroups = (v: Pick<SavedView, 'visibility'>, groups: readonly GroupRecord[]) => { const vis = v.visibility; return vis.kind === 'groups' ? groups.filter(g => vis.groupIds.includes(g.id)) : []; };
const audienceWithOwner = (ownerId: string, visibility: ViewVisibility, groups: readonly GroupRecord[]) =>
  new Set([ownerId, ...(visibility.kind === 'people' ? visibility.userIds : []), ...groups.flatMap(g => [...g.managerIds, ...g.memberIds])]);
const isOfficial = (v: Pick<SavedView, 'visibility'>) => v.visibility.kind === 'official';

function groupCapabilities(g: GroupRecord, a: Actor): GroupCapabilities {
  const canView = a.admin || isMember(g, a) || isManager(g, a);
  const mutable = g.kind === 'custom' && (a.admin || isManager(g, a));
  return { canView, canEditMembers: mutable, canRename: mutable, canDelete: mutable };
}

/** Every grant the menu needs (`menuPermissions`); the actor must hold all of them. `undefined` = unknown menu. */
type MenuPermissionsOf = (menuId: string) => readonly string[] | undefined;
type LocalSavedViewStoreOptions = {
  getStorage?: () => StoragePort;
  locks?: Locks | undefined;
  now?: () => number;
  getActor?: () => Actor;
  menuPermissionsOf?: MenuPermissionsOf;
  spaceOf?: (menuId: string) => string | undefined;
  sessionPermissions?: () => readonly string[] | undefined;
  /** Replaces actors, directory, groups and views at once; the default is the mock directory (#1702h). */
  seed?: SavedViewSeed;
};
/** A stored view; `pending` is an edit of the approved official copy waiting for (re)approval, kept apart so readers keep the approved content. */
type StoredContent = Exclude<SavedView, { kind: 'menu-view' }>
  | (Omit<Extract<SavedView, { kind: 'menu-view' }>, 'panels' | 'panelsUnreadable'> & { panels?: unknown });
type Stored = StoredContent & { pending?: StoredContent };
type Deletion = { view: Stored; defaultActorIds: string[] };
type Bucket = { views: Stored[]; deleted: Deletion[] };
/** The owner and an approver see the proposed change; everyone else the approved copy. */
const shownTo = (v: Stored, showProposal: boolean): StoredContent => {
  const { pending, ...published } = v;
  if (!pending || !showProposal) return published;
  if (pending.kind !== 'menu-view' || v.kind !== 'menu-view') return pending;
  const { myMenu: _flag, ...proposal } = pending; void _flag;
  return { ...proposal, ...(v.myMenu ? { myMenu: true } : {}) };
};
/** Why this content is out of the actor's reach, or null. An unknown menu is denied, not waved through. The messages are shown as-is by the ViewSelector. */
function denial(content: SavedViewDraft | StoredContent, a: Actor, perm: MenuPermissionsOf): string | null {
  if (content.kind === 'custom-group') return null;
  const menuId = viewMenuId(content);
  if (menuId !== null) {
    const needed = perm(menuId);
    if (needed === undefined) return '알 수 없는 메뉴입니다.';
    if (!needed.every(p => a.permissions.includes(p))) return '이 메뉴를 열 권한이 없습니다.';
  }
  if (content.context.roomNames?.some(r => !a.rooms.includes(r))) return '조회 권한이 없는 공정이 포함되어 있습니다.';
  return null;
}
const personallyReachable = (v: Stored, a: Actor, groups: readonly GroupRecord[]) =>
  v.ownerId === a.userId
  || (v.visibility.kind === 'people' && v.visibility.userIds.includes(a.userId))
  || sharedGroups(v, groups).some(g => isMember(g, a) || isManager(g, a));

// A mutation can return its result even if the new state removes the caller's object access.
function evaluate(stored: Stored, a: Actor, groups: readonly GroupRecord[], approval: { decide: boolean; revoke: boolean }, forced: boolean, dataPermissions?: MenuPermissionsOf): SavedViewListItem | null {
  const v = stored;
  const owner = v.ownerId === a.userId;
  const reachable = personallyReachable(v, a, groups) || isOfficial(v) || (approval.decide && (v.approval === 'pending' || v.pending?.approval === 'pending'));
  if (!reachable && !forced) return null;
  const shown = shownTo(v, owner || approval.decide);
  const reason = dataPermissions && denial(shown, a, dataPermissions);
  if (reason) return { id: v.id, denied: true, reason };
  const shared = sharedGroups(v, groups);
  const manager = v.kind !== 'custom-group' && shared.some(g => isManager(g, a));
  const published = isOfficial(shown) && shown.approval === 'approved';
  const canEdit = (owner || manager) && !published;
  const capabilities: ViewCapabilities = {
    canView: true, canCopy: true, canEdit,
    canShare: (owner || manager) && !isOfficial(shown),
    canApprove: v.kind !== 'custom-group' && approval.decide && canTransition(shown.approval, 'approve'),
    canWithdraw: v.kind !== 'custom-group' && owner && canTransition(shown.approval, 'withdraw'),
    canRevoke: v.kind !== 'custom-group' && approval.revoke && isOfficial(v) && canTransition(v.approval, 'revoke'),
    ...(canEdit ? {} : { reason: published ? '공식 등록본은 직접 편집할 수 없습니다. 변경하면 재승인을 요청합니다.' : '다른 사람의 뷰입니다. 복제해서 편집하세요.' }),
  };
  const visibility = projectSavedViewVisibility(v.visibility, {
    ownerId: v.ownerId, viewerId: a.userId, workspaceAdmin: a.admin,
    groupStandings: new Map(shared.filter(g => isMember(g, a) || isManager(g, a)).map(g => [g.id, { manager: isManager(g, a) }])),
  });
  if (shown.kind !== 'menu-view') return { view: { ...shown, visibility }, capabilities };
  const read = readMenuViewPanels(shown.panels);
  const unreadable = read.status !== 'ok' && shown.panels !== null;
  const view: SavedView = {
    ...shown,
    visibility,
    panels: read.status === 'ok' ? read.panels : null,
    ...(unreadable ? { panelsUnreadable: true } : {}),
  };
  return { view, capabilities };
}

type Tx = { buckets: Map<string, { ownerId: string; menuId: string | null; views: Stored[]; deleted: Deletion[] }>; groups: GroupRecord[] | null; defaults: Map<string, string | null>; metadata: Map<string, string> };

/** Browser-local simulation of a server ACL behind the SavedViewStore port. Mutations need the origin lock and fail closed without it. */
export function createLocalSavedViewStore({ getStorage = () => localStorage, locks = typeof navigator === 'undefined' ? undefined : navigator.locks, now = Date.now, getActor, menuPermissionsOf = () => undefined, spaceOf = () => undefined, sessionPermissions, seed = defaultSavedViewSeed }: LocalSavedViewStoreOptions = {}): SavedViewStore {
  /** The fallback actor for a missing/obsolete stored role is the seed's first actor, not a hard-coded one; a seed with no actor cannot answer who is asking. */
  const fallbackRole = Object.keys(seed.actors)[0];
  if (!fallbackRole) throw new Error('saved-view seed must contain at least one actor');
  const approverSpaceOf = (view: StoredContent) => {
    const menuId = viewMenuId(view);
    return menuId === null ? undefined : spaceOf(menuId) || undefined;
  };
  const mayApproveView = (view: StoredContent, actor: Actor, options: { revoking?: boolean } = {}) => {
    const space = approverSpaceOf(view);
    return actor.admin || (space !== undefined && actor.approvalSpaces?.includes(space) === true
      && (options.revoking === true || view.ownerId !== actor.userId));
  };
  // Approval commands apply the object ACL. Opening or restoring the result still checks menu and room access.
  const ev = (v: Stored, a: Actor, groups: readonly GroupRecord[], { forced = false, objectOnly = false } = {}) =>
    evaluate(v, a, groups, {
      decide: mayApproveView(v, a), revoke: mayApproveView(v, a, { revoking: true }),
    }, forced, objectOnly ? undefined : menuPermissionsOf);
  /** The permission vocabulary is the real session's (what the Kernel judges menus by); the mock role fills it in before a session exists. */
  const actorNow = (): Actor => { const a = (getActor ?? (() => storedActor(getStorage(), seed.actors, fallbackRole)))(); const p = sessionPermissions?.(); return p ? { ...a, permissions: p } : a; };
  const readBucket = (storage: StoragePort, ownerId: string, menuId: string | null, includeDeleted = false) => {
    const { future, value } = readStoredEnvelope(storage, savedViewsStorageKey(ownerId, menuId));
    const row = storedView(ownerId, menuId);
    const deletion = (v: unknown) => isObject(v) && row(v.view) && isStrings(v.defaultActorIds);
    return {
      future,
      views: value ? readItems<Stored>(value.views, row, withoutConditionSetMenuFields) : seed.views(ownerId, menuId),
      deleted: includeDeleted ? readItems<Deletion>(value?.deleted, deletion) : [],
    };
  };
  const readGroups = (storage: StoragePort) => {
    const r = readEnvelope<GroupRecord>(storage, savedViewGroupsStorageKey(), 'groups', storedGroup);
    return { future: r.future, groups: r.value ?? seed.groups() };
  };
  const matchesKey = (view: StoredContent, key: SavedViewKey) => key.menuId === null ? view.kind === (key.kind ?? 'condition-set') : !key.kind && view.kind === 'menu-view' && view.menuId === key.menuId;
  const visibleIn = (storage: StoragePort, a: Actor, key: SavedViewKey, groups: readonly GroupRecord[]) =>
    seed.directory.flatMap(p => readBucket(storage, p.userId, key.menuId).views.filter(v => matchesKey(v, key)).map(v => ev(v, a, groups))).filter((x): x is SavedViewListItem => x !== null);
  const find = (storage: StoragePort, a: Actor, id: string, groups: readonly GroupRecord[]) => {
    const at = parseId(id); if (!at) return null;
    const view = readBucket(storage, at.ownerId, at.menuId).views.find(v => v.id === id);
    if (!view) return null;
    // ADR-0099 §1·§6: a view that exists but sits outside the actor's access is a denied entry, never null.
    return ev(view, a, groups) ?? { id: view.id, denied: true, reason: 'no-access' };
  };
  const readDefault = (storage: StoragePort, key: SavedViewKey): string | null => {
    try { const v = JSON.parse(storage.getItem(savedViewDefaultStorageKey(key.userId, key.menuId)) ?? 'null'); return isObject(v) && v.schemaVersion === 1 && typeof v.id === 'string' ? v.id : null; } catch { return null; }
  };

  const readDefaultActors = (storage: StoragePort, menuId: string | null) =>
    readEnvelope<string>(storage, defaultActorsKey(menuId), 'actors', v => typeof v === 'string');

  function defaultActors(storage: StoragePort, menuId: string | null): Set<string> {
    const actors = new Set(readDefaultActors(storage, menuId).value ?? []);
    // Discover slots written before the index was introduced.
    for (let i = 0; i < (storage.length ?? 0); i++) {
      const name = storage.key?.(i);
      if (!name?.startsWith(DEFAULT_KEY_PREFIX)) continue;
      try {
        const parts: unknown = JSON.parse(name.slice(DEFAULT_KEY_PREFIX.length));
        if (Array.isArray(parts) && parts[0] === 1 && typeof parts[1] === 'string' && parts[2] === menuId) actors.add(parts[1]);
      } catch { /* Ignore malformed storage keys. */ }
    }
    return actors;
  }

  function actorsDefaultingTo(storage: StoragePort, menuId: string | null, view: Pick<SavedView, 'id' | 'ownerId'>): string[] {
    const candidates = defaultActors(storage, menuId);
    for (const person of seed.directory) candidates.add(person.userId);
    candidates.add(view.ownerId);
    return [...candidates].filter(userId => readDefault(storage, { userId, menuId }) === view.id);
  }

  function withReceipt<T>(
    c: { storage: StoragePort; actor: Actor; tx: Tx },
    key: string | undefined,
    request: string,
    replay: (value: unknown) => Result<T>,
    storeValue: (value: T) => unknown,
    work: () => Result<T>,
  ): Result<T> {
    if (key === undefined) return work();
    if (!UUID_V4.test(key)) return fail('invalid', 'invalid-idempotency-key');
    const name = receiptKey(c.actor.userId, key.toLowerCase());
    const raw = c.storage.getItem(name);
    if (raw !== null) {
      const receipt: unknown = JSON.parse(raw);
      if (!isObject(receipt)) return fail('invalid', 'idempotency-key-reused');
      const expired = typeof receipt.writtenAt === 'number' && Number.isFinite(receipt.writtenAt) && now() - receipt.writtenAt >= RECEIPT_TTL_MS;
      if (!expired) {
        if (receipt.request !== request) return fail('invalid', 'idempotency-key-reused');
        return replay(receipt.value);
      }
    }
    const result = work();
    if (result.ok) c.tx.metadata.set(name, JSON.stringify({ request, value: storeValue(result.value), writtenAt: now() }));
    return result;
  }

  const deletionReceipt = <T extends SavedViewDeletionReceipt>(op: 'remove' | 'restore', id: string) =>
    (value: unknown): Result<T> => {
      if (!isObject(value) || value.id !== id || !Number.isSafeInteger(value.version)
        || (op === 'restore' && (!Number.isSafeInteger(value.notRestored) || Number(value.notRestored) < 0))) return fail('unavailable');
      return { ok: true, value: value as T };
    };

  async function run<T>(work: (c: { storage: StoragePort; actor: Actor; groups: GroupRecord[]; tx: Tx; bucket: (ownerId: string, menuId: string | null) => Stored[] | null; loadBucket: (ownerId: string, menuId: string | null) => Bucket | null }) => Result<T>): Promise<Result<T>> {
    if (!locks) return fail('unavailable');
    try {
      return await locks.request(LOCK, () => {
        const storage = getStorage(); const actor = actorNow();
        const g = readGroups(storage);
        const tx: Tx = { buckets: new Map(), groups: null, defaults: new Map(), metadata: new Map() };
        const loadBucket = (ownerId: string, menuId: string | null) => {
          const name = savedViewsStorageKey(ownerId, menuId);
          const held = tx.buckets.get(name); if (held) return held;
          const read = readBucket(storage, ownerId, menuId, true); if (read.future) return null;
          const entry = { ownerId, menuId, views: read.views, deleted: read.deleted };
          tx.buckets.set(name, entry);
          return entry;
        };
        if (g.future) return fail('unavailable');
        const result = work({ storage, actor, groups: g.groups, tx, loadBucket, bucket: (ownerId, menuId) => loadBucket(ownerId, menuId)?.views ?? null });
        if (!result.ok) return result;
        const marked = [...tx.buckets.values()].flatMap(({ ownerId, menuId, views }): MenuBucket[] =>
          menuId !== null && views.some(view => view.kind === 'menu-view' && view.myMenu) ? [[ownerId, menuId]] : []);
        if (marked.length) {
          const index = readMyMenuBuckets(storage);
          if (index.future) return fail('unavailable');
          const known = new Map((index.value ?? []).map(bucket => [tuple(...bucket), bucket]));
          const size = known.size;
          for (const bucket of marked) known.set(tuple(...bucket), bucket);
          // Write discovery first. If a row write fails, the extra bucket cannot expose any uncommitted view.
          if (known.size > size) storage.setItem(MY_MENU_BUCKETS, JSON.stringify({ schemaVersion: 1, buckets: [...known.values()] }));
        }
        const writes = new Map<string, string | null>(tx.metadata);
        for (const [name, b] of tx.buckets) {
          writes.set(name, JSON.stringify({ schemaVersion: 1, views: b.views, ...(b.deleted.length ? { deleted: b.deleted } : {}) }));
        }
        if (tx.groups) writes.set(savedViewGroupsStorageKey(), JSON.stringify({ schemaVersion: 1, groups: tx.groups }));
        for (const [name, id] of tx.defaults) writes.set(name, id === null ? null : JSON.stringify({ schemaVersion: 1, id }));
        const applied: [string, string | null][] = [];
        const put = (name: string, value: string | null) => value === null ? storage.removeItem(name) : storage.setItem(name, value);
        try {
          for (const [name, value] of writes) {
            const original = storage.getItem(name);
            put(name, value);
            applied.push([name, original]);
          }
        } catch (error) {
          for (const [name, original] of applied.reverse()) {
            try { put(name, original); } catch { /* Continue restoring the other slots if storage rejects a rollback. */ }
          }
          throw error;
        }
        return result;
      });
    } catch { return fail('unavailable'); }
  }

  /** Replace a stored view in its owner's bucket, bumping the version; the caller already passed the capability and version checks. */
  const commit = (c: { bucket: (o: string, m: string | null) => Stored[] | null }, next: Stored, a: Actor, groups: readonly GroupRecord[], { objectOnly = false } = {}): Result<SavedViewEntry> => {
    const views = c.bucket(next.ownerId, viewMenuId(next)); if (!views) return fail('unavailable');
    const version = next.version + 1; const updatedAt = now();
    const stamped: Stored = { ...next, version, updatedAt, ...(next.pending ? { pending: { ...next.pending, version, updatedAt } } : {}) };
    const item = ev(stamped, a, groups, { forced: true, objectOnly });
    if (!item) return fail('invalid', 'not-found');
    if (item.denied) return fail('forbidden', item.reason);
    views[views.findIndex(v => v.id === next.id)] = stamped;
    return { ok: true, value: item };
  };
  /** Missing/unreachable → invalid; denied or lacking the capability → forbidden; stale version → conflict, nothing written. */
  const target = (c: { storage: StoragePort; actor: Actor; groups: GroupRecord[] }, id: string, expectedVersion: number, allowed: (e: SavedViewEntry) => boolean, approvalCommand?: 'owner' | 'decision'): Result<{ stored: Stored; entry: SavedViewEntry }> => {
    // Only commit adds this bucket to the write set. A checked update can still be a no-op.
    const at = parseId(id);
    const bucket = at ? readBucket(c.storage, at.ownerId, at.menuId) : null;
    const view = bucket && !bucket.future ? bucket.views.find(v => v.id === id) : undefined;
    const item = view ? ev(view, c.actor, c.groups, { objectOnly: approvalCommand !== undefined }) : null;
    if (!view || !item)
      return approvalCommand === 'decision' && !c.actor.admin ? fail('forbidden') : fail('invalid', 'not-found');
    if (item.denied || !allowed(item)) {
      const reason = item.denied ? item.reason : item.capabilities.reason;
      return fail('forbidden', approvalCommand === 'decision' ? undefined : reason);
    }
    if (view.version !== expectedVersion) return fail('conflict');
    return { ok: true, value: { stored: view, entry: item } };
  };
  const person = (userId: string): GroupMember | undefined => { const p = seed.directory.find(d => d.userId === userId); return p && { userId, displayName: p.displayName, affiliation: p.affiliation }; };
  const groupEntry = (g: GroupRecord, a: Actor): ViewGroupEntry => ({
    group: { id: g.id, kind: g.kind, name: g.name, memberCount: g.memberIds.length, ...(g.managerIds.length ? { managerIds: g.managerIds } : {}) },
    members: g.memberIds.flatMap(id => person(id) ?? []), capabilities: groupCapabilities(g, a),
  });

  return {
    list: async key => {
      const storage = getStorage(); const a = actorNow(); if (key.userId !== a.userId) return [];
      return visibleIn(storage, a, key, readGroups(storage).groups);
    },
    listMyMenus: async userId => {
      const a = actorNow(); if (userId !== a.userId) return [];
      const storage = getStorage();
      const index = readMyMenuBuckets(storage);
      if (index.future) throw new Error('Unsupported My Menus storage version');
      const buckets = new Map((index.value ?? []).map(bucket => [tuple(...bucket), bucket]));
      const owners = new Set([userId, ...seed.directory.map(person => person.userId)]);
      for (const menuId of seed.myMenuSeedIds ?? []) {
        for (const ownerId of owners) buckets.set(tuple(ownerId, menuId), [ownerId, menuId]);
      }
      const { groups } = readGroups(storage);
      return [...buckets.values()].flatMap(([owner, menu]) => readBucket(storage, owner, menu).views.flatMap(stored => {
        if (stored.kind !== 'menu-view' || !stored.myMenu || !personallyReachable(stored, a, groups)) return [];
        const item = ev(stored, a, groups);
        return item && !item.denied ? [item] : [];
      })).sort((left, right) => Number(right.view.ownerId === userId) - Number(left.view.ownerId === userId)
        || right.view.updatedAt - left.view.updatedAt || left.view.id.localeCompare(right.view.id));
    },
    get: async id => { const storage = getStorage(); return find(storage, actorNow(), id, readGroups(storage).groups); },
    save: (input, opts) => run(c => {
      const checked = validateSavedView(input); if (!checked.ok) return checked;
      const draft: SavedViewDraft = checked.value;
      const request = canonicalJson(['save', { ...draft, name: draft.name.trim() }]);
      return withReceipt<SavedViewEntry>(
        c, opts?.idempotencyKey, request,
        value => {
          if (!isObject(value) || typeof value.id !== 'string') return fail('unavailable');
          const at = parseId(value.id);
          const bucket = at ? readBucket(c.storage, at.ownerId, at.menuId) : null;
          if (bucket?.future) return fail('unavailable');
          const existing = bucket?.views.find(v => v.id === value.id);
          const item = existing ? ev(existing, c.actor, c.groups) : null;
          return item && !item.denied ? { ok: true, value: item } : fail('invalid', 'not-found');
        },
        entry => ({ id: entry.view.id }),
        () => {
          const menuId = draft.kind === 'menu-view' ? draft.menuId : null;
          if (menuId?.includes('|')) return fail('invalid', 'menuId');
          const unknownMenu = menuId !== null && menuPermissionsOf(menuId) === undefined;
          if (unknownMenu) return fail('invalid', 'unknown-menu');
          if (denial(draft, c.actor, menuPermissionsOf)) return fail('forbidden');
          const views = c.bucket(c.actor.userId, menuId); if (!views) return fail('unavailable');
          // Never derived from the remaining rows: a reused id would let an old default or an old version point at a new view.
          const seq = `${now().toString(36)}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
          const view = { ...draft, name: draft.name.trim(), id: `${c.actor.userId}|${menuId ?? ''}|${seq}`, ownerId: c.actor.userId, version: 1, updatedAt: now(), visibility: { kind: 'private' }, approval: 'none' } as SavedView;
          views.push(view);
          return { ok: true, value: ev(view, c.actor, c.groups, { forced: true }) as SavedViewEntry };
        },
      );
    }),
    update: (id, patch: SavedViewPatch, { expectedVersion }) => run(c => {
      const t = target(c, id, expectedVersion, e => e.capabilities.canEdit || (patch.myMenu === undefined && e.view.ownerId === c.actor.userId && isOfficial(e.view)));
      if (!t.ok) return t;
      const { stored, entry } = t.value;
      const view = shownTo(stored, stored.ownerId === c.actor.userId || mayApproveView(stored, c.actor));
      if (view.kind !== 'menu-view' && patch.myMenu !== undefined) return fail('invalid', 'myMenu is only for menu views');
      if (view.kind === 'condition-set' && ('menuSchemaVersion' in patch || 'page' in patch || 'chartOptions' in patch || 'layout' in patch || 'panels' in patch || 'tables' in patch)) return fail('invalid', 'a condition set has no page');
      const { id: _id, ownerId: _o, version: _v, updatedAt: _u, visibility, approval, approvalNote, ...content } = view;
      void [_id, _o, _v, _u];
      const { myMenu, ...contentPatch } = patch;
      const merged: Record<string, unknown> = { ...content, ...contentPatch, ...(myMenu === undefined ? {} : { myMenu }) };
      // `savedScopeId: null` clears the recorded Scope (#2175); the stored shape has the key absent.
      if (merged['savedScopeId'] === null) delete merged['savedScopeId'];
      if (merged['myMenu'] === false || merged['myMenu'] === undefined) delete merged['myMenu'];
      const keepPanels = view.kind === 'menu-view' && !Object.hasOwn(patch, 'panels');
      const checked = validateSavedView(keepPanels ? { ...merged, panels: null } : merged); if (!checked.ok) return checked;
      // The edit is judged like a save: a context the editor may not read is refused before anything is written.
      if (denial(checked.value, c.actor, menuPermissionsOf)) return fail('forbidden', 'context');
      const next = { ...merged, id: view.id, ownerId: view.ownerId, version: view.version, updatedAt: view.updatedAt, visibility };
      // A personal edit of an official copy is a separate pending change: readers keep the approved copy, visibility is unchanged.
      if (isOfficial(stored)) {
        const withFlag = { ...stored };
        if (withFlag.kind === 'menu-view' && myMenu !== undefined) {
          if (myMenu) withFlag.myMenu = true;
          else delete withFlag.myMenu;
        }
        if (sameContent(
          { ...merged, myMenu: undefined, name: checked.value.name.trim() },
          { ...content, myMenu: undefined, name: content.name.trim() },
        )) {
          const wasMyMenu = stored.kind === 'menu-view' && stored.myMenu === true;
          if (myMenu === undefined || myMenu === wasMyMenu) return { ok: true, value: entry };
          return commit(c, withFlag, c.actor, c.groups);
        }
        return commit(c, { ...withFlag, pending: { ...next, approval: 'pending' } as StoredContent }, c.actor, c.groups);
      }
      return commit(c, { ...next, approval, ...(approvalNote === undefined ? {} : { approvalNote }) } as StoredContent, c.actor, c.groups);
    }),
    remove: (id, opts) => run(c => withReceipt<SavedViewDeletionReceipt>(
      c, opts?.idempotencyKey, JSON.stringify(['remove', id, opts?.expectedVersion ?? null]), deletionReceipt('remove', id), v => v, () => {
      const at = parseId(id);
      const bucket = at ? c.loadBucket(at.ownerId, at.menuId) : null;
      const view = bucket?.views.find(v => v.id === id);
      if (!at || !bucket || !view || !ev(view, c.actor, c.groups)) return fail('invalid', 'not-found');
      if (view.ownerId !== c.actor.userId) return fail('forbidden');
      if (opts?.expectedVersion !== undefined && opts.expectedVersion !== view.version) return fail('conflict', 'view-changed');
      if (bucket.deleted.some(row => row.view.id === id)) return fail('conflict');
      const defaultActorIds = actorsDefaultingTo(c.storage, at.menuId, view);
      for (const userId of defaultActorIds) c.tx.defaults.set(savedViewDefaultStorageKey(userId, at.menuId), null);
      const version = view.version + 1;
      bucket.deleted.push({ view: { ...view, version }, defaultActorIds });
      bucket.views.splice(bucket.views.indexOf(view), 1);
      return { ok: true, value: { id, version } };
    })),
    restore: (id, opts) => run(c => withReceipt<SavedViewRestoreReceipt>(
      c, opts.idempotencyKey, JSON.stringify(['restore', id, opts.expectedVersion]), deletionReceipt('restore', id), v => v, () => {
      const at = parseId(id);
      if (!at || at.ownerId !== c.actor.userId) return fail('invalid', 'not-found');
      const bucket = c.loadBucket(at.ownerId, at.menuId);
      if (!bucket) return fail('unavailable');
      const deletion = bucket.deleted.find(row => row.view.id === id);
      if (!deletion) return fail('invalid', 'not-found');
      const { view, defaultActorIds } = deletion;
      if (opts.expectedVersion !== view.version) return fail('conflict', 'view-changed');
      if (bucket.views.some(v => v.id !== id && v.kind === view.kind && v.name === view.name)) return fail('conflict', 'name-collision');
      if (bucket.views.some(v => v.id === id)) return fail('conflict');
      const version = view.version + 1;
      const updatedAt = now();
      const visibility = view.visibility;
      const groups = sharedGroups(view, c.groups);
      const groupIds = new Set(groups.map(group => group.id));
      const reach = audienceWithOwner(view.ownerId, visibility, groups);
      let notRestored = visibility.kind === 'groups' ? visibility.groupIds.length - groups.length : 0;
      for (const userId of defaultActorIds) {
        const key = { userId, menuId: at.menuId };
        if (readDefault(c.storage, key) !== null || (visibility.kind !== 'official' && !reach.has(userId))) {
          notRestored++;
        } else {
          c.tx.defaults.set(savedViewDefaultStorageKey(userId, at.menuId), id);
        }
      }
      bucket.views.push({
        ...view, version, updatedAt,
        visibility: visibility.kind === 'groups' ? { kind: 'groups', groupIds: visibility.groupIds.filter(groupId => groupIds.has(groupId)) } : visibility,
        ...(view.pending ? { pending: { ...view.pending, version, updatedAt } } : {}),
      });
      bucket.deleted.splice(bucket.deleted.indexOf(deletion), 1);
      return { ok: true, value: { id, version, notRestored } };
    })),
    setDefault: (key, id) => run(c => {
      if (key.kind === 'custom-group') return fail('invalid', 'custom-group-default');
      if (key.userId !== c.actor.userId) return fail('forbidden');
      if (id !== null) {
        const item = find(c.storage, c.actor, id, c.groups);
        if (!item || item.denied || item.view.kind === 'custom-group' || viewMenuId(item.view) !== key.menuId) return fail('invalid', 'not-a-visible-view-of-this-menu');
      }
      if (id !== null) {
        const index = readDefaultActors(c.storage, key.menuId);
        if (index.future) return fail('unavailable');
        const actors = index.value ?? [];
        if (!actors.includes(key.userId)) {
          c.tx.metadata.set(defaultActorsKey(key.menuId), JSON.stringify({ schemaVersion: 1, actors: [...actors, key.userId] }));
        }
      }
      c.tx.defaults.set(savedViewDefaultStorageKey(key.userId, key.menuId), id);
      return { ok: true, value: null };
    }),
    getDefaultId: async key => {
      if (key.kind === 'custom-group') return null;
      const storage = getStorage(); const a = actorNow(); if (key.userId !== a.userId) return null;
      const id = readDefault(storage, key); if (id === null) return null;
      // A default that is gone, denied or no longer shared is not a default.
      const item = find(storage, a, id, readGroups(storage).groups);
      return item && !item.denied && item.view.kind !== 'custom-group' && viewMenuId(item.view) === key.menuId ? id : null;
    },
    setVisibility: (id, visibility: ViewVisibility, { expectedVersion }) => run(c => {
      if (visibility.kind === 'official') return fail('invalid', 'use requestOfficial');
      const t = target(c, id, expectedVersion, e => e.capabilities.canShare); if (!t.ok) return t;
      const { stored } = t.value;
      if (stored.kind === 'custom-group' && visibility.kind !== 'private' && visibility.kind !== 'groups') return fail('invalid', 'custom-group-visibility');
      if (visibility.kind === 'people' && !visibility.userIds.every(u => person(u))) return fail('invalid', 'unknown person');
      if (visibility.kind === 'groups') {
        const current = stored.visibility.kind === 'groups' ? stored.visibility.groupIds : [];
        const fresh = visibility.groupIds.filter(g => !current.includes(g));
        // ADR-0099 §6: a group the actor cannot see is "unknown" like a missing one — its existence is not revealed.
        if (!visibility.groupIds.every(g => { const rec = c.groups.find(x => x.id === g); return rec && (!fresh.includes(g) || c.actor.admin || isMember(rec, c.actor) || isManager(rec, c.actor)); })) return fail('invalid', 'unknown group');
      }
      const next = { ...stored, visibility };
      const result = commit(c, next, c.actor, c.groups);
      if (!result.ok) return result;
      const menuId = viewMenuId(stored);
      const reach = audienceWithOwner(stored.ownerId, visibility, sharedGroups(next, c.groups));
      for (const userId of actorsDefaultingTo(c.storage, menuId, stored)) {
        if (!reach.has(userId)) c.tx.defaults.set(savedViewDefaultStorageKey(userId, menuId), null);
      }
      return result;
    }),
    requestOfficial: (id, { expectedVersion }) => run(c => {
      const t = target(c, id, expectedVersion, e => e.view.ownerId === c.actor.userId, 'owner'); if (!t.ok) return t;
      const { stored } = t.value;
      if (stored.kind === 'custom-group') return fail('invalid', 'custom-group-approval');
      const shown = shownTo(stored, true);
      if (!canTransition(shown.approval, 'request')) return fail('invalid', 'approval-state');
      if (stored.pending) return commit(c, { ...stored, pending: { ...stored.pending, approval: 'pending', approvalNote: undefined } }, c.actor, c.groups, { objectOnly: true });
      return commit(c, { ...stored, approval: 'pending', approvalNote: undefined }, c.actor, c.groups, { objectOnly: true });
    }),
    withdraw: (id, { expectedVersion }) => run(c => {
      const t = target(c, id, expectedVersion, e => e.view.ownerId === c.actor.userId, 'owner');
      if (!t.ok) return t.detail === 'not-found' ? fail('forbidden') : t;
      const { stored } = t.value;
      if (stored.kind === 'custom-group') return fail('invalid', 'custom-group-approval');
      const { pending, ...published } = stored;
      if (!canTransition((pending ?? published).approval, 'withdraw')) return fail('invalid', 'approval-state');
      const next: Stored = pending ? published : { ...published, approval: 'none', approvalNote: undefined };
      return commit(c, next, c.actor, c.groups, { objectOnly: true });
    }),
    decide: (id, decision, note, { expectedVersion }) => run(c => {
      // The approval right gates the call (ADR-0099 §2); the pending state is checked after it, as the server does.
      const t = target(c, id, expectedVersion, ({ view }) => mayApproveView(view, c.actor), 'decision');
      if (!t.ok) return t;
      const { stored } = t.value;
      if (stored.kind === 'custom-group') return fail('invalid', 'custom-group-approval');
      const action = decision === 'approve' ? 'approve' : 'reject';
      const shown = shownTo(stored, mayApproveView(stored, c.actor));
      if (!canTransition(shown.approval, action)) return fail('invalid', 'approval-state');
      const note1 = note?.trim() || undefined;
      if (decision === 'reject' && note1 === undefined) return fail('invalid', 'note');
      const { pending, ...published } = stored;
      if (decision === 'approve') return commit(c, { ...shown, approval: 'approved', visibility: { kind: 'official' }, approvalNote: note1 }, c.actor, c.groups, { objectOnly: true });
      // A rejected change never reaches readers: the approved copy stays and only the proposal carries the rejection.
      if (pending) return commit(c, { ...stored, pending: { ...pending, approval: 'rejected', approvalNote: note1 } }, c.actor, c.groups, { objectOnly: true });
      return commit(c, { ...published, approval: 'rejected', approvalNote: note1 }, c.actor, c.groups, { objectOnly: true });
    }),
    // Revoke republishes nowhere (policy undecided): the view goes back to private and carries a note the UI can show.
    revoke: (id, { expectedVersion }) => run(c => {
      // The approval right gates the call (ADR-0099 §2); the official/approved state is checked after it, as the server does.
      const t = target(c, id, expectedVersion, ({ view }) => mayApproveView(view, c.actor, { revoking: true }), 'decision');
      if (!t.ok) return t;
      const { stored } = t.value;
      if (stored.kind === 'custom-group') return fail('invalid', 'custom-group-approval');
      if (!isOfficial(stored) || !canTransition(stored.approval, 'revoke')) return fail('invalid', 'approval-state');
      return commit(c, { ...(({ pending: _drop, ...rest }) => (void _drop, rest))(stored), approval: 'none', visibility: { kind: 'private' }, approvalNote: REVOKE_NOTE }, c.actor, c.groups, { objectOnly: true });
    }),
    listApprovalRequests: async key => {
      const storage = getStorage(); const a = actorNow(); if (key.userId !== a.userId) return [];
      const groups = readGroups(storage).groups;
      return seed.directory.flatMap(p => readBucket(storage, p.userId, key.menuId).views.flatMap((stored: Stored): ApprovalRequestInfo[] => {
        if (stored.kind === 'custom-group' || !matchesKey(stored, key)) return [];
        const proposal = stored.pending ?? stored;
        const ownRejection = proposal.approval === 'rejected' && stored.ownerId === a.userId;
        const actionable = proposal.approval === 'pending' && mayApproveView(stored, a);
        if (!actionable && !ownRejection) return [];
        const approverSpace = approverSpaceOf(stored);
        const { pending, ...published } = stored;
        // The previous approved copy rides along only when the actor could open it on its own.
        const approved = actionable && pending && published.approval === 'approved' ? ev(published, a, groups) : null;
        const changes = summarizeOfficialViewRequest(pending ? published : null, pending ?? published);
        return [{
          ...(approved && !approved.denied && approved.view.kind === 'menu-view' ? { approvedCopy: approved.view } : {}),
          viewId: stored.id, requestedBy: stored.ownerId, requestedAt: proposal.updatedAt, targetVersion: proposal.version, changes,
          ...(approverSpace === undefined ? {} : { approverSpace }),
          ...(ownRejection && proposal.approvalNote ? { rejectReason: proposal.approvalNote } : {}),
        }];
      }));
    },
    listGroups: async () => { const a = actorNow(); return readGroups(getStorage()).groups.filter(g => groupCapabilities(g, a).canView).map(g => groupEntry(g, a)); },
    createGroup: ({ name, memberIds }) => run(c => {
      const trimmed = name.trim();
      if (!trimmed || !memberIds.every(m => person(m))) return fail('invalid');
      const ids = [...new Set(memberIds)];
      // Creating a group changes no view's visibility; sharing a view to it is a separate call.
      const group: GroupRecord = { id: `g-${now().toString(36)}-${c.groups.length + 1}`, kind: 'custom', name: trimmed, managerIds: [c.actor.userId], memberIds: ids };
      c.tx.groups = [...c.groups, group];
      return { ok: true, value: groupEntry(group, c.actor) };
    }),
    updateGroup: (id, patch) => run(c => {
      const index = c.groups.findIndex(g => g.id === id);
      if (index < 0 || !groupCapabilities(c.groups[index], c.actor).canView) return fail('invalid', 'not-found');
      const caps = groupCapabilities(c.groups[index], c.actor);
      const editsMembers = (patch.addMembers?.length ?? 0) + (patch.removeMembers?.length ?? 0) > 0;
      if ((editsMembers && !caps.canEditMembers) || (patch.name !== undefined && !caps.canRename)) return fail('forbidden', c.groups[index].kind === 'org-team' ? 'org-team' : undefined);
      if (patch.name !== undefined && !patch.name.trim()) return fail('invalid');
      if (!(patch.addMembers ?? []).every(m => person(m))) return fail('invalid', 'unknown person');
      const old = c.groups[index]; const removed = new Set(patch.removeMembers ?? []);
      const memberIds = [...new Set([...old.memberIds.filter(m => !removed.has(m)), ...(patch.addMembers ?? [])])];
      const managerIds = old.managerIds.filter(m => !removed.has(m));
      if (old.managerIds.length > 0 && managerIds.length === 0) return fail('invalid', 'last-manager');
      const next: GroupRecord = { ...old, name: patch.name?.trim() ?? old.name, memberIds, managerIds };
      c.tx.groups = c.groups.map((g, i) => (i === index ? next : g));
      return { ok: true, value: groupEntry(next, c.actor) };
    }),
    searchPeople: async (query, signal) => signal.aborted ? [] : searchDirectory(seed.directory, query),
  };
}
