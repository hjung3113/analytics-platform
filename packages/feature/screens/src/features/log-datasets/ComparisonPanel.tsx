import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, FieldList, FieldRow, InfoTip, Textarea, useFormSurface } from '@ap/ui';
import { CLASSIFICATIONS, type Classification, type ComparedItem, type Comparison, type LeaveForm, type RerunDiff, type RuleRow, type ScreenProps } from './contracts';
import { Choice, DatasetBadge, Pager, Panel, ReadView, reviewLabel, StaleBadge, WriteError, pageSummary } from './presentation';
import { useDatasetWrite } from './useDatasetWrite';
import { datasetMessages as m } from './messages';
import { useHostText, type HostText } from '../../lib/host/host-text';

type VisibleItem = Extract<ComparedItem, { restricted: false }>;
const REASONS: Record<Classification, HostText> = m.comparison.reason;
export function ComparisonPanel(props: ScreenProps & { datasetId: string; suiteRunId: string; leaveForm?: LeaveForm }) {
  const ownForm = useRef<LeaveForm['current']>(null);
  const leaveForm = props.leaveForm ?? ownForm;
  const selectItem = (next: string) => { if (leaveForm.current) leaveForm.current(() => setOrdinal(next)); else setOrdinal(next); };
  const head = props.api.useRead<Comparison>('comparison', { suiteRunId: props.suiteRunId, page: 0, pageSize: 1 });
  const [ordinal, setOrdinal] = useState('');
  const { tx } = useHostText();
  return <ReadView query={head}>{data => {
    const items = data.items.filter((i): i is VisibleItem => !i.restricted && i.datasetId === props.datasetId);
    const selected = items.find(i => String(i.ordinal) === ordinal) ?? items[0];
    return selected ? <>{items.length > 1 ? <div className="max-w-sm"><Choice label={tx(m.comparison.item)} value={String(selected.ordinal)} onChange={selectItem} options={items.map(i => [String(i.ordinal), `r${i.revisionSeq} · Baseline b${i.baselineSeq}`])} /></div> : null}<ComparisonContent key={selected.ordinal} {...props} leaveForm={leaveForm} ordinal={selected.ordinal} /></> : <p role="status" className="text-sm">{tx(m.comparison.noDataset)}</p>;
  }}</ReadView>;
}
function ComparisonContent(props: ScreenProps & { leaveForm: LeaveForm; datasetId: string; suiteRunId: string; ordinal: number }) {
  const [classification, setClassification] = useState('all');
  const [page, setPage] = useState(0);
  const query = props.api.useRead<Comparison>('comparison', { suiteRunId: props.suiteRunId, ordinal: props.ordinal, page, pageSize: 25, filters: classification === 'all' ? [] : [{ id: 'classification', op: 'in', value: [classification] }], sorting: [] });
  const [reviewing, setReviewing] = useState<RuleRow | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // Another set of rows starts the open review again, as its re-read does.
  const [rowSet, setRowSet] = useState(0);
  const { leaveForm } = props;
  const leave = (proceed: () => void) => { if (leaveForm.current) leaveForm.current(proceed); else proceed(); };
  const showRows = (nextClassification: string, nextPage: number) => leave(() => { setClassification(nextClassification); setPage(nextPage); setRowSet(n => n + 1); });
  function review(row: RuleRow, opener: HTMLElement) {
    const open = () => { returnFocusRef.current = opener; setReviewing(row); };
    if (reviewing?.ordinal === row.ordinal && reviewing.ruleId === row.ruleId) open();
    else leave(open);
  }
  const { lang, tx } = useHostText();
  const c = m.comparison;
  return <ReadView query={query}>{data => {
    const items = data.items.filter((i): i is VisibleItem => !i.restricted && i.datasetId === props.datasetId && i.ordinal === props.ordinal);
    if (!items.length) return <p role="status" className="text-sm">{tx(c.noDataset)}</p>;
    const item = items.find(i => i.ordinal === reviewing?.ordinal);
    const coverage = items[0]?.coverage;
    const rows = data.rules.rows.filter(row => items.some(i => i.ordinal === row.ordinal));
    const coverageSummary = <span role="region" aria-label={tx(c.coverage)} className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 whitespace-normal">
      <span>{tx(c.coverage)}</span>{coverage ? <><span>{tx(c.executed(coverage.executedCount))}</span><span aria-hidden>·</span><span>{tx(c.unchecked(coverage.notExecutedCount))}</span><span aria-hidden>·</span><strong className="text-text-warning-label">{tx(c.requiredUnchecked(coverage.requiredGapCount))}</strong>{coverage.requiredGapCount ? <span className="text-text-warning-label">{tx(c.requiredRules(coverage.notExecuted.filter(r => r.required).map(r => r.ruleId).join(' · ')))}</span> : null}</> : <><span>{tx(c.uncomputed)}</span><span>{tx(c.unknownCoverage)}</span></>}
    </span>;
    const classificationControls = <div role="group" aria-label={tx(c.classification)} className="flex flex-wrap items-center gap-1">{['all', ...CLASSIFICATIONS].map(code => <Button key={code} variant={classification === code ? 'secondary' : 'ghost'} size="toolbar" aria-pressed={classification === code} onClick={() => showRows(code, 0)}>{code === 'all' ? tx(c.all) : code} {code === 'all' ? items.reduce((n, i) => n + Object.values(i.counts).reduce((a, b) => a + b, 0), 0) : items.reduce((n, i) => n + (i.counts[code as keyof typeof i.counts] ?? 0), 0)}</Button>)}<InfoTip label={tx(c.classificationHelp)}>{tx(c.classificationBasis)}</InfoTip></div>;
    const reviewText = (row: RuleRow) => row.label ? reviewLabel(row.label.label, lang) : tx(c.notReviewed);
    return <div className="flex min-h-0 flex-1 flex-col gap-3 break-keep">
      {items.map(i => <div key={i.ordinal} className="space-y-1 text-xs"><FieldList layout="inline"><FieldRow label={tx(c.pinned)}><span className="break-all">{tx(c.pin(i.datasetName, i.revisionSeq, i.baselineSeq, data.run.id, i.observed))}</span> <StaleBadge stale={i.baselineStale} /></FieldRow></FieldList>{!i.coverage ? <p>{tx(c.requestState)} <DatasetBadge value={i.requestState} /> · {tx(c.noCoverage)}</p> : null}</div>)}
      {!coverage ? <>{coverageSummary}<Panel title={tx(c.unavailableTitle)}><p className="text-sm">{tx(c.unavailableBody)}</p></Panel></> : props.ui.table({ title: tx(c.tableTitle), fill: true, rows: rows.map(r => ({ ...r, id: `${r.ordinal}:${r.ruleId}` })), preferenceKey: 'log-datasets-comparison', pageControls: classificationControls, summary: <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 whitespace-normal"><span>{pageSummary(data.rules.total, page, lang)}</span>{coverageSummary}</span>, pagination: <Pager showCount={false} page={page} total={data.rules.total} onChange={next => showRows(classification, next)} />, columns: [
      { id: 'rule', header: 'Rule', size: 130, sortable: false, cell: r => <span className="font-mono text-xs">{r.ruleId}</span>, exportValue: r => r.ruleId },
      { id: 'expected', header: tx(c.colBaselineExpected), size: 190, sortable: false, cell: r => <DatasetBadge value={r.expected ?? tx(c.noExpectation)} />, exportValue: r => r.expected },
      { id: 'observed', header: tx(c.colScriptVerdict), size: 170, sortable: false, cell: r => <DatasetBadge value={r.observed} />, exportValue: r => r.observed },
      { id: 'classification', header: tx(c.colClassification), size: 170, sortable: false, cell: r => <DatasetBadge value={r.classification} />, exportValue: r => r.classification },
      { id: 'reason', header: tx(c.colReason), size: 190, sortable: false, cell: r => tx(REASONS[r.classification]), exportValue: r => tx(REASONS[r.classification]) },
      { id: 'label', header: tx(c.colReviewLabel), size: 180, sortable: false, cell: r => props.ui.cellLink({ label: `${r.ruleId} ${reviewText(r)}`, onClick: e => review(r, e.currentTarget), children: reviewText(r) }), exportValue: r => r.label ? r.label.label : tx(c.notReviewed) },
    ] })}{reviewing && item ? <ReviewDrawer key={`${props.suiteRunId}:${reviewing.ordinal}:${reviewing.ruleId}:${rowSet}`} {...props} item={item} row={reviewing} onClose={() => setReviewing(null)} returnFocusRef={returnFocusRef} /> : null}</div>;
  }}</ReadView>;
}
function ReviewDrawer(props: ScreenProps & { leaveForm: LeaveForm; suiteRunId: string; item: VisibleItem; row: RuleRow; onClose(): void; returnFocusRef: React.RefObject<HTMLElement | null> }) {
  const [label, setLabel] = useState('needs_review');
  const [reason, setReason] = useState('');
  const write = useDatasetWrite(props.api.useAction('reviewLabelAdd'));
  const { lang, tx } = useHostText();
  const c = m.comparison;
  const reasonText = tx(REASONS[props.row.classification]);
  const formId = useId();
  const { leaveForm } = props;
  const { formProps, confirmation, requestExit } = useFormSurface({
    values: reason, dirty: reason.trim() !== '' && write.result?.outcome !== 'ok', modal: true, onClose: props.onClose,
    onSubmit: async () => { await write.submit({ suiteRunId: props.suiteRunId, ordinal: props.item.ordinal, datasetRevisionId: props.item.datasetRevisionId, ruleId: props.row.ruleId, label, reason: reason.trim() }); },
  });
  useLayoutEffect(() => {
    leaveForm.current = requestExit;
    return () => { leaveForm.current = null; };
  });
  return props.ui.drawer({ footer: <Button type="submit" form={formId} size="toolbar" disabled={!props.canManage || !reason.trim() || write.pending || write.result?.outcome === 'unknown' || write.result?.outcome === 'ok'}>{tx(c.addLabel)}</Button>, title: tx(c.drawerTitle), requestClose: () => requestExit(), returnFocusRef: props.returnFocusRef, body: <div className="space-y-4 break-keep"><p className="break-all text-xs">{tx(c.drawerPin(props.row.ruleId, props.item.revisionSeq, props.item.baselineSeq, props.suiteRunId))}</p><Panel title={tx(c.ruleResult)}><div className="flex flex-wrap items-center gap-2"><DatasetBadge value={props.row.classification} /><DatasetBadge value={props.row.observed} /></div><p className="text-xs">{tx(c.expected)}{props.row.expected ?? tx(c.noExpectation)}</p><p className="text-xs">{reasonText}</p></Panel><Choice visibleLabel fullWidth label={tx(c.colReviewLabel)} value={label} onChange={setLabel} options={Object.entries(m.reviewLabel).map(([id, text]) => [id, tx(text)] as [string, string])} disabled={!props.canManage || write.pending} /><form {...formProps} id={formId} className="space-y-4"><label htmlFor="dataset-review-reason" className="block text-sm">{tx(c.reviewReason)}</label><Textarea id="dataset-review-reason" maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} disabled={!props.canManage || write.pending} /></form><p className="text-xs text-text-secondary">{tx(c.labelNote)}</p>{!props.canManage ? <p className="text-sm">{tx(c.labelNoPermission)}</p> : null}<Panel title={tx(c.latestLabel)}>{props.row.label ? <><p className="text-sm">{reviewLabel(props.row.label.label, lang)}</p><p className="text-xs">{props.row.label.reason}</p></> : <p className="text-xs text-text-muted">{tx(c.noLabel)}</p>}</Panel><WriteError result={write.result} onRetry={write.retry} />{write.result?.outcome === 'ok' ? <p role="status" className="text-sm">{tx(c.labelAdded)}</p> : null}{confirmation}</div> });
}
export function RerunPanel(props: ScreenProps & { datasetId: string; suiteRunId: string; options: [string, string][] }) {
  const { lang, tx } = useHostText();
  const c = m.comparison;
  const [fromRun, setFromRun] = useState<[string, string]>(['none', tx(c.selectRerun)]);
  const fromRunId = fromRun[0];
  const options = props.options.filter(([id]) => id !== props.suiteRunId);
  if (fromRunId !== 'none' && !options.some(([id]) => id === fromRunId)) options.unshift(fromRun);
  const [page, setPage] = useState(0);
  const query = props.api.useRead<RerunDiff>('rerunDiff', { fromRunId, toRunId: props.suiteRunId, page, pageSize: 25 }, fromRunId !== 'none');
  return <div className="contents"><Choice label={tx(c.rerun)} value={fromRunId} onChange={v => { setFromRun(options.find(([id]) => id === v) ?? ['none', tx(c.selectRerun)]); setPage(0); }} options={[[ 'none', tx(c.selectRerun) ], ...options]} />{fromRunId !== 'none' ? <ReadView query={query}>{data => <div className="w-full space-y-3"><p className="text-xs text-text-muted">{tx(c.rerunNote)}</p><p className="break-all text-xs">{tx(c.rerunTitle(data.from.id, data.to.id))}</p>{data.revisions.some(r => r.status !== 'compared') ? <p className="text-sm">{tx(c.rerunSomeUnavailable)}</p> : null}{props.ui.table({ title: tx(c.rerunTable), rows: data.diffs.rows.map((r, i) => ({ ...r, id: `${r.ordinal}:${r.ruleId}:${i}` })), preferenceKey: 'log-datasets-rerun', summary: pageSummary(data.diffs.total, page, lang), pagination: <Pager showCount={false} page={page} total={data.diffs.total} onChange={setPage} />, columns: [
    { id: 'rule', header: 'Rule', size: 160, sortable: false, cell: r => r.ruleId },
    { id: 'revision', header: 'Revision ID', size: 260, sortable: false, cell: r => <span className="truncate font-mono text-xs">{r.datasetRevisionId}</span> },
    { id: 'kind', header: tx(c.colChange), size: 160, sortable: false, cell: r => r.kind },
    { id: 'from', header: tx(c.colPreviousObserved), size: 200, sortable: false, cell: r => <DatasetBadge value={r.from?.observed} /> },
    { id: 'to', header: tx(c.colCurrentObserved), size: 200, sortable: false, cell: r => <DatasetBadge value={r.to?.observed} /> },
  ] })}</div>}</ReadView> : null}</div>;
}
