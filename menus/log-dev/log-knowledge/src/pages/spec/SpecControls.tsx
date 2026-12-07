import type { ReactNode } from 'react';
import { useI18n, type Lang } from '@ap/kernel';
import type { FieldError, Text } from '@ap/contracts';
import { Button, FieldLabel, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea } from '@ap/ui';
import { commonMessages, specMessages } from '../../messages';

export function useSpecWords() {
  const { tx } = useI18n();
  return (ko: string, en: string) => tx({ ko, en });
}
/** Localized text of the spec actions' closed error vocabulary (the catalog's `fieldErrorText` pattern). */
const SPEC_CODE_TEXT: Record<string, Text> = {
  required: commonMessages.fieldRequired,
  too_long: specMessages.valueTooLong,
  too_large: specMessages.valueTooLarge,
  malformed: specMessages.checkTheFormat,
  rows_or_text: specMessages.conflictingDraftFormats,
  duplicate: specMessages.thisTargetAlreadyExists,
  not_found: specMessages.notFound,
  unexpected_field: specMessages.unknownField,
  target_mismatch: specMessages.targetNameMismatch,
  already_exists: specMessages.thisTargetAlreadyExists,
  overlap: specMessages.anotherChangeOverlapsThisTarget,
  too_many: specMessages.tooManyOpenChanges,
  empty: specMessages.emptyDraft,
  not_after_start: specMessages.endBeforeStart,
  already_retired: specMessages.thisChangeIsAlreadyRetired,
  not_set: specMessages.noRevalidationFlag,
  conflict: specMessages.anotherWriteCompletedFirst,
  none_published: specMessages.noReleasedSpecification,
  draft_exists: specMessages.anOpenDraftAlreadyExists,
  invalid_headers: specMessages.invalidTsvHeader,
  unknown_column: specMessages.unknownColumnName,
  duplicate_column: specMessages.duplicateColumnName,
  unexpected_value: specMessages.unexpectedColumnValue,
  too_many_cells: specMessages.tooManyTsvCells,
  unknown_value: specMessages.unknownTsvRowKind,
  cycle: specMessages.cyclicModuleHierarchy,
  self_relation: specMessages.selfRelation,
};
/** Where a wire error lands: the editor control that owns it and the part of the path worth showing. */
export type FieldRoute = (path: readonly string[]) => { control: string; path: readonly string[] } | null;
export type FieldFeedback = { fields: Record<string, string>; rest: string[] };
const MAX_LINES = 20;
/** Server field errors aggregated per editor control with a readable location and reason; errors no control owns
 *  come back in `rest` so the caller can show them next to the summary instead of dropping them. */
export function specFieldErrors(errors: readonly FieldError[], route: FieldRoute, lang: Lang = 'ko'): FieldFeedback {
  const tx = (text: Text) => text[lang];
  const place = (path: readonly string[]): string => {
    if (path[0] === 'text') {
      const line = path.find(part => part.startsWith('line ')), column = path.find(part => part.startsWith('column '));
      return [line ? tx(specMessages.tsvLine(line.slice(5))) : '', column ? column.slice(7) : ''].filter(Boolean).join(' · ');
    }
    return path.reduce((out, part) => /^\d+$/.test(part) ? `${out}[${part}]` : out ? `${out}.${part}` : part, '');
  };
  const lines: Record<string, string[]> = {}, rest: string[] = [], totals: Record<string, string> = {};
  let restTotal = '';
  for (const error of errors) {
    const known = SPEC_CODE_TEXT[error.code];
    const more = error.path[1] === 'more_errors' && error.path[0] === 'text';
    const reason = more ? tx(specMessages.tsvErrorTotal(error.code)) : tx(known ?? commonMessages.invalid);
    const target = route(error.path), where = more ? '' : place(target?.path ?? error.path);
    const line = where ? `${where}: ${reason}` : reason;
    // The server's total-error marker is kept apart from the detail-line budget: the display cut never replaces it.
    if (more) { if (target) totals[target.control] = line; else restTotal = line; continue; }
    if (target) (lines[target.control] ??= []).push(line); else rest.push(line);
  }
  const cut = (list: string[], total?: string) => [...(list.length > MAX_LINES ? [...list.slice(0, MAX_LINES), tx(specMessages.hiddenErrors(list.length - MAX_LINES))] : list), ...(total ? [total] : [])];
  const controls = new Set([...Object.keys(lines), ...Object.keys(totals)]);
  return { fields: Object.fromEntries([...controls].map(control => [control, cut(lines[control] ?? [], totals[control]).join('\n')])), rest: cut(rest, restTotal) };
}
export function SpecSelect({ label, value, options, onChange, disabled, hideLabel = false, width = 'full' }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void; disabled?: boolean; hideLabel?: boolean; width?: 'full' | 'content' }) {
  return <div className="grid min-w-0 gap-1 text-sm">{!hideLabel && <span className="text-text-secondary">{label}</span>}<Select value={value} onValueChange={onChange} disabled={disabled}>
    <SelectTrigger aria-label={label} className={width === 'content' ? 'w-auto min-w-0' : 'w-full min-w-0'}><SelectValue /></SelectTrigger><SelectContent>{options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
  </Select></div>;
}
export function SpecField({ id, label, value, onChange, multiline = false, disabled = false, hint, error, required = false, requiredText }: { id: string; label: string; value: string; onChange: (value: string) => void; multiline?: boolean; disabled?: boolean; hint?: ReactNode; error?: string; required?: boolean; requiredText?: string }) {
  const hintId = hint !== undefined && !error ? `${id}-hint` : undefined, errorId = error !== undefined ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const props = { id, value, disabled, onChange: (e: { target: { value: string } }) => onChange(e.target.value), 'aria-describedby': describedBy, ...(error ? { 'aria-invalid': true } : {}), ...(required ? { 'aria-required': true } : {}) };
  return <div className="grid gap-1.5"><FieldLabel htmlFor={id} required={required} requiredMark="text" requiredText={requiredText}>{label}</FieldLabel>{multiline ? <Textarea {...props} /> : <Input {...props} />}
    {error && <p id={errorId} className="whitespace-pre-line text-xs text-text-danger-label">{error}</p>}
    {hint && <p id={hintId} className="text-xs text-text-muted">{hint}</p>}
  </div>;
}
export function Pager({ page, size, total, onChange }: { page: number; size: number; total: number; onChange: (page: number) => void }) {
  const { tx } = useI18n();
  return <div className="flex items-center gap-2 text-xs"><Button size="sm" variant="secondary" disabled={page === 0} onClick={() => onChange(page - 1)}>{tx(specMessages.previous)}</Button><span>{page * size + (total ? 1 : 0)}–{Math.min(total, (page + 1) * size)} / {total}</span><Button size="sm" variant="secondary" disabled={(page + 1) * size >= total} onClick={() => onChange(page + 1)}>{tx(specMessages.next)}</Button></div>;
}
