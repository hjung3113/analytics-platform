import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { Lang, useMessages } from '@ap/kernel';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@ap/ui';
import type { COMPONENTS_MESSAGES } from '../messages';
import type { AnalysisChartHorizontalOptions, ChartPoint, ChartPointAction, ChartSeries } from './AnalysisChartFrame';
import { unknownLabel } from './analysisChartShared';
import { chartPointKey, statusText, type ChartStatus } from './chartStatus';
import type { FramePointEntry, useFramePointActivation, useFramePointMenu, useFramePointSelection } from './useFramePoints';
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
    {menuActions.map(action => <DropdownMenuItem key={action.id} disabled={action.disabled} className="focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring" onSelect={() => {
      if (!pointMenuOpen || !menuPoint) return;
      if (action.keepsFocus) menu.stayOnChart();
      action.onSelect(menuPoint);
    }}>{action.label}</DropdownMenuItem>)}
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
  openPointMenu: ReturnType<typeof useFramePointMenu>['openPointMenu'];
  closePointMenu: ReturnType<typeof usePointMenu>['close'];
  m: Messages;
}) {
  const pointActionsDisabled = brushMode || !selectedPoint || noActions;
  return <div className="flex flex-wrap items-center gap-1">
    <select aria-label={m('chartSelectPoint')} value={selectedPoint ? chartPointKey(selectedPoint) : ''} disabled={brushMode || !points.length}
      className="max-w-56 rounded-md border border-border-control bg-surface-card px-2 py-1 text-xs" onChange={event => {
        const key = event.target.value;
        setSelectedPointKey(key);
        const picked = points.find(point => chartPointKey(point) === key);
        if (horizontal && picked) onActiveCategoryChange?.(picked.x, 'keyboard');
      }}>
      {!points.length && <option value="">{m('chartNoPoints')}</option>}
      {pointEntries.map(entry => {
        const { key, point, series } = entry;
        return <option key={key} value={key}>{itemPointText(entry) ?? <>
          {labelOf(point.x)} · {series.name} · {point.value === null ? unknownLabel(lang) : fmtOf(series)(point.value)}{point.value !== null ? ` ${unitOf(series)}` : ''}{extremeText(point)}{pointBoundsText(point)}{statusEnabled && resolvedStatus(point) ? ` · ${statusText(resolvedStatus(point))}` : ''}
        </>}</option>;
      })}
    </select>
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
