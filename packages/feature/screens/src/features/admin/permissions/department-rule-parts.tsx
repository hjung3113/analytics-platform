import { useRef, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, FieldList, FieldRow, PanelSectionTitle } from '@ap/ui';
import { isCapability, isDeclaredCapabilityId, type DeclaredCapabilityItem, type DepartmentRuleItem } from '@ap/feature-shared';
import { canAcceptAdminWrite } from '../../../lib/api/admin-read-denial';
import { useDeclaredCapabilities } from '../../../lib/api/declared-capabilities';
import { useDeleteDepartmentRule } from '../../../lib/api/department-rules';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { usePermissionGroups } from '../../../lib/api/permission-groups';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import { DEPARTMENT_RULE_TEXT } from '../../../lib/copy/department-rules';
import { groupPermissionItems } from '../../../lib/copy/permission-selection';
import { scopeTargetLabelOf } from '../../../lib/copy/permission-scope';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { useHostLang } from '../../../lib/host/host-seam';

export type DrawerProps = {
  onClose: () => void;
  renderDetail: (parts: ClosableDetailParts) => ReactNode;
};

export function departmentRuleScopeLabel(
  rule: DepartmentRuleItem,
  systems: ReadonlyMap<string, string>,
  lang: keyof typeof DEPARTMENT_RULE_TEXT = 'ko',
) {
  const COPY = DEPARTMENT_RULE_TEXT[lang];
  const labels = [];
  if (rule.includes_managed_system) {
    if (rule.managed_system_id === null) labels.push(COPY.scopeSystem(COPY.none));
    else {
      const name = systems.get(rule.managed_system_id);
      labels.push(name ? COPY.scopeSystem(name) : COPY.systemUnavailable);
    }
  }
  const target = scopeTargetLabelOf(rule, lang);
  if (target) labels.push(target);
  return labels.join(' · ');
}

export function DepartmentRuleCapabilities({ capabilities, declared }: {
  capabilities: readonly string[];
  declared: readonly DeclaredCapabilityItem[];
}) {
  const lang = useHostLang();
  const COPY = DEPARTMENT_RULE_TEXT[lang];
  const known = capabilities.flatMap(capability => {
    if (!isCapability(capability) && !isDeclaredCapabilityId(capability)) return [];
    return [{ id: capability, capability, label: getCapabilityDisplayLabel(capability, declared, lang) }];
  });
  const unknown = capabilities.filter(capability => !known.some(item => item.id === capability));
  return <section className="flex flex-col gap-2">
    <PanelSectionTitle>{COPY.capabilities}</PanelSectionTitle>
    {groupPermissionItems(known, lang).map(group => <div key={group.id}>
      <h3 className="text-xs text-text-secondary">{group.label}</h3>
      <ul className="text-sm">{group.items.map(item => <li key={item.id}>{item.label}</li>)}</ul>
    </div>)}
    {unknown.length > 0 ? <ul className="text-sm">{unknown.map(capability => <li key={capability}>{capability}</li>)}</ul> : null}
  </section>;
}

export function DepartmentRuleDetail({ rule, creator, scope, pending, failed, denied, onClose, onDeleted, renderDetail }: DrawerProps & {
  rule: DepartmentRuleItem | undefined;
  creator: string;
  scope: string;
  pending: boolean;
  failed: boolean;
  denied: boolean;
  onDeleted: (id: string) => void;
}) {
  const lang = useHostLang();
  const COPY = DEPARTMENT_RULE_TEXT[lang];
  const client = useQueryClient();
  const { data, isPending, isError, refetch } = usePermissionGroups({ kind: 'operator' }, rule !== undefined);
  const declared = useDeclaredCapabilities(rule !== undefined);
  const group = data?.find(item => item.id === rule?.permission_group_id && item.kind === 'operator');
  const writes = useDeleteDepartmentRule(onDeleted);
  const deleting = useRef(false);
  const close = () => { if (!deleting.current) onClose(); };
  function remove(id: string) {
    if (deleting.current || failed || pending || denied) return;
    deleting.current = true;
    writes.mutate(id, {
      onSuccess: (_result, _args, boundary) => {
        if (canAcceptAdminWrite(client, boundary)) onClose();
      },
      onSettled: () => { deleting.current = false; },
    });
  }

  if (!rule) {
    let status: string = COPY.missing;
    if (pending) status = COPY.loading;
    if (failed) status = COPY.loadError;
    if (denied) status = COPY.denied;
    return renderDetail({ title: COPY.title, body: <p role="status" className="text-sm">{status}</p>, requestClose: close });
  }
  const body = <div className="flex flex-col gap-4 break-keep">
    <FieldList>
      <FieldRow label={COPY.department} inset="none">{rule.department}</FieldRow>
      <FieldRow label={COPY.group} inset="none">{rule.group_name}</FieldRow>
      <FieldRow label={COPY.scope} inset="none">{scope}</FieldRow>
      <FieldRow label={COPY.creator} inset="none">{creator}</FieldRow>
      <FieldRow label={COPY.createdAt} inset="none"><FeatureTimestamp at={rule.created_at} notation="summary" /></FieldRow>
    </FieldList>
    {isPending ? <p role="status">{COPY.groupLoading}</p> : null}
    {isError || (!isPending && !group) ? <div role="alert">{COPY.groupError} <Button size="sm" variant="secondary" onClick={() => void refetch()}>{COPY.retry}</Button></div> : null}
    {group ? <DepartmentRuleCapabilities capabilities={group.capabilities} declared={declared} /> : null}
    {writes.isError ? <p role="alert" className="text-sm text-text-danger-label">{mapUnknownError(writes.error, { lang }).message}</p> : null}
  </div>;
  const footer = <div className="flex flex-col gap-2">
    <p className="text-xs text-text-secondary">{COPY.removeNote}</p>
    <div className="flex justify-end gap-2">
      <Button size="toolbar" variant="secondary" disabled={writes.isPending} onClick={close}>{COPY.cancel}</Button>
      <Button size="toolbar" variant="destructive" disabled={writes.isPending || failed || pending || denied} onClick={() => remove(rule.id)}>{COPY.remove}</Button>
    </div>
  </div>;
  return renderDetail({ title: rule.department, body, footer, requestClose: close });
}
