import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Column, Table } from '@tanstack/react-table';
import { ArrowDown, ArrowUp, Columns3, GripVertical, Pin, PinOff } from 'lucide-react';
import { useI18n, useMessages, usePlatformSelector } from '@ap/kernel';
import { Button, Checkbox, Label, Popover, PopoverAnchor, PopoverContent, PopoverTrigger, cn } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import { TABLE_MESSAGES } from './messages';
import type { PlatformColumn, PlatformDataTableProps } from './PlatformDataTable';
import { ColumnGroupChooseView, ColumnGroupRename, ColumnGroupRowMenu, type useColumnGroupEditor } from './ColumnGroupEditor';
import { columnGroupLabel, validGroupName, type StoredColumnGroups } from './columnGroups';
import { createColumnGroup, renameColumnGroup, setColumnGroupMembers, ungroupColumns } from './columnGroupEdits';
import { columnName } from './columnDef';
import { useTableHandleDrag } from './useTableHandleDrag';
import { groupedOrder, moveWithinGroup } from './columnOrder';
import { itemAt } from '../itemAt';

export type ColumnsPopoverProps<T> = {
  table: Table<T>;
  columns: readonly PlatformColumn<T>[];
  sourceColumns: readonly PlatformColumn<T>[];
  columnGroups: PlatformDataTableProps<T>['columnGroups'];
  declaredGroups: PlatformDataTableProps<T>['columnGroups'];
  editableColumnGroups: PlatformDataTableProps<T>['editableColumnGroups'];
  editGroups: (edit: (snapshot: StoredColumnGroups) => StoredColumnGroups, mode: 'now' | 'later', options?: { gather?: boolean }) => boolean;
  groupEditor: ReturnType<typeof useColumnGroupEditor>;
  paths: ReadonlyMap<string, readonly string[] | undefined>;
  pinnedIds: readonly string[];
  orderedIds: readonly string[];
  hasSavedOrder: boolean;
  onColumnOrderChange: (order: string[]) => void;
  resetPreferences: () => void;
  columnPrefsId: string;
  preferenceKey: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  columnsIn: boolean;
  moreMenu: ReactNode;
  moreButton: RefObject<HTMLButtonElement | null>;
  columnsOutside: RefObject<boolean>;
};

function useColumnsPopoverState() {
  const [orderNote, setOrderNote] = useState('');
  const [dragOver, setDragOver] = useState<{ id: string; index: number } | null>(null);
  const pendingFocus = useRef<Partial<Record<'group' | 'pin' | 'move', () => HTMLElement | null>>>({});
  useEffect(() => {
    const { pin, move } = pendingFocus.current;
    delete pendingFocus.current.pin;
    delete pendingFocus.current.move;
    pin?.()?.focus();
    move?.()?.focus();
  });
  return { orderNote, setOrderNote, dragOver, setDragOver, pendingFocus };
}

const ColumnsPopoverState = createContext<ReturnType<typeof useColumnsPopoverState> | null>(null);

// The toolbar keeps this provider mounted when the popover moves to a different slot.
// Its updates reach the popover without rebuilding the other toolbar controls.
export function ColumnsPopoverStateProvider({ children }: { children: ReactNode }) {
  const state = useColumnsPopoverState();
  return <ColumnsPopoverState value={state}>{children}</ColumnsPopoverState>;
}

export function ColumnsPopover<T>({
  table, columns, sourceColumns, columnGroups, declaredGroups, editableColumnGroups, editGroups,
  groupEditor, paths, pinnedIds, orderedIds, hasSavedOrder, onColumnOrderChange, resetPreferences,
  columnPrefsId, preferenceKey, open, onOpenChange, columnsIn, moreMenu, moreButton, columnsOutside,
}: ColumnsPopoverProps<T>) {
  const { lang } = useI18n();
  const m = useMessages(TABLE_MESSAGES);
  const common = useMessages(COMPONENTS_MESSAGES);
  const toast = usePlatformSelector(platform => platform.toast);
  const drag = useTableHandleDrag(preferenceKey);
  const state = useContext(ColumnsPopoverState);
  if (!state) throw new Error('ColumnsPopover requires ColumnsPopoverStateProvider');
  const { orderNote, setOrderNote, dragOver, setDragOver, pendingFocus } = state;
  // Every editor exit removes the focused control (rename input, choose view, ungrouped row); hand focus to the group's
  // menu, or to 묶음 만들기 when that group is new or gone.
  const groupNewId = `${columnPrefsId}-group-new`;
  const groupMenuId = (id: string) => `${columnPrefsId}-${id}-group-menu`;
  const focusGroup = (id: string) => {
    pendingFocus.current.group = () => document.getElementById(id) ?? document.getElementById(groupNewId);
  };
  const lastGroupFocus = useRef<{ id: string; control: HTMLElement } | null>(null);
  function closeGroupEditor(focus = true) {
    const draft = groupEditor.draft;
    if (focus && draft.kind !== 'idle') {
      const id = draft.id;
      focusGroup(id !== undefined && (draft.kind === 'rename' || id) ? groupMenuId(id) : groupNewId);
    }
    groupEditor.cancel();
  }
  function announceGroup(message: 'tableGroupCreated' | 'tableGroupChanged' | 'tableGroupRemoved', name: string) {
    const note = m(message, { name });
    groupEditor.setNote(note); toast(note);
  }
  function saveGroupName(byKey: boolean) {
    const draft = groupEditor.draft;
    if (draft.kind !== 'rename' || !validGroupName(draft.name)) return;
    if (!editGroups(snapshot => renameColumnGroup(snapshot, draft.id, draft.name), 'now')) return;
    announceGroup('tableGroupChanged', draft.name.trim()); closeGroupEditor(byKey);
  }
  function saveGroupMembers() {
    const draft = groupEditor.draft;
    if (draft.kind !== 'choose' || !validGroupName(draft.name) || draft.members.length < (draft.id ? 1 : 2)) return;
    const members = dataColumns.map(c => c.id).filter(id => draft.members.includes(id));
    if (draft.id) {
      const id = draft.id;
      if (!editGroups(snapshot => {
        const changed = setColumnGroupMembers(snapshot, id, members);
        return draft.name.trim() === columnGroupLabel(columnGroups, id) ? changed : renameColumnGroup(changed, id, draft.name);
      }, 'now', { gather: true })) return;
      announceGroup('tableGroupChanged', draft.name.trim());
    } else {
      if (!editGroups(snapshot => createColumnGroup(snapshot, draft.name, members, [...sourceColumns.map(c => c.id), ...sourceColumns.flatMap(c => c.columnGroup ?? []), ...Object.keys(declaredGroups ?? {})]), 'now', { gather: true })) return;
      announceGroup('tableGroupCreated', draft.name.trim());
    }
    closeGroupEditor();
  }
  // #239 (ADR-0024): the Columns popover lists each hideable column with a visibility checkbox and a pin toggle at the
  // row end; pinned columns sit in their own group on top. Width is set by dragging the header edge only.
  // #556a: every data column can be ordered (a non-hideable one shows no checkbox); moves stay inside the pinned / other group.
  const engineColumns = new Map(table.getAllFlatColumns().map(column => [column.id, column]));
  useLayoutEffect(() => {
    const exists = (id: string) => Boolean(engineColumns.get(id)?.columns.length);
    const draft = groupEditor.draft;
    const draftGone = draft.kind !== 'idle' && draft.id !== undefined && !exists(draft.id);
    const focused = lastGroupFocus.current;
    const focusedGroupGone = open && focused !== null && !exists(focused.id);
    const bodyHasFocus = document.activeElement === document.body;

    if (focusedGroupGone && !pendingFocus.current.group &&
      ((bodyHasFocus && !focused.control.isConnected) || (draftGone && document.activeElement === focused.control))) {
      pendingFocus.current.group = () => document.activeElement === document.body ? document.getElementById(groupNewId) : null;
    }
    if (focusedGroupGone || !open) lastGroupFocus.current = null;
    if (open && draftGone) {
      groupEditor.cancel();
      if (draft.kind === 'choose') return;
    }
    const group = pendingFocus.current.group;
    delete pendingFocus.current.group;
    group?.()?.focus();
  });
  const dataColumns = table.getAllLeafColumns().filter(c => c.id !== '_select' && c.id !== '_action');
  const pinnedPrefs = pinnedIds.flatMap(id => dataColumns.filter(c => c.id === id));
  const otherPrefs = dataColumns.filter(c => !pinnedIds.includes(c.id));
  function moveColumn(c: Column<T>, group: Column<T>[], toIndex: number, dir?: 'up' | 'down') {
    const sequence = group.map(g => g.id);
    const to = Math.max(0, Math.min(sequence.length - 1, toIndex));
    if (to === sequence.indexOf(c.id)) return;
    // Moving the row can drop focus. Use the opposite button if the original is now disabled.
    if (dir) pendingFocus.current.move = () => {
      const button = (direction: 'up' | 'down') => document.getElementById(`${columnPrefsId}-${c.id}-${direction}`) as HTMLButtonElement | null;
      const first = button(dir);
      return first && !first.disabled ? first : button(dir === 'up' ? 'down' : 'up');
    };
    // No saved order yet: start from what is shown (pins in their pin order, then the rest), so the untouched group keeps its sequence.
    const base = groupedOrder(columns, hasSavedOrder ? orderedIds : [...pinnedIds, ...orderedIds.filter(id => !pinnedIds.includes(id))]);
    const leafIds = (column: Column<T>) => column.columns.length ? column.getLeafColumns().map(leaf => leaf.id) : [column.id];
    const moved = moveWithinGroup(sequence, sequence, c.id, to).flatMap(id => {
      const col = group.find(column => column.id === id);
      // As before #3712: a sequence entry with no column in the group (a duplicate saved pin) fails the move instead of saving a repaired order.
      if (!col) throw new TypeError(`Column ${String(id)} is not in its group`);
      return leafIds(col);
    });
    const slots = new Set(group.flatMap(leafIds));
    let index = 0;
    onColumnOrderChange(base.map(id => slots.has(id) ? itemAt(moved, index++) : id));
    setOrderNote(m('tableColumnMoved', { name: columnName(c), position: to + 1 }));
  }
  /** Pointer drag on the handle: the row under the pointer (same group only) is the drop target; the move is committed on release. */
  function startDrag(e: React.PointerEvent<HTMLElement>, c: Column<T>, group: Column<T>[]) {
    if (e.button > 0) return;
    const row = e.currentTarget.closest('[data-column-pref-row]');
    const block = row?.parentElement?.parentElement;
    const list = block?.hasAttribute('data-column-pref-block') ? block.parentElement : row?.parentElement;
    if (!list) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const pointerId = e.pointerId;
    const overIndex = (clientY: number) => {
      const rows = [...list.children] as HTMLElement[];
      const hit = rows.findIndex(row => clientY <= row.getBoundingClientRect().bottom);
      return hit < 0 ? rows.length - 1 : hit;
    };
    let index = group.indexOf(c);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      index = overIndex(ev.clientY);
      setDragOver({ id: c.id, index });
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      drag.stop();
      if (ev.type === 'pointerup') moveColumn(c, group, index);
    };
    drag.start(handle, () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      handle.removeEventListener('lostpointercapture', end);
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      setDragOver(null);
    });
    handle.setPointerCapture?.(pointerId);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('lostpointercapture', end);
    setDragOver({ id: c.id, index });
  }
  function columnPrefRow(c: Column<T>, at: number, group: Column<T>[]) {
    const pinned = c.getIsPinned() === 'left';
    const isGroup = c.columns.length > 0;
    const editable = !!editableColumnGroups && isGroup && !c.parent;
    const canPin = !c.parent;
    const name = columnName(c);
    return <li key={c.id} data-column-pref-row data-column-pref-group={editable ? c.id : undefined} className={cn('flex items-center gap-2', dragOver?.id === c.id && 'opacity-60', dragOver && dragOver.id !== c.id && dragOver.index === at && group.some(g => g.id === dragOver.id) && 'border-t border-t-border-control')}>
      <span ref={drag.handleRef} role="presentation" aria-hidden className="shrink-0 cursor-grab touch-none text-text-muted" onPointerDown={e => startDrag(e, c, group)}><GripVertical className="size-3.5" /></span>
      {!isGroup && c.getCanHide() ? <Checkbox id={`${columnPrefsId}-${c.id}-visible`} checked={c.getIsVisible()} onCheckedChange={v => c.toggleVisibility(v === true)} className="size-3.5" /> : <span className="size-3.5 shrink-0" aria-hidden />}
      <div className="min-w-0 flex-1">{editable && groupEditor.draft.kind === 'rename' && groupEditor.draft.id === c.id
        ? <ColumnGroupRename name={groupEditor.draft.name} onName={groupEditor.setName} onSave={saveGroupName} onCancel={() => closeGroupEditor()} />
        : !isGroup && c.getCanHide() ? <Label htmlFor={`${columnPrefsId}-${c.id}-visible`}>{name}</Label> : <span className="block truncate text-sm" title={name}>{name}</span>}</div>
      <Button id={`${columnPrefsId}-${c.id}-up`} type="button" variant="ghost" size="icon-xs" className="shrink-0" aria-label={m('tableColumnMoveUp', { name })} disabled={at === 0} onClick={() => moveColumn(c, group, at - 1, 'up')}><ArrowUp className="size-3.5" aria-hidden /></Button>
      <Button id={`${columnPrefsId}-${c.id}-down`} type="button" variant="ghost" size="icon-xs" className="shrink-0" aria-label={m('tableColumnMoveDown', { name })} disabled={at === group.length - 1} onClick={() => moveColumn(c, group, at + 1, 'down')}><ArrowDown className="size-3.5" aria-hidden /></Button>
      {canPin && <Button id={`${columnPrefsId}-${c.id}-pin`} type="button" variant="ghost" size="icon-xs" className="shrink-0" aria-pressed={pinned} aria-label={m('tableColumnPinLeft', { name })} disabled={!c.getCanPin()} onClick={() => { pendingFocus.current.pin = () => document.getElementById(`${columnPrefsId}-${c.id}-pin`); c.pin(pinned ? false : 'left'); }}>
        {pinned ? <PinOff className="size-3.5" aria-hidden /> : <Pin className="size-3.5" aria-hidden />}
      </Button>}
      {editable && <ColumnGroupRowMenu groupId={c.id} triggerId={groupMenuId(c.id)} name={name} onRename={() => groupEditor.rename(c.id, name)} onMembers={() => groupEditor.edit(c.id, name, c.getLeafColumns().map(leaf => leaf.id))}
        onUngroup={() => { focusGroup(groupNewId); editGroups(snapshot => ungroupColumns(snapshot, c.id), 'now'); announceGroup('tableGroupRemoved', name); }} />}
    </li>;
  }
  function columnPrefList(members: Column<T>[], depth = 0): ReactNode {
    const units: { column: Column<T>; members: Column<T>[] }[] = [];
    for (const member of members) {
      const id = paths.get(member.id)?.[depth];
      const previous = units.at(-1);
      if (id && previous?.column.id === id) previous.members.push(member);
      else units.push({ column: (id ? engineColumns.get(id) : undefined) ?? member, members: [member] });
    }
    const siblings = units.map(unit => unit.column);
    return <ul className="space-y-2">{units.map((unit, index) => unit.column.columns.length ?
      <li key={unit.column.id} data-column-pref-block>
        <ul>{columnPrefRow(unit.column, index, siblings)}</ul>
        <div className="ml-3 mt-2">{columnPrefList(unit.members, depth + 1)}</div>
      </li> : columnPrefRow(unit.column, index, siblings))}</ul>;
  }
  const columnsButton = <Button variant="secondary" size="toolbar"><Columns3 className="size-3.5" aria-hidden />{common('tableColumns')}</Button>;
  // With 「컬럼」 in `⋯`, the popover anchors to the `⋯` button and is rendered last, so `⋯` ends the row.
  return <Popover open={open} onOpenChange={next => { if (!next) groupEditor.cancel(); onOpenChange(next); }}>
    {columnsIn ? <PopoverAnchor asChild><span className="inline-flex">{moreMenu}</span></PopoverAnchor> : <PopoverTrigger asChild>{columnsButton}</PopoverTrigger>}
    <PopoverContent align="end" onFocusCapture={event => {
      if (!(event.target instanceof HTMLElement)) return;
      const draft = groupEditor.draft;
      const id = draft.kind === 'choose' ? draft.id : event.target.closest<HTMLElement>('[data-column-pref-group]')?.dataset.columnPrefGroup;
      lastGroupFocus.current = id === undefined ? null : { id, control: event.target };
    }} onBlurCapture={event => {
      if (event.relatedTarget !== null && lastGroupFocus.current?.control === event.target) lastGroupFocus.current = null;
    }} aria-labelledby={editableColumnGroups && groupEditor.draft.kind === 'choose' ? `${columnPrefsId}-choose-title` : `${columnPrefsId}-title`} className="max-h-[var(--radix-popover-content-available-height)] w-72 overflow-y-auto break-keep" onEscapeKeyDown={event => { if (groupEditor.draft.kind !== 'idle') { event.preventDefault(); closeGroupEditor(); } }} onInteractOutside={() => { columnsOutside.current = true; }} onCloseAutoFocus={columnsIn ? event => {
      event.preventDefault();
      if (!columnsOutside.current) moreButton.current?.focus();
      columnsOutside.current = false;
    } : undefined}>
      {editableColumnGroups && groupEditor.draft.kind === 'choose' ? <ColumnGroupChooseView editor={groupEditor} idPrefix={columnPrefsId} onSave={saveGroupMembers} onCancel={() => closeGroupEditor()}
        columns={dataColumns.map(c => {
          const group = paths.get(c.id)?.[0];
          return { id: c.id, label: columnName(c), hidden: !c.getIsVisible(), group: group ? columnGroupLabel(columnGroups, group) : undefined };
        })} /> : <>
      <p id={`${columnPrefsId}-title`} className="t-card-title mb-2">{m('tableColumnPrefsTitle')}</p>
      <div className="space-y-3">
        {pinnedPrefs.length > 0 && <div>
          <p className="mb-1 text-xs text-text-secondary">{m('tableColumnPinned')}</p>
          {columnPrefList(pinnedPrefs)}
        </div>}
        {otherPrefs.length > 0 && <div>
          {pinnedPrefs.length > 0 && <p className="mb-1 text-xs text-text-secondary">{m('tableColumnOther')}</p>}
          {columnPrefList(otherPrefs)}
        </div>}
      </div>
      <p className="sr-only" aria-live="polite">{orderNote}</p>
      {/* Visibility, width, pin and order back to the column defaults; sort, page and selection stay. */}
      <div className="mt-3 flex items-center gap-2">{editableColumnGroups && <Button id={groupNewId} type="button" variant="secondary" size="toolbar" onClick={groupEditor.start}>{m('tableGroupNew')}</Button>}<Button type="button" variant="secondary" size="toolbar" onClick={() => { groupEditor.cancel(); resetPreferences(); }}>{m('tableResetPrefs')}</Button></div>
      </>}
      {editableColumnGroups && <p className="sr-only" aria-live="polite">{groupEditor.note}</p>}
    </PopoverContent>
  </Popover>;
}
