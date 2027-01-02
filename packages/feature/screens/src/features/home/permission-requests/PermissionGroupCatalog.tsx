import { RereadFailedNotice } from '../../../components/RereadFailedNotice';
import { listView } from '../../../lib/query/list-view';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Button, Label, RadioGroup, RadioGroupItem, isFocusUnclaimed } from '@ap/ui';
import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import { type PermissionGroupItem } from '@ap/feature-shared';
import { fetchPermissionGroup, usePermissionGroups } from '../../../lib/api/permission-groups';
import { fetchPermissionCheckViaClient } from '../../../lib/api/permission-reads';
import { isApiPathId } from '../../../lib/api/path';
import { PERMISSION_GROUP_TEXT, pickGroupCapabilities } from '../../../lib/copy/permission-groups';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { useHostLang } from '../../../lib/host/host-seam';
import { GroupEditorDialog, SharePermissionGroupDialog } from '../../admin/permissions/permission-group-parts';

async function checkGroup(group: PermissionGroupItem, requestable: readonly string[], managedSystemId?: string, signal?: AbortSignal) {
  const allowed = new Set(requestable);
  const checks = await Promise.all(group.capabilities.filter(capability => allowed.has(capability)).map(async capability => {
    const check = await fetchPermissionCheckViaClient(capability, {
      ...(managedSystemId ? { managedSystemId } : {}),
      ...(signal ? { signal } : {}),
    });
    return check.decision.allow ? capability : null;
  }));
  return pickGroupCapabilities(group.capabilities, allowed, new Set(checks.filter((item): item is string => item !== null)));
}

export function PermissionGroupCatalog({ selected, followLink = true, requestable, managedSystemId, openerSystemId, linkId, groupLink, onPick, onLinkedPick = onPick, disabled, selectionVersion = 0 }: {
  selected: string | null; requestable: readonly string[]; managedSystemId?: string; linkId?: string;
  openerSystemId?: string | undefined;
  groupLink?: (id: string) => string;
  onPick: (group: PermissionGroupItem, capabilities: string[]) => void;
  onLinkedPick?: (group: PermissionGroupItem, capabilities: string[]) => void;
  disabled: boolean; followLink?: boolean; selectionVersion?: number;
}) {
  const lang = useHostLang();
  const COPY = PERMISSION_GROUP_TEXT[lang];
  const list = usePermissionGroups();
  const [dialog, setDialog] = useState<{ kind: 'create' } | { kind: 'edit' | 'share'; group: PermissionGroupItem } | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const dialogOpenerTabs = useRef(new WeakMap<EventTarget, Element>());
  const [missing, setMissing] = useState<ReturnType<typeof pickGroupCapabilities>['missing']>([]);
  const generation = useRef(0);
  useEffect(() => { generation.current += 1; }, [selectionVersion]);
  const scopeKey = `${managedSystemId ?? ''}:${requestable.join(',')}`;
  const [appliedScope, setAppliedScope] = useState(scopeKey);
  const linked = useQuery({ queryKey: ['permission-groups', 'link', linkId], queryFn: ({ signal }) => fetchPermissionGroup(linkId ?? '', signal), enabled: isApiPathId(linkId), retry: false });
  const linkedGroup = linked.data;
  const linkedPick = useQuery({
    queryKey: ['permission-groups', 'link-check', linkedGroup?.id, linkedGroup?.capabilities, openerSystemId, requestable],
    queryFn: linkedGroup === undefined ? skipToken : async ({ signal }) =>
      ({ group: linkedGroup, ...await checkGroup(linkedGroup, requestable, openerSystemId, signal) }),
    enabled: !disabled,
    retry: false,
  });
  const applyLink = useEffectEvent(onLinkedPick);
  const linkedSelection = linkedPick.data;
  useEffect(() => {
    if (linkedSelection && !disabled) applyLink(linkedSelection.group, linkedSelection.selected);
  }, [linkedSelection, disabled]);

  const pick = useMutation({
    mutationFn: async ({ group, version }: { group: PermissionGroupItem; version: number }) =>
      ({ group, version, ...await checkGroup(group, requestable, managedSystemId) }),
    onSuccess: result => {
      if (generation.current !== result.version) return;
      setMissing(result.missing);
      onPick(result.group, result.selected);
    },
  });
  const { mutate } = pick;
  useEffect(() => {
    if (scopeKey === appliedScope) return;
    setAppliedScope(scopeKey);
    generation.current += 1;
    if (followLink && selected === linkId) return;
    const group = list.data?.find(item => item.id === selected) ?? (linkedGroup?.id === selected ? linkedGroup : undefined);
    if (group) mutate({ group, version: generation.current });
  }, [scopeKey, appliedScope, list.data, selected, linkedGroup, mutate, followLink, linkId]);
  const exclusions = followLink && selected === linkId ? linkedSelection?.missing ?? [] : missing;
  const items = list.data ?? [];
  const view = listView({ reads: [list], rows: items.length });
  const sectionRef = useRef<HTMLElement>(null);
  const dialogFocus = {
    onOpenAutoFocus(event: Event) {
      const opener = document.activeElement;
      if (event.target && opener?.matches('[role="tab"]')) dialogOpenerTabs.current.set(event.target, opener);
    },
    onCloseAutoFocus(event: Event) {
      if (!event.target) return;
      const opener = dialogOpenerTabs.current.get(event.target);
      dialogOpenerTabs.current.delete(event.target);
      // Forward can restore a pending dialog while focus is still on the outgoing tab.
      // Returning focus there on close would activate that tab and change the address.
      if (!opener?.isConnected || opener.getAttribute('aria-selected') !== 'false') return;
      event.preventDefault();
      if (isFocusUnclaimed()) createButton.current?.focus({ preventScroll: true });
    },
  };
  return <section ref={sectionRef} tabIndex={-1} className="flex flex-col gap-2 break-keep" aria-label={COPY.catalog}>
    <div className="flex items-center justify-between gap-2 rounded-md bg-surface-sunken p-3"><h3 className="text-sm font-medium">{COPY.catalog}</h3><Button ref={createButton} type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => setDialog({ kind: 'create' })}>{COPY.personalCreate}</Button></div>
    {view.notice && <RereadFailedNotice failure={view.notice} detailRef={sectionRef} framed copy={lang === 'en' ? { message: COPY.error, retry: COPY.retry } : undefined} />}
    {view.body === 'waiting' ? <p role="status">{COPY.loading}</p> : null}
    {view.body === 'failed' ? <p role="status">{COPY.error}<Button type="button" variant="ghost" onClick={view.retry}>{COPY.retry}</Button></p> : null}
    {linkId && (!isApiPathId(linkId) || linked.isError) ? <p role="status">{COPY.unavailable}</p> : null}
    <RadioGroup aria-label={COPY.catalogLabel} value={selected ?? ''} disabled={disabled || pick.isPending} onValueChange={id => { const group = items.find(item => item.id === id); if (group) { generation.current += 1; mutate({ group, version: generation.current }); } }}>
      {items.map(group => <div key={group.id} className="flex items-center gap-2 border-b border-border-subtle py-2"><RadioGroupItem id={`pg-catalog-${group.id}`} value={group.id} /><Label htmlFor={`pg-catalog-${group.id}`}>{group.name} · {COPY.count(group.capabilities.length)} · {COPY.kind[group.kind]}</Label>
        {group.can_edit && group.kind === 'personal' ? <><Button type="button" variant="ghost" size="sm" aria-label={COPY.editItemLabel(group.name)} onClick={() => setDialog({ kind: 'edit', group })}>{COPY.edit}</Button><Button type="button" variant="ghost" size="sm" aria-label={COPY.shareItemLabel(group.name)} onClick={() => setDialog({ kind: 'share', group })}>{COPY.share}</Button></> : null}
      </div>)}
    </RadioGroup>
    {pick.isError ? <p role="alert">{mapUnknownError(pick.error, { lang }).message}</p> : null}
    {linkedPick.isError ? <p role="alert">{mapUnknownError(linkedPick.error, { lang }).message}</p> : null}
    {selected && exclusions.length ? <p className="text-xs text-text-secondary">{COPY.missing}: {exclusions.map(item => `${getCapabilityDisplayLabel(item.capability, [], lang)}(${COPY[item.reason]})`).join(', ')}</p> : null}
    {dialog?.kind === 'create' ? <GroupEditorDialog kind="personal" onClose={() => setDialog(null)} {...dialogFocus} /> : null}
    {dialog?.kind === 'edit' ? <GroupEditorDialog kind="personal" group={dialog.group} onClose={() => setDialog(null)} {...dialogFocus} /> : null}
    {dialog?.kind === 'share' ? <SharePermissionGroupDialog group={dialog.group} link={groupLink?.(dialog.group.id) ?? ''} onClose={() => setDialog(null)} {...dialogFocus} /> : null}
  </section>;
}
