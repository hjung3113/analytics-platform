import * as React from 'react';
import { cn } from '../utils/cn.js';

export interface FieldListProps {
  children: React.ReactNode;
  /** Applied to the sizing container when columns are enabled. */
  className?: string;
  /** `inline`: one wrapping line of label–value pairs (object meta under a title); the rows inside take the inline layout. Default: the rows' own layout. */
  layout?: 'inline';
  /** Opt in to columns based on the list width; a list with date fields starts them 7rem wider. Ignored for inline lists. */
  columns?: boolean;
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
    '@min-[28rem]/fields:grid @min-[28rem]/fields:items-baseline @min-[28rem]/fields:gap-x-6',
    // The smaller subgrid gap gives half the difference back to the label track. Budget for it inside the 7rem cap.
    '@min-[28rem]/fields:[--field-column-tracks:fit-content(calc(7rem-var(--spacing)*1.5))_minmax(0,1fr)]',
    '@min-[28rem]/fields:grid-cols-[repeat(2,var(--field-column-tracks))]',
    // Rows give up their own inset between columns, so the list takes it and the labels stay where one column puts them.
    '@min-[28rem]/fields:has-[>[data-field-inset=default]]:px-4',
    // Anything else in the list still reaches its edges and keeps its own inset.
    '@min-[28rem]/fields:has-[>[data-field-inset=default]]:[&>:not([data-field-column])]:-mx-4',
    '@min-[52rem]/fields:grid-cols-[repeat(3,var(--field-column-tracks))]',
    '@min-[28rem]/fields:[&>:not([data-field-column=pair])]:col-span-full',
    '@min-[28rem]/fields:[&>[data-field-column]]:grid',
    '@min-[28rem]/fields:[&>[data-field-column]]:px-0',
    '@min-[28rem]/fields:[&>[data-field-column]]:[--field-stack-margin:0px]',
    '@min-[28rem]/fields:[&>[data-field-column]]:[--field-stack-align:flex-start]',
    '@min-[28rem]/fields:[&>[data-field-column]>dd>div.flex-col.items-end]:items-stretch',
    '@min-[28rem]/fields:[&>[data-field-column]>dt]:min-w-0',
    '@min-[28rem]/fields:[&>[data-field-column]>dt]:break-keep',
    '@min-[28rem]/fields:[&>[data-field-column]>dt]:wrap-anywhere',
    '@min-[28rem]/fields:[&>[data-field-column=pair]]:col-span-2',
    '@min-[28rem]/fields:[&>[data-field-column]]:grid-cols-subgrid',
    '@min-[28rem]/fields:[&>[data-field-column=wide]>dd]:col-start-2',
    '@min-[28rem]/fields:[&>[data-field-column=wide]>dd]:-col-end-1',
  ],
};

// A date field cannot shrink below its value. The container query measures the content box, so 7rem of padding on the
// container raises both column widths by 7rem (to 35rem and 59rem), and the list takes that width back.
const DATE_COLUMNS = { container: 'has-[[data-date-field]]:pr-28', list: 'has-[[data-date-field]]:-mr-28' };

/** `dl` that makes the `FieldRow`s inside it render `dt`/`dd`, so screen readers get the label–value pairs. */
export function FieldList({ children, className, layout, columns = false }: FieldListProps) {
  const useColumns = columns && layout !== 'inline';
  const value = React.useMemo(() => ({ inList: true, layout, columns: useColumns }), [layout, useColumns]);

  return (
    <FieldListContext.Provider value={value}>
      {useColumns ? (
        <div className={cn('@container/fields min-w-0', DATE_COLUMNS.container, className)}>
          <dl className={cn(LAYOUT_CLASSES.columns, DATE_COLUMNS.list)}>{children}</dl>
        </div>
      ) : (
        <dl className={layout === 'inline' ? cn(LAYOUT_CLASSES.inline, className) : className}>{children}</dl>
      )}
    </FieldListContext.Provider>
  );
}
