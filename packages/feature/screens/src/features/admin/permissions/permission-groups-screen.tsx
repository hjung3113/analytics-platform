import { groupPersonLabel, type GroupDraft } from './permission-group-parts';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ListNotice } from '../../../lib/query/ReadContent';
import { listView } from '../../../lib/query/list-view';
import { Plus } from 'lucide-react';
import { Button, FieldList, FieldRow, ListShell, ListTabs, ObjectRow, PanelSectionTitle, requestFormExit, useFormSurface, type FormExitRef } from '@ap/ui';
import { PERMISSION_BATCH_MAX_ITEMS, createPermissionGroupSchema, updatePermissionGroupSchema, type PermissionGroupItem } from '@ap/feature-shared';
import { ListStateMessage } from '../../../components/ListStateMessage';
import { HostPrimaryAction } from '../../../lib/host/HostPrimaryAction';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { useHostLang, useHostSeam } from '../../../lib/host/host-seam';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';
import { isApiPathId } from '../../../lib/api/path';
import { fetchPermissionGroup, permissionGroupsKey, usePermissionGroups, usePermissionGroupWrite, createPermissionGroup, updatePermissionGroup, archivePermissionGroup } from '../../../lib/api/permission-groups';
import { PERMISSION_REQUESTS_PAGE_TEXT } from '../../../lib/copy/permission-requests';
import { useDeclaredCapabilities } from '../../../lib/api/declared-capabilities';
import { useIdempotencyKey } from '../../../lib/api/useIdempotencyKey';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { ApiError } from '../../../lib/api/types';
import { PERMISSION_GROUP_TEXT } from '../../../lib/copy/permission-groups';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { GroupEditorFields, draftOf, isGroupDraftDirty } from './permission-group-parts';

type Tab = 'all' | 'operator' | 'personal';
function validateSearch(input: Record<string, unknown>) {
  return { ...(input.tab === 'operator' || input.tab === 'personal' ? { tab: input.tab } : {}), ...(isApiPathId(input.selected) ? { selected: input.selected } : {}) };
}
export function isPermissionGroupsSearchValueValid(key: string, value: string) {
  return key === 'selected' ? isApiPathId(value) : key === 'tab' ? ['all', 'operator', 'personal'].includes(value) : true;
}
export function PermissionGroupsScreen({ renderDetail }: { renderDetail?: (parts: ClosableDetailParts) => ReactNode }) {
  const { hostOwnsTitle, lang = 'ko' } = useHostSeam();
  const COPY = PERMISSION_GROUP_TEXT[lang];
  const { search, write } = useHostSearchWriter('/admin/permissions/groups', validateSearch);
  const list = usePermissionGroups({ scope: 'all' });
  const groups = list.data ?? [];
  const view = listView({ reads: [list], rows: groups.length });
  const listRef = useRef<HTMLElement>(null);
  const [creating, setCreating] = useState(false);
  const exitRef = useRef<FormExitRef['current']>(null);
  const tab = (search.tab ?? 'all') as Tab;
  const group = groups.find(item => item.id === search.selected);
  const close = () => { setCreating(false); write(({ selected: _selected, ...rest }) => rest); };
  const action = <Button size="sm" onClick={() => requestFormExit(exitRef, () => setCreating(true))}><Plus className="size-3.5" aria-hidden />{COPY.create}</Button>;
  const detail = creating ? <GroupDrawer group={null} exitRef={exitRef} onClose={close} onDiscardCreate={() => setCreating(false)} {...(renderDetail ? { renderDetail } : {})} /> : search.selected ? <SelectedGroupDrawer key={search.selected} id={search.selected} exitRef={exitRef} {...(group ? { placeholder: group } : {})} onClose={close} {...(renderDetail ? { renderDetail } : {})} /> : undefined;
  const shell = <ListShell {...(hostOwnsTitle ? {} : { toolbar: { title: COPY.title, actions: action } })}
    tabs={<ListTabs ariaLabel={COPY.title} activeTab={tab} onTabChange={next => write(previous => ({ ...previous, tab: next }))} tabs={(['all', 'operator', 'personal'] as const).map(value => ({ value, label: COPY.tabs[value], id: `pg-tab-${value}`, controlsId: 'pg-list', ...(list.data ? { badgeCount: groups.filter(item => value === 'all' || item.kind === value).length } : {}) }))} />}
    notice={<ListNotice view={view} detailRef={listRef} copy={lang === 'en' ? { message: COPY.error, retry: COPY.retry } : undefined} />}
    list={<section ref={listRef} tabIndex={-1} id="pg-list" role="tabpanel" aria-labelledby={`pg-tab-${tab}`}>
      {view.body === 'waiting' ? <p role="status">{COPY.loading}</p> : null}
      {view.body === 'failed' ? <div role="alert">{COPY.error}<Button onClick={view.retry}>{COPY.retry}</Button></div> : null}
      {view.body === 'empty' ? (
        <div className="px-5 py-3"><ListStateMessage variant="empty" align="start" title={COPY.empty} /></div>
      ) : null}
      {groups.filter(item => tab === 'all' || item.kind === tab).map(item => <ObjectRow key={item.id} id={COPY.tabs[item.kind]} title={item.name} selected={item.id === search.selected} onClick={() => { if (!creating && item.id === search.selected) return; requestFormExit(exitRef, () => { setCreating(false); write(previous => ({ ...previous, selected: item.id })); }); }} meta={<span>{COPY.count(item.capabilities.length)} · {groupPersonLabel(item.owner, COPY.nameUnavailable)} · {item.kind === 'operator' ? COPY.grantCount(item.grant_count) : COPY.shareCount(item.shared_with.length)} · <FeatureTimestamp at={item.updated_at} notation="list" /></span>} />)}
    </section>} {...(renderDetail ? {} : { detailPanel: detail })} />;
  return <>{hostOwnsTitle ? <HostPrimaryAction>{action}</HostPrimaryAction> : null}{shell}{renderDetail ? detail : null}</>;
}

function SelectedGroupDrawer({ id, placeholder, exitRef, onClose, renderDetail }: { id: string; placeholder?: PermissionGroupItem; exitRef: FormExitRef; onClose: () => void; renderDetail?: (parts: ClosableDetailParts) => ReactNode }) {
  const lang = useHostLang();
  const COPY = PERMISSION_GROUP_TEXT[lang];
  const requestCopy = PERMISSION_REQUESTS_PAGE_TEXT[lang];
  const [stale, setStale] = useState(false);
  const [reloadingAfterConflict, setReloadingAfterConflict] = useState(false);
  const [conflictReset, setConflictReset] = useState(0);
  const [detailReady, setDetailReady] = useState(false);
  const detail = useQuery({ queryKey: [...permissionGroupsKey, 'detail', id], queryFn: ({ signal }) => fetchPermissionGroup(id, signal), retry: false, staleTime: 0, ...(placeholder ? { placeholderData: placeholder } : {}) });
  if (detailReady && !detail.data) {
    setDetailReady(false);
  } else if (!detailReady && !reloadingAfterConflict && detail.isFetchedAfterMount && detail.isSuccess && detail.data) {
    setDetailReady(true);
  }
  if (!detailReady || reloadingAfterConflict || !detail.data) {
    const showError = !reloadingAfterConflict && detail.isFetchedAfterMount && detail.isError;
    const body = <div>{stale ? <p role="alert">{requestCopy.staleWrite}</p> : null}<p role={showError ? 'alert' : 'status'}>{showError ? COPY.error : COPY.loading}</p>{showError ? <Button onClick={() => void detail.refetch()}>{COPY.retry}</Button> : null}</div>;
    return renderDetail ? renderDetail({ title: COPY.title, body, requestClose: onClose }) : body;
  }
  return <GroupDrawer key={conflictReset} group={detail.data} exitRef={exitRef} onClose={onClose} stale={stale} readError={detail.isError} onRetryRead={() => void detail.refetch()} onStale={() => { setStale(true); setDetailReady(false); setReloadingAfterConflict(true); setConflictReset(count => count + 1); void detail.refetch().finally(() => setReloadingAfterConflict(false)); }} {...(renderDetail ? { renderDetail } : {})} />;
}

function GroupDrawer({ group, exitRef, onClose, onDiscardCreate, renderDetail, stale, onStale, readError, onRetryRead }: { group: PermissionGroupItem | null; exitRef?: FormExitRef; onClose: () => void; onDiscardCreate?: () => void; renderDetail?: (parts: ClosableDetailParts) => ReactNode; stale?: boolean; onStale?: () => void; readError?: boolean; onRetryRead?: () => void }) {
  const lang = useHostLang();
  const COPY = PERMISSION_GROUP_TEXT[lang];
  const requestCopy = PERMISSION_REQUESTS_PAGE_TEXT[lang];
  const [editBase, setEditBase] = useState<{ version: string; initial: GroupDraft } | null>(() => (group === null ? { version: '', initial: draftOf(null) } : null));
  const editing = editBase !== null;
  const [draft, setDraft] = useState(() => draftOf(group));
  const declared = useDeclaredCapabilities();
  const editVersion = editBase?.version ?? group?.updated_at;
  const { key } = useIdempotencyKey(JSON.stringify({ id: group?.id, version: editVersion, draft }));
  const mutation = usePermissionGroupWrite(async (action: 'save' | 'archive') => {
    if (group && action === 'archive') return archivePermissionGroup(group.id, { expected_updated_at: group.updated_at }, key);
    if (group) return updatePermissionGroup(group.id, updatePermissionGroupSchema.parse({ ...draft, expected_updated_at: editBase?.version ?? group.updated_at }), key);
    return createPermissionGroup(createPermissionGroupSchema.parse({ ...draft, kind: 'operator' }), key);
  });
  const handleRouteDiscard = () => {
    if (group === null) {
      onDiscardCreate?.();
      return;
    }
    setEditBase(null);
    setDraft(draftOf(group));
  };
  const surface = useFormSurface({
    values: draft,
    dirty: editing && isGroupDraftDirty(draft, editBase.initial),
    active: editing,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onClose,
    onRouteDiscard: handleRouteDiscard,
  });
  const requestExitRef = useRef(surface.requestExit);
  useLayoutEffect(() => {
    requestExitRef.current = surface.requestExit;
  });
  useLayoutEffect(() => {
    if (!exitRef || !editing) return;
    exitRef.current = (proceed) => requestExitRef.current(proceed);
    return () => { exitRef.current = null; };
  }, [exitRef, editing]);
  const requestClose = () => {
    if (mutation.isPending) return;
    if (editing) surface.requestExit();
    else onClose();
  };
  const body = <div className="flex flex-col gap-5 break-keep">
    {stale ? <p role="alert">{requestCopy.staleWrite}</p> : null}
    {readError ? <div><p role="alert">{COPY.error}</p><Button onClick={onRetryRead}>{COPY.retry}</Button></div> : null}
    {editing ? <GroupEditorFields kind={group?.kind ?? 'operator'} draft={draft} onChange={setDraft} declared={declared} disabled={mutation.isPending} /> : group ? <>
      <section className="flex flex-col gap-2">
        <PanelSectionTitle>{COPY.kind[group.kind]}</PanelSectionTitle>
        <FieldList>
          <FieldRow label={COPY.description} inset="none" wide>{group.description ?? '—'}</FieldRow>
          <FieldRow label={COPY.creator} inset="none">{groupPersonLabel(group.owner, COPY.nameUnavailable)}</FieldRow>
          {group.kind === 'personal' ? <FieldRow label={COPY.sharedWith} inset="none">{group.shared_with.map(actor => groupPersonLabel(actor, COPY.nameUnavailable)).join(', ') || COPY.none}</FieldRow> : <FieldRow label={COPY.grants} inset="none">{COPY.grantValue(group.grant_count)}</FieldRow>}
          <FieldRow label={COPY.updated} inset="none"><FeatureTimestamp at={group.updated_at} notation="summary" /></FieldRow>
        </FieldList>
      </section>
      <section className="flex flex-col gap-2"><PanelSectionTitle>{COPY.count(group.capabilities.length)}</PanelSectionTitle><ul className="flex flex-col gap-1.5 text-sm">{group.capabilities.map(capability => <li key={capability} className="flex flex-wrap items-baseline gap-2">{getCapabilityDisplayLabel(capability, declared, lang)} <span className="font-mono text-xs text-text-muted">{capability}</span></li>)}</ul></section><p className="text-xs text-text-secondary">{COPY.nonRetroactive}</p>
    </> : null}
    {mutation.isError ? <p role="alert">{mapUnknownError(mutation.error, { lang }).message}</p> : null}
  </div>;
  const footer = <div className="flex justify-end gap-2">
    <Button variant="secondary" disabled={mutation.isPending} onClick={requestClose}>{editing ? COPY.cancel : COPY.close}</Button>
    {editing ? <Button disabled={readError || mutation.isPending || !draft.name.trim() || !draft.capabilities.length || draft.capabilities.length > PERMISSION_BATCH_MAX_ITEMS} onClick={() => mutation.mutate('save', { onSuccess: () => { surface.markSaved(); onClose(); }, onError: error => { if (error instanceof ApiError && error.code === 'conflict.stale_write') onStale?.(); } })}>{COPY.save}</Button> : group?.can_edit ? <><Button variant="secondary" disabled={readError || mutation.isPending} onClick={() => mutation.mutate('archive', { onSuccess: onClose, onError: error => { if (error instanceof ApiError && error.code === 'conflict.stale_write') onStale?.(); } })}>{COPY.archive}</Button><Button disabled={readError} onClick={() => { const baseDraft = draftOf(group); setEditBase({ version: group.updated_at, initial: baseDraft }); setDraft(baseDraft); }}>{COPY.edit}</Button></> : null}
  </div>;
  const parts = { title: group?.name ?? COPY.create, body: <>{body}{surface.confirmation}</>, footer, requestClose };
  return renderDetail ? renderDetail(parts) : <aside className="flex flex-col gap-5 p-6"><PanelSectionTitle>{parts.title}</PanelSectionTitle>{parts.body}{footer}</aside>;
}
