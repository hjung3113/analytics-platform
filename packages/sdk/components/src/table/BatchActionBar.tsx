import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useMessages } from '@ap/kernel';
import { Button, FormField, Input, cn } from '@ap/ui';
import type { StatusChangeTarget } from '../status-change/StatusChangeControl';

const messages = {
  selected: { ko: '{count}개 선택', en: '{count} selected' },
  reason: { ko: '사유', en: 'Reason' },
  required: { ko: '필수', en: 'Required' },
  reasonRequired: { ko: '사유를 입력해 주세요.', en: 'Enter a reason.' },
  running: { ko: '처리 중', en: 'Working' },
  resume: { ko: '{seconds}초 뒤 이어서 처리합니다', en: 'Resuming in {seconds} seconds' },
  waiting: { ko: '대기 중', en: 'Waiting' },
  results: { ko: '{succeeded}개 완료 · {failed}개 실패', en: '{succeeded} succeeded · {failed} failed' },
  retry: { ko: '실패한 행만 다시 시도', en: 'Retry failed rows' },
  clear: { ko: '선택 해제', en: 'Clear selection' },
  unexpected: { ko: '처리 결과를 확인하지 못했습니다.', en: 'Could not confirm the result.' },
};

type BatchActionRetry = { kind: 'active' | 'confirm'; run(signal: AbortSignal): Promise<BatchActionResult> };

export type BatchActionResult = { ok: true } | {
  ok: false;
  reason: string;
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
  /** Subtract just these IDs from the current selection. */
  onRowsSucceeded(ids: readonly string[]): void;
  /** Remove selected IDs found missing before any command could be sent. */
  onRowsUnavailable?(ids: readonly string[]): void;
  /** Lock the consumer's selection synchronously while the signal is present. */
  onRunChange?(signal: AbortSignal | null): void;
  /** One notification per attempt with at least one success. */
  onSuccess?(count: number): void;
  onClear?(): void;
  className?: string;
};

type WaitingRow = { id: string; label: string };
type Failure = WaitingRow & { reason: string; retry?: BatchActionRetry };
type ActiveRun = { controller: AbortController; unlock(): void };
type RunPhase = { kind: 'idle' } | { kind: 'running' } | { kind: 'waiting'; seconds: number; rows: WaitingRow[] };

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
type Report = {
  actionId: string;
  reason: string | undefined;
  succeeded: number;
  failures: Failure[];
};

export function BatchActionBar<Row>({
  rows, selectedIds, getRowId, getRowLabel, actions, onRowsSucceeded, onRowsUnavailable, onRunChange, onSuccess, onClear, className,
}: BatchActionBarProps<Row>) {
  const t = useMessages(messages);
  const reasonId = useId();
  const reasonInput = useRef<HTMLInputElement>(null);
  const activeRun = useRef<ActiveRun | null>(null);
  const [draft, setDraft] = useState<{ actionId: string; reason: string; showReasonError?: boolean } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [phase, setPhase] = useState<RunPhase>({ kind: 'idle' });
  const pending = phase.kind !== 'idle';
  if (!pending && selectedIds.length === 0 && draft !== null) setDraft(null);
  const action = actions.length === 1 ? actions[0] : actions.find(item => item.id === draft?.actionId);
  const reason = draft?.actionId === action?.id ? draft?.reason ?? '' : '';
  const reasonError = action?.reason === 'required' && draft?.actionId === action.id && draft.showReasonError && !reason.trim();
  const byId = new Map(rows.map(row => [getRowId(row), row]));
  const retryAction = actions.find(item => item.id === report?.actionId);
  const selection = new Set(selectedIds);
  const retryRows = report?.failures.filter(failure =>
    selection.has(failure.id) && (byId.has(failure.id) || failure.retry?.kind === 'confirm'),
  ) ?? [];
  const current = { byId, selection, actions };
  const latest = useRef(current);
  useLayoutEffect(() => { latest.current = current; });
  useLayoutEffect(() => {
    if (pending || !onRowsUnavailable) return;
    const confirmations = new Set(report?.failures.filter(row => row.retry?.kind === 'confirm').map(row => row.id));
    const missing = selectedIds.filter(id => !byId.has(id) && !confirmations.has(id));
    if (missing.length > 0) onRowsUnavailable(missing);
  });
  useLayoutEffect(() => () => {
    const active = activeRun.current;
    if (!active) return;
    active.controller.abort();
    activeRun.current = null;
    active.unlock();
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
    else void execute(target, selectedIds, reason);
  }

  async function execute(
    target: BatchAction<Row>, candidates: readonly string[], enteredReason: string | undefined, previous?: Report,
  ) {
    if (activeRun.current || candidates.length === 0) return;
    const sharedReason = target.reason === 'forbidden' ? undefined : enteredReason?.trim() || undefined;
    if (target.reason === 'required' && !sharedReason) return;
    const controller = new AbortController();
    const unlock = () => onRunChange?.(null);
    activeRun.current = { controller, unlock };
    onRunChange?.(controller.signal);
    setPhase({ kind: 'running' });
    const snapshot = [...new Set(candidates)].filter(id => selection.has(id));
    const succeeded: string[] = [];
    const unavailable: string[] = [];
    const priorReport = report?.actionId === target.id ? report : null;
    const priorFailures = new Map((previous?.failures ?? priorReport?.failures.filter(row => row.retry?.kind === 'confirm'))
      ?.map(failure => [failure.id, failure]));
    for (const [index, id] of snapshot.entries()) {
      const prior = priorFailures.get(id);
      if (!previous && !byId.has(id) && prior?.retry?.kind === 'confirm') continue;
      priorFailures.delete(id);
      let retry = previous || priorReport?.reason === sharedReason ? prior?.retry : undefined;
      while (!controller.signal.aborted) {
        const live = latest.current;
        const liveAction = live.actions.find(item => item.id === target.id);
        if (!liveAction || !live.selection.has(id)) break;
        const row = live.byId.get(id);
        const displayedLabel = row === undefined ? undefined : getRowLabel(row);
        const label = retry?.kind === 'confirm' ? prior?.label ?? displayedLabel : displayedLabel;
        let result: BatchActionResult;
        try {
          if (retry?.kind === 'confirm') {
            result = await retry.run(controller.signal);
          } else {
            const blocked = row === undefined ? { kind: 'unavailable' } : liveAction.canRun(row);
            if (row === undefined || (blocked !== null && typeof blocked !== 'string')) {
              unavailable.push(id);
              break;
            }
            if (typeof blocked === 'string') {
              if (label !== undefined) priorFailures.set(id, { id, label, reason: blocked });
              break;
            }
            result = await (retry ? retry.run(controller.signal) : liveAction.run(row, sharedReason));
          }
        } catch {
          result = { ok: false, reason: t('unexpected') };
        }
        if (controller.signal.aborted) return;
        if (result.ok) {
          succeeded.push(id);
          break;
        }
        if (result.retryAfterSeconds !== undefined && Number.isFinite(result.retryAfterSeconds)) {
          const seconds = Math.max(1, Math.ceil(result.retryAfterSeconds));
          retry = result.retry ?? retry;
          const waiting = snapshot.slice(index).flatMap(waitingId => {
            if (!live.selection.has(waitingId)) return [];
            const waitingRow = live.byId.get(waitingId);
            const waitingLabel = waitingRow === undefined ? priorFailures.get(waitingId)?.label : getRowLabel(waitingRow);
            const name = waitingId === id ? label : waitingLabel;
            return name === undefined ? [] : [{ id: waitingId, label: name }];
          });
          setPhase({ kind: 'waiting', seconds, rows: waiting });
          const retryAt = Date.now() + seconds * 1000;
          while (!controller.signal.aborted && Date.now() < retryAt) {
            await waitForRetry(Math.min(MAX_TIMER_SECONDS, (retryAt - Date.now()) / 1000), controller.signal);
          }
          if (controller.signal.aborted) return;
          setPhase({ kind: 'running' });
          continue;
        }
        if (label !== undefined) {
          priorFailures.set(id, { id, label, reason: result.reason, ...(result.retry ? { retry: result.retry } : {}) });
        }
        break;
      }
    }
    if (controller.signal.aborted) return;
    const failures = [...priorFailures.values()];
    setReport({
      actionId: target.id, reason: sharedReason, succeeded: (previous?.succeeded ?? 0) + succeeded.length,
      failures,
    });
    activeRun.current = null;
    unlock();
    setPhase({ kind: 'idle' });
    if (unavailable.length > 0) onRowsUnavailable?.(unavailable);
    if (succeeded.length > 0) {
      onRowsSucceeded(succeeded);
      onSuccess?.(succeeded.length);
    }
    if (!previous && failures.length === 0) setDraft(null);
  }

  function clear() {
    const active = activeRun.current;
    if (active && phase.kind !== 'waiting') return;
    active?.controller.abort();
    activeRun.current = null;
    active?.unlock();
    setPhase({ kind: 'idle' });
    setDraft(null);
    setReport(null);
    onClear?.();
  }

  const hasSelection = selection.size > 0;
  const hasDisplayedSelection = selectedIds.some(id => byId.has(id));
  return <div className={cn((hasSelection || report) && 'space-y-2 border border-border-subtle bg-surface-card p-3', className)}>
    {hasSelection && <div className="flex flex-wrap items-end gap-2" aria-busy={pending}>
      <span className="flex h-8 items-center text-sm font-medium tabular">{t('selected', { count: selectedIds.length })}</span>
      {action && action.reason !== 'forbidden' && <FormField id={reasonId} label={t('reason')} required={action.reason === 'required'} requiredMark="text" requiredText={t('required')}>
        {control => <Input {...control} ref={reasonInput} inputSize="toolbar" maxLength={action.reasonMaxLength} value={reason} disabled={pending}
          aria-invalid={reasonError || undefined} aria-describedby={reasonError ? `${reasonId}-error` : undefined}
          onChange={event => setDraft({ actionId: action.id, reason: event.target.value, showReasonError: Boolean(reasonError && !event.target.value.trim()) })} />}
      </FormField>}
      {actions.map(target => <Button key={target.id} type="button" size="toolbar" variant={target.tone === 'danger' ? 'destructive' : 'secondary'}
        disabled={pending || !hasDisplayedSelection} onClick={() => press(target)}>
        {typeof target.label === 'function' ? target.label(selectedIds.length) : target.label}
      </Button>)}
      {onClear && <Button type="button" variant="ghost" size="toolbar" disabled={phase.kind === 'running'} onClick={clear}>{t('clear')}</Button>}
      <p id={`${reasonId}-error`} aria-live="polite" className={reasonError ? 'flex h-8 items-center text-xs text-text-danger-label' : 'sr-only'}>
        {reasonError && t('reasonRequired')}
      </p>
    </div>}
    <p role="status" aria-live="polite" className={pending || report ? 'text-sm' : 'sr-only'}>
      {phase.kind === 'running' && t('running')}
      {phase.kind === 'waiting' && t('resume', { seconds: phase.seconds })}
      {phase.kind === 'idle' && report && t('results', { succeeded: report.succeeded, failed: report.failures.length })}
    </p>
    {phase.kind === 'waiting' && <ul className="space-y-1 text-sm text-text-secondary">
      {phase.rows.map(row => <li key={row.id}>{row.label} · {t('waiting')}</li>)}
    </ul>}
    {report && report.failures.length > 0 && <>
      <ul className="space-y-1 text-sm text-accent-danger">
        {report.failures.map(failure => <li key={failure.id}><strong>{failure.label}</strong> · {failure.reason}</li>)}
      </ul>
      <Button type="button" variant="secondary" size="toolbar" disabled={pending || !retryAction || retryRows.length === 0}
        onClick={() => {
          if (retryAction) void execute(retryAction, retryRows.map(row => row.id), report.reason, report);
        }}>{t('retry')}</Button>
    </>}
  </div>;
}
