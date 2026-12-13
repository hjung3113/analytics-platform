import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, FieldList, FieldRow } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { useHostText } from '../../lib/host/host-text';
import { GATE_TEXT, STATE_TEXT, type RoundDetail, type RoundWorkspace, type ScreenProps } from './contracts';
import { CopyEvidenceButton } from './CopyEvidenceButton';
import { projectText, sharedText, workspaceText as text } from './messages';
import { roundText } from './Round.messages';
import { ReadView } from './presentation';
import { hasPendingWorkspaceReview, roundSendBlock } from './workspace-stages';

const sendBlockedText = { projectClosed: text.sendProjectCancelled, roundPermission: projectText.roundPermission };

export type WorkspaceSendSlots = {
  sendForm(roundId: string, disabledReason: string, reasonId: string, labels: { sent: string; submit: string }, suspended: boolean): ReactNode;
  exportResults(seq: number, headers: string[], rows: string[][], info: [string, string][], lang: 'ko' | 'en', signal: AbortSignal): Promise<void>;
};
export function WorkspaceSendPanel({ api, round, project, canRound, slots, formatCount, suspended }: Pick<ScreenProps, 'api' | 'canRound'> & {
  round: RoundWorkspace['rounds'][number]; project: RoundWorkspace['project']; slots?: WorkspaceSendSlots | undefined;
  formatCount(value: number): string; suspended: boolean;
}) {
  const { lang, tx } = useHostText();
  const reasonId = useId();
  const exportRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => exportRequest.current?.abort(), []);
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  useLayoutEffect(() => {
    if (!suspended || !exportRequest.current) return;
    exportRequest.current.abort();
    exportRequest.current = null;
    setExporting(false);
  }, [suspended]);
  const detail = api.useRead<RoundDetail>('roundDetail', { roundId: round.id }, !suspended);
  const disabledReason = !canRound ? tx(projectText.roundPermission) : '';
  const sendBlock = roundSendBlock(project.stage, canRound);
  const sendReason = sendBlock ? tx(sendBlockedText[sendBlock]) : '';
  const reviewComplete = !hasPendingWorkspaceReview(round) && !!round.gateDecision;
  const state = round.latestCompletedVerdict ?? round.latestAttempt?.verdict;
  const verdict = (state && Object.hasOwn(STATE_TEXT, state) ? STATE_TEXT[state] : undefined) ?? sharedText.noVerdict;
  const gate = (round.gateDecision && Object.hasOwn(GATE_TEXT, round.gateDecision) ? GATE_TEXT[round.gateDecision] : undefined) ?? GATE_TEXT.none ?? sharedText.none;
  const { vfSnapshot: snapshot, resultSent } = round;
  const data = detail.status === 'done' && !detail.notice ? detail.data : null;
  const matchesRound = data?.id === round.id && data.projectId === project.id;
  const showSummary = !suspended && matchesRound;
  const snapshotRows: [string, string][] = snapshot ? [
    [tx(text.items), formatCount(snapshot.itemCount)],
    [tx(text.pending), formatCount(snapshot.pendingCount)],
  ] : [[tx(text.snapshot), tx(text.noSnapshot)]];
  const info: [string, string][] = showSummary ? [
    [tx(projectText.colVerdict), tx(verdict)],
    [tx(roundText.gate), tx(gate)],
    [tx(text.failures), formatCount(round.failureCount)],
    ...snapshotRows,
    [tx(text.reviewOpinion), data.gateDecisions.at(-1)?.reason || tx(sharedText.none)],
  ] : [];
  const mail = [[tx(projectText.model), project.model?.code ?? tx(projectText.unknownModel)],
    [tx(projectText.colRound), tx(projectText.roundSeq(round.seq))], ...info].map(([label, value]) => `${label}: ${value}`).join('\n');
  async function download() {
    if (!slots || !showSummary || disabledReason || exporting) return;
    const request = new AbortController();
    exportRequest.current = request;
    setExporting(true);
    setExportFailed(false);
    const headers = [tx(text.exportFile), tx(roundText.colResult), tx(text.firstFailure)];
    const rows = round.roundLogFiles.rows.filter(file => !file.deleted).map(file => [
      file.entryName, tx(STATE_TEXT[file.result]),
      file.firstFailure ? `${file.firstFailure.ruleId} · ${formatCount(file.firstFailure.line)}` : tx(sharedText.none),
    ]);
    try { await slots.exportResults(round.seq, headers, rows, info, lang, request.signal); }
    catch { if (!request.signal.aborted) setExportFailed(true); }
    finally {
      if (exportRequest.current === request) exportRequest.current = null;
      if (!request.signal.aborted) setExporting(false);
    }
  }
  return <div className="grid min-w-0 gap-3">
    {!suspended && <ReadView query={detail}>{() => matchesRound
      ? <FieldList>
        {info.map(([label, value]) => <FieldRow key={label} label={label}><span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</span></FieldRow>)}
        {resultSent && <FieldRow label={tx(projectText.roundAction(round.seq, projectText.sentReceipt))}><span className="break-keep [overflow-wrap:anywhere]"><FeatureTimestamp at={resultSent.at} notation="summary" /> · {resultSent.recipient}</span></FieldRow>}
      </FieldList>
      : <p role="alert">{tx(text.noRound)}</p>}</ReadView>}
    {showSummary && !reviewComplete && !resultSent && sendBlock === null && <p className="text-xs text-text-secondary">{tx(text.sendNeedsReview)}</p>}
    {slots?.sendForm(round.id, sendReason, reasonId,
      { sent: tx(text.sent), submit: tx(projectText.roundAction(round.seq, resultSent ? text.recordSendAgain : text.recordSend)) }, !showSummary)}
    {showSummary && <div className="flex flex-wrap items-start gap-2">
      {slots && <Button variant="secondary" size="toolbar" disabled={!!disabledReason || exporting} aria-describedby={disabledReason ? reasonId : undefined}
        onClick={() => void download()}>{tx(text.xlsx)}</Button>}
      <CopyEvidenceButton text={mail} label={tx(text.copyMail)} disabled={!!disabledReason} {...(disabledReason ? { describedBy: reasonId } : {})} />
    </div>}
    {showSummary && exportFailed && <p role="alert" className="text-sm text-text-danger-label">{tx(text.exportFailed)}</p>}
  </div>;
}
