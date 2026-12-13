import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@ap/ui';

const separatorText = '· ';

export function TableResultSummary({ count, caption, refresh, live, separate, repeatsPageContext }: {
  count: ReactNode;
  caption: ReactNode;
  refresh: ReactNode;
  live: 'off' | 'polite';
  separate: boolean;
  repeatsPageContext: boolean;
}) {
  const line = useRef<HTMLSpanElement>(null);
  const counter = useRef<HTMLSpanElement>(null);
  const separator = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const descriptionId = useId();
  const [omittedCaption, setOmittedCaption] = useState<string>();
  const measure = useCallback(() => {
    const label = text.current;
    const dot = separator.current;
    if (!label || !dot || !counter.current) return;
    // Put both pieces back in flow for measurement. A hidden caption stays
    // invisible during the probe, including to the count's live region.
    const hidden = label.hidden;
    label.hidden = false;
    dot.hidden = false;
    const allocated = label.getBoundingClientRect();
    const belowCount = allocated.top >= counter.current.getBoundingClientRect().bottom;
    label.style.position = 'absolute';
    label.style.inlineSize = 'max-content';
    const naturalWidth = label.getBoundingClientRect().width;
    label.style.inlineSize = '';
    label.style.position = '';
    label.hidden = hidden;
    dot.hidden = hidden;
    const wraps = naturalWidth > allocated.width || (naturalWidth > 0 && belowCount);
    setOmittedCaption(wraps ? (label.textContent ?? '') : undefined);
  }, []);

  useLayoutEffect(() => {
    if (repeatsPageContext) measure();
  }, [repeatsPageContext, measure, count, caption, refresh]);
  useLayoutEffect(() => {
    if (!repeatsPageContext || !line.current) return;
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    const band = line.current.closest('[data-table-status-line]');
    const table = line.current.closest('section');
    observer?.observe(line.current);
    if (band) observer?.observe(band);
    if (table) observer?.observe(table);
    const fonts = document.fonts;
    fonts?.addEventListener('loadingdone', measure);
    return () => {
      observer?.disconnect();
      fonts?.removeEventListener('loadingdone', measure);
    };
  }, [repeatsPageContext, measure]);

  const omitted = repeatsPageContext && omittedCaption !== undefined;
  return <>
    <span ref={line} className={cn('flex min-w-0 max-w-full flex-wrap items-baseline gap-y-1 tabular', separate && 'ml-auto')} aria-live={live}>
      <span ref={counter} className="inline-flex items-baseline gap-1 whitespace-nowrap" role={omitted ? 'group' : undefined}
        aria-describedby={omitted ? descriptionId : undefined} title={omitted ? omittedCaption : undefined}>
        {count}{' '}<span ref={separator} aria-hidden="true" className={cn('whitespace-pre', omitted && 'invisible')} hidden={omitted}>{separatorText}</span>
      </span>
      <span ref={text} className={cn('min-w-0 whitespace-normal wrap-anywhere break-keep', omitted && 'invisible')} hidden={omitted}>{caption}</span>
      {refresh}
    </span>
    {omitted && <span id={descriptionId} hidden>{omittedCaption}</span>}
  </>;
}
