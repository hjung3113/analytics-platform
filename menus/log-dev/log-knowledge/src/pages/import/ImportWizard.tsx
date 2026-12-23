import { commonMessages, importMessages } from '../../messages';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Info, X } from 'lucide-react';
import { type ActionResult, type ActionSpec, type ApiResponse, type Text } from '@ap/contracts';
import { useI18n, useMenuAction, useMenuFetch, usePlatform } from '@ap/kernel';
import { OutcomeView, PastedRowsInput, type PastedRowsInputHandle } from '@ap/components';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  Button, Callout, ProgressMeter, StatusBadge, Stepper, copyText,
  Table, TableCaption, TableHeader, TableBody, TableRow, TableHead, TableCell,
} from '@ap/ui';
import {
  importApply, importCancel, importDetailEndpoint, importPaste, importResolve, importValidate,
  type ImportApplyCounts, type ImportApplyResult, type ImportCancelInput, type ImportDetail, type ImportDetailParams, type ImportPasteInput, type ImportPasteResult, type ImportResolveInput,
  type ImportRowView, type ImportStepResult, type ImportValidateInput,
} from '../../endpoints';
import { isLostRead } from '../lostRead';
import { ImportRowsTable } from './ImportTables';
import { clearDraft, clearStaleDraft, readDraft, writeDraft, type ImportDraftOwner, type ImportFile, type ImportRows } from './importDraft';
import {
  IMPORT_TABLE_MESSAGES, JOB_STATUS_COPY, PASTE_ROW_LIMIT, STEP_LABEL, TEMPLATE_HEADER, gridText, actionFailureCopy, applyEndText, cancelFailureCopy, cellOf, conflictText, countNewParents, fetchAllRows, nextStep, observedFromDetail, pasteRefusalCopy,
  importDataRows, importGridColumns, importGridUnsupportedHeaders, previousStep, resolveApplySnapshot, resolveInBatches, runApplyLoop, stepSkipped, type AllRows, type ApplyEnd, type ApplyProgress, type ApplySnapshot, type CancelOutcome, type ObservedApply, type StepId,
} from './importModel';

type Spec<I, T> = ActionSpec<I, T>;
type Plan = Extract<AllRows, { ok: true }>;
const STEPS: readonly StepId[] = [1, 2, 3, 4];
const LEAVE_BLOCKED: readonly string[] = ['applying', 'completed', 'partial_failure', 'cancelled'];
/** Job statuses where nothing has been applied yet: a saved job in one of these can be picked up again. */
const BEFORE_APPLY: readonly string[] = ['mapped', 'validated', 'review_required'];
/** Job statuses that end the wizard: nothing more can be done to the job from here. */
const TERMINAL: readonly string[] = ['completed', 'partial_failure', 'failed', 'cancelled'];
const EMPTY_ROWS: ImportRows = [];

function Notice({ tone, title, children, action }: { tone: 'amber' | 'red' | 'blue' | 'emerald'; title: string; children: ReactNode; action?: ReactNode }) {
  return <Callout tone={tone} icon={tone === 'blue' ? <Info className="size-4" aria-hidden /> : undefined} title={title} action={action}>{children}</Callout>;
}

function ImportSteps({ step, conflicts }: { step: StepId; conflicts: number }) {
  const { tx } = useI18n();
  return <Stepper
    aria-label={tx(importMessages.steps)}
    completedLabel={tx(importMessages.completed)}
    current={step}
    completed={STEPS.filter(id => id < step && !stepSkipped(id, conflicts))}
    steps={STEPS.map(id => ({
      id,
      label: <>{tx(STEP_LABEL[id])}{stepSkipped(id, conflicts) && step > 2 ? <span className="t-caption ml-1.5 text-text-muted">{tx(importMessages.notApplicable)}</span> : null}</>,
    }))}
  />;
}

function Counts({ items }: { items: readonly (readonly [string, number, 'success' | 'warning' | 'danger' | 'neutral' | 'info'])[] }) {
  return <dl className="flex flex-wrap gap-2">
    {items.map(([label, n, tone]) => <div key={label} className="flex items-center gap-2 rounded-md border border-border-subtle bg-surface-card px-3 py-1.5">
      <dt className="text-sm text-text-secondary">{label}</dt><dd><StatusBadge tone={tone}><span className="tabular">{n}</span></StatusBadge></dd>
    </div>)}
  </dl>;
}

const countRows = (rows: readonly ImportRowView[]) => {
  const by = { new: 0, update: 0, unchanged: 0, conflict: 0, error: 0 };
  for (const r of rows) if (r.planState in by) by[r.planState as keyof typeof by] += 1;
  return by;
};

/**
 * 모델 가져오기 (#1195 c): a clean check opens the apply summary directly. Checks with errors or conflicts show the plan first.
 * Nothing is saved before 「적용」; leaving earlier cancels the staged job. Reads and writes go through the declared
 * import actions and `importDetail` only.
 */
export function ImportWizard({ onExit }: { onExit: (changed: boolean) => void }) {
  const { adapter, revision, scope: { scopeId }, session } = usePlatform();
  const owner = useMemo(() => ({ adapter, session, revision, scopeId }), [adapter, revision, scopeId, session]);
  const [held, setHeld] = useState({ owner, generation: 0 });
  if (held.owner !== owner) setHeld({ owner, generation: held.generation + 1 });
  return <ImportWizardFor key={held.generation} owner={owner} onExit={onExit} />;
}

function ImportWizardFor({ owner, onExit }: { owner: ImportDraftOwner; onExit: (changed: boolean) => void }) {
  const { lang, t, tx, text: kernelText } = useI18n();
  const { toast } = usePlatform();
  const columns = useMemo(() => importGridColumns(lang), [lang]);
  const paste = useMenuAction(importPaste as Spec<ImportPasteInput, ImportPasteResult>);
  const validate = useMenuAction(importValidate as Spec<ImportValidateInput, ImportStepResult>);
  const resolve = useMenuAction(importResolve as Spec<ImportResolveInput, ImportStepResult & { resolved: number }>);
  const cancel = useMenuAction(importCancel as Spec<ImportCancelInput, ImportStepResult>);
  const apply = useMenuAction(importApply as Spec<{ jobId: string; expectedPlanVersion: number }, ImportApplyResult>);
  const detailFetch = useMenuFetch(importDetailEndpoint);
  const fetchRef = useRef(detailFetch.fetch);
  useEffect(() => { fetchRef.current = detailFetch.fetch; });
  const fetchDetail = useCallback((params: ImportDetailParams, signal?: AbortSignal): Promise<ApiResponse<ImportDetail>> => fetchRef.current(params, signal), []);

  const [saved] = useState(() => readDraft(owner));
  const [step, setStep] = useState<StepId>(1);
  const [rows, setRows] = useState(saved?.rows ?? EMPTY_ROWS);
  const [file, setFile] = useState<ImportFile | null>(saved?.file ?? null);
  const [emptyCheck, setEmptyCheck] = useState(false);
  /** A staged job that is not loaded: saved by an earlier visit, or its plan was dropped by a lost read. `failed` once cancelling it was refused. */
  const [resume, setResume] = useState<{ jobId: string; failed?: boolean } | null>(saved?.jobId ? { jobId: saved.jobId } : null);
  const [plan, setPlan] = useState<Plan | null>(null);
  /** The last answer of the job read while it is not a usable one; the screen shows that answer's own state. */
  const [readFailure, setReadFailure] = useState<{ jobId: string; response: ApiResponse<ImportDetail> } | null>(null);
  const [error, setError] = useState<{ text: Text; busy?: boolean } | null>(null);
  const [working, setWorking] = useState<Text | null>(null);
  const [leaving, setLeaving] = useState<{ error?: Text } | null>(null);
  const [phase, setPhase] = useState<'ready' | 'running' | 'stopped' | 'finished'>('ready');
  const [progress, setProgress] = useState<ApplyProgress | null>(null);
  const [end, setEnd] = useState<ApplyEnd | null>(null);
  const [snapshot, setSnapshot] = useState<ApplySnapshot>({ kind: 'unconfirmed' });
  const [revision, setRevision] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const openCsvButton = useRef<HTMLButtonElement>(null);
  const pasteGrid = useRef<PastedRowsInputHandle>(null);
  const uid = useId();
  const running = useRef(false);
  const mounted = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);
  /** Row number after which keyboard focus continues once a skip has settled (Infinity: no row). */
  const refocus = useRef<number | null>(null);

  const job = plan?.detail.job ?? null;
  const planRows = useMemo(() => plan?.rows ?? [], [plan]);
  const conflicts = useMemo(() => planRows.filter(r => r.planState === 'conflict'), [planRows]);
  const counts = countRows(planRows);
  const parents = useMemo(() => countNewParents(planRows), [planRows]);
  const busy = working !== null || paste.pending || validate.pending || resolve.pending || cancel.pending;

  /** Past step 1 without a plan: a lost read dropped it, and only a new readable answer brings it back. */
  const withdrawn = step > 1 && plan === null;

  // Focus moves to the step heading on every step change (and on the first render), and when the step's content is dropped or comes back.
  useEffect(() => { heading.current?.focus(); }, [step, withdrawn]);
  useLayoutEffect(() => {
    clearStaleDraft(owner);
    mounted.current = true;
    return () => { mounted.current = false; };
  }, [owner]);

  const activeJobId = job?.id ?? resume?.jobId ?? null;
  const finished = phase === 'finished';
  const hasDraft = file !== null || rows.some(row => row.length > 0) || activeJobId !== null;
  useEffect(() => {
    if (finished || !hasDraft) { clearDraft(owner); return; }
    writeDraft(owner, { rows, file, jobId: activeJobId });
  }, [finished, hasDraft, rows, file, activeJobId, owner]);
  useEffect(() => {
    if (finished || !hasDraft) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [finished, hasDraft]);
  // After a skip settles, keyboard focus goes to the next unresolved row's button, else the step's next control (never to body).
  useEffect(() => {
    if (refocus.current === null || working !== null) return;
    const after = refocus.current;
    const buttons = [...(rootRef.current?.querySelectorAll<HTMLButtonElement>('button[data-skip-row]') ?? [])];
    const target = buttons.find(b => Number(b.dataset['skipRow']) > after) ?? buttons[0] ?? rootRef.current?.querySelector<HTMLButtonElement>('button[data-next-step]');
    refocus.current = null;
    target?.focus();
  });

  /** Reads the whole job. A failed read keeps its answer to show; a lost one also drops what earlier answers gave, but never the job id. */
  const read = useCallback(async (jobId: string): Promise<Plan | { ok: false; lost: boolean }> => {
    const answers: ApiResponse<ImportDetail>[] = [];
    const all = await fetchAllRows(async page => {
      const answer = await fetchDetail({ jobId, ...page, sorting: [{ id: 'rowNo', desc: false }] });
      answers.push(answer);
      return answer;
    });
    if (all.ok) { setReadFailure(null); setPlan(all); return all; }
    const response = answers.at(-1) ?? null;
    const lost = isLostRead(response);
    if (response) setReadFailure({ jobId, response });
    if (lost) { setPlan(null); setProgress(null); setSnapshot({ kind: 'unconfirmed' }); setResume({ jobId }); }
    return { ok: false, lost };
  }, [fetchDetail]);

  /** Re-checks the staged job (same rows, current catalog) and shows the result. */
  const check = useCallback(async (current: Plan) => {
    const res = await validate.run({ jobId: current.detail.job.id }, { expectedVersion: String(current.detail.job.rowVersion) });
    if (res.outcome !== 'ok') {
      await read(current.detail.job.id);
      setError({ text: res.outcome === 'conflict' ? importMessages.jobChanged : actionFailureCopy(res.outcome) });
      return false;
    }
    const next = await read(current.detail.job.id);
    if (!next.ok) return false;
    setError(null); setPhase('ready'); setStep(next.detail.job.status === 'validated' ? 4 : 2); setRevision(n => n + 1);
    return true;
  }, [read, validate]);

  const submit = async () => {
    if (busy || resume !== null) return;
    if (!file && pasteGrid.current?.reportErrors() !== false) return;
    const text = file ? file.text : gridText(rows);
    if (!file && text === '') {
      pasteGrid.current?.focusFirstCell();
      setEmptyCheck(true);
      return;
    }
    const payload: ImportPasteInput = { text, ...(file ? { sourceName: file.name } : {}) };
    setError(null); setWorking(importMessages.checking);
    try {
      if (job) {
        const cancelled = await cancelJob();
        if (cancelled !== 'ok') { setError({ text: cancelFailureCopy(cancelled, importMessages.cancelBeforeCheckFailed) }); return; }
        setPlan(null);
      }
      const res = await paste.run(payload);
      if (!mounted.current) return;
      if (res.outcome === 'invalid') { setError(pasteRefusalCopy(res.fieldErrors)); return; }
      if (res.outcome !== 'ok' || !res.data) { setError({ text: actionFailureCopy(res.outcome) }); return; }
      // The job exists on the server from here on: keep its id at once, so a failed read leaves 이어서 하기 (retry) and 새로 시작 (cancel).
      // Saved to the draft synchronously too: the passive effect would run only after a render, and an unmount mid-read must not lose the id.
      writeDraft(owner, { rows, file, jobId: res.data.jobId });
      setResume({ jobId: res.data.jobId });
      const staged = await read(res.data.jobId);
      if (staged.ok) { setResume(null); await check(staged); }
    } catch {
      // The SDK rejects with AbortError when the screen goes away or the session changes mid-check; the saved draft keeps the job id.
      if (mounted.current) setError({ text: importMessages.checkIncomplete });
    } finally { setWorking(null); }
  };

  const recheck = async () => {
    if (!plan) return;
    setError(null); setReadFailure(null); setWorking(importMessages.rechecking);
    try { await check(plan); } finally { setWorking(null); }
  };

  const skipRows = async (rowNos: number[], focusAfter = Number.POSITIVE_INFINITY) => {
    if (!plan || rowNos.length === 0) return;
    setError(null); setReadFailure(null); setWorking(importMessages.resolving); refocus.current = focusAfter;
    try {
      const out = await resolveInBatches(resolve.run, plan.detail.job.id, rowNos, String(plan.detail.job.rowVersion));
      await read(plan.detail.job.id);
      if (!out.ok) {
        let text: Text = importMessages.skipSaveFailed;
        if (out.outcome === 'conflict') text = importMessages.jobChanged;
        else if (out.outcome === 'forbidden' || out.outcome === 'not_found') text = actionFailureCopy(out.outcome);
        setError({ text });
      }
    } finally { setWorking(null); }
  };

  const runApply = async () => {
    if (!plan || running.current) return;
    running.current = true;
    const before = { phase, end, progress, snapshot };
    let lastObserved: ObservedApply | null = null;
    let preflightDone = false;
    setError(null); setReadFailure(null); setEnd(null); setPhase('running'); setProgress(null);
    try {
      const fresh = await read(plan.detail.job.id);
      if (!mounted.current) return;
      if (!fresh.ok) {
        // Preserve the previous outcome, counts, and status; never fall back to initial Apply / "nothing saved" after rows were applied.
        // A lost read has already dropped the counts and the status, which came from the server: only the outcome of the apply stays.
        setEnd(before.end);
        if (!fresh.lost) { setProgress(before.progress); setSnapshot(before.snapshot); }
        setPhase(before.phase);
        return;
      }
      preflightDone = true;
      lastObserved = observedFromDetail(fresh.detail);
      const outcome = await runApplyLoop({
        step: expectedPlanVersion => apply.run({ jobId: plan.detail.job.id, expectedPlanVersion }) as Promise<ActionResult<ImportApplyResult>>,
        planVersion: fresh.detail.job.planVersion,
        onProgress: next => {
          lastObserved = { counts: next.counts, status: next.status };
          if (mounted.current) setProgress(next);
        },
        shouldStop: () => !mounted.current,
      });
      if (!mounted.current) return;
      const after = await fetchDetail({ jobId: plan.detail.job.id, page: 0, pageSize: 1 });
      if (!mounted.current) return;
      setSnapshot(resolveApplySnapshot(after, outcome, lastObserved));
      // Only a job that cannot change any more ends the wizard; a loop that merely stopped keeps its recovery and its cancellation.
      const status = after.outcome === 'ok' && after.data ? after.data.job.status : null;
      const terminal = outcome.kind === 'done' || outcome.kind === 'forbidden' || outcome.kind === 'not_found' || (status !== null && TERMINAL.includes(status));
      setEnd(outcome); setPhase(terminal ? 'finished' : 'stopped'); setRevision(n => n + 1);
    } catch {
      // The SDK rejects with AbortError when the screen goes away or the session changes; only a still-mounted wizard needs an end state.
      if (!mounted.current) return;
      if (!preflightDone) {
        setEnd(before.end);
        setProgress(before.progress);
        setSnapshot(before.snapshot);
        setPhase(before.phase);
        return;
      }
      setSnapshot(lastObserved ? { kind: 'last_confirmed', ...lastObserved } : { kind: 'unconfirmed' });
      setEnd({ kind: 'failed' });
      setPhase('stopped');
    } finally { running.current = false; }
  };

  /** Cancels the staged job with the version read just now; preserves typed refusal outcomes. */
  async function cancelJob(): Promise<CancelOutcome> {
    return activeJobId === null ? 'ok' : cancelJobById(activeJobId);
  }
  async function cancelJobById(jobId: string): Promise<CancelOutcome> {
    const latest = await fetchDetail({ jobId, page: 0, pageSize: 1 });
    if (latest.outcome === 'forbidden') return 'forbidden';
    if (latest.outcome === 'error' && latest.message === 'not_found') return 'not_found';
    if (latest.outcome !== 'ok' || !latest.data) return 'failed';
    if (LEAVE_BLOCKED.includes(latest.data.job.status)) return 'ok';
    const res = await cancel.run({ jobId }, { expectedVersion: String(latest.data.job.rowVersion) });
    if (res.outcome === 'ok') return 'ok';
    if (res.outcome === 'forbidden') return 'forbidden';
    if (res.outcome === 'not_found') return 'not_found';
    return 'failed';
  }

  function resetInput() {
    setRows(EMPTY_ROWS);
    setFile(null);
    setEmptyCheck(false);
    setRevision(n => n + 1);
  }

  async function openCsv(selected: File) {
    setWorking(kernelText('loading'));
    try {
      // Match the API's UTF-8 text contract while preserving the BOM and all line endings.
      const text = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(await selected.arrayBuffer());
      if (!mounted.current) return;
      setFile({ name: selected.name, text });
      setEmptyCheck(false);
      setError(null);
    } catch {
      if (mounted.current) setError({ text: commonMessages.fileReadFailed });
    } finally {
      if (mounted.current) setWorking(null);
    }
  }

  /**
   * Reads the job again and goes to the step its status calls for. Retry and 이어서 하기 past step 1 only read (`checkUnchecked` false);
   * 이어서 하기 on step 1 also checks a job that was never checked.
   */
  const continueJob = async (jobId: string, checkUnchecked: boolean) => {
    if (busy || running.current) return;
    setError(null); setWorking(kernelText('loading'));
    try {
      const loaded = await read(jobId);
      if (!loaded.ok) return;
      const { status } = loaded.detail.job;
      const observed = observedFromDetail(loaded.detail);
      setResume(null);
      if (status === 'applying') {
        // Rows may be applied already and the server accepts further apply calls: keep the job and offer 다시 적용 (or an informed exit).
        setEnd(phase === 'stopped' && end ? end : { kind: 'failed' });
        setSnapshot(observed ? { kind: 'current', ...observed } : { kind: 'unconfirmed' });
        setPhase('stopped'); setStep(4); setRevision(n => n + 1);
      } else if (phase !== 'ready' && observed && (status === 'completed' || status === 'partial_failure')) {
        // This wizard applied the job: its result is what the person was looking at.
        setEnd({ kind: 'done', status, planVersion: loaded.detail.job.planVersion, counts: observed.counts });
        setSnapshot({ kind: 'current', ...observed });
        setPhase('finished'); setRevision(n => n + 1);
      } else if (!BEFORE_APPLY.includes(status)) {
        setPlan(null); setEnd(null); setPhase('ready'); setStep(1); resetInput(); setError({ text: importMessages.cannotResume });
      } else if (status === 'mapped' && checkUnchecked) await check(loaded);
      else { setEnd(null); setPhase('ready'); setStep(status === 'validated' ? 4 : 2); setRevision(n => n + 1); }
      // The button that was pressed may be gone while the step stayed the same.
      heading.current?.focus();
    } finally { setWorking(null); }
  };
  /** 새로 시작: cancels the saved job, then drops the saved text. `force` starts over even though the job could not be cancelled. */
  const startFresh = async (force = false) => {
    if (!resume) return;
    setError(null); setWorking(importMessages.canceling);
    try {
      if (!force) {
        const cancelled = await cancelJobById(resume.jobId);
        if (cancelled !== 'ok') {
          setResume({ jobId: resume.jobId, failed: true });
          setError({ text: cancelFailureCopy(cancelled, importMessages.cancelDraftFailed) });
          return;
        }
      }
      setResume(null); setReadFailure(null); resetInput();
    } finally { setWorking(null); }
  };

  const requestExit = () => {
    if (phase === 'finished') { onExit(true); return; }
    if (!hasDraft) { onExit(false); return; }
    setLeaving({});
  };
  const confirmExit = async (force = false) => {
    if (!force && (await cancelJob()) !== 'ok') { setLeaving({ error: importMessages.cancelExitFailed }); return; }
    clearDraft(owner);
    onExit(false);
  };

  const ended = finished || phase === 'stopped';
  const showRemaining = ended && (end?.kind === 'forbidden' || end?.kind === 'not_found');
  const unresolved = conflicts.filter(r => r.resolution !== 'skip');
  const headingText = `${step}. ${tx(STEP_LABEL[step])}`;

  const unchecked = job?.status === 'mapped';
  let body: ReactNode;
  if (step === 1) {
    const dataRows = importDataRows(rows).length;
    const inputLocked = busy || resume !== null;
    body = <div className="grid gap-4">
      {resume && <Notice tone="blue" title={tx(importMessages.canResume)}
        action={<div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={() => { void continueJob(resume.jobId, true); }}>{tx(importMessages.resume)}</Button>
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { void startFresh(); }}>{tx(importMessages.freshStart)}</Button>
          {resume.failed && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { void startFresh(true); }}>{tx(importMessages.freshAnyway)}</Button>}
        </div>}>{tx(importMessages.resumeHelp)}</Notice>}
      <div className="grid gap-1.5">
        <p id={`${uid}-help`} className="text-sm text-text-secondary">{tx(importMessages.gridHelp)}</p>
        <PastedRowsInput key={revision} ref={pasteGrid} label={tx(importMessages.pasteList)} describedBy={`${uid}-help ${uid}-limit`}
          disabled={inputLocked || file !== null} maxRows={PASTE_ROW_LIMIT} initialRows={rows} columns={columns}
          unsupportedHeaders={importGridUnsupportedHeaders(lang)}
          onChange={() => undefined}
          onDraftChange={next => { setRows(next); setEmptyCheck(false); setError(null); }} />
        {file && <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-text-secondary">{tx(importMessages.file(file.name))}</span>
          <Button type="button" size="sm" variant="secondary" disabled={inputLocked} onClick={() => {
            setFile(null);
            setError(null);
            openCsvButton.current?.focus();
          }}>{tx(importMessages.removeCsv)}</Button>
        </div>}
        <p role="status" className={emptyCheck ? 'text-sm text-text-secondary' : 'sr-only'}>{emptyCheck && tx(importMessages.pasteBeforeCheck)}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p id={`${uid}-limit`} className="t-caption text-text-muted">{tx(importMessages.rowLimit(PASTE_ROW_LIMIT))}{dataRows > 0 && <span className="tabular">{tx(importMessages.pastedRows(dataRows))}</span>}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={() => { void copyText(TEMPLATE_HEADER).then(ok => toast(ok ? tx(importMessages.headerCopied) : tx(importMessages.copyFailed), { tone: ok ? 'info' : 'warning' })); }}>{tx(importMessages.copyTemplate)}</Button>
            <Button ref={openCsvButton} type="button" size="sm" variant="secondary" disabled={inputLocked} onClick={() => fileInput.current?.click()}>{tx(importMessages.openCsv)}</Button>
            <input ref={fileInput} type="file" accept=".csv,text/csv" disabled={inputLocked} aria-label={tx(importMessages.selectCsv)} tabIndex={-1} className="sr-only" onChange={event => {
              const selected = event.target.files?.[0];
              event.target.value = '';
              if (selected && !inputLocked) void openCsv(selected);
            }} />
          </div>
        </div>
      </div>
    </div>;
  } else if (step === 2 && job && plan) {
    body = <div className="grid gap-3">
      <Notice tone="blue" title={tx(importMessages.nothingSaved)}>{tx(unchecked ? importMessages.checkBeforeNext : importMessages.checkOnly)}</Notice>
      <Counts items={[[tx(importMessages.new), counts.new, 'success'], [tx(importMessages.updated), counts.update, 'info'], [tx(importMessages.unchanged), counts.unchanged, 'neutral'], [tx(importMessages.reviewNeeded), counts.conflict, 'warning'], [tx(importMessages.error), counts.error, 'danger']]} />
      {(parents.vendors > 0 || parents.processes > 0) && <p className="text-sm text-text-secondary">{tx(importMessages.makersToCreate(parents.vendors))} · {tx(importMessages.processesToCreate(parents.processes))}</p>}
      <ImportRowsTable key={`plan:${revision}`} mode="plan" title={tx(importMessages.planRows)} jobId={job.id} mapping={job.mapping} fetchDetail={fetchDetail} onDetail={() => undefined} />
    </div>;
  } else if (step === 3 && job) {
    body = <div className="grid gap-3">
      <Notice tone="amber" title={tx(importMessages.conflicts(conflicts.length))}>{tx(importMessages.conflictHelp)}</Notice>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || unresolved.length === 0} onClick={() => { void skipRows(unresolved.map(r => r.rowNo)); }}>{tx(importMessages.skipAll)}</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => { void recheck(); }}>{tx(importMessages.recheck)}</Button>
      </div>
      <div className="max-h-[28rem] overflow-auto rounded-md border border-border-subtle">
        <Table>
          <TableCaption srOnly>{tx(IMPORT_TABLE_MESSAGES.conflicts)}</TableCaption>
          <TableHeader className="sticky top-0"><TableRow>{IMPORT_TABLE_MESSAGES.conflictColumns.map(column => <TableHead key={column.label.ko} scope="col" align={column.align}>{tx(column.label)}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{conflicts.map(r => {
            const guide = conflictText(r, lang);
            return <TableRow key={r.rowNo}>
              <TableCell align="end">{r.rowNo}</TableCell>
              <TableCell><dl className="grid grid-cols-[auto_1fr] gap-x-2">
                {([[IMPORT_TABLE_MESSAGES.vendor, 'vendor'], [IMPORT_TABLE_MESSAGES.process, 'process'], [IMPORT_TABLE_MESSAGES.model, 'model']] as const).map(([label, kind]) => <div key={kind} className="contents"><dt className="text-text-muted">{tx(label)}</dt><dd>{cellOf(r, kind, job.mapping) || '—'}</dd></div>)}
              </dl></TableCell>
              <TableCell className="max-w-md"><p>{guide.why}</p><p className="mt-1 text-text-secondary">{guide.fix}</p></TableCell>
              <TableCell>{r.resolution === 'skip' ? <StatusBadge tone="neutral">{tx(IMPORT_TABLE_MESSAGES.skipped)}</StatusBadge>
                : <Button type="button" size="sm" variant="secondary" disabled={busy} aria-label={tx(IMPORT_TABLE_MESSAGES.skipRow(r.rowNo))} data-skip-row={r.rowNo} onClick={() => { void skipRows([r.rowNo], r.rowNo); }}>{tx(IMPORT_TABLE_MESSAGES.skip)}</Button>}</TableCell>
            </TableRow>;
          })}</TableBody>
        </Table>
      </div>
      {unresolved.length > 0 && <p className="text-sm text-text-muted">{tx(importMessages.remainingConflicts(unresolved.length))}</p>}
    </div>;
  } else if (step === 4 && job && plan) {
    const settledCounts = snapshot.kind !== 'unconfirmed' ? snapshot.counts : null;
    const live: ImportApplyCounts | null = phase === 'running' ? (progress?.counts ?? null) : settledCounts;
    const total = planRows.length;
    const doneRows = progress ? total - progress.remaining : 0;
    const writes = counts.new + counts.update;
    body = <div className="grid gap-3">
      {phase === 'ready' && <>
        <Notice tone="blue" title={tx(importMessages.nothingSaved)}>{tx(importMessages.applyChanges)}</Notice>
        <p className="text-sm">{tx(importMessages.applyCounts(counts.new, counts.update))}
          {parents.vendors + parents.processes > 0 && tx(importMessages.applyParents(parents.vendors, parents.processes))}
          {tx(importMessages.excludedCounts(conflicts.length, counts.error, counts.unchanged))}</p>
        {writes === 0 && <p className="text-sm text-text-muted">{tx(importMessages.noWrites)}</p>}
      </>}
      {phase === 'running' && <div className="grid gap-2" role="status" aria-live="polite">
        <p className="text-sm font-semibold">{tx(importMessages.applyingHelp)}</p>
        <ProgressMeter value={doneRows} max={Math.max(total, 1)} semantics={{ role: 'progressbar', label: tx(importMessages.applyProgress) }} />
        <p className="t-caption text-text-muted tabular">{progress ? tx(importMessages.applyRowProgress(doneRows, progress.remaining)) : tx(importMessages.starting)}</p>
      </div>}
      {ended && end && end.kind !== 'done' && end.kind !== 'aborted' && <Notice tone={end.kind === 'conflict' ? 'amber' : 'red'} title={tx(importMessages.applyIncomplete)}
        action={end.kind === 'conflict' ? <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { void recheck(); }}>{tx(importMessages.recheck)}</Button> : undefined}>{applyEndText(end, lang)}</Notice>}
      {finished && end?.kind === 'done' && <Notice tone={end.status === 'completed' ? 'emerald' : 'amber'} title={end.status === 'completed' ? tx(importMessages.didApply) : tx(importMessages.someFailed)}>
        {end.status === 'completed' ? tx(importMessages.catalogUpdated) : tx(importMessages.retryOnlyFailures)}</Notice>}
      {ended && snapshot.kind === 'last_confirmed' && <p className="t-caption text-text-muted">{tx(importMessages.countsLastConfirmed(JOB_STATUS_COPY[snapshot.status]))}</p>}
      {ended && snapshot.kind === 'unconfirmed' && <p className="t-caption text-text-muted">{tx(importMessages.countsUnconfirmed)}</p>}
      {(phase !== 'ready') && live && <Counts items={[[tx(importMessages.applied), live.applied, 'success'], [tx(importMessages.unchanged), live.unchanged, 'neutral'], [tx(importMessages.skipped), live.skipped, 'neutral'], [tx(importMessages.excluded), live.excluded, 'neutral'], [tx(importMessages.failed), live.failed, live.failed > 0 ? 'danger' : 'neutral'],
        ...(live.unresolved > 0 ? [[tx(importMessages.unresolved), live.unresolved, 'warning'] as const] : []),
        ...(showRemaining && typeof live.remaining === 'number' ? [[tx(importMessages.remaining), live.remaining, live.remaining > 0 ? 'warning' : 'neutral'] as const] : [])]} />}
      {ended && snapshot.kind === 'current' && <p className="t-caption text-text-muted">{tx(importMessages.jobStatus)} {tx(JOB_STATUS_COPY[snapshot.status])}</p>}
      {ended && <ImportRowsTable key={`result:${revision}`} mode="result" title={tx(importMessages.resultRows)} jobId={job.id} mapping={job.mapping} fetchDetail={fetchDetail} onDetail={() => undefined} />}
    </div>;
  } else if (ended && end) {
    // The counts and the rows were dropped with the plan; what the apply itself reported, and that rows may be applied, still holds.
    body = <div className="grid gap-3">
      <Notice tone={end.kind === 'done' || end.kind === 'conflict' ? 'amber' : 'red'} title={tx(end.kind === 'done' ? importMessages.someFailed : importMessages.applyIncomplete)}>
        {end.kind !== 'done' && end.kind !== 'aborted' && <p>{applyEndText(end, lang)}</p>}
        <p>{tx(importMessages.rowsMayBeApplied)}</p></Notice>
      <p className="t-caption text-text-muted">{tx(importMessages.countsUnconfirmed)}</p>
    </div>;
  } else body = readFailure ? null : <p className="text-sm text-text-muted">{t('loading')}</p>;

  // The loop's own terminal status stands in when re-reading the job failed, so the retry button is never lost.
  const partial = finished && plan !== null && end?.kind !== 'forbidden' && end?.kind !== 'not_found' && snapshot.kind === 'current' && snapshot.status === 'partial_failure';
  const footer = <footer className="@container flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-card elevation-panel px-4 py-2.5">
    <div className="flex gap-2">
      {(step === 2 || (withdrawn && phase === 'ready')) && <Button type="button" variant="secondary" disabled={busy} onClick={() => { setStep(1); }}>{tx(importMessages.pasteAgain)}</Button>}
      {!withdrawn && (step === 3 || (step === 4 && phase === 'ready')) && <Button type="button" variant="secondary" disabled={busy} onClick={() => setStep(previousStep(step, conflicts.length))}>{tx(importMessages.previous)}</Button>}
    </div>
    <div className="button-reason-end flex items-center gap-2">
      {working && <span role="status" className="t-caption text-text-muted">{tx(working)}</span>}
      {step === 1 && <Button type="button" disabled={busy || resume !== null} {...(resume !== null && !busy ? { disabledReason: tx(importMessages.resumeBeforeCheck) } : {})} onClick={() => { void submit(); }}>{tx(importMessages.check)}</Button>}
      {withdrawn && phase !== 'running' && resume && <Button type="button" data-next-step disabled={busy} onClick={() => { void continueJob(resume.jobId, false); }}>{tx(importMessages.resume)}</Button>}
      {step === 2 && plan && <><Button type="button" variant="secondary" disabled={busy} onClick={() => { void recheck(); }}>{tx(importMessages.recheck)}</Button>
        <Button type="button" disabled={busy || unchecked} {...(unchecked && !busy ? { disabledReason: tx(importMessages.checkBeforeNext) } : {})} onClick={() => setStep(nextStep(2, counts.conflict))}>{tx(importMessages.next)}</Button></>}
      {step === 3 && plan && <Button type="button" data-next-step disabled={busy || unresolved.length > 0} onClick={() => setStep(nextStep(3, conflicts.length))}>{tx(importMessages.next)}</Button>}
      {step === 4 && plan && phase === 'ready' && <Button type="button" disabled={busy} onClick={() => { void runApply(); }}>{t('apply')}</Button>}
      {step === 4 && plan && phase === 'stopped' && end?.kind !== 'conflict' && <Button type="button" disabled={busy} onClick={() => { void runApply(); }}>{tx(importMessages.applyAgain)}</Button>}
      {partial && <Button type="button" variant="secondary" disabled={busy} onClick={() => { void runApply(); }}>{tx(importMessages.retryFailed)}</Button>}
      {finished && <Button type="button" onClick={() => onExit(true)}>{tx(importMessages.backToCatalog)}</Button>}
    </div>
  </footer>;

  const lastAppliedCount = snapshot.kind !== 'unconfirmed' ? snapshot.counts.applied : (plan?.detail.applyCounts?.applied ?? 0);
  const lastStatus = snapshot.kind !== 'unconfirmed' ? snapshot.status : job?.status;
  const mayHaveApplied = phase === 'stopped' && (withdrawn || (progress?.counts.applied ?? lastAppliedCount) > 0 || lastStatus === 'applying' || lastStatus === 'partial_failure');

  return <div ref={rootRef} className="grid min-w-0 gap-3">
    <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-surface-card elevation-panel px-4 py-3">
      <div><h2 className="text-base font-semibold text-text-primary">{tx(importMessages.title)}</h2>
        <p className="t-caption text-text-muted">{tx(importMessages.description)}</p></div>
      <Button type="button" variant="ghost" size="sm" disabled={phase === 'running'} onClick={requestExit}><X className="size-4" aria-hidden />{tx(importMessages.backToList)}</Button>
    </div>
    <ImportSteps step={step} conflicts={job ? conflicts.length : 1} />
    <section aria-labelledby={`${uid}-heading`} className="rounded-lg border border-border-subtle bg-surface-card elevation-panel p-4">
      <h3 id={`${uid}-heading`} ref={heading} tabIndex={-1} className="mb-3 text-sm font-semibold text-text-primary outline-none">{headingText}</h3>
      {error && <div className="mb-3"><Notice tone={error.busy ? 'amber' : 'red'} title={error.busy ? tx(importMessages.checkUnavailable) : tx(importMessages.couldNotContinue)}>{tx(error.text)}</Notice></div>}
      {readFailure && phase !== 'running' && <div className="mb-3"><Notice tone="red" title={tx(importMessages.jobReadFailed)}>
        <OutcomeView response={readFailure.response} onRetry={() => { void continueJob(readFailure.jobId, false); }} compact>{() => null}</OutcomeView></Notice></div>}
      {body}
    </section>
    {footer}
    <AlertDialog open={leaving !== null} onOpenChange={open => { if (!open) setLeaving(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tx(importMessages.leaveTitle)}</AlertDialogTitle>
          <AlertDialogDescription>{mayHaveApplied ? tx(importMessages.leavePartial) : tx(importMessages.leaveBeforeApply)}</AlertDialogDescription>
          {leaving?.error && <p role="alert" className="text-sm text-text-danger-label">{tx(leaving.error)}</p>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => setLeaving(null)}>{tx(importMessages.keepGoing)}</AlertDialogCancel>
          {leaving?.error && <Button type="button" variant="secondary" onClick={() => { void confirmExit(true); }}>{tx(importMessages.leaveAnyway)}</Button>}
          <AlertDialogAction onClick={event => { event.preventDefault(); void confirmExit(); }}>{tx(importMessages.leave)}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
