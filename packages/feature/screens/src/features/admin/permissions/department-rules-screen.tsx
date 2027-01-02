import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Button, ListShell, ObjectRow, personFallbackLabel } from '@ap/ui';
import { resolveActors } from '../../../lib/api/actors';
import { useWorkspaceAdmin } from '../../../lib/api/admin-read-denial';
import { useDepartmentRules } from '../../../lib/api/department-rules';
import { isApiPathId } from '../../../lib/api/path';
import { DEPARTMENT_RULE_TEXT } from '../../../lib/copy/department-rules';
import { managedSystemsCatalogQuery } from '../../../lib/cross-system/useManagedSystemNames';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { HostPrimaryAction } from '../../../lib/host/HostPrimaryAction';
import { useHostSeam } from '../../../lib/host/host-seam';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';
import { ListNotice } from '../../../lib/query/ReadContent';
import { PermissionListNotice, permissionListView } from './permission-list-notice';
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
  const { hostOwnsTitle, lang = 'ko' } = useHostSeam();
  const COPY = DEPARTMENT_RULE_TEXT[lang];
  const { search, write } = useHostSearchWriter(SCREEN_PATH, validateSearch);
  const [creating, setCreating] = useState(false);
  const rules = useDepartmentRules();
  const admin = useWorkspaceAdmin();
  const rows = admin.allowed ? (rules.data ?? []) : [];
  const view = permissionListView(admin, rules, rows.length);
  const listRef = useRef<HTMLElement>(null);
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
  const creators = new Map((actors.data?.actors ?? []).map(actor => [actor.id, actor]));
  function creatorLabel(id: string): string {
    const actor = creators.get(id);
    return personFallbackLabel({ id, displayName: actor?.display_name, email: actor?.email,
      pending: actors.isPending, unavailableText: COPY.actorUnavailable });
  }
  const systemNames = new Map((systems.data?.items ?? []).map(system => [system.id, system.name]));
  const selected = rows.find(rule => rule.id.toLowerCase() === search.selected);
  const drawer = renderDetail ?? standaloneDetail;

  function close() {
    setCreating(false);
    if (search.selected) write(() => ({}));
  }

  const action = <Button size="sm" onClick={() => {
    if (search.selected) write(() => ({}));
    setCreating(true);
  }}><Plus className="size-3.5" aria-hidden />{COPY.add}</Button>;
  let detail: ReactNode;
  if (creating && admin.allowed) detail = <DepartmentRuleCreate renderDetail={drawer} onClose={close} />;
  else if (search.selected) detail = <DepartmentRuleDetail key={search.selected} rule={selected}
    creator={selected ? creatorLabel(selected.created_by_actor_id) : COPY.actorUnavailable}
    scope={selected ? departmentRuleScopeLabel(selected, systemNames, lang) : ''}
    pending={view.body === 'waiting'} failed={view.body === 'failed' || view.notice !== null} denied={view.body === 'refused'} renderDetail={drawer} onClose={close} />;

  const list = <section ref={listRef} tabIndex={-1} aria-label={COPY.title}>
    <PermissionListNotice layout="inline" view={view} copy={{ ...COPY, error: COPY.loadError }} retry={COPY.retry} />
    {rows.map(rule => <ObjectRow
      key={rule.id} title={rule.department}
      selected={rule.id === selected?.id}
      meta={`${rule.group_name} · ${departmentRuleScopeLabel(rule, systemNames, lang)}`}
      trailing={<span className="text-xs text-text-secondary">{creatorLabel(rule.created_by_actor_id)} · <FeatureTimestamp at={rule.created_at} notation="list" /></span>}
      onClick={() => { setCreating(false); write(() => ({ selected: rule.id })); }}
    />)}
  </section>;
  return <>
    {hostOwnsTitle && admin.allowed ? <HostPrimaryAction>{action}</HostPrimaryAction> : null}
    <ListShell {...(hostOwnsTitle ? {} : { toolbar: { title: COPY.title, ...(admin.allowed ? { actions: action } : {}) } })} list={list}
      notice={<ListNotice view={view} detailRef={listRef} copy={lang === 'en' ? { message: COPY.loadError, retry: COPY.retry } : undefined} />}
      {...(renderDetail ? {} : { detailPanel: detail })} />
    {renderDetail ? detail : null}
  </>;
}
