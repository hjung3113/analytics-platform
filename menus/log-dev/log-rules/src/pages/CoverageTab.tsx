import { shortId } from '@ap/contracts';
import { useMemo, useState } from 'react';
import { DetailDrawer, QueryView, TableUrlWarning, useTableUrlState, type PlatformColumn } from '@ap/components';
import { formatText, PlatformLink, useI18n, useMenuFetch, useMenuQuery, usePlatform } from '@ap/kernel';
import { Button } from '@ap/ui';
import { COVERAGE_STATES, coverageEndpoint, coverageSummaryEndpoint, ruleDetailEndpoint, type CoverageData, type DeclaringRule, type RequirementRow } from '../endpoints';
import { rulesMessages } from '../messages';
import { CoverageBadge, EmptyNote, IdLabel, Original, ReasonState, Section, SupportBadge } from './presentation';
import { CoveragePicker } from './CoveragePicker';
import { MissingDrawer } from './RuleDrawer';
import { SnapshotTable } from './SnapshotTable';
import { usePageWriter } from './usePageWriter';

const m = rulesMessages;

function CoverageSelector({ modelId, softwareId, children }: { modelId: string | null; softwareId: string | null; children: React.ReactNode }) {
  const { setPage } = usePlatform();
  return <div className="grid min-w-0 grid-cols-1 gap-2"><div className="flex min-w-0 flex-wrap items-center gap-2">
    <CoveragePicker modelId={modelId} softwareId={softwareId} onChange={next => setPage({ modelId: next.modelId, softwareId: next.softwareId, page: null, focus: null })} />
    {children}
  </div></div>;
}
export function CoverageTab({ modelId, softwareId, onOpenRule }: { modelId: string | null; softwareId: string | null; onOpenRule: () => void }) {
  const { pageParam, setPage, linkTo } = usePlatform();
  const { lang } = useI18n();
  const url = useTableUrlState([]);
  const query = useMenuQuery(coverageEndpoint, { modelId: modelId ?? '', softwareId, page: 0, pageSize: 1 }, modelId !== null && !url.invalid);
  const summary = useMenuQuery(coverageSummaryEndpoint, { modelIds: modelId ? [modelId] : [] }, modelId !== null);
  const currentSummary = summary.response?.outcome === 'ok' ? summary.response.data?.rows.find(r => r.modelId === modelId) : undefined;
  return <div className="grid min-w-0 grid-cols-1 gap-3">
    <CoverageSelector modelId={modelId} softwareId={softwareId}>
    {modelId && <div className="flex min-w-0 flex-wrap items-center gap-3 text-xs"><PlatformLink className="text-accent-primary" href={linkTo('log-knowledge-spec', { params: { modelId }, page: softwareId ? { software: softwareId } : {}, returnTo: true })}>{m.modelSpecification[lang]}</PlatformLink>
      {softwareId && currentSummary && <span className="text-text-muted">{m.modelBasisPrefix[lang]}{currentSummary.computable ? m.requirementCount(currentSummary.counts.total)[lang] : m.notComputable[lang]}</span>}
    </div>}
    </CoverageSelector>
    {url.invalid ? <TableUrlWarning sentences={url.sentences} recoverKeys={url.recoverKeys} cause={url.cause} /> : !modelId ? <EmptyNote title={m.chooseModelTitle[lang]} body={m.chooseModelBody[lang]} /> : <QueryView query={query}>{data => <>
      {data && !data.computable && data.specPin && <div className="text-xs text-text-muted"><Original title={data.specPin.revisionId}>spec_pin: {shortId(data.specPin.revisionId)} · {data.specPin.changeSetDigest}</Original></div>}
      {!data ? <ReasonState reason="model_unknown" /> : !data.computable ? <ReasonState reason={data.reason} /> : <ComputedCoverage key={JSON.stringify([data.coverageDigest, query.completedAt])} onRefresh={query.refetch} onOpenRule={onOpenRule} data={data} modelId={modelId} softwareId={softwareId} urlState={url.urlState} />}
    </>}</QueryView>}
    {pageParam('focus') && !modelId && <Button type="button" variant="link" size="sm" onClick={() => setPage({ focus: null })}>{m.clearRequirementFocus[lang]}</Button>}
  </div>;
}
function ComputedCoverage({ onRefresh, onOpenRule, data, modelId, softwareId, urlState }: { onRefresh: () => void; onOpenRule: () => void; data: Extract<CoverageData, { computable: true }>; modelId: string; softwareId: string | null; urlState: ReturnType<typeof useTableUrlState>['urlState'] }) {
  const { pageParam } = usePlatform();
  const { lang } = useI18n();
  const setPage = usePageWriter();
  const fetcher = useMenuFetch(coverageEndpoint);
  const [mismatch, setMismatch] = useState(false);
  const focus = pageParam('focus');
  const [pageRows, setPageRows] = useState<RequirementRow[]>([]);
  const row = pageRows.find(r => r.key === focus);
  const columns = useMemo<PlatformColumn<RequirementRow>[]>(() => [
    { id: 'key', header: m.colModuleEventKey[lang], sortable: false, size: 420, cell: r => <Button type="button" variant="link" size="sm" aria-label={formatText(m.viewDetailOf(r.key), lang)} onClick={() => setPage({ focus: r.key })}><Original>{r.key}</Original></Button> },
    { id: 'state', header: m.colState[lang], sortable: false, size: 140, cell: r => <CoverageBadge value={r.state} /> },
    { id: 'declaredCount', header: m.colDeclaringRules[lang], sortable: false, size: 150, align: 'right' },
  ], [setPage, lang]);
  const percentage = data.counts.total > 0 ? Math.floor(data.counts.covered / data.counts.total * 100) : null;
  if (mismatch) return <div role="alert" className="grid gap-2 break-keep text-xs">
    <p>{m.coverageChanged[lang]}</p>
    <Button type="button" variant="secondary" size="toolbar" onClick={onRefresh}>{m.refreshCoverage[lang]}</Button>
  </div>;
  return <div className="grid min-w-0 grid-cols-1 gap-3">
    <div className="text-xs text-text-muted"><Original title={data.specPin.revisionId}>spec_pin: {shortId(data.specPin.revisionId)} · {data.specPin.changeSetDigest}</Original></div>
    <div className="flex flex-wrap items-center gap-3 text-xs">{COVERAGE_STATES.map(state => <span key={state} className="inline-flex items-center gap-1.5"><CoverageBadge value={state} /><span className="tabular">{data.counts[state]}</span></span>)}</div>
    <p className="text-xs text-text-secondary">{m.compositionInfo(percentage)[lang]}</p>
    <SnapshotTable<RequirementRow> title={m.requirement[lang]} ariaLabel={m.requirement[lang]} columns={columns} getRowId={r => r.key} pageSize={50} urlState={urlState} activeRowId={focus}
      preferenceKey="log-rules-coverage:v1" filterKey={JSON.stringify([modelId, softwareId, data.coverageDigest])}
      loadPage={async (q, signal) => {
        const response = await fetcher.fetch({ modelId, softwareId, page: q.page, pageSize: q.pageSize }, signal);
        if (response.outcome === 'ok' && (!response.data?.computable || response.data.coverageDigest !== data.coverageDigest)) {
          if (!signal.aborted) setMismatch(true);
          return { ...response, outcome: 'error', data: null, message: m.coverageChanged[lang] };
        }
        if (response.outcome !== 'ok' || !response.data?.computable) return { ...response, data: null };
        if (!signal.aborted) setPageRows(response.data.rows);
        return { ...response, outcome: response.data.total === 0 ? 'empty' : 'ok', data: { rows: response.data.rows, total: response.data.total } };
      }} />
    {focus && (row ? <RequirementDrawer onOpenRule={onOpenRule} row={row} onClose={() => setPage({ focus: null })} /> : <MissingDrawer title={m.requirementMissingTitle[lang]} body={m.requirementMissingBody[lang]} onClose={() => setPage({ focus: null })} />)}
  </div>;
}
function RequirementDrawer({ row, onClose, onOpenRule }: { row: RequirementRow; onClose: () => void; onOpenRule: () => void }) {
  const { setPage } = usePlatform();
  const { lang } = useI18n();
  return <DetailDrawer id={row.key} onClose={onClose} tabs={[{ id: 'requirement', label: m.requirement[lang], content: <div className="grid min-w-0 gap-5 break-keep text-xs">
    <Section title={m.requirement[lang]}><Original>{row.key}</Original><div><CoverageBadge value={row.state} /></div></Section>
    <Section title={m.declaringRules(row.declaredCount)[lang]}>{row.declaredBy.length === 0 ? <p>{m.noDeclaringRule[lang]}</p> : row.declaredBy.map(rule => <div key={JSON.stringify([rule.ruleSetKey, rule.revision, rule.ruleKey])} className="grid min-w-0 gap-1">
      <Button type="button" variant="link" size="sm" onClick={() => { onOpenRule(); setPage({ tab: 'rules', focus: null, page: null, ruleSetKey: rule.ruleSetKey, ruleKey: rule.ruleKey }); }}><IdLabel value={`${rule.ruleSetKey} / ${rule.ruleKey}`} /></Button>
      <div className="flex flex-wrap items-center gap-2"><IdLabel value={rule.revision} /><SupportBadge value={rule.support} /></div>
      <DeclarationTargets rule={rule} requirementKey={row.key} />
    </div>)}
    {row.declaredCount > row.declaredBy.length && <p>{m.firstDeclaringRules(row.declaredBy.length)[lang]}</p>}</Section>
  </div> }]} />;
}

/** Detail is a current/latest projection: never present a newer Revision's declaration as the pinned coverage Revision. */
function DeclarationTargets({ rule, requirementKey }: { rule: DeclaringRule; requirementKey: string }) {
  const query = useMenuQuery(ruleDetailEndpoint, { ruleSetKey: rule.ruleSetKey, ruleKey: rule.ruleKey });
  const { lang } = useI18n();
  return <QueryView query={query} compact>{detail => detail && detail.revision === rule.revision ? <>{detail.targets.filter(t => t.requirementIds.includes(requirementKey)).map(t => <div key={t.position} className="grid min-w-0 gap-1"><Original>{t.format}</Original><Original>{t.target}</Original></div>)}</> : <p className="text-text-muted">{m.targetsUnavailable[lang]}</p>}</QueryView>;
}
