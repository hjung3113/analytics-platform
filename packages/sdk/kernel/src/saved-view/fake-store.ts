// Test double for the Saved View port, exported through `@ap/kernel/testing` (ADR-0040). Capabilities are granted per object, like a real store.
import type { ApprovalAction, ApprovalRequestInfo, GroupMember, Result, SavedView, SavedViewDraft, SavedViewEntry, SavedViewKey, SavedViewListItem, SavedViewStore, ViewApproval, ViewCapabilities, ViewGroupEntry } from '@ap/contracts';
import { APPROVAL_TRANSITIONS, canTransition, isTableViewStates, projectSavedViewVisibility, summarizeOfficialViewRequest, validateSavedView } from '@ap/contracts';
import { jsonEqual } from '../json-equal';

const FAKE_WRITER_ID = 'u1';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OFFICIAL_NO_EDIT = '공식 등록본은 직접 편집할 수 없습니다. 변경하면 재승인을 요청합니다.';
const OTHERS_VIEW = '다른 사람의 뷰입니다. 복제해서 편집하세요.';
const REVOKE_NOTE = '공식 등록이 회수되어 개인 비공개로 돌아왔습니다.';
const isOfficial = (view: SavedView) => view.visibility.kind === 'official';
/** The single target state of an approval action; `withdraw` has two and is resolved by whether the view is official. */
const targetOf = (action: Exclude<ApprovalAction, 'withdraw'>): ViewApproval => {
  const [to] = APPROVAL_TRANSITIONS[action].to;
  if (!to) throw new Error(`approval action ${action} has no target`);
  return to;
};
const canWithdraw = (view: SavedView, userId: string) =>
  view.kind !== 'custom-group' && view.ownerId === userId && canTransition(view.approval, 'withdraw');
const menuIdOf = (view: SavedView) => view.kind === 'menu-view' ? view.menuId : null;
const matchesKey = (view: SavedView, key: SavedViewKey) => key.menuId === null
  ? view.kind === (key.kind ?? 'condition-set')
  : !key.kind && view.kind === 'menu-view' && view.menuId === key.menuId;
const manages = (group: ViewGroupEntry, userId: string) => group.group.managerIds?.includes(userId) === true;
const belongs = (group: ViewGroupEntry, userId: string) =>
  manages(group, userId) || group.members.some(member => member.userId === userId);

/** Capabilities the fake grants an object unless `caps` says otherwise: view, copy, edit and share; no approve or revoke. */
export const testViewCapabilities: ViewCapabilities = { canView: true, canCopy: true, canEdit: true, canShare: true, canApprove: false, canRevoke: false };
/** `calls` records writes only; `reads` records `list`, `listMyMenus` and `get`. */
export type FakeSavedViewStore = SavedViewStore & {
  /** Create a session-bound store over the same rows, defaults and groups. Fixture controls are local to each store. */
  forActor(actor: { userId: string; approver?: boolean }): FakeSavedViewStore;
  rows: Map<string, SavedView>; defaults: Map<string, string>; groups: ViewGroupEntry[]; caps: Map<string, ViewCapabilities>; requests: ApprovalRequestInfo[];
  calls: string[]; reads: string[];
  failGet: boolean; failSave: boolean; loseSave: boolean; failShare: boolean; denied: Set<string>;
  getHold: Map<string, Promise<void>>; saveHold: Promise<void> | null; removeHold: Promise<void> | null; listHold: Promise<void> | null;
};
type RestorableView = Exclude<SavedView, { kind: 'custom-group' }>;
type GroupView = Extract<SavedView, { kind: 'custom-group' }>;

const proposalContent = (view: RestorableView) => {
  const { name, context, savedScopeId } = view;
  if (view.kind === 'condition-set') return { name, context, savedScopeId };
  const { menuSchemaVersion, page, chartOptions, layout, panels, panelsUnreadable, tables } = view;
  return { name, context, savedScopeId, menuSchemaVersion, page, chartOptions, layout, panels, panelsUnreadable, tables };
};
type FakeActor = Parameters<FakeSavedViewStore['forActor']>[0];
type FakeState = Pick<FakeSavedViewStore, 'rows' | 'defaults' | 'groups'> & {
  proposals: WeakMap<SavedView, RestorableView>;
  /** Keyed saves, by actor and key: what was sent and the view it made. */
  receipts: Map<string, { draft: SavedViewDraft; id: string }>;
  lastId: number;
  lastUpdatedAt: number;
};

/** A saved view with filler fields; pass the fields the test means. */
export function testSavedView<K extends SavedView['kind'] = 'condition-set'>(over: Partial<SavedView> & { id: string; kind?: K }): [K] extends ['custom-group'] ? GroupView : RestorableView;
export function testSavedView(over: Partial<SavedView> & { id: string }): SavedView {
  const content = over.kind === 'custom-group' ? {} : { context: {} };
  return { schemaVersion: 1, kind: 'condition-set', name: over.id, ownerId: FAKE_WRITER_ID, version: 1, updatedAt: 1, ...content, visibility: { kind: 'private' }, approval: 'none', ...over } as SavedView;
}
export function createFakeSavedViewStore(seed: SavedView[] = [], defaults: Record<string, string> = {}): FakeSavedViewStore {
  return actorStore({
    rows: new Map(seed.map(view => [view.id, view])),
    defaults: new Map(Object.entries(defaults)),
    groups: [], proposals: new WeakMap(), receipts: new Map(), lastId: seed.length,
    lastUpdatedAt: seed.reduce((latest, view) => Math.max(latest, view.updatedAt), 0),
  });
}

// The default fixture keeps permissive reads and scripted capabilities. Session-bound stores evaluate actor access.
function actorStore(state: FakeState, actor?: FakeActor): FakeSavedViewStore {
  const userId = actor?.userId ?? FAKE_WRITER_ID;
  const approver = actor?.approver === true;
  const { rows, proposals } = state;
  const owns = (view: SavedView) => view.ownerId === userId;
  const shownTo = (row: SavedView, readerId: string) => {
    const proposal = proposals.get(row);
    return proposal && (row.ownerId === readerId || (readerId === userId && approver)) ? proposal : row;
  };
  const audience = (view: SavedView, readerId: string) => {
    const { visibility } = view;
    const groups = visibility.kind === 'groups' ? state.groups.filter(({ group }) => visibility.groupIds.includes(group.id)) : [];
    const owner = view.ownerId === readerId;
    const manager = view.kind !== 'custom-group' && groups.some(group => manages(group, readerId));
    const named = visibility.kind === 'people' && visibility.userIds.includes(readerId);
    return { owner, manager, groups, personal: owner || named || groups.some(group => belongs(group, readerId)) };
  };
  const reachable = (row: SavedView) => !actor || audience(row, userId).personal || isOfficial(row)
    || (approver && row.approval === 'pending');
  const blocked = (id: string) => fake.denied.has(id) || fake.caps.get(id)?.canView === false;
  const entry = (view: SavedView, readerId = userId, { personal = false } = {}): SavedViewEntry => {
    let capabilities = testViewCapabilities;
    let visibility = view.visibility;
    const published = isOfficial(view) && view.approval === 'approved';
    if (actor || personal) {
      const { owner, manager, groups } = audience(view, readerId);
      const canEdit = (owner || manager) && !published;
      capabilities = {
        ...testViewCapabilities, canEdit, canShare: (owner || manager) && !isOfficial(view),
        canApprove: approver && canTransition(view.approval, 'approve'),
        canRevoke: approver && isOfficial(view),
        ...(canEdit ? {} : { reason: published ? OFFICIAL_NO_EDIT : OTHERS_VIEW }),
      };
      if (actor) {
        visibility = projectSavedViewVisibility(view.visibility, {
          ownerId: view.ownerId, viewerId: readerId, workspaceAdmin: approver,
          groupStandings: new Map(groups.filter(group => belongs(group, readerId))
            .map(group => [group.group.id, { manager: manages(group, readerId) }])),
        });
      }
    }
    capabilities = { ...capabilities, ...fake.caps.get(view.id), canWithdraw: canWithdraw(view, readerId) };
    if (view.kind === 'custom-group') capabilities = { ...capabilities, canApprove: false, canRevoke: false };
    if (personal && published) capabilities.canEdit = false;
    return { view: visibility === view.visibility ? view : { ...view, visibility }, capabilities };
  };
  const read = (row: SavedView): SavedViewListItem => {
    if (fake.denied.has(row.id)) return { id: row.id, denied: true, reason: 'scope' };
    if (!reachable(row) || (actor && blocked(row.id))) return { id: row.id, denied: true, reason: 'no-access' };
    return entry(shownTo(row, userId));
  };
  const commit = (row: SavedView, { proposal }: { proposal?: RestorableView } = {}): Result<SavedViewEntry> => {
    const version = row.version + 1;
    const updatedAt = state.lastUpdatedAt = Math.max(row.updatedAt, state.lastUpdatedAt) + 1;
    const published = { ...row, version, updatedAt };
    rows.set(row.id, published);
    if (proposal) {
      const pending = { ...proposal, version, updatedAt };
      if (pending.kind === 'menu-view' && row.kind === 'menu-view') {
        if (row.myMenu) pending.myMenu = true;
        else delete pending.myMenu;
      }
      proposals.set(published, pending);
      return { ok: true, value: entry(pending) };
    }
    return { ok: true, value: entry(published) };
  };
  const groupEntry = (group: ViewGroupEntry): ViewGroupEntry => {
    if (!actor || manages(group, userId) || approver) return group;
    return { ...group, capabilities: { canView: true, canEditMembers: false, canRename: false, canDelete: false } };
  };
  const fake: FakeSavedViewStore = {
    forActor: actor => actorStore(state, actor),
    rows, defaults: state.defaults,
    get groups() { return state.groups; },
    set groups(groups) { state.groups = groups; },
    caps: new Map(), requests: [], calls: [], reads: [],
    failGet: false, failSave: false, loseSave: false, failShare: false, denied: new Set(), getHold: new Map(), saveHold: null, removeHold: null, listHold: null,
    async list(key) {
      fake.reads.push('list');
      await fake.listHold;
      if (actor && key.userId !== userId) return [];
      return [...rows.values()].filter(row => matchesKey(row, key) && reachable(row))
        .map(row => actor ? read(row) : entry(shownTo(row, userId)));
    },
    async listMyMenus(readerId) {
      fake.reads.push('listMyMenus');
      await fake.listHold;
      if (actor && readerId !== userId) return [];
      return [...rows.values()].flatMap(row => {
        if (row.kind !== 'menu-view' || !row.myMenu || blocked(row.id) || !audience(row, readerId).personal) return [];
        return [entry(shownTo(row, readerId), readerId, { personal: true })];
      }).sort((left, right) => Number(right.view.ownerId === readerId) - Number(left.view.ownerId === readerId)
        || right.view.updatedAt - left.view.updatedAt || left.view.id.localeCompare(right.view.id));
    },
    async get(id) {
      fake.reads.push('get');
      await fake.getHold.get(id);
      if (fake.failGet) throw new Error('offline');
      if (fake.denied.has(id)) return { id, denied: true, reason: 'scope' };
      const view = rows.get(id);
      return view ? read(view) : null;
    },
    async save(input: SavedViewDraft, opts?: { idempotencyKey?: string }): Promise<Result<SavedViewEntry>> {
      fake.calls.push('save');
      await fake.saveHold;
      if (fake.failSave) return { ok: false, reason: 'unavailable' };
      if ('myMenu' in input && (input.kind !== 'menu-view' || input.myMenu !== true)) return { ok: false, reason: 'invalid' };
      if (actor || input.kind === 'custom-group' || 'tables' in input) {
        const checked = validateSavedView(input);
        if (!checked.ok) return checked;
      }
      const key = opts?.idempotencyKey;
      const draft = { ...input, name: input.name.trim() };
      const receipt = key === undefined ? null : `${userId}:${key.toLowerCase()}`;
      if (key !== undefined && receipt !== null) {
        if (!UUID_V4.test(key)) return { ok: false, reason: 'invalid', detail: 'invalid-idempotency-key' };
        const hit = state.receipts.get(receipt);
        if (hit) {
          if (!jsonEqual(hit.draft, draft)) return { ok: false, reason: 'invalid', detail: 'idempotency-key-reused' };
          const existing = rows.get(hit.id);
          if (!existing || !reachable(existing) || blocked(existing.id)) return { ok: false, reason: 'invalid', detail: 'not-found' };
          return fake.loseSave ? { ok: false, reason: 'unavailable' } : { ok: true, value: entry(shownTo(existing, userId)) };
        }
      }
      let id: string;
      do { id = `v${++state.lastId}`; } while (rows.has(id));
      const view = { ...draft, id, ownerId: userId, version: 1, updatedAt: ++state.lastUpdatedAt, visibility: { kind: 'private' }, approval: 'none' } as SavedView;
      rows.set(view.id, view);
      if (receipt !== null) state.receipts.set(receipt, { draft: structuredClone(draft), id: view.id });
      return fake.loseSave ? { ok: false, reason: 'unavailable' } : { ok: true, value: entry(view) };
    },
    async update(id, patch, opts) {
      fake.calls.push('update');
      const row = rows.get(id);
      if (!row) return { ok: false, reason: 'unavailable' };
      const old = shownTo(row, userId);
      const { myMenu, ...content } = patch;
      if (myMenu !== undefined) {
        if (blocked(id) || !audience(old, userId).personal || !entry(old, userId, { personal: true }).capabilities.canEdit) return { ok: false, reason: 'forbidden' };
        if (old.kind !== 'menu-view' || typeof myMenu !== 'boolean') return { ok: false, reason: 'invalid' };
      } else if (actor && (blocked(id) || (!entry(old).capabilities.canEdit && !(owns(old) && isOfficial(old))))) {
        return { ok: false, reason: 'forbidden' };
      }
      if (old.version !== opts.expectedVersion) return { ok: false, reason: 'conflict' };
      const view = { ...old, ...content } as SavedView;
      // `savedScopeId: null` clears the recorded Scope, as a real store does (#2175).
      if (patch.savedScopeId === null) delete (view as { savedScopeId?: string }).savedScopeId;
      if ('tables' in patch && (view.kind !== 'menu-view' || !isTableViewStates(patch.tables))) return { ok: false, reason: 'invalid' };
      if (myMenu !== undefined && view.kind === 'menu-view') {
        if (myMenu) view.myMenu = true;
        else delete view.myMenu;
      }
      if (actor) {
        const { id: _id, ownerId: _ownerId, version: _version, updatedAt: _updatedAt, visibility: _visibility, approval: _approval, approvalNote: _approvalNote, ...draft } = view;
        if ('panelsUnreadable' in draft) delete draft.panelsUnreadable;
        // An unrelated edit preserves stored panels, including an unreadable legacy value.
        const keepPanels = view.kind === 'menu-view' && !Object.hasOwn(patch, 'panels');
        const checked = validateSavedView(keepPanels ? { ...draft, panels: null } : draft);
        if (!checked.ok) return checked;
      } else if (old.kind === 'custom-group' || patch.target !== undefined) {
        const checked = validateSavedView(view);
        if (!checked.ok) return checked;
      }
      if (view.kind === 'menu-view' && Object.hasOwn(patch, 'panels')) delete view.panelsUnreadable;
      if (patch.name !== undefined) view.name = patch.name.trim();
      if (old.kind === 'custom-group' || view.kind === 'custom-group' || !isOfficial(row)) return commit(view);

      const sameContent = jsonEqual(proposalContent(old), proposalContent(view));
      const flagChanged = old.kind === 'menu-view' && view.kind === 'menu-view' && old.myMenu !== view.myMenu;
      if (sameContent && !flagChanged) return { ok: true, value: entry(old) };
      const published = { ...row };
      if (published.kind === 'menu-view' && view.kind === 'menu-view') {
        if (view.myMenu) published.myMenu = true;
        else delete published.myMenu;
      }
      if (sameContent) return commit(published, { proposal: proposals.get(row) });
      view.approval = targetOf('request');
      delete view.approvalNote;
      return commit(published, { proposal: view });
    },
    async remove(id) {
      fake.calls.push('remove');
      await fake.removeHold;
      const row = rows.get(id);
      if (actor && (!row || !owns(row))) return { ok: false, reason: 'forbidden' };
      rows.delete(id);
      for (const [key, value] of fake.defaults) if (value === id) fake.defaults.delete(key);
      return { ok: true, value: null };
    },
    async setDefault(key, id) {
      if (key.kind === 'custom-group') return { ok: false, reason: 'invalid' };
      if (actor && key.userId !== userId) return { ok: false, reason: 'forbidden' };
      const token = `${key.userId}:${key.menuId}`;
      if (id === null) fake.defaults.delete(token);
      else {
        const row = rows.get(id);
        if (row?.kind === 'custom-group' || (actor && (!row || !matchesKey(row, key) || read(row).denied))) return { ok: false, reason: 'invalid' };
        fake.defaults.set(token, id);
      }
      return { ok: true, value: null };
    },
    async getDefaultId(key) {
      if (key.kind === 'custom-group' || (actor && key.userId !== userId)) return null;
      const id = fake.defaults.get(`${key.userId}:${key.menuId}`);
      if (id === undefined) return null;
      const row = rows.get(id);
      if (row?.kind === 'custom-group' || (actor && (!row || !matchesKey(row, key) || read(row).denied))) return null;
      return id;
    },
    async setVisibility(id, visibility, opts) {
      fake.calls.push('setVisibility');
      if (fake.failShare) return { ok: false, reason: 'unavailable' };
      if (visibility.kind === 'official') return { ok: false, reason: 'invalid', detail: 'use requestOfficial' };
      const old = rows.get(id);
      if (!old) return { ok: false, reason: 'unavailable' };
      if (old.kind === 'custom-group' && visibility.kind === 'people') return { ok: false, reason: 'invalid' };
      if (isOfficial(old) || (actor && (blocked(id) || !entry(old).capabilities.canShare))) return { ok: false, reason: 'forbidden' };
      if (old.version !== opts.expectedVersion) return { ok: false, reason: 'conflict' };
      if (actor && visibility.kind === 'groups') {
        const current = old.visibility.kind === 'groups' ? old.visibility.groupIds : [];
        const valid = visibility.groupIds.every(id => state.groups.some(group => group.group.id === id
          && (approver || current.includes(id) || belongs(group, userId))));
        if (!valid) return { ok: false, reason: 'invalid', detail: 'unknown group' };
      }
      return commit({ ...old, visibility } as SavedView);
    },
    async requestOfficial(id, opts) {
      fake.calls.push('requestOfficial');
      if (fake.failShare) return { ok: false, reason: 'unavailable' };
      const old = rows.get(id);
      if (old?.kind === 'custom-group') return { ok: false, reason: 'invalid' };
      if (!old) return { ok: false, reason: 'unavailable' };
      if (actor && (!owns(old) || blocked(id))) return { ok: false, reason: 'forbidden' };
      if (old.version !== opts.expectedVersion) return { ok: false, reason: 'conflict' };
      const proposal = proposals.get(old);
      const shown = proposal ?? old;
      if (!canTransition(shown.approval, 'request')) return { ok: false, reason: 'invalid', detail: 'approval-state' };
      const pending = { ...shown, approval: targetOf('request') };
      delete pending.approvalNote;
      return proposal ? commit(old, { proposal: pending }) : commit(pending);
    },
    async withdraw(id, opts) {
      fake.calls.push('withdraw');
      if (fake.failShare) return { ok: false, reason: 'unavailable' };
      const old = rows.get(id);
      if (!old || !owns(old) || blocked(id)) return { ok: false, reason: 'forbidden' };
      if (old.version !== opts.expectedVersion) return { ok: false, reason: 'conflict' };
      if (old.kind === 'custom-group') return { ok: false, reason: 'invalid', detail: 'custom-group-approval' };
      const proposal = proposals.get(old);
      if (!canWithdraw(proposal ?? old, userId)) return { ok: false, reason: 'invalid', detail: 'approval-state' };
      const view: SavedView = { ...old };
      if (!proposal) {
        view.approval = isOfficial(old) ? targetOf('approve') : 'none';
        delete view.approvalNote;
      }
      fake.requests = fake.requests.filter(request => request.viewId !== id);
      return commit(view);
    },
    async decide(id, decision, note, opts) {
      fake.calls.push('decide');
      const old = rows.get(id);
      if (actor && (!approver || blocked(id))) return { ok: false, reason: 'forbidden' };
      if (old?.kind === 'custom-group') return { ok: false, reason: 'invalid' };
      if (!old || old.version !== opts.expectedVersion) return { ok: false, reason: 'conflict' };
      const proposal = proposals.get(old);
      const shown = proposal ?? old;
      if (!canTransition(shown.approval, decision)) return { ok: false, reason: 'invalid', detail: 'approval-state' };
      const trimmed = note?.trim();
      if (decision === 'reject' && !trimmed) return { ok: false, reason: 'invalid', detail: 'note' };
      const view = { ...shown, approval: targetOf(decision) };
      if (trimmed) view.approvalNote = trimmed;
      else delete view.approvalNote;
      if (decision === 'approve') return commit({ ...view, visibility: { kind: 'official' } });
      return proposal ? commit(old, { proposal: view }) : commit(view);
    },
    async revoke(id, opts) {
      fake.calls.push('revoke');
      const old = rows.get(id);
      if (actor && (!approver || blocked(id))) return { ok: false, reason: 'forbidden' };
      if (old?.kind === 'custom-group') return { ok: false, reason: 'invalid' };
      if (!old || old.version !== opts.expectedVersion) return { ok: false, reason: 'conflict' };
      if (!isOfficial(old) || !canTransition(old.approval, 'revoke')) return { ok: false, reason: 'invalid', detail: 'approval-state' };
      const ownerDefault = `${old.ownerId}:${menuIdOf(old)}`;
      for (const [key, value] of fake.defaults) if (value === id && key !== ownerDefault) fake.defaults.delete(key);
      return commit({ ...old, visibility: { kind: 'private' }, approval: targetOf('revoke'), approvalNote: REVOKE_NOTE });
    },
    async listApprovalRequests(key) {
      if (key.kind === 'custom-group' || (actor && key.userId !== userId)) return [];
      const scripted = fake.requests.filter(request => {
        const view = rows.get(request.viewId);
        return !view || matchesKey(view, key);
      });
      if (!actor) return scripted;
      const derived = [...rows.values()].flatMap((row): ApprovalRequestInfo[] => {
        if (row.kind === 'custom-group' || !matchesKey(row, key) || scripted.some(request => request.viewId === row.id)) return [];
        const proposal = proposals.get(row);
        const shown = proposal ?? row;
        const canReview = approver && canTransition(shown.approval, 'approve');
        const ownRejection = owns(row) && shown.approval === 'rejected';
        if (!canReview && !ownRejection) return [];
        const changes = summarizeOfficialViewRequest(proposal ? row : null, proposal ?? row);
        return [{
          viewId: row.id, requestedBy: row.ownerId, requestedAt: shown.updatedAt, targetVersion: shown.version, changes,
          ...(canReview && proposal && row.kind === 'menu-view' && !blocked(row.id) ? { approvedCopy: row } : {}),
          ...(ownRejection && shown.approvalNote ? { rejectReason: shown.approvalNote } : {}),
        }];
      });
      return [...scripted, ...derived];
    },
    async listGroups() {
      return actor ? state.groups.filter(group => approver || belongs(group, userId)).map(groupEntry) : state.groups;
    },
    async createGroup(input) {
      fake.calls.push('createGroup');
      const name = input.name.trim();
      if (!name) return { ok: false, reason: 'invalid' };
      const members = [...new Set(input.memberIds)].map(id => ({ userId: id, displayName: id, affiliation: '' }));
      const made: ViewGroupEntry = { group: { id: `g${state.groups.length + 1}`, kind: 'custom', name, memberCount: members.length, managerIds: [userId] }, members, capabilities: { canView: true, canEditMembers: true, canRename: true, canDelete: true } };
      fake.groups = [...fake.groups, made];
      return { ok: true, value: made };
    },
    async updateGroup(id, patch) {
      fake.calls.push('updateGroup');
      const old = state.groups.find(({ group }) => group.id === id);
      if (!old || (actor && !approver && !belongs(old, userId))) return { ok: false, reason: 'invalid', detail: 'not-found' };
      const { capabilities } = groupEntry(old);
      const editsMembers = Boolean(patch.addMembers?.length || patch.removeMembers?.length);
      if ((editsMembers && !capabilities.canEditMembers) || (patch.name !== undefined && !capabilities.canRename)) return { ok: false, reason: 'forbidden' };
      const name = patch.name?.trim() ?? old.group.name;
      if (!name) return { ok: false, reason: 'invalid' };
      const removed = new Set(patch.removeMembers);
      const members = new Map(old.members.filter(member => !removed.has(member.userId)).map(member => [member.userId, member]));
      for (const id of patch.addMembers ?? []) if (!members.has(id)) members.set(id, { userId: id, displayName: id, affiliation: '' });
      const previousManagers = old.group.managerIds ?? [];
      const managerIds = previousManagers.filter(id => !removed.has(id));
      if (previousManagers.length > 0 && managerIds.length === 0) return { ok: false, reason: 'invalid', detail: 'last-manager' };
      const next = { ...old, group: { ...old.group, name, memberCount: members.size, managerIds }, members: [...members.values()] };
      fake.groups = state.groups.map(group => group === old ? next : group);
      return { ok: true, value: groupEntry(next) };
    },
    async searchPeople(): Promise<readonly GroupMember[]> { return []; },
  };
  return fake;
}
