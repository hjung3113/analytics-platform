import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Popover, PopoverContent, PopoverTrigger, Textarea, requestFormExit, useFocusHome, useFormSurface, type FormExitRef } from '@ap/ui';
import type { Baseline, BaselineRow, Dataset, Page, ScreenProps } from './contracts';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { Choice, DatasetBadge, Panel, ReadView, StaleBadge, WriteError, datasetPersonLabel } from './presentation';
import { useDatasetWrite } from './useDatasetWrite';
import { datasetMessages as m } from './messages';
import { useHostText, type HostText } from '../../lib/host/host-text';
const baselineStatus = (status: string): HostText => status === 'draft' ? m.state.draft : status === 'approved' ? m.state.approved : m.state.superseded;

export function BaselinePanel(props: ScreenProps & { dataset: Dataset; revisionId: string; leaveForm?: FormExitRef }) {
  const ownForm = useRef<FormExitRef['current']>(null);
  const leaveForm = props.leaveForm ?? ownForm;
  const select = (id: string) => { requestFormExit(leaveForm, () => setSelected(id)); };
  const query = props.api.useRead<Page<BaselineRow>>('baselines', { datasetRevisionId: props.revisionId });
  const [selected, setSelected] = useState('');
  const { tx } = useHostText();
  return <ReadView query={query}>{data => {
    const id = data.rows.some(b => b.id === selected) ? selected : data.rows[0]?.id;
    return <div className="space-y-3 break-keep">{data.rows.length > 1 ? <div className="max-w-sm"><Choice label={tx(m.selectBaseline)} value={id ?? ''} onChange={select} options={data.rows.map(b => [b.id, `b${b.seq} · ${tx(baselineStatus(b.status))}`])} /></div> : null}{id ? <BaselineContent key={id} {...props} leaveForm={leaveForm} baselineId={id} approvedBaseline={data.rows.find(b => b.status === 'approved') ?? null} /> : <p role="status" className="text-sm text-text-secondary">{tx(m.noDraft)}</p>}</div>;
  }}</ReadView>;
}
function BaselineContent(props: ScreenProps & { leaveForm: FormExitRef; dataset: Dataset; baselineId: string; approvedBaseline: BaselineRow | null }) {
  const query = props.api.useRead<Baseline>('baselineDetail', { baselineId: props.baselineId });
  return <ReadView query={query}>{baseline => <BaselineBody key={baseline.id} {...props} baseline={baseline} completedAt={query.completedAt ?? null} />}</ReadView>;
}
function BaselineBody(props: ScreenProps & { leaveForm: FormExitRef; dataset: Dataset; baseline: Baseline; approvedBaseline: BaselineRow | null; completedAt?: number | null }) {
  const { baseline: b, dataset, ui, leaveForm } = props;
  const { lang, tx } = useHostText();
  const [reason, setReason] = useState('');
  const write = useDatasetWrite(props.api.useAction('baselineApprove'));
  const approval = useFocusHome<HTMLElement>();
  const { formProps, confirmation, requestExit } = useFormSurface({
    values: reason, dirty: b.status === 'draft' && reason.trim() !== '' && write.result?.outcome !== 'ok', modal: true,
    onSubmit: async () => { await write.submit({ id: b.id, reason: reason.trim() }, { expectedVersion: b.version }); },
  });
  useLayoutEffect(() => {
    leaveForm.current = requestExit;
    return () => { leaveForm.current = null; };
  });
  const blocked = !props.canApprove ? tx(m.blocked.noApprovePermission) : dataset.status === 'archived' ? tx(m.blocked.archived) : b.status !== 'draft' ? tx(m.blocked.notDraft) : b.expectationCount === 0 ? tx(m.blocked.noExpectations) : null;
  const approved = props.approvedBaseline;
  const pinText = (row: BaselineRow): HostText => m.pin(row.profilePin.specPinHidden ? tx(m.pinHidden) : row.profilePin.specPin?.revisionId ?? tx(m.pinUnpinned), row.profilePin.ruleSetRevision, row.profilePin.parserVersion, row.profilePin.engineProfileRef);
  const none = tx(m.none);
  const selfApproved = b.events.some(e => e.selfApproved);
  return <div className="grid min-w-0 grid-cols-3 items-start gap-4 break-keep"><div className="col-span-2 min-w-0 space-y-3"><p className="text-xs text-text-muted">{tx(m.exploreNotLinked)}</p>{ui.table({ title: tx(m.expectations(b.seq)), rows: b.expectations.map(e => ({ ...e, id: e.ruleId })), preferenceKey: 'log-datasets-expectations', columns: [
    { id: 'rule', header: 'Rule', size: 100, sortable: false, cell: r => <span className="font-mono text-xs">{r.ruleId}</span>, exportValue: r => r.ruleId },
    { id: 'expected', header: tx(m.colExpected), size: 170, sortable: false, cell: r => <DatasetBadge value={r.expected} />, exportValue: r => r.expected },
    { id: 'exception', header: tx(m.colException), size: 160, sortable: false, cell: r => <FullText lang={lang} label={tx(m.viewFullException(r.ruleId))} value={r.exception ? `${r.exception.reason} · ${r.exception.scope}` : none} />, exportValue: r => r.exception ? `${r.exception.reason} · ${r.exception.scope}` : none },
    { id: 'evidence', header: tx(m.colEvidence), size: 210, sortable: false, cell: r => <FullText lang={lang} label={tx(m.viewAllEvidence(r.ruleId))} value={r.evidence?.map(e => `${e.fileRef} · ${tx(m.line(e.line))}`).join(' / ') || none} />, exportValue: r => r.evidence?.map(e => `${e.fileRef}:${e.line}`).join(', ') || none },
  ] })}</div><div className="min-w-0 space-y-3"><Panel title="Baseline"><div className="flex flex-wrap items-center gap-2"><DatasetBadge value={approved?.status ?? b.status} /><span className="text-xs">{tx(m.baselineState(approved, b.status === 'draft' ? b : null, b.revisionSeq ?? null))}</span></div><StaleBadge stale={approved?.stale ?? b.stale} />{approved ? <p className="break-words text-xs">{tx(m.approvedPin(approved.seq, pinText(approved)))}</p> : null}{b.id !== approved?.id ? <p className="break-words text-xs">{tx(m.selectedPin(b.seq, pinText(b), b.status === 'draft'))}</p> : null}<p className="text-xs text-text-muted">{tx(m.expectationsNotAutomatic)}</p></Panel><Panel title={tx(m.approvePanel(b.seq))} {...approval}><p className="text-xs">{tx(m.approvalPeople(datasetPersonLabel(b.author, lang), b.approvedBy ? datasetPersonLabel(b.approvedBy, lang) : null))}</p>{blocked && b.status === 'draft' ? <><p className="text-sm">{blocked}</p>{ui.trust([blocked], props.completedAt)}</> : null}{b.status === 'draft' ? <><form {...formProps} className="space-y-3"><label htmlFor={`baseline-reason-${b.id}`} className="block text-xs">{tx(m.approvalReason)}</label><Textarea id={`baseline-reason-${b.id}`} value={reason} onChange={e => setReason(e.target.value)} maxLength={2000} disabled={!!blocked || write.pending} /><Button type="submit" size="toolbar" disabled={!!blocked || !reason.trim() || write.pending || write.result?.outcome === 'unknown'}>{tx(m.approveDraft(b.seq))}</Button></form><p className="text-xs text-text-muted">{tx(m.approveKeepsPrevious)}</p></> : <p className="text-xs">{tx(m.approver(b.approvedBy ? datasetPersonLabel(b.approvedBy, lang) : undefined))}<FeatureTimestamp at={b.approvedAt} notation="summary" />{selfApproved ? tx(m.selfApproved) : ''}</p>}{write.result?.outcome === 'ok' ? <p role="status" className="text-sm">{tx(m.baselineApproved)}</p> : null}<WriteError result={write.result} onRetry={write.retry} />{confirmation}</Panel><Panel title={tx(m.baselineHistory)}>{ui.timeline(b.events, b.id)}</Panel></div></div>;
}

function FullText({ label, value, lang }: { label: string; value: string; lang: 'ko' | 'en' }) {
  if (value === m.none[lang]) return value;
  return <Popover><PopoverTrigger asChild><button type="button" aria-label={label} className="min-w-0 truncate text-left text-accent-primary hover:underline">{value}</button></PopoverTrigger><PopoverContent aria-label={label}><p className="whitespace-normal break-words text-xs">{value}</p></PopoverContent></Popover>;
}
