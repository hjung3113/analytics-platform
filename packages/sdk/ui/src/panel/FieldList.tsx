import * as React from 'react';
import { cn } from '../utils/cn.js';

export interface FieldListProps {
  children: React.ReactNode;
  /** Applied to the sizing container when columns are enabled. */
  className?: string;
  /** `inline`: one wrapping line of label–value pairs (object meta under a title); the rows inside take the inline layout. Default: the rows' own layout. */
  layout?: 'inline';
  /** Opt in to columns based on the list width. Ignored for inline lists. */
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
    '@min-[28rem]/fields:grid @min-[28rem]/fields:items-baseline @min-[28rem]/fields:gap-x-3',
    '@min-[28rem]/fields:grid-cols-[repeat(2,fit-content(7rem)_minmax(0,1fr))]',
    '@min-[52rem]/fields:grid-cols-[repeat(3,fit-content(7rem)_minmax(0,1fr))]',
    '@min-[28rem]/fields:[&>:not([data-field-column=pair])]:col-span-full',
    '@min-[28rem]/fields:[&>[data-field-column]]:grid',
    '@min-[28rem]/fields:[&>[data-field-column]]:px-0',
    '@min-[28rem]/fields:[&>[data-field-column]]:[--field-stack-margin:0px]',
    '@min-[28rem]/fields:[&>[data-field-column]>dd>div.flex-col.items-end]:items-stretch',
    '@min-[28rem]/fields:[&>[data-field-column]>dt]:min-w-0',
    '@min-[28rem]/fields:[&>[data-field-column]>dt]:break-keep',
    '@min-[28rem]/fields:[&>[data-field-column]>dt]:wrap-anywhere',
    '@min-[28rem]/fields:[&>[data-field-column=pair]]:col-span-2',
    '@min-[28rem]/fields:[&>[data-field-column=pair]]:grid-cols-subgrid',
    '@min-[28rem]/fields:[&>[data-field-column=wide]]:grid-cols-[fit-content(7rem)_minmax(0,1fr)]',
  ],
};

/** `dl` that makes the `FieldRow`s inside it render `dt`/`dd`, so screen readers get the label–value pairs. */
export function FieldList({ children, className, layout, columns = false }: FieldListProps) {
  const useColumns = columns && layout !== 'inline';
  const value = React.useMemo(() => ({ inList: true, layout, columns: useColumns }), [layout, useColumns]);

  return (
    <FieldListContext.Provider value={value}>
      {useColumns ? (
        <div className={cn('@container/fields min-w-0', className)}>
          <dl className={cn(LAYOUT_CLASSES.columns)}>{children}</dl>
        </div>
      ) : (
        <dl className={layout === 'inline' ? cn(LAYOUT_CLASSES.inline, className) : className}>{children}</dl>
      )}
    </FieldListContext.Provider>
  );
}
