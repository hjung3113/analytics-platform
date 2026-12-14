import * as React from 'react';
import { cn } from '../utils/cn.js';

export interface FieldListProps {
  children: React.ReactNode;
  /** Applied to the root dl, which holds the rows and supplies the width for column layout. */
  className?: string;
  /** `inline`: one wrapping line of label–value pairs (object meta under a title); the rows inside take the inline layout. Default: responsive columns for rows without an explicit layout. */
  layout?: 'inline';
}

export const FieldListContext = React.createContext<{
  inList: boolean;
  layout?: 'inline' | undefined;
  columns?: boolean;
}>({ inList: false });

const LAYOUT_CLASSES = {
  inline: 'm-0 flex flex-wrap items-baseline gap-x-4 gap-y-1',
  columns: [
    // The list separates columns. Each row keeps its own gap between label and value.
    'data-[field-columns]:has-[>[data-field-column]]:grid data-[field-columns]:items-baseline data-[field-columns]:gap-x-6',
    // The smaller subgrid gap gives half the difference back to the label track. Budget for it inside the 7rem cap.
    'data-[field-columns]:[--field-column-tracks:fit-content(calc(7rem-var(--spacing)*1.5))_minmax(0,1fr)]',
    'data-[field-columns=2]:grid-cols-[repeat(2,var(--field-column-tracks))]',
    // Rows give up their own inset between columns, so the list takes it and the labels stay where one column puts them.
    'data-[field-columns]:has-[>[data-field-inset=default]]:px-4',
    // Anything else in the list still reaches its edges and keeps its own inset.
    'data-[field-columns]:has-[>[data-field-inset=default]]:[&>:not([data-field-column])]:-mx-4',
    'data-[field-columns=3]:grid-cols-[repeat(3,var(--field-column-tracks))]',
    'data-[field-columns]:[&>:not([data-field-column=pair])]:col-span-full',
    'data-[field-columns]:[&>[data-field-column]]:grid',
    'data-[field-columns]:[&>[data-field-column]]:px-0',
    'data-[field-columns]:[&>[data-field-column]]:[--field-stack-margin:0px]',
    'data-[field-columns]:[&>[data-field-column]]:[--field-stack-align:flex-start]',
    'data-[field-columns]:[&>[data-field-column]>dd>div.flex-col.items-end]:items-stretch',
    'data-[field-columns]:[&>[data-field-column]>dt]:min-w-0',
    'data-[field-columns]:[&>[data-field-column]>dt]:break-keep',
    'data-[field-columns]:[&>[data-field-column]>dt]:wrap-anywhere',
    'data-[field-columns]:[&>[data-field-column=pair]]:col-span-2',
    'data-[field-columns]:[&>[data-field-column]]:grid-cols-subgrid',
    'data-[field-columns]:[&>[data-field-column=wide]>dd]:col-start-2',
    'data-[field-columns]:[&>[data-field-column=wide]>dd]:-col-end-1',
  ],
};

const COLUMN_ATTRIBUTE = 'data-field-columns';
const TWO_COLUMN_MIN_REM = 28;
const THREE_COLUMN_MIN_REM = 52;
const DATE_FIELD_EXTRA_REM = 7;

function borderBoxWidth(list: HTMLDListElement, view: Window) {
  const style = view.getComputedStyle(list);
  const width = parseFloat(style.width);
  if (style.boxSizing === 'border-box') return width;
  return width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) +
    parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
}

/** `dl` that makes the `FieldRow`s inside it render `dt`/`dd`, so screen readers get the label–value pairs. */
export function FieldList({ children, className, layout }: FieldListProps) {
  const useColumns = layout !== 'inline';
  const value = React.useMemo(() => ({ inList: true, layout, columns: useColumns }), [layout, useColumns]);
  const listRef = React.useRef<HTMLDListElement>(null);

  React.useLayoutEffect(() => {
    const list = listRef.current;
    const view = list?.ownerDocument.defaultView;
    if (!useColumns || !list || !view || typeof view.ResizeObserver !== 'function') return;

    const measure = () => {
      // Use the single-column width so changing the grid cannot change the count that selected it.
      const previousColumns = list.getAttribute(COLUMN_ATTRIBUTE);
      list.removeAttribute(COLUMN_ATTRIBUTE);
      let columns: string | null = null;
      if (list.querySelector(':scope > [data-field-column]') && list.getClientRects().length) {
        const rem = parseFloat(view.getComputedStyle(list.ownerDocument.documentElement).fontSize);
        const width = borderBoxWidth(list, view) / rem;
        const dateExtra = list.querySelector(':scope > [data-field-column] [data-date-field]') ? DATE_FIELD_EXTRA_REM : 0;
        if (width >= THREE_COLUMN_MIN_REM + dateExtra) columns = '3';
        else if (width >= TWO_COLUMN_MIN_REM + dateExtra) columns = '2';
      }
      if (columns !== null) list.setAttribute(COLUMN_ATTRIBUTE, columns);
      return columns !== previousColumns;
    };
    measure();

    let resumeFrame: number | undefined;
    const resize = new view.ResizeObserver(() => {
      if (!measure()) return;
      // Apply columns in the same resize as child layout updates. A changed grid can resize
      // this box again, so resume observing it after the current delivery.
      resize.unobserve(list);
      resumeFrame = view.requestAnimationFrame(() => {
        resumeFrame = undefined;
        resize.observe(list, { box: 'border-box' });
      });
    });
    resize.observe(list, { box: 'border-box' });
    const content = new view.MutationObserver(measure);
    content.observe(list, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'data-field-column', 'data-date-field'],
    });

    return () => {
      resize.disconnect();
      content.disconnect();
      if (resumeFrame !== undefined) view.cancelAnimationFrame(resumeFrame);
      list.removeAttribute(COLUMN_ATTRIBUTE);
    };
  }, [useColumns]);

  return (
    <FieldListContext.Provider value={value}>
      <dl ref={listRef} className={cn(useColumns ? LAYOUT_CLASSES.columns : LAYOUT_CLASSES.inline, className)}>
        {children}
      </dl>
    </FieldListContext.Provider>
  );
}
