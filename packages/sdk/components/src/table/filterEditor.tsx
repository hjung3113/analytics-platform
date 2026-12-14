/**
 * The one filter editor of PlatformDataTable (ADR-0105, 06 §15). A dialog for ONE field: operator select (only ops the field allows),
 * a value control per kind, 지우기 / 적용. The draft lives here; 적용/Enter applies one condition, Esc/outside discards (the popover
 * unmounts the editor). `+ 필터`, a chip body, a pinned button and a header funnel all open this same component.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { betweenOrdered, calendarPeriod, FILTER_OPS_BY_KIND, instantEpochMs, type CalendarPeriodPreset, type ColumnFilter, type ColumnFilterOp, type ColumnFilterSpec, type Text } from '@ap/contracts';
import { useI18n, useMessages, type Lang } from '@ap/kernel';
import { Button, Checkbox, cn, Input, Label, PopoverContent, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, useImeEnterGuard } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import { OutcomeContent, OutcomeView } from '../StateView';
import { addDays, inclusiveDay, type FilterLimit } from './columnFilters';
import { FILTER_OP_LABELS } from './filterOps';
import { unavailableOptions, type ExactTextFilterChoices, type InstantEntry, type ResolvedFilterField } from './filterFields';
import { instantToLocalField, localFieldToInstant, type LocalFieldFailure } from './zonedInstant';

/** `keep`: the instant bounds the draft opened with (full ISO), used while the user has not edited that bound's text. */
type Draft = { op: ColumnFilterOp | undefined; a: string; b: string; picked: string[]; keep?: { a?: [string, string]; b?: [string, string] } };

/** Operators the user may pick for a spec: its `ops` (the server-supported subset) or every op of its kind. */
export function allowedOps(spec: ColumnFilterSpec): readonly ColumnFilterOp[] {
  return spec.ops ?? FILTER_OPS_BY_KIND[spec.kind];
}

const NO_VALUE: ReadonlySet<string> = new Set(['isEmpty', 'isNotEmpty']);
const DEFAULT_OP: Record<ColumnFilterSpec['kind'], ColumnFilterOp> = { text: 'contains', number: 'eq', date: 'between', instant: 'between', enum: 'in' };

const pad2 = (n: number) => String(n).padStart(2, '0');
// eslint-disable-next-line ap/no-direct-locale-format -- reads the viewer's time zone name; formats nothing.
const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Without `entry` the browser's zone and minutes apply exactly as before; any `entry` switches to the strict zoned conversion. */
const strictZone = (entry: InstantEntry | undefined): string | null => (entry ? (entry.timeZone ?? browserZone()) : null);
const withSeconds = (entry: InstantEntry | undefined): boolean => entry?.precision === 'second';

/** `datetime-local` text of an ISO instant, in the entry's zone (06 §6.3): minutes, or seconds with `precision: 'second'`. */
function toLocalInput(iso: string | undefined, entry: InstantEntry | undefined): string {
  if (!iso) return '';
  const zone = strictZone(entry);
  if (zone) {
    const field = instantToLocalField(iso, zone);
    if (!field) return '';
    const text = field.replace(' ', 'T');
    return withSeconds(entry) ? text : text.slice(0, 16);
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
/** A browser drops `:00` seconds from a `datetime-local` value, so compare without it. */
const trimSeconds = (text: string): string => text.replace(/\.000$/, '').replace(/(T\d{2}:\d{2}):00$/, '$1');
const sameLocal = (a: string, b: string): boolean => trimSeconds(a) === trimSeconds(b);

const sameInstant = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && instantEpochMs(a) === instantEpochMs(b);

const ZONE_ISSUES: Record<LocalFieldFailure, Text> = {
  format: COMPONENTS_MESSAGES.tableFilterZoneFormat,
  calendar: COMPONENTS_MESSAGES.tableFilterZoneCalendar,
  gap: COMPONENTS_MESSAGES.tableFilterZoneGap,
  fold: COMPONENTS_MESSAGES.tableFilterZoneFold,
  zone: COMPONENTS_MESSAGES.tableFilterZoneUnknown,
};
const ORDER_ISSUE: Text = COMPONENTS_MESSAGES.tableFilterOrderIssue;

/** One instant bound: the ISO instant, `undefined` for an empty or unreadable text, and the reason when the text is refused. An untouched bound keeps its exact ISO value. */
function fromLocalInput(text: string, kept: [string, string] | undefined, entry: InstantEntry | undefined): { value?: string; issue?: Text } {
  if (!text) return {};
  if (kept && sameLocal(kept[0], text)) return { value: kept[1] };
  const zone = strictZone(entry);
  if (zone) {
    const result = localFieldToInstant(text.replace(/\.000$/, '').replace('T', ' ').replace(/^(\S+ \d{2}:\d{2})$/, '$1:00'), zone);
    return result.ok ? { value: result.instant } : { issue: ZONE_ISSUES[result.reason] };
  }
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? {} : { value: d.toISOString() };
}

function initialDraft(spec: ColumnFilterSpec, active: ColumnFilter | undefined, entry: InstantEntry | undefined): Draft {
  const ops = allowedOps(spec);
  const preferred = DEFAULT_OP[spec.kind];
  const empty: Draft = { op: ops.includes(preferred) ? preferred : ops[0], a: '', b: '', picked: [] };
  if (!active) return empty;
  const base = { ...empty, op: active.op };
  if (active.op === 'isEmpty' || active.op === 'isNotEmpty') return base;
  if (active.op === 'in' || active.op === 'notIn') return { ...base, picked: active.value };
  if (active.op === 'between') {
    if (Array.isArray(active.value)) return { ...base, a: String(active.value[0]), b: String(active.value[1]) };
    if (spec.kind === 'instant') {
      const { from, to } = active.value;
      const a = toLocalInput(from, entry);
      const b = toLocalInput(to, entry);
      return { ...base, a, b, keep: { ...(from && a ? { a: [a, from] as [string, string] } : {}), ...(to && b ? { b: [b, to] as [string, string] } : {}) } };
    }
    return { ...base, a: active.value.from ?? '', b: active.value.to ? inclusiveDay(active.value.to) : '' };
  }
  return 'value' in active ? { ...base, a: String(active.value) } : base;
}

/** The condition a draft means, or `null` while it is incomplete (적용 stays disabled). */
function toFilter(id: string, spec: ColumnFilterSpec, d: Draft, entry: InstantEntry | undefined): ColumnFilter | null {
  const { op } = d;
  if (op === 'isEmpty' || op === 'isNotEmpty') return { id, op };
  if (op === 'in' || op === 'notIn') return d.picked.length > 0 ? { id, op, value: d.picked } : null;
  switch (spec.kind) {
    case 'text': { const v = d.a.trim(); return v ? { id, op: op as 'contains', value: v } : null; }
    case 'number': {
      const a = d.a.trim() === '' ? NaN : Number(d.a);
      const b = d.b.trim() === '' ? NaN : Number(d.b);
      if (op === 'between') return Number.isFinite(a) && Number.isFinite(b) ? { id, op, value: [Math.min(a, b), Math.max(a, b)] } : null;
      return Number.isFinite(a) ? { id, op: op as 'eq', value: a } : null;
    }
    case 'date': {
      if (op === 'before' || op === 'after') return d.a ? { id, op, value: d.a } : null;
      if (!d.a && !d.b) return null;
      return { id, op: 'between', value: { ...(d.a ? { from: d.a } : {}), ...(d.b ? { to: addDays(d.b, 1) } : {}) } };
    }
    case 'instant': {
      const from = fromLocalInput(d.a, d.keep?.a, entry).value;
      const to = fromLocalInput(d.b, d.keep?.b, entry).value;
      return from || to ? { id, op: 'between', value: { ...(from ? { from } : {}), ...(to ? { to } : {}) } } : null;
    }
    case 'enum':
    default: return null;
  }
}

/** Why the draft cannot be applied, in words (a refused time, a reversed range, the page's own value check); `null` = none. */
function draftIssue(spec: ColumnFilterSpec, d: Draft, entry: InstantEntry | undefined, filter: ColumnFilter | null, check: ((next: ColumnFilter) => Text | null) | undefined): Text | null {
  if (spec.kind === 'instant' && d.op === 'between') {
    const bad = fromLocalInput(d.a, d.keep?.a, entry).issue ?? fromLocalInput(d.b, d.keep?.b, entry).issue;
    if (bad) return bad;
  }
  if (!filter) return null;
  if (filter.op === 'between' && (spec.kind === 'number' || spec.kind === 'date' || spec.kind === 'instant') && !betweenOrdered(spec.kind, filter.value as [number, number] | { from?: string; to?: string })) return ORDER_ISSUE;
  return check?.(filter) ?? null;
}

const LIMIT_TEXT: Record<FilterLimit, Text> = {
  'too-many-conditions': COMPONENTS_MESSAGES.tableFilterLimitConditions,
  'too-many-values': COMPONENTS_MESSAGES.tableFilterLimitValues,
  'too-long': COMPONENTS_MESSAGES.tableFilterLimitLong,
};
const PRESET_LABEL_KEY: Record<CalendarPeriodPreset, 'tableFilterPresetToday' | 'tableFilterPresetYesterday' | 'tableFilterPresetLast7Days' | 'tableFilterPresetLastWeek' | 'tableFilterPresetLastMonth'> = {
  today: 'tableFilterPresetToday',
  yesterday: 'tableFilterPresetYesterday',
  last7Days: 'tableFilterPresetLast7Days',
  lastWeek: 'tableFilterPresetLastWeek',
  lastMonth: 'tableFilterPresetLastMonth',
};
const SEARCH_FROM = 6;

function instantPresetRange(preset: CalendarPeriodPreset, nowMs: number, entry: InstantEntry | undefined): { from: string; to: string } | null {
  const zone = strictZone(entry) ?? browserZone();
  const now = new Date(nowMs);
  if (!Number.isFinite(now.getTime())) return null;
  const field = instantToLocalField(now.toISOString(), zone);
  if (!field) return null;
  const range = calendarPeriod(field.replace(' ', 'T'), preset);
  if (!range) return null;
  const formatBound = (wall: string) => (withSeconds(entry) ? wall : wall.slice(0, 16));
  return { from: formatBound(range.from), to: formatBound(range.to) };
}

/** The form for one field's editor (labelled by `titleId`, the caller's dialog name): `onApply(null)` clears the condition. The caller closes its popover after `onApply`. */
export function FilterEditorForm({ field, active, lang, onApply, titleId, limit, check }: {
  field: ResolvedFilterField; active: ColumnFilter | undefined; lang: Lang; onApply: (next: ColumnFilter | null) => void; titleId: string;
  /** The codec cap the complete list would break if this condition were applied (`null` = fine); 적용 is refused with an explanation, 지우기 never is. */
  limit?: (next: ColumnFilter) => FilterLimit | null;
  /** The page's value check (`FilterValueCheck`): a refusal is shown inline and 적용 stays disabled. */
  check?: (next: ColumnFilter) => Text | null;
}) {
  const { t } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const { spec } = field;
  const [draft, setDraft] = useState<Draft>(() => initialDraft(spec, active, field.entry));
  const [openedAt] = useState(() => Date.now());
  const presets = field.entry?.presets;
  const presetRanges = useMemo(() => presets?.map(preset => {
    const range = instantPresetRange(preset, openedAt, field.entry);
    return { preset, range, instants: range && { from: fromLocalInput(range.from, undefined, field.entry).value, to: fromLocalInput(range.to, undefined, field.entry).value } };
  }), [presets, openedAt, field.entry]);
  const [query, setQuery] = useState('');
  const [refused, setRefused] = useState<FilterLimit | null>(null);
  const ime = useImeEnterGuard();
  const patch = (next: Partial<Draft>) => { setRefused(null); setDraft(d => ({ ...d, ...next })); };
  const baseId = useId();
  const root = useRef<HTMLFormElement>(null);
  const unavailable = unavailableOptions(field);
  const canEdit = !unavailable;
  useEffect(() => { (root.current?.querySelector<HTMLElement>('[data-editor-focus]') ?? root.current?.querySelector<HTMLElement>('[role="combobox"]'))?.focus(); }, [canEdit]);
  const filter = canEdit ? toFilter(field.id, spec, draft, field.entry) : null;
  const issue = canEdit ? draftIssue(spec, draft, field.entry, filter, check) : null;
  const ops = allowedOps(spec);
  const hasValue = draft.op === undefined || !NO_VALUE.has(draft.op);
  const choices = draft.op === 'equals' ? field.choices : undefined;
  const single = !!choices || (spec.kind === 'enum' && spec.multiple === false);
  const choiceOptions = choices?.options ?? (spec.kind === 'enum' ? spec.options : []);
  const fallbackLabel = choices?.fallbackLabel;
  const unlisted = fallbackLabel && draft.a && !choiceOptions.some(option => option.value === draft.a);
  const available: ExactTextFilterChoices['options'] = unlisted ? [...choiceOptions, { value: draft.a, label: fallbackLabel }] : choiceOptions;
  const word = (op: ColumnFilterOp) => FILTER_OP_LABELS[op][lang];

  let value: ReactNode = null;
  // A refused options read names the list it refused: the reader still sees the table, so a Scope-wide refusal would be wrong.
  const optionsRefused = unavailable?.response.outcome === 'forbidden';
  if (unavailable && optionsRefused) {
    // The shared outcome path keeps the recovery the server confirmed (a request for the denied site or room); only the words name the list.
    value = <OutcomeContent response={unavailable.response} onRetry={unavailable.retry} compact title={m('tableFilterOptionsForbidden', { label: field.label })} body={null} foldTrace>{() => null}</OutcomeContent>;
  } else if (unavailable) {
    value = <OutcomeView response={unavailable.response} onRetry={unavailable.retry} compact>{() => null}</OutcomeView>;
  } else if (hasValue) {
    if (spec.kind === 'text' && !choices) value = <Input data-editor-focus aria-label={m('tableFilterValue')} value={draft.a} onChange={e => patch({ a: e.target.value })} />;
    else if (spec.kind === 'number') {
      const between = draft.op === 'between';
      value = <div className="flex items-center gap-1">
        <Input data-editor-focus type="number" aria-label={between ? m('tableFilterMinimum') : m('tableFilterValue')} value={draft.a} onChange={e => patch({ a: e.target.value })} />
        {between && <><span aria-hidden>~</span><Input type="number" aria-label={m('tableFilterMaximum')} value={draft.b} onChange={e => patch({ b: e.target.value })} /></>}
      </div>;
    } else if (spec.kind === 'date' && (draft.op === 'before' || draft.op === 'after')) {
      value = <Input data-editor-focus type="date" aria-label={m('tableFilterDate')} value={draft.a} onChange={e => patch({ a: e.target.value })} />;
    } else if (spec.kind === 'date') {
      value = <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor={`${baseId}-a`}>{m('tableFilterDateFrom')}</Label>
          <Input data-editor-focus id={`${baseId}-a`} type="date" value={draft.a} onChange={e => patch({ a: e.target.value })} />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${baseId}-b`}>{m('tableFilterDateTo')}</Label>
          <Input id={`${baseId}-b`} type="date" value={draft.b} onChange={e => patch({ b: e.target.value })} />
        </div>
      </div>;
    } else if (spec.kind === 'instant') {
      value = <div className="space-y-4">
        {presetRanges && presetRanges.length > 0 && <div role="group" aria-label={m('tableFilterInstantPresets')} className="flex flex-wrap gap-1 break-keep">
          {presetRanges.map(({ preset, range, instants }) => {
            // Compare what 적용 would send: an untouched bound keeps milliseconds the field does not show.
            const pressed = filter?.op === 'between' && instants !== null
              && sameInstant((filter.value as { from?: string }).from, instants.from)
              && sameInstant((filter.value as { to?: string }).to, instants.to);
            return <Button
              key={preset}
              type="button"
              size="toolbar"
              variant="toggle"
              aria-pressed={pressed}
              disabled={range === null}
              onClick={() => { if (range) patch({ a: range.from, b: range.to, keep: undefined }); }}
            >{m(PRESET_LABEL_KEY[preset])}</Button>;
          })}
        </div>}
        <div className="space-y-2">
          <Label htmlFor={`${baseId}-a`}>{m('tableFilterInstantFrom')}</Label>
          <Input data-editor-focus id={`${baseId}-a`} type="datetime-local" step={withSeconds(field.entry) ? 1 : undefined} value={draft.a} onChange={e => patch({ a: e.target.value })} />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${baseId}-b`}>{m('tableFilterInstantTo')}</Label>
          <Input id={`${baseId}-b`} type="datetime-local" step={withSeconds(field.entry) ? 1 : undefined} value={draft.b} onChange={e => patch({ b: e.target.value })} />
        </div>
      </div>;
    } else {
      const needle = query.trim().toLowerCase();
      const options = available.filter(o => o.label.toLowerCase().includes(needle) || (!choices && o.value.toLowerCase().includes(needle)));
      const searchLabel = choices?.exactId ? m('tableFilterSearchNames') : m('tableFilterSearchValues');
      value = <div role="group" aria-label={m('tableFilterValues')} className="space-y-2">
        {choices?.exactId && <p className="text-xs text-text-muted">{m('tableFilterPageNames')}</p>}
        {(choices?.exactId || available.length >= SEARCH_FROM) && <Input data-editor-focus type="search" aria-label={searchLabel} placeholder={searchLabel} value={query}
          onChange={e => setQuery(e.target.value)} />}
        <ul className={cn('max-h-48 overflow-auto', options[0]?.detail && 'pt-1')}>
          {options.map((o, index) => {
            const checked = choices ? draft.a === o.value : draft.picked.includes(o.value);
            const id = `${baseId}-v-${o.value}`;
            const spacing = o.detail || options[index - 1]?.detail ? 'mt-2' : 'mt-1';
            return <li key={o.value} className={cn('flex min-h-7 gap-2', o.detail ? 'items-start' : 'items-center', index > 0 && spacing)}>
              {single
                ? <input id={id} type="radio" name={`${baseId}-one`} className="size-3.5 accent-accent-primary" checked={checked} onChange={() => patch(choices ? { a: o.value } : { picked: [o.value] })} />
                : <Checkbox id={id} className="size-3.5" checked={checked}
                    onCheckedChange={v => patch({ picked: v === true ? [...draft.picked, o.value] : draft.picked.filter(x => x !== o.value) })} />}
              <Label htmlFor={id}>{o.label}{o.detail && <span className="mt-1 block wrap-anywhere text-xs font-normal leading-normal text-text-secondary">{o.detail}</span>}</Label>
            </li>;
          })}
          {options.length === 0 && <li className="text-xs text-text-muted">{m('tableFilterNoMatchingValues')}</li>}
        </ul>
        {choices?.exactId && <div className="space-y-1">
          <Label htmlFor={`${baseId}-exact`}>{m('tableFilterExactId')}</Label>
          <Input id={`${baseId}-exact`} aria-describedby={choices.exactIdHint ? `${baseId}-exact-hint` : undefined} value={draft.a} onChange={e => patch({ a: e.target.value })} />
          {choices.exactIdHint && <p id={`${baseId}-exact-hint`} className="text-xs text-text-secondary">{choices.exactIdHint}</p>}
        </div>}
      </div>;
    }
  }

  const submit = () => {
    if (!filter || issue) return;
    const over = limit?.(filter) ?? null;
    if (over) { setRefused(over); return; }
    onApply(filter);
  };
  return <form ref={root} data-filter-editor={field.id} className="space-y-3" onSubmit={event => { event.preventDefault(); submit(); }}
    onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}>
      <div className="flex items-center justify-between gap-2">
        <p id={titleId} className="t-card-title min-w-0 truncate" {...(unavailable ? { tabIndex: -1, 'data-editor-focus': '' } : {})}>{field.label}</p>
        {canEdit && <Select {...(draft.op === undefined ? {} : { value: draft.op })} onValueChange={next => patch({ op: next as ColumnFilterOp, ...(single && draft.picked.length > 1 ? { picked: draft.picked.slice(0, 1) } : {}) })}>
          <SelectTrigger density="compact" aria-label={m('tableFilterOperator')} className="w-auto min-w-32 shrink-0 border-border-control">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>{ops.map(op => <SelectItem key={op} value={op}>{word(op)}</SelectItem>)}</SelectContent>
        </Select>}
      </div>
      {value}
      {issue && <p role="alert" data-filter-issue className="text-xs text-text-danger-label">{issue[lang]}</p>}
      {canEdit && refused && <p role="alert" className="text-xs text-text-danger-label">{LIMIT_TEXT[refused][lang]}</p>}
      {/* No options to pick when their read is refused: no 지우기/적용 footer (an active condition still clears from its chip). */}
      {!optionsRefused && <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2">
        <Button type="button" variant="ghost" size="toolbar" onClick={() => onApply(null)}>{t('clear')}</Button>
        <Button type="submit" size="toolbar" disabled={!filter || issue !== null}>{t('apply')}</Button>
      </div>}
  </form>;
}

export function hasInstantPresets(field: ResolvedFilterField): boolean {
  return field.spec.kind === 'instant' && Boolean(field.entry?.presets?.length);
}

/** The popover surface of an editor opened directly (chip, pinned button, header funnel). */
export function FilterEditorContent({ field, active, lang, onApply, limit, check, align = 'start' }: {
  field: ResolvedFilterField; active: ColumnFilter | undefined; lang: Lang; onApply: (next: ColumnFilter | null) => void; limit?: (next: ColumnFilter) => FilterLimit | null; check?: (next: ColumnFilter) => Text | null; align?: 'start' | 'end';
}) {
  const titleId = useId();
  return <PopoverContent align={align} className={cn('w-80', hasInstantPresets(field) && 'w-96 max-w-(--radix-popover-content-available-width)')} aria-labelledby={titleId}>
    <FilterEditorForm field={field} active={active} lang={lang} onApply={onApply} titleId={titleId} limit={limit} check={check} />
  </PopoverContent>;
}
