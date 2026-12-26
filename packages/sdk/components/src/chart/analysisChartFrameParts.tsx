import { useContext, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Button, cn, InfoTip, Popover, PopoverContent, PopoverTrigger } from '@ap/ui';
import { formatMetricVersion, type Assessment } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import type { ChartChrome, ChartChromeOptions } from './chartChrome';
import type { AnalysisChartFrameProps } from './AnalysisChartFrame';
import { chartTrustText, sameTrustFooter, type ChartTrust } from '../state/trustFormat';
import { DataTrustIndicatorContent } from '../state/DataTrustIndicator';
import { fillPart, type PanelShown } from './usePanelFit';
import { DeclaredQueryPanelContext, QueryPanelTrustContext } from '../workspace/panelContext';

/** Internal frame fragments: preserve the time-series frame's element tree. */
export function AnalysisChartPart({ enabled, body, bounded, floor, children }: { enabled: boolean; body?: boolean; bounded?: boolean; floor?: boolean; children: ReactNode }) {
  if (!enabled) return <>{children}</>;
  return body ? <div data-analysis-chart-body className={cn('flex flex-1 flex-col', floor ? 'min-h-min' : bounded && 'min-h-0')}>{children}</div>
    : <div data-analysis-chart-head>{children}</div>;
}

export function ChartCardHeader({ title, subtitle, actions, reserveCorner }: { title: ReactNode; subtitle?: ReactNode; actions: ReactNode; reserveCorner: boolean }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  return <header className={cn('flex flex-wrap items-start justify-between gap-2 px-4 pt-3', reserveCorner && 'pr-12')}>
    <div className="min-w-0">
      {title}
      {subtitle}
    </div>
    <div role="toolbar" aria-label={m('chartActions')} className="ml-auto flex flex-wrap items-center justify-end gap-1">{actions}</div>
  </header>;
}

export function ChartZoomButton({ label, icon: Icon, onClick, disabled = false, reason, reasonId }: {
  label: string; icon: LucideIcon; onClick: () => void; disabled?: boolean; reason?: string; reasonId?: string;
}) {
  const described = disabled && reason ? reasonId : undefined;
  return <Button size="icon-xs" variant="ghost" aria-label={label} title={described ? reason : label} aria-describedby={described} disabled={disabled} onClick={onClick}><Icon className="size-3.5" aria-hidden /></Button>;
}

/** `hints`: how to use the chart (or extra selection details in a low panel), one block each. */
export function chartDescriptionContent(description: ReactNode, hints: readonly (ReactNode | false | undefined)[]) {
  const lines = hints.filter(hint => hint !== false && hint !== undefined && hint !== null && hint !== '');
  if (!lines.length) return description;
  return <>
    {description && <div>{description}</div>}
    {lines.map((hint, i) => <p key={i} className={cn((description || i > 0) && 'mt-2')}>{hint}</p>)}
  </>;
}

export function ChartHeading({ titleId, title, description, hints = [], descriptionId, metricVersion, compact = false, hideTitle = false }: { hideTitle?: boolean; titleId: string; title: ReactNode; description?: ReactNode; hints?: readonly (ReactNode | false | undefined)[]; descriptionId?: string; metricVersion?: string; compact?: boolean }) {
  const { t } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const [infoFocused, setInfoFocused] = useState(false);
  const info = chartDescriptionContent(compact || infoFocused ? description : undefined, hints);
  // The resolved chrome level decides whether the title is already carried by a workspace tab.
  return <div className="min-w-0">
    <div className="flex items-center gap-1">
      <h2 id={titleId} className={cn('t-card-title', hideTitle && 'sr-only')}>{title}</h2>
      {/* Compact charts carry the description in an InfoTip (#2364): a persistent sr-only copy describes the button, so screen readers get it
          without the tooltip. Full charts show it as the visible subtitle below; a focused ⓘ stays mounted when the chart leaves compact size. */}
      {info && (!description && hints.some(Boolean)
        ? <span className="contents" data-fill-tip=""><InfoTip label={m('chartDescription')} descriptionId={descriptionId} onFocus={() => setInfoFocused(compact)} onBlur={() => setInfoFocused(false)}>{info}</InfoTip></span>
        : <InfoTip label={m('chartDescription')} descriptionId={descriptionId} onFocus={() => setInfoFocused(compact)} onBlur={() => setInfoFocused(false)}>{info}</InfoTip>)}
    </div>
    {hideTitle && metricVersion && <span className="sr-only">{t('metricVersion')} {formatMetricVersion(metricVersion)}</span>}
    {((!compact && description) || (!hideTitle && metricVersion)) && <p className="t-caption">{!compact && description}{!hideTitle && metricVersion && <>{!compact ? ' · ' : null}<span className="tabular">{t('metricVersion')} {formatMetricVersion(metricVersion)}</span></>}</p>}
  </div>;
}

export function ChartTrustFooter({ trust: input, assessments, metricVersion, singleLine }: { trust?: ChartTrust; assessments?: Assessment[]; metricVersion?: string; singleLine?: boolean }) {
  const { t, lang } = useI18n();
  const declared = useContext(DeclaredQueryPanelContext);
  const queryPanelTrust = useContext(QueryPanelTrustContext);
  const trustText = chartTrustText(input, lang);
  const panelText = queryPanelTrust?.text ?? declared?.trust;
  const contractsTrust = input && 'updatedAt' in input ? input : input?.trust ?? null;
  const matchingResult = !queryPanelTrust || (
    (!contractsTrust || contractsTrust === queryPanelTrust.trust)
    && (!assessments || assessments === queryPanelTrust.assessments)
  );
  const duplicate = matchingResult && trustText != null && panelText != null && sameTrustFooter(trustText, panelText);
  const showTrust = !duplicate && input != null;
  // singleLine: each item stays whole and a narrow pane wraps between items, never a sideways scroll.
  const item = singleLine ? 'whitespace-nowrap' : undefined;
  if (!showTrust && !metricVersion) return null;
  const footerDetails = input && !('updatedAt' in input) ? input : undefined;
  return <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border-subtle px-4 py-1 t-caption tabular">
    {showTrust && <DataTrustIndicatorContent trust={contractsTrust} assessments={assessments} footerDetails={footerDetails} wrap className="min-h-6" />}
    {metricVersion && <span className={item}>{t('metricVersion')} {formatMetricVersion(metricVersion)}</span>}
  </footer>;
}

export function ChartLegendLabel({ name, children = name }: { name: string; children?: ReactNode }) {
  return <span className="min-w-0 max-w-full truncate" title={name}>{children}</span>;
}

/** Shared overflow popover used by a fitted legend («+N») and a fitted note list («주석 N»). */
export function ChartOverflowPopover({ label, trigger, open, onOpenChange, children }: {
  label: string;
  trigger: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return <Popover open={open} onOpenChange={onOpenChange}>
    <PopoverTrigger asChild>{trigger}</PopoverTrigger>
    <PopoverContent align="start" aria-label={label} className="max-h-96 w-auto max-w-80 overflow-y-auto">
      {children}
    </PopoverContent>
  </Popover>;
}

/** Internal standard-chrome layout. Full/minimal retain their original plot tree. */
export function ChartLegendLayout({ enabled, row = true, keys: named = true, placement = 'top', legend, caption, fill, floor, fitted, round = false, fit, full, children }: { enabled: boolean; /** false = the legend has nothing to say, so it takes no place. The plot keeps its element, because keys come and go with the data. */ row?: boolean; /** false = no series keys (`legend={false}`): what is left (a hint, the caption) is plain text, not a focusable 범례 group. */ keys?: boolean; fill?: boolean; /** Frame only (#2869): the row is at least as tall as its contents, so a plot with its own floor is never clipped; the plot is size-contained and the side keys have no height of their own, so neither feeds that height. */ floor?: boolean; /** Fitted donut (#2933): the side keys take the row's height without adding to it, also where the row's height is not set. Keys above or below the ring give way down to one line, and the row keeps the ring (112px) and that line (24px, padding included), so no line under it is drawn over them (#4557). */ fitted?: boolean; /** Round chart (#4560 M3): with a side legend, ring and legend together are centred in the card. */ round?: boolean; placement?: ChartChromeOptions['legendPlacement']; /** What a low panel shows. */ fit?: PanelShown | null; /** The legend that «+N» opens: every key, with ids of its own and without the unit and the colour ramp, which stay in the row. */ full?: () => ReactNode; legend: ReactNode; caption?: ReactNode; children: ReactNode }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  if (!enabled) return <>{children}</>;
  const side = placement === 'side';
  const centerSide = side && round && row;
  const fittedLegend = fit != null;
  const cut = fit?.cut;
  const list = <div {...fillPart(side ? 'side' : 'legend')} tabIndex={named ? 0 : undefined} role={named ? 'group' : undefined} aria-label={named ? m('chartLegend') : undefined} className={cn('t-caption', !side && !fitted && 'shrink-0', side ? cn('flex min-h-0 flex-1 flex-col gap-1 overflow-x-hidden px-2 py-1 [&>*]:shrink-0', fittedLegend ? 'overflow-hidden' : 'overflow-y-auto [scrollbar-gutter:stable]') : cn('flex max-h-20 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 whitespace-nowrap px-2 py-1', fittedLegend ? 'overflow-hidden' : 'overflow-y-auto'), side && fitted && 'basis-0', !side && fitted && 'min-h-6 shrink', cut && 'relative overflow-hidden [&_[data-legend-hidden]]:invisible')}
    // eslint-disable-next-line shadcn/no-inline-styles -- the height of the lines that the panel has room for
    style={cut && (side ? { maxHeight: 'none' } : { height: cut.height, maxHeight: 'none' })}>
    {legend}
    {caption && <span className="min-w-0 max-w-56 truncate text-text-muted" title={typeof caption === 'string' ? caption : undefined}>{caption}</span>}
    {cut && <ChartOverflowPopover label={m('chartLegend')} trigger={
      <button type="button" {...fillPart('more')} aria-label={m('chartLegendMore', { count: cut.hidden })}
        className="absolute flex items-center rounded border border-border-control px-1 text-xs leading-none text-text-secondary hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
        // eslint-disable-next-line shadcn/no-inline-styles -- behind the last entry of the line
        style={{ left: cut.left, top: cut.top, height: cut.line }}>+{cut.hidden}</button>
    }>
      <div className="flex flex-col items-start gap-2 t-caption">
        {full?.()}
        {caption && <span className="text-text-muted">{caption}</span>}
      </div>
    </ChartOverflowPopover>}
  </div>;
  // A fitted donut's row (#2933) may have no set height (the card grows with the page), where `flex-1`'s 0% basis falls back to the
  // list's content height and the keys made the row taller; a 0px basis contributes nothing, and the stretched column still gives the
  // list the row's full height (plot floor 112px inside the 256px card), so it never collapses to 0 the way `h-0 min-h-full` did there.
  // Side keys (#2889): as wide as the longest name, between 128px and the smaller of 224px and 40% of the chart row (a narrow panel keeps 128px for the plot's sake); a longer name ends in an ellipsis with its full `title`. The
  // column in a fill row has no height of its own (h-0, then min-h-full of the row, which is definite there), so the list scrolls inside the
  // row instead of making it taller (#2869 floor); a column flexbox would still count the list's content height, hence the explicit 0. A
  // fixed-size row takes its height from content, where the percentage would not resolve, so its column keeps its own (auto) height as
  // before. Items never shrink vertically; the list scrolls.
  const keys = side ? <div data-testid="chart-side-legend" className={cn('flex w-max min-w-32 max-w-[min(14rem,40%)] shrink-0 flex-col', fill && 'h-0 min-h-full')}>{list}</div> : list;
  return <div data-testid="chart-legend-layout" hidden={fit?.table?.place === 'instead'} data-legend-placement={placement} className={cn('flex min-w-0 flex-1', (floor || fit != null) ? 'min-h-min' : fitted && !side ? 'min-h-34' : 'min-h-0', fill && 'basis-0 overflow-hidden', side ? 'flex-row' : 'flex-col', centerSide && 'justify-center')}>
    {row && placement === 'top' && keys}
    {side ? <div className={cn('flex min-w-0 flex-col', fit ? 'min-h-min' : 'min-h-0', centerSide ? 'aspect-square max-h-full shrink' : 'flex-1')}>{children}</div> : children}
    {row && placement !== 'top' && keys}
  </div>;
}

/** What the selection summary under the plot has to show; facts only, no element state. */
export type SummaryFacts = {
  chrome: ChartChrome;
  summary?: AnalysisChartFrameProps['summary'];
  selection: boolean;
  preview: boolean;
  applyPeriod: boolean;
  note: boolean;
  clipNotice: boolean;
  annotationAlert: boolean;
  annotations: number;
  ownAnnotation: boolean;
  /** A controlled active row the plot draws. */
  activeRow: boolean;
  selectedPoint: boolean;
  /** Row groups, point status or bounds give a selected point a detail line. */
  pointDetail: boolean;
  /** The selected point's series has a min/max or all-equal line. */
  pointExtremes: boolean;
};

export type SummaryPresentation = {
  /** `summary="quiet"` applies (compact chrome only). */
  quiet: boolean;
  /** The summary region renders at all. */
  show: boolean;
  /** Quiet and nothing to say: the region stays for screen readers only (`sr-only`). */
  rest: boolean;
  /** The region holds its own controls, so it is not a tab stop itself. */
  hasControls: boolean;
  /** Compact chrome with only text: the region is a tab stop so keyboard users can read it. */
  focusable: boolean;
};

/** The selection summary display rules of AnalysisChartFrame (#2472). Pure, so the rules read as one table. */
export function summaryPresentation(f: SummaryFacts): SummaryPresentation {
  const compact = f.chrome !== 'full';
  const quiet = compact && f.summary === 'quiet';
  const feedback = f.preview || f.note || f.clipNotice || f.annotationAlert || f.annotations > 0;
  const show = f.selection || feedback || f.activeRow || (f.selectedPoint && (f.pointDetail || f.pointExtremes));
  const rest = quiet && !f.selection && !feedback;
  const hasControls = f.selection || (f.preview && f.applyPeriod) || f.annotationAlert || f.ownAnnotation;
  return { quiet, show, rest, hasControls, focusable: show && compact && !hasControls && !rest };
}
