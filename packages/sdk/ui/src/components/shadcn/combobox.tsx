import { Check, ChevronsUpDown } from 'lucide-react';
/**
 * Combobox — command-less pattern (ADR-0021 C1b).
 *
 * Uses Popover + a native <input> for search + a filtered listbox.
 * Does NOT use cmdk / @radix-ui/react-command. cmdk is installed on the
 * tree for future CommandMenu (C3 wiring), but is NOT consumed here.
 *
 * Prop contract:
 *   options   — array of { value: string; label: string } items
 *   value     — currently selected value (string | null)
 *   onChange  — called with the newly selected value string
 *   placeholder — trigger placeholder text (optional, default "선택…")
 *   searchPlaceholder — search input placeholder (optional, default "검색…")
 *   listboxLabel — accessible name for the options list (optional, default "옵션")
 *   emptyText — text shown when no options match (optional, default "결과 없음")
 *   id — forwarded to the trigger button
 *   aria-invalid, aria-required — forwarded to the trigger button
 *   aria-describedby — forwarded to the trigger button
 *   onSearchChange — called when the search text changes
 *   filterOptions — when false, options are listed exactly as given (for
 *     consumers whose server already searched); default true client-filters
 *     option labels by the typed search
 *   footerText — optional muted text shown below the listbox
 *   className — forwarded to the trigger button
 *
 * a11y:
 *   - Trigger has aria-controls linking to the listbox.
 *   - Listbox rendered as <ul role="listbox">; each option as <li role="option">.
 *   - Search input has aria-activedescendant pointing at the highlighted option.
 *   - Keyboard: Arrow Down/Up (cycle), Enter (select), Escape (close), Home/End.
 */
import * as React from 'react';
import { cn } from '../../utils/cn.js';
import { useImeEnterGuard } from '../../forms/useImeEnterGuard.js';
import { Popover, PopoverContent, PopoverTrigger } from './popover.js';

export interface ComboboxOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface ComboboxProps {
  /** Label of a selection that is outside the current options page. */
  getLabel?: (value: string) => string | undefined;
  /** The inline presentation keeps the search and choices in the document flow. */
  presentation?: 'popover' | 'inline';
  /** Rich content for the collapsed trigger when a value is selected. */
  selectedContent?: React.ReactNode;
  /** Content below the listbox when it has no choices, including actionable status. */
  emptyContent?: React.ReactNode;
  /** Accessible name for the search input inside the popover. */
  searchLabel?: string;
  /** Removes a selection on Backspace when the search input is empty. */
  onClear?: () => void;
  loading?: boolean;
  hasMore?: boolean;
  onLoadMore?: () => void;
  loadingText?: string;
  moreLabel?: string;
  options: ComboboxOption[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  listboxLabel?: string;
  emptyText?: string;
  footerText?: string;
  className?: string;
  /** Compact (32px) trigger; omitted keeps the existing 40px control. */
  density?: 'default' | 'compact';
  /** Monospace trigger and options for identifiers; omitted preserves the inherited font. */
  font?: 'default' | 'mono';
  id?: string;
  'aria-invalid'?: boolean;
  'aria-required'?: boolean;
  'aria-describedby'?: string;
  onSearchChange?: (search: string) => void;
  /**
   * When false, `options` are rendered as given — for consumers that already
   * search server-side (the typed text goes to the server as `q`, so trimming
   * or case would otherwise hide exact matches). Default `true` keeps the
   * local label filter for existing consumers.
   */
  filterOptions?: boolean;
  /** When true, the trigger is disabled and the popover cannot be opened. */
  disabled?: boolean;
}

export function Combobox({
  getLabel, presentation = 'popover', selectedContent, emptyContent, searchLabel, onClear,
  loading = false, hasMore = false, onLoadMore, loadingText = '불러오는 중…', moreLabel = '더 보기',
  options,
  value,
  onChange,
  placeholder = '선택…',
  searchPlaceholder = '검색…',
  listboxLabel = '옵션',
  emptyText = '결과 없음',
  footerText,
  className,
  density = 'default',
  font = 'default',
  id,
  'aria-invalid': ariaInvalid,
  'aria-required': ariaRequired,
  'aria-describedby': ariaDescribedBy,
  onSearchChange,
  filterOptions = true,
  disabled,
}: ComboboxProps) {
  const inline = presentation === 'inline';
  const [open, setOpen] = React.useState(inline);
  const inlineInput = React.useRef<HTMLInputElement>(null);
  const [search, setSearch] = React.useState('');
  const [activeIndex, setActiveIndex] = React.useState<number>(-1);
  const ime = useImeEnterGuard();

  // Stable IDs for a11y
  const listboxId = React.useId();
  const optionIdPrefix = React.useId();

  const filtered = React.useMemo(() => {
    if (!filterOptions || !search) return options;
    const lower = search.toLowerCase();
    return options.filter((o) => o.label.toLowerCase().includes(lower));
  }, [options, search, filterOptions]);

  const selected = options.find((o) => o.value === value);
  const selectedLabel = selected?.label ?? (value === null ? undefined : getLabel?.(value));

  // Typing or opening starts a new choice: nothing stays highlighted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional — search and open are signals, not values read here.
  React.useEffect(() => {
    setActiveIndex(-1);
  }, [search, open]);

  // Anything else that changes the list (a parent re-render, a late server result) keeps the highlight on the same option, or clears it if that option is gone.
  const previousFiltered = React.useRef(filtered);
  React.useEffect(() => {
    const before = previousFiltered.current;
    previousFiltered.current = filtered;
    setActiveIndex((index) => {
      if (index < 0 || before === filtered) return index;
      const value = before[index]?.value;
      return value === undefined ? -1 : filtered.findIndex((option) => option.value === value);
    });
  }, [filtered]);

  const activeOptionId =
    activeIndex >= 0 && activeIndex < filtered.length
      ? `${optionIdPrefix}-opt-${activeIndex}`
      : undefined;

  function selectOption(option: ComboboxOption) {
    if (option.disabled) return;
    onChange(option.value);
    if (inline) inlineInput.current?.focus();
    else setOpen(false);
    setSearch('');
    onSearchChange?.('');
    setActiveIndex(-1);
  }

  function nextEnabledIndex(from: number, direction: 1 | -1): number {
    for (let step = 1; step <= filtered.length; step += 1) {
      const index = (from + direction * step + filtered.length) % filtered.length;
      if (!filtered[index]?.disabled) return index;
    }
    return -1;
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    // The Enter that confirms a Korean composition is not a selection (#2215).
    if (ime.isComposingEnter(e) || disabled) return;
    if (e.key === 'Backspace' && search === '' && value !== null && onClear) {
      e.preventDefault();
      onClear();
      return;
    }
    if (!open) {
      if (inline && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        setOpen(true);
      } else if (inline && e.key === 'Enter') e.preventDefault();
      return;
    }

    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault();
        setActiveIndex((prev) => nextEnabledIndex(prev, 1));
        break;
      }
      case 'ArrowUp': {
        e.preventDefault();
        setActiveIndex((prev) => nextEnabledIndex(prev < 0 ? 0 : prev, -1));
        break;
      }
      case 'Home': {
        e.preventDefault();
        setActiveIndex(nextEnabledIndex(-1, 1));
        break;
      }
      case 'End': {
        e.preventDefault();
        setActiveIndex(nextEnabledIndex(0, -1));
        break;
      }
      case 'Enter': {
        e.preventDefault();
        if (activeIndex >= 0 && activeIndex < filtered.length) {
          const opt = filtered[activeIndex];
          if (opt) selectOption(opt);
        }
        break;
      }
      case 'Escape': {
        e.preventDefault();
        setOpen(false);
        break;
      }
    }
  }

  // WAI-ARIA combobox pattern: ArrowDown/Enter/Space on a closed trigger opens
  // the popover and primes the first option as active.
  function handleTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (e.key === 'Backspace' && value !== null && onClear) {
      e.preventDefault();
      onClear();
      return;
    }
    if (
      !open &&
      (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')
    ) {
      e.preventDefault();
      setOpen(true);
      setActiveIndex(nextEnabledIndex(-1, 1));
    }
  }

  const searchInput = (
    <input
      ref={inline ? inlineInput : undefined}
      // biome-ignore lint/a11y/noAutofocus: the popover focuses its search so the keyboard can immediately filter
      autoFocus={!inline}
      value={search}
      onChange={e => {
        setSearch(e.target.value);
        onSearchChange?.(e.target.value);
        if (inline) setOpen(true);
      }}
      onClick={inline ? () => setOpen(true) : undefined}
      onKeyDown={handleKeyDown}
      onCompositionStart={ime.onCompositionStart}
      onCompositionEnd={ime.onCompositionEnd}
      placeholder={searchPlaceholder}
      role={inline ? 'combobox' : undefined}
      id={inline ? id : undefined}
      aria-label={inline ? undefined : searchLabel}
      aria-expanded={inline ? open && !disabled : undefined}
      aria-required={inline ? ariaRequired : undefined}
      aria-invalid={inline ? ariaInvalid : undefined}
      aria-describedby={inline ? ariaDescribedBy : undefined}
      aria-autocomplete="list"
      aria-controls={inline && (!open || disabled) ? undefined : listboxId}
      aria-activedescendant={open && !disabled ? activeOptionId : undefined}
      disabled={disabled}
      className={cn(
        'w-full text-sm text-text-primary placeholder:text-text-muted',
        inline
          ? 'h-10 rounded-md border border-border-control aria-invalid:border-accent-danger bg-surface-field px-3 focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-50'
          : 'bg-transparent outline-hidden',
        inline && className,
      )}
    />
  );
  const results = <>
    {/* biome-ignore lint/a11y/useFocusableInteractive: WAI-ARIA APG §combobox — listbox focus managed via aria-activedescendant on the search input; container itself does not need tabIndex */}
    <ul
      id={listboxId}
      // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA APG §combobox requires <ul role="listbox"> as scrollable container; native <select> does not support this layout
      // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: <ul role="listbox"> is canonical ARIA listbox per APG §combobox; keyboard managed via search input onKeyDown
      role="listbox"
      aria-busy={loading || undefined}
      aria-label={listboxLabel}
      className="max-h-60 scrollbar-panel overflow-y-auto py-1"
    >
      {filtered.length === 0 ? (
        emptyContent === undefined && <li className="px-3 py-2 text-sm text-text-muted" role="presentation">
          {loading ? loadingText : emptyText}
        </li>
      ) : (
        filtered.map((option, idx) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: WAI-ARIA APG §combobox — keyboard selection handled by search input onKeyDown (Enter selects activeIndex); onClick is the pointer path
          <li
            key={option.value}
            id={`${optionIdPrefix}-opt-${idx}`}
            // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA APG §combobox requires <li role="option">; native <option> only works inside <select>
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: <li role="option"> is canonical ARIA listbox option per APG §combobox
            role="option"
            aria-selected={option.value === value}
            aria-disabled={option.disabled || undefined}
            tabIndex={-1}
            className={cn(
              'relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-sm text-text-primary outline-hidden',
              'hover:bg-surface-row-hover focus:bg-surface-row-hover',
              option.value === value && 'font-medium',
              activeIndex === idx && 'bg-surface-row-hover ring-2 ring-inset ring-focus-ring',
              option.disabled && 'cursor-not-allowed opacity-50',
            )}
            onMouseEnter={() => {
              if (!option.disabled) setActiveIndex(idx);
            }}
            onClick={() => selectOption(option)}
          >
            <Check
              className={cn(
                'mr-2 h-4 w-4 shrink-0',
                option.value === value ? 'opacity-100' : 'opacity-0',
              )}
            />
            {option.label}
          </li>
        ))
      )}
    </ul>
    {filtered.length === 0 && emptyContent}
    {hasMore && <button type="button" disabled={loading || !onLoadMore} onClick={onLoadMore} className="w-full border-t border-border-subtle px-3 py-2 text-sm text-accent-primary disabled:opacity-50">{loading ? loadingText : moreLabel}</button>}
    {footerText && (
      <p className="border-t border-border-subtle px-3 py-2 text-xs text-text-muted">
        {footerText}
      </p>
    )}
  </>;
  if (inline) return <div className="grid gap-1.5">
    {searchInput}
    {open && !disabled && <div className="rounded-md border border-border-subtle bg-surface-raised">{results}</div>}
  </div>;

  return (
    <Popover open={open} onOpenChange={next => { if (!disabled) setOpen(next); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA APG §combobox requires button+role="combobox"; native <select> does not support this popover-with-search pattern
          role="combobox"
          id={id}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listboxId : undefined}
          aria-disabled={disabled}
          aria-invalid={ariaInvalid}
          aria-required={ariaRequired}
          aria-describedby={ariaDescribedBy}
          disabled={disabled}
          onKeyDown={handleTriggerKeyDown}
          className={cn(
            'flex w-full items-center justify-between rounded-md border border-border-control aria-invalid:border-accent-danger bg-surface-field text-sm text-text-primary',
            density === 'compact' ? 'h-8 px-2 py-1' : 'h-10 px-3 py-2',
            selectedContent !== undefined && 'h-auto min-h-10 py-1.5',
            font === 'mono' && 'font-mono',
            'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2',
            'disabled:cursor-not-allowed disabled:opacity-50',
            selectedLabel === undefined && 'text-text-muted',
            className,
          )}
        >
          <span className={cn("min-w-0 truncate", selectedContent && "text-left")}>{selectedContent ?? selectedLabel ?? placeholder}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={searchLabel} className={cn('w-(--radix-popover-trigger-width) p-0', font === 'mono' && 'font-mono')}>
        <div className="border-b border-border-subtle px-3 py-2">{searchInput}</div>
        {results}
      </PopoverContent>
    </Popover>
  );
}
Combobox.displayName = 'Combobox';
