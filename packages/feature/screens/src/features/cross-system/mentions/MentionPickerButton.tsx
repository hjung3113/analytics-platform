// MentionPickerButton — searchable @mention picker.
//
// Originally built for the VOC internal-comment composer (slice3 #21, PLAN-21-SUBCHUNKS.md);
// moved to features/cross-system in #377 so progress-note composers can reuse it
// without a voc → cross-system feature edge. Behavior unchanged.
// Spec §3.5: the toolbar button opens the picker.
//
// Renders a small "@" trigger button that opens a popover listing
// workspace actors from useWorkspaceActors. Selecting an actor calls onSelect with
// the actor, which the composer uses to insert a mention node into the editor.
//
// Does NOT directly manipulate the editor — editor insertion is owned by the composer
// so the picker can be tested without a live TipTap instance.

import { SCOPE_SELECTOR_COPY } from '../../../lib/copy/managed-system-scope';
import { PERMISSION_GROUP_COPY } from '../../../lib/copy/permission-groups';
import { type WorkspaceActor, useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { Popover, PopoverContent, PopoverTrigger, cn, personFallbackLabel, useImeEnterGuard } from '@ap/ui';
import { AtSign } from 'lucide-react';
import * as React from 'react';

function mentionLabel(actor: WorkspaceActor): string {
  return personFallbackLabel({ id: actor.id, displayName: actor.display_name, email: actor.email });
}

const EMPTY_ACTORS: WorkspaceActor[] = [];
const MENTION_PICKER_MESSAGES = { waitingForConnection: '연결을 기다리는 중…' } as const;
type CloseFocus = 'popover' | 'editor' | 'preserve';
type PopupOpening = { closeFocus: CloseFocus };

// ── Props ─────────────────────────────────────────────────────────────────────

export interface MentionPickerButtonProps {
  /**
   * Called when the user selects an actor from the combobox.
   * The composer is responsible for inserting the mention node into the editor.
   */
  onSelect: (actor: Pick<WorkspaceActor, 'id' | 'display_name'>) => void;
  /** Restore the composer's retained caret when Escape cancels the picker. */
  onRestoreEditorFocus?: () => void;
  disabled?: boolean;
  className?: string;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function MentionPickerButton({
  onSelect,
  onRestoreEditorFocus,
  disabled,
  className,
}: MentionPickerButtonProps): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const [activeActorId, setActiveActorId] = React.useState<string | null>(null);
  const latestOpening = React.useRef<PopupOpening | null>(null);
  const openings = React.useRef(new WeakMap<EventTarget, PopupOpening>());
  const contentRef = React.useRef<HTMLDivElement>(null);
  const registerContent = React.useCallback((content: HTMLDivElement | null) => {
    contentRef.current = content;
    if (!content) return;
    // Radix dispatches close autofocus on this same element after unmount.
    const opening: PopupOpening = { closeFocus: 'popover' };
    openings.current.set(content, opening);
    latestOpening.current = opening;
  }, []);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const listboxId = React.useId();
  const ime = useImeEnterGuard();
  const { actors, fetchStatus, isLoading, isFetching, isError } = useWorkspaceActors();
  const waitingForConnection = actors === undefined && fetchStatus === 'paused';
  const loading = actors === undefined && (isLoading || waitingForConnection);
  const failed = actors === undefined && isError && !loading;

  const filtered = React.useMemo(() => {
    if (!actors) return EMPTY_ACTORS;
    if (!search) return actors;
    const lower = search.toLowerCase();
    return actors.filter((a) => a.display_name.toLowerCase().includes(lower));
  }, [actors, search]);

  const activeIndex = activeActorId === null ? -1 : filtered.findIndex((actor) => actor.id === activeActorId);
  const activeOptionId = activeIndex < 0 ? undefined : `${listboxId}-option-${activeIndex}`;
  const scrollActiveOptionIntoView = React.useCallback((row: HTMLLIElement | null) => {
    if (row && row.id === activeOptionId) row.scrollIntoView?.({ block: 'nearest' });
  }, [activeOptionId]);

  if (disabled && open) {
    setOpen(false);
    setSearch('');
    setActiveActorId(null);
  } else if (activeActorId !== null && activeIndex < 0) {
    setActiveActorId(null);
  }

  function close(focus: CloseFocus) {
    if (latestOpening.current) latestOpening.current.closeFocus = focus;
    setOpen(false);
    setSearch('');
    setActiveActorId(null);
  }

  function handleSelect(actor: WorkspaceActor) {
    if (disabled) return;
    onSelect({ id: actor.id, display_name: mentionLabel(actor) });
    // The composer focuses its editor as part of inserting the mention.
    close(onRestoreEditorFocus ? 'preserve' : 'popover');
  }

  function handleSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (ime.isComposingEnter(event) || event.nativeEvent.isComposing || disabled) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        const count = filtered.length;
        if (count === 0) break;
        const next = event.key === 'ArrowDown' ? activeIndex + 1 : Math.max(activeIndex, 0) - 1;
        setActiveActorId(filtered[(next + count) % count]?.id ?? null);
        break;
      }
      case 'Enter': {
        event.preventDefault();
        const actor = filtered[activeIndex];
        if (actor) handleSelect(actor);
        break;
      }
      case 'Tab': {
        if (event.altKey || event.ctrlKey || event.metaKey) break;
        // Resume native tab order from the trigger, since the search is portaled.
        event.stopPropagation();
        triggerRef.current?.focus();
        close('preserve');
        break;
      }
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) close('popover');
        else if (!disabled) setOpen(true);
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-label="@멘션"
          aria-haspopup="listbox"
          aria-expanded={open}
          onMouseDown={(e) => {
            // Prevent editor blur on toolbar click.
            e.preventDefault();
          }}
          onKeyDown={(event) => {
            if (open || disabled || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
            event.preventDefault();
            const actor = event.key === 'ArrowDown' ? filtered[0] : filtered.at(-1);
            setActiveActorId(actor?.id ?? null);
            setOpen(true);
          }}
          className={cn(
            'inline-flex items-center gap-1 h-7 px-2 rounded text-xs font-medium',
            'text-text-secondary border border-border-default bg-surface-canvas',
            'hover:bg-surface-row-hover hover:text-text-primary',
            'disabled:cursor-not-allowed disabled:opacity-40',
            className,
          )}
        >
          <AtSign size={12} aria-hidden="true" />
          <span>멘션</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={registerContent}
        padding="none"
        className="w-56"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (!onRestoreEditorFocus) return;
          event.preventDefault();
          const content = contentRef.current;
          const ownsFocus = content?.contains(content.ownerDocument.activeElement);
          close(ownsFocus ? 'editor' : 'preserve');
        }}
        onCloseAutoFocus={(event) => {
          const opening = event.target ? openings.current.get(event.target) : undefined;
          if (event.target) openings.current.delete(event.target);
          const trigger = triggerRef.current;
          if (!opening || opening !== latestOpening.current || !trigger?.isConnected) {
            event.preventDefault();
            return;
          }
          latestOpening.current = null;
          const { activeElement, body } = trigger.ownerDocument;
          if (activeElement && activeElement !== body) {
            event.preventDefault();
            return;
          }
          if (opening.closeFocus === 'popover') return;
          event.preventDefault();
          if (opening.closeFocus === 'editor' && !trigger.disabled) onRestoreEditorFocus?.();
        }}
      >
        {/* Search input */}
        <div className="popup-search-inset overflow-hidden border-b border-border-subtle py-1.5">
          <input
            // eslint-disable-next-line jsx-a11y/no-autofocus -- WAI-ARIA APG §combobox — search input auto-focuses when popup opens so keyboard users can immediately filter
            autoFocus
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setActiveActorId(null);
            }}
            onKeyDown={handleSearchKeyDown}
            onCompositionStart={ime.onCompositionStart}
            onCompositionEnd={ime.onCompositionEnd}
            placeholder="멤버 검색…"
            className="popup-search-field rounded-md"
            aria-label="멤버 검색"
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
          />
        </div>
        {/* Actor list */}
        {/* a11y note (no ESLint counterpart; kept from the former Biome exception): WAI-ARIA APG §combobox — listbox focus managed via aria-activedescendant on the search input */}
        {/* a11y note (no ESLint counterpart; kept from the former Biome exception): <ul role="listbox"> is canonical ARIA listbox per APG §combobox */}
        {/* a11y note (no ESLint counterpart; kept from the former Biome exception): WAI-ARIA APG §combobox requires <ul role="listbox"> as scrollable container */}
        <ul
          id={listboxId}
          role="listbox"
          aria-label="멤버"
          aria-busy={isFetching || loading || undefined}
          className="popup-search-inset max-h-48 overflow-y-auto py-1"
        >
          {filtered.length === 0 && !loading && !failed && (
            <li className="px-3 py-2 text-sm text-text-muted" role="presentation">
              결과 없음
            </li>
          )}
          {filtered.map((actor, index) => {
            const active = index === activeIndex;
            return (
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- pointer selection; keyboard handled by search input
              <li
                key={actor.id}
                id={`${listboxId}-option-${index}`}
                ref={active ? scrollActiveOptionIntoView : undefined}
                // a11y note (no ESLint counterpart; kept from the former Biome exception): WAI-ARIA APG §combobox requires <li role="option">; native option elements are limited to native pickers.
                // a11y note (no ESLint counterpart; kept from the former Biome exception): <li role="option"> is canonical ARIA listbox option per APG §combobox
                role="option"
                aria-selected={false}
                className={cn(
                  'relative flex cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text-primary',
                  'popup-search-option',
                  active && 'popup-search-option-active forced-active-outline',
                )}
                onClick={() => handleSelect(actor)}
              >
                <AtSign size={12} className="text-text-muted shrink-0" aria-hidden="true" />
                <span>{mentionLabel(actor)}</span>
              </li>
            );
          })}
        </ul>
        {loading && (
          <p role="status" className="popup-search-inset px-3 py-2 text-sm text-text-muted">
            {waitingForConnection ? MENTION_PICKER_MESSAGES.waitingForConnection : SCOPE_SELECTOR_COPY.loading}
          </p>
        )}
        {failed && (
          <p role="alert" className="popup-search-inset px-3 py-2 text-sm text-text-danger-label">
            {PERMISSION_GROUP_COPY.peopleError}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
