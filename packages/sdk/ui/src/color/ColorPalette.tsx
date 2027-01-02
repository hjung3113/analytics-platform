import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement, type RefObject } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { Button } from '../components/shadcn/button';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '../components/shadcn/popover';
import { useImeEnterGuard } from '../forms/useImeEnterGuard';
import { ColorField, parseHexColor, type HexColor } from './ColorField';

export type ColorPaletteEntry = { id: string; name: string; color: string; used?: boolean };
export type ColorPaletteProps = {
  trigger: ReactElement;
  /** Anchor to the full row when the trigger must stay with its row outside the popover. */
  anchorRef?: RefObject<HTMLElement | null>;
  palette: readonly ColorPaletteEntry[];
  /** Each ID is the colour itself. */
  ownColors: readonly ColorPaletteEntry[];
  value: string;
  seed: HexColor;
  labels: {
    popover: string; grid: string; add: string; pick: string; hex: string; apply: string;
    remove: (id: string) => string;
  };
  onPick: (id: string) => void;
  onOwnPick: (color: HexColor) => void;
  onOwnRemove: (id: string) => void;
  onPreview: (color: HexColor | null) => void;
};

const COLUMNS = 8;
const SWATCH_GRID = 'grid grid-cols-8 justify-items-center gap-y-1';

/** Three preset rows, two rows of own colors, the field and the padding, in px. */
const FULL_HEIGHT = 288;

/** A named, roving swatch grid with a personal section in the same columns. */
export function ColorPalette({
  trigger, anchorRef, palette, ownColors, value, seed, labels, onPick, onOwnPick, onOwnRemove, onPreview,
}: ColorPaletteProps) {
  const [open, setOpen] = useState(false);
  const [side, setSide] = useState<'top' | 'bottom'>('bottom');
  const [editing, setEditing] = useState(false);
  const [active, setActive] = useState<string>();
  const triggerButton = useRef<HTMLButtonElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const add = useRef<HTMLButtonElement>(null);
  const focusedSwatch = useRef<string>(undefined);
  const listed = useRef(ownColors);
  const entries = [...palette, ...ownColors];
  const activeId = entries.find(entry => entry.id === active)?.id
    ?? entries.find(entry => entry.id === value)?.id ?? entries[0]?.id;
  const focus = (id: string | undefined) => (id === undefined ? add.current : buttons.current.get(id))?.focus();
  // The list is the caller's, so a swatch can leave it from here or from elsewhere. Only its own focus moves on.
  useLayoutEffect(() => {
    const before = listed.current, at = before.findIndex(entry => entry.id === focusedSwatch.current), held = before[at];
    listed.current = ownColors;
    const stays = ({ id }: ColorPaletteEntry) => ownColors.some(entry => entry.id === id);
    if (!held || stays(held)) return;
    focusedSwatch.current = undefined;
    focus((before.slice(at + 1).find(stays) ?? before.slice(0, at).filter(stays).at(-1))?.id);
  }, [ownColors]);
  const close = () => {
    onPreview(null);
    setEditing(false);
    setOpen(false);
  };
  const cancel = () => {
    onPreview(null);
    setEditing(false);
    focus(activeId);
  };
  const remove = (id: string) => {
    focus(id);
    onOwnRemove(id);
  };
  const key = (event: KeyboardEvent<HTMLButtonElement>, id: string, own: boolean) => {
    if (own && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      remove(id);
      return;
    }
    const grid: (readonly ColorPaletteEntry[])[] = [];
    for (const section of [palette, ownColors]) {
      for (let start = 0; start < section.length; start += COLUMNS) {
        grid.push(section.slice(start, start + COLUMNS));
      }
    }
    const row = grid.findIndex(each => each.some(entry => entry.id === id));
    const current = grid[row];
    if (!current) return;
    const column = current.findIndex(entry => entry.id === id);
    let next: ColorPaletteEntry | undefined;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      next = current[(column + current.length + (event.key === 'ArrowLeft' ? -1 : 1)) % current.length];
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const line = grid[(row + grid.length + (event.key === 'ArrowUp' ? -1 : 1)) % grid.length] ?? [];
      next = line[Math.min(column, line.length - 1)];
    } else if (event.key === 'Home') next = current[0];
    else if (event.key === 'End') next = current.at(-1);
    else return;
    event.preventDefault();
    if (next) focus(next.id);
  };
  const swatch = (entry: ColorPaletteEntry, own = false) => <div key={entry.id} className="group relative flex min-h-9 w-6 flex-col items-center">
    <button type="button" role="radio"
      ref={node => { if (node) buttons.current.set(entry.id, node); else buttons.current.delete(entry.id); }}
      aria-label={entry.name} title={entry.name} aria-checked={entry.id === value}
      tabIndex={entry.id === activeId ? 0 : -1} onFocus={() => { focusedSwatch.current = entry.id; setActive(entry.id); }}
      onBlur={event => { if (event.currentTarget.isConnected) focusedSwatch.current = undefined; }} onKeyDown={event => key(event, entry.id, own)}
      onClick={() => { onPick(entry.id); close(); }}
      className="size-6 shrink-0 rounded-full border border-border-control outline-hidden aria-checked:ring-2 aria-checked:ring-focus-ring aria-checked:ring-offset-1 aria-checked:ring-offset-surface-popover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
      // eslint-disable-next-line shadcn/no-inline-styles -- The consumer supplies the swatch colour.
      style={{ backgroundColor: entry.color }} />
    {entry.used && <span aria-hidden data-used-dot="" className="mt-1.5 size-1 rounded-full bg-text-secondary" />}
    {own && <Button type="button" variant="ghost" size="icon-xs" tabIndex={-1}
      className="pointer-events-none absolute -end-1.5 -top-1 size-4 rounded-full bg-surface-popover opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [&_svg]:size-3"
      aria-label={labels.remove(entry.id)} title={labels.remove(entry.id)} onClick={() => remove(entry.id)}><X aria-hidden /></Button>}
  </div>;
  return <Popover open={open} onOpenChange={next => {
    if (!next) { close(); return; }
    const anchor = anchorRef?.current ?? triggerButton.current;
    const rect = anchor?.getBoundingClientRect();
    // Below whenever the whole popup (grid, own colors, field) fits there, so it opens in one familiar place.
    const below = rect ? window.innerHeight - rect.bottom : Infinity;
    setSide(rect && below < FULL_HEIGHT && rect.top > below ? 'top' : 'bottom');
    setActive(value);
    setOpen(true);
  }}>
    <PopoverTrigger asChild ref={triggerButton}>{trigger}</PopoverTrigger>
    {anchorRef && <PopoverAnchor virtualRef={anchorRef} />}
    <PopoverContent side={side} align="start" collisionPadding={8} padding="compact"
      className="max-h-(--radix-popover-content-available-height) w-72 max-w-(--radix-popover-content-available-width) overflow-y-auto overscroll-contain [scrollbar-gutter:stable_both-edges]" aria-label={labels.popover}
      onOpenAutoFocus={event => { event.preventDefault(); focus(activeId); }}
      onEscapeKeyDown={event => {
        if (!editing) return;
        event.preventDefault();
        cancel();
      }}>
      <div className="grid gap-2 p-1">
        <div className="relative grid gap-2" role="radiogroup" aria-label={labels.grid}>
          <div className={SWATCH_GRID}>{palette.map(entry => swatch(entry))}</div>
          <div className={`${SWATCH_GRID} border-t border-border-subtle pt-2`}>
            {ownColors.map(entry => swatch(entry, true))}
            <div>
              <Button ref={add} type="button" variant="ghost" size="icon-xs" className="size-6" aria-label={labels.add} title={labels.add}
                aria-expanded={editing} onClick={() => setEditing(true)}><Plus aria-hidden /></Button>
            </div>
          </div>
        </div>
        {editing && <OwnPaletteField seed={seed} labels={labels} onPreview={onPreview} onAccept={color => { onOwnPick(color); close(); }} />}
      </div>
    </PopoverContent>
  </Popover>;
}

function OwnPaletteField({ seed, labels, onPreview, onAccept }: {
  seed: HexColor; labels: ColorPaletteProps['labels'];
  onPreview: ColorPaletteProps['onPreview']; onAccept: ColorPaletteProps['onOwnPick'];
}) {
  const [draft, setDraft] = useState<string>();
  const text = draft ?? seed;
  const [checked, setChecked] = useState(false);
  const parsed = parseHexColor(text);
  const canApply = parsed !== undefined && parsed !== seed;
  const { isComposingEnter, onCompositionStart, onCompositionEnd } = useImeEnterGuard();
  const accept = () => {
    setChecked(true);
    if (canApply) onAccept(parsed);
  };
  // A surface with its own undo keys keeps them until the first edit here, which stays to be undone even at the opening code.
  return <div className="flex items-center justify-between gap-1" data-untouched={draft === undefined} onCompositionStart={onCompositionStart} onCompositionEnd={onCompositionEnd}>
    <ColorField text={text} color={parsed ?? seed} pickerLabel={labels.pick} hexLabel={labels.hex}
      invalid={checked && !parsed} autoFocusHex
      onText={value => { setDraft(value); setChecked(false); onPreview(null); }}
      onNativeInput={color => { setDraft(color); onPreview(color === seed ? null : color); }}
      onNativeCommit={color => { if (color !== seed) onAccept(color); }}
      onHexBlur={() => setChecked(true)} onHexKeyDown={event => {
        if (isComposingEnter(event) || event.key !== 'Enter') return;
        event.preventDefault();
        accept();
      }} />
    <Button type="button" variant="outline" size="icon-xs" className="size-6" aria-label={labels.apply} title={labels.apply}
      disabled={!canApply} onClick={accept}><Check aria-hidden /></Button>
  </div>;
}
