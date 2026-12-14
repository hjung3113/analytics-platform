import * as React from 'react';
import { cn } from '../utils/cn.js';
import { FieldListContext } from './FieldList.js';

export interface FieldRowProps {
  label: React.ReactNode;
  children: React.ReactNode;
  inset?: 'default' | 'none';
  /** `detail`: the detail-panel property list — 9rem label column, divided rows, string labels fold at camelCase, tabular values (#891).
   * `inline`: a muted small label beside its value, for one wrapping meta line (#2300); a `FieldList layout="inline"` sets it for its rows. */
  layout?: 'default' | 'property' | 'detail' | 'inline';
  /** The value is an identifier or code: monospace instead of tabular figures. */
  mono?: boolean;
  /** Span the whole list in column layouts, for a narrative value. */
  wide?: boolean;
  className?: string;
}

const INSET_CLASSES = {
  default: '',
  none: 'px-0',
} as const;

const LAYOUT_CLASSES = {
  default: '',
  property: 'grid grid-cols-[min(120px,25%)_minmax(0,1fr)] items-start gap-3 px-0 [&>div]:text-left',
} as const;

// A long technical key folds at camelCase word boundaries instead of dropping its last character. <wbr> is a break opportunity only —
// textContent and the accessible name stay the original string.
function foldedLabel(label: string): React.ReactNode {
  return label.split(/(?<=[a-z])(?=[A-Z])/).map((part, i) => (
    <React.Fragment key={i}>{i > 0 && <wbr />}{part}</React.Fragment>
  ));
}

export function FieldRow({
  label,
  children,
  inset = 'default',
  layout: layoutProp,
  mono = false,
  wide = false,
  className,
}: FieldRowProps) {
  const { inList, layout: listLayout, columns } = React.useContext(FieldListContext);
  const layout = layoutProp ?? listLayout ?? 'default';
  const columnKind = wide ? 'wide' : 'pair';
  const column = columns && layoutProp === undefined ? columnKind : undefined;
  const Label = inList ? 'dt' : 'span';
  const Value = inList ? 'dd' : layout === 'inline' ? 'span' : 'div';
  if (layout === 'inline') {
    // The value wraps instead of truncating: an inline meta line never hides part of a value.
    return (
      <div className={cn('inline-flex min-w-0 items-baseline gap-1.5', className)}>
        <Label className="shrink-0 text-xs text-text-muted">{label}</Label>
        <Value className={cn('m-0 min-w-0 break-words text-sm text-text-primary', mono ? 't-mono' : 'tabular')}>{children}</Value>
      </div>
    );
  }
  if (layout === 'detail') {
    return (
      <div className={cn('grid grid-cols-[9rem_1fr] gap-3 border-b border-border-subtle py-1.5 text-sm last:border-0', className)}>
        <Label className="min-w-0 break-words text-text-muted">{typeof label === 'string' ? foldedLabel(label) : label}</Label>
        <Value className={mono ? 't-mono' : 'tabular'}>{children}</Value>
      </div>
    );
  }
  return (
    <div
      data-field-column={column}
      data-field-inset={column !== undefined && inset === 'default' ? 'default' : undefined}
      className={cn(
        'flex justify-between gap-3 px-4 py-2 text-sm',
        layout === 'default' ? [
          'items-baseline',
          // Standalone controls keep the centered alignment of the single-column row.
          'has-[>:last-child>:is(button,input,select,textarea,[role=button],[role=combobox],.t-badge):only-child]:items-center',
        ] : 'items-center',
        INSET_CLASSES[inset],
        LAYOUT_CLASSES[layout],
        // The property layout left-aligns a div value; inside a FieldList the value is a dd.
        inList && layout === 'property' && '[&>dd]:text-left',
        className,
      )}
    >
      <Label className={cn('text-text-muted shrink-0', layout === 'property' && 'break-keep wrap-anywhere')}>{label}</Label>
      <Value className={cn(
        'min-w-0 break-keep wrap-anywhere text-text-primary',
        layout === 'default' ? [
          'text-left',
          // Short stack items hug the row end. Items that wrap fill the available width and keep their left alignment.
          // A column drops the margin; the align-self keeps the same content width there instead of stretching.
          '[&>:is(div,span).flex-col>*,&>:is(ul,ol)>li,&>div:has(+div),&>div+div]:[margin-inline-start:var(--field-stack-margin,auto)]',
          '[&>:is(div,span).flex-col>*]:[align-self:var(--field-stack-align,auto)]',
          // A shared piece that nests its stack deeper marks it with data-field-stack.
          '[&_[data-field-stack]>*]:[margin-inline-start:var(--field-stack-margin,auto)]',
          '[&_[data-field-stack]>*]:[align-self:var(--field-stack-align,auto)]',
          '[&>:is(ul,ol)>li,&>div:has(+div),&>div+div]:w-fit',
        ] : 'text-right',
        mono && 't-mono',
        inList && 'm-0',
      )}>{children}</Value>
    </div>
  );
}
