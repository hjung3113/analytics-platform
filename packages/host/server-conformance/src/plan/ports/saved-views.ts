import { randomUuidV4, type MenuViewDraft, type Result, type SavedViewDraft, type SavedViewListItem, type SavedViewStore } from '@ap/contracts';
import type { ConformanceCheck, SavedViewPortMethod, ServerConformanceHarness } from '../../types';
import { sameJson } from './shared';

/**
 * The SavedViewStore port (ADR-0099) — the one port this kit judges that is not a `PlatformAdapter` member, so the
 * sample names two stores instead of methods on `harness.adapter`: `user`, a plain owner without the approval
 * right, and `admin`, the approver (`console:access`). The kit writes its own views, groups and defaults through
 * the two stores, so the sample only names the stores and a menu id both sides accept; a server that has not
 * built the port supplies no sample and keeps a visible skip. The properties may be getters: they are read at
 * run time, never at plan time.
 */
export type SavedViewPortSamples = {
  user: SavedViewStore;
  admin: SavedViewStore;
  /** A menu id both implementations accept for the kit's menu-view drafts. */
  menuId: string;
};

/** Every `SavedViewStore` member: `uses` names these, and the sample's presence — not `implemented` — gates them. */
export const SAVED_VIEW_PORT_METHODS: readonly SavedViewPortMethod[] = [
  'list', 'listMyMenus', 'get', 'save', 'update', 'remove', 'restore', 'setDefault', 'getDefaultId', 'setVisibility', 'requestOfficial',
  'decide', 'withdraw', 'revoke', 'listApprovalRequests', 'listGroups', 'createGroup', 'updateGroup', 'searchPeople',
];

// The decision values this suite exists to pin (#1131): the mock (@ap/mock-server saved-view/saved-view-store.ts) and
// the server (apps/platform-api/src/modules/platform-saved-views) implement the ACL and messages separately, so the
// shared literals live here once — the side that drifts fails its check. The change summary and audience projection share
// one contract definition (#3294); the literals below stay an independent oracle for it.
const NO_ACCESS = 'no-access';
const OTHERS_VIEW = '다른 사람의 뷰입니다. 복제해서 편집하세요.';
const OFFICIAL_NO_EDIT = '공식 등록본은 직접 편집할 수 없습니다. 변경하면 재승인을 요청합니다.';
const REVOKE_NOTE = '공식 등록이 회수되어 개인 비공개로 돌아왔습니다.';

export function planSavedViewChecks(harness: ServerConformanceHarness): ConformanceCheck[] {
  const sample = harness.ports.savedViews;
  if (!sample) {
    return [{ id: 'savedViews: no sample', mode: 'skipped', uses: SAVED_VIEW_PORT_METHODS, run: async () => null }];
  }
  const checks: ConformanceCheck[] = [];
  let n = 0;
  const draft = (): MenuViewDraft => ({
    schemaVersion: 1,
    kind: 'menu-view',
    name: `적합성 ${++n}`,
    menuId: sample.menuId,
    menuSchemaVersion: 2,
    context: { relativePeriod: { hours: 24 } },
    page: { grain: ['hour'] },
    chartOptions: {},
    layout: null,
    panels: null,
  });
  /** The value of an ok call, or the failure line for the report (a string narrows the two apart). */
  const okOf = <T>(r: Result<T>, what: string): T | string =>
    r.ok ? r.value : `${what}: expected ok, got ${r.reason}${r.detail ? ` (${r.detail})` : ''}`;
  const want = (r: Result<unknown>, expected: 'conflict' | 'forbidden' | 'invalid', what: string, detail?: string): string | null =>
    !r.ok && r.reason === expected && (detail === undefined || r.detail === detail)
      ? null
      : `${what}: expected ${expected}${detail ? ` (${detail})` : ''}, got ${r.ok ? 'ok' : `${r.reason}${r.detail ? ` (${r.detail})` : ''}`}`;
  // Both actor ids, read from what each store issued — the store names the session user as the owner (ADR-0099 §2).
  let ids: Promise<{ user: string; admin: string } | string> | null = null;
  const actors = (user: SavedViewStore, admin: SavedViewStore) => ids ??= (async () => {
    const u = okOf(await user.save(draft()), "the user actor's first save");
    if (typeof u === 'string') return u;
    const a = okOf(await admin.save(draft()), "the admin actor's first save");
    if (typeof a === 'string') return a;
    return { user: u.view.ownerId, admin: a.view.ownerId };
  })();
  const idOf = (item: { denied?: false; view: { id: string } } | { denied: true; id: string }) =>
    item.denied === true ? item.id : item.view.id;

  checks.push({
    id: 'port · savedViews: table groups round-trip, strict shape and condition-set refusal (#2492)',
    uses: ['save', 'update', 'get'], mode: 'sequential', nonEnvelope: true,
    run: async () => {
      const { user } = sample;
      const tables = { draftList: { groups: { basis: '[]', items: [{ id: 'u:a', label: 'Group', members: ['a'], width: 60 }] } } };
      const saved = okOf(await user.save({ ...draft(), tables } as SavedViewDraft), 'save tables');
      if (typeof saved === 'string') return saved;
      const read = await user.get(saved.view.id);
      if (!read || read.denied || read.view.kind !== 'menu-view' || !sameJson(read.view.tables, tables)) return 'get must preserve tables';
      const updated = okOf(await user.update(saved.view.id, { tables: { draftList: {} } }, { expectedVersion: saved.view.version }), 'update tables');
      if (typeof updated === 'string') return updated;
      const reread = await user.get(saved.view.id);
      if (!reread || reread.denied || reread.view.kind !== 'menu-view' || !sameJson(reread.view.tables, { draftList: {} })) return 'update/get must preserve explicit declared groups';
      const malformed = want(await user.save({ ...draft(), tables: { raw: { extra: 1 } } } as unknown as SavedViewDraft), 'invalid', 'strict tables');
      if (malformed) return malformed;
      const condition = okOf(await user.save({ schemaVersion: 1, kind: 'condition-set', name: 'Conformance tables', context: {} }), 'condition');
      if (typeof condition === 'string') return condition;
      return want(await user.update(condition.view.id, { tables }, { expectedVersion: condition.view.version }), 'invalid', 'condition tables');
    },
  });

  /** ADR-0099 §1: out of access answers exactly `{ id, denied: true, reason }` — no title, owner, groups or body may ride along (both denied reads go through here). */
  const deniedEntry = (item: SavedViewListItem | null, id: string, what: string): string | null => {
    if (item === null || item.denied !== true) return `${what}, got ${JSON.stringify(item)}`;
    const keys = Object.keys(item).sort();
    if (keys.length !== 3 || keys[0] !== 'denied' || keys[1] !== 'id' || keys[2] !== 'reason')
      return `${what}: the denied entry is exactly the keys { id, denied, reason } (ADR-0099 §1), got ${JSON.stringify(Object.keys(item))}`;
    if (item.id !== id || item.reason !== NO_ACCESS)
      return `${what}: the denied entry answers the asked id with reason '${NO_ACCESS}' (the server's value, ADR-0099 §6), got ${JSON.stringify(item)}`;
    return null;
  };

  // ADR-0099 §1·§6: reads re-judge the object ACL every time. Out of access is a denied entry in `get`, never a
  // leak and never null; `list` simply omits the view.
  checks.push({
    id: 'port · savedViews: a private view is invisible to the other actor — get is a denied entry, list omits it, unknown ids are null',
    uses: ['save', 'get', 'list'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, admin } = sample;
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const view = saved.view;
      if (view.visibility.kind !== 'private' || view.approval !== 'none') return 'save answers a private view with approval none (SavedViewStore contract)';
      if (view.version !== 1 || typeof view.updatedAt !== 'number') return 'the store issues the first version and the timestamp (ADR-0099 §2)';
      const leaked = deniedEntry(await admin.get(view.id), view.id, "get of an existing view outside the actor's access answers the denied entry, never null (ADR-0099 §1)");
      if (leaked) return leaked;
      const listed = await admin.list({ userId: who.admin, menuId: sample.menuId });
      if (listed.some(item => idOf(item) === view.id)) return 'list never contains a view the actor cannot reach (ADR-0099 §6)';
      const mine = await user.get(view.id);
      if (mine === null || mine.denied === true) return 'the owner reads its own saved view back';
      const nowhere = await user.get('00000000-0000-0000-0000-000000000000');
      if (nowhere !== null) return 'get of an id that exists nowhere answers null';
      return null;
    },
  });

  // #2175: the Scope a view was saved in is stored with the content, comes back on read, and `null` in an update clears it.
  checks.push({
    id: 'port · savedViews: a view keeps the Scope it was saved in — it reads back, an update can replace it, and null clears it',
    uses: ['save', 'update', 'get'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user } = sample;
      const saved = okOf(await user.save({ ...draft(), savedScopeId: 'MEM' }), 'save with a Scope');
      if (typeof saved === 'string') return saved;
      if (saved.view.savedScopeId !== 'MEM') return `a saved view answers the Scope it was saved in, got ${JSON.stringify(saved.view.savedScopeId)}`;
      const moved = okOf(await user.update(saved.view.id, { savedScopeId: 'FDRY' }, { expectedVersion: saved.view.version }), 'update to another Scope');
      if (typeof moved === 'string') return moved;
      if (moved.view.savedScopeId !== 'FDRY') return 'an update replaces the recorded Scope';
      const cleared = okOf(await user.update(saved.view.id, { savedScopeId: null }, { expectedVersion: moved.view.version }), 'update clearing the Scope');
      if (typeof cleared === 'string') return cleared;
      if (cleared.view.savedScopeId !== undefined) return 'null clears the recorded Scope — the view answers none';
      const back = await user.get(saved.view.id);
      if (back === null || back.denied === true || back.view.savedScopeId !== undefined) return 'the cleared Scope stays cleared on a read back';
      await user.remove(saved.view.id);
      return null;
    },
  });

  // ADR-0099 §2: ownership is the write path of a private view — the owner's rename and delete succeed and
  // persist, so a store that refuses every owner write, or answers ok without writing, cannot conform.
  checks.push({
    id: 'port · savedViews: the owner renames and deletes its own view — ok, the rename persists with the next version, the delete empties get and list',
    uses: ['save', 'update', 'get', 'list', 'remove'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user } = sample;
      const who = await actors(user, sample.admin);
      if (typeof who === 'string') return who;
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const id = saved.view.id;
      const renamed = okOf(await user.update(id, { name: '이름 바꾼 뷰' }, { expectedVersion: saved.view.version }), 'update by the owner');
      if (typeof renamed === 'string') return renamed;
      if (renamed.view.name !== '이름 바꾼 뷰' || renamed.view.version !== saved.view.version + 1)
        return `the owner's rename answers the new name with the next version, got ${JSON.stringify({ name: renamed.view.name, version: renamed.view.version })}`;
      const back = await user.get(id);
      if (back === null || back.denied === true || back.view.name !== '이름 바꾼 뷰' || back.view.version !== saved.view.version + 1)
        return 'the rename persists — a read back answers the new name and version';
      const key = { userId: who.user, menuId: sample.menuId };
      if (!(await user.list(key)).some(item => idOf(item) === id)) return 'the renamed view stays in the list';
      const removed = okOf(await user.remove(id), 'remove by the owner');
      if (typeof removed === 'string') return removed;
      if ((await user.get(id)) !== null) return 'a deleted view answers null from get';
      if ((await user.list(key)).some(item => idOf(item) === id)) return 'a deleted view is gone from the list';
      return null;
    },
  });

  checks.push({
    id: 'port · savedViews: a deleted private view can be restored only by its owner (#3764)',
    uses: ['save', 'remove', 'restore', 'get'],
    mode: 'sequential', nonEnvelope: true,
    run: async () => {
      const { user, admin } = sample;
      if (!user.restore || !admin.restore) return { skipped: 'restore is optional' };
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const { id, version } = saved.view;
      const removeOpts = { expectedVersion: version, idempotencyKey: randomUuidV4() };
      const removed = okOf(await user.remove(id, removeOpts), 'remove private view');
      if (typeof removed === 'string') return removed;
      if (removed?.id !== id || removed.version !== version + 1) return 'remove must return the tombstone id and version';
      if (await user.get(id) !== null) return 'remove must hide the private view immediately';
      const restoreOpts = { expectedVersion: removed.version, idempotencyKey: randomUuidV4() };
      const refusal = want(await admin.restore(id, restoreOpts), 'invalid', 'restore by non-owner');
      if (refusal) return refusal;
      const restored = okOf(await user.restore(id, restoreOpts), 'restore by owner');
      if (typeof restored === 'string') return restored;
      if (!sameJson(restored, { id, version: version + 2, notRestored: 0 })) return 'restore must return the original id, the next version, and the skipped child count';
      if (!sameJson(await user.restore(id, restoreOpts), { ok: true, value: restored })) return 'restore retry must replay its receipt';
      if (!sameJson(await user.remove(id, removeOpts), { ok: true, value: removed })) return 'remove retry must replay its receipt';
      const back = await user.get(id);
      return back && !back.denied && back.view.name === saved.view.name && back.view.version === restored.version
        ? null : 'the restored private view must be readable at the original id';
    },
  });

  // ADR-0099 §2: group membership is one access path — it grants the read union, never the write. Ownership
  // changes stay owner-only, and the approver's decisions on a view with no application are state errors.
  checks.push({
    id: 'port · savedViews: a group share grants read and copy, never write or share; ownership changes are owner-only',
    uses: ['createGroup', 'save', 'setVisibility', 'get', 'list', 'update', 'remove', 'requestOfficial', 'decide', 'revoke'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, admin } = sample;
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const group = okOf(await user.createGroup({ name: '적합성 공유 그룹', memberIds: [who.admin] }), 'createGroup');
      if (typeof group === 'string') return group;
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const id = saved.view.id;
      const shared = okOf(await user.setVisibility(id, { kind: 'groups', groupIds: [group.group.id] }, { expectedVersion: saved.view.version }), 'setVisibility');
      if (typeof shared === 'string') return shared;
      const got = await admin.get(id);
      if (got === null || got.denied === true) return 'a group member reads the shared view — access is the union of paths (ADR-0099 §2)';
      if (got.view.id !== id) return `get answers the asked view, got ${got.view.id}`;
      const caps = got.capabilities;
      if (caps.canView !== true || caps.canCopy !== true) return 'a shared reader may view and copy';
      if (caps.canEdit !== false || caps.canShare !== false) return 'a plain group member never edits or reshare — a share grants read, not write';
      if (caps.reason !== OTHERS_VIEW) return `the no-edit reason is the shared copy message, got ${JSON.stringify(caps.reason)}`;
      if (!(await admin.list({ userId: who.admin, menuId: sample.menuId })).some(item => idOf(item) === id)) return "the shared view is in the member's list";
      const version = got.view.version;
      const outcomes: [string, Result<unknown>, 'forbidden' | 'invalid'][] = [
        ['update by the shared reader', await admin.update(id, { name: '남의 뷰' }, { expectedVersion: version }), 'forbidden'],
        ['remove by a non-owner', await admin.remove(id), 'forbidden'],
        ['requestOfficial by a non-owner', await admin.requestOfficial(id, { expectedVersion: version }), 'forbidden'],
        ['decide by the approver on a view nobody requested', await admin.decide(id, 'approve', undefined, { expectedVersion: version }), 'invalid'],
        ['revoke by the approver of a view that is not official', await admin.revoke(id, { expectedVersion: version }), 'invalid'],
      ];
      for (const [what, r, expected] of outcomes) {
        const bad = want(r, expected, what);
        if (bad) return bad;
      }
      // A refused write is also a write that never happened — the view keeps its name and version.
      const unchanged = await user.get(id);
      if (unchanged === null || unchanged.denied === true || unchanged.view.name !== saved.view.name || unchanged.view.version !== version)
        return 'the refused mutations wrote nothing — the view keeps its name and version';
      return null;
    },
  });

  checks.push({
    id: 'port · savedViews: a plain reader sees only their own group in a multi-group share',
    uses: ['createGroup', 'save', 'setVisibility', 'get'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, admin } = sample;
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const joined = okOf(await admin.createGroup({ name: '적합성 열람 그룹', memberIds: [who.user] }), 'create joined group');
      if (typeof joined === 'string') return joined;
      const other = okOf(await admin.createGroup({ name: '적합성 다른 그룹', memberIds: [who.admin] }), 'create other group');
      if (typeof other === 'string') return other;
      const saved = okOf(await admin.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const id = saved.view.id;
      const groupIds = [joined.group.id, other.group.id];
      const shared = okOf(await admin.setVisibility(id, { kind: 'groups', groupIds }, { expectedVersion: saved.view.version }), 'setVisibility');
      if (typeof shared === 'string') return shared;
      const read = await user.get(id);
      if (read === null || read.denied === true || !sameJson(read.view.visibility, { kind: 'groups', groupIds: [joined.group.id] }))
        return `a plain reader sees only their own group, got ${JSON.stringify(read)}`;
      const owner = await admin.get(id);
      if (owner === null || owner.denied === true || owner.view.visibility.kind !== 'groups' || !sameJson([...owner.view.visibility.groupIds].sort(), [...groupIds].sort()))
        return 'the owner still sees both groups';
      return null;
    },
  });

  // ADR-0099 §6: a share target the actor cannot see is "unknown" like one that does not exist — the answer
  // never reveals which.
  checks.push({
    id: 'port · savedViews: sharing to an invisible or nonexistent group is invalid without revealing which',
    uses: ['createGroup', 'save', 'setVisibility'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, admin } = sample;
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const hidden = okOf(await admin.createGroup({ name: '적합성 비가시 그룹', memberIds: [who.admin] }), 'createGroup');
      if (typeof hidden === 'string') return hidden;
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const targets: [string, string[]][] = [
        ['a group the actor cannot see', [hidden.group.id]],
        ['a group that does not exist', ['00000000-0000-0000-0000-000000000099']],
      ];
      for (const [what, groupIds] of targets) {
        const r = await user.setVisibility(saved.view.id, { kind: 'groups', groupIds }, { expectedVersion: saved.view.version });
        if (r.ok || r.reason !== 'invalid' || r.detail !== 'unknown group') return `${what}: expected invalid 'unknown group' — existence is not revealed (ADR-0099 §6), got ${JSON.stringify(r)}`;
      }
      return null;
    },
  });
  // #3259·#3294: a plain member of several shared groups sees their own groups only, each once and sorted, whatever the
  // audience they were given. A share with one group cannot tell order and duplicate handling apart.
  checks.push({
    id: 'port · savedViews: a plain reader of a multi-group share sees their own groups once, sorted, whatever the stored order and repeats (#3294)',
    uses: ['createGroup', 'save', 'setVisibility', 'get'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, admin } = sample;
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const first = okOf(await admin.createGroup({ name: '적합성 열람 그룹 A', memberIds: [who.user] }), 'create first joined group');
      if (typeof first === 'string') return first;
      const second = okOf(await admin.createGroup({ name: '적합성 열람 그룹 B', memberIds: [who.user] }), 'create second joined group');
      if (typeof second === 'string') return second;
      const unjoined = okOf(await admin.createGroup({ name: '적합성 미가입 그룹', memberIds: [who.admin] }), 'create unjoined group');
      if (typeof unjoined === 'string') return unjoined;
      const [lo, hi] = [first.group.id, second.group.id].sort();
      const hidden = unjoined.group.id;
      const saved = okOf(await admin.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const id = saved.view.id;
      // The joined IDs in descending order, whatever the store issued, with a repeat. A store may normalize what it keeps
      // (both web test stores keep the repeats), so the owner's audience is judged as a set.
      const groupIds = [hidden, hi, lo, hi];
      const shared = okOf(await admin.setVisibility(id, { kind: 'groups', groupIds }, { expectedVersion: saved.view.version }), 'setVisibility');
      if (typeof shared === 'string') return shared;
      const owner = await admin.get(id);
      if (owner === null || owner.denied === true || owner.view.visibility.kind !== 'groups' || !sameJson([...new Set(owner.view.visibility.groupIds)].sort(), [lo, hi, hidden].sort()))
        return `the owner and approver sees the whole audience, got ${JSON.stringify(owner)}`;
      const read = await user.get(id);
      if (read === null || read.denied === true) return 'a member of a shared group reads the view';
      if (!sameJson(read.view.visibility, { kind: 'groups', groupIds: [lo, hi] }))
        return `a plain reader sees their own groups once in code-point order, got ${JSON.stringify(read.view.visibility)}`;
      return null;
    },
  });

  // ADR-0099 §2: the official tier walks request → approve → revoke. The application is a proposal the approver
  // lists with the change summary; revoke returns the view to the owner's private copy and drops everyone else's
  // default with it.
  checks.push({
    id: 'port · savedViews: the official tier — the application lists for the approver, approve publishes, revoke returns private and clears the default',
    uses: ['save', 'requestOfficial', 'listApprovalRequests', 'decide', 'get', 'setDefault', 'getDefaultId', 'revoke'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, admin, menuId } = sample;
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const id = saved.view.id;
      const pending = okOf(await user.requestOfficial(id, { expectedVersion: saved.view.version }), 'requestOfficial');
      if (typeof pending === 'string') return pending;
      if (pending.view.approval !== 'pending' || pending.view.visibility.kind !== 'private') return 'asking for approval never changes who can see the view (SavedViewStore contract)';
      const requests = await admin.listApprovalRequests({ userId: who.admin, menuId });
      const request = requests.find(r => r.viewId === id);
      if (!request) return 'the approver sees the pending application (ADR-0099 §2)';
      if (request.approvedCopy !== undefined) return 'a first request has no previous approved copy';
      if (request.requestedBy !== who.user) return `requestedBy is the owner, got ${request.requestedBy}`;
      if (request.targetVersion !== pending.view.version) return 'targetVersion is the version the approval would publish';
      if (JSON.stringify(request.changes) !== JSON.stringify([`공식 등록 신청: "${saved.view.name}"`])) return `the change summary of a first request is one line naming the view, got ${JSON.stringify(request.changes)}`;
      if (request.approverSpace !== undefined && (typeof request.approverSpace !== 'string' || request.approverSpace.length === 0))
        return 'approverSpace is a non-empty Registry Space id when supplied';
      if (typeof request.requestedAt !== 'number') return 'requestedAt is a timestamp';
      const approved = okOf(await admin.decide(id, 'approve', undefined, { expectedVersion: pending.view.version }), 'decide(approve)');
      if (typeof approved === 'string') return approved;
      if (approved.view.approval !== 'approved' || approved.view.visibility.kind !== 'official') return 'approve publishes the official copy';
      const got = await admin.get(id);
      if (got === null || got.denied === true) return 'the official view is readable by everyone';
      if (got.capabilities.canEdit !== false || got.capabilities.reason !== OFFICIAL_NO_EDIT) return `the official copy is copy-only with the re-approval message, got ${JSON.stringify(got.capabilities)}`;
      const key = { userId: who.admin, menuId };
      const setBad = okOf(await admin.setDefault(key, id), 'setDefault');
      if (typeof setBad === 'string') return setBad;
      if ((await admin.getDefaultId(key)) !== id) return 'the default answers the id while the view is reachable';
      const revoked = okOf(await admin.revoke(id, { expectedVersion: approved.view.version }), 'revoke');
      if (typeof revoked === 'string') return revoked;
      if (revoked.view.approval !== 'none' || revoked.view.visibility.kind !== 'private') return 'revoke returns the view to private with approval none';
      if (revoked.view.approvalNote !== REVOKE_NOTE) return `revoke carries the fixed note, got ${JSON.stringify(revoked.view.approvalNote)}`;
      if ((await admin.getDefaultId(key)) !== null) return "a default whose access is lost answers null — it is not restored to or exposed for anyone else (ADR-0099 §2)";
      const revokedRead = deniedEntry(await admin.get(id), id, 'revoke removed the shared access — get is the denied entry again');
      if (revokedRead) return revokedRead;
      const mine = await user.get(id);
      if (mine === null || mine.denied === true || mine.view.approval !== 'none' || mine.view.visibility.kind !== 'private') return 'the owner keeps the revoked view as a private one';
      return null;
    },
  });

  // ADR-0099 §2·§6: official access is a path of its own, and only a reader who is neither the owner nor the
  // approver can prove it — the approver reading its own approval proves nothing. The admin owns, requests and
  // approves its own view (owner and approver may be the same person, §6) while `user` stays the ordinary
  // reader: blind to the pending application, reading the published copy with the official capabilities, kept
  // on the approved content while a proposal waits, and losing view, list entry and default on revoke.
  checks.push({
    id: 'port · savedViews: the official copy through an ordinary reader — pending is invisible, approved is readable, a proposal stays invisible, revoke takes view, list entry and default',
    uses: ['save', 'requestOfficial', 'get', 'list', 'listApprovalRequests', 'decide', 'setDefault', 'getDefaultId', 'update', 'revoke'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, admin, menuId } = sample;
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const saved = okOf(await admin.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const id = saved.view.id;
      const key = { userId: who.user, menuId };
      const pending = okOf(await admin.requestOfficial(id, { expectedVersion: saved.view.version }), 'requestOfficial');
      if (typeof pending === 'string') return pending;
      const hidden = deniedEntry(await user.get(id), id, 'a pending application is private — the ordinary reader cannot get it');
      if (hidden) return hidden;
      if ((await user.list(key)).some(item => idOf(item) === id)) return 'the ordinary reader cannot list the pending application either (ADR-0099 §2)';
      if ((await user.listApprovalRequests(key)).some(r => r.viewId === id)) return "a pending application never leaks into the ordinary reader's approval list (ADR-0099 §2)";
      const approved = okOf(await admin.decide(id, 'approve', undefined, { expectedVersion: pending.view.version }), 'decide(approve)');
      if (typeof approved === 'string') return approved;
      const read = await user.get(id);
      if (read === null || read.denied === true) return 'an approved official view is readable by everyone, not only by its owner and approver (ADR-0099 §2)';
      if (read.view.name !== approved.view.name) return `the ordinary reader reads the published copy, got ${JSON.stringify(read.view.name)}`;
      if (read.capabilities.canEdit !== false || read.capabilities.reason !== OFFICIAL_NO_EDIT) return `the ordinary reader may copy but never edit the official copy, got ${JSON.stringify(read.capabilities)}`;
      if (!(await user.list(key)).some(item => idOf(item) === id)) return "the approved official view is in the ordinary reader's list";
      const set = okOf(await user.setDefault(key, id), 'setDefault by the ordinary reader');
      if (typeof set === 'string') return set;
      if ((await user.getDefaultId(key)) !== id) return "the ordinary reader's default answers the id while the view is official";
      const proposed = '재승인 제안 이름';
      const edited = okOf(await admin.update(id, { name: proposed }, { expectedVersion: approved.view.version }), 'update of an official copy by its owner');
      if (typeof edited === 'string') return edited;
      if (edited.view.approval !== 'pending' || edited.view.name !== proposed) return 'the owner\'s edit of an official copy is a pending proposal, never a publish';
      const readerSide = await user.get(id);
      if (readerSide === null || readerSide.denied === true || readerSide.view.name !== approved.view.name || readerSide.view.approval !== 'approved')
        return 'a pending edit never reaches the ordinary reader — the approved copy and its state stay (ADR-0099 §2)';
      const approverSide = await admin.get(id);
      if (approverSide === null || approverSide.denied === true || approverSide.view.name !== proposed || approverSide.view.approval !== 'pending')
        return 'the owner and approvers see the pending proposal, not the approved copy';
      const requests = await admin.listApprovalRequests({ userId: who.admin, menuId });
      const request = requests.find(r => r.viewId === id);
      const approvedCopy = request?.approvedCopy;
      if (!approvedCopy || !sameJson(approvedCopy, readerSide.view))
        return 'the pending edit includes the readable approved copy in its approval request';
      const changes = request?.changes;
      if (!sameJson(changes, [`이름 "${approved.view.name}" → "${proposed}"`]))
        return `a name-only edit lists just the name change, got ${JSON.stringify(changes)}`;
      const revoked = okOf(await admin.revoke(id, { expectedVersion: edited.view.version }), 'revoke');
      if (typeof revoked === 'string') return revoked;
      const lost = deniedEntry(await user.get(id), id, "revoke removed the ordinary reader's access — get is the denied entry again");
      if (lost) return lost;
      if ((await user.list(key)).some(item => idOf(item) === id)) return 'the revoked view is gone from the ordinary reader\'s list';
      if ((await user.getDefaultId(key)) !== null) return "the ordinary reader's default is gone with the access — it is not restored to or exposed for anyone else (ADR-0099 §2)";
      return null;
    },
  });

  checks.push({
    id: 'port · savedViews: an update of an official view that changes neither content nor myMenu writes no proposal and keeps the version',
    uses: ['save', 'requestOfficial', 'decide', 'get', 'update', 'listApprovalRequests'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, admin, menuId } = sample;
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const id = saved.view.id;
      const pending = okOf(await user.requestOfficial(id, { expectedVersion: saved.view.version }), 'requestOfficial');
      if (typeof pending === 'string') return pending;
      const approved = okOf(await admin.decide(id, 'approve', undefined, { expectedVersion: pending.view.version }), 'decide(approve)');
      if (typeof approved === 'string') return approved;
      const before = await user.get(id);
      if (before === null || before.denied || before.view.approval !== 'approved') return 'the owner reads the approved view';
      const updated = okOf(await user.update(id, { name: before.view.name }, { expectedVersion: before.view.version }), 'unchanged update');
      if (typeof updated === 'string') return updated;
      if (!sameJson(updated.view, before.view) || !sameJson(await user.get(id), before)) return 'the update and get both return the unchanged approved view';
      if ((await admin.listApprovalRequests({ userId: who.admin, menuId })).some(row => row.viewId === id)) return 'an unchanged edit creates no approval request';
      return null;
    },
  });

  // The per-action outcome vocabulary (Result): conflict on a stale version with nothing written, invalid where
  // visibility is not an input, forbidden for another actor's key and for decisions without the approval right.
  checks.push({
    id: 'port · savedViews: outcome values per action — stale versions conflict, official visibility is not an input, other keys and rights are refused',
    uses: ['save', 'update', 'setVisibility', 'setDefault', 'getDefaultId', 'list', 'requestOfficial', 'decide', 'revoke', 'get'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, menuId } = sample;
      const who = await actors(user, sample.admin);
      if (typeof who === 'string') return who;
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const id = saved.view.id;
      const version = saved.view.version;
      const stale = await user.update(id, { name: '늦은 수정' }, { expectedVersion: version + 1 });
      if (stale.ok || stale.reason !== 'conflict') return `a stale expectedVersion answers conflict and writes nothing, got ${JSON.stringify(stale)}`;
      const reread = await user.get(id);
      if (reread === null || reread.denied === true || reread.view.version !== version || reread.view.name !== saved.view.name) return 'the failed update changed nothing';
      const official = await user.setVisibility(id, { kind: 'official' }, { expectedVersion: version });
      if (official.ok || official.reason !== 'invalid' || official.detail !== 'use requestOfficial') return `official visibility is not an input — invalid 'use requestOfficial', got ${JSON.stringify(official)}`;
      const foreignKey = { userId: who.admin, menuId };
      const foreignSet = await user.setDefault(foreignKey, id);
      if (foreignSet.ok || foreignSet.reason !== 'forbidden') return `another actor's key is refused before anything is written, got ${JSON.stringify(foreignSet)}`;
      if ((await user.getDefaultId(foreignKey)) !== null) return "getDefaultId on another actor's key answers null";
      if ((await user.list(foreignKey)).length !== 0) return "list on another actor's key answers an empty array";
      const requested = okOf(await user.requestOfficial(id, { expectedVersion: version }), 'requestOfficial');
      if (typeof requested === 'string') return requested;
      for (const [what, r] of [
        ['decide without the approval right', await user.decide(id, 'approve', undefined, { expectedVersion: requested.view.version })],
        ['revoke without the approval right', await user.revoke(id, { expectedVersion: requested.view.version })],
      ] as const) {
        const bad = want(r, 'forbidden', what);
        if (bad) return bad;
      }
      return null;
    },
  });
  checks.push({
    id: 'port · savedViews: My Menus lists owned views and current shares (#2764)',
    uses: ['listMyMenus', 'save', 'createGroup', 'setVisibility', 'updateGroup', 'requestOfficial', 'decide'],
    mode: 'sequential', nonEnvelope: true,
    run: async () => {
      const { user, admin } = sample;
      if (!user.listMyMenus || !admin.listMyMenus) return { skipped: 'listMyMenus is optional' };
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const [shared, privateView, official, unmarked] = [
        okOf(await user.save({ ...draft(), myMenu: true }), 'save group view'),
        okOf(await user.save({ ...draft(), myMenu: true }), 'save private view'),
        okOf(await user.save({ ...draft(), myMenu: true }), 'save official candidate'),
        okOf(await user.save(draft()), 'save unmarked view'),
      ];
      if (typeof shared === 'string') return shared;
      if (typeof privateView === 'string') return privateView;
      if (typeof official === 'string') return official;
      if (typeof unmarked === 'string') return unmarked;
      const group = okOf(await user.createGroup({ name: 'My Menus audience', memberIds: [who.admin] }), 'create group');
      if (typeof group === 'string') return group;
      const applied = okOf(await user.setVisibility(shared.view.id, { kind: 'groups', groupIds: [group.group.id] }, { expectedVersion: shared.view.version }), 'share');
      if (typeof applied === 'string') return applied;
      const requested = okOf(await user.requestOfficial(official.view.id, { expectedVersion: official.view.version }), 'request official');
      if (typeof requested === 'string') return requested;
      const published = okOf(await admin.decide(official.view.id, 'approve', undefined, { expectedVersion: requested.view.version }), 'approve');
      if (typeof published === 'string') return published;
      const owned = await user.listMyMenus(who.user);
      if (!owned.some(({ view }) => view.id === privateView.view.id) || owned.some(({ view }) => view.id === unmarked.view.id)) return 'expected the marked owned view and no unmarked view';
      const visible = (await admin.listMyMenus(who.admin)).map(({ view }) => view.id);
      if (!visible.includes(shared.view.id) || visible.includes(privateView.view.id) || visible.includes(official.view.id)) return 'expected the current group share and neither private nor official-only views';
      const removed = okOf(await user.updateGroup(group.group.id, { removeMembers: [who.admin] }), 'remove member');
      if (typeof removed === 'string') return removed;
      return (await admin.listMyMenus(who.admin)).some(({ view }) => view.id === shared.view.id) ? 'the removed member still sees the shared view' : null;
    },
  });
  checks.push({
    id: 'port · savedViews: rejecting an official request requires a reason (#2765)',
    uses: ['save', 'requestOfficial', 'decide', 'get'],
    mode: 'sequential', nonEnvelope: true,
    run: async () => {
      const { user, admin } = sample;
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const { id, version } = saved.view;
      const pending = okOf(await user.requestOfficial(id, { expectedVersion: version }), 'requestOfficial');
      if (typeof pending === 'string') return pending;
      const before = structuredClone(pending.view);
      const refusal = want(await admin.decide(id, 'reject', '  ', { expectedVersion: before.version }), 'invalid', 'reject with a blank reason');
      if (refusal) return refusal;
      const after = await user.get(id);
      return after && !after.denied && after.view.approval === 'pending' && sameJson(after.view, before)
        ? null : 'rejecting with a blank reason must leave the pending request unchanged';
    },
  });
  checks.push({
    id: 'port · savedViews: a pending official request can be withdrawn only by its owner (#2765)',
    uses: ['save', 'requestOfficial', 'withdraw'],
    mode: 'sequential', nonEnvelope: true,
    run: async () => {
      const { user, admin } = sample;
      if (!user.withdraw || !admin.withdraw) return { skipped: 'withdraw is optional' };
      const saved = okOf(await user.save(draft()), 'save');
      if (typeof saved === 'string') return saved;
      const { id, version, visibility } = saved.view;
      const pending = okOf(await user.requestOfficial(id, { expectedVersion: version }), 'requestOfficial');
      if (typeof pending === 'string') return pending;
      if (pending.capabilities.canWithdraw !== true) return 'the pending request must grant withdrawal to its owner';
      const opts = { expectedVersion: pending.view.version };
      const forbidden = want(await admin.withdraw(id, opts), 'forbidden', 'withdraw by approver');
      if (forbidden) return forbidden;
      const withdrawn = okOf(await user.withdraw(id, opts), 'withdraw');
      if (typeof withdrawn === 'string') return withdrawn;
      return withdrawn.view.approval === 'none' && sameJson(withdrawn.view.visibility, visibility) && withdrawn.capabilities.canWithdraw === false
        ? null : 'withdraw must clear the request and preserve visibility';
    },
  });
  checks.push({
    id: 'port · savedViews: save with an idempotencyKey replays the current view, refuses a changed draft, and never recreates after delete (#4803)',
    uses: ['save', 'update', 'remove', 'list'],
    mode: 'sequential',
    nonEnvelope: true,
    run: async () => {
      const { user, admin, menuId } = sample;
      const who = await actors(user, admin);
      if (typeof who === 'string') return who;
      const idempotencyKey = randomUuidV4();
      const base = draft();
      const [firstRes, replayRes] = await Promise.all([
        user.save(base, { idempotencyKey }),
        user.save(base, { idempotencyKey }),
      ]);
      const first = okOf(firstRes, 'save with idempotencyKey');
      if (typeof first === 'string') return first;
      const replay = okOf(replayRes, 'save replay with same key and draft');
      if (typeof replay === 'string') return replay;
      if (replay.view.id !== first.view.id || replay.view.version !== first.view.version)
        return 'save replay must return the same view id and version';
      const listKey = { userId: who.user, menuId };
      const afterReplay = await user.list(listKey);
      if (afterReplay.filter(item => !item.denied && item.view.name === base.name).length !== 1)
        return 'save replay must not create a second view';
      const reused = want(
        await user.save({ ...base, name: `${base.name} 다른 초안` }, { idempotencyKey }),
        'invalid',
        'save with reused key and another draft',
        'idempotency-key-reused',
      );
      if (reused) return reused;
      const updated = okOf(
        await user.update(first.view.id, { name: `${base.name} 수정` }, { expectedVersion: first.view.version }),
        'update saved view',
      );
      if (typeof updated === 'string') return updated;
      const afterUpdate = okOf(await user.save(base, { idempotencyKey }), 'save replay after update');
      if (typeof afterUpdate === 'string') return afterUpdate;
      if (afterUpdate.view.id !== first.view.id || afterUpdate.view.version !== updated.view.version || afterUpdate.view.name !== updated.view.name)
        return 'save replay after update must return the current view version and name';
      const removed = okOf(await user.remove(first.view.id), 'remove saved view');
      if (typeof removed === 'string') return removed;
      const afterDelete = want(await user.save(base, { idempotencyKey }), 'invalid', 'save replay after delete', 'not-found');
      if (afterDelete) return afterDelete;
      const afterDeleteList = await user.list(listKey);
      if (afterDeleteList.some(item => idOf(item) === first.view.id || (!item.denied && item.view.name === base.name)))
        return 'save replay after delete must not create a new view';
      return null;
    },
  });
  return checks;
}
