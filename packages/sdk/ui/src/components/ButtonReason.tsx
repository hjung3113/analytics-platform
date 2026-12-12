import type { ReactNode } from 'react';

/** Shared layout for a button description and the submit live region. */
export function ButtonReason({ id, role, children }: { id?: string | undefined; role?: 'status'; children: ReactNode }) {
  return (
    <span className="ap-button-reason">
      <span id={id} role={role} className="break-keep break-words text-xs text-text-muted">{children}</span>
    </span>
  );
}
