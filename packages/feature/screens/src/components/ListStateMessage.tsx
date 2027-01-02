import { useRef, type ReactNode, type RefObject } from 'react';
import { Inbox } from 'lucide-react';

import { Button, EmptyState } from '@ap/ui';
import { useFocusHandOver } from './useFocusHandOver';

export type ListStateVariant = 'empty' | 'filtered' | 'error';

export interface ListStateAction {
  label: string;
  onClick: () => void;
  /** Optional staying control to focus in the press before `onClick` runs (e.g. first filter field on filter reset). */
  focusTarget?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
}

interface ListStateMessageBase {
  title: string;
  body?: string;
  action?: ListStateAction;
  /** Preserves existing permission-specific Survey actions that are not plain buttons. */
  actionContent?: ReactNode;
}

/**
 * `align="start"`: the list or panel empty-result card (components.md §13) for list sections that keep their own headings:
 * icon and title, optional next-step body, on the tinted box a table's `StateMessage` draws. Feature packages reach only
 * `@ap/ui`, so the box repeats `StateMessage`'s neutral tokens (`packages/sdk/components/src/state/StateMessage.tsx`). It is for
 * empty results only; an error keeps the centred message. Default `center`: the centred first-use `EmptyState`.
 */
export type ListStateMessageProps = ListStateMessageBase &
  ({ variant: 'empty' | 'filtered'; align?: 'center' | 'start' } | { variant: 'error'; align?: 'center' });

export function ListStateMessage({
  variant,
  title,
  body,
  action,
  actionContent,
  align = 'center',
}: ListStateMessageProps) {
  // A press can take the message away with the focus on its button, as a retry does while the first read runs again.
  const ref = useRef<HTMLDivElement>(null);
  useFocusHandOver(ref);
  const renderedAction =
    action !== undefined ? (
      <Button
        type="button"
        variant="primary"
        size="sm"
        onClick={() => {
          if (action.focusTarget !== undefined) {
            const target =
              typeof action.focusTarget === 'function'
                ? action.focusTarget()
                : action.focusTarget.current;
            target?.focus({ preventScroll: true });
          }
          action.onClick();
        }}
      >
        {action.label}
      </Button>
    ) : (
      actionContent
    );

  if (align === 'start') {
    return (
      <div ref={ref} data-testid="list-state-message" data-variant={variant}>
        <div role="status" className="flex min-h-24 flex-col items-start gap-2 rounded-md bg-surface-sunken p-4 text-text-secondary">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <Inbox className="size-4 shrink-0" aria-hidden="true" />
            {title}
          </p>
          {body !== undefined && <p className="max-w-prose text-xs leading-4 break-keep">{body}</p>}
          {renderedAction !== undefined && <div className="flex flex-wrap items-center gap-3">{renderedAction}</div>}
        </div>
      </div>
    );
  }

  return (
    <div ref={ref} data-testid="list-state-message" data-variant={variant}>
      <EmptyState title={title} {...(body !== undefined ? { body } : {})} action={renderedAction} />
    </div>
  );
}
