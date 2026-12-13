import { useActionOutcome, type FileAttachBatchDecision, type FileAttachBatchReceipt } from '@ap/components';
import { compareNaturalText, formatNumber, isUuid, ROUND_LOG_MAX_FILES, validRoundLogPreviewParams, type ActionResult, type RoundLogEntryPreview, type RoundWorkspace, type Text } from '@ap/contracts';
import { EvidenceExcerptDrawer, EvidenceExcerptText, isClosedProjectStage, ReadView, STATE_TEXT, type Presentation } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { useI18n, useMenuAction, useMenuFetch, usePlatform } from '@ap/kernel';
import { Button, ShortHash, StatusBadge } from '@ap/ui';
import { Fragment, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { actionNamed, roundLogInspectEndpoint, ROUND_MANAGE } from '../endpoints';
import { lifecycleApi } from './lifecycleApi';
import { WorkspaceUpload } from './WorkspaceUpload';
import { inspectRoundUploads, roundLogRefusals } from './round-log-handoff';
import { workspaceFilesText as text } from './workspace-files.messages';

type Round = RoundWorkspace['rounds'][number];
type FileRow = Round['roundLogFiles']['rows'][number];
export const WORKSPACE_LOG_EXTENSIONS = ['.gz', '.zip'] as const;
const EVIDENCE_LINES = 5;
const fileTone = { pending: 'neutral', pass: 'success', fail: 'danger', unconfirmed: 'warning' } as const;

export function WorkspaceLogTable({ ui, round, suspended = false }: { ui: Presentation; round: Round; suspended?: boolean }) {
  const { lang, tx } = useI18n();
  const [reference, setReference] = useState<string | null>(null);
  const opener = useRef<HTMLElement>(null);
  if (suspended) return null;
  const rows = round.roundLogFiles.rows.filter(row => !row.deleted)
    .sort((left, right) => compareNaturalText(left.entryName, right.entryName))
    .map(row => ({ ...row, id: row.fileRef }));
  const selected = rows.find(row => row.fileRef === reference);
  if (reference && !selected?.firstFailure) setReference(null);
  return <>
    {ui.table({
      title: tx(text.logs), preferenceKey: 'log-workspace-files', filterKey: round.id, rows,
      columns: [
        { id: 'file', header: tx(text.file), sortable: false, cell: row => {
          const line = row.firstFailure?.line;
          return line && validRoundLogPreviewParams({ roundId: round.id, fileRef: row.fileRef, line, limit: EVIDENCE_LINES })
            ? <Button variant="link" size="toolbar" className="h-auto whitespace-normal text-left" onClick={event => { opener.current = event.currentTarget; setReference(row.fileRef); }}>{row.entryName}</Button>
            : row.entryName;
        } },
        { id: 'hash', header: tx(text.hash), sortable: false, cell: row => <ShortHash value={row.contentSha256} lang={lang} /> },
        { id: 'lines', header: tx(text.lines), sortable: false, align: 'right', cell: row => formatNumber(row.lineCount, lang) },
        { id: 'result', header: tx(text.result), sortable: false, cell: row => <StatusBadge tone={fileTone[row.result]}>{tx(STATE_TEXT[row.result])}</StatusBadge> },
      ],
    })}
    {selected?.firstFailure && <EntryExcerpt key={selected.fileRef} ui={ui} roundId={round.id} file={selected}
      line={selected.firstFailure.line} opener={opener} onClose={() => setReference(null)} />}
  </>;
}

function scrollToFailure(node: HTMLElement | null) {
  node?.scrollIntoView?.({ block: 'nearest' });
}

export function workspaceEntryExcerpt(parts: Parameters<typeof EntryExcerpt>[0]) {
  const { roundId, file, line } = parts;
  return validRoundLogPreviewParams({ roundId, fileRef: file.fileRef, line, limit: EVIDENCE_LINES })
    ? <EntryExcerpt key={`${file.fileRef}:${line}`} {...parts} /> : null;
}

function EntryExcerpt({ ui, roundId, file, line, opener, onClose }: {
  ui: Presentation; roundId: string; file: FileRow; line: number; opener: RefObject<HTMLElement | null>; onClose(): void;
}) {
  const { lang, tx } = useI18n();
  const query = lifecycleApi.useRead<RoundLogEntryPreview>('roundLogEntryPreview', { roundId, fileRef: file.fileRef, line, limit: EVIDENCE_LINES });
  return <EvidenceExcerptDrawer ui={ui} title={tx(text.evidence)} subtitle={`${file.entryName} · ${tx(text.line(formatNumber(line, lang)))}`} returnFocusRef={opener} onClose={onClose}>
    <ReadView query={query}>{data => <>
      <EvidenceExcerptText>{data.rows.map((row, index) => {
        const content = `${row.row}\t${row.cells.join('\t')}`;
        return <Fragment key={row.row}>{index > 0 && '\n'}{row.row === line
          ? <mark aria-current="location" ref={scrollToFailure}
            className="bg-accent-danger-soft font-semibold text-text-danger-label">{content}</mark>
          : content}</Fragment>;
      })}</EvidenceExcerptText>
      {(data.truncated.columns || data.truncated.cells) && <p role="status">{tx(text.clipped)}</p>}
      {data.encodingReplaced && <p role="status">{tx(text.replaced)}</p>}
    </>}</ReadView>
  </EvidenceExcerptDrawer>;
}

export function WorkspaceLogUpload({ projectId, project, refresh, onHandoffActiveChange, onRoundOpened }: {
  projectId: string; project: RoundWorkspace['project'] | null;
  refresh(): void; onHandoffActiveChange(active: boolean): void; onRoundOpened(roundId: string | undefined): void;
}) {
  const { lang, tx } = useI18n();
  const { can } = usePlatform();
  const open = useMenuAction(actionNamed('roundOpen'));
  const inspect = useMenuFetch(roundLogInspectEndpoint);
  const outcome = useActionOutcome();
  const [retry, setRetry] = useState<{ send: NonNullable<ActionResult<Record<string, unknown>>['retry']> } | null>(null);
  const [destination, setDestination] = useState<{ seq: number | undefined } | null>(null);
  const [chooseAgain, setChooseAgain] = useState(false);
  const availableSeq = project?.nextRoundSeq ?? undefined;
  const expectedRoundSeq = destination ? destination.seq : availableSeq;
  useLayoutEffect(() => () => onHandoffActiveChange(false), [onHandoffActiveChange]);
  let reason: Text | undefined;
  if (!can(ROUND_MANAGE)) reason = text.noPermission;
  else if (project && !retry && isClosedProjectStage(project.stage)) reason = text.projectClosed;
  // A same-key confirmation can recover the receipt of the write that opened the visible Round.
  else if (project?.openRound && !retry) reason = text.nextRound;
  else if (!project || !open.ready || (!retry && !inspect.ready)) reason = text.batchBusy;
  else if (chooseAgain) reason = text.chooseRoundAgain;
  const readiness = useRef(reason);
  useLayoutEffect(() => { readiness.current = reason; }, [reason]);

  async function save(files: FileAttachBatchReceipt[], signal: AbortSignal): Promise<FileAttachBatchDecision | void> {
    onHandoffActiveChange(true);
    if (readiness.current) return { status: 'held', reason: readiness.current };
    const attachmentIds = files.map(file => file.id);
    if (!retry) {
      const rows = await inspectRoundUploads(inspect.fetch, attachmentIds, signal);
      if (!rows) return { status: 'held', reason: text.inspectionFailed };
      const refused = roundLogRefusals(rows);
      if (refused) return refused;
      if (readiness.current) return { status: 'held', reason: readiness.current };
    }
    if (signal.aborted) return;
    const result = await (retry ? retry.send() : open.run({ projectId, logUploads: { attachmentIds },
      ...(expectedRoundSeq === undefined ? {} : { expectedRoundSeq }) }));
    if (signal.aborted) return;
    setRetry(result.retry ? { send: result.retry } : null);
    if (result.outcome === 'ok') {
      setDestination(null);
      onHandoffActiveChange(false);
      const roundId = result.data?.roundId;
      onRoundOpened(typeof roundId === 'string' && isUuid(roundId) ? roundId.toLowerCase() : undefined);
      outcome.report({ ok: true, value: result.data }, { success: tx(text.opened), onError: () => {} });
      return { status: 'accepted' };
    }
    if (result.fieldErrors.some(field => field.code === 'open_round_exists')) {
      // A locked concurrent-open refusal is invalid and does not invalidate the Kernel reads.
      if (result.outcome === 'invalid') refresh();
      return { status: 'held', reason: text.openRoundBlocksUpload };
    }
    if (result.fieldErrors.some(field => field.code === 'round_seq_changed')) {
      setChooseAgain(true);
      if (result.outcome === 'invalid') refresh();
      return { status: 'held', reason: text.roundChanged };
    }
    return { status: 'held', reason: text.openFailed };
  }

  const pendingBatchHint = expectedRoundSeq !== undefined
    ? text.roundAfterUpload(formatNumber(expectedRoundSeq, lang))
    : text.roundAfterUploadUnnumbered;
  return <>
    <WorkspaceUpload waitStatus={{ pendingBatchHint }} profile="log-archive" accept={WORKSPACE_LOG_EXTENSIONS} limit={ROUND_LOG_MAX_FILES} label={text.logDrop}
      reason={reason && tx(reason)} pending={false} onSelection={() => setDestination({ seq: availableSeq })} onBatchHandoff={save}
      onReset={() => { setRetry(null); setDestination(null); setChooseAgain(false); onHandoffActiveChange(false); }} />
    {reason === text.chooseRoundAgain && <Button type="button" size="toolbar" variant="outline" className="justify-self-start"
      onClick={() => { setDestination({ seq: availableSeq }); setChooseAgain(false); }}>
      {tx(availableSeq === undefined ? text.chooseNextRound : text.chooseRound(formatNumber(availableSeq, lang)))}
    </Button>}
  </>;
}
