import { useRef, type RefObject } from 'react';
import { X } from 'lucide-react';
import { Button } from '../components/Button.js';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../components/shadcn/tooltip.js';
import { cn } from '../utils/cn.js';
import { isFocusUnclaimed } from '../focusHome';
import { useRowRemoval } from '../useRowRemoval';

export interface ActiveFilterBarProps {
  messages?: Partial<{ label: string; remove: (label: string) => string; reset: string }>;
  items: { key: string; label: string; onRemove: () => void }[];
  onClearAll: () => void;
  className?: string;
  /** Field to focus when the last filter or all filters are removed. */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function ActiveFilterBar({ items, onClearAll, className, messages, returnFocusRef }: ActiveFilterBarProps) {
  const bar = useRef<HTMLFieldSetElement>(null);
  // Where the focus goes when an answer that comes later empties the bar, found while the bar still stands.
  const emptied = useRef<HTMLElement | null>(null);
  const removal = useRowRemoval(emptied);
  const findFallback = () => {
    if (!bar.current) return null;
    const candidates = [...document.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]')];
    return candidates.filter(element => element.tabIndex >= 0 && !element.matches(':disabled')
      && !element.closest('[hidden], [inert], [aria-hidden="true"]') && !!bar.current
      && !!(element.compareDocumentPosition(bar.current) & Node.DOCUMENT_POSITION_FOLLOWING)).at(-1) ?? null;
  };
  const handoffFocus = (trigger: HTMLButtonElement, action: () => void) => {
    const focused = document.activeElement === trigger;
    const fallback = focused ? findFallback() : null;
    action();
    if (!focused) return;
    if (!isFocusUnclaimed() && document.activeElement !== trigger) return;
    const target = returnFocusRef?.current ?? fallback;
    if (target?.isConnected) target.focus();
  };
  if (items.length === 0) return null;
  return (
    <TooltipProvider>
      <fieldset
        ref={bar}
        aria-label={messages?.label ?? '적용된 필터'}
        className={cn('flex flex-wrap items-center gap-2 text-xs', className)}
      >
        {items.map(({ key, label, onRemove }) => (
          <span
            key={key}
            className="inline-flex items-center gap-1 rounded-md bg-accent-primary/10 pl-2 text-accent-primary-label"
          >
            {label}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="subtle"
                  size="icon-xs"
                  className="text-current hover:bg-accent-primary/10"
                  aria-label={messages?.remove?.(label) ?? `${label} 필터 제거`}
                  ref={removal.control(key)}
                  onClick={event => {
                    if (items.length === 1) { handoffFocus(event.currentTarget, onRemove); return; }
                    emptied.current = returnFocusRef?.current ?? findFallback();
                    onRemove();
                  }}
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent size="sm">{messages?.remove?.(label) ?? `${label} 필터 제거`}</TooltipContent>
            </Tooltip>
          </span>
        ))}
        <button
          type="button"
          onClick={event => handoffFocus(event.currentTarget, onClearAll)}
          className="rounded-sm text-xs text-accent-primary hover:underline focus-visible:outline focus-visible:outline-focus-ring"
        >
          {messages?.reset ?? '필터 초기화'}
        </button>
      </fieldset>
    </TooltipProvider>
  );
}
