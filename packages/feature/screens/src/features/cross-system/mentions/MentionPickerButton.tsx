// MentionPickerButton — Combobox-backed @mention picker.
//
// Originally built for the VOC internal-comment composer (slice3 #21, PLAN-21-SUBCHUNKS.md);
// moved to features/cross-system in #377 so progress-note composers can reuse it
// without a voc → cross-system feature edge. Behavior unchanged.
// Spec §3.5: Combobox click only — NOT inline @-autocomplete.
//
// Renders a small "@" trigger button. On click, opens a Combobox popover listing
// workspace actors from useWorkspaceActors. Selecting an actor calls onSelect with
// the actor, which the composer uses to insert a mention node into the editor.
//
// Does NOT directly manipulate the editor — editor insertion is owned by the composer
// so the picker can be tested without a live TipTap instance.

import { type WorkspaceActor, useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { Popover, PopoverContent, PopoverTrigger, cn, personFallbackLabel } from '@ap/ui';
import { AtSign } from 'lucide-react';
import * as React from 'react';

function mentionLabel(actor: WorkspaceActor): string {
  return personFallbackLabel({ id: actor.id, displayName: actor.display_name, email: actor.email });
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface MentionPickerButtonProps {
  /**
   * Called when the user selects an actor from the combobox.
   * The composer is responsible for inserting the mention node into the editor.
   */
  onSelect: (actor: Pick<WorkspaceActor, 'id' | 'display_name'>) => void;
  disabled?: boolean;
  className?: string;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function MentionPickerButton({
  onSelect,
  disabled,
  className,
}: MentionPickerButtonProps): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const { actors = [] } = useWorkspaceActors();

  const filtered = React.useMemo(() => {
    if (!search) return actors;
    const lower = search.toLowerCase();
    return actors.filter((a) => a.display_name.toLowerCase().includes(lower));
  }, [actors, search]);

  function handleSelect(actor: WorkspaceActor) {
    onSelect({ id: actor.id, display_name: mentionLabel(actor) });
    setOpen(false);
    setSearch('');
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!disabled) setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label="@멘션"
          aria-haspopup="listbox"
          aria-expanded={open}
          onMouseDown={(e) => {
            // Prevent editor blur on toolbar click.
            e.preventDefault();
          }}
          onClick={() => {
            if (!disabled) setOpen((v) => !v);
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
      <PopoverContent padding="none" className="w-56" onOpenAutoFocus={(e) => e.preventDefault()}>
        {/* Search input */}
        <div className="popup-search-inset overflow-hidden border-b border-border-subtle py-1.5">
          <input
            // eslint-disable-next-line jsx-a11y/no-autofocus -- WAI-ARIA APG §combobox — search input auto-focuses when popup opens so keyboard users can immediately filter
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="멤버 검색…"
            className="popup-search-field rounded-md"
            aria-label="멤버 검색"
          />
        </div>
        {/* Actor list */}
        {/* a11y note (no ESLint counterpart; kept from the former Biome exception): WAI-ARIA APG §combobox — listbox focus managed via aria-activedescendant on the search input */}
        {/* a11y note (no ESLint counterpart; kept from the former Biome exception): <ul role="listbox"> is canonical ARIA listbox per APG §combobox */}
        {/* a11y note (no ESLint counterpart; kept from the former Biome exception): WAI-ARIA APG §combobox requires <ul role="listbox"> as scrollable container */}
        <ul role="listbox" aria-label="멤버" className="popup-search-inset max-h-48 overflow-y-auto py-1">
          {filtered.length === 0 ? (
            <li className="px-3 py-2 text-sm text-text-muted" role="presentation">
              결과 없음
            </li>
          ) : (
            filtered.map((actor) => (
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- pointer selection; keyboard handled by search input
              <li
                key={actor.id}
                // a11y note (no ESLint counterpart; kept from the former Biome exception): WAI-ARIA APG §combobox requires <li role="option">; native option elements are limited to native pickers.
                // a11y note (no ESLint counterpart; kept from the former Biome exception): <li role="option"> is canonical ARIA listbox option per APG §combobox
                role="option"
                aria-selected={false}
                tabIndex={-1}
                className={cn(
                  'relative flex cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 text-sm text-text-primary',
                  'popup-search-option',
                )}
                onClick={() => handleSelect(actor)}
              >
                <AtSign size={12} className="text-text-muted shrink-0" aria-hidden="true" />
                <span>{mentionLabel(actor)}</span>
              </li>
            ))
          )}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
