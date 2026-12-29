import { describe, expect, it } from 'vitest';
import type { ViewVisibility } from '@ap/contracts';
import { createFakeSavedViewStore, testSavedView, testViewCapabilities } from '../fake-store';

const markedView = (visibility: ViewVisibility) => testSavedView({
  id: 'marked', ownerId: 'u2', kind: 'menu-view', myMenu: true, visibility,
  menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null,
});
const groupShare: ViewVisibility = { kind: 'groups', groupIds: ['g1'] };

it.each<[string, ViewVisibility]>([
  ['named recipient', { kind: 'people', userIds: ['u1'] }],
  ['group member', groupShare],
])('denies a My Menus flag patch from a %s with read-only access', async (_actor, visibility) => {
  const view = markedView(visibility);
  const store = createFakeSavedViewStore([view]);
  await store.forActor({ userId: 'u2' }).createGroup({ name: 'Readers', memberIds: ['u1'] });
  expect(await store.listMyMenus?.('u1')).toMatchObject([{ view, capabilities: { canView: true, canEdit: false } }]);
  expect(await store.update(view.id, { myMenu: false }, { expectedVersion: view.version })).toEqual({ ok: false, reason: 'forbidden' });
  expect(await store.get(view.id)).toMatchObject({ view: { myMenu: true, version: view.version } });
});

it('checks the group manager’s view capability before allowing a My Menus flag patch', async () => {
  const view = markedView(groupShare);
  const store = createFakeSavedViewStore([view]);
  store.groups = [{
    group: { id: 'g1', kind: 'custom', name: 'Managed group', memberCount: 0, managerIds: ['u1'] },
    members: [], capabilities: { canView: true, canEditMembers: true, canRename: true, canDelete: true },
  }];
  const clear = () => store.update(view.id, { myMenu: false }, { expectedVersion: view.version });
  expect(await store.listMyMenus?.('u1')).toMatchObject([{ view, capabilities: { canView: true, canEdit: true } }]);

  store.caps.set(view.id, { ...testViewCapabilities, canView: false });
  expect(await store.listMyMenus?.('u1')).toEqual([]);
  expect(await clear()).toEqual({ ok: false, reason: 'forbidden' });

  store.caps.delete(view.id);
  expect(await clear()).toMatchObject({ ok: true });
  expect(await store.listMyMenus?.('u1')).toEqual([]);
});

it('withdraws a pending request at the expected version', async () => {
  const view = testSavedView({ id: 'first', approval: 'pending' });
  const store = createFakeSavedViewStore([view]);
  expect(await store.withdraw?.(view.id, { expectedVersion: 0 })).toMatchObject({ ok: false, reason: 'conflict' });
  expect(await store.withdraw?.(view.id, { expectedVersion: 1 })).toMatchObject({
    ok: true, value: { view: { approval: 'none', version: 2 }, capabilities: { canWithdraw: false } },
  });
});

it('withdraws a pending edit back to the approved content', async () => {
  const view = testSavedView({ id: 'official', approval: 'approved', visibility: { kind: 'official' } });
  const store = createFakeSavedViewStore([view]);
  const proposal = await store.update(view.id, { name: 'proposal' }, { expectedVersion: view.version });
  expect(proposal).toMatchObject({ ok: true, value: { view: { approval: 'pending', name: 'proposal' } } });
  expect(await store.withdraw?.(view.id, { expectedVersion: 2 })).toMatchObject({
    ok: true, value: { view: { approval: 'approved', name: view.name, version: 3 } },
  });
});

const officialMenu = () => testSavedView({
  id: 'official-menu', kind: 'menu-view', approval: 'approved', visibility: { kind: 'official' },
  menuId: 'home', menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null,
});

it.each<[string, ViewVisibility, ViewVisibility]>([
  ['people', { kind: 'people', userIds: ['u1', 'u3'] }, { kind: 'people', userIds: ['u1'] }],
  ['groups', { kind: 'groups', groupIds: ['g2', 'g1'] }, groupShare],
])('projects %s visibility for a plain reader across saved-view reads', async (_kind, visibility, projected) => {
  const view = markedView(visibility);
  const store = createFakeSavedViewStore([view]);
  const reader = store.forActor({ userId: 'u1' });
  const owner = store.forActor({ userId: view.ownerId });
  await owner.createGroup({ name: 'Readers', memberIds: ['u1'] });
  await owner.createGroup({ name: 'Other readers', memberIds: ['u3'] });

  const entry = { view: { ...view, visibility: projected } };
  expect(await reader.get(view.id)).toMatchObject(entry);
  expect(await reader.list({ userId: 'u1', menuId: 'home' })).toMatchObject([entry]);
  expect(await reader.listMyMenus?.('u1')).toMatchObject([entry]);
  expect(await owner.get(view.id)).toMatchObject({ view });
});

it.each(['private', 'official'] as const)('rejects a blank name without changing the %s view', async kind => {
  const view = {
    ...officialMenu(),
    ...(kind === 'private' ? { visibility: { kind }, approval: 'none' } as const : {}),
    panelsUnreadable: true as const,
  };
  const owner = createFakeSavedViewStore([view]).forActor({ userId: view.ownerId });
  const opts = { expectedVersion: view.version };

  expect(await owner.update(view.id, { name: '  ' }, opts)).toMatchObject({ ok: false, reason: 'invalid' });
  expect(await owner.get(view.id)).toMatchObject({ view });
  expect(await owner.update(view.id, { name: 'Renamed' }, opts)).toMatchObject({
    ok: true, value: { view: { name: 'Renamed', panels: null, panelsUnreadable: true } },
  });
});

it('keeps an official view approved when the owner tries a My Menus-only update', async () => {
  const view = officialMenu();
  const store = createFakeSavedViewStore([view]);
  expect(await store.update(view.id, { myMenu: true }, { expectedVersion: view.version })).toEqual({ ok: false, reason: 'forbidden' });
  expect(await store.get(view.id)).toMatchObject({ view, capabilities: { canWithdraw: false } });
});

it('requires a change to proposal content before creating an official edit', async () => {
  const view = officialMenu();
  const store = createFakeSavedViewStore([view]);
  expect(await store.update(view.id, { name: view.name, context: {} }, { expectedVersion: view.version }))
    .toMatchObject({ ok: true, value: { view: { approval: 'approved' }, capabilities: { canWithdraw: false } } });
});

it('creates an official edit with a constructor field in chart options', async () => {
  const view = officialMenu();
  const store = createFakeSavedViewStore([view]);
  const chartOptions = { constructor: null };
  await expect(store.update(view.id, { chartOptions }, { expectedVersion: view.version }))
    .resolves.toMatchObject({ ok: true, value: { view: { approval: 'pending', chartOptions }, capabilities: { canWithdraw: true } } });
});

it('keeps the approved version when a name patch differs only in surrounding whitespace', async () => {
  const view = officialMenu();
  const store = createFakeSavedViewStore([view]);
  const opts = { expectedVersion: view.version };
  expect(await store.update(view.id, { name: `  ${view.name}  ` }, opts))
    .toMatchObject({ ok: true, value: { view, capabilities: { canWithdraw: false } } });
  expect(await store.get(view.id)).toMatchObject({ view });
});

it.each(['withdraw', 'revoke'] as const)('keeps My Menus when applying %s to a pending edit', async op => {
  const view = { ...officialMenu(), savedScopeId: 'original-scope' };
  const store = createFakeSavedViewStore([view]);
  expect(await store.update(view.id, { name: 'proposal', savedScopeId: null, tables: {} }, { expectedVersion: view.version }))
    .toMatchObject({ ok: true, value: { view: { approval: 'pending' } } });
  expect(await store.update(view.id, { myMenu: true }, { expectedVersion: view.version + 1 }))
    .toMatchObject({ ok: true, value: { view: { myMenu: true } } });
  const result = await store[op]?.(view.id, { expectedVersion: view.version + 2 });
  expect(result).toMatchObject({
    ok: true, value: { view: { name: view.name, savedScopeId: 'original-scope', myMenu: true } },
  });
  expect(result).not.toHaveProperty('value.view.tables');
});

it('refuses withdrawal of a reachable non-owned custom group and a missing view', async () => {
  const view = testSavedView({
    id: 'custom', kind: 'custom-group', ownerId: 'u2', visibility: groupShare,
    target: { fixed: ['e1'] }, savedScopeId: 'scope',
  });
  const store = createFakeSavedViewStore([view]);
  await store.createGroup({ name: 'Readers', memberIds: ['u1'] });
  expect(await store.get(view.id)).toMatchObject({ view, capabilities: { canView: true } });
  for (const id of [view.id, 'missing']) {
    expect(await store.withdraw?.(id, { expectedVersion: view.version })).toEqual({ ok: false, reason: 'forbidden' });
  }
});

it('refuses a menu-only field on a condition set update like mock and server (#3259)', async () => {
  const view = testSavedView({ id: 'set' });
  const owner = createFakeSavedViewStore([view]).forActor({ userId: view.ownerId });
  const patch = { menuSchemaVersion: 2 } as unknown as Parameters<typeof owner.update>[1];
  expect(await owner.update(view.id, patch, { expectedVersion: view.version })).toMatchObject({ ok: false, reason: 'invalid' });
  expect(await owner.get(view.id)).toMatchObject({ view });
});

it.each([undefined, '', ' \t '])('refuses a blank reject reason (%j)', async (note) => {
  const view = testSavedView({ id: 'pending', approval: 'pending' });
  const store = createFakeSavedViewStore([view]);
  expect(await store.decide(view.id, 'reject', note, { expectedVersion: view.version })).toMatchObject({ ok: false, reason: 'invalid', detail: 'note' });
  expect(await store.get(view.id)).toMatchObject({ view });
});

it('trims the name on save like the server does', async () => {
  const store = createFakeSavedViewStore([]);
  const saved = await store.save(testSavedView({ id: 'draft', name: '  주간 가동률  ' }));
  expect(saved).toMatchObject({ ok: true, value: { view: { name: '주간 가동률' } } });
});

describe('save idempotencyKey and lost reply (#4803)', () => {
  const keyA = '4b228058-628e-496c-9494-b4de99045780';
  const baseDraft = { schemaVersion: 1 as const, kind: 'condition-set' as const, name: '  저장 테스트  ', context: { from: '2026-01-01', to: '2026-01-02' } };
  const reorderedDraft = { context: { to: '2026-01-02', from: '2026-01-01' }, name: '저장 테스트', kind: 'condition-set' as const, schemaVersion: 1 as const };

  it('replays a committed save whose answer was lost, ignores key order/spaces/UUID case, and keeps keyless saves distinct', async () => {
    const store = createFakeSavedViewStore([]);
    const keyless1 = await store.save(baseDraft);
    const keyless2 = await store.save(baseDraft);
    expect(keyless1.ok && keyless2.ok && keyless1.value.view.id !== keyless2.value.view.id).toBe(true);

    store.loseSave = true;
    expect(await store.save(baseDraft, { idempotencyKey: keyA })).toEqual({ ok: false, reason: 'unavailable' });
    expect(store.rows.size).toBe(3);

    store.loseSave = false;
    const replayed = await store.save(reorderedDraft, { idempotencyKey: keyA.toUpperCase() });
    expect(replayed).toMatchObject({ ok: true, value: { view: { name: '저장 테스트', version: 1 } } });
    expect(store.rows.size).toBe(3);
    expect(await store.save(baseDraft, { idempotencyKey: 'not-a-uuid' })).toEqual({ ok: false, reason: 'invalid', detail: 'invalid-idempotency-key' });
  });

  it('returns current state after update, not-found after delete or lost access, refuses key reuse, isolates actors, and deduplicates overlapping saves', async () => {
    const root = createFakeSavedViewStore([]);
    const u1 = root.forActor({ userId: 'u1' });
    const u2 = root.forActor({ userId: 'u2' });

    u1.failSave = true;
    expect(await u1.save(baseDraft, { idempotencyKey: keyA })).toEqual({ ok: false, reason: 'unavailable' });
    u1.failSave = false;

    let release!: () => void;
    u1.saveHold = new Promise<void>(resolve => { release = resolve; });
    const pending = Promise.all([
      u1.save(baseDraft, { idempotencyKey: keyA }),
      u1.save(reorderedDraft, { idempotencyKey: keyA }),
    ]);
    release();
    const [r1, r2] = await pending;
    u1.saveHold = null;
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) throw new Error('expected ok');
    expect(r2.value.view.id).toBe(r1.value.view.id);
    expect(root.rows.size).toBe(1);

    expect(await u1.save({ ...baseDraft, name: '다른 초안' }, { idempotencyKey: keyA })).toEqual({ ok: false, reason: 'invalid', detail: 'idempotency-key-reused' });

    const otherActor = await u2.save(baseDraft, { idempotencyKey: keyA });
    expect(otherActor.ok && otherActor.value.view.id !== r1.value.view.id && otherActor.value.view.ownerId === 'u2').toBe(true);

    const updated = await u1.update(r1.value.view.id, { name: '수정됨' }, { expectedVersion: 1 });
    expect(updated.ok).toBe(true);
    expect(await u1.save(baseDraft, { idempotencyKey: keyA })).toMatchObject({ ok: true, value: { view: { id: r1.value.view.id, name: '수정됨', version: 2 } } });

    u1.denied.add(r1.value.view.id);
    expect(await u1.save(baseDraft, { idempotencyKey: keyA })).toEqual({ ok: false, reason: 'invalid', detail: 'not-found' });
    u1.denied.delete(r1.value.view.id);

    await u1.remove(r1.value.view.id);
    expect(await u1.save(baseDraft, { idempotencyKey: keyA })).toEqual({ ok: false, reason: 'invalid', detail: 'not-found' });
    expect(root.rows.has(r1.value.view.id)).toBe(false);
  });
});
