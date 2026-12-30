import { StatusBadgeFrame } from '@ap/ui';

/** Shared marks for the ordinary lifecycle states in an operational list. */
export function LifecycleListStatus({
  tone,
  children,
}: {
  tone: 'internal-todo' | 'internal-doing' | 'internal-done' | 'muted';
  children: string;
}) {
  return (
    <StatusBadgeFrame
      appearance="plain"
      tone={tone}
      dot
      className="flex w-fit whitespace-nowrap"
      {...(tone === 'internal-doing' ? { textClassName: 'text-text-primary' } : {})}
      indicator={tone === 'internal-todo' ? (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full border border-status-internal-todo" />
      ) : undefined}
    >
      {children}
    </StatusBadgeFrame>
  );
}
