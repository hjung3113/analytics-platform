import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { Button, FieldList, FieldRow } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { useHostIds } from '../../lib/host/host-seam';
import { useHostText } from '../../lib/host/host-text';
import { type OpinionEvidence, type Page, type RoundDetail, type RoundWorkspace, type RuleResult, type ScreenProps } from './contracts';
import { RuleEvidence } from './EvidenceRows';
import { OpinionCell, OpinionHistory } from './Opinions';
import { LIFECYCLE_PAGE_SIZE, Pager, ReadView, StateBadge } from './presentation';
import { projectText, sharedText, workspaceText as text } from './messages';
import { roundText } from './Round.messages';
import type { decisiveReference } from './RoundExecution';

type FileRow = RoundWorkspace['rounds'][number]['roundLogFiles']['rows'][number];
export type PreviewWorkspaceEvidence = (roundId: string, file: FileRow, line: number, opener: RefObject<HTMLElement | null>, onClose: () => void) => ReactNode;

type Detail = { kind: 'opinion'; key: string } | { kind: 'rule'; rule: RuleResult } |
  { kind: 'archive'; file: FileRow; line: number } | { kind: 'excerpt'; ruleId: string; index: number } | { kind: 'location'; evidence: OpinionEvidence[] };

export function WorkspaceValidation({ api, ui, round, summary, completed, formatCount, onOpenSource, excerpt, previewEvidence }: Pick<ScreenProps, 'api' | 'ui'> & {
  round: RoundDetail; summary: RoundWorkspace['rounds'][number]; completed: ReturnType<typeof decisiveReference>; formatCount(value: number): string;
  onOpenSource(order: number, line: number): void;
  excerpt(id: string, index: number, onClose: () => void): ReactNode;
  previewEvidence?: PreviewWorkspaceEvidence | undefined;
}) {
  const { tx } = useHostText();
  const { shortUuidsIn } = useHostIds();
  const { latestAttempt: attempt, latestOpinions, vfSnapshot: snapshot } = summary;
  const [page, setPage] = useState(0);
  const opener = useRef<HTMLElement | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const active = summary.validation === 'queued' || summary.validation === 'claimed';
  const execution = active ? summary.validation : attempt?.outcome;
  const rules = api.useRead<Page<RuleResult>>('ruleResults', {
    attemptId: completed?.attemptId, page, pageSize: LIFECYCLE_PAGE_SIZE, sorting: [{ id: 'ruleId', desc: false }], results: ['FAIL'],
  }, !!completed);
  const unknown = tx(text.unknownWorker);
  const close = () => setDetail(null);

  return <div className="grid min-w-0 gap-3">
    <FieldList>
      <FieldRow label={tx(sharedText.latestExecution)}><StateBadge value={execution ?? 'none'} /></FieldRow>
      <FieldRow label={tx(projectText.colVerdict)}><StateBadge value={completed?.verdict ?? 'none'} /></FieldRow>
      <FieldRow label={tx(text.workerKind)}>{attempt?.workerKind?.trim() || unknown}</FieldRow>
      <FieldRow label={tx(text.workerName)}>{attempt?.workerName?.trim() || unknown}</FieldRow>
      <FieldRow label={tx(text.workerVersion)}>{attempt?.executorVersion?.trim() || unknown}</FieldRow>
      <FieldRow label={tx(text.runWindow)}>{attempt && execution !== 'queued' ? <><FeatureTimestamp at={attempt.startedAt} notation="summary" />{attempt.endedAt && <> · <FeatureTimestamp at={attempt.endedAt} notation="summary" /></>}</> : <FeatureTimestamp at={summary.latestRequestCreatedAt} notation="summary" />}</FieldRow>
      <FieldRow label={tx(text.latestOpinions)}>{attempt && latestOpinions.length ?
        <ul className="grid gap-1">{latestOpinions.map(opinion => <li key={opinion.itemKey} className="flex flex-wrap items-center gap-2">
          <span className="break-all font-mono text-xs">{shortUuidsIn(opinion.itemKey)}</span>
          <OpinionCell itemKey={opinion.itemKey} opinion={opinion} onOpen={() => setDetail({ kind: 'opinion', key: opinion.itemKey })} />
        </li>)}</ul> : tx(roundText.noOpinion)}</FieldRow>
      {snapshot ? <>
        <FieldRow label={tx(text.items)}>{formatCount(snapshot.itemCount)}</FieldRow>
        <FieldRow label={tx(text.pending)}>{formatCount(snapshot.pendingCount)}</FieldRow>
        <FieldRow label={tx(text.snapshotAt)}><FeatureTimestamp at={snapshot.recordedAt} notation="summary" /></FieldRow>
      </> : <FieldRow label={tx(text.snapshot)}>{tx(text.noSnapshot)}</FieldRow>}
    </FieldList>
    {completed && <ReadView query={rules}>{data => data.rows.length ? ui.table({
      title: tx(text.failedRules), compact: true, rows: data.rows, preferenceKey: 'log-workspace-failures',
      pagination: data.total > LIFECYCLE_PAGE_SIZE ? <Pager page={page} total={data.total} onChange={setPage} /> : null,
      columns: [
        { id: 'rule', header: tx(roundText.colRuleDetail), sortable: false, cell: rule =>
          <Button variant="link" size="toolbar" className="h-auto whitespace-normal break-keep text-left" onClick={event => { opener.current = event.currentTarget; setDetail({ kind: 'rule', rule }); }}>{shortUuidsIn(rule.ruleId)} · {rule.expected ?? tx(sharedText.none)}</Button> },
        { id: 'result', header: tx(roundText.colResult), sortable: false, cell: rule => <StateBadge value={rule.result} /> },
        { id: 'files', header: tx(text.exportFile), sortable: false, cell: rule => {
          const locations = new Map(rule.evidence.map(evidence => [`${evidence.fileRef}:${evidence.line}:${evidence.fileSha256}`, evidence]));
          return <ul>{[...locations].map(([key, evidence]) => {
            const file = summary.roundLogFiles.rows.find(row => !row.deleted && row.fileRef === evidence.fileRef && row.contentSha256 === evidence.fileSha256);
            if (!file || !previewEvidence) return <li key={key} className="break-all text-xs">{evidence.fileRef}:{formatCount(evidence.line)}</li>;
            return <li key={key}><Button variant="link" size="toolbar" className="h-auto whitespace-normal break-keep text-left" onClick={event => {
              opener.current = event.currentTarget;
              setDetail({ kind: 'archive', file, line: evidence.line });
            }}>{file.entryName} · {tx(text.line(formatCount(evidence.line)))}</Button></li>;
          })}</ul>;
        } },
      ],
    }) : <p className="text-sm text-text-secondary">{tx(text.clean)}</p>}</ReadView>}
    {detail?.kind === 'rule' && ui.drawer({ title: tx(roundText.ruleDetailTitle), subtitle: shortUuidsIn(detail.rule.ruleId), returnFocusRef: opener, requestClose: close,
      body: <RuleEvidence api={api} round={round} rule={detail.rule} onOpenSource={onOpenSource}
        onExcerpt={index => setDetail({ kind: 'excerpt', ruleId: detail.rule.id, index })} />,
    })}
    {detail?.kind === 'archive' && previewEvidence?.(round.id, detail.file, detail.line, opener, close)}
    {detail?.kind === 'excerpt' && excerpt(detail.ruleId, detail.index, close)}
    {attempt && detail?.kind === 'opinion' && <OpinionHistory api={api} ui={ui} attemptId={attempt.id} itemKey={detail.key}
      onClose={close} onEvidence={evidence => setDetail({ kind: 'location', evidence })} />}
    {detail?.kind === 'location' && ui.drawer({ title: tx(roundText.evidenceLocationTitle), requestClose: close,
      body: <ul className="grid gap-2">{detail.evidence.map(row => <li key={`${row.fileRef}:${row.line}:${row.fileSha256}`} className="break-all font-mono text-xs">{row.fileRef}:{row.line} · {row.fileSha256}</li>)}</ul>,
    })}
  </div>;
}
