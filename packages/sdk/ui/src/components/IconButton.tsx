import * as Popper from '@radix-ui/react-popper';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../utils/cn';
import { Button, type ButtonProps } from './Button';
import { TOOLTIP_SURFACE } from './tooltipSurface';
import { useOverlayVisible } from './TransientOverlayScope';

type OwnedProps = 'aria-label' | 'aria-labelledby' | 'title' | 'asChild' | 'disabled' | 'loading';

export interface IconButtonProps extends Omit<ButtonProps, OwnedProps | 'disabledReason'> {
  label: string;
  shortcut?: string;
  disabledReason?: string;
  'aria-label'?: never;
  'aria-labelledby'?: never;
  title?: never;
  asChild?: never;
  disabled?: never;
  loading?: never;
}

const HOVER_DELAY = 400;
const SKIP_DELAY = 300;
type HintSource = 'focus' | 'pointer';
type Hint = { source: HintSource; shown: boolean; close: (keepWarm?: boolean) => void };
type HintWindow = { current?: Hint; warmUntil: number };
const hints = new WeakMap<Document, HintWindow>();

function hold(event: React.SyntheticEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function activates({ key, currentTarget }: React.KeyboardEvent<HTMLButtonElement>) {
  return key === 'Enter' || key === ' '
    || ((key === 'ArrowDown' || key === 'ArrowUp') && currentTarget.hasAttribute('aria-haspopup'));
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(({
  label, shortcut, disabledReason, children, className, 'aria-describedby': describedBy,
  onFocus, onBlur, onPointerEnter, onPointerLeave, onPointerDownCapture, onClickCapture,
  onKeyDownCapture, onKeyUpCapture, ...props
}, ref) => {
  const reasonId = React.useId();
  const [portalDocument, setPortalDocument] = React.useState<Document | null>(null);
  const ownHint = React.useRef<Hint | null>(null);
  const unavailable = !!disabledReason;
  const canShow = useOverlayVisible('tooltip') && props['aria-expanded'] !== true;

  React.useLayoutEffect(() => () => ownHint.current?.close(), [canShow]);

  function show(button: HTMLButtonElement, source: HintSource) {
    if (!canShow || ownHint.current?.source === source || (source === 'pointer' && ownHint.current)) return;
    const doc = button.ownerDocument;
    const hintWindow = hints.get(doc) ?? { warmUntil: 0 };
    hints.set(doc, hintWindow);
    const immediate = source === 'focus' || hintWindow.current?.shown || Date.now() < hintWindow.warmUntil;

    hintWindow.current?.close();
    hintWindow.warmUntil = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hint: Hint = {
      source,
      shown: false,
      close(keepWarm = false) {
        clearTimeout(timer);
        doc.removeEventListener('keydown', onEscape, true);
        ownHint.current = null;
        delete hintWindow.current;
        if (hint.shown) {
          if (keepWarm) hintWindow.warmUntil = Date.now() + SKIP_DELAY;
          setPortalDocument(null);
        }
      },
    };
    function onEscape(event: KeyboardEvent) {
      // A pointer hint must leave the focused control's Escape available.
      if (event.key === 'Escape') hint.close();
    }
    function reveal() {
      if (hintWindow.current !== hint) return;
      hint.shown = true;
      setPortalDocument(doc);
    }

    ownHint.current = hintWindow.current = hint;
    doc.addEventListener('keydown', onEscape, true);
    if (immediate) reveal();
    else timer = setTimeout(reveal, HOVER_DELAY);
  }

  return <Popper.Root>
    <Popper.Anchor asChild>
      <Button type="button" variant="ghost" size="icon-xs" {...props} ref={ref}
        asChild={false} disabled={false} loading={false}
        aria-label={label} aria-labelledby={undefined} title={undefined} aria-disabled={unavailable}
        aria-describedby={[describedBy, unavailable && reasonId].filter(Boolean).join(' ') || undefined}
        className={cn(className, unavailable && 'cursor-default aria-disabled:hover:bg-transparent')}
        onFocus={event => {
          onFocus?.(event);
          if (event.currentTarget.matches(':focus-visible')) show(event.currentTarget, 'focus');
        }}
        onBlur={event => {
          if (ownHint.current?.source === 'focus') ownHint.current.close();
          onBlur?.(event);
        }}
        onPointerEnter={event => {
          onPointerEnter?.(event);
          if (event.pointerType !== 'touch') show(event.currentTarget, 'pointer');
        }}
        onPointerLeave={event => {
          if (ownHint.current?.source === 'pointer') ownHint.current.close(true);
          onPointerLeave?.(event);
        }}
        onPointerDownCapture={event => {
          ownHint.current?.close();
          if (unavailable) event.preventDefault();
          onPointerDownCapture?.(event);
        }}
        onClickCapture={event => {
          ownHint.current?.close();
          if (unavailable) hold(event);
          else onClickCapture?.(event);
        }}
        onKeyDownCapture={event => {
          if (activates(event)) {
            ownHint.current?.close();
            if (unavailable) return hold(event);
          }
          onKeyDownCapture?.(event);
        }}
        onKeyUpCapture={event => {
          if (unavailable && activates(event)) hold(event);
          else onKeyUpCapture?.(event);
        }}>
        {unavailable ? <span className="inline-flex opacity-50">{children}</span> : children}
      </Button>
    </Popper.Anchor>
    {unavailable && <span id={reasonId} hidden>{disabledReason}</span>}
    {canShow && portalDocument && createPortal(
      <Popper.Content role="tooltip" aria-hidden side="top" sideOffset={4} collisionPadding={8}
        className={cn(TOOLTIP_SURFACE, 'pointer-events-none max-w-(--radix-popper-available-width) text-xs wrap-anywhere')}>
        <span className="flex items-center gap-2">
          <span className="min-w-0 font-medium">{label}</span>
          {shortcut && <span className="flex min-w-0 gap-0.5">
            {shortcut.replace(/^⌘(?=[^+\s])/, '⌘+').split(/\+(?=.)/).map((key, index) =>
              <kbd key={index} className="min-w-0 rounded border border-border-control bg-surface-sunken px-1 font-mono text-text-primary">
                {key.trim()}
              </kbd>)}
          </span>}
        </span>
        {unavailable && <span className="block text-text-secondary">{disabledReason}</span>}
      </Popper.Content>,
      portalDocument.body,
    )}
  </Popper.Root>;
});
IconButton.displayName = 'IconButton';
