import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useMessages } from '@ap/kernel';
import { Button, FormField, Input, cn } from '@ap/ui';
import type { StatusChangeTarget } from '../status-change/StatusChangeControl';

const messages = {
  selected: { ko: '{count}개 선택', en: '{count} selected' },
  reason: { ko: '사유', en: 'Reason' },
  required: { ko: '필수', en: 'Required' },
  reasonRequired: { ko: '사유를 입력해 주세요.', en: 'Enter a reason.' },
  running: { ko: '처리 중', en: 'Working' },
  results: { ko: '{succeeded}개 완료 · {failed}개 실패', en: '{succeeded} succeeded · {failed} failed' },
  retry: { ko: '실패한 행만 다시 시도', en: 'Retry failed rows' },
  clear: { ko: '선택 해제', en: 'Clear selection' },
  unexpected: { ko: '처리 결과를 확인하지 못했습니다.', en: 'Could not confirm the result.' },
  unavailable: { ko: '현재 목록에 없는 행입니다.', en: 'This row is unavailable in the current list.' },
};

export type BatchActionResult = { ok: true } | { ok: false; reason: string };

export type BatchAction<Row> = {
  id: string;
  label: string | ((count: number) => string);
  tone?: 'danger';
  reason: StatusChangeTarget['reason'];
  reasonMaxLength?: number;
  /** Return a user-facing refusal reason or null for a row that can be sent. */
  canRun(row: Row): string | null;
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
  /** One notification per attempt with at least one success. */
  onSuccess?(count: number): void;
  onClear?(): void;
  className?: string;
};

type Failure = { id: string; label: string; reason: string };
type Report = {
  actionId: string;
  reason: string | undefined;
  succeeded: number;
  failures: Failure[];
};

export function BatchActionBar<Row>({
  rows, selectedIds, getRowId, getRowLabel, actions, onRowsSucceeded, onSuccess, onClear, className,
}: BatchActionBarProps<Row>) {
  const t = useMessages(messages);
  const reasonId = useId();
  const reasonInput = useRef<HTMLInputElement>(null);
  const activeRun = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState<{ actionId: string; reason: string; showReasonError?: boolean } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [pending, setPending] = useState(false);
  if (!pending && selectedIds.length === 0 && draft !== null) setDraft(null);
  const action = actions.length === 1 ? actions[0] : actions.find(item => item.id === draft?.actionId);
  const reason = draft?.actionId === action?.id ? draft?.reason ?? '' : '';
  const reasonError = action?.reason === 'required' && draft?.actionId === action.id && draft.showReasonError && !reason.trim();
  const byId = new Map(rows.map(row => [getRowId(row), row]));
  const retryAction = actions.find(item => item.id === report?.actionId);
  const selection = new Set(selectedIds);
  const retryRows = report?.failures.filter(failure => selection.has(failure.id) && byId.has(failure.id)) ?? [];

  useEffect(() => () => activeRun.current?.abort(), []);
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
    activeRun.current = controller;
    setPending(true);
    const succeeded: string[] = [];
    const failures: Failure[] = [];
    const priorFailures = new Map(previous?.failures.map(failure => [failure.id, failure]));
    // Serial writes limit pressure on the command endpoint and let a refusal affect subsequent checks.
    for (const id of new Set(candidates)) {
      if (controller.signal.aborted) return;
      priorFailures.delete(id);
      const row = byId.get(id);
      if (row === undefined) {
        failures.push({ id, label: t('unavailable'), reason: t('unexpected') });
        continue;
      }
      const label = getRowLabel(row);
      try {
        const blocked = target.canRun(row);
        if (blocked !== null) {
          failures.push({ id, label, reason: blocked });
          continue;
        }
        const result = await target.run(row, sharedReason);
        if (result.ok) succeeded.push(id);
        else failures.push({ id, label, reason: result.reason });
      } catch {
        failures.push({ id, label, reason: t('unexpected') });
      }
    }
    if (controller.signal.aborted) return;
    setReport({
      actionId: target.id, reason: sharedReason, succeeded: (previous?.succeeded ?? 0) + succeeded.length,
      failures: [...priorFailures.values(), ...failures],
    });
    setPending(false);
    activeRun.current = null;
    if (succeeded.length > 0) {
      onRowsSucceeded(succeeded);
      onSuccess?.(succeeded.length);
    }
    if (!previous && failures.length === 0) setDraft(null);
  }

  const hasSelection = selectedIds.length > 0;
  return <div className={cn((hasSelection || report) && 'space-y-2 border border-border-subtle bg-surface-card p-3', className)}>
    {hasSelection && <div className="flex flex-wrap items-end gap-2" aria-busy={pending}>
      <span className="flex h-8 items-center text-sm font-medium tabular">{t('selected', { count: selectedIds.length })}</span>
      {action && action.reason !== 'forbidden' && <FormField id={reasonId} label={t('reason')} required={action.reason === 'required'} requiredMark="text" requiredText={t('required')}>
        {control => <Input {...control} ref={reasonInput} inputSize="toolbar" maxLength={action.reasonMaxLength} value={reason} disabled={pending}
          aria-invalid={reasonError || undefined} aria-describedby={reasonError ? `${reasonId}-error` : undefined}
          onChange={event => setDraft({ actionId: action.id, reason: event.target.value, showReasonError: Boolean(reasonError && !event.target.value.trim()) })} />}
      </FormField>}
      {actions.map(target => <Button key={target.id} type="button" size="toolbar" variant={target.tone === 'danger' ? 'destructive' : 'secondary'}
        disabled={pending} onClick={() => press(target)}>
        {typeof target.label === 'function' ? target.label(selectedIds.length) : target.label}
      </Button>)}
      {onClear && <Button type="button" variant="ghost" size="toolbar" disabled={pending} onClick={() => {
        setDraft(null);
        setReport(null);
        onClear();
      }}>{t('clear')}</Button>}
      <p id={`${reasonId}-error`} aria-live="polite" className={reasonError ? 'flex h-8 items-center text-xs text-text-danger-label' : 'sr-only'}>
        {reasonError && t('reasonRequired')}
      </p>
      {pending && <span className="text-sm text-text-secondary">{t('running')}</span>}
    </div>}
    <p role="status" aria-live="polite" className={report ? 'text-sm' : 'sr-only'}>
      {report && t('results', { succeeded: report.succeeded, failed: report.failures.length })}
    </p>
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
