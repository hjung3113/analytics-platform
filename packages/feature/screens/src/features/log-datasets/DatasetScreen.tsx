import { useRef, useState } from 'react';
import { Button, FieldList, FieldRow, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger } from '@ap/ui';
import type { DatasetDetail, LeaveForm, Revision, ScreenProps } from './contracts';
import { BaselinePanel } from './BaselinePanel';
import { RunsPanel } from './RunsPanel';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { Choice, DatasetBadge, datasetPersonLabel, Panel, ReadView, StaleBadge, TAG_LABEL } from './presentation';
import { datasetMessages as m } from './messages';
import { useHostText } from '../../lib/host/host-text';

export function DatasetScreen(props: ScreenProps & { datasetId: string; suiteRunId?: string }) {
  const query = props.api.useRead<DatasetDetail>('datasetDetail', { datasetId: props.datasetId });
  if (query.status !== 'done' || !query.data) return props.ui.page({ children: <ReadView query={query}>{() => null}</ReadView> });
  return <ReadView query={query}>{dataset => <DatasetBody key={dataset.id} {...props} dataset={dataset} />}</ReadView>;
}
function DatasetBody(props: ScreenProps & { dataset: DatasetDetail; suiteRunId?: string }) {
  const { dataset } = props;
  const { lang, tx } = useHostText();
  // Keep tabs and server run paging mounted while the host changes only the pinned run.
  const [tab, setTab] = useState(props.suiteRunId ? 'comparison' : 'overview');
  const [seenRun, setSeenRun] = useState(props.suiteRunId);
  if (seenRun !== props.suiteRunId) { setSeenRun(props.suiteRunId); if (props.suiteRunId) setTab('comparison'); }
  const [revisionId, setRevisionId] = useState(dataset.revisions[0]?.id ?? '');
  const revision = dataset.revisions.find(r => r.id === revisionId) ?? dataset.revisions[0];
  const leaveForm = useRef<LeaveForm['current']>(null);
  const leave = (proceed: () => void) => { if (leaveForm.current) leaveForm.current(proceed); else proceed(); };
  const none = tx(m.none);
  const owner = datasetPersonLabel(dataset.owner, lang);
  return <RunsPanel {...props} dataset={dataset} leaveForm={leaveForm} compare={tab === 'comparison'} render={(runs, primaryAction, readNotices) => props.ui.page({ title: dataset.name, crumbs: [{ id: 'datasets', label: tx(m.testDatasets) }], primaryAction, children: <div className="flex min-h-0 flex-1 flex-col gap-3 break-keep">{tab !== 'runs' && tab !== 'comparison' ? readNotices : null}<div className="flex flex-wrap items-center gap-2 text-xs">{dataset.synthetic ? <StatusBadge tone="neutral">{tx(m.synthetic)}</StatusBadge> : null}<DatasetBadge value={revision?.availability ?? 'unverified'} /><span>{owner}</span></div><Tabs value={tab} onValueChange={next => leave(() => setTab(next))} className="flex min-h-0 flex-1 flex-col"><TabsList aria-label={tx(m.detailTabs)}><TabsTrigger value="overview">{tx(m.tabOverview)}</TabsTrigger><TabsTrigger value="revisions">Revision</TabsTrigger><TabsTrigger value="baseline">Baseline</TabsTrigger><TabsTrigger value="runs">{tx(m.tabRuns)}</TabsTrigger><TabsTrigger value="comparison">{tx(m.tabComparison)}</TabsTrigger></TabsList><TabsContent value="overview"><div className="space-y-3"><Panel title={tx(m.overview)}><p className="text-sm">{dataset.purpose || tx(m.noPurpose)}</p><FieldList><FieldRow layout="property" label={tx(m.colOwner)}>{owner}</FieldRow><FieldRow layout="property" label={tx(m.shareScope)}>{dataset.shareScope === 'private' ? tx(m.privateScope) : 'Workspace'}</FieldRow><FieldRow layout="property" label={tx(m.colModels)}><span className="break-all">{dataset.modelIds.join(' · ') || tx(m.anyModel)}</span></FieldRow><FieldRow layout="property" label={tx(m.scenarioTags)}>{dataset.scenarioTags.map(t => TAG_LABEL[t]?.[lang] ?? t).join(' · ') || none}</FieldRow><FieldRow layout="property" label={tx(m.colUpdated)}><FeatureTimestamp at={dataset.updatedAt} notation="summary" /></FieldRow></FieldList></Panel>{revision ? <Files revision={revision} /> : <p className="text-sm">{tx(m.noRevision)}</p>}</div></TabsContent><TabsContent value="revisions"><Panel title={tx(m.revisionHistory)}>{dataset.revisions.map(r => <div key={r.id} className="space-y-2 border-b border-border-subtle pb-3 text-xs last:border-b-0 last:pb-0"><p>r{r.seq} · {tx(m.fileCount(r.fileCount))} · <FeatureTimestamp at={r.createdAt} notation="feed" /></p><p className="break-all font-mono">{r.digest}</p><DatasetBadge value={r.availability} /><p>{r.note || tx(m.noNote)}</p><StaleBadge stale={r.baselines.approved?.stale} /></div>)}{dataset.revisions.length === 0 ? <p className="text-sm">{tx(m.noRevision)}</p> : null}</Panel></TabsContent><TabsContent value="baseline"><div className="space-y-3">{dataset.revisions.length > 1 ? <div className="max-w-sm"><Choice label="Baseline Revision" value={revision?.id ?? ''} onChange={next => leave(() => setRevisionId(next))} options={dataset.revisions.map(r => [r.id, `r${r.seq}`])} /></div> : null}{revision ? <BaselinePanel key={revision.id} {...props} dataset={dataset} revisionId={revision.id} leaveForm={leaveForm} /> : <p className="text-sm">{tx(m.noRevisionForBaseline)}</p>}</div></TabsContent><TabsContent value="runs">{runs}</TabsContent><TabsContent value="comparison" className="flex min-h-0 flex-1 flex-col">{runs}</TabsContent></Tabs></div> })} />;
}
function Files({ revision }: { revision: Revision }) {
  const { tx } = useHostText();
  return <Panel title={tx(m.sampleList(revision.seq))}><p className="text-xs text-text-muted">{revision.inputMeta.encoding ?? tx(m.encodingNotSet)} · {revision.inputMeta.format ?? tx(m.formatNotSet)} · {tx(m.manifestDigest)}</p><p className="break-all font-mono text-xs">{revision.digest}</p><p className="text-xs text-text-muted">{tx(m.exploreNotLinked)}</p><ol className="space-y-3">{revision.files?.map(f => <li key={f.order} className="space-y-2 border-b border-border-subtle pb-3 text-xs last:border-b-0 last:pb-0"><div className="flex min-w-0 flex-wrap items-center gap-2"><span>{f.order}.</span><span className="min-w-0 break-all font-mono">{f.fileRef}</span><Button variant="ghost" size="toolbar" disabled aria-label={tx(m.openInExplore(f.fileRef))}>{tx(m.openInExploreShort)}</Button><DatasetBadge value={f.state} /></div><p className="break-all font-mono">sha256: {f.sha256}</p></li>)}</ol>{!revision.files ? <p className="text-xs">{tx(m.oldFilesUnchecked)}</p> : null}</Panel>;
}
