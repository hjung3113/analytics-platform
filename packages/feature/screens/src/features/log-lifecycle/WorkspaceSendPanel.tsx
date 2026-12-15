import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, FieldList, FieldRow } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { useHostText } from '../../lib/host/host-text';
import { GATE_TEXT, STATE_TEXT, type ProtectedPresentation, type ReadState, type RoundDetail, type RoundWorkspace, type ScreenProps } from './contracts';
import { CopyEvidenceButton } from './CopyEvidenceButton';
import { projectText, sharedText, workspaceText as text } from './messages';
import { roundText } from './Round.messages';
import { HeldRegion, ReadView } from './presentation';
import { evaluateSubject, hasReadAnswer, proveRead, requireRight } from './readAdmission';
import { useSubject } from './protectedSubject';
import { hasPendingWorkspaceReview, roundSendBlock } from './workspace-stages';

const sendBlockedText = { projectClosed: text.sendProjectCancelled, roundPermission: projectText.roundPermission };

export type WorkspaceSendSlots = {
  sendForm(roundId: string, disabledReason: string, reasonId: string, labels: { sent: string; submit: string }, visibility: {
    active: boolean; suspended: boolean; owner?: Pick<ReturnType<typeof useSubject<RoundDetail>>, 'canSend' | 'isCurrent'>;
  }): ReactNode;
  exportResults(seq: number, headers: string[], rows: string[][], info: [string, string][], lang: 'ko' | 'en', signal: AbortSignal): Promise<void>;
};
export function WorkspaceSendPanel({ api, round, project, canRound, slots, formatCount, suspended, active = !suspended, protectedSurface, intro, children }: Pick<ScreenProps, 'api' | 'canRound'> & {
  round: RoundWorkspace['rounds'][number]; project: RoundWorkspace['project']; slots?: WorkspaceSendSlots | undefined;
  formatCount(value: number): string; suspended: boolean; active?: boolean;
  intro?(options: { roundPermissionDescribed: boolean }): ReactNode;
  protectedSurface?: { ui: Pick<ProtectedPresentation, 'region'>; project: ReadState<RoundWorkspace['project']>; round: ReadState<RoundDetail> };
  children?: ReactNode;
}) {
  const { lang, tx } = useHostText();
  const reasonId = useId();
  const permissionId = useId();
  const exportRequest = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => exportRequest.current?.abort(), []);
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const localDetail = api.useRead<RoundDetail>('roundDetail', { roundId: round.id }, !protectedSurface && !suspended);
  const detail = protectedSurface?.round ?? localDetail;
  const projectProof = protectedSurface
    ? proveRead(protectedSurface.project, value => value?.id === project.id ? true : null)
    : requireRight(false);
  const roundProof = proveRead(detail, value => value?.id === round.id && value.projectId === project.id ? value : null);
  const binding = useSubject(evaluateSubject(JSON.stringify([project.id, round.id]), roundProof, projectProof));
  const available = protectedSurface ? active && binding.subject.isHeld : !suspended;
  useLayoutEffect(() => {
    if (available || !exportRequest.current) return;
    exportRequest.current.abort();
    exportRequest.current = null;
    setExporting(false);
  }, [available]);
  const disabledReason = !canRound ? tx(projectText.roundPermission) : '';
  const sendBlock = roundSendBlock(project.stage, canRound);
  const sendReason = sendBlock ? tx(sendBlockedText[sendBlock]) : '';
  const exportDescription = disabledReason ? permissionId : undefined;
  const sendDescription = sendBlock === 'roundPermission' ? permissionId : reasonId;
  const reviewComplete = !hasPendingWorkspaceReview(round) && !!round.gateDecision;
  const state = round.latestCompletedVerdict ?? round.latestAttempt?.verdict;
  const verdict = (state && Object.hasOwn(STATE_TEXT, state) ? STATE_TEXT[state] : undefined) ?? sharedText.noVerdict;
  const gate = (round.gateDecision && Object.hasOwn(GATE_TEXT, round.gateDecision) ? GATE_TEXT[round.gateDecision] : undefined) ?? GATE_TEXT.none ?? sharedText.none;
  const { vfSnapshot: snapshot, resultSent } = round;
  const data = detail.status === 'done' && !detail.notice ? detail.data : null;
  const matchesRound = data?.id === round.id && data.projectId === project.id;
  const showSummary = available && matchesRound;
  const projectHeld = hasReadAnswer(projectProof);
  const hasProjectAnswer = protectedSurface ? active && projectHeld : !suspended;
  const roundPermissionDescribed = hasProjectAnswer && !!disabledReason;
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
  const opinionLabel = tx(text.reviewOpinion);
  const mail = [[tx(projectText.model), project.model?.code ?? tx(projectText.unknownModel)],
    [tx(projectText.colRound), tx(projectText.roundSeq(round.seq))], ...info].map(([label, value]) => `${label}: ${value}`).join('\n');
  async function download() {
    if (!slots || !showSummary || disabledReason || exporting || protectedSurface && !binding.canSend()) return;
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
  const actions = <>
    {showSummary && <>
      {slots && <Button type="button" variant="secondary" size="toolbar" disabled={!!disabledReason || exporting} aria-describedby={exportDescription}
        onClick={() => void download()}>{tx(text.xlsx)}</Button>}
      <CopyEvidenceButton text={mail} label={tx(text.copyMail)} disabled={!!disabledReason} {...(exportDescription ? { describedBy: exportDescription } : {})} />
    </>}
    {(!protectedSurface || !binding.subject.isLost) && slots?.sendForm(round.id, showSummary ? sendReason : '', sendDescription,
      { sent: tx(text.sent), submit: showSummary ? tx(projectText.roundAction(round.seq, resultSent ? text.recordSendAgain : text.recordSend)) : tx(text.recordSend) },
      { active, suspended: !showSummary, ...(protectedSurface ? { owner: binding } : {}) })}
  </>;

  return <>
    <header className="flex flex-wrap items-start justify-between gap-2">
      <h2 className="flex min-h-8 items-center text-sm font-semibold">{!protectedSurface || showSummary ? tx(projectText.roundAction(round.seq, text.send)) : tx(text.send)}</h2>
      <div className="ml-auto flex min-w-0 flex-wrap items-start justify-end gap-2">{actions}</div>
    </header>
    {intro?.({ roundPermissionDescribed })}
    {(() => {
      const summary = <ReadView query={detail}>{() => matchesRound
      ? <FieldList>
        {info.map(([label, value]) => <FieldRow key={label} inset="none" wide={label === opinionLabel} label={label}>
          <span className="whitespace-pre-wrap break-keep wrap-anywhere">{value}</span>
        </FieldRow>)}
        {resultSent && <FieldRow label={tx(projectText.roundAction(round.seq, projectText.sentReceipt))} inset="none" wide>
          <span className="break-keep wrap-anywhere"><FeatureTimestamp at={resultSent.at} notation="summary" /> · {resultSent.recipient}</span>
        </FieldRow>}
      </FieldList>
      : <p role="alert">{tx(text.noRound)}</p>}</ReadView>;
      if (!protectedSurface) return !suspended && summary;
      if (!active) return null;
      return <HeldRegion ui={protectedSurface.ui} subject={binding.subject} announce={projectHeld}
        outcome={projectHeld ? summary : null}>{() => summary}</HeldRegion>;
    })()}
    {roundPermissionDescribed &&
      <p id={permissionId} className="break-keep text-xs text-text-secondary">{disabledReason}</p>}
    {showSummary && sendBlock === 'projectClosed' && slots &&
      <p id={reasonId} className="break-keep text-xs text-text-secondary">{sendReason}</p>}
    {showSummary && !reviewComplete && !resultSent && sendBlock === null && <p className="text-xs text-text-secondary">{tx(text.sendNeedsReview)}</p>}
    {showSummary && exportFailed && <p role="alert" className="text-sm text-text-danger-label">{tx(text.exportFailed)}</p>}
    {children}
  </>;
}
