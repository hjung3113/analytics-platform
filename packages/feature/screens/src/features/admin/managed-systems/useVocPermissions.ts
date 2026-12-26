import type { PermissionGrantAdminItem } from '@ap/feature-shared';
import { managedSystemListSchema } from '@ap/feature-shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { apiRequest } from '../../../lib/api/client';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { adminListDenied, canReadAdminLists, useWorkspaceAdmin, writeAdminList } from '../../../lib/api/admin-read-denial';
import { VOC_CREATE_TARGETS_QUERY_KEY } from '../../../lib/api/voc-create-targets';
import type { ManagedSystemDto } from '../../../lib/api/registry-reads';
import { type UpdateManagedSystemBody, updateManagedSystem } from '../../../lib/api/registry-writes';
import { ApiError } from '../../../lib/api/types';
import { useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { MANAGED_SYSTEM_COPY } from '../../../lib/copy/managed-systems';
import { envelopeMessage } from '../lib/envelopeMessage';
import { useDirectPermissionGrant } from '../permissions/useDirectPermissionGrant';
import { permissionGrantsListKey, permissionGrantsListQuery, useRevokePermission } from '../permissions/useRevokePermission';
import { permissionCheckRootKey } from '../../../lib/cross-system/usePermissionCheckBridge';

export type VocMode = 'open' | 'restricted';
export type VocSetting = { mode: VocMode; people: string[] };
const systemsKey = ['managed-systems', 'voc-permissions'] as const;
export const sameVocSetting = (a: VocSetting, b: VocSetting) => a.mode === b.mode && a.people.length === b.people.length && a.people.every(id => b.people.includes(id));
export const vocSettingLabel = (setting: VocSetting) => setting.mode === 'open' ? '모두' : `지정 ${setting.people.length}명`;

async function fetchSystems(signal: AbortSignal): Promise<ManagedSystemDto[]> {
  const items: ManagedSystemDto[] = [];
  for (;;) {
    const response = await apiRequest('GET', '/managed-systems?' + new URLSearchParams({ include_archived: 'true', limit: '500', offset: String(items.length) }), managedSystemListSchema, { signal });
    const page = response.data as unknown as { items: ManagedSystemDto[]; total: number };
    if (page.items.length === 0 && items.length < page.total) throw new Error('시스템 목록이 불완전합니다. 다시 불러오세요.');
    items.push(...page.items);
    if (items.length >= page.total) return items;
  }
}

type DraftDelta = { mode: VocMode; added: string[]; removed: string[] };

const applyPeopleDelta = (basePeople: string[], added: string[], removed: string[]): string[] => [
  ...basePeople.filter(p => !removed.includes(p)),
  ...added.filter(p => !basePeople.includes(p)),
];

const activeScopedGrants = (items: PermissionGrantAdminItem[], id: string) =>
  items.filter(
    g =>
      g.capability === 'voc.create' &&
      g.managed_system_id === id &&
      (g.expires_at === null || Date.parse(g.expires_at) > Date.now()),
  );

export function useVocPermissions() {
  const client = useQueryClient();
  const systems = useQuery({ queryKey: systemsKey, queryFn: ({ signal }) => fetchSystems(signal), retry: false });
  const grants = useQuery(permissionGrantsListQuery(client));
  const admin = useWorkspaceAdmin();
  const denied = adminListDenied(admin, grants.error);
  const actors = useWorkspaceActors({ retry: false });
  const [draftDeltas, setDraftDeltas] = useState<Record<string, DraftDelta>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [undo, setUndo] = useState<Record<string, VocMode> | null>(null);
  const running = useRef(false);
  // The mode and updated_at each draft started from; a save writes the mode only when the admin changed it and checks updated_at against the start value. People need no baseline: the draft holds only the admin's own adds and removes (#4821).
  const baselines = useRef(new Map<string, { mode: VocMode; updatedAt: string | undefined }>());
  // The mode the last bulk wrote per system; undo applies only while the server still holds it.
  const applied = useRef<Record<string, VocMode>>({});
  // A failed request reuses its key until a refetch (or its own success) confirms the intent, the intent is dropped from the draft, or the screen is left.
  const intents = useRef(new Map<string, string>());
  const keyFor = (intent: string) => {
    let key = intents.current.get(intent);
    if (!key) { key = mintIdempotencyKey(); intents.current.set(intent, key); }
    return key;
  };
  const cacheGrant = (item: PermissionGrantAdminItem) => writeAdminList<PermissionGrantAdminItem[]>(client, permissionGrantsListKey, current => [...(current ?? []).filter(g => g.id !== item.id), item]);
  const add = useDirectPermissionGrant(cacheGrant);
  const remove = useRevokePermission(id => writeAdminList<PermissionGrantAdminItem[]>(client, permissionGrantsListKey, current => (current ?? []).filter(g => g.id !== id)));
  const activeGrants = (admin.allowed ? (grants.data ?? []) : []).filter(g => g.capability === 'voc.create' && (g.expires_at === null || Date.parse(g.expires_at) > Date.now()));
  const scopedGrants = (id: string) => activeGrants.filter(g => g.managed_system_id === id);
  const saved = (id: string, platform = false): VocSetting => ({
    mode: platform ? 'open' : systems.data?.find(s => s.id === id)?.voc_create_mode ?? 'open',
    people: [...new Set(scopedGrants(id).map(g => g.actor_id))],
  });
  const drafts: Record<string, VocSetting> = Object.fromEntries(
    Object.entries(draftDeltas).map(([id, delta]) => [
      id,
      { mode: delta.mode, people: applyPeopleDelta(saved(id).people, delta.added, delta.removed) },
    ]),
  );
  const known = (id: string) => systems.data?.some(system => system.id === id) === true;
  const ready = admin.allowed && systems.isSuccess && grants.isSuccess;
  const clearDraft = (id: string) => {
    baselines.current.delete(id);
    for (const intent of [...intents.current.keys()]) {
      if (
        intent.startsWith(`add:${id}:`) ||
        intent.startsWith(`remove:${id}:`) ||
        intent.startsWith(`mode:${id}:`)
      ) {
        intents.current.delete(intent);
      }
    }
    setDraftDeltas(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
    setErrors(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
  };
  // One rule for finishing a person change: once a success answer or a successful grants re-read shows it
  // (added person present, removed person absent with no matching grant left), drop it from the draft delta and its request key.
  const settlePeopleFromGrants = (
    id: string,
    currentGrants: PermissionGrantAdminItem[],
    delta: DraftDelta,
  ): { nextDelta: DraftDelta; toAdd: string[]; toRemove: PermissionGrantAdminItem[] } => {
    const toAdd = delta.added.filter(actorId => !currentGrants.some(g => g.actor_id === actorId));
    const remainingRemoved = delta.removed.filter(actorId => currentGrants.some(g => g.actor_id === actorId));
    const toRemove = currentGrants.filter(g => remainingRemoved.includes(g.actor_id));
    for (const intent of [...intents.current.keys()]) {
      if (intent.startsWith(`add:${id}:`) && !toAdd.includes(intent.slice(`add:${id}:`.length))) {
        intents.current.delete(intent);
      }
      if (intent.startsWith(`remove:${id}:`) && !toRemove.some(g => `remove:${id}:${g.id}` === intent)) {
        intents.current.delete(intent);
      }
    }
    const nextDelta: DraftDelta = { ...delta, added: toAdd, removed: remainingRemoved };
    if (toAdd.length !== delta.added.length || remainingRemoved.length !== delta.removed.length) {
      setDraftDeltas(current => {
        const entry = current[id];
        if (!entry) return current;
        return {
          ...current,
          [id]: {
            ...entry,
            added: entry.added.filter(actorId => !currentGrants.some(g => g.actor_id === actorId)),
            removed: entry.removed.filter(actorId => currentGrants.some(g => g.actor_id === actorId)),
          },
        };
      });
    }
    return { nextDelta, toAdd, toRemove };
  };
  const change = (id: string, setting: VocSetting) => {
    if (running.current) return;
    const latestSaved = saved(id);
    if (!baselines.current.has(id)) {
      baselines.current.set(id, {
        mode: latestSaved.mode,
        updatedAt: systems.data?.find(s => s.id === id)?.updated_at,
      });
    }
    setDraftDeltas(current => {
      const prev = current[id] ?? { mode: latestSaved.mode, added: [], removed: [] };
      const currentPeople = applyPeopleDelta(latestSaved.people, prev.added, prev.removed);
      const addedSet = new Set(prev.added);
      const removedSet = new Set(prev.removed);
      for (const actorId of setting.people) {
        if (!currentPeople.includes(actorId)) {
          removedSet.delete(actorId);
          if (!latestSaved.people.includes(actorId)) addedSet.add(actorId);
        }
      }
      for (const actorId of currentPeople) {
        if (!setting.people.includes(actorId)) {
          addedSet.delete(actorId);
          if (latestSaved.people.includes(actorId)) removedSet.add(actorId);
        }
      }
      return { ...current, [id]: { mode: setting.mode, added: [...addedSet], removed: [...removedSet] } };
    });
  };
  const refresh = async () => {
    const [, freshSystems, freshGrants] = await Promise.all([admin.refetch(), systems.refetch(), grants.refetch()]);
    return { systems: freshSystems, grants: freshGrants };
  };
  async function patchMode(id: string, mode: VocMode, expectedUpdatedAt?: string) {
    const intent = `mode:${id}:${mode}:${expectedUpdatedAt ?? ''}`;
    const body: UpdateManagedSystemBody = {
      voc_create_mode: mode,
      ...(expectedUpdatedAt !== undefined ? { expected_updated_at: expectedUpdatedAt } : {}),
    };
    const result = await updateManagedSystem(id, body, { idempotencyKey: keyFor(intent) });
    intents.current.delete(intent);
    // The cache takes what the server answered; a different answer is a failure, never a saved state.
    client.setQueryData<ManagedSystemDto[]>(systemsKey, current => current?.map(s => s.id === id ? { ...s, ...result } : s));
    if (result.voc_create_mode !== mode) throw new Error(`서버가 다른 등록 모드(${result.voc_create_mode === 'open' ? '모두' : '지정한 사람만'})를 반환했습니다`);
    return result;
  }
  const invalidate = () => {
    void client.invalidateQueries({ queryKey: ['platform', 'systems-overview'] });
    void client.invalidateQueries({ queryKey: VOC_CREATE_TARGETS_QUERY_KEY });
    void client.invalidateQueries({ queryKey: permissionCheckRootKey });
    void client.invalidateQueries({ queryKey: systemsKey });
    void client.invalidateQueries({ queryKey: permissionGrantsListKey });
  };
  const editableIn = (list: ManagedSystemDto[] | undefined, id: string) => {
    const target = list?.find(s => s.id === id);
    return target !== undefined && target.external_key !== 'platform' && target.archived_at === null;
  };
  const editable = (id: string) => editableIn(systems.data, id);
  async function save(id: string, platform: boolean) {
    if (running.current || !ready || !canReadAdminLists(client) || platform || !editable(id)) return;
    const delta = draftDeltas[id];
    if (!delta) return;
    running.current = true; setBusy(true); setNotice('');
    const completed: string[] = [];
    let step = '시스템 상태 확인';
    let liveDelta = delta;
    try {
      const latestBefore = await systems.refetch();
      const serverBefore = latestBefore.data?.find(s => s.id === id);
      if (latestBefore.isError || !serverBefore) throw latestBefore.error ?? new Error('시스템의 현재 등록 모드를 확인하지 못했습니다');
      if (serverBefore.archived_at !== null) {
        throw new ApiError(409, { code: 'conflict.record_archived', message: 'managed_system is archived' });
      }
      step = '저장된 사람 확인';
      // Refresh before applying the admin's own people delta. A retry never repeats a confirmed add/revoke.
      const fresh = await grants.refetch();
      if (fresh.isError || !fresh.data || !canReadAdminLists(client)) throw fresh.error ?? new Error('저장된 사람을 확인하지 못했습니다');
      let current = activeScopedGrants(fresh.data, id);
      const settled = settlePeopleFromGrants(id, current, liveDelta);
      liveDelta = settled.nextDelta;
      const { toAdd, toRemove } = settled;
      for (const actorId of toAdd) {
        step = '사람 추가';
        const intent = `add:${id}:${actorId}`;
        const created = await add.mutateAsync({ body: { actor_id: actorId, capability: 'voc.create', managed_system_id: id, reason: '시스템 VOC 등록 권한 설정' }, idempotencyKey: keyFor(intent) });
        completed.push('사람 추가 1건');
        current = [...current.filter(g => g.id !== created.id), created];
        liveDelta = settlePeopleFromGrants(id, current, liveDelta).nextDelta;
      }
      for (const grant of toRemove) {
        step = '사람 제거';
        const intent = `remove:${id}:${grant.id}`;
        await remove.mutateAsync({ kind: 'grants', id: grant.id, reason: '시스템 VOC 등록 권한 설정에서 제거', idempotencyKey: keyFor(intent) });
        completed.push('사람 제거 1건');
        current = current.filter(g => g.id !== grant.id);
        liveDelta = settlePeopleFromGrants(id, current, liveDelta).nextDelta;
      }
      step = '등록 모드 저장';
      // Compare with the latest server mode, never the cached one; write it only when the admin changed it from where the draft started.
      const latest = toAdd.length > 0 || toRemove.length > 0 ? await systems.refetch() : latestBefore;
      const server = latest.data?.find(s => s.id === id);
      if (latest.isError || !server) throw latest.error ?? new Error('시스템의 현재 등록 모드를 확인하지 못했습니다');
      if (server.archived_at !== null) {
        throw new ApiError(409, { code: 'conflict.record_archived', message: 'managed_system is archived' });
      }
      const baseline = baselines.current.get(id);
      const changedByAdmin = delta.mode !== (baseline?.mode ?? delta.mode);
      let kept = false;
      if (server.voc_create_mode !== delta.mode) {
        if (changedByAdmin) {
          await patchMode(id, delta.mode, baseline?.updatedAt);
          completed.push('등록 모드 저장');
        }
        else kept = true;
      }
      clearDraft(id);
      setUndo(current => current?.[id] !== undefined ? null : current);
      setNotice(kept ? `사람 변경을 저장했습니다. 다른 관리자가 등록 모드를 바꿔 서버 값을 유지했습니다(${server.voc_create_mode === 'open' ? '모두' : '지정한 사람만'}).` : 'VOC 등록 권한을 저장했습니다.');
    } catch (error) {
      const isArchived = error instanceof ApiError && error.code === 'conflict.record_archived';
      const reason =
        error instanceof ApiError && error.code === 'conflict.stale_write'
          ? MANAGED_SYSTEM_COPY.staleWriteConflict
          : envelopeMessage(error);
      const retryGuidance = isArchived ? '' : ' 저장을 눌러 다시 시도하세요.';
      setErrors(current => ({ ...current, [id]: `${step} 실패: ${reason} 완료: ${completed.join(', ') || '없음'}. 일부 변경이 반영되었을 수 있습니다. 초안을 유지했습니다.${retryGuidance}` }));
      const { systems: freshSystems, grants: freshGrants } = await refresh();
      if (!freshGrants.isError && freshGrants.data && canReadAdminLists(client)) {
        liveDelta = settlePeopleFromGrants(id, activeScopedGrants(freshGrants.data, id), liveDelta).nextDelta;
      }
      if (error instanceof ApiError && error.code === 'conflict.stale_write') {
        for (const intent of [...intents.current.keys()]) {
          if (intent.startsWith(`mode:${id}:`)) intents.current.delete(intent);
        }
        const refreshed = !freshSystems.isError ? freshSystems.data?.find(s => s.id === id) : undefined;
        const currentBaseline = baselines.current.get(id);
        if (refreshed && currentBaseline) {
          baselines.current.set(id, {
            mode: refreshed.voc_create_mode ?? currentBaseline.mode,
            updatedAt: refreshed.updated_at,
          });
        }
      }
    } finally { invalidate(); running.current = false; setBusy(false); }
  }
  async function bulk(targets: { id: string; platform: boolean }[], mode: VocMode | null) {
    if (running.current || !ready || !canReadAdminLists(client)) return false;
    const previous: Record<string, VocMode> = {};
    const failed = new Map<string, string>();
    const changedElsewhere: string[] = [];
    const values = mode === null ? undo : Object.fromEntries(targets.filter(t => !t.platform && editable(t.id)).map(t => [t.id, mode]));
    if (!values) return false;
    running.current = true; setBusy(true); setNotice('');
    // Decide every system against the latest server modes, not the cached list.
    const latest = await systems.refetch();
    const list = latest.isError ? undefined : latest.data;
    const nameOf = (id: string) => list?.find(s => s.id === id)?.name ?? systems.data?.find(s => s.id === id)?.name ?? id;
    for (const [id, next] of Object.entries(values)) {
      if (list === undefined) { failed.set(id, `${nameOf(id)}: 시스템의 현재 등록 모드를 확인하지 못했습니다`); continue; }
      if (!editableIn(list, id)) { failed.set(id, `${nameOf(id)}: 수정할 수 없는 시스템`); continue; }
      const before = list.find(s => s.id === id)?.voc_create_mode ?? 'open';
      // Undo only restores a system the server still holds as this bulk left it.
      if (mode === null && before !== applied.current[id]) { changedElsewhere.push(nameOf(id)); continue; }
      if (before === next) continue;
      try { await patchMode(id, next); previous[id] = before; if (mode !== null) applied.current[id] = next; }
      catch (error) { failed.set(id, `${nameOf(id)}: ${envelopeMessage(error)}`); }
    }
    // Keep failed undo entries retryable; a new bulk operation replaces the previous snapshot.
    if (mode !== null) applied.current = { ...Object.fromEntries(Object.keys(previous).map(id => [id, mode])) };
    setUndo(mode === null ? Object.fromEntries(Object.entries(values).filter(([id]) => failed.has(id))) : previous);
    const elsewhere = changedElsewhere.length > 0 ? ` 다른 관리자가 먼저 바꿔 되돌리지 않음: ${changedElsewhere.join(', ')}.` : '';
    setNotice(failed.size > 0 ? `일괄 변경 실패 · ${[...failed.values()].join(' / ')}. 완료 ${Object.keys(previous).length}개. 완료된 변경은 되돌릴 수 있습니다.${elsewhere}` : mode === null ? `일괄 변경을 되돌렸습니다.${elsewhere}` : `${Object.keys(previous).length}개 시스템의 등록 모드를 저장했습니다.`);
    if (failed.size > 0) await refresh();
    invalidate(); running.current = false; setBusy(false);
    return failed.size === 0;
  }
  return { systems, grants, denied, actors, ready, known, saved, scopedGrants, activeGrants, drafts, change, clearDraft, errors, busy, notice, undo, save, bulk, refresh };
}
