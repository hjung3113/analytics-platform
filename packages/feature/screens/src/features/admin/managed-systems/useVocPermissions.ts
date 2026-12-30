import type { PermissionGrantAdminItem } from '@ap/feature-shared';
import { managedSystemListSchema } from '@ap/feature-shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../../../lib/api/client';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { adminDataBoundary, adminListDenied, canAcceptAdminWrite, canReadAdminLists, isAdminForbidden, useWorkspaceAdmin, writeAdminList } from '../../../lib/api/admin-read-denial';
import { VOC_CREATE_TARGETS_QUERY_KEY } from '../../../lib/api/voc-create-targets';
import type { ManagedSystemDto } from '../../../lib/api/registry-reads';
import { type UpdateManagedSystemBody, updateManagedSystem } from '../../../lib/api/registry-writes';
import { ApiError, isRateLimited, rateLimitWaitSeconds } from '../../../lib/api/types';
import { useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { MANAGED_SYSTEM_COPY } from '../../../lib/copy/managed-systems';
import { BATCH_WRITE_UNCONFIRMED_COPY } from '../../../lib/copy/admin-permissions';
import { useHostLang } from '../../../lib/host/host-seam';
import { isOlderUpdatedAt } from '../../../lib/updated-at';
import { envelopeMessage } from '../lib/envelopeMessage';
import { useDirectPermissionGrant } from '../permissions/useDirectPermissionGrant';
import { awaitingGrantListRead, type GrantListItem, permissionGrantsListKey, permissionGrantsListQuery, useRevokePermission } from '../permissions/useRevokePermission';
import { permissionCheckRootKey } from '../../../lib/cross-system/usePermissionCheckBridge';

export type VocMode = 'open' | 'restricted';
export type VocSetting = { mode: VocMode; people: string[] };
const systemsKey = ['managed-systems', 'voc-permissions'] as const;
export const sameVocSetting = (a: VocSetting, b: VocSetting) => a.mode === b.mode && a.people.length === b.people.length && a.people.every(id => b.people.includes(id));
export const vocSettingLabel = (setting: VocSetting) => setting.mode === 'open' ? '모두' : `지정 ${setting.people.length}명`;
export const vocModeLabel = (mode: VocMode | undefined) => mode === 'open' ? '모두' : '지정한 사람만';

export type VocBulkRequest = { id: string; mode: VocMode; expectedUpdatedAt: string | undefined; idempotencyKey: string; boundary: object };
const DENIED = 'VOC 등록 권한을 바꿀 수 없습니다. 관리자 권한을 확인하세요.';
const LOCKED = '수정할 수 없는 시스템입니다.';
const UNREAD = '시스템의 현재 등록 모드를 확인하지 못했습니다.';
const BUSY = '다른 변경을 저장하고 있습니다. 끝난 뒤 다시 시도하세요.';

/** The server answered, but with another mode than the one asked for: never a saved state. */
class OtherModeAnswered extends Error {
  constructor(answered: VocMode | undefined) { super(`서버가 다른 등록 모드(${vocModeLabel(answered)})를 반환했습니다.`); }
}
const failureMessage = (error: unknown) => error instanceof OtherModeAnswered ? error.message : envelopeMessage(error);
/** Both answers mean another admin changed or archived the system first, and that this write did not happen. */
const changedByOthers = (error: unknown) => error instanceof ApiError && error.status === 409 && (error.code === 'conflict.stale_write' || error.code === 'conflict.record_archived');
/** Only a non-timeout/non-rate-limit 4xx says a fresh write was not applied. */
const definitelyRefused = (error: unknown) =>
  error instanceof OtherModeAnswered
  || (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429);
/**
 * On an `after-unknown` re-ask with the same Idempotency-Key and expected_updated_at, only answers that prove
 * idempotency lookup missed (or deterministic validation rejection) prove the first write did not commit.
 * 401/403 can happen in auth or `beforeReplay` even when the first write already committed, so they stay unknown.
 */
const provedUnappliedOnConfirm = (error: unknown) =>
  error instanceof OtherModeAnswered
  || (error instanceof ApiError && (
    error.code === 'not_found.record'
    || error.code === 'validation.failed'
  ));

/** A system the server gives no mode for is open to everyone. */
const modeIn = (list: readonly ManagedSystemDto[] | undefined, id: string): VocMode => list?.find(s => s.id === id)?.voc_create_mode ?? 'open';
function editableIn(list: readonly ManagedSystemDto[] | null | undefined, id: string) {
  const target = list?.find(s => s.id === id);
  return target !== undefined && target.external_key !== 'platform' && target.archived_at === null;
}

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

const activeScopedGrants = (items: GrantListItem[], id: string) =>
  items.filter(
    g =>
      g.capability === 'voc.create' &&
      g.managed_system_id === id &&
      (g.expires_at === null || Date.parse(g.expires_at) > Date.now()),
  );

function confirmedPeopleRead(items: GrantListItem[], id: string, delta: DraftDelta): PermissionGrantAdminItem[] | undefined {
  const scoped = activeScopedGrants(items, id);
  return scoped.some(grant => grant.awaitingListRead &&
    (delta.added.includes(grant.actor_id) || delta.removed.includes(grant.actor_id)))
    ? undefined
    : scoped;
}

export function useVocPermissions() {
  const client = useQueryClient();
  const lang = useHostLang();
  const systems = useQuery({ queryKey: systemsKey, queryFn: ({ signal }) => fetchSystems(signal), retry: false });
  const grants = useQuery(permissionGrantsListQuery(client));
  const admin = useWorkspaceAdmin();
  const denied = adminListDenied(admin, grants.error);
  const actors = useWorkspaceActors({ retry: false });
  const [draftDeltas, setDraftDeltas] = useState<Record<string, DraftDelta>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  /** The last drawer save, shown where the admin saved. */
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  // The mode and returned updated_at a bulk change wrote per system; undo applies only while the server still holds that version and nobody saved the system on its own since.
  const [applied, setApplied] = useState<Readonly<Record<string, { mode: VocMode; updatedAt: string | undefined }>>>({});
  /** Systems skipped in the latest bulk run because another admin changed them first (409 conflict.stale_write or newer updated_at on fresh read). */
  const [staleWrites, setStaleWrites] = useState<readonly { id: string; name: string }[]>([]);
  const forget = (ids: readonly string[]) => setApplied(current => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.includes(id))));
  const running = useRef<'save' | 'bulk' | 'undo' | null>(null);
  // One fresh read of the modes per bulk run, shared by its rows.
  const runReads = useRef(new WeakMap<AbortSignal, Promise<ManagedSystemDto[] | null>>());
  // updated_at per system when the last confirmation about it opened.
  const askedVersions = useRef(new Map<string, string | undefined>());
  // Undo writes whose answer was lost: must be re-asked with the same key, never settled by seeing the old mode in the list.
  const unconfirmedUndos = useRef(new Set<string>());
  // The mode and updated_at each draft started from; a save writes the mode only when the admin changed it and checks updated_at against the start value. People need no baseline: the draft holds only the admin's own adds and removes (#4821).
  const baselines = useRef(new Map<string, { mode: VocMode; updatedAt: string | undefined }>());
  // A failed request reuses its key until a refetch (or its own success) confirms the intent, the intent is dropped from the draft, or the screen is left.
  const intents = useRef(new Map<string, string>());
  const keyFor = (intent: string) => {
    let key = intents.current.get(intent);
    if (!key) { key = mintIdempotencyKey(); intents.current.set(intent, key); }
    return key;
  };
  const cacheGrant = (item: PermissionGrantAdminItem) => writeAdminList<PermissionGrantAdminItem[]>(client, permissionGrantsListKey, current => [...(current ?? []).filter(g => g.id !== item.id), awaitingGrantListRead(item)]);
  const add = useDirectPermissionGrant(cacheGrant);
  const remove = useRevokePermission(id => writeAdminList<PermissionGrantAdminItem[]>(client, permissionGrantsListKey, current => (current ?? []).filter(g => g.id !== id)));
  const grantList = admin.allowed ? grants.data : undefined;
  const activeGrants = useMemo(() => (grantList ?? []).filter(g => g.capability === 'voc.create' && (g.expires_at === null || Date.parse(g.expires_at) > Date.now())), [grantList]);
  const scopedGrants = useCallback((id: string) => activeGrants.filter(g => g.managed_system_id === id), [activeGrants]);
  const systemList = systems.data;
  const saved = useCallback((id: string, platform = false): VocSetting => ({
    mode: platform ? 'open' : modeIn(systemList, id),
    people: [...new Set(scopedGrants(id).map(g => g.actor_id))],
  }), [systemList, scopedGrants]);
  const drafts: Record<string, VocSetting> = useMemo(() => Object.fromEntries(
    Object.entries(draftDeltas).map(([id, delta]) => [
      id,
      { mode: delta.mode, people: applyPeopleDelta(saved(id).people, delta.added, delta.removed) },
    ]),
  ), [draftDeltas, saved]);
  const known = useCallback((id: string) => systemList?.some(system => system.id === id) === true, [systemList]);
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
    setNotice(current => current?.id === id ? null : current);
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
  /** Merges a server DTO into the shared systems cache only if the send boundary still holds and the answer is not older than what is cached. */
  function mergeSystemIntoCache(id: string, result: ManagedSystemDto, boundary: object, signal?: AbortSignal) {
    if (signal?.aborted || !canAcceptAdminWrite(client, boundary)) return;
    client.setQueryData<ManagedSystemDto[]>(systemsKey, current =>
      current?.map(s => (s.id === id && !isOlderUpdatedAt(result.updated_at, s.updated_at) ? { ...s, ...result } : s)),
    );
  }
  /** Writes one mode. The cache takes what the server answered when the boundary holds and the version is not older; another mode is a failure. */
  async function patchMode(
    id: string,
    mode: VocMode,
    idempotencyKey: string,
    expectedUpdatedAt: string | undefined,
    options: { boundary: object; signal?: AbortSignal },
  ) {
    const body: UpdateManagedSystemBody = {
      voc_create_mode: mode,
      ...(expectedUpdatedAt !== undefined ? { expected_updated_at: expectedUpdatedAt } : {}),
    };
    const result = await updateManagedSystem(id, body, { idempotencyKey, ...(options.signal ? { signal: options.signal } : {}) });
    mergeSystemIntoCache(id, result, options.boundary, options.signal);
    if (result.voc_create_mode !== mode) throw new OtherModeAnswered(result.voc_create_mode);
    return result;
  }
  /** The same write under a key its retry reuses until the server has answered. */
  async function patchModeOnce(
    intent: string,
    id: string,
    mode: VocMode,
    expectedUpdatedAt: string | undefined,
    options: { boundary: object; signal?: AbortSignal },
  ) {
    let result: ManagedSystemDto;
    try { result = await patchMode(id, mode, keyFor(intent), expectedUpdatedAt, options); }
    catch (error) { if (error instanceof OtherModeAnswered) intents.current.delete(intent); throw error; }
    intents.current.delete(intent);
    return result;
  }
  const invalidate = () => {
    void client.invalidateQueries({ queryKey: ['platform', 'systems-overview'] });
    void client.invalidateQueries({ queryKey: VOC_CREATE_TARGETS_QUERY_KEY });
    void client.invalidateQueries({ queryKey: permissionCheckRootKey });
    void client.invalidateQueries({ queryKey: systemsKey });
    void client.invalidateQueries({ queryKey: permissionGrantsListKey });
  };
  const editable = (id: string) => editableIn(systems.data, id);
  async function save(id: string, platform: boolean) {
    if (running.current || !ready || !canReadAdminLists(client) || platform || !editable(id)) return;
    const delta = draftDeltas[id];
    if (!delta) return;
    const boundary = adminDataBoundary(client);
    running.current = 'save'; setBusy(true); setNotice(null);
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
      let current = confirmedPeopleRead(fresh.data, id, liveDelta);
      if (!current) throw new Error('저장된 사람을 확인하지 못했습니다');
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
          await patchModeOnce(`mode:${id}:${delta.mode}:${baseline?.updatedAt ?? ''}`, id, delta.mode, baseline?.updatedAt, { boundary });
          completed.push('등록 모드 저장');
        }
        else kept = true;
      }
      clearDraft(id);
      forget([id]);
      setNotice({ id, text: kept ? `사람 변경을 저장했습니다. 다른 관리자가 등록 모드를 바꿔 서버 값을 유지했습니다(${vocModeLabel(server.voc_create_mode)}).` : 'VOC 등록 권한을 저장했습니다.' });
    } catch (error) {
      const isArchived = error instanceof ApiError && error.code === 'conflict.record_archived';
      const reason =
        error instanceof ApiError && error.code === 'conflict.stale_write'
          ? MANAGED_SYSTEM_COPY.staleWriteConflict
          : failureMessage(error);
      const baseError = `${step} 실패: ${reason} 완료: ${completed.join(', ') || '없음'}. 일부 변경이 반영되었을 수 있습니다. 초안을 유지했습니다.`;
      const retryGuidance = isArchived ? '' : ' 저장을 눌러 다시 시도하세요.';
      setErrors(current => ({ ...current, [id]: `${baseError}${retryGuidance}` }));
      const { systems: freshSystems, grants: freshGrants } = await refresh();
      if (!freshGrants.isError && freshGrants.data && canReadAdminLists(client)) {
        const current = confirmedPeopleRead(freshGrants.data, id, liveDelta);
        if (current) liveDelta = settlePeopleFromGrants(id, current, liveDelta).nextDelta;
      }
      const refreshed = !freshSystems.isError ? freshSystems.data?.find(s => s.id === id) : undefined;
      if (!isArchived && refreshed && refreshed.archived_at !== null) {
        setErrors(current => ({ ...current, [id]: baseError }));
      }
      if (error instanceof ApiError && error.code === 'conflict.stale_write') {
        for (const intent of [...intents.current.keys()]) {
          if (intent.startsWith(`mode:${id}:`)) intents.current.delete(intent);
        }
        const currentBaseline = baselines.current.get(id);
        if (refreshed && currentBaseline) {
          baselines.current.set(id, {
            mode: refreshed.voc_create_mode ?? currentBaseline.mode,
            updatedAt: refreshed.updated_at,
          });
        }
      }
    } finally { invalidate(); running.current = null; setBusy(false); }
  }

  /** The modes the server holds now, never the cached ones; null when the read failed. */
  const readModes = async () => { const latest = await systems.refetch(); return latest.isError ? null : latest.data ?? null; };

  const recordStaleWrite = (id: string, name: string) => {
    setStaleWrites(current => (current.some(item => item.id === id) ? current : [...current, { id, name }]));
  };

  /** Remembers the version of each row the confirmation opened with; `canSend` holds the run to it. */
  const rememberAsked = (asked: readonly { id: string; updatedAt: string | undefined }[]) => { for (const row of asked) askedVersions.current.set(row.id, row.updatedAt); };
  function canSend({ id, updatedAt }: { id: string; updatedAt?: string | undefined }): string | null {
    if (!canReadAdminLists(client)) return DENIED;
    if (running.current === 'save' || running.current === 'undo') return BUSY;
    // An earlier row's fresh read already put another admin's change in the table: the same answer as `send` gives, never a failure.
    const asked = askedVersions.current.get(id);
    if (running.current === 'bulk' && asked !== undefined && updatedAt !== asked) {
      recordStaleWrite(id, systems.data?.find(s => s.id === id)?.name ?? id);
      return 'gone';
    }
    return editable(id) ? null : LOCKED;
  }
  /** Fixes the idempotency key, approved updated_at and admin boundary of one row's change; the bar resends the same request on a retry. */
  const prepare = (id: string, mode: VocMode, expectedUpdatedAt?: string): VocBulkRequest => ({
    id,
    mode,
    expectedUpdatedAt: expectedUpdatedAt ?? systems.data?.find(s => s.id === id)?.updated_at,
    idempotencyKey: mintIdempotencyKey(),
    boundary: adminDataBoundary(client),
  });

  async function send({ id, mode, expectedUpdatedAt, idempotencyKey, boundary }: VocBulkRequest, { signal, attempt }: { signal: AbortSignal; attempt: 'first' | 'after-unapplied' | 'after-unknown' }) {
    const confirming = attempt === 'after-unknown';
    // An earlier send of this request may have been applied, so nothing short of a proving answer settles the row.
    const blocked = (message: string) => ({ kind: confirming ? 'unknown' : 'refused', message } as const);
    if (!canAcceptAdminWrite(client, boundary)) return blocked(DENIED);
    let read = runReads.current.get(signal);
    if (!read) { read = readModes(); runReads.current.set(signal, read); }
    const list = await read;
    if (list === null) return blocked(UNREAD);
    const freshRow = list.find(s => s.id === id);
    const rowName = freshRow?.name ?? systems.data?.find(s => s.id === id)?.name ?? id;
    if (!confirming) {
      // Another admin changed or archived this row since confirmation: not failed, not retried until confirmed anew.
      if (freshRow && expectedUpdatedAt !== undefined && freshRow.updated_at !== expectedUpdatedAt) {
        recordStaleWrite(id, rowName);
        return { kind: 'gone' } as const;
      }
      if (!editableIn(list, id)) return blocked(LOCKED);
      // Already as asked: nothing to send, and nothing this change can claim or undo.
      if (modeIn(list, id) === mode) return { kind: 'gone' } as const;
    }
    if (signal.aborted || !canAcceptAdminWrite(client, boundary)) return blocked(DENIED);
    let result: ManagedSystemDto;
    try {
      result = await patchMode(id, mode, idempotencyKey, expectedUpdatedAt, { boundary, signal });
    } catch (error) {
      const message = failureMessage(error);
      if (isRateLimited(error)) {
        runReads.current.delete(signal);
        return { kind: 'retry-after', seconds: rateLimitWaitSeconds(error), message } as const;
      }
      if (isAdminForbidden(error)) await admin.refetch();
      if (changedByOthers(error)) {
        recordStaleWrite(id, rowName);
        return { kind: 'gone' } as const;
      }
      if (confirming) {
        return provedUnappliedOnConfirm(error)
          ? { kind: 'refused', message } as const
          : { kind: 'unknown', message: BATCH_WRITE_UNCONFIRMED_COPY[lang] } as const;
      }
      return definitelyRefused(error)
        ? { kind: 'refused', message } as const
        : { kind: 'unknown', message: BATCH_WRITE_UNCONFIRMED_COPY[lang] } as const;
    }
    if (signal.aborted) invalidate();
    // Same updated_at as expected means the server wrote nothing: do not count it as done or for undo.
    if (expectedUpdatedAt !== undefined && result.updated_at === expectedUpdatedAt) {
      return { kind: 'gone' } as const;
    }
    for (const intent of [...intents.current.keys()]) if (intent.startsWith(`undo:${id}:`)) intents.current.delete(intent);
    unconfirmedUndos.current.delete(id);
    setApplied(current => ({ ...current, [id]: { mode, updatedAt: result.updated_at } }));
    return { kind: 'done' } as const;
  }

  function onRunChange(signal: AbortSignal | null) {
    if (signal) {
      // A drawer save keeps its own lock; canSend refuses the rows meanwhile.
      if (running.current === null) { running.current = 'bulk'; setBusy(true); setNotice(null); setStaleWrites([]); }
    } else if (running.current === 'bulk') { invalidate(); running.current = null; setBusy(false); }
  }

  /** Puts back the systems the server still holds at the version this bulk change wrote, and names the others. */
  async function undo(ids: readonly string[]) {
    if (running.current) return { ok: false, reason: 'conflict', detail: BUSY } as const;
    if (!canReadAdminLists(client)) return { ok: false, reason: 'forbidden', detail: DENIED } as const;
    running.current = 'undo'; setBusy(true); setNotice(null); setStaleWrites([]);
    try {
      const boundary = adminDataBoundary(client);
      const list = await readModes();
      if (list === null) return { ok: false, reason: 'conflict', detail: UNREAD } as const;
      const undoneIds: string[] = [];
      const elsewhere: string[] = [];
      const savedAlone: string[] = [];
      const refused: string[] = [];
      const unconfirmed: string[] = [];
      for (const id of ids) {
        const serverRow = list.find(s => s.id === id);
        const name = serverRow?.name ?? id;
        const wrote = applied[id];
        if (wrote === undefined) { savedAlone.push(name); continue; }
        const previous = wrote.mode === 'open' ? 'restricted' : 'open';
        const intent = `undo:${id}:${previous}:${wrote.updatedAt ?? ''}`;
        const confirmingUndo = unconfirmedUndos.current.has(id);
        if (!confirmingUndo) {
          if (serverRow && (modeIn(list, id) !== wrote.mode || (wrote.updatedAt !== undefined && serverRow.updated_at !== wrote.updatedAt))) {
            elsewhere.push(name);
            continue;
          }
          if (!editableIn(list, id)) { refused.push(`${name}: ${LOCKED}`); continue; }
        }
        if (!canAcceptAdminWrite(client, boundary)) {
          if (confirmingUndo) unconfirmed.push(name);
          else refused.push(`${name}: ${DENIED}`);
          continue;
        }
        try {
          const result = await patchModeOnce(intent, id, previous, wrote.updatedAt, { boundary });
          unconfirmedUndos.current.delete(id);
          if (wrote.updatedAt === undefined || result.updated_at !== wrote.updatedAt) {
            undoneIds.push(id);
          }
        } catch (error) {
          if (isAdminForbidden(error)) await admin.refetch();
          if (changedByOthers(error)) {
            unconfirmedUndos.current.delete(id);
            intents.current.delete(intent);
            elsewhere.push(name);
          } else if (confirmingUndo) {
            if (provedUnappliedOnConfirm(error)) {
              unconfirmedUndos.current.delete(id);
              intents.current.delete(intent);
              refused.push(`${name}: ${failureMessage(error)}`);
            } else {
              unconfirmedUndos.current.add(id);
              unconfirmed.push(name);
            }
          } else if (definitelyRefused(error)) {
            refused.push(`${name}: ${failureMessage(error)}`);
          } else {
            unconfirmedUndos.current.add(id);
            unconfirmed.push(name);
          }
        }
      }
      const note = [
        elsewhere.length > 0 && `다른 관리자가 먼저 바꿔 되돌리지 않음: ${elsewhere.join(', ')}.`,
        savedAlone.length > 0 && `따로 저장해 되돌리지 않음: ${savedAlone.join(', ')}.`,
        unconfirmed.length > 0 && `확인하지 못함: ${unconfirmed.join(', ')}.`,
      ].filter(Boolean).join(' ');
      const rest = { undoneIds, ...(note && { note }) };
      if (refused.length === 0 && unconfirmed.length === 0) { forget(ids); return { ok: true, value: null, ...rest } as const; }
      forget(undoneIds);
      return refused.length > 0
        ? { ok: false, reason: 'conflict', detail: refused.join(' / '), ...rest } as const
        : { ok: false, reason: 'unavailable', ...rest } as const;
    } finally { invalidate(); running.current = null; setBusy(false); }
  }

  const staleNotice = staleWrites.length > 0 ? `다른 사람이 먼저 바꿈: ${staleWrites.map(s => s.name).join(', ')}.` : null;
  const batch = { rememberAsked, canSend, prepare, send, onRunChange, staleNotice, undo: Object.keys(applied).length > 0 ? undo : undefined };
  return { systems, grants, denied, actors, ready, known, saved, scopedGrants, drafts, change, clearDraft, errors, busy, notice, batch, save, refresh };
}
