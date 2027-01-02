import { rereadFailure } from '../../../components/RereadFailedNotice';
import { type ListRead, listView } from '../../../lib/query/list-view';
import type { ReadResult } from '../../../lib/query/use-read';
import { withdrawsRecord } from '../../../lib/query/refused-read';
import type { PickerOption } from '../../../ui/index';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';
import type { AnalyticsAreaDto, ManagedSystemDto } from '../../../lib/api/registry-reads';
import { groupAreasByMs } from '../lib/groupAreasByMs.js';
import { restoreFocus, useRestoreFocusAfterRefetch } from '../lib/restoreFocus.js';
import { AnalyticsAreaSlideOver, buildAnalyticsAreaDetailParts } from './AnalyticsAreaDetail.js';
import { EditDialog, RegisterDialog } from './AnalyticsAreaDialogs.js';
import { AnalyticsAreasCatalog } from './AnalyticsAreasList.js';
import { validateAnalyticsAreasSearch } from './search.js';
import {
  invalidateAnalyticsAreas,
  useAnalyticsAreaTeams,
  useAnalyticsAreasList,
  useManagedSystemsList,
} from './useAnalyticsAreasQueries.js';

const asListRead = ({ shown, failed, rereadFailed, error, isFetching, errorUpdateCount, refetch }: ReadResult<unknown>): ListRead =>
  ({ data: shown, isError: failed || rereadFailed, error, isFetching, errorUpdateCount, refetch });

export function AnalyticsAreasBody({
  includeArchived,
  managedSystemId,
  selectedId,
  onClearFilters,
  renderDetail,
  titleInHeader,
  registerCtx,
  setRegisterCtx,
  guardrailTitle,
  guardrailBody,
  actions,
}: {
  includeArchived: boolean;
  managedSystemId: string | undefined;
  selectedId: string | undefined;
  onClearFilters: () => void;
  renderDetail?: ((parts: ClosableDetailParts) => ReactNode) | undefined;
  /** The host's drawer header already shows the area name; the detail body omits its title block (#1168 C-1). */
  titleInHeader?: boolean;
  registerCtx: { open: boolean; msId: string | null };
  setRegisterCtx: (v: { open: boolean; msId: string | null }) => void;
  guardrailTitle: string;
  guardrailBody: string;
  actions: ReactNode;
}) {
  const qc = useQueryClient();
  const { write } = useHostSearchWriter('/admin/analytics-areas', validateAnalyticsAreasSearch);
  const [editTarget, setEditTarget] = useState<AnalyticsAreaDto | null>(null);
  // Row control that opened the detail drawer and, from it, the edit dialog.
  const rowTrigger = useRef<HTMLElement | null>(null);

  const msQuery = useManagedSystemsList(includeArchived);
  const aaQuery = useAnalyticsAreasList(managedSystemId, includeArchived);

  const confirmedEditTarget = editTarget && aaQuery.confirmed !== undefined
    ? aaQuery.confirmed.items.find(area => area.id === editTarget.id)
    : undefined;
  const editReadFailure = rereadFailure(aaQuery);
  const registerReadFailure = rereadFailure(msQuery);
  if (editTarget && withdrawsRecord(aaQuery.error)) setEditTarget(null);

  const systems = useMemo(() => msQuery.shown?.items ?? [], [msQuery.shown]);
  const renderedSystems = useMemo(
    () => (managedSystemId ? systems.filter((system) => system.id === managedSystemId) : systems),
    [managedSystemId, systems],
  );
  const armFocusFallback = useRestoreFocusAfterRefetch(aaQuery.isFetching || msQuery.isFetching);
  const areas = useMemo(() => aaQuery.shown?.items ?? [], [aaQuery.shown]);
  // The open detail is derived from the URL `selected` + the loaded list.
  const detail = useMemo(
    () => (selectedId === undefined ? null : (areas.find((a) => a.id === selectedId) ?? null)),
    [areas, selectedId],
  );

  function selectArea(id: string, trigger: HTMLElement): void {
    rowTrigger.current = trigger;
    write((prev) => ({ ...prev, selected: id }));
  }

  function closeDetail(): void {
    write(({ selected: _selected, ...rest }) => rest);
  }

  function requestCloseDetail(): void {
    const detailButton = detail
      ? document.querySelector<HTMLButtonElement>(`button[data-area-id="${CSS.escape(detail.id)}"]`)
      : null;
    restoreFocus(detailButton ?? rowTrigger.current);
    closeDetail();
  }

  // Stale/invalid `selected` (archived, deleted, or filtered away): once the
  // list has loaded, replace-drop it so Back is not trapped in the invalid URL.
  // While loading the selection is kept.
  useEffect(() => {
    if (aaQuery.confirmed === undefined) return;
    if (selectedId !== undefined && !areas.some((a) => a.id === selectedId)) {
      write(({ selected: _selected, ...rest }) => rest, { replace: true });
    }
  }, [aaQuery.confirmed, areas, selectedId, write]);

  const areasByMs = useMemo(() => groupAreasByMs(areas, includeArchived), [areas, includeArchived]);
  const renderedAreaCount = useMemo(
    () =>
      renderedSystems.reduce((count, system) => count + (areasByMs.get(system.id)?.length ?? 0), 0),
    [areasByMs, renderedSystems],
  );
  const msById = useMemo(
    () => new Map<string, ManagedSystemDto>(systems.map((m) => [m.id, m])),
    [systems],
  );

  const teamIds = useMemo(
    () => [...new Set(areas.map((a) => a.owner_team_id).filter((v): v is string => !!v))],
    [areas],
  );
  const resolveQuery = useAnalyticsAreaTeams(teamIds);

  const msOptions: PickerOption[] = systems
    .filter((m) => includeArchived || m.archived_at === null)
    .map((m) => ({ id: m.id, label: m.name, slug: m.slug }));

  async function invalidate() {
    await invalidateAnalyticsAreas(qc);
  }

  // A system without its areas would say that it has none, so there are no rows before both reads answered.
  const catalog = listView({ reads: [asListRead(msQuery), asListRead(aaQuery)], rows: aaQuery.shown ? systems.length : 0 });

  return (
    <>
      <AnalyticsAreasCatalog
        guardrailTitle={guardrailTitle}
        guardrailBody={guardrailBody}
        actions={actions}
        view={catalog}
        canAddArea={msQuery.confirmed !== undefined && aaQuery.confirmed !== undefined}
        renderedSystems={renderedSystems}
        areasByMs={areasByMs}
        resolved={resolveQuery.shown}
        renderedAreaCount={renderedAreaCount}
        onRowClick={(a, trigger) => selectArea(a.id, trigger)}
        onAddArea={(msId) => setRegisterCtx({ open: true, msId })}
        onClearFilters={onClearFilters}
      />

      <RegisterDialog
        ctx={registerCtx}
        msOptions={msOptions}
        canWrite={msQuery.confirmed !== undefined}
        readFailure={registerReadFailure}
        onOpenChange={(open) => setRegisterCtx({ open, msId: open ? registerCtx.msId : null })}
        onSaved={async () => {
          setRegisterCtx({ open: false, msId: null });
          await invalidate();
        }}
      />

      {renderDetail && detail
        ? renderDetail(
            buildAnalyticsAreaDetailParts({
              area: detail,
              ms: msById.get(detail.managed_system_id) ?? null,
              resolved: resolveQuery.shown,
              ...(titleInHeader ? { titleInHeader } : {}),
              onClose: requestCloseDetail,
              canEdit: aaQuery.confirmed !== undefined,
              onEdit: (area) => {
                if (aaQuery.confirmed === undefined) return;
                closeDetail();
                setEditTarget(area);
              },
            }),
          )
        : null}

      {!renderDetail ? (
        <AnalyticsAreaSlideOver
          area={detail}
          ms={detail ? (msById.get(detail.managed_system_id) ?? null) : null}
          resolved={resolveQuery.shown}
          onOpenChange={(open) => {
            if (!open) closeDetail();
          }}
          canEdit={aaQuery.confirmed !== undefined}
          onEdit={(area) => {
            if (aaQuery.confirmed === undefined) return;
            closeDetail();
            setEditTarget(area);
          }}
        />
      ) : null}

      <EditDialog
        target={confirmedEditTarget ?? editTarget}
        canWrite={confirmedEditTarget !== undefined}
        readFailure={editReadFailure}
        onOpenChange={(open) => {
          if (!open) setEditTarget(null);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus(rowTrigger.current);
        }}
        onSaved={async () => {
          setEditTarget(null);
          await invalidate();
          // An archived row can drop out of the list once it refetches.
          armFocusFallback(rowTrigger.current);
        }}
      />
    </>
  );
}
