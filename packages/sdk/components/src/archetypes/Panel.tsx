import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cn } from '@ap/ui';
import { useInWorkspacePanel } from '../workspace/panelContext';

export function Panel({ title, subtitle, actions, badge, footer, children, className, bodyClassName, id, ...section }: {
  title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; id?: string;
  /** A status signal next to the title. A defined slot keeps the title row on one line. */
  badge?: ReactNode;
  footer?: ReactNode;
} & Pick<ComponentPropsWithRef<'section'>, 'ref' | 'tabIndex' | 'aria-describedby' | 'onFocus' | 'onBlur'>) {
  return <PanelFrame {...section} title={title} subtitle={subtitle} actions={actions} badge={badge} footer={footer}
    className={className} bodyClassName={bodyClassName} id={id}>{children}</PanelFrame>;
}

export function PanelFrame({ title, note, subtitle, actions, badge, trust, footer, children, className, bodyClassName, id, ...section }:
  Parameters<typeof Panel>[0] & {
    /** Stays beside the title on the first line, where the title truncates to make room. */
    note?: ReactNode;
    trust?: ReactNode;
  }) {
  // The workspace tab already shows this title.
  const inPanel = useInWorkspacePanel();
  const hasBadgeSlot = badge !== undefined;
  const hasTrustSlot = trust !== undefined;
  const regionName = hasBadgeSlot && typeof title === 'string' ? title : undefined;
  const heading = title && <h2 id={id} title={hasBadgeSlot && typeof title === 'string' ? title : undefined}
    className={cn('t-card-title', hasBadgeSlot && 'min-w-16 truncate', inPanel && 'sr-only')}>{title}</h2>;
  const rowHeight = subtitle ? 'h-16' : 'h-12';
  const headerLayout = cn(
    hasTrustSlot && '@container items-start',
    !hasTrustSlot && hasBadgeSlot && ['flex-nowrap items-center', rowHeight],
    !hasTrustSlot && !hasBadgeSlot && 'flex-wrap items-start pb-2 pt-3',
  );
  const titleGroup = <>
    {/* A query panel's badge is its failure or cancelled notice and recovery button, the one item that takes the next line when the title row is full. */}
    {/* Without a subtitle the title line keeps the row's 36px when the notice wraps, so it stays level with the panel menu. */}
    {hasTrustSlot ? <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <div className={cn('flex min-w-0 max-w-full items-center gap-2', !subtitle && !inPanel && 'min-h-9')}>{heading}{note}</div>
      {badge}
    </div> : hasBadgeSlot ? <div className="flex min-w-0 items-center gap-2">{heading}{note}{badge}</div> : heading}
    {subtitle && <p className={cn('text-xs text-text-muted', hasBadgeSlot && 'truncate', hasTrustSlot && 'w-0 min-w-full')}>{subtitle}</p>}
  </>;
  return <section {...section} aria-label={regionName} aria-labelledby={!regionName && title && id ? id : undefined} className={cn('rounded-lg border border-border-subtle bg-surface-card ap-query-loading-clear', inPanel ? 'elevation-flat' : 'elevation-panel', className)}>
    {(title || actions) && <header className={cn('flex justify-between gap-2 px-4', headerLayout)}>
      {/* Trust wraps as one item and can use the full header width under the first-row actions. */}
      {hasTrustSlot ? <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
        <div className={cn('flex min-w-0 grow basis-[max-content] flex-col justify-center', subtitle ? 'min-h-16' : 'min-h-12 py-1.5')}>{titleGroup}</div>
        <div className="flex min-h-8 min-w-0 max-w-[100cqi] shrink-0 basis-[max-content] flex-wrap items-center gap-2 whitespace-nowrap empty:hidden">{trust}</div>
      </div> : <div className={hasBadgeSlot ? 'min-w-0 flex-1' : undefined}>{titleGroup}</div>}
      {actions && <div className={cn('flex items-center gap-2', hasTrustSlot && rowHeight, hasBadgeSlot ? 'shrink-0 whitespace-nowrap' : 'flex-wrap')}>{actions}</div>}
    </header>}
    <div className={cn('px-4 pb-4', !title && !actions && 'pt-4', bodyClassName)}>{children}</div>
    {footer}
  </section>;
}
