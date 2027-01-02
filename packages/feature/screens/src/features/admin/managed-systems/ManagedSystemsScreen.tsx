import { withdrawsRecord } from '../../../lib/query/refused-read';
import { readableActorLabel } from '../../../lib/cross-system/actor-labels';
// /admin/managed-systems — Managed System Registry (issue #87).
//
// Rebuilt from the raw HTML-table CRUD harness to the design prototype
// (docs/design/history/feedbackops-prototype/screen-admin.jsx → AdminScreen). Live API data only;
// the prototype's window globals / synthetic data are not ported (AGENTS.md
// → UI Authority). Maps the prototype's dark-token components to the
// real src/ui light-token components (FO ADR-0021 / Pack 17).
//
// Prototype-silent deviations recorded in the PR/commit body:
//   1. scope-mark color/mark — derived deterministically from slug+name via
//      features/admin/lib/scopeMark (the API has no color column).
//   2. Default owner — resolved via GET /actors/resolve (#87 new endpoint);
//      the prototype hard-codes a single user.

import { ManagedSystemMark, OutlineBadge } from '../../../ui/index';
import {
  Button,
  Callout,
  Checkbox,
  PageShell,
  Popover,
  PopoverContent,
  PopoverTrigger,
  UserChip,
} from '@ap/ui';
import { ArrowRight, Filter, Plus, Shield } from 'lucide-react';
import type * as React from 'react';
import { useRef, useState } from 'react';

import { RereadFailedNotice } from '../../../components/RereadFailedNotice';
import { listView } from '../../../lib/query/list-view';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { MANAGED_SYSTEM_COPY } from '../../../lib/copy/managed-systems';
import { useFeatureTime } from '../../../components/FeatureTimestamp';
import { HostLink, useHostSeam } from '../../../lib/host/host-seam';
import { HostPrimaryAction } from '../../../lib/host/HostPrimaryAction';
import type { ResolveActorsResponse } from '../../../lib/api/actors';
import {
  type AnalyticsAreaDto,
  type ManagedSystemDto,
  fetchManagedSystems,
} from '../../../lib/api/registry-reads';
import { envelopeMessage } from '../lib/envelopeMessage.js';
import {
  ADMIN_LIST_FOCUS_FALLBACK_ID,
  restoreFocus,
  useRestoreFocusAfterRefetch,
} from '../lib/restoreFocus.js';
import { scopeMark } from '../lib/scopeMark.js';
import { PermissionGate } from '../permissions/permission-gate.js';

import { EditDialog, RegisterDialog } from './ManagedSystemsDialogs.js';
import { useManagedSystemsRegistry, useManagedSystemsRequestsCount } from './useManagedSystemsRegistry.js';
import { useSaveFrame } from '../../../lib/query/use-save-frame';

const SUBTITLE =
  '시스템은 권한과 집계의 기준 단위입니다. 기본 담당자·검토자, 분석 영역 매핑, 활성 상태를 관리합니다.';

export function ManagedSystemsAdminPage() {
  const { hostOwnsTitle } = useHostSeam();
  const [registerOpen, setRegisterOpen] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  // Only the count observer stays mounted while the gate rechecks authority; the other registry reads live in the body.
  const requestsCount = useManagedSystemsRequestsCount();
  const registerAction = (
    <PermissionGate capability="workspace.admin" fallback={null} loading={null}>
      <HostPrimaryAction>
        <Button variant="primary" size="sm" onClick={() => setRegisterOpen(true)} data-testid="ms-register-button">
          <Plus className="h-4 w-4" />
          시스템 등록
        </Button>
      </HostPrimaryAction>
    </PermissionGate>
  );
  return (
    <PageShell
      {...(hostOwnsTitle ? {} : { header: { title: '시스템', subtitle: SUBTITLE, actions: registerAction } })}
    >
      <PermissionGate capability="workspace.admin">
        <ManagedSystemsBody
          includeArchived={includeArchived}
          requestsCount={requestsCount}
          registerOpen={registerOpen}
          setRegisterOpen={setRegisterOpen}
          actions={<>
            <ManagedSystemsFilter includeArchived={includeArchived} onIncludeArchivedChange={setIncludeArchived} />
            {hostOwnsTitle ? registerAction : null}
          </>}
        />
      </PermissionGate>
    </PageShell>
  );
}

function ManagedSystemsBody({
  includeArchived,
  requestsCount,
  registerOpen,
  setRegisterOpen,
  actions,
}: {
  includeArchived: boolean;
  requestsCount: number | undefined;
  registerOpen: boolean;
  setRegisterOpen: (v: boolean) => void;
  actions: React.ReactNode;
}) {
  const { canLink } = useHostSeam();
  const time = useFeatureTime();
  const [editTarget, setEditTarget] = useState<ManagedSystemDto | null>(null);
  // Row control that opened the settings dialog; focus returns here when it closes.
  const editTrigger = useRef<HTMLElement | null>(null);
  const skipFocusRestore = useRef(false);
  function openSettings(target: ManagedSystemDto, trigger: HTMLElement) {
    editTrigger.current = trigger;
    skipFocusRestore.current = false;
    setEditTarget(target);
  }
  // Archived rows cannot be restored (FO ADR-0019 §A: archived rows are immutable).
  // The designed remedy for "archived by mistake" is re-registering the same
  // slug (FO ADR-0017), so Configure hands the archived row's fields to Register.
  const [reregisterFrom, setReregisterFrom] = useState<ManagedSystemDto | null>(null);

  const {
    systems,
    areasByMs,
    renderedAreaCount,
    resolved,
    actorsPending,
    listKey,
    listQuery,
    diagnosticsQuery,
    invalidate,
    refreshRegistration,
  } = useManagedSystemsRegistry(includeArchived);
  const view = listView({ reads: [listQuery], rows: systems.length });
  const registryRef = useRef<HTMLDivElement>(null);
  const registration = useSaveFrame<undefined>();
  const registering = registration.on({ queryKey: listKey, data: listQuery.data });
  const shownEditTarget = systems.find((system) => system.id === editTarget?.id);
  const confirmedEditTarget = listQuery.isSuccess ? shownEditTarget : undefined;
  const armFocusFallback = useRestoreFocusAfterRefetch(listQuery.isFetching);
  if (editTarget && withdrawsRecord(listQuery.error)) setEditTarget(null);

  return (
    <section className="space-y-8">
      {/* ── Registry ──────────────────────────────────────────────── */}
      <div ref={registryRef} tabIndex={-1} className="outline-hidden">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <h3
            id={ADMIN_LIST_FOCUS_FALLBACK_ID}
            tabIndex={-1}
            className="text-xs font-semibold uppercase tracking-wide text-text-muted outline-hidden"
          >
            레지스트리
          </h3>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="text-xs text-text-muted">
              시스템 {systems.length}개 · 분석 영역 {renderedAreaCount}개
            </span>
            {actions}
          </div>
        </div>

        {view.notice && <div className="mb-3.5"><RereadFailedNotice failure={view.notice} detailRef={registryRef} framed /></div>}
        {view.body === 'waiting' && <p className="text-sm text-text-muted">불러오는 중…</p>}
        {view.body === 'failed' && (
          <p className="text-sm text-accent-danger" data-testid="ms-list-error">
            오류: {envelopeMessage(view.error)}
            <Button variant="subtle" size="sm" onClick={view.retry}>
              {MANAGED_SYSTEM_COPY.retry}
            </Button>
          </p>
        )}
        {view.body === 'empty' ? (
          <div
            className="rounded-md border border-border-subtle bg-surface-card p-8 text-center text-sm text-text-muted"
            data-testid="ms-empty-state"
          >
            등록된 시스템이 없습니다.
          </div>
        ) : view.body === 'rows' && (
          <div
            data-testid="managed-systems-registry"
            className="overflow-hidden rounded-md border border-border-subtle bg-surface-card"
          >
            {systems.map((m, i) => (
              <RegistryRow
                key={m.id}
                row={m}
                areas={areasByMs.get(m.id) ?? []}
                resolved={resolved}
                actorsPending={actorsPending}
                last={i === systems.length - 1}
                warning={Boolean(
                  diagnosticsQuery.data?.items.some((item) => item.managed_system_id === m.id),
                )}
                canConfigure={listQuery.isSuccess}
                onConfigure={(trigger) => openSettings(m, trigger)}
              />
            ))}
          </div>
        )}
      </div>

      {diagnosticsQuery.isPending ? (
        <output className="block text-sm text-text-muted">
          {MANAGED_SYSTEM_COPY.diagnosticsLoading}
        </output>
      ) : null}
      {diagnosticsQuery.isError && (
        <Callout
          tone="red"
          title={MANAGED_SYSTEM_COPY.diagnostics}
          action={
            <Button variant="subtle" size="sm" onClick={() => void diagnosticsQuery.refetch()}>
              {MANAGED_SYSTEM_COPY.retry}
            </Button>
          }
        >
          <p role="alert">{MANAGED_SYSTEM_COPY.diagnosticsError}</p>
        </Callout>
      )}
      {diagnosticsQuery.data && diagnosticsQuery.data.items.length > 0 && (
        <Callout tone="amber" title={MANAGED_SYSTEM_COPY.diagnostics}>
          <p className="mb-2">{MANAGED_SYSTEM_COPY.diagnosticsHint}</p>
          <ul className="flex flex-col gap-2">
            {diagnosticsQuery.data.items.map((warning) => {
              const target = systems.find((system) => system.id === warning.managed_system_id);
              // Names are not unique (FO ADR-0017); the slug tells same-name systems apart.
              const systemLabel = target
                ? systems.some((system) => system.id !== target.id && system.name === target.name)
                  ? `${target.name} (${target.slug})`
                  : target.name
                : '시스템';
              return (
                <li
                  key={`${warning.managed_system_id}-${warning.workflow}-${warning.rule}-${warning.category}-${warning.origin}`}
                >
                  {systemLabel}
                  {' · '}
                  {warning.origin === 'configuration' ? (
                    MANAGED_SYSTEM_COPY.roles[warning.responsibility]
                  ) : (
                    <>
                      {MANAGED_SYSTEM_COPY.workflows[warning.workflow]}
                      {' · '}
                      {MANAGED_SYSTEM_COPY.rules[warning.rule]}
                    </>
                  )}
                  {' · '}
                  <span>{MANAGED_SYSTEM_COPY.categories[warning.category]}</span>
                  {' · '}
                  <span>
                    {warning.origin === 'configuration'
                      ? MANAGED_SYSTEM_COPY.currentConfiguration
                      : `${MANAGED_SYSTEM_COPY.creationFailure(warning.count)} · ${MANAGED_SYSTEM_COPY.lastFailure} ${time.summary(warning.last_failed_at)}`}
                  </span>{' '}
                  <Button
                    variant="subtle"
                    size="sm"
                    onClick={(event) => {
                      if (target) openSettings(target, event.currentTarget);
                    }}
                    disabled={!target || !listQuery.isSuccess || !diagnosticsQuery.isSuccess}
                    aria-label={`${systemLabel} 설정 열기`}
                  >
                    설정
                  </Button>
                </li>
              );
            })}
          </ul>
        </Callout>
      )}

      {/* ── Permission requests ───────────────────────────────────── */}
      <div>
        <div className="mb-3.5 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
            권한 요청
          </h3>
          {canLink('/admin/permissions/requests') ? (
            <Button variant="primary" size="sm" asChild>
              <HostLink to="/admin/permissions/requests" data-testid="ms-open-review-console">
                <ArrowRight className="h-3 w-3" />
                검토 콘솔 열기
              </HostLink>
            </Button>
          ) : null}
        </div>
        {requestsCount === undefined ? null : (
          <div className="flex items-center gap-3.5 rounded-md border border-border-subtle bg-surface-card p-4">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent-warn/10 text-accent-warn">
              <Shield className="h-4 w-4" />
            </span>
            <div className="flex flex-1 flex-col gap-0.5">
              <div
                className="text-base font-semibold text-text-primary"
                data-testid="ms-requests-count"
              >
                결정 대기 중인 요청 {requestsCount}건
              </div>
              <span className="text-xs text-text-muted">
                검토 중 · 추가 정보 필요 · 고위험 · 직접 승인까지 검토 콘솔에서 확인합니다.
              </span>
            </div>
          </div>
        )}
      </div>

      <RegisterDialog
        key={reregisterFrom?.id ?? 'blank'}
        open={registerOpen}
        prefill={reregisterFrom}
        isBlocked={(slug) => registering.some(({ id }) => id === slug)}
        begin={(slug) => registration.begin(slug, undefined)}
        refresh={refreshRegistration}
        onOpenChange={(open) => {
          setRegisterOpen(open);
          if (!open) setReregisterFrom(null);
        }}
      />
      <EditDialog
        confirmedTarget={confirmedEditTarget}
        target={shownEditTarget ?? editTarget}
        resolvedActors={resolved?.actors}
        actorsPending={actorsPending}
        onOpenChange={(open) => {
          if (!open) setEditTarget(null);
        }}
        onCloseAutoFocus={(event) => {
          if (skipFocusRestore.current) return;
          event.preventDefault();
          restoreFocus(editTrigger.current);
        }}
        onReregister={(target) => {
          skipFocusRestore.current = true;
          setEditTarget(null);
          setReregisterFrom(target);
          setRegisterOpen(true);
        }}
        onStale={async (targetId) => {
          const fresh = await listQuery.refetch();
          if (fresh.isError) return undefined;
          const updated = fresh.data?.items.find((s) => s.id === targetId);
          if (updated) return updated;
          if (!includeArchived) {
            const withArchived = await fetchManagedSystems({ includeArchived: true });
            return withArchived.items.find((s) => s.id === targetId);
          }
          return undefined;
        }}
        onSaved={async () => {
          setEditTarget(null);
          await invalidate();
          // An archived row can drop out of the list once it refetches.
          armFocusFallback(editTrigger.current);
        }}
      />
    </section>
  );
}

function ManagedSystemsFilter({
  includeArchived,
  onIncludeArchivedChange,
}: {
  includeArchived: boolean;
  onIncludeArchivedChange: (value: boolean) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="subtle" size="sm" data-testid="ms-filter-button">
          <Filter className="h-4 w-4" />
          {GLOSSARY.filter}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end">
        <label
          className="flex items-center gap-2 text-sm text-text-primary"
          htmlFor="ms-filter-include-archived"
        >
          <Checkbox
            id="ms-filter-include-archived"
            checked={includeArchived}
            onCheckedChange={(checked) => onIncludeArchivedChange(checked === true)}
            data-testid="ms-filter-include-archived"
          />
          보관됨 포함
        </label>
      </PopoverContent>
    </Popover>
  );
}

function defaultAssigneeName(
  actorId: string | null | undefined,
  teamId: string | null | undefined,
  resolved: ResolveActorsResponse | undefined,
): string | undefined {
  if (actorId) {
    const actor = resolved?.actors.find((entry) => entry.id === actorId);
    return actor ? readableActorLabel(actor) : undefined;
  }
  return resolved?.teams.find((team) => team.id === teamId)?.name;
}

function RegistryRow({
  row,
  areas,
  resolved,
  actorsPending,
  last,
  warning,
  canConfigure,
  onConfigure,
}: {
  row: ManagedSystemDto;
  areas: AnalyticsAreaDto[];
  resolved: ResolveActorsResponse | undefined;
  actorsPending: boolean;
  last: boolean;
  warning: boolean;
  canConfigure: boolean;
  onConfigure: (trigger: HTMLElement) => void;
}) {
  const mark = scopeMark(row.slug, row.name);
  const owner = defaultAssigneeName(row.default_owner_actor_id, row.default_owner_team_id, resolved);
  const reviewer = defaultAssigneeName(row.default_reviewer_actor_id, row.default_reviewer_team_id, resolved);
  return (
    <div
      data-testid={`managed-system-row-${row.slug}`}
      className={`grid grid-cols-(--managed-system-row-columns) items-center gap-3 px-4 py-3${last ? '' : ' border-b border-border-subtle'}`}
      style={
        { '--managed-system-row-columns': '40px 1.2fr 1.6fr 1.5fr 110px' } as React.CSSProperties
      }
    >
      <ManagedSystemMark label={mark.label} color={mark.color} size={28} />
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <div className="truncate text-sm font-medium text-text-primary">{row.name}</div>
          {row.archived_at !== null ? <OutlineBadge>보관됨</OutlineBadge> : null}
          {warning ? <OutlineBadge>{MANAGED_SYSTEM_COPY.rowWarning}</OutlineBadge> : null}
        </div>
        <div className="truncate font-mono text-xs text-text-muted">managed-system/{row.slug}</div>
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs text-text-muted">기본 담당자</span>
          {row.default_owner_actor_id === null && row.default_owner_team_id === null ? (
            <span className="text-xs text-text-muted">(미지정)</span>
          ) : (
            <UserChip user={owner ? { display_name: owner } : null} pending={Boolean(row.default_owner_actor_id) && actorsPending} size="sm" />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs text-text-muted">{MANAGED_SYSTEM_COPY.reviewer}</span>
          {!row.default_reviewer_actor_id && !row.default_reviewer_team_id ? (
            <span className="text-xs text-text-muted">(미지정)</span>
          ) : (
            <UserChip user={reviewer ? { display_name: reviewer } : null} pending={Boolean(row.default_reviewer_actor_id) && actorsPending} size="sm" />
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {areas.map((a) => (
          <OutlineBadge key={a.id}>
            {a.name}
            {a.archived_at !== null ? ' · 보관됨' : ''}
          </OutlineBadge>
        ))}
      </div>
      <div className="text-right">
        <Button
          variant="subtle"
          size="sm"
          disabled={!canConfigure}
          onClick={(event) => onConfigure(event.currentTarget)}
          aria-label={`${row.name} 설정`}
          data-testid={`ms-configure-${row.slug}`}
        >
          설정
        </Button>
      </div>
    </div>
  );
}
