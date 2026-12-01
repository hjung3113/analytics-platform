import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useI18n, useMessages, usePlatformOptional } from '@ap/kernel';
import { Button, Checkbox, PopoverContent, SearchInput, cn } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import type { PanelAddItem } from './PanelAdd';
import { PanelKindIcon, PanelKindPreview } from './PanelKindPreview';
import { PANEL_ROW_SELECTOR, PanelList, type PanelListRowDrag } from './PanelListRows';

export type PanelPickerRow = Pick<PanelAddItem, 'id' | 'category' | 'kind'> & {
  label: string; description?: string; reason?: string; status?: string; wrapReason?: boolean; note?: string; onSelect: () => void; drag?: PanelListRowDrag;
  previewAction?: { label: string; onSelect: () => void };
};

const OTHER_COLUMN = 'other';

function rowCenter(button: HTMLButtonElement) {
  const { top, height } = button.getBoundingClientRect();
  return top + height / 2;
}

function nearestRowByCenter(source: HTMLButtonElement, neighbours: readonly HTMLButtonElement[], sourceIndex: number) {
  // On a tie, prefer the same row index (clamped to the last row), then the first tied row in DOM order.
  let nearest = neighbours[Math.min(sourceIndex, neighbours.length - 1)];
  if (!nearest) return undefined;
  const center = rowCenter(source);
  let distance = Math.abs(rowCenter(nearest) - center);
  for (const row of neighbours) {
    const nextDistance = Math.abs(rowCenter(row) - center);
    if (nextDistance < distance) { nearest = row; distance = nextDistance; }
  }
  return nearest;
}

/** Keys a section to the platform generation. As the old section retires it records whether it held focus: React removes its nodes before the content's own effects run. */
function GenerationSection({ generation, held, children }: { generation: string; held: RefObject<boolean>; children: ReactNode }) {
  return <RetiringSection key={generation} held={held}>{children}</RetiringSection>;
}

function RetiringSection({ held, children }: { held: RefObject<boolean>; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = body.current;
    return () => { if (node?.contains(node.ownerDocument.activeElement)) held.current = true; };
  }, [held]);
  return <div ref={body} className="contents">{children}</div>;
}

function CategorizedPanels({ rows, close }: { rows: readonly PanelPickerRow[]; close: () => void }) {
  const id = useId();
  const { lang, t } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [hovered, setHovered] = useState<string>();
  const [actionRow, setActionRow] = useState<string>();
  const match = query.trim().toLocaleLowerCase();
  const groups = new Map<string, { title: string; rows: PanelPickerRow[] }>();
  for (const row of rows) {
    const key = row.category ? `category-${row.category.id}` : OTHER_COLUMN;
    const group = groups.get(key) ?? { title: row.category?.title[lang] ?? m('panelAddOther'), rows: [] };
    if (row.label.toLocaleLowerCase().includes(match)) group.rows.push(row);
    groups.set(key, group);
  }
  const columns = [...groups].filter(([, group]) => group.rows.length > 0);
  const entry = columns.find(([key]) => key === active)?.[0] ?? columns[0]?.[0];
  const matches = columns.flatMap(([, group]) => group.rows);
  const hoveredRow = matches.find(row => row.id === hovered);
  if (hovered !== undefined && !hoveredRow) setHovered(undefined);
  // Keep a pointed recovery action while crossing the gap to the preview, even if another row still has focus.
  const preview = hoveredRow ?? matches.find(row => row.id === actionRow && row.previewAction)
    ?? matches.find(row => row.id === focused) ?? matches.find(row => row.reason === undefined) ?? matches[0];
  const previewAction = preview?.previewAction;
  const hasRowReasons = rows.some(row => row.wrapReason || row.previewAction);
  // Keep an actionable preview mounted between pointer targets and while focus travels from the row to the button.
  const retainAction = (rowId: string | undefined) => {
    setActionRow(matches.find(row => row.id === rowId && row.previewAction)?.id);
  };

  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (!(event.target instanceof HTMLButtonElement) || !event.target.matches(PANEL_ROW_SELECTOR)) return;
    setHovered(undefined);
    retainAction(event.target.dataset.panelRow);
    const key = event.key;
    if (key !== '/' && key !== 'ArrowLeft' && key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    if (key === '/') return search.current?.focus();
    const column = event.currentTarget;
    const adjacent = key === 'ArrowLeft' ? column.previousElementSibling : column.nextElementSibling;
    const neighbours = Array.from(adjacent?.querySelectorAll<HTMLButtonElement>(PANEL_ROW_SELECTOR) ?? []);
    const index = Array.from(column.querySelectorAll(PANEL_ROW_SELECTOR)).indexOf(event.target);
    nearestRowByCenter(event.target, neighbours, index)?.focus();
  }

  return <div className="space-y-2">
    <h2 id={id} className="font-semibold">{m('panelAddDeclared')}</h2>
    <SearchInput size="toolbar" className="w-full" inputRef={search} placeholder={m('panelAddSearch')} clearLabel={t('clear')}
      value={query} onValueChange={value => { setActionRow(undefined); setQuery(value); }} onKeyDown={event => {
        if (event.key !== 'ArrowDown' || event.nativeEvent.isComposing || columns.length === 0) return;
        event.preventDefault();
        list.current?.querySelector<HTMLButtonElement>(PANEL_ROW_SELECTOR)?.focus();
      }} />
    {columns.length === 0 ? <p role="status" className="text-text-muted">{m('panelAddNoMatch')}</p> : <div className="flex gap-3">
      <div ref={list} role="group" aria-labelledby={id} className={cn('grid min-w-0 flex-1 grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-4 gap-y-3 p-1', hasRowReasons && 'content-start')}>
        {columns.map(([key, { title, rows: columnRows }], index) => <section key={key} aria-labelledby={`${id}-${index}`}
          className="min-w-0" onKeyDownCapture={navigate}
          onFocus={event => {
            if (!(event.target instanceof HTMLButtonElement) || !event.target.matches(PANEL_ROW_SELECTOR)) return;
            setActive(key); setFocused(event.target.dataset.panelRow); setHovered(undefined);
            retainAction(event.target.dataset.panelRow);
          }}
          onBlur={() => setFocused(undefined)}>
          <h3 id={`${id}-${index}`} className="mb-1 flex items-baseline justify-between gap-1 px-2 text-xs font-semibold">
            <span className="min-w-0 truncate">{title}</span><span className="tabular-nums text-text-muted">{columnRows.length}</span>
          </h3>
          <PanelList headingId={`${id}-${index}`} tabStop={key === entry} singleLine onHover={rowId => {
            setHovered(rowId);
            if (rowId !== undefined) retainAction(rowId);
          }}
            rows={columnRows.map(row => ({ ...row, icon: <PanelKindIcon kind={row.kind} />,
              kindLabel: row.kind === undefined ? undefined : m(`panelAddKind_${row.kind}`) }))} />
        </section>)}
      </div>
      <aside className={cn('w-44 shrink-0 space-y-2 self-start rounded-md border border-border-subtle bg-surface-sunken p-3', hasRowReasons && 'break-keep wrap-anywhere')}>
        <div className="aspect-5/3 rounded-sm bg-surface-card"><PanelKindPreview kind={preview?.kind} /></div>
        {preview && <><p className="font-semibold">{preview.label}</p>
          {preview.reason && <p className="text-xs text-text-muted">{preview.reason}</p>}
          {previewAction && <Button type="button" variant="secondary" size="toolbar" className="h-auto min-h-7 max-w-full whitespace-normal"
            onClick={() => { close(); previewAction.onSelect(); }}>{previewAction.label}</Button>}
          {preview.description && <p className="text-xs text-text-secondary">{preview.description}</p>}</>}
      </aside>
    </div>}
  </div>;
}

export function PanelPickerContent({ rows, categorized, label, inputLabel, pinning, close, onCloseAutoFocus, contentProps, id, children }: {
  rows: readonly PanelPickerRow[]; categorized: boolean; label: string; inputLabel?: string;
  pinning?: { checked: boolean; onChange: (pin: boolean) => void };
  close: () => void; onCloseAutoFocus?: (event: Event) => void; children?: ReactNode;
  contentProps?: Pick<ComponentProps<typeof PopoverContent>, 'onClickCapture' | 'onKeyDownCapture'> & { 'data-panel-add-content': string };
  /** For an opener that is only the popover's anchor: Radix's own content id stays when this is omitted. */
  id?: string;
}) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const platform = usePlatformOptional();
  const generation = JSON.stringify([platform?.route?.menu.id, platform?.user.id, platform?.revision, platform?.scope.scopeId]);
  const content = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const actionClosed = useRef(false);
  // A menu, user, revision or Scope change replaces the list and the chart builder while the popover stays open. If either
  // held focus, hand it to the replacement search (or the first row) so it never falls to the page behind the dialog.
  useLayoutEffect(() => {
    const node = content.current;
    if (!held.current || !node) return;
    held.current = false;
    if (node.contains(node.ownerDocument.activeElement)) return;
    node.querySelector<HTMLElement>(categorized ? 'input[type="search"]' : PANEL_ROW_SELECTOR)?.focus();
  }, [generation, categorized]);
  const actions = rows.map(row => ({ ...row, onSelect: () => { row.onSelect(); close(); } }));
  return <PopoverContent align="end" aria-label={label} onCloseAutoFocus={event => {
    if (actionClosed.current) {
      actionClosed.current = false;
      event.preventDefault();
    }
    onCloseAutoFocus?.(event);
  }} {...contentProps} {...(id === undefined ? undefined : { id })}
    className={cn('max-h-[var(--radix-popover-content-available-height)] max-w-[var(--radix-popover-content-available-width)] overflow-y-auto', categorized ? 'w-[60rem]' : 'w-xl')}>
    <div ref={content} className="text-sm">
      {inputLabel !== undefined && <p className="mb-3 w-fit max-w-full rounded-full bg-accent-primary-soft px-2 py-1 text-xs font-medium text-accent-primary wrap-anywhere">
        {m('panelAddInput', { selection: inputLabel })}
      </p>}
      {categorized ? <GenerationSection generation={generation} held={held}><CategorizedPanels rows={actions} close={() => { actionClosed.current = true; close(); }} /></GenerationSection>
        : <PanelList label={m('panelAddDeclared')} rows={actions} />}
      {pinning && <label className="my-2 flex min-h-6 w-fit items-center gap-2">
        <Checkbox checked={pinning.checked} onCheckedChange={checked => pinning.onChange(checked === true)} />{m('panelAddPins')}
      </label>}
      {children && <GenerationSection generation={generation} held={held}>{children}</GenerationSection>}
    </div>
  </PopoverContent>;
}
