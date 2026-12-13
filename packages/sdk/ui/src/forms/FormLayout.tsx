import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { cn } from '../utils/cn';

function scrollContainerOf(element: HTMLElement): HTMLElement | null {
  const { body, documentElement } = element.ownerDocument;
  for (let node = element.parentElement; node && node !== body && node !== documentElement; node = node.parentElement) {
    if (/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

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
  const summaryRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = summaryRef.current;
    if (!element) return;
    // Tailwind's lg breakpoint, where the summary becomes sticky.
    const desktop = window.matchMedia?.('(min-width: 64rem)');
    if (!desktop) return;
    const container = scrollContainerOf(element);
    const page = element.closest('[data-platform-page]');
    const update = () => {
      const height = container?.clientHeight ?? window.innerHeight;
      if (!desktop.matches || height <= 0) {
        element.style.maxHeight = '';
        return;
      }
      const stickyOffset = getComputedStyle(element).getPropertyValue('--page-sticky-offset')
        || (page && getComputedStyle(page).getPropertyValue('--page-sticky-offset'));
      element.style.maxHeight = `${Math.max(0, height - (parseFloat(stickyOffset || '0') || 0) - 16)}px`;
    };
    update();
    const resize = container && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    if (container) resize?.observe(container);
    // PlatformPage can update its offset without resizing the scroll container.
    const chrome = page ? new MutationObserver(update) : null;
    if (page) chrome?.observe(page, { attributes: true, attributeFilter: ['style'] });
    window.addEventListener('resize', update);
    return () => {
      resize?.disconnect();
      chrome?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [hasSummary]);

  return (
    <div className={cn('elevation-panel flex w-full min-w-0 flex-col gap-4 border bg-surface-card p-4', !hasSummary && 'mx-auto max-w-4xl')}>
      {header}
      {hasSummary ? (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-4">{children}</div>
          <div
            ref={summaryRef}
            data-form-layout-summary=""
            className="flex min-w-0 flex-col gap-2 rounded-md bg-surface-sunken p-4 lg:sticky lg:top-[calc(var(--page-sticky-offset,0px)+1rem)] lg:max-h-[calc(100dvh-var(--page-sticky-offset,0px)-1rem)] lg:self-start lg:overflow-y-auto"
          >
            {summary}
            <div className="@container button-reason-end flex flex-wrap justify-end gap-2">{actions}</div>
          </div>
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-col gap-4">{children}</div>
          <div className="@container button-reason-end flex flex-wrap justify-end gap-2 border-t border-border-subtle pt-4">{actions}</div>
        </>
      )}
    </div>
  );
}
