import { commonMessages, importMessages, modelsMessages } from '../../messages';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Info, X } from 'lucide-react';
import { type ActionResult, type ActionSpec, type ApiResponse, type Text } from '@ap/contracts';
import { useI18n, useMenuAction, useMenuFetch, usePlatform } from '@ap/kernel';
import { PastedRowsInput } from '@ap/components';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  Button, Callout, FieldLabel, ProgressMeter, StatusBadge, Textarea, cn, copyText,
  Table, TableCaption, TableHeader, TableBody, TableRow, TableHead, TableCell,
} from '@ap/ui';
import {
  importApply, importCancel, importDetailEndpoint, importPaste, importResolve, importValidate,
  type ImportApplyCounts, type ImportApplyResult, type ImportCancelInput, type ImportDetail, type ImportDetailParams, type ImportPasteInput, type ImportPasteResult, type ImportResolveInput,
  type ImportRowView, type ImportStepResult, type ImportValidateInput,
} from '../../endpoints';
import { ImportRowsTable } from './ImportTables';
import { clearDraft, readDraft, writeDraft, type ImportDraftOwner } from './importDraft';
import {
  EXAMPLE, IMPORT_TABLE_MESSAGES, JOB_STATUS_COPY, PASTE_ROW_LIMIT, STEP_LABEL, TEMPLATE_HEADER, importGridText, importHeaders, actionFailureCopy, applyEndText, cellOf, conflictText, countNewParents, fetchAllRows, nextStep, pasteRefusalCopy,
  previousStep, resolveInBatches, runApplyLoop, stepSkipped, type AllRows, type ApplyEnd, type ApplyProgress, type StepId,
} from './importModel';

type Spec<I, T> = ActionSpec<I, T>;
type Plan = Extract<AllRows, { ok: true }>;
const STEPS: readonly StepId[] = [1, 2, 3, 4];
const LEAVE_BLOCKED: readonly string[] = ['applying', 'completed', 'partial_failure', 'cancelled'];
/** Job statuses where nothing has been applied yet: a saved job in one of these can be picked up again. */
const BEFORE_APPLY: readonly string[] = ['mapped', 'validated', 'review_required'];
/** Job statuses that end the wizard: nothing more can be done to the job from here. */
const TERMINAL: readonly string[] = ['completed', 'partial_failure', 'failed', 'cancelled'];

function Notice({ tone, title, children, action }: { tone: 'amber' | 'red' | 'blue' | 'emerald'; title: string; children: ReactNode; action?: ReactNode }) {
  return <Callout tone={tone} icon={tone === 'blue' ? <Info className="size-4" aria-hidden /> : undefined} title={title} action={action}>{children}</Callout>;
}

function StepBar({ step, conflicts }: { step: StepId; conflicts: number }) {
  const { tx } = useI18n();
  return <ol aria-label={tx(importMessages.steps)} className="grid grid-cols-4 gap-2">
    {STEPS.map(id => {
      const skipped = stepSkipped(id, conflicts), current = id === step, past = id < step && !skipped;
      return <li key={id} aria-current={current ? 'step' : undefined}
        className={cn('flex items-center gap-2 border-t-2 px-1 pt-2 text-sm', current ? 'border-accent-primary font-semibold text-text-primary' : past ? 'border-accent-success text-text-secondary' : 'border-border-subtle text-text-muted')}>
        <span aria-hidden className={cn('grid size-5 shrink-0 place-items-center rounded-pill text-xs', past ? 'bg-accent-success-soft text-text-success-label' : current ? 'bg-accent-primary-soft text-text-primary' : 'bg-surface-sunken')}>
          {past ? <Check className="size-3" /> : id}
        </span>
        <span>{tx(STEP_LABEL[id])}{skipped && step > 2 ? <span className="t-caption ml-1.5 text-text-muted">{tx(importMessages.notApplicable)}</span> : null}</span>
      </li>;
    })}
  </ol>;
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
  const { adapter, pageParam, revision, scope: { scopeId }, session, user } = usePlatform();
  const candidate = pageParam('variant');
  const variant = candidate === 'a' || candidate === 'b' ? candidate : null;
  const owner = useMemo(() => variant ? { adapter, session, revision, scopeId } : user.id,
    [adapter, revision, scopeId, session, user.id, variant]);
  const key = variant ? JSON.stringify([user.id, revision, scopeId, variant]) : user.id;
  return <ImportWizardFor key={key} owner={owner} variant={variant} onExit={onExit} />;
}

function ImportWizardFor({ owner, variant, onExit }: { owner: ImportDraftOwner; variant: 'a' | 'b' | null; onExit: (changed: boolean) => void }) {
  const { lang, t, tx, text: kernelText } = useI18n();
  const headers = importHeaders(lang);
  const { toast } = usePlatform();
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
  const [text, setText] = useState(saved?.text ?? '');
  const [sourceName, setSourceName] = useState<string | null>(saved?.sourceName ?? null);
  const [gridRows, setGridRows] = useState(saved?.grid?.rows ?? null);
  const [gridHasErrors, setGridHasErrors] = useState(saved?.grid?.hasErrors ?? false);
  /** A staged job saved by an earlier visit and not loaded yet; `failed` once cancelling it was refused. */
  const [resume, setResume] = useState<{ jobId: string; failed?: boolean } | null>(saved?.jobId ? { jobId: saved.jobId } : null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<{ text: Text; busy?: boolean } | null>(null);
  const [working, setWorking] = useState<Text | null>(null);
  const [leaving, setLeaving] = useState<{ error?: Text } | null>(null);
  const [phase, setPhase] = useState<'ready' | 'running' | 'stopped' | 'finished'>('ready');
  const [progress, setProgress] = useState<ApplyProgress | null>(null);
  const [end, setEnd] = useState<ApplyEnd | null>(null);
  const [result, setResult] = useState<ImportDetail | null>(null);
  const [revision, setRevision] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uid = useId();
  const running = useRef(false);
  const mounted = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);
  /** Row number after which keyboard focus continues once a skip has settled (Infinity: no row). */
  const refocus = useRef<number | null>(null);

  const job = plan?.detail.job ?? null;
  const rows = useMemo(() => plan?.rows ?? [], [plan]);
  const conflicts = useMemo(() => rows.filter(r => r.planState === 'conflict'), [rows]);
  const counts = countRows(rows);
  const parents = useMemo(() => countNewParents(rows), [rows]);
  const busy = working !== null || paste.pending || validate.pending || resolve.pending || cancel.pending;

  // Focus moves to the step heading on every step change (and on the first render).
  useEffect(() => { heading.current?.focus(); }, [step]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const activeJobId = job?.id ?? resume?.jobId ?? null;
  const finished = phase === 'finished';
  const usingGrid = variant !== null && (gridRows !== null || (text === '' && sourceName === null));
  const hasDraft = text.trim() !== '' || activeJobId !== null || gridHasErrors;
  const draftGrid = useMemo(() => gridRows === null ? {} : { grid: { rows: gridRows, hasErrors: gridHasErrors } }, [gridRows, gridHasErrors]);
  // The draft (text, file name, staged job) survives leaving through the menu; it ends with the apply or an explicit 그만두기.
  useEffect(() => {
    if (finished || !hasDraft) { clearDraft(owner); return; }
    writeDraft(owner, { text, sourceName, jobId: activeJobId, ...draftGrid });
  }, [finished, hasDraft, text, sourceName, activeJobId, owner, draftGrid]);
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

  const read = useCallback(async (jobId: string): Promise<Plan | null> => {
    const all = await fetchAllRows(page => fetchDetail({ jobId, ...page, sorting: [{ id: 'rowNo', desc: false }] }));
    if (!all.ok) { setError({ text: importMessages.jobReadFailed }); return null; }
    setPlan(all);
    return all;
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
    if (!next) return false;
    setError(null); setStep(next.detail.job.status === 'validated' ? 4 : 2); setRevision(n => n + 1);
    return true;
  }, [read, validate]);

  const submit = async () => {
    setError(null); setWorking(importMessages.checking);
    try {
      if (job) {
        if (!(await cancelJob())) { setError({ text: importMessages.cancelBeforeCheckFailed }); return; }
        setPlan(null);
      }
      const res = await paste.run({ text, ...(sourceName ? { sourceName } : {}) });
      if (res.outcome === 'invalid') { setError(pasteRefusalCopy(res.fieldErrors)); return; }
      if (res.outcome !== 'ok' || !res.data) { setError({ text: actionFailureCopy(res.outcome) }); return; }
      // The job exists on the server from here on: keep its id at once, so a failed read leaves 이어서 하기 (retry) and 새로 시작 (cancel).
      // Saved to the draft synchronously too: the passive effect would run only after a render, and an unmount mid-read must not lose the id.
      writeDraft(owner, { text, sourceName, jobId: res.data.jobId, ...draftGrid });
      setResume({ jobId: res.data.jobId });
      const staged = await read(res.data.jobId);
      if (staged) { setResume(null); await check(staged); }
    } catch {
      // The SDK rejects with AbortError when the screen goes away or the session changes mid-check; the saved draft keeps the job id.
      if (mounted.current) setError({ text: importMessages.checkIncomplete });
    } finally { setWorking(null); }
  };

  const recheck = async () => {
    if (!plan) return;
    setError(null); setWorking(importMessages.rechecking);
    try { await check(plan); } finally { setWorking(null); }
  };

  const skipRows = async (rowNos: number[], focusAfter = Number.POSITIVE_INFINITY) => {
    if (!plan || rowNos.length === 0) return;
    setError(null); setWorking(importMessages.resolving); refocus.current = focusAfter;
    try {
      const out = await resolveInBatches(resolve.run, plan.detail.job.id, rowNos, String(plan.detail.job.rowVersion));
      await read(plan.detail.job.id);
      if (!out.ok) setError({ text: out.outcome === 'conflict' ? importMessages.jobChanged : importMessages.skipSaveFailed });
    } finally { setWorking(null); }
  };

  const runApply = async () => {
    if (!plan || running.current) return;
    running.current = true;
    const before = { phase, end };
    setError(null); setEnd(null); setPhase('running'); setProgress(null);
    try {
      const fresh = await read(plan.detail.job.id);
      if (!mounted.current) return;
      if (!fresh) {
        // A resumed applying job may have rows applied already: keep its stopped recovery (다시 적용), never fall back to "nothing saved".
        if (before.phase === 'stopped') { setEnd(before.end); setPhase('stopped'); } else setPhase('ready');
        return;
      }
      const outcome = await runApplyLoop({
        step: expectedPlanVersion => apply.run({ jobId: plan.detail.job.id, expectedPlanVersion }) as Promise<ActionResult<ImportApplyResult>>,
        planVersion: fresh.detail.job.planVersion, onProgress: next => { if (mounted.current) setProgress(next); }, shouldStop: () => !mounted.current,
      });
      if (!mounted.current) return;
      const after = await fetchDetail({ jobId: plan.detail.job.id, page: 0, pageSize: 1 });
      if (!mounted.current) return;
      if (after.outcome === 'ok' && after.data) setResult(after.data); else if (outcome.kind === 'done') setResult(null);
      // Only a job that cannot change any more ends the wizard; a loop that merely stopped keeps its recovery and its cancellation.
      const status = after.outcome === 'ok' && after.data ? after.data.job.status : null;
      const terminal = outcome.kind === 'done' || outcome.kind === 'not_found' || (status !== null && TERMINAL.includes(status));
      setEnd(outcome); setPhase(terminal ? 'finished' : 'stopped'); setRevision(n => n + 1);
    } catch {
      // The SDK rejects with AbortError when the screen goes away or the session changes; only a still-mounted wizard needs an end state.
      if (mounted.current) { setEnd({ kind: 'failed' }); setPhase('stopped'); }
    } finally { running.current = false; }
  };

  /** Cancels the staged job with the version read just now; false when the server refused. */
  async function cancelJob(): Promise<boolean> {
    return activeJobId === null ? true : cancelJobById(activeJobId);
  }
  async function cancelJobById(jobId: string): Promise<boolean> {
    const latest = await fetchDetail({ jobId, page: 0, pageSize: 1 });
    if (latest.outcome !== 'ok' || !latest.data) return false;
    if (LEAVE_BLOCKED.includes(latest.data.job.status)) return true;
    const res = await cancel.run({ jobId }, { expectedVersion: String(latest.data.job.rowVersion) });
    return res.outcome === 'ok';
  }

  function resetInput() {
    setText(''); setSourceName(null); setGridRows(null); setGridHasErrors(false); setRevision(n => n + 1);
  }

  /** 이어서 하기: reloads the saved job; only one that has not started applying can be picked up. */
  const resumeJob = async () => {
    if (!resume) return;
    setError(null); setWorking(kernelText('loading'));
    try {
      const loaded = await read(resume.jobId);
      if (!loaded) return;
      const status = loaded.detail.job.status;
      if (status === 'applying') {
        // Rows may be applied already and the server accepts further apply calls: keep the job and offer 다시 적용 (or an informed exit).
        setResume(null); setEnd({ kind: 'failed' }); setPhase('stopped'); setStep(4); setRevision(n => n + 1);
        return;
      }
      if (!BEFORE_APPLY.includes(status)) { setResume(null); setPlan(null); resetInput(); setError({ text: importMessages.cannotResume }); return; }
      setResume(null);
      if (status === 'mapped') await check(loaded); else { setStep(2); setRevision(n => n + 1); }
    } finally { setWorking(null); }
  };
  /** 새로 시작: cancels the saved job, then drops the saved text. `force` starts over even though the job could not be cancelled. */
  const startFresh = async (force = false) => {
    if (!resume) return;
    setError(null); setWorking(importMessages.canceling);
    try {
      if (!force && !(await cancelJobById(resume.jobId))) {
        setResume({ jobId: resume.jobId, failed: true });
        setError({ text: importMessages.cancelDraftFailed });
        return;
      }
      setResume(null); resetInput();
    } finally { setWorking(null); }
  };

  const requestExit = () => {
    if (phase === 'finished') { onExit(true); return; }
    if (!hasDraft) { onExit(false); return; }
    setLeaving({});
  };
  const confirmExit = async (force = false) => {
    if (!force && !(await cancelJob())) { setLeaving({ error: importMessages.cancelExitFailed }); return; }
    clearDraft(owner);
    onExit(false);
  };

  const ended = finished || phase === 'stopped';
  const unresolved = conflicts.filter(r => r.resolution !== 'skip');
  const headingText = `${step}. ${tx(STEP_LABEL[step])}`;

  let body: ReactNode;
  // Why «검사» is off, named under it (#2574 variant b): the earlier job's choice comes first, as its notice says.
  const checkBlockers: readonly [boolean, string][] = [
    [resume !== null, tx(importMessages.resumeBeforeCheck)],
    [gridHasErrors, tx(importMessages.gridErrorsBeforeCheck)],
    [text.trim() === '', tx(importMessages.pasteBeforeCheck)],
  ];
  const checkBlocked = checkBlockers.find(([blocking]) => blocking)?.[1];
  if (step === 1) {
    const dataRows = usingGrid ? gridRows?.filter(row => row.some(cell => cell.trim() !== '')).length ?? 0
      : Math.max(0, text.split(/\r\n|\n|\r/).filter(l => l.trim() !== '').length - 1);
    body = <div className="grid gap-4">
      {resume && <Notice tone="blue" title={tx(importMessages.canResume)}
        action={<div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={() => { void resumeJob(); }}>{tx(importMessages.resume)}</Button>
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { void startFresh(); }}>{tx(importMessages.freshStart)}</Button>
          {resume.failed && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { void startFresh(true); }}>{tx(importMessages.freshAnyway)}</Button>}
        </div>}>{tx(importMessages.resumeHelp)}</Notice>}
      <div className="grid gap-1.5">
        {!usingGrid && <FieldLabel htmlFor={`${uid}-paste`}>{tx(importMessages.pasteList)}</FieldLabel>}
        <p id={`${uid}-help`} className="text-sm text-text-secondary">{tx(usingGrid ? importMessages.gridHelp : importMessages.pasteHelp)}</p>
        {usingGrid ? <PastedRowsInput key={revision} label={tx(importMessages.pasteList)} describedBy={`${uid}-help ${uid}-limit`}
          pasteFirst={variant === 'b'} disabled={busy} maxRows={PASTE_ROW_LIMIT} {...(gridRows ? { initialRows: gridRows } : {})}
          columns={[
            { label: tx(importMessages.makerName), required: true },
            { label: tx(importMessages.processName) },
            { label: tx(modelsMessages.name), required: true },
          ]}
          onChange={(_rows, errors) => setGridHasErrors(errors.length > 0)}
          onDraftChange={next => { setGridRows(next); setText(importGridText(next)); }} />
          : <div className="t-mono"><Textarea id={`${uid}-paste`} aria-describedby={`${uid}-help ${uid}-limit`} rows={12} value={text} spellCheck={false}
            onChange={e => setText(e.target.value)} placeholder={`${headers.join('\t')}\n${EXAMPLE.rows[0]!.join('\t')}`} /></div>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p id={`${uid}-limit`} className="t-caption text-text-muted">{tx(importMessages.rowLimit(PASTE_ROW_LIMIT))}{dataRows > 0 && <span className="tabular">{tx(importMessages.pastedRows(dataRows))}</span>}{sourceName && <span>{tx(importMessages.file(sourceName))}</span>}</p>
          <div className="flex flex-wrap gap-2">
            {!usingGrid && <Button type="button" size="sm" variant="secondary" onClick={() => { void copyText(TEMPLATE_HEADER).then(ok => toast(ok ? tx(importMessages.headerCopied) : tx(importMessages.copyFailed), { tone: ok ? 'info' : 'warning' })); }}>{tx(importMessages.copyTemplate)}</Button>}
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => fileInput.current?.click()}>{tx(importMessages.openCsv)}</Button>
            <input ref={fileInput} type="file" accept=".csv,text/csv" aria-label={tx(importMessages.selectCsv)} tabIndex={-1} className="sr-only" onChange={e => {
              const file = e.target.files?.[0]; e.target.value = '';
              if (file) void file.text().then(content => {
                setGridRows(null); setGridHasErrors(false); setText(content); setSourceName(file.name); setError(null);
              }).catch(() => setError({ text: commonMessages.fileReadFailed }));
            }} />
          </div>
        </div>
      </div>
      {!usingGrid && <figure className="grid gap-1.5">
        <figcaption className="t-caption text-text-muted">{tx(importMessages.example)}</figcaption>
        <Table className="max-w-xl">
          <TableHeader><TableRow>{headers.map(h => <TableHead key={h} scope="col">{h}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{EXAMPLE.rows.map(r => <TableRow key={r.join()}>{r.map((c, i) => <TableCell key={i}>{c}</TableCell>)}</TableRow>)}</TableBody>
        </Table>
      </figure>}
    </div>;
  } else if (step === 2 && job && plan) {
    body = <div className="grid gap-3">
      <Notice tone="blue" title={tx(importMessages.nothingSaved)}>{tx(importMessages.checkOnly)}</Notice>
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
    const doneEnd = end?.kind === 'done' ? end : null;
    const live: ImportApplyCounts | null = result?.applyCounts ?? doneEnd?.counts ?? progress?.counts ?? null;
    const total = rows.length;
    const doneRows = progress ? total - progress.remaining : 0;
    const status = result?.job.status ?? doneEnd?.status ?? job.status;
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
        action={end.kind === 'conflict' ? <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { setPhase('ready'); void recheck(); }}>{tx(importMessages.recheck)}</Button> : undefined}>{applyEndText(end, lang)}</Notice>}
      {finished && end?.kind === 'done' && <Notice tone={end.status === 'completed' ? 'emerald' : 'amber'} title={end.status === 'completed' ? tx(importMessages.didApply) : tx(importMessages.someFailed)}>
        {end.status === 'completed' ? tx(importMessages.catalogUpdated) : tx(importMessages.retryOnlyFailures)}</Notice>}
      {(phase !== 'ready') && live && <Counts items={[[tx(importMessages.applied), live.applied, 'success'], [tx(importMessages.unchanged), live.unchanged, 'neutral'], [tx(importMessages.skipped), live.skipped, 'neutral'], [tx(importMessages.excluded), live.excluded, 'neutral'], [tx(importMessages.failed), live.failed, live.failed > 0 ? 'danger' : 'neutral'],
        ...(live.unresolved > 0 ? [[tx(importMessages.unresolved), live.unresolved, 'warning'] as const] : [])]} />}
      {ended && <p className="t-caption text-text-muted">{tx(importMessages.jobStatus)} {tx(JOB_STATUS_COPY[status])}</p>}
      {ended && <ImportRowsTable key={`result:${revision}`} mode="result" title={tx(importMessages.resultRows)} jobId={job.id} mapping={job.mapping} fetchDetail={fetchDetail} onDetail={() => undefined} />}
    </div>;
  } else body = <p className="text-sm text-text-muted">{t('loading')}</p>;

  // The loop's own terminal status stands in when re-reading the job failed, so the retry button is never lost.
  const partial = finished && (result?.job.status ?? (end?.kind === 'done' ? end.status : job?.status)) === 'partial_failure';
  const footer = <footer className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-card elevation-panel px-4 py-2.5">
    <div className="flex gap-2">
      {step === 2 && <Button type="button" variant="secondary" disabled={busy} onClick={() => { setStep(1); }}>{tx(importMessages.pasteAgain)}</Button>}
      {(step === 3 || (step === 4 && phase === 'ready')) && <Button type="button" variant="secondary" disabled={busy} onClick={() => setStep(previousStep(step, conflicts.length))}>{tx(importMessages.previous)}</Button>}
    </div>
    <div className="flex items-center gap-2">
      {working && <span role="status" className="t-caption text-text-muted">{tx(working)}</span>}
      {step === 1 && <Button type="button" disabled={busy || checkBlocked !== undefined} {...(checkBlocked !== undefined && !busy ? { disabledReason: checkBlocked } : {})} onClick={() => { void submit(); }}>{tx(importMessages.check)}</Button>}
      {step === 2 && <><Button type="button" variant="secondary" disabled={busy} onClick={() => { void recheck(); }}>{tx(importMessages.recheck)}</Button>
        <Button type="button" disabled={busy} onClick={() => setStep(nextStep(2, counts.conflict))}>{tx(importMessages.next)}</Button></>}
      {step === 3 && <Button type="button" data-next-step disabled={busy || unresolved.length > 0} onClick={() => setStep(nextStep(3, conflicts.length))}>{tx(importMessages.next)}</Button>}
      {step === 4 && phase === 'ready' && <Button type="button" disabled={busy} onClick={() => { void runApply(); }}>{t('apply')}</Button>}
      {step === 4 && phase === 'stopped' && end?.kind !== 'conflict' && <Button type="button" disabled={busy} onClick={() => { void runApply(); }}>{tx(importMessages.applyAgain)}</Button>}
      {partial && <Button type="button" variant="secondary" disabled={busy} onClick={() => { void runApply(); }}>{tx(importMessages.retryFailed)}</Button>}
      {finished && <Button type="button" onClick={() => onExit(true)}>{tx(importMessages.backToCatalog)}</Button>}
    </div>
  </footer>;

  return <div ref={rootRef} className="grid min-w-0 gap-3">
    <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-surface-card elevation-panel px-4 py-3">
      <div><h2 className="text-base font-semibold text-text-primary">{tx(importMessages.title)}</h2>
        <p className="t-caption text-text-muted">{tx(importMessages.description)}</p></div>
      <Button type="button" variant="ghost" size="sm" disabled={phase === 'running'} onClick={requestExit}><X className="size-4" aria-hidden />{tx(importMessages.backToList)}</Button>
    </div>
    <StepBar step={step} conflicts={job ? conflicts.length : 1} />
    <section aria-labelledby={`${uid}-heading`} className="rounded-lg border border-border-subtle bg-surface-card elevation-panel p-4">
      <h3 id={`${uid}-heading`} ref={heading} tabIndex={-1} className="mb-3 text-sm font-semibold text-text-primary outline-none">{headingText}</h3>
      {error && <div className="mb-3"><Notice tone={error.busy ? 'amber' : 'red'} title={error.busy ? tx(importMessages.checkUnavailable) : tx(importMessages.couldNotContinue)}>{tx(error.text)}</Notice></div>}
      {body}
    </section>
    {footer}
    <AlertDialog open={leaving !== null} onOpenChange={open => { if (!open) setLeaving(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tx(importMessages.leaveTitle)}</AlertDialogTitle>
          <AlertDialogDescription>{phase === 'stopped' && ((progress?.counts.applied ?? plan?.detail.applyCounts.applied ?? 0) > 0 || job?.status === 'applying')
            ? tx(importMessages.leavePartial)
            : tx(importMessages.leaveBeforeApply)}</AlertDialogDescription>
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
