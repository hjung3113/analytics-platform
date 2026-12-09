import { useEffect, useId, useMemo, useState } from 'react';
import type { ActionResult, ApiResponse, FieldError, Text } from '@ap/contracts';
import { useI18n, useMenuAction, useMenuFetch, useMenuQuery, usePlatform } from '@ap/kernel';
import { QueryView, OutcomeView } from '@ap/components';
import { Button, Callout, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, useImeEnterGuard, useValidatedSubmit } from '@ap/ui';
import type { ModelSpecData, SpecDraftData } from '../../endpoints';
import { modelSpecEndpoint, modelSpecRevisionsEndpoint, specDraftCreate, specDraftEndpoint, specDraftSave, specPublish, specReject, SPEC_SAVE_LIMITS } from '../../endpoints';
import { commonMessages, specMessages } from '../../messages';
import { specRows, specText } from './specModel';
import { compareSpecDraft, parseSpecDraftText, unavailableSpecSummary, type SpecSummary } from './specSummary';
import { SpecField, specFieldErrors, type FieldRoute } from './SpecControls';
/** Draft wire errors land on the control that owns them: row and TSV paths on the TSV editor, the rest by name. */
const DRAFT_ROUTE: FieldRoute = path => {
  const head = path[0] ?? '';
  if (['text', 'input', 'format', 'modules', 'events', 'relations'].includes(head)) return { control: 'text', path };
  if (head === 'sourceDocRef') return { control: ['docLabel', 'docVersion', 'link'].includes(path[1] ?? '') ? `sourceDocRef.${path[1]}` : 'sourceDocRef.docLabel', path: path.slice(1) };
  if (head === 'reason') return { control: 'reason', path: [] };
  return null;
};
type SourceFields = { docLabel: string; docVersion: string };
const KIND_LABEL = { module: specMessages.module, event: specMessages.eventKind, relation: specMessages.relation } as const;
const CHANGE_LABEL = { added: specMessages.added, changed: specMessages.changed, removed: specMessages.deletedFromDraft } as const;
function SummaryCounts({ summary }: { summary: SpecSummary }) {
  const { tx } = useI18n();
  if (summary.state === 'unavailable') return <p role="status" className="text-sm text-text-secondary">
    {summary.reason === 'publication' ? tx(specMessages.comparisonBaseUnavailable) : tx(specMessages.comparisonDraftUnavailable)}
  </p>;
  return <ul className="grid gap-1 text-sm" aria-label={tx(specMessages.changeCounts)}>
    {(['module', 'event', 'relation'] as const).map(kind => <li key={kind} className="flex flex-wrap gap-x-2">
      <span className="font-medium">{tx(KIND_LABEL[kind])}</span>
      {tx(CHANGE_LABEL.added)} {summary.counts[kind].added} · {tx(CHANGE_LABEL.changed)} {summary.counts[kind].changed} · {tx(CHANGE_LABEL.removed)} {summary.counts[kind].removed}
    </li>)}
  </ul>;
}
function SpecChangeSummary({ summary, revisionId, baseRevisionText }: { summary: SpecSummary; revisionId: string | null; baseRevisionText: string }) {
  const { tx } = useI18n();
  let stateText = tx(specMessages.comparisonUnavailable);
  switch (summary.state) {
    case 'first_publication': stateText = tx(specMessages.firstRelease); break;
    case 'verified_zero': stateText = tx(specMessages.noChangesComparisonVerified); break;
    case 'changes': stateText = tx(specMessages.changesFound); break;
    case 'unavailable': stateText = !revisionId ? tx(specMessages.comparisonNeedsDraft) : tx(specMessages.comparisonUnavailable); break;
  }
  return <section aria-labelledby="draft-summary-heading" className="min-w-0 rounded-md border border-border-subtle bg-surface-card p-3">
    <h3 id="draft-summary-heading" className="text-sm font-semibold">{tx(specMessages.changesBeforeRelease)}</h3>
    <p className="mt-1 text-sm">{stateText} · {tx(specMessages.baseRevision)}: {baseRevisionText}</p>
    {revisionId && <div className="mt-3"><SummaryCounts summary={summary} /></div>}
    {summary.state !== 'unavailable' && summary.rows.length > 0 && <ul className="mt-3 grid max-h-[min(65vh,42rem)] gap-2 overflow-auto border-t border-border-subtle pt-3">
      {summary.rows.map((row, index) => <li key={`${row.kind}:${row.change}:${row.label}:${index}`} className="min-w-0 rounded border border-border-subtle p-2 text-xs">
        <div className="flex flex-wrap gap-x-2"><span className="font-medium">{tx(KIND_LABEL[row.kind])}</span><span>{tx(CHANGE_LABEL[row.change])}</span><code className="break-all">{row.label}</code></div>
        {(row.before !== undefined || row.after !== undefined) && <pre className="mt-1 whitespace-pre-wrap break-all text-text-secondary">{row.before ?? '—'} → {row.after ?? '—'}</pre>}
      </li>)}
    </ul>}
  </section>;
}
export function DraftEditor({ modelId, modelLabel, revisionId, onClose, onDirtyChange }: { modelId: string; modelLabel: string; revisionId: string | null; onClose: () => void; onDirtyChange?: (dirty: boolean) => void }) {
  const { t, tx, lang } = useI18n(), id = useId();
  const { setPage } = usePlatform();
  const draft = useMenuQuery(specDraftEndpoint, { revisionId: revisionId ?? '' }, !!revisionId);
  const create = useMenuAction(specDraftCreate), save = useMenuAction(specDraftSave), publish = useMenuAction(specPublish), reject = useMenuAction(specReject);
  const latest = useMenuFetch(modelSpecEndpoint), history = useMenuFetch(modelSpecRevisionsEndpoint), openDraft = useMenuFetch(specDraftEndpoint);
  const publication = useMenuQuery(modelSpecEndpoint, { modelId }, true);
  // What recovery read, shown read-only until the user picks; nothing is written before that (#2073).
  const [recovery, setRecovery] = useState<{ kind: 'published'; revisionNo: number; text: string; rows: ReturnType<typeof specRows> } | { kind: 'draft'; revisionNo: number; text: string; draft: SpecDraftData } | null>(null);
  const [text, setText] = useState('kind\tmodule\tevent\n'), [savedText, setSavedText] = useState('kind\tmodule\tevent\n');
  // The loaded draft as structured rows: metadata-only saves never funnel stored tabs/newlines through unquoted TSV (fix C1).
  const [rows, setRows] = useState<ReturnType<typeof specRows> | null>(null), [textDirty, setTextDirty] = useState(false);
  const [source, setSource] = useState({ docLabel: '', docVersion: '', link: '' });
  const [savedSource, setSavedSource] = useState(source);
  const [version, setVersion] = useState(''), [loaded, setLoaded] = useState<string | null>(null);
  const [problem, setProblem] = useState<Text | 'invalid' | null>(null), [rejectedFields, setRejectedFields] = useState<readonly FieldError[]>([]);
  const [recheck, setRecheck] = useState<ApiResponse<unknown> | null>(null);
  const [conflict, setConflict] = useState(false), [recovering, setRecovering] = useState(false);
  const [confirm, setConfirm] = useState(false), [discard, setDiscard] = useState(false), [reason, setReason] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false), [fileFormat, setFileFormat] = useState<'paste' | 'tsv'>('paste');
  const data = draft.response?.outcome === 'ok' ? draft.response.data : null;
  const publicationData = publication.response?.outcome === 'ok' ? publication.response.data : undefined;
  const publicationSpec = publicationData && !('effective' in publicationData && publicationData.effective) ? publicationData as ModelSpecData : null;
  const parsedPreview = useMemo(() => {
    if (!revisionId || !data) return null;
    if (!textDirty) return { ok: true as const, rows: rows ?? specRows(data) };
    return parseSpecDraftText(text);
  }, [data, revisionId, rows, text, textDirty]);
  let summary: SpecSummary;
  if (!revisionId || !data || !parsedPreview) summary = unavailableSpecSummary('draft');
  else if (!parsedPreview.ok) summary = unavailableSpecSummary('draft');
  else if (publication.response?.outcome !== 'ok') summary = unavailableSpecSummary('publication');
  else if (publicationData === null) summary = compareSpecDraft(parsedPreview.rows, null);
  else if (!publicationSpec) summary = unavailableSpecSummary('publication');
  else summary = compareSpecDraft(parsedPreview.rows, publicationSpec);
  useEffect(() => {
    if (!data || loaded === data.revision.id || conflict || data.revision.id !== revisionId) return;
    const body = specText(data), ref = { docLabel: data.revision.sourceDocRef.docLabel, docVersion: data.revision.sourceDocRef.docVersion, link: data.revision.sourceDocRef.link ?? '' };
    setText(body); setSavedText(body); setRows(specRows(data)); setTextDirty(false); setSource(ref); setSavedSource(ref); setVersion(String(data.revision.version)); setLoaded(data.revision.id);
  }, [data, loaded, conflict, revisionId]);
  const dirty = text !== savedText || JSON.stringify(source) !== JSON.stringify(savedSource);
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  const pending = create.pending || save.pending || publish.pending || reject.pending || recovering;
  const editable = !pending && !conflict;
  const deciding = recovery !== null;
  const close = () => { if (dirty) setDiscard(true); else onClose(); };
  function failure(result: ActionResult<unknown>): boolean {
    if (result.outcome === 'ok' && result.data) { setProblem(null); setRejectedFields([]); return false; }
    if (result.outcome === 'conflict') { setConflict(true); setConfirm(false); setRejectOpen(false); }
    setRejectedFields(result.outcome === 'invalid' ? result.fieldErrors : []);
    setProblem(result.outcome === 'invalid' ? 'invalid'
      : result.outcome === 'forbidden' ? specMessages.releasePermissionDenied
      : result.outcome === 'conflict' ? specMessages.draftWriteConflict
      : specMessages.draftResultUnknown);
    return true;
  }
  const doc = () => ({ docLabel: source.docLabel, docVersion: source.docVersion, ...(source.link ? { link: source.link } : {}) });
  // #2574: 초안 작성 stays enabled; a blank source shows field errors on submit and focuses the first one.
  const ime = useImeEnterGuard(), sourceFormId = `${id}-source`;
  const sourceCheck = useValidatedSubmit<SourceFields>({
    validate: ({ docLabel, docVersion }) => ({
      ...(docLabel.trim() ? {} : { docLabel: 'required' }),
      ...(docVersion.trim() ? {} : { docVersion: 'required' }),
    }),
    onValid: () => { void createNew().catch(() => undefined); },
  });
  const submitSource = sourceCheck.handleSubmit({ docLabel: source.docLabel, docVersion: source.docVersion });
  async function createNew() {
    const result = await create.run({ modelId, sourceDocRef: doc() });
    if (!failure(result) && result.outcome === 'ok' && result.data) { setVersion(String(result.data.version)); setLoaded(null); setPage({ revision: result.data.revisionId }, { replace: true }); }
  }
  async function saveDraft() {
    if (!revisionId || !editable) return;
    // Structured snapshot when the text was not touched; the text path stays for pasted/loaded TSV.
    const body = !textDirty && rows && (rows.modules?.length || rows.events?.length || rows.relations?.length)
      ? { revisionId, mode: 'replace' as const, sourceDocRef: doc(), ...rows }
      : { revisionId, mode: 'replace' as const, sourceDocRef: doc(), text, format: fileFormat };
    if (!('text' in body) && new TextEncoder().encode(JSON.stringify(body)).length > SPEC_SAVE_LIMITS.bodyBytes) { setProblem(specMessages.draftTooLarge); return; }
    if ('text' in body && new TextEncoder().encode(body.text).length > SPEC_SAVE_LIMITS.bodyBytes) { setProblem(specMessages.draftTooLarge); return; }
    const result = await save.run(body, { expectedVersion: version });
    if (!failure(result) && result.outcome === 'ok' && result.data) { setLoaded(result.data.revisionId); setVersion(String(result.data.version)); setSavedText(text); setSavedSource(source); setTextDirty('text' in body);
      // The snapshot follows the content that was just saved: a text save leaves no structured copy of it, so the next save sends the saved text, never the draft that was loaded first.
      if ('text' in body) setRows(null);
      setPage({ revision: result.data.revisionId }, { replace: true }); }
  }
  async function recover() {
    setRecovering(true);
    try {
      publication.refetch();
      const [fresh, revisions] = await Promise.all([latest.fetch({ modelId }), history.fetch({ modelId, page: 0, pageSize: 200 })]);
      // A retry of this check would replay both reads. Prefer a terminal refusal over a retryable sibling.
      if (revisions.outcome === 'forbidden' || revisions.outcome === 'too_large') { setRecheck(revisions); return; }
      if (fresh.outcome !== 'ok') { setRecheck(fresh); return; }
      if (revisions.outcome !== 'ok') { setRecheck(revisions); return; }
      setRecheck(null);
      if (!revisions.data) { setProblem(specMessages.couldNotCheckTheLatestState); return; }
      const published = fresh.data && !('effective' in fresh.data && fresh.data.effective) ? fresh.data as ModelSpecData : null;
      const existing = revisions.data.rows.find(r => r.state === 'draft');
      if (existing) {
        const read = await openDraft.fetch({ revisionId: existing.id });
        if (read.outcome !== 'ok') { setRecheck(read); return; }
        if (!read.data) { setProblem(specMessages.couldNotReadTheOpenDraft); return; }
        setProblem(null); setRecovery({ kind: 'draft', revisionNo: read.data.revision.revisionNo, text: specText(read.data), draft: read.data });
        return;
      }
      if (!published) { setProblem(specMessages.recoveryReleaseMissing); return; }
      setProblem(null); setRecovery({ kind: 'published', revisionNo: published.revision.revisionNo, text: specText(published), rows: specRows(published) });
    } finally { setRecovering(false); }
  }
  /** The user's pick after recovery: `replace` takes the shown content into the editor, `keep` leaves the typed text; either way the shown content becomes the saved state. */
  async function choose(pick: 'replace' | 'keep') {
    if (!recovery) return;
    setRecovering(true);
    try {
      if (recovery.kind === 'draft') {
        const d = recovery.draft, ref = { docLabel: d.revision.sourceDocRef.docLabel, docVersion: d.revision.sourceDocRef.docVersion, link: d.revision.sourceDocRef.link ?? '' };
        setLoaded(d.revision.id); setVersion(String(d.revision.version)); setSavedText(recovery.text); setSavedSource(ref);
        if (pick === 'replace') { setText(recovery.text); setSource(ref); setRows(specRows(d)); setTextDirty(false); } else if (textDirty) setRows(null);
        setConflict(false); setRecovery(null); setPage({ revision: d.revision.id }, { replace: true });
        return;
      }
      const result = await create.run({ modelId, sourceDocRef: doc() });
      // A lost create race (someone opened a draft after the read): drop the stale snapshot so the next read shows the open draft; the typed text and the conflict gate stay.
      if (failure(result)) { setRecovery(null); return; }
      if (result.outcome === 'ok' && result.data) {
        // The new draft is empty on the server: its saved state stays empty, so either pick must be saved before 발행 (never publish an empty draft).
        setLoaded(result.data.revisionId); setVersion(String(result.data.version)); setSavedText('');
        // The chosen content keeps its structured snapshot (stored tabs/newlines never pass through the unquoted preview) until the text is edited.
        if (pick === 'replace') { setText(recovery.text); setRows(recovery.rows); setTextDirty(false); } else if (textDirty) setRows(null);
        setConflict(false); setRecovery(null); setPage({ revision: result.data.revisionId }, { replace: true });
      }
    } finally { setRecovering(false); }
  }
  const { fields: fieldErrors, rest } = specFieldErrors(rejectedFields, DRAFT_ROUTE, lang);
  const problemText = problem === 'invalid'
    ? [tx(Object.keys(fieldErrors).length ? specMessages.checkTheHighlightedFields : specMessages.checkYourInput), ...rest].join('\n')
    : problem && tx(problem);
  const textError = fieldErrors['text'] ?? fieldErrors['input'] ?? fieldErrors['format'];
  const editorFields = <div className="grid min-w-0 content-start gap-4" aria-busy={pending || undefined}>
    {problemText && <Callout tone="red" title={tx(specMessages.actionDidNotComplete)}><p role="alert" className="whitespace-pre-wrap text-sm">{problemText}</p></Callout>}
    {conflict && !deciding && !recheck && <Button variant="secondary" disabled={pending} aria-busy={recovering || undefined} onClick={() => { void recover().catch(() => setRecovering(false)); }}>{recovering ? tx(specMessages.checking) : tx(specMessages.checkTheLatestRelease)}</Button>}
    {recheck && <OutcomeView compact response={recheck} onRetry={() => { if (!pending) void recover().catch(() => setRecovering(false)); }}>{() => null}</OutcomeView>}
    {recovery && <div role="group" aria-label={recovery.kind === 'published' ? tx(specMessages.currentRelease(recovery.revisionNo)) : tx(specMessages.openDraftByAnotherUser(recovery.revisionNo))} className="grid gap-2 rounded-md border p-3">
      <p className="text-sm font-medium">{recovery.kind === 'published' ? tx(specMessages.currentRelease(recovery.revisionNo)) : tx(specMessages.openDraftByAnotherUser(recovery.revisionNo))}</p>
      <pre className="max-h-60 overflow-auto whitespace-pre text-xs">{recovery.text}</pre>
      <p className="text-sm">{tx(specMessages.chooseRecoveryInput)}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={pending} onClick={() => { void choose('replace').catch(() => setRecovering(false)); }}>{recovery.kind === 'published' ? tx(specMessages.replaceWithTheReleasedVersion) : tx(specMessages.replaceWithThatDraft)}</Button>
        <Button variant="secondary" disabled={pending} onClick={() => { void choose('keep').catch(() => setRecovering(false)); }}>{tx(specMessages.keepMyInput)}</Button>
      </div>
    </div>}
    {/* Only a new draft submits this form (the footer's 초안 작성 names it); an open draft saves through 저장. */}
    <form id={sourceFormId} noValidate className="grid min-w-0 gap-4" onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onSubmit={event => { if (revisionId || pending) { event.preventDefault(); return; } submitSource(event); }}>
    <SpecField id={`${id}-label`} label={tx(specMessages.sourceDocument)} value={source.docLabel} onChange={docLabel => { setSource({ ...source, docLabel }); sourceCheck.clearError('docLabel'); }} disabled={!editable} error={sourceCheck.errors.docLabel ? tx(specMessages.sourceDocumentRequired) : fieldErrors['sourceDocRef.docLabel']} required requiredText={t('requiredMark')} />
    <SpecField id={`${id}-version`} label={tx(specMessages.documentVersion)} value={source.docVersion} onChange={docVersion => { setSource({ ...source, docVersion }); sourceCheck.clearError('docVersion'); }} disabled={!editable} error={sourceCheck.errors.docVersion ? tx(specMessages.documentVersionRequired) : fieldErrors['sourceDocRef.docVersion']} required requiredText={t('requiredMark')} />
    <SpecField id={`${id}-link`} label={tx(specMessages.sourceLinkOptional)} value={source.link} onChange={link => setSource({ ...source, link })} disabled={!editable} error={fieldErrors['sourceDocRef.link']} />
    </form>
    {revisionId && <>
      <SpecField id={`${id}-text`} label={tx(specMessages.specificationTsv)} value={text} onChange={value => { setText(value); setTextDirty(true); setFileFormat('paste'); }} multiline disabled={!editable} error={textError}
        hint={tx(specMessages.tsvHint)} />
      <label className="grid gap-1 text-sm">{tx(specMessages.readATsvTxtFile)}<Input type="file" accept=".txt,text/plain" disabled={!editable} onChange={event => {
        const file = event.target.files?.[0]; if (!file) return;
        if (file.size > SPEC_SAVE_LIMITS.bodyBytes) { setProblem(specMessages.tsvFileTooLarge); return; }
        void file.text().then(value => { setText(value); setTextDirty(true); setFileFormat('tsv'); }).catch(() => setProblem(commonMessages.fileReadFailed));
      }} /></label>
    </>}
  </div>;
  const baseRevision = publicationSpec?.revision.revisionNo ?? null;
  let baseRevisionText: string;
  if (baseRevision !== null) baseRevisionText = `r${baseRevision}`;
  else if (publication.response?.outcome === 'ok' && publicationData === null) baseRevisionText = tx(specMessages.none);
  else if (publication.response === null || publication.response === undefined) baseRevisionText = tx(specMessages.loading);
  else baseRevisionText = tx(specMessages.unavailable);
  const form = <div className="grid min-w-0 gap-4 xl:grid-cols-2">
    <div className="grid min-w-0 content-start gap-4">{editorFields}</div>
    <SpecChangeSummary summary={summary} revisionId={revisionId} baseRevisionText={baseRevisionText} />
  </div>;
  const loadedForm = !revisionId ? form : <QueryView widgetName={tx(specMessages.specDraft)} query={draft}>{value => value ? form : <div role="alert" className="grid gap-3"><p>{tx(specMessages.draftAlreadyClosed)}</p>{form}</div>}</QueryView>;
  return <>
    <section aria-labelledby={`${id}-heading`} className="grid min-w-0 gap-4">
      <header className="grid gap-1 border-b border-border-subtle pb-3">
        <h2 id={`${id}-heading`} className="text-lg font-semibold">{tx(specMessages.editSpecDraft)}</h2>
        <p className="text-sm text-text-secondary">{tx(commonMessages.model)}: {modelLabel} · {tx(specMessages.baseRevision)}: {baseRevisionText}</p>
      </header>
      {loadedForm}
      <div className="sticky bottom-0 z-10 flex flex-wrap justify-end gap-2 border-t border-border-subtle bg-surface-card p-3 elevation-flat">
      <Button variant="secondary" disabled={pending} onClick={close}>{t('cancel')}</Button>
      {revisionId ? <><Button variant="secondary" disabled={!editable || !version} onClick={() => setRejectOpen(true)}>{tx(specMessages.rejectDraftAction)}</Button><Button aria-busy={save.pending || undefined} disabled={!editable || !version} onClick={() => { void saveDraft().catch(() => undefined); }}>{save.pending ? tx(commonMessages.saving) : tx(commonMessages.save)}</Button><Button disabled={!editable || !version || dirty} onClick={() => setConfirm(true)}>{tx(specMessages.publish)}</Button></>
        : <Button type="submit" form={sourceFormId} disabled={pending} aria-busy={create.pending || undefined}>{create.pending ? tx(specMessages.creating) : tx(specMessages.createDraft)}</Button>}
      </div>
    </section>
    <Dialog open={confirm} onOpenChange={setConfirm}><DialogContent closeLabel={t('close')}><DialogHeader><DialogTitle>{tx(specMessages.publishConfirmTitle)}</DialogTitle><DialogDescription>{tx(specMessages.releaseSealExplanation)}</DialogDescription></DialogHeader>
      <div className="grid gap-2 break-words text-sm"><p>{tx(commonMessages.model)}: {modelLabel}</p><p>{tx(specMessages.draftRevision)}: {data ? `r${data.revision.revisionNo}` : revisionId}</p><p>{tx(specMessages.sourceDocument)}: {source.docLabel} · {source.docVersion}</p>
        <p>{tx(specMessages.baseRevision)}: {baseRevisionText}</p><SummaryCounts summary={summary} />
      </div>
      <p className="text-sm">{tx(specMessages.releaseRevalidationExplanation)}</p>
      <DialogFooter><Button variant="secondary" onClick={() => setConfirm(false)}>{t('cancel')}</Button><Button aria-busy={publish.pending || undefined} disabled={pending} onClick={() => { if (revisionId) void publish.run({ revisionId }, { expectedVersion: version }).then(r => { if (!failure(r)) onClose(); }).catch(() => undefined); }}>{publish.pending ? tx(specMessages.publishing) : tx(specMessages.confirmPublish)}</Button></DialogFooter>
    </DialogContent></Dialog>
    <Dialog open={discard} onOpenChange={setDiscard}><DialogContent closeLabel={t('close')}><DialogHeader><DialogTitle>{tx(specMessages.discardUnsavedInput)}</DialogTitle><DialogDescription>{tx(specMessages.yourInputHasNotBeenSaved)}</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" onClick={() => setDiscard(false)}>{tx(specMessages.keepEditing)}</Button><Button onClick={onClose}>{tx(specMessages.discardAndClose)}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={rejectOpen} onOpenChange={setRejectOpen}><DialogContent closeLabel={t('close')}><DialogHeader><DialogTitle>{tx(specMessages.rejectDraft)}</DialogTitle><DialogDescription>{tx(specMessages.aRejectedDraftCannotBeEdited)}</DialogDescription></DialogHeader><SpecField id={`${id}-reason`} label={tx(specMessages.draftRejectionReason)} value={reason} onChange={setReason} multiline error={fieldErrors['reason']} /><DialogFooter><Button variant="secondary" onClick={() => setRejectOpen(false)}>{t('cancel')}</Button><Button aria-busy={reject.pending || undefined} disabled={pending || !reason.trim() || [...reason].length > 500} onClick={() => { if (revisionId) void reject.run({ revisionId, reason }, { expectedVersion: version }).then(r => { if (!failure(r)) onClose(); }).catch(() => undefined); }}>{reject.pending ? tx(specMessages.rejecting) : tx(specMessages.confirmRejection)}</Button></DialogFooter></DialogContent></Dialog>
  </>;
}
