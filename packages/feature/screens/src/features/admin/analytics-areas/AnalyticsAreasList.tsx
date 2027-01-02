import { GLOSSARY } from '../../../lib/copy/glossary';
import { ManagedSystemMark, OutlineBadge } from '../../../ui/index';
import {
  Button,
  Callout,
  Checkbox,
  Label,
  PanelSectionTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ap/ui';
import { Filter, Layers, Plus, Shield } from 'lucide-react';
import { RereadFailedNotice } from '../../../components/RereadFailedNotice';
import type { ListView } from '../../../lib/query/list-view';
import type * as React from 'react';
import { useRef } from 'react';

import type { ResolveActorsResponse } from '../../../lib/api/actors';
import type { AnalyticsAreaDto, ManagedSystemDto } from '../../../lib/api/registry-reads';
import { envelopeMessage } from '../lib/envelopeMessage.js';
import { ADMIN_LIST_FOCUS_FALLBACK_ID } from '../lib/restoreFocus.js';
import { scopeMark } from '../lib/scopeMark.js';
import { teamName } from './teamName.js';
import { useManagedSystemsList } from './useAnalyticsAreasQueries.js';

export function AnalyticsAreasFilter({
  includeArchived,
  managedSystemId,
  onIncludeArchivedChange,
  onManagedSystemIdChange,
}: {
  includeArchived: boolean;
  managedSystemId: string | undefined;
  onIncludeArchivedChange: (value: boolean) => void;
  onManagedSystemIdChange: (value: string | undefined) => void;
}) {
  const systemsQuery = useManagedSystemsList(includeArchived);
  const systems = systemsQuery.shown?.items ?? [];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="subtle" size="sm" data-testid="aa-filter-button">
          <Filter className="h-4 w-4" />
          {GLOSSARY.filter}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end">
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="aa-filter-managed-system">시스템</Label>
            <Select
              value={managedSystemId ?? 'all'}
              onValueChange={(value) =>
                onManagedSystemIdChange(value === 'all' ? undefined : value)
              }
            >
              <SelectTrigger id="aa-filter-managed-system" data-testid="aa-filter-managed-system">
                <SelectValue placeholder="전체" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">전체</SelectItem>
                {systems.map((system) => (
                  <SelectItem key={system.id} value={system.id}>
                    {system.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label
            className="flex items-center gap-2 text-sm text-text-primary"
            htmlFor="aa-filter-include-archived"
          >
            <Checkbox
              id="aa-filter-include-archived"
              checked={includeArchived}
              onCheckedChange={(checked) => onIncludeArchivedChange(checked === true)}
              data-testid="aa-filter-include-archived"
            />
            보관됨 포함
          </label>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function AnalyticsAreasCatalog({
  guardrailTitle,
  guardrailBody,
  view,
  canAddArea,
  renderedSystems,
  areasByMs,
  resolved,
  renderedAreaCount,
  onRowClick,
  onAddArea,
  onClearFilters,
  actions,
}: {
  guardrailTitle: string;
  guardrailBody: string;
  view: ListView;
  canAddArea: boolean;
  renderedSystems: ManagedSystemDto[];
  areasByMs: Map<string, AnalyticsAreaDto[]>;
  resolved: ResolveActorsResponse | undefined;
  renderedAreaCount: number;
  onRowClick: (area: AnalyticsAreaDto, trigger: HTMLElement) => void;
  onAddArea: (msId: string) => void;
  onClearFilters: () => void;
  actions: React.ReactNode;
}) {
  const catalogRef = useRef<HTMLElement>(null);
  const drawn = view.body === 'rows' || view.body === 'empty';
  return (
    <section ref={catalogRef} tabIndex={-1} className="space-y-6" data-testid="analytics-areas-catalog">
      <div data-testid="aa-guardrail-callout">
        <Callout tone="blue" icon={<Shield className="h-4 w-4" />} title={guardrailTitle}>
          {guardrailBody}
        </Callout>
      </div>

      <div>
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <PanelSectionTitle id={ADMIN_LIST_FOCUS_FALLBACK_ID} tabIndex={-1} className="mb-0">
            카탈로그
          </PanelSectionTitle>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {drawn && <span className="text-xs text-text-muted">
              분석 영역 {renderedAreaCount}개 · 시스템 {renderedSystems.length}개
            </span>}
            {actions}
          </div>
        </div>

        {view.notice && <div className="mb-3.5"><RereadFailedNotice failure={view.notice} detailRef={catalogRef} framed /></div>}
        {view.body === 'failed' && (
          <div className="flex items-center gap-2">
            <p role="alert" className="text-sm text-accent-danger" data-testid="aa-list-error">
              오류: {envelopeMessage(view.error)}
            </p>
            <Button size="sm" variant="secondary" onClick={view.retry}>다시 시도</Button>
          </div>
        )}
        {view.body === 'waiting' ? (
          <p className="text-sm text-text-muted">불러오는 중…</p>
        ) : !drawn ? null : view.body === 'empty' ? (
          <div
            className="rounded-md border border-border-subtle bg-surface-card p-8 text-center text-sm text-text-muted"
            data-testid="aa-empty-state"
          >
            등록된 시스템이 없습니다.
          </div>
        ) : renderedSystems.length === 0 ? (
          <div
            className="rounded-md border border-border-subtle bg-surface-card p-8 text-center text-sm text-text-muted"
            data-testid="aa-filter-empty-state"
          >
            <p>필터에 해당하는 시스템이 없습니다.</p>
            <Button
              variant="subtle"
              size="sm"
              className="mt-3"
              onClick={onClearFilters}
              data-testid="aa-clear-filters"
            >
              필터 해제
            </Button>
          </div>
        ) : (
          <div data-testid="aa-grouped-list" className="space-y-4">
            {renderedSystems.map((m) => (
              <GroupCard
                key={m.id}
                ms={m}
                areas={areasByMs.get(m.id) ?? []}
                resolved={resolved}
                onRowClick={onRowClick}
                onAddArea={() => onAddArea(m.id)}
                canAddArea={canAddArea}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function GroupCard({
  ms,
  areas,
  resolved,
  onRowClick,
  onAddArea,
  canAddArea,
}: {
  ms: ManagedSystemDto;
  areas: AnalyticsAreaDto[];
  resolved: ResolveActorsResponse | undefined;
  onRowClick: (a: AnalyticsAreaDto, trigger: HTMLElement) => void;
  onAddArea: () => void;
  canAddArea: boolean;
}) {
  const mark = scopeMark(ms.slug, ms.name);
  return (
    <div
      data-testid={`aa-group-${ms.id}`}
      className="overflow-hidden rounded-md border border-border-subtle bg-surface-card"
    >
      <div className="flex items-center gap-2.5 border-b border-border-subtle px-4 py-2.5">
        <ManagedSystemMark label={mark.label} color={mark.color} size={22} />
        <span className="text-sm font-semibold text-text-primary">{ms.name}</span>
        {ms.archived_at !== null ? <OutlineBadge>보관됨</OutlineBadge> : null}
        <span className="text-xs text-text-muted">· 분석 영역 {areas.length}개</span>
        <div className="flex-1" />
        <Button
          variant="subtle"
          size="sm"
          disabled={!canAddArea}
          onClick={onAddArea}
          data-testid={`aa-add-area-${ms.slug}`}
        >
          <Plus className="h-3 w-3" />
          분석 영역 생성
        </Button>
      </div>

      {areas.length === 0 ? (
        <div className="px-4 py-4 text-center text-xs text-text-muted">
          등록된 분석 영역이 없습니다.
        </div>
      ) : (
        areas.map((a, i) => {
          const lead = teamName(a, resolved);
          return (
            <div
              key={a.id}
              // a11y note (no ESLint counterpart; kept from the former Biome exception): the row holds a nested <button>; a <button> row would nest interactive content.
              role="button"
              tabIndex={0}
              data-testid={`aa-row-${a.slug}`}
              onClick={(e) => onRowClick(a, e.currentTarget)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onRowClick(a, e.currentTarget);
              }}
              className={`grid grid-cols-(--analytics-area-row-columns) w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-surface-canvas${
                i < areas.length - 1 ? ' border-b border-border-subtle' : ''
              }`}
              style={
                { '--analytics-area-row-columns': '1fr 1.2fr 0.8fr 100px' } as React.CSSProperties
              }
            >
              <span className="flex min-w-0 items-center gap-2">
                <Layers className="h-3 w-3 shrink-0 text-text-muted" />
                <span className="truncate font-medium text-text-primary">{a.name}</span>
                {a.archived_at !== null ? <OutlineBadge>보관됨</OutlineBadge> : null}
              </span>
              <span className="truncate font-mono text-xs text-text-muted">
                analytics-area/{a.slug}
              </span>
              <span className="truncate text-xs text-text-muted">
                리드: <span className="text-text-secondary">{lead ?? '—'}</span>
              </span>
              <div className="text-right">
                <Button
                  variant="subtle"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRowClick(a, e.currentTarget);
                  }}
                  data-testid={`aa-detail-${a.slug}`}
                  data-area-id={a.id}
                >
                  상세
                </Button>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
