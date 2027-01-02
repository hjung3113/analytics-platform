import { useCallback, useId, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import type { Lang, useMessages } from '@ap/kernel';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuPortal, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@ap/ui';
import type { CHART_MESSAGES } from './messages';
import { PanelListRows } from '../workspace/PanelListRows';
import type { AnalysisChartHorizontalOptions, ChartPoint, ChartPointAction, ChartSeries } from './AnalysisChartFrame';
import { absentLabel } from './chartApplicability';
import { chartPointKey, statusText, type ChartStatus } from './chartStatus';
import { valueWithUnit } from './chartUnit';
import type { FramePointEntry, useFramePointActivation, useFramePointSelection } from './useFramePoints';
import type { useFrameSelectionOutput } from './useFrameSelectionOutput';
import type { PointMenuAnchor, usePointMenu } from './usePointMenu';

type Messages = ReturnType<typeof useMessages<keyof typeof CHART_MESSAGES>>;
type MenuProps = {
  menu: ReturnType<typeof usePointMenu<string>>;
  menuAnchor: PointMenuAnchor | undefined;
  menuActions: readonly ChartPointAction[];
  pointMenuOpen: boolean;
  menuPoint: ChartPoint | undefined;
};

function FramePointMenuContent({ menu, menuAnchor, menuActions, pointMenuOpen, menuPoint }: MenuProps) {
  return <ChartActionMenuContent anchor={menuAnchor} contentRef={menu.contentRef} onCloseAutoFocus={menu.onCloseAutoFocus}
    actions={menuActions.map(action => ({ ...action, onSelect: () => {
      if (!pointMenuOpen || !menuPoint) return;
      if (action.keepsFocus) menu.stayOnChart();
      action.onSelect(menuPoint);
    } }))} />;
}

type ChartMenuChoice = { id: string; label: string; note?: string; sample?: ReactNode; disabled?: boolean; disabledReason?: string; onSelect: () => void };
type ChartMenuGroup = { id: string; label: string; title: string; items: readonly ChartMenuChoice[] };
export type ChartMenuItem = ChartMenuChoice | ChartMenuGroup;
type ChartMenuEntryGroup = {
  id: string; label: string; note?: string; sample?: ReactNode; title: string;
  items: readonly ChartMenuEntry[];
  onOpenChange?: (open: boolean) => void;
};
export type ChartMenuEntry = ChartMenuChoice | ChartMenuEntryGroup;

function ChartActionChoice({ action }: { action: ChartMenuChoice }) {
  if (action.disabledReason) return <PanelListRows presentation="named-menu"
    rows={[{ id: action.id, label: action.label, reason: action.disabledReason }]} />;
  return <DropdownMenuItem disabled={action.disabled} className="focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
    onSelect={action.onSelect}>{action.sample}{action.note ? <span className="min-w-0 break-words">{action.label}
      <span className="block text-xs text-text-secondary">{action.note}</span>
    </span> : action.label}</DropdownMenuItem>;
}

function ChartActionGroup({ action }: { action: ChartMenuEntryGroup }) {
  const [open, setOpen] = useState(false);
  const [triggerRevision, setTriggerRevision] = useState(0);
  const returnFocus = useRef(false);
  const trigger = useCallback((node: HTMLDivElement | null) => {
    if (!node || !returnFocus.current) return;
    returnFocus.current = false;
    node.focus({ preventScroll: true });
  }, []);
  const heading = useId();
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    action.onOpenChange?.(next);
  };
  const dismiss = () => {
    // Unmount the Radix trigger to cancel its private hover timer.
    returnFocus.current = true;
    handleOpenChange(false);
    setTriggerRevision(revision => revision + 1);
  };
  return <DropdownMenuSub open={open} onOpenChange={handleOpenChange}>
    <DropdownMenuSubTrigger key={triggerRevision} ref={trigger} className="[&>svg]:shrink-0">{action.sample}{action.note ? <span className="min-w-0 break-words">{action.label}
      <span className="block text-xs text-text-secondary">{action.note}</span>
    </span> : action.label}</DropdownMenuSubTrigger>
    <DropdownMenuPortal>
      <DropdownMenuSubContent aria-labelledby={heading}
        className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] max-w-96 overflow-y-auto"
        onEscapeKeyDown={event => {
          event.preventDefault();
          dismiss();
        }}
        onKeyDown={event => {
          if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
          const closeKey = event.currentTarget.dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
          if (event.key !== closeKey) return;
          event.preventDefault();
          dismiss();
        }}>
        <DropdownMenuLabel id={heading}>{action.title}</DropdownMenuLabel>
        {action.items.map(item => 'items' in item ? <ChartActionGroup key={item.id} action={item} />
          : <ChartActionChoice key={item.id} action={item} />)}
      </DropdownMenuSubContent>
    </DropdownMenuPortal>
  </DropdownMenuSub>;
}
export function ChartActionMenuContent({ anchor, contentRef, onCloseAutoFocus, onPointerDownOutside, actions, title, note }: {
  anchor?: PointMenuAnchor; contentRef: Ref<HTMLDivElement>; onCloseAutoFocus: (event: Event) => void;
  onPointerDownOutside?: ComponentPropsWithoutRef<typeof DropdownMenuContent>['onPointerDownOutside'];
  actions: readonly ChartMenuEntry[]; title?: string; note?: string;
}) {
  const heading = useId();
  return <DropdownMenuContent ref={contentRef} align={anchor ? 'start' : 'end'} side={anchor?.kind === 'point' ? 'right' : 'bottom'}
    sideOffset={anchor?.kind === 'pointer' ? 0 : undefined} collisionPadding={anchor ? 8 : undefined}
    className={title ? 'max-h-(--radix-dropdown-menu-content-available-height) max-w-96 overflow-y-auto' : undefined}
    {...(title && { 'aria-labelledby': heading })} onCloseAutoFocus={onCloseAutoFocus} onPointerDownOutside={onPointerDownOutside}>
    {title && <DropdownMenuLabel className="max-w-96 break-words"><span id={heading}>{title}</span>
      {note && <span className="block text-xs font-normal text-text-secondary">{note}</span>}
    </DropdownMenuLabel>}
    {actions.map(action => 'items' in action ? <ChartActionGroup key={action.id} action={action} />
      : <ChartActionChoice key={action.id} action={action} />)}
  </DropdownMenuContent>;
}

export function FrameAnchoredPointMenu({ menu, menuAnchor, menuActions, pointMenuOpen, menuPoint, closePointMenu, m }: MenuProps & {
  closePointMenu: ReturnType<typeof usePointMenu>['close'];
  m: Messages;
}) {
  return menuAnchor && <ChartAnchoredActionMenu anchor={menuAnchor} open={pointMenuOpen} close={closePointMenu} label={m('chartPointActions')}>
    <FramePointMenuContent {...{ menu, menuAnchor, menuActions, pointMenuOpen, menuPoint }} />
  </ChartAnchoredActionMenu>;
}

export function ChartAnchoredActionMenu({ anchor, open, close, label, children }: {
  anchor: PointMenuAnchor; open: boolean; close: () => void; label: string; children: ReactNode;
}) {
  return <DropdownMenu open={open} onOpenChange={next => { if (!next) close(); }}>
    {createPortal(<DropdownMenuTrigger asChild>
      <span className="pointer-events-none fixed left-(--point-menu-left) top-(--point-menu-top) h-(--point-menu-height) w-(--point-menu-width)"
        style={{
          '--point-menu-left': `${anchor.left}px`, '--point-menu-top': `${anchor.top}px`,
          '--point-menu-width': `${anchor.kind === 'point' ? anchor.width : 0}px`,
          '--point-menu-height': `${anchor.kind === 'point' ? anchor.height : 0}px`,
        } as CSSProperties}>
        <span className="sr-only">{label}</span>
      </span>
    </DropdownMenuTrigger>, document.body)}
    {children}
  </DropdownMenu>;
}

export function FramePointTools({
  brushMode, selectedPoint, noActions, points, setSelectedPointKey, horizontal, onActiveCategoryChange,
  pointEntries, itemPointText, labelOf, lang, fmtOf, unitOf, extremeText, pointBoundsText, statusEnabled,
  resolvedStatus, choosePoint, setOutput, urlSet, canDrill, activatePoint, hasPointActions, menu, menuAnchor,
  menuActions, pointMenuOpen, menuPoint, openPointMenu, closePointMenu, m,
}: MenuProps & {
  brushMode: boolean;
  selectedPoint: ChartPoint | undefined;
  noActions: boolean;
  points: ChartPoint[];
  setSelectedPointKey: ReturnType<typeof useFramePointSelection>['setSelectedPointKey'];
  horizontal: boolean;
  onActiveCategoryChange: AnalysisChartHorizontalOptions['onActiveCategoryChange'];
  pointEntries: FramePointEntry[];
  itemPointText: (entry: FramePointEntry) => string | undefined;
  labelOf: (x: string) => string;
  lang: Lang;
  fmtOf: (series: ChartSeries) => (value: number) => string;
  unitOf: (series: ChartSeries) => string;
  extremeText: (point: ChartPoint) => string;
  pointBoundsText: (point: ChartPoint) => string;
  statusEnabled: boolean;
  resolvedStatus: (point: ChartPoint) => ChartStatus | undefined;
  choosePoint: ReturnType<typeof useFramePointSelection>['choosePoint'];
  setOutput: boolean;
  urlSet: ReturnType<typeof useFrameSelectionOutput>['urlSet'];
  canDrill: boolean;
  activatePoint: ReturnType<typeof useFramePointActivation>['activatePoint'];
  hasPointActions: boolean;
  openPointMenu: (point: ChartPoint, opener: HTMLElement | null) => void;
  closePointMenu: ReturnType<typeof usePointMenu>['close'];
  m: Messages;
}) {
  const pointActionsDisabled = brushMode || !selectedPoint || noActions;
  const selectedKey = selectedPoint ? chartPointKey(selectedPoint) : '';
  const options = pointEntries.map(entry => {
    const { key, point, series } = entry;
    const itemLabel = itemPointText(entry);
    if (itemLabel !== undefined) return { key, label: itemLabel };
    const value = point.value === null ? absentLabel('null', lang) : valueWithUnit(fmtOf(series)(point.value), unitOf(series));
    const status = statusEnabled ? resolvedStatus(point) : undefined;
    const label = `${labelOf(point.x)} · ${series.name} · ${value}${extremeText(point)}${pointBoundsText(point)}${status ? ` · ${statusText(status)}` : ''}`;
    return { key, label };
  });
  const noPointsLabel = m('chartNoPoints');
  const selectedLabel = options.find(option => option.key === selectedKey)?.label ?? noPointsLabel;

  return <div className="flex flex-wrap items-center gap-1">
    {/* The native select contributes the width of its longest option. The overlay ellipsizes the closed value without clipping the native option text. */}
    <div className="grid w-max min-w-0 max-w-72 grid-cols-[minmax(0,1fr)] rounded-md border border-border-control bg-surface-card text-xs has-focus-visible:ring-2 has-focus-visible:ring-focus-ring forced-colors:has-focus-visible:outline-2 forced-colors:has-focus-visible:outline-offset-2">
      <select aria-label={m('chartSelectPoint')} title={selectedLabel} value={selectedKey} disabled={brushMode || !points.length}
        className="peer col-start-1 row-start-1 min-w-0 appearance-none py-1 pl-2 pr-7 opacity-0" onChange={event => {
          const key = event.target.value;
          setSelectedPointKey(key);
          const picked = points.find(point => chartPointKey(point) === key);
          if (horizontal && picked) onActiveCategoryChange?.(picked.x, 'keyboard');
        }}>
        {!points.length && <option value="">{noPointsLabel}</option>}
        {options.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
      </select>
      <span aria-hidden="true" className="pointer-events-none col-start-1 row-start-1 flex min-w-0 items-center justify-between gap-1 px-2 peer-disabled:opacity-50">
        <span className="min-w-0 truncate">{selectedLabel}</span>
        <ChevronDown className="size-3 shrink-0" />
      </span>
    </div>
    <Button type="button" variant="ghost" size="toolbar" disabled={brushMode || !selectedPoint} onClick={() => { if (selectedPoint) choosePoint(selectedPoint, { add: false }); }}>{m('chartSelectOnlyPoint')}</Button>
    <Button type="button" variant="ghost" size="toolbar" disabled={brushMode || !selectedPoint} onClick={() => { if (selectedPoint) choosePoint(selectedPoint, { add: true }); }}>{m(setOutput && selectedPoint && urlSet?.values.includes(selectedPoint.x) ? 'chartRemovePoint' : 'chartAddPoint')}</Button>
    {canDrill && <Button type="button" variant="ghost" size="toolbar" disabled={brushMode || !selectedPoint} onClick={() => { if (selectedPoint && !brushMode) activatePoint(selectedPoint, { reveal: true }); }}>{m('chartActivatePoint')}</Button>}
    {hasPointActions && <DropdownMenu open={!menuAnchor && pointMenuOpen} onOpenChange={open => {
      if (open && selectedPoint && !pointActionsDisabled) openPointMenu(selectedPoint, menu.triggerRef.current);
      else if (!open) closePointMenu();
    }}>
      <DropdownMenuTrigger asChild disabled={pointActionsDisabled}>
        <Button type="button" ref={menu.triggerRef} variant="ghost" size="toolbar">{m('chartPointActions')}</Button>
      </DropdownMenuTrigger>
      {!menuAnchor && <FramePointMenuContent {...{ menu, menuAnchor, menuActions, pointMenuOpen, menuPoint }} />}
    </DropdownMenu>}
    {brushMode && <span className="text-tiny text-text-secondary">{m('chartBrushDisablesPointActions')}</span>}
  </div>;
}
