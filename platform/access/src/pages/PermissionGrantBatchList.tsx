import { useLayoutEffect, useRef, useState } from 'react';
import { BatchActionBar, useTableSelection } from '@ap/components';
import { serializeGlobal } from '@ap/contracts';
import { usePlatform } from '@ap/kernel';
import { Checkbox } from '@ap/ui';
import type { PermissionGrantBatchParts } from '@ap/feature-screens/operator-screens/permission-grants';

type Row = PermissionGrantBatchParts['rows'][number];
const getRowId = (row: Row) => row.id;
const getRowLabel = (row: Row) => row.label;
const ignoreSelectAll = () => {};
const GRANT_BATCH_LEAVES = { pageKeys: ['tab'] } as const;

export function PermissionGrantBatchList(parts: PermissionGrantBatchParts) {
  const { global, revision, user } = usePlatform();
  return <GrantBatch key={JSON.stringify([user.id, revision, serializeGlobal(global)])} {...parts} />;
}

function GrantBatch({ copy, rows, canSend, prepare, send, onSuccess, onLeaveDuringWait, reasonMaxLength, toolbar }: PermissionGrantBatchParts) {
  const [ids, setIds] = useState<Record<string, boolean>>({});
  const anchor = useRef<string | null>(null);
  const runSignal = useRef<AbortSignal | null>(null);
  const [selectionLocked, setSelectionLocked] = useState(false);
  const tableRef = useRef<HTMLTableElement>(null);
  const checkboxes = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterClear = useRef<readonly string[] | null>(null);
  const selection = useTableSelection({
    enabled: true, selectAllResults: false, rows, getRowId, total: rows.length, resultOk: true,
  }, { ids, setIds, all: null, setAll: ignoreSelectAll });
  const setToolbarOccupied = toolbar?.setOccupied;
  const hasSelection = selection.selectedIds.length > 0;
  useLayoutEffect(() => {
    if (!hasSelection) return;
    setToolbarOccupied?.(true);
    return () => setToolbarOccupied?.(false);
  }, [hasSelection, setToolbarOccupied]);
  useLayoutEffect(() => {
    if (selectionLocked || !focusAfterClear.current) return;
    const previous = focusAfterClear.current;
    focusAfterClear.current = null;
    const selectedRow = rows.find(row => previous.includes(row.id));
    const targetRow = selectedRow ?? rows[0];
    const target = targetRow && checkboxes.current.get(targetRow.id);
    (target ?? tableRef.current)?.focus();
  });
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
    renderToolbar={toolbar?.render}
    onClear={() => {
      focusAfterClear.current = selection.selectedIds;
      anchor.current = null;
      selection.clear();
    }} onSuccess={onSuccess} onLeaveDuringWait={onLeaveDuringWait} separateUnknownOnLeave leaves={GRANT_BATCH_LEAVES}
    onRunChange={signal => {
      runSignal.current = signal;
      setSelectionLocked(signal !== null);
    }}
    onRowsSucceeded={removeSelection} onRowsUnavailable={removeSelection} />;
  return <>
    {bar}
    <table ref={tableRef} tabIndex={-1} className="w-full table-fixed border-separate border-spacing-0 text-left">
      <colgroup><col className="w-12" /><col /></colgroup>
      <thead>
        <tr>
          <th scope="col"><span className="sr-only">{copy.selectColumn}</span></th>
          <th scope="col"><span className="sr-only">{copy.heading}</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => <tr key={row.id}>
          {/* The content draws its own line, so this cell draws only the part under the checkbox. */}
          <td className="border-b border-border-subtle px-3">
            <Checkbox aria-label={copy.select(row.label)} checked={selection.rowSelection[row.id] === true} disabled={selectionLocked}
              ref={element => {
                if (element) checkboxes.current.set(row.id, element);
                else checkboxes.current.delete(row.id);
              }}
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
    </table>
  </>;
}
