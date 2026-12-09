import type { ReactNode } from 'react';
import { cn } from '../utils/cn';

export type FormLayoutProps = {
  /** Full-width content above the fields, such as a heading or a target picker. */
  header?: ReactNode;
  children: ReactNode;
  /** Trailing action row, placed inside the summary column when present. */
  actions: ReactNode;
  /** Optional summary and remaining fields for a form with a long list in its main column. */
  summary?: ReactNode;
};

/** Lays out fields inside a consumer-owned form. */
export function FormLayout({ header, children, actions, summary }: FormLayoutProps) {
  const hasSummary = summary != null && typeof summary !== 'boolean';
  return (
    <div className={cn('elevation-panel flex w-full min-w-0 flex-col gap-4 border bg-surface-card p-4', !hasSummary && 'mx-auto max-w-4xl')}>
      {header}
      {hasSummary ? (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-4">{children}</div>
          <div
            data-form-layout-summary=""
            className="flex min-w-0 flex-col gap-2 rounded-md bg-surface-sunken p-4 lg:sticky lg:top-[calc(var(--page-sticky-offset,0px)+1rem)] lg:max-h-[calc(100dvh-var(--page-sticky-offset,0px)-1rem)] lg:self-start lg:overflow-y-auto"
          >
            {summary}
            <div className="flex flex-wrap justify-end gap-2">{actions}</div>
          </div>
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-col gap-4">{children}</div>
          <div className="flex flex-wrap justify-end gap-2 border-t border-border-subtle pt-4">{actions}</div>
        </>
      )}
    </div>
  );
}
