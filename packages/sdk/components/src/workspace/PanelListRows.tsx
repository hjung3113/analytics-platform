import { useId, type PointerEventHandler } from 'react';
import { DropdownMenuItem } from '@ap/ui';

export type PanelListRowDrag = { id: string; onPointerDown: PointerEventHandler<HTMLElement> };
type Row = { id: string; label: string; reason?: string; status?: string; note?: string; description?: string; kindLabel?: string;
  onSelect?: () => void; /** Chosen in place of `onSelect` on a row with a `reason`. */ onShow?: () => void; drag?: PanelListRowDrag };

function PanelListRow({ id: rowId, label, reason, status, note, onSelect, onShow, drag, presentation = 'menu', description: detail, kindLabel }: Row & {
  presentation?: 'menu' | 'named-menu';
}) {
  const id = useId();
  const description = [reason, note].filter(Boolean).join(' · ');
  // A short status replaces the full reason on screen; the full reason stays in the row's accessible description.
  const visible = status ?? description;
  const extra = [status === undefined || status === description ? '' : description, kindLabel, detail].filter(Boolean).join(' · ');
  const named = presentation !== 'menu';
  const attrs = { 'aria-label': named ? label : undefined, 'aria-disabled': (reason !== undefined && !onShow) || undefined,
    'aria-describedby': named && (visible || extra) ? id : undefined, 'data-panel-row': rowId,
    'data-panel-add-source': drag?.id, onPointerDown: drag?.onPointerDown };
  const dragClass = drag ? 'cursor-grab touch-none select-none' : undefined;
  const content = <span className="flex min-w-0 flex-col break-keep">
    <span>{label}</span>
    {(visible || extra) && <span id={id} className="text-xs text-text-muted">{visible}
      {extra && <span className="sr-only">{visible ? ' · ' : ' '}{extra}</span>}
    </span>}
  </span>;
  return <DropdownMenuItem {...attrs} className={dragClass} onSelect={event => {
    if (reason === undefined) onSelect?.();
    else if (onShow) onShow();
    else event.preventDefault();
  }}>{content}</DropdownMenuItem>;
}

export function PanelListRows({ rows, presentation = 'menu' }: {
  rows: readonly Row[]; presentation?: 'menu' | 'named-menu';
}) {
  return <>{rows.map(row => <PanelListRow key={row.id} {...row} presentation={presentation} />)}</>;
}
