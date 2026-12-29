import type { ReactNode, Ref } from 'react';
import { Button, StatusBadge, type ButtonProps } from '@ap/ui';
import type { Status } from '../endpoints';
import { useCopy } from '../messages';
export function ItemStatus({ status }: { status: Status }) {
  const c = useCopy();
  return <StatusBadge tone={status === 'verified' ? 'success' : status === 'done' ? 'warning' : status === 'in_progress' ? 'info' : 'neutral'}>{c.statuses[status]}</StatusBadge>;
}
/** A button that changes the draft. While `locked` it is marked, not natively disabled (that would drop the focus it holds), and does nothing (#4784). */
export function DraftButton({ locked, onClick, ...props }: Omit<ButtonProps, 'className'> & { locked: boolean; ref?: Ref<HTMLButtonElement> }) {
  return <Button type="button" {...props} aria-disabled={locked || undefined} className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50" onClick={event => { if (!locked) onClick?.(event); }} />;
}
export function Section({ title, children }: { title: string; children: ReactNode }) { return <section className="space-y-3 border-t border-border-subtle py-4"><h2 className="text-sm font-semibold">{title}</h2>{children}</section>; }
