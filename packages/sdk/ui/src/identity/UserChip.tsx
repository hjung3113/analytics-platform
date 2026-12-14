import * as React from 'react';
import { personFallbackLabel } from './personLabel.js';
import { UserAvatar } from './UserAvatar.js';
import type { AvatarUser } from './UserAvatar.js';
import { cn } from '../utils/cn.js';

export interface UserChipProps {
  user: AvatarUser | null | undefined;
  size?: 'sm' | 'md';
  sub?: string;
  className?: string;
  /** True while the person's name lookup is still in flight (shows «…» with the empty dashed circle). */
  pending?: boolean;
  /** Localized label when the person's name is unavailable (defaults to «이름 확인 불가»). */
  unavailableLabel?: string;
}

const DEFAULT_UNAVAILABLE_LABEL = personFallbackLabel({});
const PENDING_LABEL = personFallbackLabel({ pending: true });

/**
 * Composes UserAvatar + display_name + optional sub-label.
 * When user is null/undefined or has an unusable name, renders the muted unavailable label
 * (or «…» while pending) next to the empty dashed-border avatar circle.
 */
export function UserChip({
  user,
  size = 'md',
  sub,
  className,
  pending = false,
  unavailableLabel = DEFAULT_UNAVAILABLE_LABEL,
}: UserChipProps): React.ReactElement {
  const nameClass = size === 'sm' ? 'text-xs' : 'text-sm';
  const avatarSize = size === 'sm' ? 'sm' : 'md';
  const subRef = React.useRef<HTMLSpanElement>(null);
  const usableName = personFallbackLabel({ displayName: user?.display_name, unavailableText: '' });

  React.useLayoutEffect(() => {
    const line = subRef.current;
    const stack = line?.parentElement;
    if (!line || !stack) return;
    const range = line.ownerDocument.createRange();
    if (typeof range.getClientRects !== 'function') return;
    const measure = () => {
      range.selectNodeContents(line);
      const rects = Array.from(range.getClientRects());
      const wraps = rects.some(rect => rect.top !== rects[0]?.top);
      stack.toggleAttribute('data-sub-wraps', wraps);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(line);
    return () => {
      observer?.disconnect();
      stack.removeAttribute('data-sub-wraps');
    };
  }, [usableName, sub]);

  if (usableName === '' || usableName === PENDING_LABEL) {
    const fallbackText = pending || usableName === PENDING_LABEL ? PENDING_LABEL : unavailableLabel;
    return (
      <span className={cn('inline-flex items-center gap-1.5', className)}>
        {/* Give the empty avatar the same baseline as an initial so FieldRow aligns with the text. */}
        <UserAvatar user={null} size={avatarSize} decorative className="before:invisible before:content-['A']" />
        <span className={cn(nameClass, 'text-text-muted')}>{fallbackText}</span>
      </span>
    );
  }

  return (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
      <UserAvatar user={{ display_name: usableName }} size={avatarSize} />
      {/* The default FieldRow value aligns the lines of a marked stack. */}
      <span data-field-stack="" className="flex flex-col data-[sub-wraps]:[--field-stack-margin:0px]">
        <span className={cn(nameClass, 'text-text-primary')}>{usableName}</span>
        {sub !== undefined && (
          <span ref={subRef} className="mt-0.5 text-xs text-text-muted">{sub}</span>
        )}
      </span>
    </span>
  );
}
