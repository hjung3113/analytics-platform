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
  /** Rich content for the collapsed trigger when a value is selected. */
  selectedContent?: React.ReactNode;
  /** Content below the listbox, kept mounted while open so it can announce changes in empty-list status. */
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
  /** Keep option labels on one line and ellipsize them at the popover edge. */
  truncateOptionLabels?: boolean;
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

function isOptionEligible(option: ComboboxOption) {
  return !option.disabled;
}

export function Combobox({
  getLabel, selectedContent, emptyContent, searchLabel, onClear, truncateOptionLabels = false,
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
  const [requestedOpen, setOpen] = React.useState(false);
  const open = requestedOpen && !disabled;
  const [search, setSearch] = React.useState('');
  const [activeValue, setActiveValue] = React.useState<string | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const ime = useImeEnterGuard();

  React.useEffect(() => {
    if (!disabled || !requestedOpen) return;
    setOpen(false);
    setActiveValue(null);
    setSearch('');
    onSearchChange?.('');
  }, [disabled, requestedOpen, onSearchChange]);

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
  const showsPlaceholder = (selectedContent ?? selectedLabel) === undefined;

  const activeIndex = activeValue === null ? -1 : filtered.findIndex(
    option => option.value === activeValue && isOptionEligible(option),
  );
  if (activeValue !== null && activeIndex < 0) {
    setActiveValue(null);
  }
  const activeOptionId = activeIndex < 0 ? undefined : `${optionIdPrefix}-opt-${activeIndex}`;
  // An options refresh can move the active row while keeping its keyed DOM node.
  const scrollActiveOptionIntoView = React.useCallback((option: HTMLLIElement | null) => {
    if (option && option.id === activeOptionId) option.scrollIntoView?.({ block: 'nearest' });
  }, [activeOptionId]);

  function handleOpenChange(next: boolean) {
    if (disabled) return;
    setActiveValue(null);
    setOpen(next);
  }

  function selectOption(option: ComboboxOption) {
    if (disabled || !isOptionEligible(option)) return;
    onChange(option.value);
    handleOpenChange(false);
    setSearch('');
    onSearchChange?.('');
  }

  function move(from: number, direction: 1 | -1) {
    for (let step = 1; step <= filtered.length; step += 1) {
      const index = (from + direction * step + filtered.length) % filtered.length;
      const option = filtered[index];
      if (option && isOptionEligible(option)) {
        setActiveValue(option.value);
        return;
      }
    }
    setActiveValue(null);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    // The Enter that confirms a Korean composition is not a selection (#2215).
    if (ime.isComposingEnter(e) || disabled) return;
    if (e.key === 'Backspace' && search === '' && value !== null && onClear) {
      e.preventDefault();
      onClear();
      return;
    }
    if (!open) return;

    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault();
        move(activeIndex, 1);
        break;
      }
      case 'ArrowUp': {
        e.preventDefault();
        move(activeIndex < 0 ? 0 : activeIndex, -1);
        break;
      }
      case 'Home': {
        e.preventDefault();
        move(-1, 1);
        break;
      }
      case 'End': {
        e.preventDefault();
        move(0, -1);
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
        handleOpenChange(false);
        break;
      }
    }
  }

  function handleTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (e.key === 'Backspace' && value !== null && onClear) {
      e.preventDefault();
      onClear();
      return;
    }
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setOpen(true);
      if (e.key === 'ArrowUp') move(0, -1);
      else move(-1, 1);
    }
  }

  const searchInput = (
    <input
      ref={inputRef}
      // biome-ignore lint/a11y/noAutofocus: the popover focuses its search so the keyboard can immediately filter
      autoFocus
      value={search}
      onChange={e => {
        setActiveValue(null);
        setSearch(e.target.value);
        onSearchChange?.(e.target.value);
      }}
      onKeyDown={handleKeyDown}
      onCompositionStart={ime.onCompositionStart}
      onCompositionEnd={ime.onCompositionEnd}
      placeholder={searchPlaceholder}
      aria-label={searchLabel}
      aria-autocomplete="list"
      aria-controls={listboxId}
      aria-activedescendant={open && !disabled ? activeOptionId : undefined}
      disabled={disabled}
      className="popup-search-field rounded-md"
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
      className="popup-search-inset max-h-60 overflow-y-auto py-1"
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
            ref={activeIndex === idx ? scrollActiveOptionIntoView : undefined}
            id={`${optionIdPrefix}-opt-${idx}`}
            // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA APG §combobox requires <li role="option">; native <option> only works inside <select>
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: <li role="option"> is canonical ARIA listbox option per APG §combobox
            role="option"
            aria-selected={option.value === value}
            aria-disabled={!isOptionEligible(option) || undefined}
            tabIndex={-1}
            className={cn(
              'relative flex cursor-pointer select-none items-center rounded-md px-2 py-1.5 text-sm text-text-primary outline-hidden',
              option.value === value && 'font-medium',
              activeIndex === idx && 'popup-search-option-active forced-active-outline',
              !isOptionEligible(option) && 'cursor-not-allowed opacity-50',
            )}
            onMouseEnter={() => {
              if (isOptionEligible(option)) setActiveValue(option.value);
            }}
            onClick={() => selectOption(option)}
          >
            <Check
              className={cn(
                'mr-2 h-4 w-4 shrink-0',
                option.value === value ? 'opacity-100' : 'opacity-0',
              )}
            />
            {truncateOptionLabels ? <span className="min-w-0 truncate">{option.label}</span> : option.label}
          </li>
        ))
      )}
    </ul>
    {emptyContent !== undefined && <div className="contents" onClickCapture={event => {
      // An action may replace its own button. Move focus before the action runs.
      if (event.target instanceof Element && event.target.closest('button')) inputRef.current?.focus();
    }}>{emptyContent}</div>}
    {hasMore && <button type="button" disabled={loading || !onLoadMore} onClick={onLoadMore} className="w-full border-t border-border-subtle px-3 py-2 text-sm text-accent-primary disabled:opacity-50">{loading ? loadingText : moreLabel}</button>}
    {footerText && (
      <p className="border-t border-border-subtle px-3 py-2 text-xs text-text-muted">
        {footerText}
      </p>
    )}
  </>;
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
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
            showsPlaceholder && 'text-text-muted',
            className,
          )}
        >
          <span className={cn("min-w-0 truncate", selectedContent && "text-left")}>{selectedContent ?? selectedLabel ?? placeholder}</span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={searchLabel} className={cn('w-(--radix-popover-trigger-width) p-0', font === 'mono' && 'font-mono')}>
        <div className="popup-search-inset overflow-hidden border-b border-border-subtle py-1.5">{searchInput}</div>
        {results}
      </PopoverContent>
    </Popover>
  );
}
Combobox.displayName = 'Combobox';
