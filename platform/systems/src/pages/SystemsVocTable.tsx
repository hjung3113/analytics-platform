import { useMemo, useRef, useState, type ReactNode } from 'react';
import { BatchActionBar, PlatformDataTable, type PlatformColumn, type TableFilterField } from '@ap/components';
import { useMessages } from '@ap/kernel';
import type { SystemPermissionRow, SystemVocListParts, SystemVocRow } from '@ap/feature-screens/operator-screens/managed-systems';
import { StatusBadge } from '@ap/ui';
import { SYSTEMS_MESSAGES } from '../messages';

/** `business` is the space's text, null for a system without one; `link` is the link state's badge and `linkText` the same as text. */
export type SystemsRow = SystemPermissionRow & { business: string | null; link: ReactNode; linkText: string };
type Row = SystemVocRow<SystemsRow>;

const getRowId = (row: Row) => row.id;
const getRowLabel = (row: Row) => row.name;
const isRowMuted = (row: Row) => row.archived;
const rowLockReason = (row: Row) => row.lockReason;
const FILTERS: TableFilterField[] = [{
  id: 'mode', label: SYSTEMS_MESSAGES.systemsVocCreate, pinned: true,
  spec: { kind: 'enum', options: [{ value: 'open', label: '모두' }, { value: 'restricted', label: '지정한 사람만' }] },
}];

/** The admin's table of systems: one card with the filter, the rows, and the bulk change of the VOC creation mode at its bottom. */
export function SystemsVocTable({ rows, status, openId, onOpen, notice, bulk }: SystemVocListParts<SystemsRow>) {
  const m = useMessages(SYSTEMS_MESSAGES);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const running = useRef(false);
  const deselect = (ids: readonly string[]) => setSelectedIds(current => current.filter(id => !ids.includes(id)));
  // Base widths fit the card beside the open drawer, with an archived name and its badge whole; a wide card stretches them.
  const columns = useMemo((): PlatformColumn<Row>[] => [
    { id: 'business', header: m('systemsBusinessSystem'), size: 108, cellKind: 'longText', value: row => row.business ?? '', isCellEmpty: row => row.business === null, cell: () => '—' },
    {
      id: 'name', header: m('systemsTrackedSystem'), size: 176, hideable: false, exportValue: row => row.name,
      cell: row => <span className="flex min-w-0 items-center gap-2">
        <span className="truncate" title={row.name}>{row.name}</span>
        {row.archived && <StatusBadge tone="neutral" className="shrink-0">{m('systemsArchived')}</StatusBadge>}
      </span>,
    },
    { id: 'link', header: m('systemsLink'), size: 110, cellKind: 'badge', value: row => row.linkText, cell: row => row.link },
    { id: 'voc', header: m('systemsVocCreate'), size: 200, value: row => row.vocRank, exportValue: row => row.vocText, cell: row => row.voc },
  ], [m]);
  return <PlatformDataTable<Row> title={m('systemsBusinessSystemsAndTheirTrackedSystems')} hideTitle ariaLabel={m('systemsBusinessSystemsAndTheirTrackedSystems')}
    compact compactDescription={status}
    rows={rows} columns={columns} filterFields={FILTERS} preferenceKey="systems:v1" emptyText={m('systemsNoSystemMatches')}
    getRowId={getRowId} getRowLabel={getRowLabel} isRowMuted={isRowMuted} rowLockReason={rowLockReason}
    activeRowId={openId} onRowOpen={row => onOpen(row.id)}
    rowSelection={{
      selectedIds,
      // While a run is on, rows may leave the selection but none may join it.
      onChange: next => setSelectedIds(current => running.current ? current.filter(id => next.includes(id)) : next),
      bar: (ids, { hiddenCount }) => <>
        {notice && <p role="status">{notice}</p>}
        {bulk.staleNotice && <p role="status">{bulk.staleNotice}</p>}
        <BatchActionBar rows={rows} selectedIds={ids} getRowId={getRowId} getRowLabel={getRowLabel}
          actions={bulk.actions.map(({ mode, label }) => ({
            id: mode, label, reason: 'forbidden' as const,
            confirmKey: mode,
            rowConfirmKey: (row: Row) => `${row.mode ?? ''}:${row.updatedAt ?? ''}`,
            canSend: (row: Row) => bulk.canSend(row, mode),
            prepare: (row: Row) => bulk.prepare(row.id, mode, row.updatedAt),
            send: bulk.send,
            confirm: (asked: readonly Row[]) => {
              bulk.rememberAsked(asked);
              return bulk.confirm(mode, asked.map(getRowId), asked.length === ids.length ? hiddenCount : 0);
            },
            ...(bulk.undo && { undo: bulk.undo }),
          }))}
          onRunChange={signal => { running.current = signal !== null; bulk.onRunChange(signal); }}
          onRowsSucceeded={deselect} onRowsUnavailable={deselect} onLeaveDuringWait={bulk.onLeaveDuringWait} />
      </>,
    }} />;
}
