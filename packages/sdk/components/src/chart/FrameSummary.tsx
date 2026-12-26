import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { wallClockEpochMs } from '@ap/contracts';
import type { useI18n, useMessages } from '@ap/kernel';
import { Button, cn } from '@ap/ui';
import type { COMPONENTS_MESSAGES } from '../messages';
import { releaseFocusLater } from '../state/releaseFocusLater';
import type { AnalysisChartFrameProps, ChartPoint, ChartSeries } from './AnalysisChartFrame';
import { ChartOverflowPopover } from './analysisChartFrameParts';
import { boundText, type BoundProjection } from './chartBounds';
import type { SeriesExtremes } from './chartLanes';
import { valueWithUnit } from './chartUnit';
import type { ChartRowGroups } from './chartRowGroups';
import type { ChartStatus } from './chartStatus';
import { ChartStatusText } from './ChartStatusText';
import type { AnnotationEditor } from './useAnnotationEditor';
import type { Selection, useChartRange } from './useChartRange';
import { fillPart, type PanelShown } from './usePanelFit';

/** The statistics are the only part of the footer that scrolls; they take a tab stop only while they do. */
function SelectionStats({ label, extra = false, hidden = false, children }: { label: string; extra?: boolean; hidden?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setScrolls(element.scrollHeight > element.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [children]);
  return <div ref={box} {...(extra && fillPart('extra'))} hidden={hidden} role="group" aria-label={label} tabIndex={scrolls ? 0 : undefined}
    className="flex max-h-16 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 overflow-y-auto scrollbar-panel focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring">{children}</div>;
}

// `w-max` keeps an item's full line as the column's min-content, so the actions move down before the text wraps; `max-w-full` then wraps it.
const SUMMARY_TEXT = 'w-max max-w-full wrap-break-word tabular';

function AnnotationList({ listRef, inPopover, compactChrome, hasSelection, editor, xType, priorResult, t, m }: {
  listRef?: Ref<HTMLUListElement>;
  inPopover: boolean;
  compactChrome: boolean;
  hasSelection: boolean;
  editor: AnnotationEditor;
  xType: NonNullable<AnalysisChartFrameProps['xType']>;
  priorResult: boolean;
  t: ReturnType<typeof useI18n>['t'];
  m: ReturnType<typeof useMessages<keyof typeof COMPONENTS_MESSAGES>>;
}) {
  return <ul ref={listRef} {...(!inPopover && editor.pendingDelete === null && fillPart('extra'))} className={cn(inPopover ? 'space-y-1 text-tiny text-text-secondary' : 'mt-2 space-y-0.5 border-t border-border-subtle pt-1.5 text-tiny text-text-secondary', !inPopover && compactChrome && hasSelection && editor.note === null && 'max-h-16 overflow-y-auto')}>
    {editor.annotations.map(a => <li key={a.id} className="tabular flex flex-wrap items-center gap-x-1"><span className="mr-1 inline-block size-2 rounded-xs bg-chart-series-3/60 align-middle" aria-hidden />{xType === 'time' && wallClockEpochMs(a.from) !== null && wallClockEpochMs(a.to) !== null ? `${a.from.replace('T', ' ').slice(0, 16)}–${a.to.replace('T', ' ').slice(0, 16)}` : `${a.from}–${a.to}`}: {a.text}
      {!priorResult && a.mine && (editor.pendingDelete === a.id
        ? <div role="group" aria-label={m('chartAnnotationDeleteConfirmGroup', { text: a.text })} className="ml-2 inline-flex items-center gap-1" onFocus={() => { editor.focusOnConfirm.current = true; }} onBlur={e => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          // Removing the focused button also fires focusout (relatedTarget null, activeElement body) while the row is still attached; judge after the commit: a row that is gone keeps ownership.
          const group = e.currentTarget;
          releaseFocusLater(group, () => { editor.focusOnConfirm.current = false; });
        }}>
          <span>{m('chartAnnotationDeletePrompt')}</span>
          <Button size="toolbar" variant="destructive" autoFocus aria-disabled={editor.deleting} onClick={() => void editor.deleteNote(a.id)}>{m('chartAnnotationDeleteConfirm')}</Button>
          <Button size="toolbar" variant="ghost" aria-disabled={editor.deleting} onClick={() => editor.cancelConfirm(a.id)}>{t('cancel')}</Button>
        </div>
        : <Button ref={el => { if (el) editor.deleteButtons.current.set(a.id, el); else editor.deleteButtons.current.delete(a.id); }} size="toolbar" variant="ghost" className="ml-2" aria-label={m('chartAnnotationDeleteLabel', { text: a.text })} onClick={() => editor.startDelete(a.id)}>{m('chartDelete')}</Button>)}
    </li>)}
  </ul>;
}

export function FrameSummary({
  actionsRef, summaryFocusable, quietSummary, compactChrome, quietRest, fit, pointChosen, hasChosenPointLine, preview, drawnActive, labelOf, rowGroups,
  statusEnabled, selectedPoint, allSeries, resolvedStatus, bounds, previousIds, readBound, selectedSeries,
  equalIds, allEqualText, selectedExtremes, fmtOf, averageOf, unitOf, selection, xType, fmt, selectionCounts, nextAnalysis,
  rangeEditorOpen, quickRanges, annotateRange, applyRange, extraSelectionActions, clearSelection, clipNotice,
  confirmPeriod, canAnnotate, editor, noteFormRef, notesButtonRef, annotationAlert, omittedAnnotations, priorResult, t, m,
}: {
  /** The row that holds the selection actions; empty while the next-analysis row holds them. */
  actionsRef: Ref<HTMLDivElement>;
  summaryFocusable: boolean;
  quietSummary: boolean;
  compactChrome: boolean;
  quietRest: boolean;
  fit: PanelShown | null;
  pointChosen: boolean;
  hasChosenPointLine: boolean;
  preview: Selection | null;
  drawnActive: string | null;
  labelOf: (x: string) => string;
  rowGroups: ChartRowGroups | undefined;
  statusEnabled: boolean;
  selectedPoint: ChartPoint | undefined;
  allSeries: ChartSeries[];
  resolvedStatus: (point: ChartPoint) => ChartStatus | undefined;
  bounds: BoundProjection | undefined;
  previousIds: Set<string>;
  /** A declared bound with its unit. */
  readBound: (value: number) => string;
  selectedSeries: ChartSeries | undefined;
  equalIds: Set<string> | undefined;
  allEqualText: string;
  selectedExtremes: SeriesExtremes | undefined;
  fmtOf: (series: ChartSeries) => (value: number) => string;
  /** Writes an average of a series' readings. */
  averageOf: (series: ChartSeries) => (value: number) => string;
  unitOf: (series: ChartSeries) => string;
  selection: Selection | null;
  fmt: (value: string) => string;
  xType: NonNullable<AnalysisChartFrameProps['xType']>;
  selectionCounts: readonly { s: ChartSeries; n: number; avg: number | null; max: number | null }[];
  nextAnalysis: boolean | undefined;
  rangeEditorOpen: boolean;
  quickRanges: ReactNode;
  annotateRange: ReactNode;
  applyRange: ReactNode;
  extraSelectionActions: ReactNode;
  clearSelection: ReactNode;
  clipNotice: ReturnType<typeof useChartRange>['state']['clipNotice'];
  confirmPeriod: ReactNode;
  canAnnotate: boolean;
  editor: AnnotationEditor;
  noteFormRef?: Ref<HTMLFormElement>;
  notesButtonRef?: Ref<HTMLButtonElement>;
  annotationAlert: boolean;
  omittedAnnotations: number;
  priorResult: boolean;
  t: ReturnType<typeof useI18n>['t'];
  m: ReturnType<typeof useMessages<keyof typeof COMPONENTS_MESSAGES>>;
}) {
  const { note, closeEditor, annotations } = editor;
  const [notesPopoverOpen, setNotesPopoverOpen] = useState(false);
  const notesListRef = useRef<HTMLUListElement>(null);
  const [measuredNotesHeight, setMeasuredNotesHeight] = useState(0);
  const pointStatus = selectedPoint && resolvedStatus(selectedPoint);
  const nothingChosen = !pointChosen && !selection && drawnActive === null;
  const workInHand = !!preview || (canAnnotate && note !== null && !!selection) || !!clipNotice || annotationAlert || editor.pendingDelete !== null;
  const hasNotes = omittedAnnotations > 0 || annotations.length > 0;
  const dropQuiet = fit?.quiet === false;
  const dropExtra = fit?.extra === false;
  const inlineConfirm = editor.pendingDelete !== null && !notesPopoverOpen;
  const notesInPopover = annotations.length > 0 && dropExtra && !inlineConfirm;
  useLayoutEffect(() => {
    if (notesInPopover || annotations.length === 0) return;
    const el = notesListRef.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const h = el.getBoundingClientRect().height + (Number.parseFloat(style.marginTop) || 0) + (Number.parseFloat(style.marginBottom) || 0);
    if (h > 0 && Math.abs(h - measuredNotesHeight) > 0.5) setMeasuredNotesHeight(h);
  }, [notesInPopover, annotations.length, measuredNotesHeight]);
  const reservedNotesHeight = measuredNotesHeight || Math.min(64, annotations.length * 20 + 14);
  const notesLabel = m('chartAnnotationsCount', { count: annotations.length });
  const notesButton = notesInPopover ? <ChartOverflowPopover open={notesPopoverOpen} onOpenChange={setNotesPopoverOpen} label={notesLabel} trigger={
    <Button ref={notesButtonRef} size="toolbar" variant="ghost" data-fill-popover-trigger="" data-fill-extra-reserve={selection ? reservedNotesHeight : Math.max(1, reservedNotesHeight - 24)}>{notesLabel}</Button>
  }>
    <AnnotationList inPopover compactChrome={compactChrome} hasSelection={!!selection} editor={editor} xType={xType} priorResult={priorResult} t={t} m={m} />
  </ChartOverflowPopover> : null;
  const wholeQuiet = nothingChosen && !workInHand && !hasNotes;
  const activeRowIsExtra = !!selection || hasChosenPointLine;
  const pointDetailIsExtra = !nothingChosen && (!!selection || hasChosenPointLine || drawnActive !== null);
  const extraPointLines = !nothingChosen;
  const quietLineProps = nothingChosen && !wholeQuiet ? fillPart('quiet') : undefined;
  const hideQuietLine = nothingChosen && !wholeQuiet && dropQuiet;
  const boundsLine = bounds && selectedPoint && !previousIds.has(selectedPoint.seriesId) ? boundText(bounds, selectedPoint.x, readBound) : '';
  return <section {...(wholeQuiet && fillPart('quiet'))} tabIndex={summaryFocusable && !(wholeQuiet && dropQuiet) ? 0 : undefined} aria-label={m('chartSelectionSummaryRegion')} aria-live="polite" className={cn(
    !quietSummary && (compactChrome ? 'shrink-0 overflow-y-auto px-2 text-xs' : 'mx-4 mb-3 shrink-0 rounded-md bg-surface-sunken px-3 text-xs'),
    quietSummary && (quietRest ? 'sr-only' : 'mx-2 mb-1 shrink-0 overflow-y-auto px-2 text-xs'),
    wholeQuiet && dropQuiet && 'sr-only',
    // With a selection the statistics and the note list cap themselves, so the actions are never behind this section's own scroll (#4522).
    compactChrome && note === null && !preview && !selection && 'max-h-16',
    'break-keep',
  )}>
    {drawnActive !== null && <p {...(activeRowIsExtra && fillPart('extra'))} hidden={activeRowIsExtra && dropExtra} className={quietSummary ? 'sr-only' : 'mb-1 font-semibold'}>{m('chartActiveRow')}: {labelOf(drawnActive)}</p>}
    {(rowGroups || statusEnabled) && selectedPoint && <p {...(pointDetailIsExtra ? fillPart('extra') : quietLineProps)} hidden={pointDetailIsExtra && dropExtra} className={quietSummary || hideQuietLine ? 'sr-only' : 'mb-1'}>{labelOf(selectedPoint.x)} · {allSeries.find(s => s.id === selectedPoint.seriesId)?.name}{pointStatus && <>: <ChartStatusText status={pointStatus} /></>}</p>}
    {boundsLine && <p {...(extraPointLines ? fillPart('extra') : quietLineProps)} hidden={extraPointLines && dropExtra} className={quietSummary || hideQuietLine ? 'sr-only' : 'mb-1'}>{m('chartCurrentBounds', { bounds: boundsLine })}</p>}
    {selectedSeries && equalIds?.has(selectedSeries.id) && <p {...(extraPointLines ? fillPart('extra') : quietLineProps)} hidden={extraPointLines && dropExtra} className={hideQuietLine ? 'sr-only' : 'mb-1 tabular'}>{selectedSeries.name}: {allEqualText}</p>}
    {selectedSeries && selectedExtremes && <p {...(extraPointLines ? fillPart('extra') : quietLineProps)} hidden={extraPointLines && dropExtra} className={hideQuietLine ? 'sr-only' : 'mb-1 tabular'}>
      {selectedSeries.name}: {m('chartMin')} {xType === 'time' ? labelOf(selectedExtremes.min.x) : selectedExtremes.min.x} {valueWithUnit(fmtOf(selectedSeries)(selectedExtremes.min.value), unitOf(selectedSeries))} · {m('chartMax')} {xType === 'time' ? labelOf(selectedExtremes.max.x) : selectedExtremes.max.x} {valueWithUnit(fmtOf(selectedSeries)(selectedExtremes.max.value), unitOf(selectedSeries))}
    </p>}
    {selection && <div data-reveal-x {...(selectionCounts.length > 0 && fillPart('extra-host'))} className="flex flex-wrap items-start gap-2 py-0.5">
      {/* Its basis is the longest item's full line: the stats move to a second line first, then the actions, then a line wraps in place (#4522). */}
      <div className="flex min-w-0 flex-1 basis-[min-content] flex-wrap items-center gap-x-2 gap-y-0.5 py-1">
        <span className={cn(SUMMARY_TEXT, 'font-semibold')}>{t('selectedRange')}: {xType === 'time'
          ? <><span className="whitespace-nowrap">{fmt(selection.from)} –</span> <span className="whitespace-nowrap">{fmt(selection.to)}</span></>
          : `${labelOf(selection.from)} – ${labelOf(selection.to)}`}</span>
        {selectionCounts.length > 0 && <SelectionStats label={t('selectedRange')} extra hidden={dropExtra}>
          {selectionCounts.map(c => <span key={c.s.id} className={cn(SUMMARY_TEXT, 'text-text-secondary')}>{c.s.name}: n={c.n}{c.avg !== null && c.max !== null && ` · avg ${valueWithUnit(averageOf(c.s)(c.avg), unitOf(c.s))} · max ${valueWithUnit(fmtOf(c.s)(c.max), unitOf(c.s))}`}</span>)}
          {selectionCounts.every(c => c.n === 0) && <span className="text-text-secondary">{m('chartNoValuesInRange')}</span>}
        </SelectionStats>}
      </div>
      {!nextAnalysis ? <div ref={actionsRef} className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1 whitespace-nowrap">
        {notesButton}{!rangeEditorOpen && quickRanges}{annotateRange}{applyRange}{extraSelectionActions}{clearSelection}
      </div> : notesButton && <div className="ms-auto flex shrink-0 items-center">{notesButton}</div>}
    </div>}
    {!selection && notesButton && <div className="flex items-center py-0.5">{notesButton}</div>}
    {clipNotice && <p className="mt-1 text-text-secondary">{m(clipNotice === 'partial' ? 'chartCutPreviousPeriod' : 'chartOnlyPreviousPeriod')}</p>}
    {!nextAnalysis && confirmPeriod}
    {canAnnotate && note !== null && selection && <form ref={noteFormRef} className="mt-2 flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (editor.saving) return; void editor.saveNote(selection); }}>
      <input autoFocus aria-label={m('chartAnnotationLabel')} value={note} onChange={e => editor.setNote(e.target.value)} placeholder={m('chartAnnotationPlaceholder')} className="h-8 min-w-64 flex-1 rounded-md border border-border-control bg-surface-card px-2" />
      {/* eslint-disable-next-line shadcn/no-restyle -- keeps the variant's own resting fill while busy: the button must stay a pointer target so a second press keeps focus (#4819) */}
      <Button size="toolbar" type="submit" aria-disabled={editor.saving || undefined} className="aria-disabled:opacity-50 aria-disabled:hover:bg-accent-primary">{m('chartSave')}</Button>
      <Button size="toolbar" type="button" variant="ghost" onClick={closeEditor}>{t('cancel')}</Button>
    </form>}
    {annotationAlert && <p role="alert" className="mt-2 flex items-center gap-2 border-t border-border-subtle pt-1.5 text-tiny text-text-secondary">
      {m('chartAnnotationsLoadError')}
      <Button size="toolbar" variant="ghost" onClick={editor.refetch}>{t('retry')}</Button>
    </p>}
    {omittedAnnotations > 0 && <p {...fillPart('extra')} hidden={dropExtra} className="mt-2 text-tiny text-text-secondary">{m('chartAnnotationsOmitted', { count: omittedAnnotations })}</p>}
    {annotations.length > 0 && !notesInPopover && <AnnotationList listRef={notesListRef} inPopover={false} compactChrome={compactChrome} hasSelection={!!selection && !preview} editor={editor} xType={xType} priorResult={priorResult} t={t} m={m} />}
  </section>;
}
