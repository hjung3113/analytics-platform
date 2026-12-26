import { useState } from 'react';
import { AnalysisChart, type AnalysisChartProps } from '@ap/components';
import type { Text } from '@ap/contracts';
import { useI18n } from '@ap/kernel';
import { Button, cn, NavCurrentMarker, navRowVariants, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@ap/ui';
import { T } from './text';

const ROWS = [['PHOTO0103', 42], ['PHOTO0107', 36], ['PHOTO0112', 31], ['PHOTO0118', 24]] as const;
const SHARES = [['Pump', 41, 'chart-series-1'], ['Vent', 33, 'chart-series-2'], ['Slit', 26, 'chart-series-3'], ['Lift', 19, 'chart-series-4'], ['Chuck', 14, 'chart-series-5']] as const;
const MENUS = [T.equipmentStatus, T.operationTime, T.metrics];

/** Real parts with made-up values in the theme in use. A row and its bar are one selection, which lives here alone. */
export function Preview() {
  const { tx } = useI18n();
  const [picked, setPicked] = useState<string>(ROWS[1][0]);
  const chart = (title: Text, id: string, spec: AnalysisChartProps['spec']) => <div className="grid min-w-0 content-start gap-2">
    {/* The chart carries the same title for a screen reader. */}
    <p aria-hidden className="t-card-title">{tx(title)}</p><AnalysisChart chartId={id} title={tx(title)} unit={tx(T.seconds)} chrome="minimal" trust={null} height={260} spec={spec} />
  </div>;
  return <div data-settings-preview className="flex min-h-0 overflow-hidden rounded-lg border border-border-subtle bg-surface-canvas elevation-panel">
    <div className="grid w-44 shrink-0 content-start gap-1 border-r border-border-chrome bg-surface-sidebar p-3 text-sm">
      {MENUS.map(label => { const current = label === T.operationTime; return <div key={label.ko} className={navRowVariants({ active: current, inert: !current })}>{current && <NavCurrentMarker />}{tx(label)}</div>; })}
    </div>
    <div className="grid min-w-0 flex-1 content-start gap-4 p-5">
      <div className="flex items-center justify-between gap-3">
        <p className="t-section-title">{tx(T.operationTime)}</p>
        <div className="flex gap-2"><Button type="button" size="sm">{tx(T.query)}</Button><Button type="button" variant="secondary" size="sm">{tx(T.clear)}</Button></div>
      </div>
      <div className="overflow-hidden rounded-lg border border-border-subtle bg-surface-card"><Table density="compact" aria-label={tx(T.operationTime)}>
        <TableHeader><TableRow><TableHead>{tx(T.equipment)}</TableHead><TableHead align="end">{tx(T.time)}</TableHead></TableRow></TableHeader>
        <TableBody>{ROWS.map(([id, value]) => <TableRow key={id} current={id === picked}>
          <TableCell><button type="button" onClick={() => setPicked(id)} className={cn('rounded-xs text-text-link focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring', id === picked && 'font-semibold')}>{id}</button></TableCell>
          <TableCell align="end">{value}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
      <div className="grid grid-cols-2 gap-4">
        {chart(T.chart, 'settings-preview-time', { kind: 'topNBar', defaultExpanded: true, selectedId: picked, onItemClick: setPicked, items: ROWS.map(([id, value]) => ({ id, label: id, value, colorToken: 'chart-series-1' as const })) })}
        {chart(T.share, 'settings-preview-share', { kind: 'donut', slices: SHARES.map(([id, value, color]) => ({ id, label: id, value, color })) })}
      </div>
    </div>
  </div>;
}
