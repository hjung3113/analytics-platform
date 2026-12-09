import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useMessages } from '@ap/kernel';
import { Button, FormField, Input, cn } from '@ap/ui';
import type { StatusChangeTarget } from '../status-change/StatusChangeControl';
import {
  applyOutcome, hasRetryableRows, isConfirmation, planRun, settledAttempts, waitingRows,
  type AttemptRecords, type RowOutcome, type RunMode,
} from './batchAttempts';

const messages = {
  selected: { ko: '{count}개 선택', en: '{count} selected' },
  reason: { ko: '사유', en: 'Reason' },
  required: { ko: '필수', en: 'Required' },
  reasonRequired: { ko: '사유를 입력해 주세요.', en: 'Enter a reason.' },
  running: { ko: '처리 중', en: 'Working' },
  resume: { ko: '{seconds}초 뒤 이어서 처리합니다', en: 'Resuming in {seconds} seconds' },
  remaining: { ko: '남은 행 {count}개', en: 'Rows remaining: {count}' },
  waiting: { ko: '대기 중', en: 'Waiting' },
  results: { ko: '{succeeded}개 완료 · {failed}개 실패', en: '{succeeded} succeeded · {failed} failed' },
  retry: { ko: '실패한 행만 다시 시도', en: 'Retry failed rows' },
  clear: { ko: '선택 해제', en: 'Clear selection' },
  unexpected: { ko: '처리 결과를 확인하지 못했습니다.', en: 'Could not confirm the result.' },
};

export type BatchActionRetry = { kind: 'active' | 'confirm'; run(signal: AbortSignal): Promise<BatchActionResult> };

export type BatchActionResult = { ok: true } | {
  ok: false;
  reason: string;
  /** The row left the list before the command was sent. Remove it from selection without recording a failure. */
  unavailable?: true;
  retryAfterSeconds?: number;
  /** Retains the approved command's identity. A confirmation may run after the row leaves the list. */
  retry?: BatchActionRetry;
};

export type BatchAction<Row> = {
  id: string;
  label: string | ((count: number) => string);
  tone?: 'danger';
  reason: StatusChangeTarget['reason'];
  reasonMaxLength?: number;
  /** Return a refusal message, a marker for a row no longer listed, or null to send it. */
  canRun(row: Row): string | { kind: 'unavailable' } | null;
  run(row: Row, reason: string | undefined): Promise<BatchActionResult>;
};

export type BatchActionBarProps<Row> = {
  rows: readonly Row[];
  /** Use the explicit IDs from the table's selection, resolved against rows. */
  selectedIds: readonly string[];
  getRowId(row: Row): string;
  getRowLabel(row: Row): string;
  actions: readonly BatchAction<Row>[];
  /** Subtract the reported IDs from the current selection as each row succeeds. */
  onRowsSucceeded(ids: readonly string[]): void;
  /** Remove selected IDs found missing before any command could be sent. */
  onRowsUnavailable?(ids: readonly string[]): void;
  /** Lock the consumer's selection synchronously while the signal is present. */
  onRunChange?(signal: AbortSignal | null): void;
  /** One notification per attempt with at least one success. */
  onSuccess?(count: number): void;
  /** Report settled outcomes when an unmount interrupts a wait. */
  onLeaveDuringWait?: LeaveNotice;
  onClear?(): void;
  className?: string;
};

type LeaveNotice = (succeeded: number, failures: readonly { label: string; reason: string }[]) => void;
type Batch = { actionId: string; records: AttemptRecords };
type RunPhase =
  | { kind: 'idle' | 'running'; batch?: Batch }
  | { kind: 'waiting'; seconds: number; batch: Batch };
type ActiveRun = {
  controller: AbortController;
  unlock(): void;
  onLeaveDuringWait: LeaveNotice | undefined;
  succeededBefore: number;
  wait?: Batch;
};

const MAX_TIMER_SECONDS = 2_147_483;

function waitForRetry(seconds: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, seconds * 1000);
    signal.addEventListener('abort', finish, { once: true });
  });
}

function summarize(records: AttemptRecords) {
  let succeeded = 0;
  const failures = [];
  for (const attempt of settledAttempts(records)) {
    if (attempt.state === 'settled-ok') succeeded++;
    if (attempt.state === 'settled-failed' || attempt.state === 'sent-unknown') {
      failures.push({ rowId: attempt.rowId, label: attempt.label, reason: attempt.message });
    }
  }
  return { succeeded, failures };
}

export function BatchActionBar<Row>({
  rows, selectedIds, getRowId, getRowLabel, actions, onRowsSucceeded, onRowsUnavailable, onRunChange, onSuccess, onLeaveDuringWait, onClear, className,
}: BatchActionBarProps<Row>) {
  const t = useMessages(messages);
  const reasonId = useId();
  const reasonInput = useRef<HTMLInputElement>(null);
  const activeRun = useRef<ActiveRun | null>(null);
  const [draft, setDraft] = useState<{ actionId: string; reason: string; showReasonError?: boolean } | null>(null);
  const [phase, setPhase] = useState<RunPhase>({ kind: 'idle' });
  const pending = phase.kind !== 'idle';
  if (!pending && selectedIds.length === 0 && draft !== null) setDraft(null);
  const action = actions.length === 1 ? actions[0] : actions.find(item => item.id === draft?.actionId);
  const reason = draft?.actionId === action?.id ? draft?.reason ?? '' : '';
  const reasonError = action?.reason === 'required' && draft?.actionId === action.id && draft.showReasonError && !reason.trim();
  const byId = new Map(rows.map(row => [getRowId(row), row]));
  const selection = new Map(selectedIds.map(id => {
    const row = byId.get(id);
    return [id, row === undefined ? undefined : getRowLabel(row)] as const;
  }));
  const retryAction = actions.find(item => item.id === phase.batch?.actionId);
  const current = { byId, selection, actions };
  const latest = useRef(current);
  useLayoutEffect(() => { latest.current = current; });
  useLayoutEffect(() => {
    if (pending || !onRowsUnavailable) return;
    const missing = selectedIds.filter(id => !byId.has(id) && !isConfirmation(phase.batch?.records.get(id)));
    if (missing.length > 0) onRowsUnavailable(missing);
  });
  useLayoutEffect(() => () => {
    const active = activeRun.current;
    if (!active) return;
    active.controller.abort();
    activeRun.current = null;
    active.unlock();
    if (!active.wait || !active.onLeaveDuringWait) return;
    const { succeeded, failures } = summarize(active.wait.records);
    if (succeeded > 0 || failures.length > 0) active.onLeaveDuringWait(succeeded, failures);
  }, []);
  useLayoutEffect(() => { if (reasonError) reasonInput.current?.focus(); }, [reasonError, action?.id]);

  function press(target: BatchAction<Row>) {
    const current = target.id === action?.id;
    if (target.reason === 'required' && (!current || !reason.trim())) {
      if (current && reasonError) reasonInput.current?.focus();
      else setDraft({ actionId: target.id, reason: current ? reason : '', showReasonError: true });
      return;
    }
    if (target.reason === 'optional' && !current) setDraft({ actionId: target.id, reason: '' });
    else void execute(target, 'new', reason);
  }

  async function execute(target: BatchAction<Row>, mode: RunMode, enteredReason?: string) {
    if (activeRun.current || selection.size === 0) return;
    const sharedReason = target.reason === 'forbidden' ? undefined : enteredReason?.trim() || undefined;
    if (mode === 'new' && target.reason === 'required' && !sharedReason) return;
    const prior = phase.batch?.actionId === target.id ? phase.batch.records : new Map();
    const records = planRun(selection, prior, sharedReason, mode);
    const controller = new AbortController();
    const unlock = () => onRunChange?.(null);
    const succeededBefore = mode === 'retry' ? summarize(prior).succeeded : 0;
    const run: ActiveRun = { controller, unlock, onLeaveDuringWait, succeededBefore };
    activeRun.current = run;
    onRunChange?.(controller.signal);
    setPhase({ kind: 'running' });
    for (const [id, planned] of records) {
      if (planned.state !== 'waiting') continue;
      let attempt = planned;
      while (!controller.signal.aborted) {
        const live = latest.current;
        const liveAction = live.actions.find(item => item.id === target.id);
        if (!liveAction || !live.selection.has(id)) break;
        const row = live.byId.get(id);
        const label = isConfirmation(attempt) ? attempt.label : live.selection.get(id) ?? attempt.label;
        let result: RowOutcome;
        try {
          if (attempt.retry?.kind === 'confirm') {
            result = await attempt.retry.run(controller.signal);
          } else {
            const blocked = row === undefined ? null : liveAction.canRun(row);
            if (row === undefined || (blocked !== null && typeof blocked !== 'string')) {
              result = { ok: false, unavailable: true };
            } else if (typeof blocked === 'string') {
              result = { ok: false, reason: blocked };
            } else {
              result = await (attempt.retry ? attempt.retry.run(controller.signal) : liveAction.run(row, attempt.reason));
            }
          }
        } catch {
          result = { ok: false, reason: t('unexpected') };
        }
        if (controller.signal.aborted) return;
        const outcome = applyOutcome({ ...attempt, label }, result);
        records.set(id, outcome.attempt);
        if (!('seconds' in outcome)) {
          if (outcome.attempt.state === 'settled-ok') onRowsSucceeded([id]);
          break;
        }
        attempt = outcome.attempt;
        const { seconds } = outcome;
        const batch: Batch = { actionId: target.id, records: new Map(records) };
        run.wait = batch;
        setPhase({ kind: 'waiting', seconds, batch });
        const retryAt = Date.now() + seconds * 1000;
        while (!controller.signal.aborted && Date.now() < retryAt) {
          await waitForRetry(Math.min(MAX_TIMER_SECONDS, (retryAt - Date.now()) / 1000), controller.signal);
        }
        if (controller.signal.aborted) return;
        delete run.wait;
        setPhase({ kind: 'running', batch });
      }
      // The selection or action can change before a queued request is sent.
      if (records.get(id)?.state !== 'waiting') continue;
      if (attempt.previous) records.set(id, attempt.previous);
      else records.delete(id);
    }
    if (controller.signal.aborted) return;
    activeRun.current = null;
    unlock();
    setPhase({ kind: 'idle', batch: { actionId: target.id, records } });
    const unavailable = Array.from(records.values())
      .filter(attempt => attempt.state === 'dropped-before-send')
      .map(attempt => attempt.rowId);
    if (unavailable.length > 0) onRowsUnavailable?.(unavailable);
    const completed = summarize(records);
    const newlySucceeded = completed.succeeded - succeededBefore;
    if (newlySucceeded > 0) onSuccess?.(newlySucceeded);
    if (mode === 'new' && completed.failures.length === 0) setDraft(null);
  }

  function clear() {
    const active = activeRun.current;
    const wait = active?.wait;
    if (active && !wait) return;
    active?.controller.abort();
    activeRun.current = null;
    active?.unlock();
    setDraft(null);
    let batch: Batch | undefined;
    if (active && wait) {
      const { succeeded, failures } = summarize(wait.records);
      const newlySucceeded = succeeded - active.succeededBefore;
      if (newlySucceeded > 0) onSuccess?.(newlySucceeded);
      if (succeeded > 0 || failures.length > 0) {
        const settled = settledAttempts(wait.records);
        batch = { actionId: wait.actionId, records: new Map(settled.map(attempt => [attempt.rowId, attempt])) };
      }
    }
    setPhase({ kind: 'idle', batch });
    onClear?.();
  }

  const hasSelection = selection.size > 0;
  const displayedSelectionCount = [...selection.values()].filter(label => label !== undefined).length;
  const waiting = phase.kind === 'waiting' ? waitingRows(phase.batch.records, selection) : [];
  const results = phase.batch && summarize(phase.batch.records);
  const report = results && (phase.kind === 'idle' || results.succeeded > 0 || results.failures.length > 0) ? results : null;
  return <div className={cn((hasSelection || report) && 'space-y-2 border border-border-subtle bg-surface-card p-3', className)}>
    {hasSelection && <div className="flex flex-wrap items-end gap-2" aria-busy={pending}>
      <span className="flex h-8 items-center text-sm font-medium tabular">{t('selected', { count: displayedSelectionCount })}</span>
      {action && action.reason !== 'forbidden' && <FormField id={reasonId} label={t('reason')} required={action.reason === 'required'} requiredMark="text" requiredText={t('required')}>
        {control => <Input {...control} ref={reasonInput} inputSize="toolbar" maxLength={action.reasonMaxLength} value={reason} disabled={pending}
          aria-invalid={reasonError || undefined} aria-describedby={reasonError ? `${reasonId}-error` : undefined}
          onChange={event => setDraft({ actionId: action.id, reason: event.target.value, showReasonError: Boolean(reasonError && !event.target.value.trim()) })} />}
      </FormField>}
      {actions.map(target => <Button key={target.id} type="button" size="toolbar" variant={target.tone === 'danger' ? 'destructive' : 'secondary'}
        disabled={pending || displayedSelectionCount === 0} onClick={() => press(target)}>
        {typeof target.label === 'function' ? target.label(displayedSelectionCount) : target.label}
      </Button>)}
      {onClear && <Button type="button" variant="ghost" size="toolbar" disabled={phase.kind === 'running'} onClick={clear}>{t('clear')}</Button>}
      <p id={`${reasonId}-error`} aria-live="polite" className={reasonError ? 'flex h-8 items-center text-xs text-text-danger-label' : 'sr-only'}>
        {reasonError && t('reasonRequired')}
      </p>
    </div>}
    <p role="status" aria-live="polite" className={pending || report ? 'text-sm' : 'sr-only'}>
      {phase.kind === 'running' && t('running')}
      {phase.kind === 'waiting' && <>
        <span className="block">{t('resume', { seconds: phase.seconds })}</span>
        <span className="block">{t('remaining', { count: waiting.length })}</span>
      </>}
      {report && <span className="block">{t('results', { succeeded: report.succeeded, failed: report.failures.length })}</span>}
    </p>
    {phase.kind === 'waiting' && <ul className="space-y-1 text-sm text-text-secondary">
      {waiting.map(row => <li key={row.rowId}>{row.label} · {t('waiting')}</li>)}
    </ul>}
    {report && phase.batch && report.failures.length > 0 && <>
      <ul className="space-y-1 text-sm text-accent-danger">
        {report.failures.map(failure => <li key={failure.rowId}><strong>{failure.label}</strong> · {failure.reason}</li>)}
      </ul>
      <Button type="button" variant="secondary" size="toolbar" disabled={pending || !retryAction || !hasRetryableRows(phase.batch.records, selection)}
        onClick={() => {
          if (retryAction) void execute(retryAction, 'retry');
        }}>{t('retry')}</Button>
    </>}
  </div>;
}
