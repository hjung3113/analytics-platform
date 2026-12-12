import { useActionOutcome } from '@ap/components';
import { compareNaturalText, formatNumber, ROUND_LOG_MAX_FILES, validRoundLogPreviewParams, type ActionResult, type RoundLogEntryPreview, type RoundWorkspace, type UploadedFile } from '@ap/contracts';
import { EvidenceExcerptDrawer, EvidenceExcerptText, isClosedProjectStage, ReadView, STATE_TEXT, WriteError, type Presentation } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { useI18n, useMenuAction, useMenuFetch, usePlatform } from '@ap/kernel';
import { Button, ShortHash, StatusBadge } from '@ap/ui';
import { Fragment, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { actionNamed, roundLogInspectEndpoint, ROUND_MANAGE } from '../endpoints';
import { lifecycleApi } from './lifecycleApi';
import { WorkspaceUpload } from './WorkspaceUpload';
import { fileRefusalText, workspaceFilesText as text } from './workspace-files.messages';

type Round = RoundWorkspace['rounds'][number];
type FileRow = Round['roundLogFiles']['rows'][number];
export const WORKSPACE_LOG_EXTENSIONS = ['.gz', '.zip'] as const;
const EVIDENCE_LINES = 5;
const fileTone = { pending: 'neutral', pass: 'success', fail: 'danger', unconfirmed: 'warning' } as const;

export function WorkspaceLogTable({ ui, round }: { ui: Presentation; round: Round }) {
  const { lang, tx } = useI18n();
  const [reference, setReference] = useState<string | null>(null);
  const opener = useRef<HTMLElement>(null);
  const rows = round.roundLogFiles.rows.filter(row => !row.deleted)
    .sort((left, right) => compareNaturalText(left.entryName, right.entryName))
    .map(row => ({ ...row, id: row.fileRef }));
  const selected = rows.find(row => row.fileRef === reference);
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

export function WorkspaceLogUpload({ projectId, project }: { projectId: string; project: RoundWorkspace['project'] | null }) {
  const { lang, tx } = useI18n();
  const { can } = usePlatform();
  const open = useMenuAction(actionNamed('roundOpen'));
  const inspect = useMenuFetch(roundLogInspectEndpoint);
  const outcome = useActionOutcome();
  const [state, setState] = useState<'idle' | 'checking' | 'failed'>('idle');
  const [refused, setRefused] = useState<{ name: string; code?: string | undefined }[]>([]);
  const [failure, setFailure] = useState<ActionResult<Record<string, unknown>> | null>(null);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  let reason: string | undefined;
  if (!can(ROUND_MANAGE)) reason = tx(text.noPermission);
  else if (project && isClosedProjectStage(project.stage)) reason = tx(text.projectClosed);
  else if (project?.openRound) reason = tx(text.nextRound);
  else if (!inspect.ready) reason = tx(text.batchBusy);

  function report(result: ActionResult<Record<string, unknown>>) {
    const success = result.outcome === 'ok';
    outcome.report(success ? { ok: true, value: result.data } : { ok: false, reason: 'unavailable' }, {
      success: tx(text.opened), onError: () => { setFailure(result); setState('failed'); },
    });
    if (success) setState('idle');
  }
  async function save(files: UploadedFile[]) {
    const controller = new AbortController();
    request.current = controller;
    const attachmentIds = files.map(file => file.id);
    setState('checking');
    try {
      const response = await inspect.fetch({ attachmentIds }, controller.signal);
      if (controller.signal.aborted) return;
      const rows = response.data?.rows;
      if (response.outcome !== 'ok' || rows?.length !== files.length || rows.some((row, i) => row.attachmentId !== attachmentIds[i])) {
        setState('failed');
        return;
      }
      const names = new Map(files.map(file => [file.id, file.name]));
      const rejected = rows.flatMap(row => row.ok ? [] : [{ name: names.get(row.attachmentId) ?? row.attachmentId, code: row.error.code }]);
      if (rejected.length) { setRefused(rejected); setState('failed'); return; }
      const result = await open.run({ projectId, logUploads: { attachmentIds } });
      if (!controller.signal.aborted) report(result);
    } catch {
      if (!controller.signal.aborted) setState('failed');
    }
  }

  const pendingBatchHint = project?.nextRoundSeq != null
    ? text.roundAfterUpload(formatNumber(project.nextRoundSeq, lang))
    : text.roundAfterUploadUnnumbered;
  return <WorkspaceUpload waitStatus={{ pendingBatchHint }} profile="log-archive" accept={WORKSPACE_LOG_EXTENSIONS} limit={ROUND_LOG_MAX_FILES} label={text.logDrop}
    reason={reason} pending={state === 'checking' || open.pending}
    onReady={files => { void save(files); }} onReset={() => { setRefused([]); setFailure(null); setState('idle'); }}
    notice={state === 'failed' && <>
      {refused.length > 0 ? <ul className="grid gap-1">{refused.map((row, i) => <li key={i} role="alert" className="text-xs text-text-danger-label">
        {row.name} · {tx(fileRefusalText('logs', row.code))}
      </li>)}</ul> : failure ? <WriteError result={failure} onRetry={() => { void failure.retry?.().then(report).catch(() => setState('failed')); }} /> : <p role="alert" className="text-xs text-text-danger-label">{tx(text.batchFailed)}</p>}
    </>} />;
}
