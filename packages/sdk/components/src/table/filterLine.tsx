/**
 * The filter line of PlatformDataTable (ADR-0105, 06 §15): pinned field buttons that become chips when set, the other conditions as
 * chips, `+ 필터` (searchable field list), 모두 지우기 — and the header funnel. Every entry opens the same editor (`filterEditor.tsx`).
 * Internal module: the table renders it only when it has at least one filterable field; the public `FilterLine` (`../filters/FilterLine.tsx`) wraps it for screens outside a table.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, ListFilter, Plus, X } from 'lucide-react';
import type { ColumnFilter, Text } from '@ap/contracts';
import { useI18n, useMessages, type Lang } from '@ap/kernel';
import { Button, cn, Input, Popover, PopoverContent, PopoverTrigger } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import { TABLE_MESSAGES } from './messages';
import { outcomePresentation } from '../state/outcomePresentation';
import { describeFilter } from './columnFilters';
import type { FilterLimit } from './columnFilters';
import { FilterEditorContent, FilterEditorForm, hasInstantPresets } from './filterEditor';
import { pinnedInRank, pruneUnmet, requiresIssue, unavailableOptions, unmetRequirement, type ResolvedFilterField } from './filterFields';
import { itemAt } from '../itemAt';

type Apply = (id: string, next: ColumnFilter | null) => void;
type Limit = (id: string, next: ColumnFilter) => FilterLimit | null;
type ValueCheck = (next: ColumnFilter) => Text | null;

const chipClass = 'inline-flex h-6 items-center rounded-md border text-xs';
const slotFocus = 'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring';

function optionOutcomeSuffix(field: ResolvedFilterField, i18n: ReturnType<typeof useI18n>): string {
  const answer = unavailableOptions(field);
  const state = answer && outcomePresentation(answer.response, i18n);
  return state ? ` · ${state.label}` : '';
}

function filterValue(filter: ColumnFilter, field: ResolvedFilterField, lang: Lang): string {
  const choices = field.choices;
  if (choices && filter.op === 'equals') {
    return choices.confirmedValueLabels?.get(filter.value)
      ?? choices.options.find(option => option.value === filter.value)?.label
      ?? choices.appliedValueLabels?.get(filter.value)
      ?? choices.fallbackLabel
      ?? filter.value;
  }
  return describeFilter(filter, field.spec, lang, field.entry);
}

function ChipText({ field, filter, lang }: { field: ResolvedFilterField; filter: ColumnFilter; lang: Lang }) {
  const value = filterValue(filter, field, lang);
  const period = hasInstantPresets(field);
  return <>
    <span className={cn('text-text-secondary', period && 'shrink-0 whitespace-nowrap')}>{field.label}{filter.op === 'in' ? ':' : ''}</span>{' '}
    <span className={cn('font-medium text-text-primary', period && 'min-w-0 truncate')} title={period ? value : undefined}>{value}</span>
  </>;
}

/** One condition's slot: an empty pinned button, or the chip (body button = edit, × = remove). The body button is the popover trigger in both states, so focus stays put when a pinned button turns into a chip. */
function FieldSlot({ field, active, lang, onApply, onRemove, limit, check }: {
  field: ResolvedFilterField; active: ColumnFilter | undefined; lang: Lang; onApply: (next: ColumnFilter | null) => void; onRemove: () => void; limit: Limit; check?: ValueCheck;
}) {
  const i18n = useI18n();
  const common = useMessages(COMPONENTS_MESSAGES);
  const suffix = optionOutcomeSuffix(field, i18n);
  const [open, setOpen] = useState(false);
  return <span data-filter-slot={field.id} data-column-filter-chip={active ? field.id : undefined}
    className={cn(chipClass, active ? 'border-border-subtle bg-accent-primary-soft' : 'border-dashed border-border-control')}>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" data-filter-body={field.id} className={cn('inline-flex h-full min-w-0 items-center gap-1 px-2', active ? 'rounded-l-md' : 'rounded-md text-text-secondary', slotFocus)}>
          {active ? <><ChipText field={field} filter={active} lang={lang} />{suffix}</> : <>{field.label}{suffix}<ChevronDown className="size-3" aria-hidden /></>}
        </button>
      </PopoverTrigger>
      {open && <FilterEditorContent field={field} active={active} lang={lang} limit={next => limit(field.id, next)} check={check} onApply={next => { setOpen(false); onApply(next); }} />}
    </Popover>
    {active && <button type="button" data-filter-remove={field.id} aria-label={common('tableFilterClearOne', { label: field.label })}
      className={cn('inline-flex size-6 items-center justify-center rounded-r-md text-text-secondary hover:text-text-primary', slotFocus)} onClick={onRemove}><X className="size-3" aria-hidden /></button>}
  </span>;
}

const GROUP_LABEL_KEY = {
  pinned: 'tableFilterGroupPinned',
  column: 'tableFilterGroupColumn',
  field: 'tableFilterGroupField',
} as const;
const SEARCH_FROM = 8;

/** `+ 필터`: a searchable list of every filterable field (grouped), then the editor for the chosen one in the same popover. */
function AddFilter({ fields, filters, lang, onApply, limit, check }: { fields: readonly ResolvedFilterField[]; filters: readonly ColumnFilter[]; lang: Lang; onApply: (field: ResolvedFilterField, next: ColumnFilter | null) => void; limit: Limit; check?: ValueCheck }) {
  const i18n = useI18n();
  const m = useMessages(TABLE_MESSAGES);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const pickTitle = useId();
  const editTitle = useId();
  const list = useRef<HTMLDivElement>(null);
  const field = fields.find(f => f.id === chosen);
  const needle = query.trim().toLowerCase();
  const shown = fields.filter(f => f.label.toLowerCase().includes(needle));
  const groups = (['pinned', 'column', 'field'] as const).map(key => ({ key, items: (key === 'pinned' ? pinnedInRank(shown) : shown.filter(f => !f.pinned && f.origin === key)) })).filter(g => g.items.length > 0);
  const move = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = [...(list.current?.querySelectorAll<HTMLElement>('[data-filter-pick]') ?? [])];
    if (items.length === 0) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'ArrowDown' ? (at + 1) % items.length : (at <= 0 ? items.length - 1 : at - 1);
    itemAt(items, next).focus();
  };
  return <Popover open={open} onOpenChange={next => { setOpen(next); setChosen(null); setQuery(''); }}>
    <PopoverTrigger asChild>
      <button type="button" data-filter-add aria-label={m('tableFilterAdd')} className={cn(chipClass, 'gap-1 border-border-control px-2 text-text-secondary hover:text-text-primary', slotFocus)}>
        <Plus className="size-3" aria-hidden />{m('tableFilterGenericLabel')}
      </button>
    </PopoverTrigger>
    {open && <PopoverContent align="start" className={cn(field ? 'w-80' : 'w-72', field && hasInstantPresets(field) && 'w-96 max-w-(--radix-popover-content-available-width)')} aria-labelledby={field ? editTitle : pickTitle}>
      {field
        ? <FilterEditorForm field={field} active={filters.find(f => f.id === field.id)} lang={lang} titleId={editTitle} limit={next => limit(field.id, next)} check={fieldCheck(field, filters, fields, check)} onApply={next => { setOpen(false); setChosen(null); onApply(field, next); }} />
        : <div ref={list} className="space-y-2" onKeyDown={move}>
          <p id={pickTitle} className="t-card-title">{m('tableFilterAdd')}</p>
          {fields.length > SEARCH_FROM && <Input autoFocus type="search" aria-label={m('tableFilterFindField')} placeholder={m('tableFilterFindField')} value={query} onChange={e => setQuery(e.target.value)} />}
          {groups.map(g => <div key={g.key} role="group" aria-label={m(GROUP_LABEL_KEY[g.key])} className="space-y-0.5">
            <p className="px-1 text-xs text-text-muted" aria-hidden>{m(GROUP_LABEL_KEY[g.key])}</p>
            {g.items.map(f => {
              const current = filters.find(c => c.id === f.id);
              const missing = unmetRequirement(f, filters, fields);
              return <button key={f.id} type="button" data-filter-pick={f.id} aria-disabled={missing !== null || undefined}
                className={cn('flex min-h-7 w-full items-center gap-2 rounded-xs px-1 text-left text-xs hover:bg-surface-sunken aria-disabled:cursor-not-allowed aria-disabled:text-text-muted', slotFocus)}
                onClick={() => { if (missing === null) setChosen(f.id); }}>
                <span className="min-w-0 flex-1 truncate">{f.label}{optionOutcomeSuffix(f, i18n)}</span>
                {missing !== null && <>{' '}<span className="text-text-muted">{m('tableFilterNeedsFirst', { missing })}</span></>}
                {current && <><Check className="size-3 shrink-0" aria-hidden />{' '}<span className="max-w-24 truncate text-text-secondary">{filterValue(current, f, lang)}</span></>}
              </button>;
            })}
          </div>)}
          {shown.length === 0 && <p className="text-xs text-text-muted">{m('tableFilterNoMatchingFields')}</p>}
        </div>}
    </PopoverContent>}
  </Popover>;
}

/** The editor check of one field: the missing `requires` condition first, then the page's value check. */
export function fieldCheck(field: ResolvedFilterField, filters: readonly ColumnFilter[], all: readonly ResolvedFilterField[], check?: ValueCheck): ValueCheck {
  return next => requiresIssue(field, filters, all) ?? check?.(next) ?? null;
}

/** Every condition change goes through here, so each removal path (chip ×, editors, `+ 필터`, header funnel) announces what `pruneUnmet` took along. */
export function useDroppedNote(fields: readonly ResolvedFilterField[], filters: readonly ColumnFilter[], apply: Apply) {
  const [dropped, setDropped] = useState<string[]>([]);
  const change = (field: ResolvedFilterField, next: ColumnFilter | null) => {
    // Removing a condition other conditions require removes those too (`pruneUnmet`): say so instead of letting chips vanish.
    const left = pruneUnmet(filters.filter(f => f.id !== field.id), fields);
    setDropped(next === null ? filters.filter(f => f.id !== field.id && !left.some(g => g.id === f.id)).map(f => fields.find(x => x.id === f.id)?.label ?? f.id) : []);
    apply(field.id, next);
  };
  return { dropped, change, reset: () => setDropped([]) };
}

export function FilterLine({ fields, filters, lang, dropped, onChange, onClear, limit, check, ariaLabel, scope }: {
  fields: readonly ResolvedFilterField[]; filters: readonly ColumnFilter[]; lang: Lang; dropped: readonly string[]; onChange: (field: ResolvedFilterField, next: ColumnFilter | null) => void; onClear: () => void; limit: Limit; check?: ValueCheck;
  /** The group's accessible name; absent = the shared 「필터」 word (the table's line). */
  ariaLabel?: string;
  /** A visible scope marker before the conditions (public `FilterLine`'s `scopeLabel`, e.g. 「이 패널만」); absent = none. */
  scope?: string;
}) {
  // Sits inside the result line (06 §15, 1217c): the line owns the border and the padding.
  const { t } = useI18n();
  const m = useMessages(TABLE_MESSAGES);
  const root = useRef<HTMLDivElement>(null);
  const [refocus, setRefocus] = useState<string | null>(null);
  // A removed chip takes its focus with it: hand focus to what is left (after Radix's own close focus, hence the timeout).
  useEffect(() => {
    if (refocus === null) return;
    const timer = setTimeout(() => { root.current?.querySelector<HTMLElement>(refocus)?.focus(); setRefocus(null); }, 0);
    return () => clearTimeout(timer);
  }, [refocus]);
  const change = (field: ResolvedFilterField, next: ColumnFilter | null) => {
    const wasActive = filters.some(f => f.id === field.id);
    onChange(field, next);
    if (next === null && wasActive) setRefocus(field.pinned ? `[data-filter-body="${field.id}"]` : '[data-filter-add]');
  };
  const pinned = pinnedInRank(fields);
  const others = filters.flatMap(f => { const field = fields.find(x => x.id === f.id); return field && !field.pinned ? [{ field, filter: f }] : []; });
  return <div ref={root} role="group" aria-label={ariaLabel ?? t('filters')} data-filter-line className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
    {scope && <span data-filter-scope className="inline-flex h-6 shrink-0 items-center rounded-md bg-surface-sunken px-2 font-medium text-text-secondary">{scope}</span>}
    {pinned.map(f => <FieldSlot key={f.id} field={f} active={filters.find(c => c.id === f.id)} lang={lang} onApply={next => change(f, next)} onRemove={() => change(f, null)} limit={limit} check={fieldCheck(f, filters, fields, check)} />)}
    {others.map(({ field, filter }) => <FieldSlot key={field.id} field={field} active={filter} lang={lang} onApply={next => change(field, next)} onRemove={() => change(field, null)} limit={limit} check={fieldCheck(field, filters, fields, check)} />)}
    <AddFilter fields={fields} filters={filters} lang={lang} limit={limit} check={check} onApply={change} />
    <span role="status" data-filter-dropped className={dropped.length > 0 ? 'text-text-muted' : 'sr-only'}>{dropped.length > 0 ? m('tableFilterDroppedNotice', { fields: dropped.join(', ') }) : ''}</span>
    {filters.length > 0 && <Button type="button" variant="ghost" size="toolbar" className="h-6" onClick={() => { onClear(); setRefocus('[data-filter-add]'); }}>{m('tableFilterClearAll')}</Button>}
  </div>;
}

/** The funnel in a filterable column header: the same editor, anchored to the header. Quiet until the header is hovered, focused or the column is filtered. */
export function HeaderFunnel({ field, active, lang, onApply, limit, check }: { field: ResolvedFilterField; active: ColumnFilter | undefined; lang: Lang; onApply: (next: ColumnFilter | null) => void; limit: Limit; check?: ValueCheck }) {
  const m = useMessages(TABLE_MESSAGES);
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <button type="button" aria-label={m('tableFilterColumnAria', { label: field.label })} aria-pressed={active !== undefined} data-column-filter={field.id} data-active={active ? '' : undefined}
        className={cn('ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-xs hover:text-text-primary focus-visible:opacity-100', slotFocus,
          active ? 'text-accent-primary' : 'opacity-0 group-hover/head:opacity-100 data-[state=open]:opacity-100')}>
        <ListFilter className="size-3" aria-hidden />
      </button>
    </PopoverTrigger>
    {open && <FilterEditorContent field={field} active={active} lang={lang} limit={next => limit(field.id, next)} check={check} onApply={next => { setOpen(false); onApply(next); }} />}
  </Popover>;
}
