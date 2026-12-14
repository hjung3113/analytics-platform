import * as React from 'react';
import { personFallbackLabel } from './personLabel.js';
import { Avatar, AvatarFallback } from '../components/shadcn/avatar.js';
import { cn } from '../utils/cn.js';

export interface AvatarUser {
  display_name: string;
  // No avatar URL in Slice 3 — initials-only fallback.
  // Future: optional avatar_url field.
}

export interface UserAvatarProps {
  user: AvatarUser | null | undefined;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  /** True while the person's name lookup is still in flight. */
  pending?: boolean;
  /** Localized accessible name when the person's name is unavailable (defaults to «이름 확인 불가»). */
  unavailableLabel?: string;
  /** Hides the empty circle from assistive tech when adjacent visible text already names the state. */
  decorative?: boolean;
}

const SIZE_CLASSES = {
  sm: 'h-6 w-6 text-xs',
  md: 'h-8 w-8 text-sm',
  lg: 'h-10 w-10 text-base',
} as const;

const DEFAULT_UNAVAILABLE_LABEL = personFallbackLabel({});
const PENDING_LABEL = personFallbackLabel({ pending: true });

/**
 * Domain wrapper around the shadcn Avatar primitive.
 * Renders an initials-only avatar for a usable display name, or the shared empty dashed circle
 * when the person's name is unavailable or pending (never drawing fallback text as initials).
 */
export function UserAvatar({
  user,
  size = 'md',
  className,
  pending = false,
  unavailableLabel = DEFAULT_UNAVAILABLE_LABEL,
  decorative = false,
}: UserAvatarProps): React.ReactElement {
  const usableName = personFallbackLabel({ displayName: user?.display_name, unavailableText: '' });
  const sizeClass = SIZE_CLASSES[size];

  if (usableName === '' || usableName === PENDING_LABEL) {
    const label = pending || usableName === PENDING_LABEL ? PENDING_LABEL : unavailableLabel;
    return (
      <span
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-border-default text-text-muted',
          sizeClass,
          className,
        )}
        {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
      />
    );
  }

  const initial = usableName.charAt(0).toUpperCase();

  return (
    <Avatar className={cn(sizeClass, className)}>
      <AvatarFallback className={sizeClass}>{initial}</AvatarFallback>
    </Avatar>
  );
}
