import { useLayoutEffect, useRef, useState, type MouseEventHandler, type ReactNode, type RefObject } from 'react';
import { AlertTriangle, Check, ChevronDown, Clock3, Minus, UserRound, X } from 'lucide-react';
import { Button, Callout, FormField, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, StatusBadge, Stepper, Popover, PopoverContent, PopoverTrigger } from '@ap/ui';
import { GATE_TEXT, REASON_TEXT, STAGES, STAGE_TEXT, STATE_TEXT, type ProtectedPresentation, type ReadState, type WriteResult } from './contracts';
import { assertSubject, type SubjectHandle } from './readAdmission';
import { sharedText, writeErrorText } from './messages';
import { useHostText } from '../../lib/host/host-text';

export function formatModelLabel(code: string | null | undefined, name: string | null | undefined): string {
  const c = code?.trim() ?? '';
  const n = name?.trim() ?? '';
  if (c && n) return c === n ? c : `${c} · ${n}`;
  return c || n;
}
export function StateBadge({ value }: { value: string | null | undefined }) {
  const { tx } = useHostText();
  const good = value === 'pass' || value === 'PASS' || value === 'succeeded';
  const bad = value === 'fail' || value === 'FAIL' || value === 'failed';
  const warning = ['incomplete', 'ERROR', 'WARN', 'expired', 'lease_expired'].includes(value ?? '');
  const Icon = good ? Check : bad ? X : warning ? AlertTriangle : value === 'claimed' || value === 'queued' || value === 'running' ? Clock3 : Minus;
  const entry = STATE_TEXT[value ?? 'none'];
  return <StatusBadge tone={good ? 'success' : bad ? 'danger' : warning ? 'warning' : 'neutral'}><Icon className="size-3" aria-hidden />{entry ? tx(entry) : value ?? tx(sharedText.noVerdict)}</StatusBadge>;
}
export function GateBadge({ decision }: { decision?: string | null | undefined }) { const { tx } = useHostText(); return <StatusBadge tone="neutral" variant="outline"><UserRound className="size-3" aria-hidden />{tx(GATE_TEXT[decision ?? 'none'] ?? GATE_TEXT.none ?? { ko: '미결정', en: 'Undecided' })}</StatusBadge>; }
export function StageBadge({ stage }: { stage: string }) { const { tx } = useHostText(); const index = STAGES.indexOf(stage as typeof STAGES[number]); const label = STAGE_TEXT[stage]; return stage === 'cancelled' ? <StatusBadge tone="neutral"><X className="size-3" aria-hidden />{label ? tx(label) : stage}</StatusBadge> : <span className="text-sm">{label ? tx(label) : undefined} <span className="text-xs text-text-muted">· {index + 1}/5</span></span>; }
export function StageStepper({ stage }: { stage: string }) {
  const { tx } = useHostText();
  const currentIndex = STAGES.findIndex(id => id === stage);
  const steps = STAGES.map(id => {
    const label = STAGE_TEXT[id];
    return { id, label: label ? tx(label) : id };
  });
  return <Stepper
    aria-label={tx(sharedText.stage)}
    completedLabel={tx(sharedText.stageDone)}
    steps={steps}
    current={stage}
    completed={STAGES.filter((_, index) => index < currentIndex)}
  />;
}
export function ReadEmpty({ text, action }: { text: string; action?: ReactNode }) {
  const status = <p role="status" className="text-sm text-text-secondary">{text}</p>;
  return action ? <div className="grid justify-items-start gap-2">{status}{action}</div> : status;
}

export function ReadView<T>({ query, empty, emptyAction, children }: { query: ReadState<T>; empty?: string; emptyAction?: ReactNode; children(data: T): ReactNode }) {
  const { tx } = useHostText();
  if (query.status === 'loading') return <p role="status" className="text-sm text-text-secondary">{tx(sharedText.loading)}</p>;
  if (query.notice) return query.notice;
  if (query.status === 'error') return <Callout size="compact" tone="red" title={query.denied ? tx(sharedText.denied) : tx(sharedText.loadError)} action={<Button type="button" variant="secondary" size="toolbar" onClick={query.retry}>{tx(sharedText.retry)}</Button>}>{null}</Callout>;
  if (!query.data) return <ReadEmpty text={empty ?? tx(sharedText.notFound)} action={emptyAction} />;
  return children(query.data);
}
export function HeldRegion<T>({ ui, subject, outcome, children, ...region }: {
  ui: Pick<ProtectedPresentation, 'region'>;
  subject: SubjectHandle<T>;
  outcome: ReactNode;
  announce?: boolean;
  standIn?: ReactNode;
  className?: string;
  children(value: T): ReactNode;
}) {
  assertSubject(subject);
  return ui.region({
    ...region,
    identity: subject.key,
    reading: subject.keepsHeldOutput,
    terminal: !subject.isHeld && !subject.keepsHeldOutput,
    children: subject.value === null ? outcome : children(subject.value),
  });
}

export function Choice({ label, value, onChange, onReselect, options, disabled = false }: {
  label: string; value: string; onChange(value: string): void; onReselect?(value: string): void;
  options: readonly (readonly [string, string])[]; disabled?: boolean;
}) {
  return <div className="grid min-w-0 content-start gap-2"><span className="text-xs text-text-secondary">{label}</span>
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label}><SelectValue>{onReselect && options.find(([id]) => id === value)?.[1]}</SelectValue></SelectTrigger>
      <SelectContent>{options.map(([id, text]) => <SelectItem key={id} value={id}
        {...(id === value && onReselect && !disabled ? {
          // Select emits value changes only. Registration also needs deliberate selection of the derived value.
          onPointerUp: event => { if (event.pointerType === 'mouse') onReselect(id); },
          onClick: () => onReselect(id),
          onKeyDown: event => { if (event.key === 'Enter' || event.key === ' ') onReselect(id); },
        } : {})}>{text}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}
/** A select validated on submit (#2574): `FormField` names it, marks it «· 필수» and ties its error to the trigger. */
export function ChoiceField({ id, label, value, onChange, options, hint, error, errorRole, disabled = false, required = true }: {
  id: string;
  label: string;
  value: string;
  onChange(value: string): void;
  options: readonly (readonly [string, string])[];
  hint?: ReactNode;
  error?: string | undefined;
  errorRole?: 'alert';
  disabled?: boolean;
  required?: boolean;
}) {
  const { tx } = useHostText();
  return <FormField id={id} label={label} required={required} requiredMark="text" requiredText={tx(sharedText.requiredMark)} hint={hint} error={error} {...(errorRole ? { errorRole } : {})} className="min-w-0">
    {control => <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger {...control}><SelectValue /></SelectTrigger>
      <SelectContent>{options.map(([optionId, text]) => <SelectItem key={optionId} value={optionId}>{text}</SelectItem>)}</SelectContent>
    </Select>}
  </FormField>;
}
export const LIFECYCLE_PAGE_SIZE = 25;
export function hasPageNavigation(page: number, total: number) { return page > 0 || total > LIFECYCLE_PAGE_SIZE; }
/** Remembers whether a pager was shown for the current subject so it stays mounted through loading and failed page reads. */
export function usePagerShown(subjectKey: string, shown: boolean, settled: boolean): boolean {
  const [remembered, setRemembered] = useState<{ key: string; shown: boolean }>({ key: subjectKey, shown: false });
  const current = remembered.key === subjectKey ? remembered : { key: subjectKey, shown: false };
  const nextShown = shown ? true : settled ? false : current.shown;
  if (current.key !== remembered.key || nextShown !== current.shown) {
    setRemembered({ key: subjectKey, shown: nextShown });
  }
  return nextShown;
}
export function Pager({ page, total, size = LIFECYCLE_PAGE_SIZE, busy = false, onChange }: { page: number; total?: number | null; size?: number; busy?: boolean; onChange(page: number): void }) {
  const { tx } = useHostText();
  const knownTotal = !busy && total != null;
  const prevDisabled = busy || page === 0;
  const nextDisabled = busy || total == null || (page + 1) * size >= total;
  return <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 text-xs">
    <span>{knownTotal ? tx(sharedText.pageSummary(total, page + 1)) : tx(sharedText.pageNumber(page + 1))}</span>
    <Button type="button" variant="secondary" size="toolbar" aria-disabled={prevDisabled || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" onClick={() => { if (!prevDisabled) onChange(page - 1); }}>{tx(sharedText.previous)}</Button>
    <Button type="button" variant="secondary" size="toolbar" aria-disabled={nextDisabled || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" onClick={() => { if (!nextDisabled) onChange(page + 1); }}>{tx(sharedText.next)}</Button>
  </div>;
}
export function WriteError({ result, onRetry, retryDisabled = false, labels, successFocusRef }: { result: WriteResult | null; onRetry?: MouseEventHandler<HTMLButtonElement>; /** A request of the same action is in flight; the retry waits for it. */ retryDisabled?: boolean; labels?: Pick<typeof writeErrorText, 'fields' | 'reasons'> | undefined; /** Target focused when a focused retry button leaves on success (if focus dropped to body). */ successFocusRef?: RefObject<HTMLElement | null> }) {
  const { tx } = useHostText();
  const hadRetryFocusRef = useRef(false);
  const showing = !!result && result.outcome !== 'ok';
  useLayoutEffect(() => {
    if (!showing && hadRetryFocusRef.current) {
      hadRetryFocusRef.current = false;
      if (result?.outcome === 'ok' && document.activeElement === document.body) {
        successFocusRef?.current?.focus({ preventScroll: true });
      }
    }
  }, [showing, result?.outcome, successFocusRef]);
  if (!showing) return null;
  const message = result.outcome === 'conflict' ? tx(writeErrorText.conflict) : result.outcome === 'forbidden' ? tx(writeErrorText.forbidden) : result.outcome === 'unknown' ? tx(writeErrorText.unknown) : tx(writeErrorText.error);
  return <div role="alert" className="space-y-2 text-sm text-text-danger-label">
    <p>{message}</p>
    {result.fieldErrors.map(f => {
      const field = f.path[0] ?? '';
      const defaultReason = field === 'toStage' && f.code === 'open_round_exists'
        ? writeErrorText.stageBlockedByRound
        : REASON_TEXT[f.code] ?? writeErrorText.reasons[f.code] ?? writeErrorText.defaultReason;
      const reason = labels?.reasons[f.code] ?? defaultReason;
      return <p key={f.path.join('.')}>{tx(labels?.fields[field] ?? writeErrorText.fields[field] ?? writeErrorText.defaultField)}: {tx(reason)}</p>;
    })}
    {result.retry && onRetry ? <Button type="button" variant="secondary" size="toolbar" aria-disabled={retryDisabled || undefined} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" onFocus={() => { hadRetryFocusRef.current = true; }} onBlur={() => { hadRetryFocusRef.current = false; }} onClick={event => { if (!retryDisabled) onRetry(event); }}>{tx(writeErrorText.recheck)}</Button> : null}
  </div>;
}
export function Section({ title, children }: { title: string; children: ReactNode }) { return <section className="grid min-w-0 grid-cols-1 gap-3"><h2 className="text-sm font-semibold">{title}</h2>{children}</section>; }


/** Kernel rejects delivery on unmount/session change; that is supersession, not a failed server write. */
export function writeFailure(cause: unknown): WriteResult | null {
  return typeof cause === 'object' && cause !== null && 'name' in cause && cause.name === 'AbortError' ? null : { outcome: 'error', data: null, version: null, fieldErrors: [] };
}

/** Compact disclosure for filters and read-only metadata, using the shared overlay/focus lifecycle. */
/** `chevron` marks the triggers that open a filter panel, as the SDK filter controls do (#3728). */
export function Disclosure({ label, children, chevron = false }: { label: string; children: ReactNode; chevron?: boolean }) {
  return <Popover><PopoverTrigger asChild><Button variant="secondary" size="toolbar" className="min-w-0 max-w-full"><span className="min-w-0 truncate">{label}</span>{chevron ? <ChevronDown className="size-3.5 shrink-0" aria-hidden /> : null}</Button></PopoverTrigger><PopoverContent align="start" className="max-h-96 overflow-y-auto"><div className="grid min-w-0 grid-cols-1 gap-3 break-keep">{children}</div></PopoverContent></Popover>;
}
