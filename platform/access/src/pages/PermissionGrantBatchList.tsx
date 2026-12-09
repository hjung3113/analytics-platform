import { useRef, useState } from 'react';
import { BatchActionBar, useTableSelection } from '@ap/components';
import { serializeGlobal } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { Checkbox } from '@ap/ui';
import type { PermissionGrantBatchParts } from '@ap/feature-screens/operator-screens/permission-grants';

type Row = PermissionGrantBatchParts['rows'][number];
const getRowId = (row: Row) => row.id;
const getRowLabel = (row: Row) => row.label;
const ignoreSelectAll = () => {};

export function PermissionGrantBatchList(parts: PermissionGrantBatchParts) {
  const { global, revision, user } = usePlatform();
  return <GrantBatch key={JSON.stringify([user.id, revision, serializeGlobal(global)])} {...parts} />;
}

function GrantBatch({ copy, rows, canSend, prepare, send, onSuccess, onLeaveDuringWait, reasonMaxLength }: PermissionGrantBatchParts) {
  const [ids, setIds] = useState<Record<string, boolean>>({});
  const anchor = useRef<string | null>(null);
  const runSignal = useRef<AbortSignal | null>(null);
  const [selectionLocked, setSelectionLocked] = useState(false);
  const selection = useTableSelection({
    enabled: true, selectAllResults: false, rows, getRowId, total: rows.length, resultOk: true,
  }, { ids, setIds, all: null, setAll: ignoreSelectAll });
  function removeSelection(removed: readonly string[]) {
    if (anchor.current !== null && removed.includes(anchor.current)) anchor.current = null;
    selection.onRowSelectionChange(current => {
      const next = { ...current };
      for (const id of removed) delete next[id];
      return next;
    });
  }
  const bar = <BatchActionBar rows={rows} selectedIds={selection.selectedIds}
    getRowId={getRowId} getRowLabel={getRowLabel}
    actions={[{
      id: 'revoke', label: copy.action, tone: 'danger', reason: 'required', reasonMaxLength,
      canSend: row => canSend(row.id), prepare: (row, reason) => prepare(row.id, reason),
      send: (request, { signal, attempt }) => send(request, { signal, confirmingUnknown: attempt === 'after-unknown' }),
    }]}
    onClear={() => {
      anchor.current = null;
      selection.clear();
    }} onSuccess={onSuccess} onLeaveDuringWait={onLeaveDuringWait}
    onRunChange={signal => {
      runSignal.current = signal;
      setSelectionLocked(signal !== null);
    }}
    onRowsSucceeded={removeSelection} onRowsUnavailable={removeSelection} />;
  return <table className="w-full table-fixed text-left">
    <colgroup><col className="w-12" /><col /></colgroup>
    <thead className="bg-surface-band text-sm text-text-secondary">
      <tr hidden={selection.count > 0} className="h-20">
        <th scope="col" className="px-3"><span className="sr-only">{copy.selectColumn}</span></th>
        <th scope="col" className="p-2 font-medium">{copy.heading}</th>
      </tr>
      <tr className={selection.count > 0 ? 'h-20' : undefined}><td colSpan={2}>{bar}</td></tr>
    </thead>
    <tbody>
      {rows.map(row => <tr key={row.id} className="border-b border-border-subtle">
        <td className="px-3">
          <Checkbox aria-label={copy.select(row.label)} checked={selection.rowSelection[row.id] === true} disabled={selectionLocked}
            onClick={event => {
              if (runSignal.current || !event.shiftKey || anchor.current === null) return;
              if (selection.setDisplayedRange(anchor.current, row.id, { selected: !selection.rowSelection[row.id] })) {
                event.preventDefault();
              }
            }}
            onCheckedChange={checked => {
              if (runSignal.current) return;
              anchor.current = row.id;
              selection.onRowSelectionChange(current => ({ ...current, [row.id]: checked === true }));
            }} />
        </td>
        <td>{row.content}</td>
      </tr>)}
    </tbody>
  </table>;
}
