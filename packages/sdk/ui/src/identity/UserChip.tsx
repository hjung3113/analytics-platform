import * as React from 'react';
import { UserAvatar } from './UserAvatar.js';
import type { AvatarUser } from './UserAvatar.js';
import { cn } from '../utils/cn.js';

export interface UserChipProps {
  user: AvatarUser | null | undefined;
  size?: 'sm' | 'md';
  sub?: string;
  className?: string;
}

/**
 * Composes UserAvatar + display_name + optional sub-label.
 * When user is null/undefined, renders a muted "알 수 없는 사용자" placeholder
 * with a dashed-border avatar circle.
 */
export function UserChip({ user, size = 'md', sub, className }: UserChipProps): React.ReactElement {
  const nameClass = size === 'sm' ? 'text-xs' : 'text-sm';
  const avatarSize = size === 'sm' ? 'sm' : 'md';
  const subRef = React.useRef<HTMLSpanElement>(null);
  const displayName = user?.display_name;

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
  }, [displayName, sub]);

  if (user == null) {
    return (
      <span className={cn('inline-flex items-center gap-1.5', className)}>
        <span
          className={cn(
            'inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-border-default',
            avatarSize === 'sm' ? 'h-6 w-6 text-xs' : 'h-8 w-8 text-sm',
            'text-text-muted',
          )}
          aria-hidden="true"
        />
        <span className={cn(nameClass, 'text-text-muted')}>알 수 없는 사용자</span>
      </span>
    );
  }

  return (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
      <UserAvatar user={user} size={avatarSize} />
      {/* The default FieldRow value aligns the lines of a marked stack. */}
      <span data-field-stack="" className="flex flex-col data-[sub-wraps]:[--field-stack-margin:0px]">
        <span className={cn(nameClass, 'text-text-primary')}>{displayName}</span>
        {sub !== undefined && (
          <span ref={subRef} className="mt-0.5 text-xs text-text-muted">{sub}</span>
        )}
      </span>
    </span>
  );
}
