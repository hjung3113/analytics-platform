import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, ListShell, ObjectRow } from '@ap/ui';
import { resolveActors } from '../../../lib/api/actors';
import { useWorkspaceAdmin } from '../../../lib/api/admin-read-denial';
import { useDepartmentRules } from '../../../lib/api/department-rules';
import { isPermissionDenied } from '../../../lib/api/types';
import { isApiPathId } from '../../../lib/api/path';
import { DEPARTMENT_RULE_COPY as COPY } from '../../../lib/copy/department-rules';
import { managedSystemsCatalogQuery } from '../../../lib/cross-system/useManagedSystemNames';
import { formatDate } from '../../../lib/format/datetime';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { HostPrimaryAction } from '../../../lib/host/HostPrimaryAction';
import { useHostSeam } from '../../../lib/host/host-seam';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';
import { DepartmentRuleCreate } from './department-rule-create';
import { DepartmentRuleDetail, departmentRuleScopeLabel } from './department-rule-parts';

const SCREEN_PATH = '/admin/permissions/department-rules';

function validateSearch(input: Record<string, unknown>): { selected?: string } {
  return isApiPathId(input.selected) ? { selected: input.selected.toLowerCase() } : {};
}

export function isDepartmentRulesSearchValueValid(key: string, value: string) {
  return key !== 'selected' || isApiPathId(value);
}

function standaloneDetail(parts: ClosableDetailParts) {
  return <aside className="flex flex-col gap-4 p-5" aria-label={String(parts.title)}>{parts.body}{parts.footer}</aside>;
}

export function DepartmentRulesScreen({ renderDetail }: {
  renderDetail?: (parts: ClosableDetailParts) => ReactNode;
}) {
  const { hostOwnsTitle } = useHostSeam();
  const { search, write } = useHostSearchWriter(SCREEN_PATH, validateSearch);
  const [creating, setCreating] = useState(false);
  const rules = useDepartmentRules();
  const admin = useWorkspaceAdmin();
  const denied = (!admin.pending && !admin.failed && !admin.allowed) || isPermissionDenied(rules.error);
  const pending = !denied && (admin.pending || (admin.allowed && rules.isPending));
  const failed = !denied && (admin.failed || rules.isError);
  const rows = admin.allowed ? (rules.data ?? []) : [];
  // A denial also drops the create intent, so a later authorized read leaves the drawer closed.
  useEffect(() => { if (!admin.allowed) setCreating(false); }, [admin.allowed]);
  const actorIds = [...new Set(rows.map(rule => rule.created_by_actor_id))].sort();
  const actors = useQuery({
    queryKey: ['department-rule-creators', actorIds],
    queryFn: ({ signal }) => resolveActors({ actorIds }, signal),
    enabled: actorIds.length > 0,
    retry: false,
  });
  const systems = useQuery({
    ...managedSystemsCatalogQuery(),
    enabled: rows.some(rule => rule.managed_system_id !== null),
  });
  const creators = new Map((actors.data?.actors ?? []).map(actor => [actor.id, actor.display_name]));
  const systemNames = new Map((systems.data?.items ?? []).map(system => [system.id, system.name]));
  const selected = rows.find(rule => rule.id.toLowerCase() === search.selected);
  const drawer = renderDetail ?? standaloneDetail;

  function close() {
    setCreating(false);
    if (search.selected) write(() => ({}));
  }

  const action = <Button size="toolbar" onClick={() => {
    if (search.selected) write(() => ({}));
    setCreating(true);
  }}>{COPY.add}</Button>;
  let detail: ReactNode;
  if (creating && admin.allowed) detail = <DepartmentRuleCreate renderDetail={drawer} onClose={close} />;
  else if (search.selected) detail = <DepartmentRuleDetail key={search.selected} rule={selected}
    creator={creators.get(selected?.created_by_actor_id ?? '') ?? COPY.actorUnavailable}
    scope={selected ? departmentRuleScopeLabel(selected, systemNames) : ''}
    pending={pending} failed={failed} denied={denied} renderDetail={drawer} onClose={close} />;

  const list = <section aria-label={COPY.title}>
    {pending ? <p role="status">{COPY.loading}</p> : null}
    {denied ? <p role="alert">{COPY.denied}</p> : null}
    {failed ? <div role="alert">{COPY.loadError} <Button size="sm" variant="secondary" onClick={() => void rules.refetch()}>{COPY.retry}</Button></div> : null}
    {rules.isSuccess && admin.allowed && rows.length === 0 ? <p className="px-5 py-4 text-xs text-text-secondary">{COPY.empty}</p> : null}
    {rows.map(rule => <ObjectRow
      key={rule.id} title={rule.department}
      selected={rule.id === selected?.id}
      meta={`${rule.group_name} · ${departmentRuleScopeLabel(rule, systemNames)}`}
      trailing={<span className="text-xs text-text-secondary">{creators.get(rule.created_by_actor_id) ?? COPY.actorUnavailable} · {formatDate(rule.created_at)}</span>}
      onClick={() => { setCreating(false); write(() => ({ selected: rule.id })); }}
    />)}
  </section>;
  return <>
    {hostOwnsTitle && admin.allowed ? <HostPrimaryAction>{action}</HostPrimaryAction> : null}
    <ListShell {...(hostOwnsTitle ? {} : { toolbar: { title: COPY.title, ...(admin.allowed ? { actions: action } : {}) } })} list={list}
      {...(renderDetail ? {} : { detailPanel: detail })} />
    {renderDetail ? detail : null}
  </>;
}
