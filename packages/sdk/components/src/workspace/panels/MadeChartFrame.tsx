import type { ReactNode } from 'react';
import { Inbox, TriangleAlert } from 'lucide-react';
import { CHART_PANEL_OUTPUT_KEY, chartFieldMeta, type ChartConfig, type MenuChartFields, type PanelInstance, type ReadChartPanel } from '@ap/contracts';
import { useI18n, useMessages, usePlatformSelector } from '@ap/kernel';
import { Button } from '@ap/ui';
import { AnalysisChartFrame, type AnalysisChartFrameProps } from '../../chart/AnalysisChartFrame';
import { resolveChartConfig, type ChartConfigRow } from '../../chart/resolveChartConfig';
import { useFocusContextEditor } from '../../filters/QueryBarStatus';
import { COMPONENTS_MESSAGES, OUTCOME_OPEN_CONDITIONS } from '../../messages';
import { StateMessage } from '../../state/StateMessage';

/** A chart the user made from the menu's `chartFields`: what it draws, checked against the menu as it is now. */
export type MadeChartPanel = Pick<Extract<ReadChartPanel, { status: 'ok' }>, 'kind' | 'measure' | 'breakdown' | 'title'> & {
  readonly instance: PanelInstance;
  readonly config: ChartConfig;
  readonly fields: MenuChartFields;
};

/** Why a panel cannot be drawn, in its place. */
export function PanelReason({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return <div className="min-w-0 break-keep wrap-anywhere">
    <StateMessage compact tone="warning" icon={<TriangleAlert className="size-4 shrink-0" aria-hidden />} title={title} body={body} action={action} />
  </div>;
}

type MadeChartFrameProps = {
  chart: MadeChartPanel;
  rows: readonly ChartConfigRow[];
  /** Points the chart draws but does not let the reader pick. The rows alone cannot tell a value that was never observed from one observed without a number, so the menu says which has nothing to follow. Every point can be picked when omitted. */
  isPointSelectable?: AnalysisChartFrameProps['isPointSelectable'];
};

/**
 * Draws a made chart from the rows its menu read: one row per value of the breakdown, and per day (`YYYY-MM-DDTHH:mm:ss`) for a line. A bar
 * publishes its picked values as `<instance id>.selection`. Rows that do not fit the chart name the field instead of drawing part of it.
 *
 * Its chart id is `made:<menu>:<instance>:<measure>:<breakdown>`, each part URI-encoded so that none holds a `:`. Notes are stored under it and
 * exports use it. Instance ids repeat between menus and after a deletion, so the rest keeps the notes of other charts apart, and a saved view
 * finds its own again. Changing this form orphans the notes already stored.
 */
export function MadeChartFrame({ chart: { instance, config, fields, kind, measure, breakdown, title }, rows, isPointSelectable }: MadeChartFrameProps) {
  const { lang, t, tx } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const menuId = usePlatformSelector(platform => platform.route?.menu.id);
  const openConditions = useFocusContextEditor();
  if (rows.length === 0) return <div className="min-w-0 break-keep wrap-anywhere">
    <StateMessage icon={<Inbox className="size-4 shrink-0" aria-hidden />} title={t('stateEmpty')} body={t('stateEmptyBody')}
      action={<Button type="button" variant="secondary" size="sm" onClick={openConditions}>{tx(OUTCOME_OPEN_CONDITIONS)}</Button>} />
  </div>;
  const chartId = ['made', menuId ?? '', instance.id, measure.id, breakdown.id].map(encodeURIComponent).join(':');
  const meta = chartFieldMeta(fields, lang);
  const resolved = resolveChartConfig(config, rows, meta, lang);
  if (resolved.status === 'problem') return <PanelReason title={m('chartPanelCannotDraw', { field: meta[resolved.problem.field]?.label ?? resolved.problem.field })} />;
  return <AnalysisChartFrame chartId={chartId} title={tx(title)} summary="quiet" size="fill" {...resolved.frame} isPointSelectable={isPointSelectable}
    analysisSelectionOutput={kind === 'line' ? undefined : { panelId: instance.id, instanceId: instance.id, key: CHART_PANEL_OUTPUT_KEY }} />;
}
