import { Fragment, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Button, cn, FieldList, FieldRow } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { useHostIds } from '../../lib/host/host-seam';
import { useHostText } from '../../lib/host/host-text';
import { type Page, type RoundDetail, type RoundWorkspace, type RuleResult, type ScreenProps } from './contracts';
import { RuleEvidence } from './EvidenceRows';
import { OpinionCell, OpinionHistory } from './Opinions';
import { LIFECYCLE_PAGE_SIZE, Pager, ReadView, StateBadge } from './presentation';
import { projectText, sharedText, workspaceText as text } from './messages';
import { roundText } from './Round.messages';
import { evaluateSubject, proveRead } from './readAdmission';
import { useSubject } from './protectedSubject';
import type { decisiveReference } from './RoundExecution';

type FileRow = RoundWorkspace['rounds'][number]['roundLogFiles']['rows'][number];
export type PreviewWorkspaceEvidence = (roundId: string, file: FileRow, line: number, opener: RefObject<HTMLElement | null>, onClose: () => void) => ReactNode;

type Detail = { kind: 'opinion'; key: string } | { kind: 'rule'; ruleId: string } |
  { kind: 'archive'; file: FileRow; line: number } | { kind: 'excerpt'; ruleId: string; index: number };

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
  const archive = detail?.kind === 'archive' ? summary.roundLogFiles.rows.find(file =>
    !file.deleted && file.fileRef === detail.file.fileRef && file.contentSha256 === detail.file.contentSha256) : undefined;
  if (detail?.kind === 'archive' && !archive) setDetail(null);
  const active = summary.validation === 'queued' || summary.validation === 'claimed';
  const execution = active ? summary.validation : attempt?.outcome;
  const rules = api.useRead<Page<RuleResult>>('ruleResults', {
    attemptId: completed?.attemptId, page, pageSize: LIFECYCLE_PAGE_SIZE, sorting: [{ id: 'ruleId', desc: false }], results: ['FAIL'],
  }, !!completed);
  const rulesOwner = useSubject(evaluateSubject(rules.protection?.key ?? round.id, proveRead(rules, data => data)));
  const ruleDetail = detail?.kind === 'rule' ? detail : null;
  const selectedRule = evaluateSubject(JSON.stringify([round.id, completed?.attemptId, ruleDetail?.ruleId]),
    proveRead(rules, data => data?.rows.find(row => row.id === ruleDetail?.ruleId) ?? null));
  const ruleTitle = tx(roundText.ruleDetailTitle);
  const unknown = tx(text.unknownWorker);
  const close = () => setDetail(null);

  return <div className="grid min-w-0 gap-3">
    <FieldList>
      <FieldRow inset="none" label={tx(sharedText.latestExecution)}><StateBadge value={execution ?? 'none'} /></FieldRow>
      <FieldRow inset="none" label={tx(projectText.colVerdict)}><StateBadge value={completed?.verdict ?? 'none'} /></FieldRow>
      <FieldRow inset="none" label={tx(text.workerKind)}>{attempt?.workerKind?.trim() || unknown}</FieldRow>
      <FieldRow inset="none" label={tx(text.workerName)}>{attempt?.workerName?.trim() || unknown}</FieldRow>
      <FieldRow inset="none" label={tx(text.workerVersion)}>{attempt?.executorVersion?.trim() || unknown}</FieldRow>
      <FieldRow inset="none" wide label={tx(text.runWindow)}>{attempt && execution !== 'queued' ? <><FeatureTimestamp at={attempt.startedAt} notation="summary" />{attempt.endedAt && <> · <FeatureTimestamp at={attempt.endedAt} notation="summary" /></>}</> : <FeatureTimestamp at={summary.latestRequestCreatedAt} notation="summary" />}</FieldRow>
      <FieldRow inset="none" wide label={tx(text.latestOpinions)}>{attempt && latestOpinions.length ?
        <ul className="grid gap-1">{latestOpinions.map(opinion => <li key={opinion.itemKey} className="flex flex-wrap items-center gap-2">
          <span className="break-all font-mono text-xs">{shortUuidsIn(opinion.itemKey)}</span>
          <OpinionCell itemKey={opinion.itemKey} opinion={opinion} onOpen={() => setDetail({ kind: 'opinion', key: opinion.itemKey })} />
        </li>)}</ul> : tx(roundText.noOpinion)}</FieldRow>
      {snapshot ? <>
        <FieldRow inset="none" label={tx(text.items)}>{formatCount(snapshot.itemCount)}</FieldRow>
        <FieldRow inset="none" label={tx(text.pending)}>{formatCount(snapshot.pendingCount)}</FieldRow>
        <FieldRow inset="none" label={tx(text.snapshotAt)}><FeatureTimestamp at={snapshot.recordedAt} notation="summary" /></FieldRow>
      </> : <FieldRow inset="none" label={tx(text.snapshot)}>{tx(text.noSnapshot)}</FieldRow>}
    </FieldList>
    {completed && <ReadView query={{ ...rules, data: rulesOwner.subject.value }}>{data => {
      if (!data.rows.length) return <p className="text-sm text-text-secondary">{tx(text.clean)}</p>;
      const singleRow = data.rows.length === 1;
      // Keep horizontal scrolling, and let even a wrapped single row grow with the page.
      return <div className={cn('min-w-0', singleRow && '[&_.scrollbar-panel]:overflow-y-hidden')}>{ui.table({
        title: tx(text.failedRules), compact: true, fill: singleRow, rows: data.rows, preferenceKey: 'log-workspace-failures',
        pagination: data.total > LIFECYCLE_PAGE_SIZE ? <Pager page={page} total={data.total} onChange={setPage} /> : null,
        columns: [
          { id: 'rule', header: tx(roundText.colRuleDetail), sortable: false, cell: rule =>
            <Button variant="link" size="toolbar" className="h-auto whitespace-normal break-keep text-left" onClick={event => { rulesOwner.send(current => { if (current.rows.some(row => row.id === rule.id)) { opener.current = event.currentTarget; setDetail({ kind: 'rule', ruleId: rule.id }); } }); }}>{shortUuidsIn(rule.ruleId)}{rule.expected?.trim() && ` · ${rule.expected}`}</Button> },
          { id: 'result', header: tx(roundText.colResult), sortable: false, cell: rule => <StateBadge value={rule.result} /> },
          { id: 'files', header: tx(text.exportFile), sortable: false, cell: rule => {
            const locations = new Map<string, { fileRef: string; hash: string; lines: Set<number> }>();
            for (const { fileRef, fileSha256, line } of rule.evidence) {
              const key = JSON.stringify([fileRef, fileSha256]);
              const location = locations.get(key);
              if (location) location.lines.add(line);
              else locations.set(key, { fileRef, hash: fileSha256, lines: new Set([line]) });
            }
            return <ul>{[...locations].map(([key, { fileRef, hash, lines }]) => {
              const file = summary.roundLogFiles.rows.find(row => !row.deleted && row.fileRef === fileRef && row.contentSha256 === hash);
              const name = file?.entryName ?? fileRef;
              return <li key={key} className="wrap-anywhere">
                {name} · {tx(text.linePrefix(lines.size))}
                {[...lines].sort((a, b) => a - b).map((line, index) => {
                  const lineNumber = formatCount(line);
                  return <Fragment key={line}>
                    {index > 0 && ', '}
                    {file && previewEvidence ? <Button variant="link" size="icon-xs" className="h-auto w-auto"
                      aria-label={`${name} · ${tx(text.linePrefix(1))}${lineNumber}${tx(text.lineSuffix)}`} onClick={event => {
                        rulesOwner.send(current => {
                          if (!current.rows.some(row => row.id === rule.id)) return;
                          opener.current = event.currentTarget;
                          setDetail({ kind: 'archive', file, line });
                        });
                      }}>{lineNumber}</Button> : lineNumber}
                  </Fragment>;
                })}{tx(text.lineSuffix)}
              </li>;
            })}</ul>;
          } },
        ],
      })}</div>;
    }}</ReadView>}
    {ruleDetail && ui.drawer({ subject: selectedRule, fallbackTitle: ruleTitle, title: ruleTitle,
      subtitle: selectedRule.value && shortUuidsIn(selectedRule.value.ruleId), returnFocusRef: opener, requestClose: close,
      body: <ReadView query={{ ...rules, data: selectedRule.value }}>{rule => <RuleEvidence api={api} round={round} rule={rule}
        onOpenSource={onOpenSource} onExcerpt={index => setDetail({ kind: 'excerpt', ruleId: rule.id, index })} />}</ReadView>,
    })}
    {detail?.kind === 'archive' && archive && previewEvidence?.(round.id, archive, detail.line, opener, close)}
    {detail?.kind === 'excerpt' && excerpt(detail.ruleId, detail.index, close)}
    {attempt && detail?.kind === 'opinion' && <OpinionHistory api={api} ui={ui} attemptId={attempt.id} itemKey={detail.key}
      workspace onClose={close} />}
  </div>;
}
