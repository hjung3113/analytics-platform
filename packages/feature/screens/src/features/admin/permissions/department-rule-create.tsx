import { useId, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, FieldLabel, GROUPED_SELECTION_MESSAGES, GroupedSelectionList, Input, PanelSectionTitle, useImeEnterGuard } from '@ap/ui';
import { isCapability, isSensitiveCapability, type DeclaredCapabilityItem } from '@ap/feature-shared';
import { evaluateScopeTarget, PermissionScopeTargetFields, type PermissionScopeTargetDraft } from '../../../components/PermissionScopeTargetFields';
import { canAcceptAdminWrite } from '../../../lib/api/admin-read-denial';
import { declaredCapabilitiesKey, fetchDeclaredCapabilities } from '../../../lib/api/declared-capabilities';
import { createDepartmentRule, useDepartmentRuleWrite } from '../../../lib/api/department-rules';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { usePermissionGroups } from '../../../lib/api/permission-groups';
import { usePermissionScopeCandidates } from '../../../lib/api/permission-scope-candidates';
import { ApiError } from '../../../lib/api/types';
import { DEPARTMENT_RULE_TEXT } from '../../../lib/copy/department-rules';
import { GRANT_SCOPE_TEXT } from '../../../lib/copy/permission-scope';
import { managedSystemsCatalogQuery } from '../../../lib/cross-system/useManagedSystemNames';
import { useHostLang } from '../../../lib/host/host-seam';
import { DepartmentRuleCapabilities, type DrawerProps } from './department-rule-parts';
import { PermissionGrantScopeSelect } from './permission-grant-scope-selects';

const NO_SYSTEM = 'none';
const INITIAL_SCOPE: PermissionScopeTargetDraft = { kind: 'site_room', site: '', room: '' };
type RuleLang = keyof typeof DEPARTMENT_RULE_TEXT;

function groupRestriction(
  capabilities: readonly string[],
  declared: readonly DeclaredCapabilityItem[],
  copy: typeof DEPARTMENT_RULE_TEXT[RuleLang],
) {
  if (capabilities.includes('workspace.admin')) return copy.admin;
  if (capabilities.some(capability => isCapability(capability)
    ? isSensitiveCapability(capability)
    : declared.some(item => item.id === capability && item.sensitive))) return copy.sensitive;
  // A rule grants a declared capability workspace-wide only, so one granted per Site or process cannot be linked.
  if (capabilities.some(capability => !isCapability(capability)
    && !declared.some(item => item.id === capability && item.grant_scope !== 'site_room'))) return copy.unavailable;
  return undefined;
}

/** Usable groups first, restricted ones (with their reason) after, each keeping the server order (owner V2). */
function groupChoices(
  groups: readonly { id: string; name: string; capabilities: readonly string[] }[],
  declared: readonly DeclaredCapabilityItem[],
  copy: typeof DEPARTMENT_RULE_TEXT[RuleLang],
) {
  const items = groups.map(group => {
    const reason = groupRestriction(group.capabilities, declared, copy);
    return { id: group.id, label: group.name, ...(reason ? { disabledReason: reason } : {}) };
  });
  return [...items.filter(item => !item.disabledReason), ...items.filter(item => item.disabledReason)];
}

function createError(error: unknown, lang: RuleLang) {
  const copy = DEPARTMENT_RULE_TEXT[lang];
  if (!(error instanceof ApiError) || error.code !== 'validation.failed') return mapUnknownError(error, { lang }).message;
  const fields = error.detail?.fields;
  if (Array.isArray(fields)) {
    for (const field of fields) {
      if (!Array.isArray(field?.path)) continue;
      if (field.path[0] === 'department' && field.code === 'duplicate') return copy.duplicate;
      if (field.path[0] !== 'permission_group_id') continue;
      switch (field.code) {
        case 'forbidden_workspace_admin': return copy.admin;
        case 'sensitive_capability': return copy.sensitive;
        case 'unsupported_site_room_capability':
        case 'unknown_capability': return copy.unavailable;
      }
    }
    const names: unknown[] = fields.flatMap(field => Array.isArray(field?.path) ? field.path.slice(0, 1) : []);
    if (names.some(name => name === 'scope_kind' || name === 'scope_site' || name === 'scope_room' || name === 'managed_system_id')) return copy.invalidScope;
    if (names.includes('permission_group_id')) return copy.invalidGroup;
    if (names.includes('department')) return copy.departmentInvalid;
  }
  return mapUnknownError(error, { lang }).message;
}

export function DepartmentRuleCreate({ onClose, renderDetail }: DrawerProps) {
  const lang = useHostLang();
  const COPY = DEPARTMENT_RULE_TEXT[lang];
  const scopeCopy = GRANT_SCOPE_TEXT[lang];
  const siteScopeChoices = [
    { value: 'site_room', label: scopeCopy.kindSiteRoom },
    { value: 'site', label: COPY.site },
  ] as const;
  const client = useQueryClient();
  const id = useId();
  const ime = useImeEnterGuard();
  const [department, setDepartment] = useState('');
  const [departmentError, setDepartmentError] = useState<string>();
  const [groupId, setGroupId] = useState<string | null>(null);
  const [groupError, setGroupError] = useState(false);
  const [system, setSystem] = useState(NO_SYSTEM);
  const [systemError, setSystemError] = useState(false);
  const [scope, setScope] = useState(INITIAL_SCOPE);
  const [scopeError, setScopeError] = useState<'site' | 'room' | null>(null);
  const groups = usePermissionGroups({ kind: 'operator' });
  const declared = useQuery({ queryKey: declaredCapabilitiesKey, queryFn: ({ signal }) => fetchDeclaredCapabilities(signal), retry: false });
  const systems = useQuery(managedSystemsCatalogQuery());
  const operatorGroups = (groups.data ?? []).filter(group => group.kind === 'operator');
  const selected = operatorGroups.find(group => group.id === groupId);
  const capabilities = selected?.capabilities ?? [];
  const hasSiteScope = capabilities.includes('scope.read');
  const scopeCandidates = usePermissionScopeCandidates('scope.read', hasSiteScope);
  const scopeTarget = hasSiteScope ? evaluateScopeTarget(scopeCandidates, scope, 'grant', { copy: scopeCopy }) : null;
  const missingScope = scopeTarget?.kind === 'missing-site' ? 'site' : scopeTarget?.kind === 'missing-room' ? 'room' : null;
  const scopeBlocked = scopeTarget !== null && scopeTarget.kind !== 'ready' && missingScope === null;
  const hasSystemScope = capabilities.some(capability => capability !== 'scope.read');
  const activeSystems = (systems.data?.items ?? []).filter(item => item.archived_at === null);
  const writes = useDepartmentRuleWrite(createDepartmentRule);
  const groupReady = groups.isSuccess && declared.isSuccess;
  // With no group the rule can link to, saving can only fail; say why next to the disabled button.
  const noGroupNotice = !groupReady ? null
    : operatorGroups.length === 0 ? COPY.groupEmpty
      : operatorGroups.every(group => groupRestriction(group.capabilities, declared.data, COPY) !== undefined) ? COPY.groupNoneUsable
        : null;
  const isPending = writes.isPending;

  function selectGroup(nextId: string) {
    setGroupId(nextId);
    setGroupError(false);
    setSystem(NO_SYSTEM);
    setSystemError(false);
    setScope(INITIAL_SCOPE);
    setScopeError(null);
    writes.reset();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending || !groupReady) return;
    const name = department.trim();
    const nameError = !name ? COPY.departmentRequired : undefined;
    const invalidName = name.includes('\u0000') ? COPY.departmentInvalid : nameError;
    const missingGroup = !selected || groupRestriction(capabilities, declared.data, COPY) !== undefined;
    setDepartmentError(invalidName);
    setGroupError(missingGroup);
    // A catalog refresh can archive the chosen system; keep the draft and ask for an explicit choice.
    const systemGone = hasSystemScope && systems.isSuccess && system !== NO_SYSTEM && !activeSystems.some(item => item.id === system);
    setScopeError(missingScope);
    setSystemError(systemGone);
    if (invalidName || missingGroup || (scopeTarget !== null && scopeTarget.kind !== 'ready') || systemGone) return;
    if (hasSystemScope && !systems.isSuccess) return;
    writes.mutate({
      department: name,
      permission_group_id: selected.id,
      scope_kind: scopeTarget?.draft.kind ?? 'managed_system',
      managed_system_id: hasSystemScope && system !== NO_SYSTEM ? system : null,
      scope_site: scopeTarget?.draft.site ?? null,
      scope_room: scopeTarget?.draft.kind === 'site_room' ? scopeTarget.draft.room : null,
    }, {
      onSuccess: (_result, _args, boundary) => {
        if (canAcceptAdminWrite(client, boundary)) onClose();
      },
    });
  }

  const body = (
    <form id={id} onSubmit={submit} noValidate onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="flex flex-col gap-4 break-keep">
      <div className="flex flex-col gap-2">
        <FieldLabel htmlFor={`${id}-department`} required requiredMark="text" requiredText={scopeCopy.requiredText}>
          <span id={`${id}-department-label`}>{COPY.department}</span>
        </FieldLabel>
        <Input id={`${id}-department`} value={department} disabled={isPending}
          aria-labelledby={`${id}-department-label`}
          aria-required="true"
          aria-invalid={departmentError !== undefined}
          aria-describedby={departmentError ? `${id}-department-error` : undefined}
          onChange={event => { setDepartment(event.target.value); setDepartmentError(undefined); writes.reset(); }} />
        {departmentError ? <p id={`${id}-department-error`} role="alert" className="text-xs text-text-danger-label">{departmentError}</p> : null}
      </div>
      {groups.isError || declared.isError ? <div role="alert">{COPY.groupError} <Button type="button" variant="secondary" size="sm" onClick={() => {
        if (groups.isError) void groups.refetch();
        if (declared.isError) void declared.refetch();
      }}>{COPY.retry}</Button></div> : null}
      {groups.isPending || declared.isPending ? <p role="status">{COPY.groupLoading}</p> : null}
      {noGroupNotice ? <p id={`${id}-no-group`}>{noGroupNotice}</p> : null}
      {groupReady && operatorGroups.length > 0 ? (
        <fieldset disabled={isPending}>
          <GroupedSelectionList mode="single" header="field" density="compact" aria-label={COPY.group} required
            messages={GROUPED_SELECTION_MESSAGES[lang]}
            aria-invalid={groupError} aria-describedby={groupError ? `${id}-group-error` : undefined}
            groups={[{ id: 'operator', label: COPY.group, items: groupChoices(operatorGroups, declared.data, COPY) }]}
            value={groupId} onChange={selectGroup} />
          {groupError ? <p id={`${id}-group-error`} role="alert" className="text-xs text-text-danger-label">{COPY.groupRequired}</p> : null}
        </fieldset>
      ) : null}
      {selected ? (
        <section className="flex flex-col gap-2">
          <PanelSectionTitle>{COPY.scope}</PanelSectionTitle>
          <div className="grid grid-cols-2 gap-3">
            {hasSystemScope ? <PermissionGrantScopeSelect label={COPY.system} value={system}
              choices={[{ value: NO_SYSTEM, label: COPY.none }, ...activeSystems.map(item => ({ value: item.id, label: item.name }))]}
              disabled={isPending || !systems.isSuccess} error={systemError ? COPY.systemGone : undefined}
              onChange={next => { setSystem(next); setSystemError(false); writes.reset(); }} /> : null}
            {hasSiteScope ? <PermissionGrantScopeSelect label={COPY.siteScope} value={scope.kind} choices={siteScopeChoices}
              disabled={isPending} onChange={kind => { setScope({ ...INITIAL_SCOPE, kind }); setScopeError(null); writes.reset(); }} /> : null}
          </div>
          {hasSystemScope && systems.isError ? <div role="alert">{COPY.systemError} <Button type="button" variant="secondary" size="sm" onClick={() => void systems.refetch()}>{COPY.retry}</Button></div> : null}
          {scopeTarget !== null ? <PermissionScopeTargetFields idPrefix={id} target={scopeTarget} refetch={scopeCandidates.refetch}
            onChange={next => { setScope(next); setScopeError(null); writes.reset(); }} disabled={isPending}
            siteError={scopeError === 'site' ? scopeCopy.siteMissing : null}
            roomError={scopeError === 'room' ? scopeCopy.roomMissing : null} /> : null}
        </section>
      ) : null}
      {selected ? <DepartmentRuleCapabilities capabilities={capabilities} declared={declared.data ?? []} /> : null}
      {writes.isError ? <p role="alert" className="text-sm text-text-danger-label">{createError(writes.error, lang)}</p> : null}
    </form>
  );
  const footer = <>
    {scopeTarget?.kind === 'checking' ? <p id={`${id}-status`} className="text-xs text-text-muted">{scopeTarget.notice}</p> : null}
    <div className="flex justify-end gap-2">
      <Button size="toolbar" variant="secondary" disabled={isPending} onClick={onClose}>{COPY.cancel}</Button>
      <Button size="toolbar" type="submit" form={id}
        aria-describedby={noGroupNotice ? `${id}-no-group` : scopeBlocked ? `${id}-status` : undefined}
        disabled={isPending || !groupReady || noGroupNotice !== null || scopeBlocked || (hasSystemScope && !systems.isSuccess)}>{COPY.save}</Button>
    </div>
  </>;
  return renderDetail({ title: COPY.add, body, footer, requestClose: () => { if (!isPending) onClose(); } });
}
