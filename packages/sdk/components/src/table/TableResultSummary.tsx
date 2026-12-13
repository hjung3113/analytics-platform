import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@ap/ui';

const separatorText = '· ';
const captionClass = 'min-w-0 whitespace-normal wrap-anywhere break-keep';
// Omitted on screen only: the caption never leaves the accessibility tree, so resizing announces nothing.
const omittedClass = 'sr-only';

function countResultBandRows(band: HTMLElement) {
  let rows = 0;
  let bottom = -Infinity;
  for (const item of band.children) {
    const rect = item.getBoundingClientRect();
    if (rect.height === 0) continue;
    if (rect.top >= bottom) rows++;
    bottom = Math.max(bottom, rect.bottom);
  }
  return rows;
}

function captionAddsBandRow(band: HTMLElement, summary: Element, label: HTMLElement, dot: HTMLElement) {
  const rowsWithCaption = countResultBandRows(band);
  if (rowsWithCaption < 2) return false;

  // The merged toolbar can size the band to its contents. Compare both layouts
  // at the width allocated with the caption in flow, even when it was omitted.
  const { width } = band.getBoundingClientRect();
  const { inlineSize, flexShrink } = band.style;
  band.style.inlineSize = `${width}px`;
  band.style.flexShrink = '0';
  label.className = omittedClass;
  dot.hidden = true;
  const rowsWithoutCaption = countResultBandRows(band);
  const trust = band.querySelector('[data-table-result-trust]')?.getBoundingClientRect();
  const trustStillWraps = trust && trust.height > 0 && trust.top >= summary.getBoundingClientRect().bottom;
  band.style.inlineSize = inlineSize;
  band.style.flexShrink = flexShrink;
  return !trustStillWraps && rowsWithoutCaption < rowsWithCaption;
}

export function TableResultSummary({ count, caption, refresh, live, separate, repeatsPageContext }: {
  count: string;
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
    const summary = line.current?.closest('[data-table-status-line] > *');
    const band = summary?.parentElement;
    if (!label || !dot || !counter.current || !summary || !band) return;
    // Put both pieces back in flow for the probe, then restore what React rendered.
    const { className } = label;
    const hidden = dot.hidden;
    label.className = captionClass;
    dot.hidden = false;
    const allocated = label.getBoundingClientRect();
    const belowCount = allocated.top >= counter.current.getBoundingClientRect().bottom;
    label.style.position = 'absolute';
    label.style.inlineSize = 'max-content';
    const naturalWidth = label.getBoundingClientRect().width;
    label.style.inlineSize = '';
    label.style.position = '';
    const wraps = naturalWidth > allocated.width || (naturalWidth > 0 && belowCount);
    const omit = wraps || captionAddsBandRow(band, summary, label, dot);
    label.className = className;
    dot.hidden = hidden;
    setOmittedCaption(omit ? (label.textContent ?? '') : undefined);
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
    if (band && observer) {
      observer.observe(band);
      for (const item of band.children) observer.observe(item);
    }
    if (table) observer?.observe(table);
    const fonts = document.fonts;
    fonts?.addEventListener('loadingdone', measure);
    return () => {
      observer?.disconnect();
      fonts?.removeEventListener('loadingdone', measure);
    };
  }, [repeatsPageContext, measure]);

  const omitted = repeatsPageContext && omittedCaption !== undefined;
  return <span ref={line} className={cn('flex min-w-0 max-w-full flex-wrap items-baseline gap-y-1 tabular', separate && 'ml-auto')} aria-live={live}>
    <span ref={counter} className="inline-flex items-baseline gap-1 whitespace-nowrap" role={omitted ? 'group' : undefined}
      aria-label={omitted ? count : undefined} aria-describedby={omitted ? descriptionId : undefined} title={omitted ? omittedCaption : undefined}>
      {count}{' '}<span ref={separator} aria-hidden="true" className="whitespace-pre" hidden={omitted}>{separatorText}</span>
    </span>
    <span ref={text} id={descriptionId} className={omitted ? omittedClass : captionClass}>{caption}</span>
    {refresh}
  </span>;
}
