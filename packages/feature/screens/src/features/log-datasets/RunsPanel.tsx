import { useRef, useState, type ReactNode } from 'react';
import { Button } from '@ap/ui';
import { mintIdempotencyKey } from '../../lib/api/idempotency';
import type { Comparison, DatasetDetail, LeaveForm, Page, Run, RunItem, ReadState, ScreenProps, SuiteDetail, SuiteRow } from './contracts';
import { FeatureTimestamp, useFeatureTime } from '../../components/FeatureTimestamp';
import { Choice, DatasetBadge, Pager, Panel, ReadView, StaleBadge, stateLabel, WriteError } from './presentation';
import { useDatasetWrite } from './useDatasetWrite';
import { ComparisonPanel, RerunPanel } from './ComparisonPanel';
import { datasetMessages as m } from './messages';
import { useHostText, type HostText } from '../../lib/host/host-text';
import type { QueueStatus } from '../log-lifecycle/contracts';
import { unclaimedProfileText } from '../log-lifecycle/messages';

type RunsProps = ScreenProps & { dataset: DatasetDetail; suiteRunId?: string; leaveForm?: LeaveForm; compare?: boolean; render?: (content: ReactNode, primaryAction?: ReactNode, readNotices?: ReactNode) => ReactNode };
function frame(props: RunsProps, content: ReactNode, action?: ReactNode, readNotices?: ReactNode) {
  return props.render ? props.render(content, action, readNotices) : <>{action}{content}</>;
}
export function RunsPanel(props: RunsProps) {
  const [suitePage, updateSuitePage] = useState(props.runNavigation?.current.suitePage ?? 0);
  const setSuitePage = (next: number) => { updateSuitePage(next); props.runNavigation?.change({ suiteId: props.runNavigation.current.suiteId, page: props.runNavigation.current.page, suitePage: next }); };
  const [selected, setSelected] = useState(props.runNavigation?.current.suiteId ?? '');
  const { tx } = useHostText();
  const suites = props.api.useRead<Page<SuiteRow>>('suites', { datasetId: props.dataset.id, page: suitePage, pageSize: 25 }, undefined, tx(m.run.noSuite));
  const pinned = props.api.useRead<Comparison>('comparison', { suiteRunId: props.suiteRunId, page: 0, pageSize: 1 }, !!props.suiteRunId);
  // A pinned run is authoritative even when its Suite is outside this list page.
  if (props.suiteRunId && (pinned.status !== 'done' || !pinned.data)) return frame(props, <ReadView query={pinned}>{() => null}</ReadView>);
  const firstSuiteId = suites.notice ? undefined : suites.data?.rows[0]?.id;
  const suiteId = props.suiteRunId ? pinned.data?.run.suiteId : selected || firstSuiteId;
  if (!suiteId) return frame(props, <ReadView query={suites}>{() => <p role="status" className="text-sm text-text-secondary">{tx(m.run.noSuite)}</p>}</ReadView>, undefined, suites.notice);
  function selectSuite(id: string) {
    setSelected(id);
    props.runNavigation?.change({ suiteId: id, page: 0, suitePage });
    if (props.suiteRunId) props.navigate(props.dataset.id);
  }
  return <SuiteRuns key={suiteId} {...props} suiteId={suiteId} pinnedRun={props.suiteRunId ? pinned.data?.run : undefined} suites={suites} onSelect={id => { const leave = props.leaveForm?.current; if (leave) leave(() => selectSuite(id)); else selectSuite(id); }} suitePager={suites.data && suites.data.total > 25 ? <Pager page={suitePage} total={suites.data.total} onChange={setSuitePage} /> : null} />;
}
function SuiteRuns(props: RunsProps & { suiteId: string; pinnedRun?: Comparison['run'] | undefined; suites: ReadState<Page<SuiteRow>>; onSelect(id: string): void; suitePager: ReactNode }) {
  const [page, updatePage] = useState(props.runNavigation?.current.suiteId === props.suiteId ? props.runNavigation.current.page : 0);
  const setPage = (next: number) => { updatePage(next); props.runNavigation?.change({ suiteId: props.suiteId, page: next, suitePage: props.runNavigation.current.suitePage ?? 0 }); };
  const [requesting, setRequesting] = useState(false);
  const requestButton = useRef<HTMLButtonElement | null>(null);
  const format = useFeatureTime();
  const { lang, tx } = useHostText();
  const r = m.run;
  const suite = props.api.useRead<SuiteDetail>('suiteDetail', { suiteId: props.suiteId }, undefined, tx(m.read.notFound));
  const runs = props.api.useRead<Page<Run>>('suiteRuns', { suiteId: props.suiteId, page, pageSize: 25 }, undefined, tx(r.none));
  const choices = runs.notice ? [] : [...(runs.data?.rows ?? [])];
  if (props.pinnedRun && !choices.some(r => r.id === props.pinnedRun?.id)) choices.unshift({ ...props.pinnedRun, engineProfileRef: null, items: [] });
  const suiteOptions: [string, string][] = (props.suites.data?.rows ?? []).map(s => [s.id, s.name]);
  if (!suite.notice && suite.data && !suiteOptions.some(([id]) => id === props.suiteId)) suiteOptions.push([suite.data.id, suite.data.name]);
  const action = <Button ref={requestButton} size="sm" onClick={() => setRequesting(true)} disabled={!props.canRun || props.dataset.status === 'archived' || suite.status !== 'done' || !!suite.notice || !suite.data}>{tx(r.request)}</Button>;
  const content = <div className="flex min-h-0 flex-1 flex-col gap-3 break-keep">
    <div className="flex flex-wrap items-center gap-2">
      {props.suites.notice ?? <><Choice label={tx(r.suite)} value={props.suiteId} onChange={props.onSelect} options={suiteOptions} />{props.suitePager}</>}
      {suite.notice}
      {props.compare ? <><Choice long label={tx(r.toCompare)} value={props.suiteRunId ?? 'none'} onChange={id => props.navigate(props.dataset.id, id === 'none' ? undefined : id)} options={[[ 'none', tx(r.select) ], ...choices.filter(run => run.id === props.suiteRunId || run.items.some(i => !i.restricted && i.datasetId === props.dataset.id)).map(run => [run.id, `${format.list(run.createdAt)} · ${stateLabel(run.state, lang)}`] as [string, string])]} />{props.suiteRunId ? <RerunPanel key={props.suiteRunId} {...props} datasetId={props.dataset.id} suiteRunId={props.suiteRunId} options={choices.map(run => [run.id, `${format.list(run.createdAt)} · ${stateLabel(run.state, lang)}`])} /> : null}</> : null}
      {runs.status !== 'error' && <Button className="ml-auto" variant="secondary" size="toolbar" onClick={runs.retry}>{tx(r.reload)}</Button>}
    </div>
    {!props.canRun ? <p className="text-xs text-text-secondary">{tx(r.noPermission)}</p> : null}
    <ReadView query={runs}>{data => props.compare ? <>{data.total > 25 ? <Pager page={page} total={data.total} onChange={setPage} /> : null}{!props.suiteRunId ? <p className="text-sm">{tx(r.selectToCompare)}</p> : null}</> : <Panel title={tx(r.requestsPanel)}>{data.rows.length ? <div className="space-y-3">{data.rows.map(run => <div key={run.id} className="space-y-2 border-b border-border-subtle pb-3 text-xs last:border-b-0 last:pb-0"><div className="flex flex-wrap items-center gap-2"><span className="break-all font-mono">{run.id}</span><FeatureTimestamp at={run.createdAt} notation="list" /><DatasetBadge value={run.state} /><Button variant="link" size="toolbar" onClick={() => props.navigate(props.dataset.id, run.id)}>{tx(r.openComparison)}</Button></div>{run.items.filter((i): i is Extract<RunItem, { restricted: false }> => !i.restricted && i.datasetId === props.dataset.id).map(i => <div key={i.ordinal} className="space-y-1"><p>r{i.revisionSeq} · Baseline b{i.baselineSeq} · {tx(r.itemPin(run.engineProfileRef, i.attemptCount ?? 0))}</p><p>{tx(r.requestState)}<DatasetBadge value={i.requestState} />{i.requestState === 'failed' ? tx(r.requestFailed) : null}</p><StaleBadge stale={i.baselineStale} /></div>)}</div>)}</div> : <p className="text-sm text-text-secondary">{tx(r.none)}</p>}<Pager page={page} total={data.total} onChange={setPage} /></Panel>}</ReadView>
    {props.compare && props.suiteRunId ? <ComparisonPanel key={props.suiteRunId} {...props} datasetId={props.dataset.id} suiteRunId={props.suiteRunId} /> : null}
    {requesting && !suite.notice && suite.data ? <RequestDrawer key={suite.data.version} {...props} datasetId={props.dataset.id} suite={suite.data} onClose={() => setRequesting(false)} returnFocusRef={requestButton} /> : null}
  </div>;
  return frame(props, content, action, <>{props.suites.notice}{suite.notice}{runs.notice}</>);
}
export function RequestDrawer(props: ScreenProps & { suite: SuiteDetail; datasetId: string; onClose(): void; returnFocusRef?: React.RefObject<HTMLElement | null> }) {
  const profile = props.suite.engineProfileRef;
  const queue = props.api.useRead<QueueStatus>('queueStatus', {}, profile !== null);
  const unclaimed = profile !== null && queue.status === 'done' && queue.data?.unclaimedProfiles?.includes(profile);
  const write = useDatasetWrite(props.api.useAction('suiteRun'));
  const { tx } = useHostText();
  const r = m.run;
  const ownItems = props.suite.items.filter(i => !i.restricted && i.datasetId === props.datasetId);
  const blocked = !props.canRun || !ownItems.length || props.suite.items.some(i => i.restricted || !i.resolvesTo.ok);
  return props.ui.drawer({ footer: <Button size="toolbar" disabled={blocked || write.pending || write.result?.outcome === 'ok' || write.result?.outcome === 'unknown'} onClick={() => { void write.submit({ suiteId: props.suite.id, idempotencyKey: mintIdempotencyKey() }); }}>{tx(r.register)}</Button>, title: tx(r.drawerTitle), requestClose: props.onClose, returnFocusRef: props.returnFocusRef, body: <div className="space-y-4 break-keep"><Panel title={tx(r.pinnedItems)}>{props.suite.items.map(item => <div key={item.ordinal} className="space-y-2 text-xs">{item.restricted ? <p>{tx(r.unreadableItem)}</p> : <><p>{item.datasetName}</p>{item.resolvesTo.ok ? <p>r{item.resolvesTo.revisionSeq} · Baseline b{item.resolvesTo.baselineSeq}</p> : <p>{tx(r.cannotRequest(PROBLEM[item.resolvesTo.problem] ?? item.resolvesTo.problem))}</p>}</>}</div>)}<p className="break-all text-xs">{tx(r.profile)}{profile ?? tx(r.notSet)}</p>{unclaimed ? <p role="status" className="text-sm text-text-secondary">{tx(unclaimedProfileText)}</p> : null}<p className="text-xs text-text-secondary">{tx(r.pinNote)}</p></Panel><p className="text-sm">{tx(r.limit)}</p>{blocked ? <p className="text-sm">{tx(r.blocked)}</p> : null}{write.result?.outcome === 'ok' ? <p role="status" className="text-sm">{tx(r.queued)}</p> : null}<WriteError result={write.result} onRetry={write.retry} /></div> });
}
const PROBLEM: Record<string, HostText> = { ...m.run.problem };
