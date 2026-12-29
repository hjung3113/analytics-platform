import * as Popper from '@radix-ui/react-popper';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../utils/cn';
import { Button, type ButtonProps } from './Button';
import { isOverlayFocusReturn } from './overlayFocusReturn';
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
type HintWindow = { current?: Hint; warmUntil: number; heldEscape?: AbortController };
const hints = new WeakMap<Document, HintWindow>();

function escapeAlreadyUsed(event: KeyboardEvent) {
  return event.isComposing || event.defaultPrevented || event.cancelBubble;
}

function consumeEscape(event: KeyboardEvent) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

function guardHeldEscape(target: EventTarget, state: HintWindow) {
  state.heldEscape?.abort();
  const held = new AbortController();
  state.heldEscape = held;
  const end = () => {
    delete state.heldEscape;
    held.abort();
  };
  const options = { capture: true, signal: held.signal };
  target.addEventListener('keydown', event => {
    const key = event as KeyboardEvent;
    if (key.key !== 'Escape') return;
    if (!key.repeat) end();
    else if (!escapeAlreadyUsed(key)) consumeEscape(key);
  }, options);
  target.addEventListener('keyup', event => { if ((event as KeyboardEvent).key === 'Escape') end(); }, options);
  // Descendant blur is part of ordinary focus movement and does not release the key.
  target.addEventListener('blur', end, { signal: held.signal });
}

function isActivation(event: React.SyntheticEvent<HTMLButtonElement>) {
  if ('key' in event && typeof event.key === 'string') {
    return event.key === 'Enter' || event.key === ' '
      || ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && event.currentTarget.hasAttribute('aria-haspopup'));
  }
  return true;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(({
  label, shortcut, disabledReason, children, className, 'aria-describedby': describedBy,
  onFocus, onBlur, onPointerEnter, onPointerLeave, onPointerDownCapture, ...props
}, ref) => {
  const reasonId = React.useId();
  const [portalDocument, setPortalDocument] = React.useState<Document | null>(null);
  const ownHint = React.useRef<Hint | null>(null);
  const unavailable = !!disabledReason;
  const canShow = useOverlayVisible() && props['aria-expanded'] !== true;

  React.useLayoutEffect(() => () => ownHint.current?.close(), [canShow]);

  function gate<E extends React.SyntheticEvent<HTMLButtonElement>>(handler?: React.EventHandler<E>): React.EventHandler<E> {
    return event => {
      if (isActivation(event)) {
        if (event.type !== 'keyup') ownHint.current?.close();
        if (unavailable) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      handler?.(event);
    };
  }

  function show(button: HTMLButtonElement, source: HintSource) {
    if (!canShow || ownHint.current?.source === source || (source === 'pointer' && ownHint.current)) return;
    const doc = button.ownerDocument;
    const hintWindow = hints.get(doc) ?? { warmUntil: 0 };
    hints.set(doc, hintWindow);
    // Like a focused Radix tooltip, a focus tag gets first claim over the enclosing layer.
    // Window capture runs before Radix's document capture, regardless of mount order.
    const keyTarget: EventTarget = (source === 'focus' && doc.defaultView) || doc;
    const immediate = source === 'focus' || hintWindow.current?.shown || Date.now() < hintWindow.warmUntil;

    hintWindow.current?.close();
    hintWindow.warmUntil = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hint: Hint = {
      source,
      shown: false,
      close(keepWarm = false) {
        clearTimeout(timer);
        keyTarget.removeEventListener('keydown', onEscape, true);
        if (ownHint.current === hint) ownHint.current = null;
        if (hintWindow.current === hint) delete hintWindow.current;
        if (hint.shown) {
          if (keepWarm) hintWindow.warmUntil = Date.now() + SKIP_DELAY;
          setPortalDocument(null);
        }
      },
    };
    function onEscape(event: Event) {
      const key = event as KeyboardEvent;
      if (key.key !== 'Escape' || key.isComposing) return;
      if (source === 'focus') {
        if (escapeAlreadyUsed(key) || key.repeat || !hint.shown || key.target !== button) return;
        consumeEscape(key);
        guardHeldEscape(keyTarget, hintWindow);
      }
      // Pointer hints, including pending hovers, leave Escape with the focused control.
      hint.close();
    }
    function reveal() {
      if (hintWindow.current !== hint) return;
      hint.shown = true;
      setPortalDocument(doc);
    }

    ownHint.current = hintWindow.current = hint;
    keyTarget.addEventListener('keydown', onEscape, true);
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
          if (!isOverlayFocusReturn(event.currentTarget.ownerDocument) && event.currentTarget.matches(':focus-visible')) {
            show(event.currentTarget, 'focus');
          }
          onFocus?.(event);
        }}
        onBlur={event => {
          if (ownHint.current?.source === 'focus') ownHint.current.close();
          onBlur?.(event);
        }}
        onPointerEnter={event => {
          if (event.pointerType !== 'touch') show(event.currentTarget, 'pointer');
          onPointerEnter?.(event);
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
        onClickCapture={gate(props.onClickCapture)}
        onDoubleClickCapture={gate(props.onDoubleClickCapture)}
        onAuxClickCapture={gate(props.onAuxClickCapture)}
        onKeyDownCapture={gate(props.onKeyDownCapture)}
        onKeyUpCapture={gate(props.onKeyUpCapture)}>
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
