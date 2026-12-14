import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useMessages } from '@ap/kernel';
import { Button, FieldLabel, FormField, Input } from '@ap/ui';
import { X } from 'lucide-react';
import type { StatusChangeTarget } from '../status-change/StatusChangeControl';
import {
  hasRetryableRows, planRun, rememberConfirmations, settledAttempts, waitingRows,
  type AttemptRecords, type ConfirmationLedger, type RunMode,
} from './batchAttempts';
import { runBatch } from './batchRun';

const messages = {
  selected: { ko: '{count}개 선택', en: '{count} selected' },
  reason: { ko: '사유', en: 'Reason' },
  required: { ko: '필수', en: 'Required' },
  requiredReasonPlaceholder: { ko: '사유 (필수)', en: 'Reason *' },
  reasonRequired: { ko: '사유를 입력해 주세요.', en: 'Enter a reason.' },
  running: { ko: '처리 중', en: 'Working' },
  resume: { ko: '{seconds}초 뒤 이어서 처리합니다', en: 'Resuming in {seconds} seconds' },
  resumeShort: { ko: '{seconds}초 뒤 재개', en: 'In {seconds}s' },
  remaining: { ko: '남은 행 {count}개', en: 'Rows remaining: {count}' },
  remainingShort: { ko: '{count}개 남음', en: '{count} left' },
  waiting: { ko: '대기 중', en: 'Waiting' },
  results: { ko: '{succeeded}개 완료 · {failed}개 실패', en: '{succeeded} succeeded · {failed} failed' },
  retry: { ko: '실패한 행만 다시 시도', en: 'Retry failed rows' },
  earlierUnknown: { ko: '이전 실행의 미확정 결과', en: 'Earlier unconfirmed results' },
  confirmAgain: { ko: '{action} 결과 확인', en: 'Confirm {action} results' },
  clear: { ko: '선택 해제', en: 'Clear selection' },
  unexpected: { ko: '처리 결과를 확인하지 못했습니다.', en: 'Could not confirm the result.' },
};

export type BatchRowOutcome =
  | { kind: 'done' }
  | { kind: 'refused'; message: string }
  | { kind: 'gone' }
  | { kind: 'unknown'; message: string }
  | { kind: 'retry-after'; seconds: number; message: string };

export type BatchSendAttempt =
  /** First send of the prepared request. */
  | 'first'
  /** Resend after all earlier sends of this request were unapplied. */
  | 'after-unapplied'
  /** Confirm an earlier unknown result by replaying with the same key. */
  | 'after-unknown';

export type BatchAction<Row, Request> = {
  id: string;
  label: string | ((count: number) => string);
  tone?: 'danger';
  reason: StatusChangeTarget['reason'];
  reasonMaxLength?: number;
  /** Before each send except an unknown-result confirmation, return a refusal message, 'gone', or null to proceed. */
  canSend(row: Row): null | string | 'gone';
  /** Capture the approved reason, request identity and permission boundary once per attempt. */
  prepare(row: Row, reason: string | undefined): Request;
  /**
   * Check the prepared request's permission boundary before sending. A resend reuses the prepared request.
   * `retry-after` means this send was not applied.
   * Cancellation or deselection may discard an unapplied request and let a later run prepare anew.
   * Keep an unknown request until confirmed. A run's result counts only the rows that run planned.
   */
  send(request: Request, ctx: { signal: AbortSignal; attempt: BatchSendAttempt }): Promise<BatchRowOutcome>;
};

export type BatchActionBarProps<Row, Request> = {
  rows: readonly Row[];
  /** Use the explicit IDs from the table's selection, resolved against rows. */
  selectedIds: readonly string[];
  getRowId(row: Row): string;
  getRowLabel(row: Row): string;
  actions: readonly BatchAction<Row, Request>[];
  /** Subtract the reported IDs from the current selection as each row succeeds. */
  onRowsSucceeded(ids: readonly string[]): void;
  /** Remove selected IDs found missing before a write could have been applied. */
  onRowsUnavailable?(ids: readonly string[]): void;
  /** Lock the consumer's selection synchronously while the signal is present. */
  onRunChange?(signal: AbortSignal | null): void;
  /** One notification per run with at least one new success. */
  onSuccess?(count: number): void;
  /** Report settled outcomes when an unmount interrupts a wait. */
  onLeaveDuringWait?: LeaveNotice;
  onClear?(): void;
  /** Places compact selection controls in a caller-owned toolbar. Results stay where the bar is mounted. */
  renderToolbar?(controls: ReactNode): ReactNode;
};

type LeaveNotice = (succeeded: number, failures: readonly { label: string; reason: string }[]) => void;
type Batch<Request> = { actionId: string; records: AttemptRecords<Request> };
type RunPhase<Request> =
  | { kind: 'idle' | 'running'; batch?: Batch<Request> }
  | { kind: 'waiting'; seconds: number; batch: Batch<Request> };
type ActiveRun<Request> = {
  controller: AbortController;
  unlock(): void;
  onLeaveDuringWait: LeaveNotice | undefined;
  succeededBefore: number;
  wait?: Batch<Request>;
};

function summarize<Request>(records: AttemptRecords<Request>) {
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

export function BatchActionBar<Row, Request>({
  rows, selectedIds, getRowId, getRowLabel, actions, onRowsSucceeded, onRowsUnavailable, onRunChange, onSuccess, onLeaveDuringWait, onClear, renderToolbar,
}: BatchActionBarProps<Row, Request>) {
  const t = useMessages(messages);
  const reasonId = useId();
  const countId = useId();
  const reasonInput = useRef<HTMLInputElement>(null);
  const focusOnReveal = useRef(false);
  const runFocusOrigin = useRef<Element | null>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const activeRun = useRef<ActiveRun<Request> | null>(null);
  const [confirmations, setConfirmations] = useState<ConfirmationLedger<Request>>(() => new Map());
  const [draft, setDraft] = useState<{ actionId: string; reason: string; showReasonError?: boolean } | null>(null);
  const [phase, setPhase] = useState<RunPhase<Request>>({ kind: 'idle' });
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
    const missing = selectedIds.filter(id => !byId.has(id) &&
      !actions.some(target => confirmations.get(target.id)?.has(id)));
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
  useLayoutEffect(() => {
    if (reasonError || focusOnReveal.current) reasonInput.current?.focus();
    focusOnReveal.current = false;
  }, [reasonError, action?.id]);
  useLayoutEffect(() => {
    const origin = runFocusOrigin.current;
    const summary = summaryRef.current;
    if (!origin || !summary) return;
    if (!pending) runFocusOrigin.current = null;
    const progress = progressRef.current;
    const { activeElement, body } = summary.ownerDocument;
    if (activeElement !== origin && activeElement !== progress && activeElement !== summary && activeElement !== body) return;
    const retry = retryRef.current;
    if (!pending && retry && !retry.disabled) retry.focus();
    else (progress ?? summary).focus();
  }, [phase, selectedIds.length, pending]);

  function press(target: BatchAction<Row, Request>) {
    const current = target.id === action?.id;
    if (target.reason === 'required' && (!current || !reason.trim())) {
      if (current && reasonError) reasonInput.current?.focus();
      else setDraft({ actionId: target.id, reason: current ? reason : '', showReasonError: true });
      return;
    }
    if (target.reason === 'optional' && !current) {
      // The newly mounted field takes over from the standalone action buttons.
      focusOnReveal.current = reasonInput.current === null;
      setDraft({ actionId: target.id, reason: '' });
    } else void execute(target, 'new', reason);
  }

  async function execute(target: BatchAction<Row, Request>, mode: RunMode, enteredReason?: string, retryRecords?: AttemptRecords<Request>) {
    if (activeRun.current || selection.size === 0) return;
    const sharedReason = target.reason === 'forbidden' ? undefined : enteredReason?.trim() || undefined;
    if (mode === 'new' && target.reason === 'required' && !sharedReason) return;
    const prior = retryRecords ?? confirmations.get(target.id) ?? new Map();
    const planned = planRun(selection, prior, sharedReason, mode);
    const controller = new AbortController();
    const unlock = () => onRunChange?.(null);
    const succeededBefore = mode === 'retry' ? summarize(prior).succeeded : 0;
    const run: ActiveRun<Request> = { controller, unlock, onLeaveDuringWait, succeededBefore };
    if (renderToolbar) runFocusOrigin.current = summaryRef.current?.ownerDocument.activeElement ?? null;
    activeRun.current = run;
    onRunChange?.(controller.signal);
    setPhase({ kind: 'running' });
    const records = await runBatch({
      actionId: target.id, records: planned, signal: controller.signal, getLive: () => latest.current,
      onRowsSucceeded, unexpected: t('unexpected'),
      onWait: (seconds, records) => {
        const batch = { actionId: target.id, records: new Map(records) };
        run.wait = batch;
        setPhase({ kind: 'waiting', seconds, batch });
      },
      onResume: () => {
        setPhase({ kind: 'running', batch: run.wait });
        delete run.wait;
      },
    });
    if (!records || controller.signal.aborted) return;
    setConfirmations(ledger => rememberConfirmations(ledger, target.id, records));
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
    runFocusOrigin.current = null;
    active?.controller.abort();
    activeRun.current = null;
    active?.unlock();
    setDraft(null);
    let batch: Batch<Request> | undefined;
    if (active && wait) {
      setConfirmations(ledger => rememberConfirmations(ledger, wait.actionId, wait.records));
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
  const waiting = phase.kind === 'waiting' && retryAction ? waitingRows(phase.batch.records, selection) : [];
  const results = phase.batch && summarize(phase.batch.records);
  const report = results && (phase.kind === 'idle' || results.succeeded > 0 || results.failures.length > 0) ? results : null;
  const earlierConfirmations = pending ? [] : actions.flatMap(target => {
    const retained = confirmations.get(target.id);
    if (!retained) return [];
    const earlier = new Map(retained);
    if (phase.batch?.actionId === target.id) {
      for (const id of phase.batch.records.keys()) earlier.delete(id);
    }
    if (earlier.size === 0) return [];
    const selectedCount = [...earlier.keys()].filter(id => selection.has(id)).length;
    return [{ target, records: earlier, selectedCount }];
  });
  const actionButtons = <div className={renderToolbar ? 'flex shrink-0 items-center gap-2 @max-xl/batch:gap-1' : 'flex flex-wrap items-center gap-2'}>
    {actions.map(target => {
      const label = typeof target.label === 'function' ? target.label(displayedSelectionCount) : target.label;
      return <Button key={target.id} type="button" size="toolbar" variant={target.tone === 'danger' ? 'destructive' : 'secondary'}
        disabled={pending || displayedSelectionCount === 0} onClick={() => press(target)}
        className={renderToolbar ? '@max-xl/batch:max-w-36 @max-xl/batch:whitespace-normal' : undefined}>
        {renderToolbar ? <span className="@max-xl/batch:leading-none">{label}</span> : label}
      </Button>;
    })}
    {onClear && <Button type="button" variant="ghost" size="toolbar" disabled={phase.kind === 'running'} onClick={clear}
      className={renderToolbar ? '@max-xl/batch:w-8' : undefined}
      aria-label={renderToolbar ? t('clear') : undefined} title={renderToolbar ? t('clear') : undefined}>
      {renderToolbar ? <>
        <span className="@max-xl/batch:hidden">{t('clear')}</span>
        <X aria-hidden className="hidden size-4 shrink-0 @max-xl/batch:inline-block" />
      </> : t('clear')}
    </Button>}
  </div>;
  const reasonErrorId = `${reasonId}-error`;
  const reasonProps = {
    ref: reasonInput,
    inputSize: 'toolbar' as const,
    maxLength: action?.reasonMaxLength,
    value: reason,
    'aria-invalid': reasonError || undefined,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      if (!action) return;
      const value = event.target.value;
      const empty = !value.trim();
      setDraft({ actionId: action.id, reason: renderToolbar && empty ? '' : value, showReasonError: Boolean(reasonError && empty) });
    },
  };
  const progress = <>
    {phase.kind === 'running' && t('running')}
    {phase.kind === 'waiting' && <>
      <span className="block">{t('resume', { seconds: phase.seconds })}</span>
      <span className="block">{t('remaining', { count: waiting.length })}</span>
    </>}
  </>;
  const inToolbar = Boolean(renderToolbar && hasSelection);
  const resultListProps = renderToolbar ? { tabIndex: 0 } : {};
  const resultScrollClass = renderToolbar ? ' max-h-24 overflow-y-auto wrap-anywhere' : '';
  const hasResults = report || earlierConfirmations.length > 0;
  const showPanel = renderToolbar ? hasResults || pending && !inToolbar || waiting.length > 0 : hasResults || hasSelection;
  return <div className={showPanel ? 'space-y-2 border border-border-subtle bg-surface-card p-3' : undefined}>
    {inToolbar && renderToolbar?.(
      <div className="@container/batch w-full min-w-0">
        <div role="group" aria-labelledby={countId} className="flex min-w-0 items-center gap-2 @max-xl/batch:gap-1">
          <span id={countId} className="shrink-0 text-sm font-medium tabular @max-xl/batch:sr-only">{t('selected', { count: displayedSelectionCount })}</span>
          {pending ?
            <div key="progress" ref={progressRef} tabIndex={-1} role="status" className="min-w-0 text-xs leading-tight @max-xl/batch:flex-1">
              {phase.kind === 'waiting' ? <>
                <div className="@max-xl/batch:sr-only">{progress}</div>
                <div aria-hidden="true" className="hidden @max-xl/batch:block">
                  <span className="block">{t('resumeShort', { seconds: phase.seconds })}</span>
                  <span className="block">{t('remainingShort', { count: waiting.length })}</span>
                </div>
              </> : progress}
            </div>
            : action && action.reason !== 'forbidden' && (
              <div className="flex min-w-16 items-center gap-2 @max-xl/batch:flex-1">
                <FieldLabel htmlFor={reasonId} className="shrink-0 @max-xl/batch:sr-only">
                  <span>{t('reason')}</span>
                  {action.reason === 'required' && <span aria-hidden="true" className="ml-1 text-xs font-normal text-text-secondary @max-xl/batch:hidden">{t('required')}</span>}
                </FieldLabel>
                <div className="w-44 min-w-16 @max-xl/batch:w-full">
                  <Input {...reasonProps} id={reasonId}
                    placeholder={t(action.reason === 'required' ? 'requiredReasonPlaceholder' : 'reason')}
                    compactPlaceholder
                    aria-required={action.reason === 'required' || undefined}
                    aria-describedby={reasonError ? reasonErrorId : undefined} />
                </div>
              </div>
            )}
          {actionButtons}
          {!pending && action && action.reason !== 'forbidden' && (
            <p id={reasonErrorId} aria-live="polite" className="min-w-0 flex-1 truncate text-xs leading-none text-text-danger-label @max-3xl/batch:sr-only">
              {reasonError && t('reasonRequired')}
            </p>
          )}
        </div>
      </div>,
    )}
    {hasSelection && !renderToolbar && <div className="flex flex-wrap items-start gap-2" aria-busy={pending}>
      <span className="flex h-8 items-center text-sm font-medium tabular">{t('selected', { count: displayedSelectionCount })}</span>
      <div className="flex min-w-0 flex-col gap-1.5">
        {action && action.reason !== 'forbidden' ? <FormField id={reasonId} label={t('reason')} required={action.reason === 'required'} requiredMark="text" requiredText={t('required')}
          action={actionButtons} {...(reasonError ? { describedBy: reasonErrorId } : {})}>
          {control => <Input {...control} {...reasonProps} disabled={pending} />}
        </FormField> : actionButtons}
        <p id={reasonErrorId} aria-live="polite" className={reasonError ? 'text-xs text-text-danger-label break-keep' : 'sr-only'}>
          {reasonError && t('reasonRequired')}
        </p>
      </div>
    </div>}
    <p ref={renderToolbar ? summaryRef : undefined} tabIndex={renderToolbar ? -1 : undefined}
      role="status" aria-live="polite" className={pending && !inToolbar || report ? 'text-sm' : 'sr-only'}>
      {!inToolbar && progress}
      {report && <span className="block">{t('results', { succeeded: report.succeeded, failed: report.failures.length })}</span>}
    </p>
    {phase.kind === 'waiting' && <ul {...resultListProps} className={`space-y-1 text-sm text-text-secondary${resultScrollClass}`}>
      {waiting.map(row => <li key={row.rowId}>{row.label} · {t('waiting')}</li>)}
    </ul>}
    {report && phase.batch && report.failures.length > 0 && <>
      <ul {...resultListProps} className={`space-y-1 text-sm text-accent-danger${resultScrollClass}`}>
        {report.failures.map(failure => <li key={failure.rowId}><strong>{failure.label}</strong> · {failure.reason}</li>)}
      </ul>
      <Button ref={renderToolbar ? retryRef : undefined} type="button" variant="secondary" size="toolbar" disabled={pending || !retryAction || !hasRetryableRows(phase.batch.records, selection)}
        onClick={() => {
          if (retryAction) void execute(retryAction, 'retry', undefined, phase.batch?.records);
        }}>{t('retry')}</Button>
    </>}
    {earlierConfirmations.map(({ target, records, selectedCount }) => <div key={target.id} className="space-y-1">
      <p className="text-sm text-text-secondary">{t('earlierUnknown')}</p>
      <ul {...resultListProps} aria-label={t('earlierUnknown')} className={`space-y-1 text-sm text-text-secondary${resultScrollClass}`}>
        {Array.from(records.values(), attempt =>
          <li key={attempt.rowId}><strong>{attempt.label}</strong> · {attempt.message}</li>)}
      </ul>
      <Button type="button" variant="secondary" size="toolbar" disabled={selectedCount === 0}
        onClick={() => void execute(target, 'retry', undefined, records)}>
        {t('confirmAgain', { action: typeof target.label === 'function' ? target.label(selectedCount || records.size) : target.label })}
      </Button>
    </div>)}
  </div>;
}
