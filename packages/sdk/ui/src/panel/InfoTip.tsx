import * as React from 'react';
import { Info } from 'lucide-react';
import { cn } from '../utils/cn.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../components/shadcn/tooltip.js';

export interface InfoTipProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'type' | 'aria-label' | 'aria-describedby'> {
  /** The button's accessible name (e.g. 「설명」). */
  label: string;
  /** Static guidance only. State the reader must see (warnings, partial data, permission notices, state badges) stays visible text. */
  children: React.ReactNode;
  /** Id of the persistent `sr-only` description; a section can point its own `aria-describedby` at it. Default: generated. */
  descriptionId?: string;
}

/** How far a key scrolls a long tip, in px of its box height. The same keys as a page. */
const SCROLL: Record<string, (height: number) => number> = {
  ArrowDown: () => 40, ArrowUp: () => -40, PageDown: height => height * 0.9, PageUp: height => -height * 0.9, End: () => Infinity, Home: () => -Infinity,
};

/**
 * A 24px ⓘ button whose tooltip (hover, focus, click or tap; Esc, leaving or a press outside closes) carries a section's static guidance. The same text stays in one persistent
 * `sr-only` block (a `div`, so block descriptions nest validly) the button is described by, so screen readers get it without opening the tooltip (06 §13, #2300).
 * A text longer than the window scrolls in the tip. The focus never leaves the button: its scroll keys move the open tip, so Tab, Esc and a dialog around it work as for a short one.
 */
export function InfoTip({ label, children, descriptionId, className, onKeyDown, ...rest }: InfoTipProps) {
  const generatedId = React.useId();
  const id = descriptionId ?? generatedId;
  const [open, setOpen] = React.useState(false);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const content = React.useRef<HTMLDivElement>(null);
  // True from a key that scrolled the tip until Esc, a press outside or the focus leaving: a pointer that leaves does not take away what is being read.
  const reading = React.useRef(false);
  const scroll = (event: React.KeyboardEvent) => {
    const box = content.current;
    const by = SCROLL[event.key]?.(box?.clientHeight ?? 0);
    if (!box || by === undefined || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || box.scrollHeight <= box.clientHeight) return;
    event.preventDefault();
    event.stopPropagation();
    reading.current = true;
    box.scrollTop = Math.min(box.scrollHeight - box.clientHeight, Math.max(0, box.scrollTop + by));
  };
  // Radix closes a tooltip on a press of its trigger, but a tap has no hover and a click must not take away what hover has just opened (#4560).
  const pressed = React.useRef(false);
  return <>
    <TooltipProvider delayDuration={200}>
      <Tooltip open={open} onOpenChange={next => { if (next || !(pressed.current || reading.current)) setOpen(next); }}>
        <TooltipTrigger asChild
          onBlur={() => { reading.current = false; }}
          onPointerDown={() => { pressed.current = true; }}
          onPointerUp={() => { pressed.current = false; }}
          onPointerLeave={() => { pressed.current = false; }}
          onClick={event => { event.preventDefault(); setOpen(true); }}>
          <button {...rest} ref={trigger} type="button" aria-describedby={id} aria-label={label} onKeyDown={event => { onKeyDown?.(event); scroll(event); }}
            className={cn('inline-flex size-6 shrink-0 items-center justify-center rounded-xs text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring', className)}>
            <Info className="size-3.5" aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent ref={content} portal size="sm" data-fill-tip={id} data-scrolled-by-button=""
          className="max-h-(--radix-tooltip-content-available-height) max-w-72 overflow-y-auto wrap-anywhere"
          onEscapeKeyDown={() => { reading.current = false; }}
          onPointerDownOutside={event => { if (trigger.current?.contains(event.target as Node)) event.preventDefault(); else reading.current = false; }}>{children}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
    {/* One persistent description; the portaled tooltip shows the same text. */}
    <div id={id} className="sr-only">{children}</div>
  </>;
}
