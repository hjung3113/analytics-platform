import type { ReactNode } from 'react';
import { Button, Callout, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, StatusBadge, personFallbackLabel, type useFocusHome } from '@ap/ui';
import type { Person, ReadState, Stale, WriteResult } from './contracts';
import { datasetMessages as m } from './messages';
import { useHostText, type HostText } from '../../lib/host/host-text';

export function datasetPersonLabel(person: Person, lang: keyof HostText): string {
  return personFallbackLabel({ ...person, unavailableText: m.nameUnavailable[lang] });
}

export const TAG_LABEL: Record<string, HostText> = { ...m.tag };
/** State codes shown as a badge; an unknown code stays literal, no value reads as no result. */
export function stateLabel(value: string | null | undefined, lang: keyof HostText): string {
  if (value == null) return m.noResult[lang];
  return (m.state as Record<string, HostText>)[value]?.[lang] ?? value;
}
const staleReason = (reason: string, lang: keyof HostText) => (m.staleReason as Record<string, HostText>)[reason]?.[lang] ?? reason;
/** A person's review label with its code; an unknown code stays literal. */
export function reviewLabel(label: string, lang: keyof HostText): string { return (m.reviewLabel as Record<string, HostText>)[label]?.[lang] ?? label; }
export function DatasetBadge({ value }: { value: string | null | undefined }) {
  const { lang } = useHostText();
  const success = ['PASS', 'fixed', 'available', 'match', 'pass'].includes(value ?? '');
  const danger = ['FAIL', 'regressed', 'failed', 'fail'].includes(value ?? '');
  const warning = ['WARN', 'hash_mismatch', 'expired', 'incomplete', 'ERROR'].includes(value ?? '');
  return <StatusBadge tone={success ? 'success' : danger ? 'danger' : warning ? 'warning' : 'neutral'}>{stateLabel(value, lang)}</StatusBadge>;
}
export function StaleBadge({ stale }: { stale: Stale | null | undefined }) {
  const { lang, tx } = useHostText();
  if (!stale) return null;
  return <div className="flex flex-wrap items-center gap-2 text-xs break-keep"><StatusBadge tone={stale.state === 'stale' ? 'warning' : 'neutral'}>{m.stale[stale.state][lang]}</StatusBadge>{stale.reasons.map(r => <span key={r}>{staleReason(r, lang)}</span>)}{stale.unknown.length ? <span className="text-text-muted">{tx(m.unknownPrefix(stale.unknown.map(r => staleReason(r, lang)).join(' · ')))}</span> : null}</div>;
}
/** The Validator error codes of the rerun comparison read; any other failed read keeps the generic message with Retry. */
export function comparisonFailureCode(data: unknown): keyof typeof m.comparisonFailure | undefined {
  if (!data || typeof data !== 'object' || !('fieldErrors' in data) || !Array.isArray(data.fieldErrors)) return undefined;
  for (const field of data.fieldErrors) {
    if (field && typeof field === 'object' && 'code' in field && typeof field.code === 'string' && Object.hasOwn(m.comparisonFailure, field.code)) return field.code as keyof typeof m.comparisonFailure;
  }
  return undefined;
}
export function ReadView<T>({ query, children, loading }: { query: ReadState<T>; children(data: T): ReactNode; loading?: ReactNode }) {
  const { tx } = useHostText();
  if (query.status === 'loading') return loading ?? <p role="status" className="text-sm text-text-secondary">{tx(m.loading)}</p>;
  const comparisonError = comparisonFailureCode(query.data);
  if (query.status === 'error' && !query.denied && comparisonError) return <Callout tone="red" title={tx(m.comparisonFailure[comparisonError])}>{null}</Callout>;
  if (query.notice) return query.notice;
  if (query.status === 'error') return <Callout tone="red" title={query.denied ? tx(m.read.denied) : tx(m.read.loadError)} action={<Button variant="secondary" size="toolbar" onClick={query.retry}>{tx(m.read.retry)}</Button>}>{null}</Callout>;
  if (!query.data) return <p role="status" className="text-sm text-text-secondary">{tx(m.read.notFound)}</p>;
  return children(query.data);
}
/** Trigger width per language: English filter labels («Recently updated») and a run's date and state are longer than Korean. */
const CHOICE_WIDTH = { filter: { ko: 'w-28 shrink-0', en: 'w-48 shrink-0' }, long: { ko: 'w-48 max-w-full', en: 'w-72 max-w-full' }, default: 'w-48 max-w-full' } as const;
export function Choice({ label, value, onChange, options, disabled = false, fullWidth = false, visibleLabel = false, filter = false, long = false }: { label: string; value: string; onChange(value: string): void; options: readonly (readonly [string, string])[]; disabled?: boolean; fullWidth?: boolean; visibleLabel?: boolean; filter?: boolean; long?: boolean }) {
  const { lang } = useHostText();
  const width = fullWidth ? 'w-full' : filter ? CHOICE_WIDTH.filter[lang] : long ? CHOICE_WIDTH.long[lang] : CHOICE_WIDTH.default;
  return <div className={width}>{visibleLabel ? <span className="mb-2 block text-sm">{label}</span> : null}<Select value={value} onValueChange={onChange} disabled={disabled}><SelectTrigger density="compact" className="text-left" aria-label={label}><SelectValue placeholder={label} /></SelectTrigger><SelectContent>{options.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent></Select></div>;
}
export function Pager({ page, total, size = 25, onChange, showCount = true }: { page: number; total: number; size?: number; onChange(page: number): void; showCount?: boolean }) {
  const { tx } = useHostText();
  return <div className="flex items-center justify-end gap-2 text-xs">{showCount ? <span>{tx(m.pageCount(total, page + 1))}</span> : null}<Button variant="secondary" size="toolbar" disabled={page === 0} onClick={() => onChange(page - 1)}>{tx(m.previous)}</Button><Button variant="secondary" size="toolbar" disabled={(page + 1) * size >= total} onClick={() => onChange(page + 1)}>{tx(m.next)}</Button></div>;
}
/** Takes the props of `useFocusHome`: the panel then keeps the focus of a control of its own that leaves. */
// eslint-disable-next-line shadcn/no-unknown-classes -- t-card-title is supplied by the platform host through @ap/ui/styles.css.
export function Panel({ title, children, ...home }: { title: string; children: ReactNode } & Partial<ReturnType<typeof useFocusHome<HTMLElement>>>) { return <section aria-label={title} className="min-w-0 space-y-3 outline-hidden rounded-lg border border-border-subtle bg-surface-card elevation-panel p-3" {...home}><h2 className="t-card-title">{title}</h2>{children}</section>; }
export function WriteError({ result, onRetry }: { result: WriteResult | null; onRetry(): void; }) {
  const { tx } = useHostText();
  if (!result || result.outcome === 'ok') return null;
  const limit = result.fieldErrors.some(f => f.code === 'suite.run_limit');
  const w = m.write;
  const message = limit ? w.runLimit : result.outcome === 'conflict' ? w.conflict : result.outcome === 'forbidden' ? w.forbidden : result.outcome === 'unknown' ? w.unknown : w.failed;
  return <div role="alert" className="space-y-2 text-sm text-text-danger-label"><p>{tx(message)}</p>{result.fieldErrors.filter(f => f.code !== 'suite.run_limit').map(f => <p key={f.path.join('.')}>{f.path.join('.')}: {f.code}</p>)}{result.retry ? <Button variant="secondary" size="toolbar" onClick={onRetry}>{tx(w.retry)}</Button> : null}</div>;
}
export function writeFailure(cause: unknown): WriteResult | null { return typeof cause === 'object' && cause !== null && 'name' in cause && cause.name === 'AbortError' ? null : { outcome: 'error', data: null, version: null, fieldErrors: [] }; }

export const pageSummary = (total: number, page: number, lang: keyof HostText): string => m.pageSummary(total, page + 1, Math.max(1, Math.ceil(total / 25)))[lang];
