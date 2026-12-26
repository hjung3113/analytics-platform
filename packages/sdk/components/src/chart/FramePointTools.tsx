import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import type { Lang, useMessages } from '@ap/kernel';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@ap/ui';
import type { COMPONENTS_MESSAGES } from '../messages';
import { PanelListRows } from '../workspace/PanelListRows';
import type { AnalysisChartHorizontalOptions, ChartPoint, ChartPointAction, ChartSeries } from './AnalysisChartFrame';
import { absentLabel } from './chartApplicability';
import { chartPointKey, statusText, type ChartStatus } from './chartStatus';
import { valueWithUnit } from './chartUnit';
import type { FramePointEntry, useFramePointActivation, useFramePointSelection } from './useFramePoints';
import type { useFrameSelectionOutput } from './useFrameSelectionOutput';
import type { PointMenuAnchor, usePointMenu } from './usePointMenu';

type Messages = ReturnType<typeof useMessages<keyof typeof COMPONENTS_MESSAGES>>;
type MenuProps = {
  menu: ReturnType<typeof usePointMenu>;
  menuAnchor: PointMenuAnchor | undefined;
  menuActions: readonly ChartPointAction[];
  pointMenuOpen: boolean;
  menuPoint: ChartPoint | undefined;
};

function FramePointMenuContent({ menu, menuAnchor, menuActions, pointMenuOpen, menuPoint }: MenuProps) {
  return <DropdownMenuContent ref={menu.contentRef} align={menuAnchor ? 'start' : 'end'} side={menuAnchor?.kind === 'point' ? 'right' : 'bottom'}
    sideOffset={menuAnchor?.kind === 'pointer' ? 0 : undefined} collisionPadding={menuAnchor ? 8 : undefined} onCloseAutoFocus={menu.onCloseAutoFocus}>
    {menuActions.map(action => {
      if (action.disabledReason) return <PanelListRows key={action.id} presentation="named-menu"
        rows={[{ id: action.id, label: action.label, reason: action.disabledReason }]} />;
      return <DropdownMenuItem key={action.id} disabled={action.disabled} className="focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring" onSelect={() => {
        if (!pointMenuOpen || !menuPoint) return;
        if (action.keepsFocus) menu.stayOnChart();
        action.onSelect(menuPoint);
      }}>{action.label}</DropdownMenuItem>;
    })}
  </DropdownMenuContent>;
}

export function FrameAnchoredPointMenu({ menu, menuAnchor, menuActions, pointMenuOpen, menuPoint, closePointMenu, m }: MenuProps & {
  closePointMenu: ReturnType<typeof usePointMenu>['close'];
  m: Messages;
}) {
  return menuAnchor && <DropdownMenu open={pointMenuOpen} onOpenChange={open => { if (!open) closePointMenu(); }}>
    {createPortal(<DropdownMenuTrigger asChild>
      <span className="pointer-events-none fixed left-(--point-menu-left) top-(--point-menu-top) h-(--point-menu-height) w-(--point-menu-width)"
        style={{
          '--point-menu-left': `${menuAnchor.left}px`, '--point-menu-top': `${menuAnchor.top}px`,
          '--point-menu-width': `${menuAnchor.kind === 'point' ? menuAnchor.width : 0}px`,
          '--point-menu-height': `${menuAnchor.kind === 'point' ? menuAnchor.height : 0}px`,
        } as CSSProperties}>
        <span className="sr-only">{m('chartPointActions')}</span>
      </span>
    </DropdownMenuTrigger>, document.body)}
    <FramePointMenuContent {...{ menu, menuAnchor, menuActions, pointMenuOpen, menuPoint }} />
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
