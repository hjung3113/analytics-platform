/**
 * Pieces of the one-line toolbar of PlatformDataTable (06 §15, node 1217c): the title with its ⓘ description tooltip, the 「그룹: 없음 ▾」
 * menu (replaces the native select), the `⋯` overflow menu and the width rule that decides what moves into it.
 * Internal module: not exported from `index.ts`.
 */
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { ChevronDown, Columns3, Copy, Download, FileSpreadsheet, FileText, Loader2, MoreHorizontal } from 'lucide-react';
import { useI18n, useMessages, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import { TABLE_MESSAGES } from './messages';
import { TABLE_SIZES, parseTableSize, type TableSize } from './tableSize';
import {
  Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
  DropdownMenuTrigger, InfoTip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, TransientOverlayScope, shortcutLabel,
} from '@ap/ui';
import { ColumnsPopover, ColumnsPopoverStateProvider, type ColumnsPopoverProps } from './ColumnsPopover';
import { exportItemName, exportTarget, FORMAT_LABEL, type ExportFormat, type ExportScopeKind } from './tableMessages';

/** The toolbar controls that can move into `⋯`, in the order they leave the bar as the toolbar narrows (the menu lists them in toolbar order). 표 크기 (1217d) leaves right after 그룹: both change what the rows show and sit side by side. */
export const COLLAPSE_ORDER = ['copy', 'group', 'size', 'columns', 'export'] as const;
export type Collapsible = typeof COLLAPSE_ORDER[number];
/** Toolbar width (px) below which the control at the same index of COLLAPSE_ORDER is in `⋯`: wide panes keep everything, a 220px board cell keeps only the title and `⋯`. */
export const COLLAPSE_BELOW: Record<Collapsible, number> = { copy: 640, group: 520, size: 470, columns: 420, export: 300 };

const allControls = new Set(COLLAPSE_ORDER);

/** What is in `⋯` at this toolbar width; compact frames collapse every action at any width. */
export function collapsedControls(width: number | null, { compact }: { compact?: boolean } = {}): ReadonlySet<Collapsible> {
  if (compact) return allControls;
  if (width === null || width <= 0) return new Set();
  return new Set(COLLAPSE_ORDER.filter(key => width < COLLAPSE_BELOW[key]));
}

/** Title and description remain linked in every context. A hidden page title moves its description to the merged result summary. */
export function ToolbarTitle({ title, subtitle, srOnly, lang, descriptionId }: { title: ReactNode; subtitle?: ReactNode; srOnly: boolean; lang: Lang; descriptionId?: string }) {
  return <div className={cn('flex min-w-0 items-center gap-1', srOnly && !subtitle && 'sr-only')}>
    <h2 className={cn('t-card-title min-w-0 truncate', srOnly && 'sr-only')} title={typeof title === 'string' ? title : undefined}>{title}</h2>
    <ToolbarDescription subtitle={subtitle} lang={lang} descriptionId={descriptionId} />
  </div>;
}

/** The same tooltip and accessible description beside either the title or the merged result count. */
export function ToolbarDescription({ subtitle, descriptionId }: { subtitle?: ReactNode; lang: Lang; descriptionId?: string }) {
  const m = useMessages(TABLE_MESSAGES);
  if (!subtitle) return null;
  // One persistent description for both the section and the ⓘ (`InfoTip` keeps it in its sr-only paragraph).
  return <InfoTip data-table-description label={m('tableDescription')} descriptionId={descriptionId}>{subtitle}</InfoTip>;
}

type GroupOption = { id: string; header: string };

function useGroupLabel(value: string, options: GroupOption[]) {
  const { t } = useI18n();
  const m = useMessages(TABLE_MESSAGES);
  const chosen = options.find(o => o.id === value)?.header ?? t('none');
  return `${m('tableGroupBy')}: ${chosen}`;
}

function GroupRadios({ value, options, onChange }: { value: string; options: GroupOption[]; onChange: (id: string) => void }) {
  const m = useMessages(TABLE_MESSAGES);
  return <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
    <DropdownMenuRadioItem value="">{m('tableNoGrouping')}</DropdownMenuRadioItem>
    {options.map(o => <DropdownMenuRadioItem key={o.id} value={o.id}>{o.header}</DropdownMenuRadioItem>)}
  </DropdownMenuRadioGroup>;
}

/** 「그룹: 없음 ▾」: a 32px menu button (▾ because it picks a value) over a radio list. The server groups; this only chooses the column. */
export function GroupMenu({ value, options, onChange }: { lang: Lang; value: string; options: GroupOption[]; onChange: (id: string) => void }) {
  const label = useGroupLabel(value, options);
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="secondary" size="toolbar" data-row-group-select>{label}<ChevronDown className="size-3.5" aria-hidden /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="min-w-40"><GroupRadios value={value} options={options} onChange={onChange} /></DropdownMenuContent>
  </DropdownMenu>;
}

/** The same choice inside `⋯`, as a submenu. */
export function GroupSubmenu({ value, options, onChange }: { lang: Lang; value: string; options: GroupOption[]; onChange: (id: string) => void }) {
  const label = useGroupLabel(value, options);
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger data-row-group-select>{label}</DropdownMenuSubTrigger>
    <DropdownMenuSubContent><GroupRadios value={value} options={options} onChange={onChange} /></DropdownMenuSubContent>
  </DropdownMenuSub>;
}

const SIZE_KEY = { small: 'tableSizeSmall', normal: 'tableSizeNormal', large: 'tableSizeLarge' } as const;
function SizeRadios({ value, onChange }: { value: TableSize; onChange: (size: TableSize) => void }) {
  const m = useMessages(TABLE_MESSAGES);
  return <DropdownMenuRadioGroup value={value} onValueChange={v => { const size = parseTableSize(v); if (size) onChange(size); }}>
    {TABLE_SIZES.map(size => <DropdownMenuRadioItem key={size} value={size}>{m(SIZE_KEY[size])}</DropdownMenuRadioItem>)}
  </DropdownMenuRadioGroup>;
}

/** 「표 크기: 보통 ▾」: a 32px menu button like 그룹 (▾ because it picks a value) over a radio list: 작게 / 보통 / 크게. One per-user setting for every table. */
export function TableSizeMenu({ value, onChange }: { lang: Lang; value: TableSize; onChange: (size: TableSize) => void }) {
  const m = useMessages(TABLE_MESSAGES);
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="secondary" size="toolbar" data-table-size-select>{m('tableSizeLabel')}: {m(SIZE_KEY[value])}<ChevronDown className="size-3.5" aria-hidden /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="min-w-40"><SizeRadios value={value} onChange={onChange} /></DropdownMenuContent>
  </DropdownMenu>;
}

/** The same choice inside `⋯`, as a submenu. */
export function TableSizeSubmenu({ value, onChange }: { lang: Lang; value: TableSize; onChange: (size: TableSize) => void }) {
  const m = useMessages(TABLE_MESSAGES);
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger data-table-size-select>{m('tableSizeLabel')}: {m(SIZE_KEY[value])}</DropdownMenuSubTrigger>
    <DropdownMenuSubContent><SizeRadios value={value} onChange={onChange} /></DropdownMenuSubContent>
  </DropdownMenuSub>;
}

/** `⋯`: the controls that no longer fit, as menu items in toolbar order. Rendered only when something collapsed. */
function MoreMenu({ children, onColumns, withholding, triggerRef, compact }: {
  children: (chooseColumns: () => void) => ReactNode;
  onColumns: () => void;
  withholding?: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
  compact?: boolean;
}) {
  const m = useMessages(TABLE_MESSAGES);
  const [opening, setOpening] = useState(0);
  const pendingColumns = useRef<number | null>(null);
  // Discard the request when eligibility changes or the toolbar drops this menu.
  useLayoutEffect(() => () => { pendingColumns.current = null; }, [withholding]);
  const label = m(compact ? 'tableSettings' : 'tableMore');
  const trigger = (
    <DropdownMenuTrigger asChild>
      <Button ref={triggerRef} variant="secondary" size="toolbar" data-table-more aria-label={label}><MoreHorizontal className="size-3.5" aria-hidden /></Button>
    </DropdownMenuTrigger>
  );
  return <DropdownMenu onOpenChange={open => {
    if (!open) return;
    pendingColumns.current = null;
    setOpening(previous => previous + 1);
  }}>
    {compact ? <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>{trigger}</TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider> : trigger}
    {/* Radix returns focus asynchronously. Each opening owns its callbacks, even if the previous close is pending. */}
    <DropdownMenuContent key={opening} align="end" className="min-w-48" onCloseAutoFocus={event => {
      if (pendingColumns.current !== opening) return;
      pendingColumns.current = null;
      event.preventDefault();
      onColumns();
    }}>{children(() => { pendingColumns.current = opening; })}</DropdownMenuContent>
  </DropdownMenu>;
}

function TableCopyButton({ hasSelection, copying, copyLabel, copyHelp, runCopy, open, onOpenChange }: {
  hasSelection: boolean;
  copying: boolean;
  copyLabel: string;
  copyHelp: string;
  runCopy: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return <TooltipProvider delayDuration={200}>
    {/* No selection: aria-disabled (focusable, not native disabled) so the tooltip says why on hover and keyboard focus. */}
    {/* Enabled: the tooltip and aria-keyshortcuts name the shortcut and where it works (UX P3-1). */}
    <Tooltip open={open} onOpenChange={onOpenChange}>
      <TooltipTrigger asChild>
        <Button variant="secondary" size="toolbar" className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          aria-disabled={!hasSelection || copying || undefined} aria-busy={copying || undefined}
          aria-keyshortcuts={hasSelection ? 'Control+C Meta+C' : undefined}
          onClick={runCopy}>
          {copying ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
          {copyLabel}
        </Button>
      </TooltipTrigger>
      <TooltipContent portal size="sm">{copyHelp}</TooltipContent>
    </Tooltip>
  </TooltipProvider>;
}

/** Keyboard focus ring only (ADR-0023): the feature-ui item focus tint is not distinguishable on the popover surface, so the menu keeps an inset ring — never clipped by the content's `overflow-hidden`, and it stays on top of the shared focus background. */
const exportItemClass = 'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring';

type TableToolbarProps<T> = {
  visible: boolean;
  toolbarRef: Ref<HTMLDivElement>;
  className: string;
  children: ReactNode;
  summary: ReactNode;
  pageControls: ReactNode;
  merged: boolean;
  controlsRef?: Ref<HTMLDivElement>;
  overflow: ReadonlySet<Collapsible>;
  compact?: boolean;
  columns: Omit<ColumnsPopoverProps<T>, 'columnsIn' | 'moreMenu' | 'moreButton' | 'columnsOutside'>;
  groupColumns: GroupOption[];
  groupBy: string | null;
  changeGroup: (id: string) => void;
  tableSize: TableSize;
  setTableSize: (size: TableSize) => void;
  canExport: boolean;
  /** Present only when the given-rows table opts into withholding. */
  withholding?: boolean;
  exporting: boolean;
  copying: boolean;
  exportNote: string | null;
  copyNote: string | null;
  selectedCount: number;
  copySelectionCount: number;
  allSelected: boolean;
  filteredCount: number | null;
  runExport: (format: ExportFormat, kind: ExportScopeKind) => void;
  runCopy: () => void;
  onExportOpenChange: (open: boolean) => void;
};

export function TableToolbar<T>({
  visible, toolbarRef, className, children, summary, pageControls, merged, controlsRef, overflow, compact, columns,
  groupColumns, groupBy, changeGroup, tableSize, setTableSize, canExport, withholding, exporting, copying,
  exportNote, copyNote, selectedCount, copySelectionCount, allSelected, filteredCount, runExport, runCopy, onExportOpenChange,
}: TableToolbarProps<T>) {
  const { t, lang } = useI18n();
  const m = useMessages(TABLE_MESSAGES);
  const common = useMessages(COMPONENTS_MESSAGES);
  // The inline copy trigger unmounts when its action moves into the overflow menu.
  const [copyTip, setCopyTip] = useState(false);
  if (withholding && copyTip) setCopyTip(false);
  // 「컬럼」 in `⋯`: the popover has only an anchor (no trigger), so `⋯` is the focus-return target and a pointer-outside close keeps the pointer's focus.
  const moreButton = useRef<HTMLButtonElement>(null);
  const columnsOutside = useRef(false);
  const exportItems = (kind: ExportScopeKind, count: number | null) => (['xlsx', 'csv'] as const).map(format =>
    <DropdownMenuItem key={format} className={exportItemClass} disabled={exporting || withholding} aria-label={exportItemName(kind, count, format, lang)} onSelect={() => { void runExport(format, kind); }}>
      {format === 'xlsx' ? <FileSpreadsheet className="mr-2 size-3.5" aria-hidden /> : <FileText className="mr-2 size-3.5" aria-hidden />}{FORMAT_LABEL[format]}
    </DropdownMenuItem>);
  const groupIn = groupColumns.length > 0 && overflow.has('group');
  const sizeIn = overflow.has('size');
  const columnsIn = overflow.has('columns');
  const copyIn = canExport && overflow.has('copy');
  const exportIn = canExport && overflow.has('export');
  const hasMore = groupIn || sizeIn || columnsIn || copyIn || exportIn;
  const copyLabel = copySelectionCount === 0 ? m('tableCopy') : m(copySelectionCount === 1 ? 'tableCopyRowsOne' : 'tableCopyRowsMany', { count: copySelectionCount });
  // Same wording as the wide 복사 button's tooltip; the overflow item carries it as its description (no hover/focus tooltip inside a menu).
  const copyHelp = allSelected
    ? m('tableCopyAllSelectionBlocked')
    : copySelectionCount === 0
    ? m('tableCopySelectPrompt')
    : m('tableCopyShortcut', { shortcut: shortcutLabel('C') });
  const copyHelpId = `${columns.columnPrefsId}-copy-help`;
  const exportBody = <>
    {selectedCount > 0 && <>
      <DropdownMenuGroup>
        <DropdownMenuLabel>{exportTarget('selected', selectedCount, lang)}</DropdownMenuLabel>
        {exportItems('selected', selectedCount)}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
    </>}
    <DropdownMenuGroup>
      <DropdownMenuLabel>{exportTarget('filtered', filteredCount, lang)}</DropdownMenuLabel>
      {exportItems('filtered', filteredCount)}
    </DropdownMenuGroup>
  </>;
  const moreMenu = hasMore ? <MoreMenu compact={compact} triggerRef={moreButton} withholding={withholding} onColumns={() => {
    columnsOutside.current = false;
    columns.onOpenChange(true);
  }}>
    {chooseColumns => <>
      {groupIn && <GroupSubmenu lang={lang} value={groupBy ?? ''} options={groupColumns} onChange={changeGroup} />}
      {sizeIn && <TableSizeSubmenu lang={lang} value={tableSize} onChange={setTableSize} />}
      {columnsIn && <DropdownMenuItem className={exportItemClass} onSelect={chooseColumns}><Columns3 className="mr-2 size-3.5" aria-hidden />{common('tableColumns')}</DropdownMenuItem>}
      {copyIn && <DropdownMenuItem className={exportItemClass} disabled={copySelectionCount === 0 || copying} aria-label={copyLabel} aria-describedby={copyHelpId} aria-keyshortcuts={copySelectionCount > 0 ? 'Control+C Meta+C' : undefined} onSelect={() => { void runCopy(); }}><Copy className="mr-2 size-3.5" aria-hidden />{copyLabel}</DropdownMenuItem>}
      {exportIn && <DropdownMenuSub>
        <DropdownMenuSubTrigger><Download className="mr-2 size-3.5" aria-hidden />{t('export')}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="min-w-56">{exportBody}</DropdownMenuSubContent>
      </DropdownMenuSub>}
    </>}
  </MoreMenu> : null;
  const columnsPopover = <ColumnsPopover {...columns} columnsIn={columnsIn}
    moreMenu={moreMenu} moreButton={moreButton} columnsOutside={columnsOutside} />;
  const toolbarActions = <>
    {groupColumns.length > 0 && !groupIn && <GroupMenu lang={lang} value={groupBy ?? ''} options={groupColumns} onChange={changeGroup} />}
    {!sizeIn && <TableSizeMenu lang={lang} value={tableSize} onChange={setTableSize} />}
    {!columnsIn && columnsPopover}
    {/* Toolbar D (#172): fixed order [컬럼] [복사] [내보내기 ▾]; the opt-in 「그룹」 menu (#556d) sits before 「컬럼」 — both change what the rows show, and a table without a groupable column keeps the order above. */}
    {canExport && !copyIn && <TableCopyButton hasSelection={copySelectionCount > 0} copying={copying}
      copyLabel={copyLabel} copyHelp={copyHelp} runCopy={runCopy} open={copyTip} onOpenChange={open => setCopyTip(!withholding && open)} />}
    {canExport && !exportIn && <DropdownMenu onOpenChange={onExportOpenChange}>
      <DropdownMenuTrigger asChild>
        {/* aria-disabled, not native disabled (#173 UX P2-2): the trigger stays focusable so Radix can return
            focus here after an item runs. Keeping pointer events lets a second press keep focus while busy (#4819);
            pointer presses do not open the menu while busy, and the keyboard can still open the menu with its items
            disabled (#173 review N-P3-1); runExport also guards re-entry. The polite status is announced separately. */}
        {/* eslint-disable-next-line shadcn/no-restyle -- keeps the variant's own resting fill while busy: the button must stay a pointer target so a second press keeps focus (#4819) */}
        <Button variant="secondary" size="toolbar" className="aria-disabled:opacity-50 aria-disabled:hover:bg-surface-raised aria-disabled:on-canvas-band:hover:bg-transparent"
          aria-disabled={exporting || withholding || undefined} aria-busy={exporting || undefined}
          onPointerDown={e => { if (exporting || withholding) e.preventDefault(); }}
          onClick={e => { if (exporting || withholding) e.preventDefault(); }}>
          <Download className="size-3.5" aria-hidden />{t('export')}
          {exporting ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">{exportBody}</DropdownMenuContent>
    </DropdownMenu>}
    {columnsIn ? columnsPopover : moreMenu}
    {/* The overflow 복사 item's description lives outside the portaled menu so the menu's item text stays the label (aria-describedby). */}
    {copyIn && <span id={copyHelpId} className="sr-only">{copyHelp}</span>}
    {/* Visually hidden (width-stable) so screen readers hear what the export is preparing (#173 UX P2-3). */}
    {/* Always mounted while export is available; only the text changes, so screen readers announce it (#173 review N-P3-2). */}
    {canExport && <span role="status" className="sr-only" data-testid="export-status">{[exportNote, copyNote].filter(Boolean).join(' · ')}</span>}
  </>;

  const actions = withholding === undefined ? toolbarActions : <TransientOverlayScope active={!withholding}>{toolbarActions}</TransientOverlayScope>;
  return <ColumnsPopoverStateProvider>
    {visible && <div ref={toolbarRef} data-table-toolbar className={className}>
      {children}
      <div className={cn('flex items-center gap-2', merged ? 'ml-auto min-w-0 max-w-full flex-wrap justify-end' : 'shrink-0')}>
        {summary}
        {controlsRef ? <div ref={controlsRef} data-table-controls className={cn('flex shrink-0 items-center gap-2', pageControls && 'max-w-full flex-wrap justify-end')}>{pageControls}{actions}</div> : actions}
      </div>
    </div>}
  </ColumnsPopoverStateProvider>;
}
