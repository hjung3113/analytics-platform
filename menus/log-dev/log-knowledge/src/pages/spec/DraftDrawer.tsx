import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { isAnswered, isLostRead, shortId, type ActionResult, type ApiResponse, type FieldError, type Text } from '@ap/contracts';
import { useI18n, useMenuAction, useMenuFetch, useMenuQuery, usePlatform } from '@ap/kernel';
import { OutcomeView, QueryView } from '@ap/components';
import { Button, Callout, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, isFocusUnclaimed, useImeEnterGuard, useValidatedSubmit } from '@ap/ui';
import type { ModelSpecData, SpecDraftData } from '../../endpoints';
import { modelSpecEndpoint, modelSpecRevisionsEndpoint, specDraftCreate, specDraftEndpoint, specDraftSave, specPublish, specReject, SPEC_SAVE_LIMITS } from '../../endpoints';
import { commonMessages, specMessages } from '../../messages';
import { specRows, specText } from './specModel';
import { compareSpecDraft, parseSpecDraftText, unavailableSpecSummary, type SpecSummary } from './specSummary';
import { SpecField, specFieldErrors, type FieldRoute } from './SpecControls';
import { failedRead } from '../lostRead';
import { useFocusKeeper } from '../useFocusKeeper';
import { heldAnswer, isNextAnswer, isRunning, isSameAnswer, useStopEnded, type HeldAnswer } from './nextAnswer';
/** Draft wire errors land on the control that owns them: row and TSV paths on the TSV editor, the rest by name. */
const DRAFT_ROUTE: FieldRoute = path => {
  const head = path[0] ?? '';
  if (['text', 'input', 'format', 'modules', 'events', 'relations'].includes(head)) return { control: 'text', path };
  if (head === 'sourceDocRef') return { control: ['docLabel', 'docVersion', 'link'].includes(path[1] ?? '') ? `sourceDocRef.${path[1]}` : 'sourceDocRef.docLabel', path: path.slice(1) };
  if (head === 'reason') return { control: 'reason', path: [] };
  return null;
};
type SourceFields = { docLabel: string; docVersion: string };
type Source = SourceFields & { link: string };
type DraftField = keyof Source | 'text';
/** A chosen file on its way into the editor of `revisionId`. `text`: absent while it is read, `null` when it could not be. */
type FileRead = { revisionId: string | null; text?: string | null };
/** What the detached reads of a check ended with: a failed answer, or the open draft (`null` = closed in between, absent = none is open). */
type Found = { failed?: ApiResponse<unknown>; draft?: SpecDraftData | null };
/**
 * A running check of what is current, for the editor of `revisionId`. It first waits for the reads already running, so every answer it uses was
 * asked for after the press; `held` is the release answer from when it asked. The first failed or withdrawing answer after that ends it,
 * and its detached reads stop with it.
 */
type Check = { revisionId: string | null; stop: AbortController; held?: HeldAnswer; found?: Found };
/** What a check found for the user to pick from. A release is not copied here: its content is always that of the answer the comparison shows. */
type Recovery = { revisionId: string | null } & ({ kind: 'published' } | { kind: 'draft'; draft: SpecDraftData });
const NO_SOURCE: Source = { docLabel: '', docVersion: '', link: '' };
const sourceOf = (ref: ModelSpecData['revision']['sourceDocRef']): Source => ({ docLabel: ref.docLabel, docVersion: ref.docVersion, link: ref.link ?? '' });
const KIND_LABEL = { module: specMessages.module, event: specMessages.eventKind, relation: specMessages.relation } as const;
const CHANGE_LABEL = { added: specMessages.added, changed: specMessages.changed, removed: specMessages.deletedFromDraft } as const;
/** `failure` = the state of the release read the comparison lacks. */
function SummaryCounts({ summary, failure }: { summary: SpecSummary; failure?: ReactNode }) {
  const { tx } = useI18n();
  if (summary.state === 'unavailable' && summary.reason === 'publication' && failure) return failure;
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
function SpecChangeSummary({ summary, failure, revisionId, baseRevisionText }: { summary: SpecSummary; failure?: ReactNode; revisionId: string | null; baseRevisionText: string }) {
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
    {revisionId && <div className="mt-3"><SummaryCounts summary={summary} failure={failure} /></div>}
    {summary.state !== 'unavailable' && summary.rows.length > 0 && <ul className="mt-3 grid max-h-[min(65vh,42rem)] gap-2 overflow-auto border-t border-border-subtle pt-3">
      {summary.rows.map((row, index) => <li key={`${row.kind}:${row.change}:${row.label}:${index}`} className="min-w-0 rounded border border-border-subtle p-2 text-xs">
        <div className="flex flex-wrap gap-x-2"><span className="font-medium">{tx(KIND_LABEL[row.kind])}</span><span>{tx(CHANGE_LABEL[row.change])}</span><code className="break-all">{row.label}</code></div>
        {(row.before !== undefined || row.after !== undefined) && <pre className="mt-1 whitespace-pre-wrap break-all text-text-secondary">{row.before ?? '—'} → {row.after ?? '—'}</pre>}
      </li>)}
    </ul>}
  </section>;
}
export function DraftEditor({ modelId, modelLabel, revisionId, onClose, onDirtyChange, ownsFocusRef }: { modelId: string; modelLabel: string; revisionId: string | null; onClose: () => void; onDirtyChange?: (dirty: boolean) => void; ownsFocusRef?: RefObject<() => boolean> }) {
  const { t, tx, lang } = useI18n(), id = useId();
  const { setPage } = usePlatform();
  const sectionRef = useRef<HTMLElement>(null), confirmRef = useRef<HTMLDivElement>(null), discardRef = useRef<HTMLDivElement>(null), rejectRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ownsFocusRef) return;
    ownsFocusRef.current = () => {
      const active = document.activeElement;
      return isFocusUnclaimed() || [sectionRef, confirmRef, discardRef, rejectRef].some(ref => active !== null && ref.current?.contains(active));
    };
    return () => { ownsFocusRef.current = () => isFocusUnclaimed(); };
  }, [ownsFocusRef]);
  const draft = useMenuQuery(specDraftEndpoint, { revisionId: revisionId ?? '' }, !!revisionId);
  const create = useMenuAction(specDraftCreate), save = useMenuAction(specDraftSave), publish = useMenuAction(specPublish), reject = useMenuAction(specReject);
  const history = useMenuFetch(modelSpecRevisionsEndpoint), openDraft = useMenuFetch(specDraftEndpoint);
  const publication = useMenuQuery(modelSpecEndpoint, { modelId }, true);
  // What recovery read, shown read-only until the user picks; nothing is written before that (#2073).
  const [check, setCheck] = useState<Check | null>(null), [recovery, setRecovery] = useState<Recovery | null>(null);
  const [text, setText] = useState('kind\tmodule\tevent\n'), [savedText, setSavedText] = useState('kind\tmodule\tevent\n');
  // The loaded draft as structured rows: metadata-only saves never funnel stored tabs/newlines through unquoted TSV (fix C1).
  const [rows, setRows] = useState<ReturnType<typeof specRows> | null>(null), [textDirty, setTextDirty] = useState(false);
  const [source, setSource] = useState(NO_SOURCE), [typed, setTyped] = useState<readonly (keyof Source)[]>([]);
  const [savedSource, setSavedSource] = useState(source);
  // What the person changed, with the value they gave it, since the editor last matched a saved draft or a picked answer: the only input a later
  // answer does not replace.
  const [edited, setEdited] = useState<Partial<Record<DraftField, string>>>({});
  const [fileRead, setFileRead] = useState<FileRead | null>(null);
  // The editor holds release content no draft has saved yet: it goes when the release can no longer be read.
  const [fromRelease, setFromRelease] = useState(false);
  const [version, setVersion] = useState(''), [loaded, setLoaded] = useState<string | null>(null);
  const [problem, setProblem] = useState<Text | 'invalid' | null>(null), [rejectedFields, setRejectedFields] = useState<readonly FieldError[]>([]);
  const [conflict, setConflict] = useState(false), [choosing, setChoosing] = useState(false);
  const [confirm, setConfirm] = useState(false), [discard, setDiscard] = useState(false), [reason, setReason] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false), [fileFormat, setFileFormat] = useState<'paste' | 'tsv'>('paste');
  // The failed answer of the last re-check, shown where the check was asked for (#3930).
  const [recheckFailure, setRecheckFailure] = useState<ApiResponse<unknown> | null>(null);
  // Fields that held what a refused read had answered: emptied and not shown until the user picks from an answer they can read. `null` = nothing is withheld.
  const [withheld, setWithheld] = useState<readonly DraftField[] | null>(null);
  // The refused draft answer already acted on, so the same one never withdraws what the user picked after it.
  const [refusedDraft, setRefusedDraft] = useState<HeldAnswer | null>(null);
  // Whether the editor holds anything of the draft or the user: before that a failed read has nothing to withdraw or keep.
  const holdsInput = loaded !== null || textDirty || typed.length > 0;
  const draftRefused = holdsInput && isLostRead(draft.response) && !(refusedDraft && isSameAnswer(refusedDraft, draft));
  const isShown = (field: DraftField) => !withheld?.includes(field);
  const data = draft.response?.outcome === 'ok' && !withheld ? draft.response.data : null;
  const releaseData = publication.response?.outcome === 'ok' ? publication.response.data : undefined;
  const release = releaseData && !('effective' in releaseData && releaseData.effective) ? releaseData as ModelSpecData : null;
  const publicationData = withheld ? undefined : releaseData, publicationSpec = withheld ? null : release;
  const releaseAnswer = check?.held && isNextAnswer(check.held, publication) ? publication.response : null;
  const failedAnswer = failedRead([releaseAnswer, check?.found?.failed].flatMap(response => response ? [response] : []));
  // One event per pass, a withdrawal before anything a check found: `check` is the value of this pass, so it must not settle in the one that ends it.
  // A check, and what it offered, belong to the revision and the open gate they were asked in.
  if (check && (check.revisionId !== revisionId || publication.status === 'idle')) setCheck(null);
  else if (recovery && (recovery.revisionId !== revisionId || publication.status === 'idle')) dropRecovery();
  else if (draftRefused) { setRefusedDraft(heldAnswer(draft)); withhold(); }
  else if (failedAnswer) failCheck(failedAnswer);
  // The recovery choice and the comparison stand on one release answer: a refusal takes the choice and what was copied from the release.
  else if ((recovery || fromRelease) && isLostRead(publication.response)) { withhold(); if (conflict) setProblem(specMessages.draftWriteConflict); }
  else if (check?.found && releaseAnswer) settleCheck(check.found);
  useStopEnded(check?.stop);
  // The effect runs after each commit, but a check that has asked is no longer due.
  const askDue = check !== null && !check.held && !isRunning(publication) && !(revisionId && isRunning(draft));
  useEffect(() => { if (askDue) ask(); });
  // The choice still offered when the write of a pick settles.
  const recoveryNow = useRef(recovery);
  useLayoutEffect(() => { recoveryNow.current = recovery; });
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
    const body = specText(data), ref = sourceOf(data.revision.sourceDocRef);
    // A draft created here answers with the source the user typed for it; it stays theirs.
    if (loaded !== null) setTyped([]);
    setEdited({}); setFromRelease(false);
    setText(body); setSavedText(body); setRows(specRows(data)); setTextDirty(false); setSource(ref); setSavedSource(ref); setVersion(String(data.revision.version)); setLoaded(data.revision.id);
  }, [data, loaded, conflict, revisionId]);
  const draftDirty = text !== savedText || JSON.stringify(source) !== JSON.stringify(savedSource);
  const dirty = draftDirty || reason.trim().length > 0;
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);
  const recovering = check !== null;
  const writing = create.pending || save.pending || publish.pending || reject.pending || choosing;
  // A file still being read will replace the text: nothing is sent or picked until it is in, so it can never land inside a write.
  // Nor while the release under an offered choice is read again: the choice changes, or goes, with that answer.
  const busy = writing || recovering || fileRead !== null, pending = busy || (recovery !== null && publication.status !== 'done');
  // The editor holds another draft, or none, until this one is read into it: nothing of it may be sent under this id.
  const unread = !!revisionId && loaded !== revisionId;
  const editable = !pending && !conflict && !withheld && !unread;
  const draftFailure = draft.response && !isAnswered(draft.response.outcome) ? draft.response : null;
  const choice = offeredChoice();
  /** The content to pick, while the release read is answered: a failed one leaves nothing to pick until it answers again. */
  function offeredChoice() {
    if (!recovery || !publication.response || !isAnswered(publication.response.outcome)) return null;
    const content = recovery.kind === 'draft' ? recovery.draft : release;
    if (!content) return null;
    const name = tx(recovery.kind === 'published' ? specMessages.currentRelease(content.revision.revisionNo) : specMessages.openDraftByAnotherUser(content.revision.revisionNo));
    return { name, text: specText(content), rows: specRows(content), source: sourceOf(content.revision.sourceDocRef) };
  }
  /** Takes the offered choice away; a conflict it was meant to settle is announced again. */
  function dropRecovery() { setRecovery(null); if (conflict) setProblem(specMessages.draftWriteConflict); }
  /** A read was refused: drop every value it had answered. What the user typed or pasted stays; the rest is not shown and cannot be sent. */
  function withhold() {
    // What a check has already asked for is withdrawn with it; one that still waits asks after this.
    if (check?.held) setCheck(null);
    setRecovery(null); setFromRelease(false); setConfirm(false); setRejectOpen(false); setRows(null); setSavedText(''); setSavedSource(NO_SOURCE);
    if (withheld) return;
    const fields: DraftField[] = loaded === null ? [] : (['docLabel', 'docVersion', 'link'] as const).filter(field => !typed.includes(field));
    if (revisionId && !textDirty) { fields.push('text'); setText(''); }
    setSource(current => ({ ...current, ...Object.fromEntries(fields.filter(field => field !== 'text').map(field => [field, ''])) }));
    setWithheld(fields);
  }
  const markEdited = (field: DraftField, value: string) => setEdited(held => ({ ...held, [field]: value }));
  const typeSource = (field: keyof Source, value: string) => { setSource({ ...source, [field]: value }); markEdited(field, value); if (!typed.includes(field)) setTyped([...typed, field]); };
  const typeText = (value: string, format: 'paste' | 'tsv') => { setText(value); setTextDirty(true); markEdited('text', value); setFileFormat(format); };
  if (fileRead && (fileRead.revisionId !== revisionId || fileRead.text !== undefined)) {
    setFileRead(null);
    // The file of an editor that moved to another revision is dropped.
    if (fileRead.revisionId === revisionId) {
      if (typeof fileRead.text === 'string') {
        typeText(fileRead.text, 'tsv');
        // A refusal may have emptied the text while the file was read; the file is the person's own.
        if (withheld?.includes('text')) setWithheld(withheld.filter(field => field !== 'text'));
      } else setProblem(commonMessages.fileReadFailed);
    }
  }
  function readFile(file: File) {
    const read: FileRead = { revisionId };
    const settle = (value: string | null) => setFileRead(current => current === read ? { ...read, text: value } : current);
    setFileRead(read);
    void file.text().then(settle, () => settle(null));
  }
  const { text: _editedText, ...editedValues } = edited;
  const editedSource = Object.keys(editedValues) as (keyof Source)[];
  /** The answer the person can read, with the fields they edited kept over it. */
  const sourceWith = (read: Source): Source => ({ ...read, ...Object.fromEntries(editedSource.map(field => [field, source[field]])) });
  /** Cancel ends a running check first, with the input kept; the editor closes on the next press. */
  const close = () => { if (check) setCheck(null); else if (dirty) setDiscard(true); else onClose(); };
  function failure(result: ActionResult<unknown>): boolean {
    if (result.outcome === 'ok' && result.data) { setProblem(null); setRejectedFields([]); return false; }
    if (result.outcome === 'conflict') { setConflict(true); setConfirm(false); setRejectOpen(false); }
    if (result.outcome === 'not_found') { setConflict(false); setConfirm(false); setRejectOpen(false); setReason(''); }
    setRejectedFields(result.outcome === 'invalid' ? result.fieldErrors : []);
    switch (result.outcome) {
      case 'invalid': setProblem('invalid'); break;
      case 'forbidden': setProblem(specMessages.releasePermissionDenied); break;
      case 'conflict': setProblem(specMessages.draftWriteConflict); break;
      case 'not_found': setProblem(specMessages.notFound); break;
      case 'ok':
      case 'error':
      case 'unknown':
        setProblem(specMessages.draftResultUnknown); break;
    }
    return true;
  }
  const doc = (from: Source = source) => ({ docLabel: from.docLabel, docVersion: from.docVersion, ...(from.link ? { link: from.link } : {}) });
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
    if (!failure(result) && result.outcome === 'ok' && result.data) { setLoaded(result.data.revisionId); setVersion(String(result.data.version)); setSavedText(text); setSavedSource(source); setFromRelease(false);
      // Only what this save sent is no longer an edit.
      const sent: Record<DraftField, string> = { ...source, text };
      setEdited(held => Object.fromEntries(Object.entries(held).filter(([field, value]) => value !== sent[field as DraftField])));
      // The snapshot follows the content that was just saved: a text save leaves no structured copy of it, so the next save sends the saved text, never the draft that was loaded first.
      if ('text' in body) { setRows(null); setTextDirty(true); }
      setPage({ revision: result.data.revisionId }, { replace: true }); }
  }
  /** Starts a check; it asks once no read it uses is running. */
  function recover() {
    if (recovery) dropRecovery();
    setRecheckFailure(null); setCheck({ revisionId, stop: new AbortController() });
  }
  /** Reads what is current: the release through the comparison's own read, so both always show one answer. An answer that comes after the check ended is dropped. */
  function ask() {
    if (!check) return;
    const asked: Check = { ...check, held: heldAnswer(publication) };
    const finish = (next: Check | null) => setCheck(current => current === asked ? next : current);
    setCheck(asked);
    publication.refetch();
    void findOpenDraft(asked.stop.signal).then(found => finish({ ...asked, found }), () => finish(null));
  }
  async function findOpenDraft(signal: AbortSignal): Promise<Found> {
    const revisions = await history.fetch({ modelId, page: 0, pageSize: 200 }, signal);
    if (!isAnswered(revisions.outcome)) return { failed: revisions };
    const existing = revisions.data?.rows.find(r => r.state === 'draft');
    if (!existing) return {};
    const read = await openDraft.fetch({ revisionId: existing.id }, signal);
    return isAnswered(read.outcome) ? { draft: read.data } : { failed: read };
  }
  function failCheck(failed: ApiResponse<unknown>) {
    // The conflict stays announced beside the failed answer; only its own text could have been replaced by an earlier check.
    setCheck(null); setProblem(conflict ? specMessages.draftWriteConflict : null); setRecheckFailure(failed);
    if (isLostRead(failed)) withhold();
  }
  function settleCheck(found: Found) {
    setCheck(null);
    // Released or rejected between the two reads: checking again shows what is current now.
    if (found.draft === null) { setProblem(specMessages.draftAlreadyClosed); return; }
    if (!found.draft && !release) { setProblem(specMessages.recoveryReleaseMissing); return; }
    setProblem(null); setRecovery(found.draft ? { revisionId, kind: 'draft', draft: found.draft } : { revisionId, kind: 'published' });
  }
  /** The user's pick after recovery: `replace` takes the shown content into the editor, `keep` leaves the typed text; either way the shown content becomes the saved state. */
  async function choose(pick: 'replace' | 'keep') {
    if (!recovery || !choice || pending) return;
    const picked = recovery;
    // Text the person did not edit is not their input, so keeping theirs takes the content shown here for it.
    const takeText = pick === 'replace' || edited.text === undefined;
    setChoosing(true);
    try {
      if (recovery.kind === 'draft') {
        const d = recovery.draft, ref = choice.source;
        setLoaded(d.revision.id); setVersion(String(d.revision.version)); setSavedText(choice.text); setSavedSource(ref);
        if (takeText) { setText(choice.text); setRows(choice.rows); setTextDirty(false); } else setRows(null);
        if (pick === 'replace') { setSource(ref); setTyped([]); setEdited({}); } else { setSource(sourceWith(ref)); setTyped(editedSource); }
        // The screen's own read of this draft may still hold the refusal.
        if (draft.response && !isAnswered(draft.response.outcome)) draft.refetch();
        setWithheld(null); setConflict(false); setRecovery(null); setPage({ revision: d.revision.id }, { replace: true });
        return;
      }
      const nextSource = sourceWith(choice.source);
      const result = await create.run({ modelId, sourceDocRef: doc(nextSource) });
      // A lost create race (someone opened a draft after the read): drop the stale snapshot so the next read shows the open draft; the typed text and the conflict gate stay.
      if (failure(result)) { setRecovery(null); return; }
      if (result.outcome === 'ok' && result.data) {
        // Refused while the pick was being written: the shown content is withdrawn, so it is not copied. The editor stays closed until the next check.
        if (recoveryNow.current !== picked) { if (conflict) setProblem(specMessages.draftWriteConflict); setPage({ revision: result.data.revisionId }, { replace: true }); return; }
        // The new draft is empty on the server: its saved state stays empty, so either pick must be saved before 발행 (never publish an empty draft).
        setLoaded(result.data.revisionId); setVersion(String(result.data.version)); setSavedText('');
        // The chosen content keeps its structured snapshot (stored tabs/newlines never pass through the unquoted preview) until the text is edited.
        if (takeText) { setText(choice.text); setRows(choice.rows); setTextDirty(false); } else setRows(null);
        if (pick === 'replace') setEdited(editedValues);
        setTyped(editedSource);
        setSource(nextSource); setSavedSource(nextSource); setFromRelease(true); setWithheld(null); setConflict(false); setRecovery(null); setPage({ revision: result.data.revisionId }, { replace: true });
      }
    } finally { setChoosing(false); }
  }
  const { fields: fieldErrors, rest } = specFieldErrors(rejectedFields, DRAFT_ROUTE, lang);
  // While the release cannot be read, or is gone, under an offered choice, the editor says why there is nothing to pick.
  const releaseGone = publication.response !== null && isAnswered(publication.response.outcome);
  const withoutChoice = !recovery || choice ? null : releaseGone ? specMessages.recoveryReleaseMissing : conflict ? specMessages.draftWriteConflict : null;
  const shownProblem = problem ?? withoutChoice;
  const problemText = shownProblem === 'invalid'
    ? [tx(Object.keys(fieldErrors).length ? specMessages.checkTheHighlightedFields : specMessages.checkYourInput), ...rest].join('\n')
    : shownProblem && tx(shownProblem);
  const textError = fieldErrors['text'] ?? fieldErrors['input'] ?? fieldErrors['format'];
  // A pressed check, Retry or pick can leave with its answer: focus goes to the choice, the state's own control or the heading.
  // While something runs, or the draft is still being read into the editor, a control that is off may come back on.
  const loading = unread && !conflict && (!draft.response || data !== null);
  const keepFocus = useFocusKeeper(pending || loading, area => pending ? null
    : area.querySelector<HTMLElement>('[data-recovery-choice]') ?? area.querySelector<HTMLElement>('[data-outcome-retry]') ?? area.querySelector<HTMLElement>('[data-recheck]') ?? area.querySelector('h2'));
  // A failed re-check already shows the same release answer next to its button; a later failure of the release is another one.
  const publicationFailure = publication.response && !isAnswered(publication.response.outcome) && publication.response !== recheckFailure
    ? <OutcomeView response={publication.response} onRetry={publication.refetch} compact>{() => null}</OutcomeView> : undefined;
  const showsDraftFailure = draftFailure !== null && !recheckFailure && !choice;
  const editorFields = <div className="grid min-w-0 content-start gap-4" aria-busy={pending || undefined}>
    {problemText && <Callout tone="red" title={tx(specMessages.actionDidNotComplete)}><p role="alert" className="whitespace-pre-wrap text-sm">{problemText}</p></Callout>}
    {recheckFailure && <OutcomeView response={recheckFailure} onRetry={recover} compact>{() => null}</OutcomeView>}
    {/* With the draft withheld there is no comparison to carry the release's refusal. */}
    {withheld && !showsDraftFailure && publicationFailure}
    {(conflict || withheld) && !choice && <Button data-recheck variant="secondary" disabled={busy} aria-busy={recovering || undefined} onClick={recover}>{recovering ? tx(specMessages.checking) : tx(specMessages.checkTheLatestRelease)}</Button>}
    {recovery && choice && <div role="group" data-recovery-choice tabIndex={-1} aria-label={choice.name} className="grid gap-2 rounded-md border p-3">
      <p className="text-sm font-medium">{choice.name}</p>
      <pre className="max-h-60 overflow-auto whitespace-pre text-xs">{choice.text}</pre>
      <p className="text-sm">{tx(specMessages.chooseRecoveryInput)}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={pending} onClick={() => { void choose('replace').catch(() => setChoosing(false)); }}>{recovery.kind === 'published' ? tx(specMessages.replaceWithTheReleasedVersion) : tx(specMessages.replaceWithThatDraft)}</Button>
        <Button variant="secondary" disabled={pending} onClick={() => { void choose('keep').catch(() => setChoosing(false)); }}>{tx(specMessages.keepMyInput)}</Button>
      </div>
    </div>}
    {/* Only a new draft submits this form (the footer's 초안 작성 names it); an open draft saves through 저장. */}
    <form id={sourceFormId} noValidate className="grid min-w-0 gap-4" onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onSubmit={event => { if (revisionId || pending) { event.preventDefault(); return; } submitSource(event); }}>
    {isShown('docLabel') && <SpecField id={`${id}-label`} label={tx(specMessages.sourceDocument)} value={source.docLabel} onChange={docLabel => { typeSource('docLabel', docLabel); sourceCheck.clearError('docLabel'); }} disabled={!editable} error={sourceCheck.errors.docLabel ? tx(specMessages.sourceDocumentRequired) : fieldErrors['sourceDocRef.docLabel']} required requiredText={t('requiredMark')} />}
    {isShown('docVersion') && <SpecField id={`${id}-version`} label={tx(specMessages.documentVersion)} value={source.docVersion} onChange={docVersion => { typeSource('docVersion', docVersion); sourceCheck.clearError('docVersion'); }} disabled={!editable} error={sourceCheck.errors.docVersion ? tx(specMessages.documentVersionRequired) : fieldErrors['sourceDocRef.docVersion']} required requiredText={t('requiredMark')} />}
    {isShown('link') && <SpecField id={`${id}-link`} label={tx(specMessages.sourceLinkOptional)} value={source.link} onChange={link => typeSource('link', link)} disabled={!editable} error={fieldErrors['sourceDocRef.link']} />}
    </form>
    {revisionId && isShown('text') && <>
      <SpecField id={`${id}-text`} label={tx(specMessages.specificationTsv)} value={text} onChange={value => typeText(value, 'paste')} multiline disabled={!editable} error={textError}
        hint={tx(specMessages.tsvHint)} />
      <label className="grid gap-1 text-sm">{tx(specMessages.readATsvTxtFile)}<Input type="file" accept=".txt,text/plain" disabled={!editable} onChange={event => {
        const file = event.target.files?.[0]; if (!file) return;
        if (file.size > SPEC_SAVE_LIMITS.bodyBytes) { setProblem(specMessages.tsvFileTooLarge); return; }
        readFile(file);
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
    <SpecChangeSummary summary={summary} failure={publicationFailure} revisionId={revisionId} baseRevisionText={baseRevisionText} />
  </div>;
  // Once the editor holds the user's work, a failed read of the draft shows its state beside it instead of replacing it.
  let loadedForm: ReactNode;
  if (!revisionId) loadedForm = form;
  else if (withheld || (draftFailure && holdsInput)) loadedForm = <div className="grid gap-3">
    {showsDraftFailure && <OutcomeView response={draftFailure} onRetry={draft.refetch} compact>{() => null}</OutcomeView>}{form}
  </div>;
  else loadedForm = <QueryView widgetName={tx(specMessages.specDraft)} query={draft}>{value => value ? form : <div role="alert" className="grid gap-3"><p>{tx(specMessages.draftAlreadyClosed)}</p>{form}</div>}</QueryView>;
  return <>
    <section ref={sectionRef} {...keepFocus} aria-labelledby={`${id}-heading`} className="grid min-w-0 gap-4">
      <header className="grid gap-1 border-b border-border-subtle pb-3">
        <h2 id={`${id}-heading`} tabIndex={-1} className="text-lg font-semibold">{tx(specMessages.editSpecDraft)}</h2>
        <p className="text-sm text-text-secondary">{tx(commonMessages.model)}: {modelLabel} · {tx(specMessages.baseRevision)}: {baseRevisionText}</p>
      </header>
      {loadedForm}
      <div className="sticky bottom-0 z-10 flex flex-wrap justify-end gap-2 border-t border-border-subtle bg-surface-card p-3 elevation-flat">
      <Button variant="secondary" disabled={writing} onClick={close}>{t('cancel')}</Button>
      {revisionId ? <><Button variant="secondary" disabled={!editable || !version} onClick={() => setRejectOpen(true)}>{tx(specMessages.rejectDraftAction)}</Button><Button aria-busy={save.pending || undefined} disabled={!editable || !version} onClick={() => { void saveDraft().catch(() => undefined); }}>{save.pending ? tx(commonMessages.saving) : tx(commonMessages.save)}</Button><Button disabled={!editable || !version || draftDirty} onClick={() => setConfirm(true)}>{tx(specMessages.publish)}</Button></>
        : <Button type="submit" form={sourceFormId} disabled={pending} aria-busy={create.pending || undefined}>{create.pending ? tx(specMessages.creating) : tx(specMessages.createDraft)}</Button>}
      </div>
    </section>
    <Dialog open={confirm} onOpenChange={setConfirm}><DialogContent ref={confirmRef} closeLabel={t('close')}><DialogHeader><DialogTitle>{tx(specMessages.publishConfirmTitle)}</DialogTitle><DialogDescription>{tx(specMessages.releaseSealExplanation)}</DialogDescription></DialogHeader>
      <div className="grid gap-2 break-words text-sm"><p>{tx(commonMessages.model)}: {modelLabel}</p><p title={data ? undefined : revisionId ?? undefined}>{tx(specMessages.draftRevision)}: {data ? `r${data.revision.revisionNo}` : shortId(revisionId ?? '')}</p><p>{tx(specMessages.sourceDocument)}: {source.docLabel} · {source.docVersion}</p>
        <p>{tx(specMessages.baseRevision)}: {baseRevisionText}</p><SummaryCounts summary={summary} />
      </div>
      <p className="text-sm">{tx(specMessages.releaseRevalidationExplanation)}</p>
      <DialogFooter><Button variant="secondary" onClick={() => setConfirm(false)}>{t('cancel')}</Button><Button aria-busy={publish.pending || undefined} disabled={!editable} onClick={() => { if (revisionId && editable) void publish.run({ revisionId }, { expectedVersion: version }).then(r => { if (!failure(r)) onClose(); }).catch(() => undefined); }}>{publish.pending ? tx(specMessages.publishing) : tx(specMessages.confirmPublish)}</Button></DialogFooter>
    </DialogContent></Dialog>
    <Dialog open={discard} onOpenChange={setDiscard}><DialogContent ref={discardRef} closeLabel={t('close')}><DialogHeader><DialogTitle>{tx(specMessages.discardUnsavedInput)}</DialogTitle><DialogDescription>{tx(specMessages.yourInputHasNotBeenSaved)}</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" onClick={() => setDiscard(false)}>{tx(specMessages.keepEditing)}</Button><Button onClick={onClose}>{tx(specMessages.discardAndClose)}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={rejectOpen} onOpenChange={setRejectOpen}><DialogContent ref={rejectRef} closeLabel={t('close')}><DialogHeader><DialogTitle>{tx(specMessages.rejectDraft)}</DialogTitle><DialogDescription>{tx(specMessages.aRejectedDraftCannotBeEdited)}</DialogDescription></DialogHeader><SpecField id={`${id}-reason`} label={tx(specMessages.draftRejectionReason)} value={reason} onChange={setReason} multiline error={fieldErrors['reason']} /><DialogFooter><Button variant="secondary" onClick={() => setRejectOpen(false)}>{t('cancel')}</Button><Button aria-busy={reject.pending || undefined} disabled={!editable || !reason.trim() || [...reason].length > 500} onClick={() => { if (revisionId && editable) void reject.run({ revisionId, reason }, { expectedVersion: version }).then(r => { if (!failure(r)) { setReason(''); onClose(); } }).catch(() => undefined); }}>{reject.pending ? tx(specMessages.rejecting) : tx(specMessages.confirmRejection)}</Button></DialogFooter></DialogContent></Dialog>
  </>;
}
