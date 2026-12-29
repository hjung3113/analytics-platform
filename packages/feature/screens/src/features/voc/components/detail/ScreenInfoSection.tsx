// ScreenInfoSection — the screen a VOC was filed from (`screen_context`, #4694), below the body of the staff detail and of the
// reporter's own. It is what the reporter's browser sent, not evidence, and the link gives no permission: the target checks its reader.

import type { VocDetailEnvelope } from '@ap/feature-shared';
import { Button, FieldList, FieldRow, PanelSectionTitle } from '@ap/ui';
import * as React from 'react';
import { VOC_SCREEN_INFO_COPY } from '../../../../lib/copy/voc';

/** Conditions shown before the rest folds; one or two more are not worth a press. */
const FIRST_CONDITIONS = 3;
const MIN_FOLDED = 3;
/** A value longer than this takes the whole row where the list has columns. */
const WIDE_VALUE = 40;
/** A value longer than this (a stored one can reach 64 Ki characters) always starts folded. */
const LONG_VALUE = 200;

type ScreenContext = NonNullable<VocDetailEnvelope['screen_context']>;

type ConditionRow = ScreenContext['items'][number] & { id: string; folded: boolean };

/**
 * The items in stored order, with the ones that start folded marked. An item is known by its position: two may have the same label.
 * Labels are in the reporter's language, so the Trace ID is found by its value.
 */
function conditionRows(items: ScreenContext['items'], traceId: string | null | undefined): ConditionRow[] {
  const long: number[] = [];
  const short: number[] = [];
  items.forEach(({ value }, index) => {
    if (value === traceId) return;
    (value.length > LONG_VALUE ? long : short).push(index);
  });
  const rest = short.slice(FIRST_CONDITIONS);
  const folded = new Set(long.length + rest.length >= MIN_FOLDED ? [...long, ...rest] : long);
  return items.map((item, index) => ({ ...item, id: String(index), folded: folded.has(index) }));
}

function Row({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    // A stored label can be long too: it wraps instead of pushing the value out of the panel.
    <FieldRow label={<span className="block max-w-40 wrap-anywhere">{label}</span>} inset="none" wide={value.length > WIDE_VALUE} className="[&>dd]:user-text">
      {value === '' ? <span className="text-text-muted">{VOC_SCREEN_INFO_COPY.emptyValue}</span> : value}
    </FieldRow>
  );
}

export interface ScreenInfoSectionProps {
  voc: Pick<VocDetailEnvelope, 'screen_context' | 'trace_id'>;
  className?: string;
}

/** Draws nothing when the VOC carries no screen info. Mount it with the VOC ID as key: the opened list belongs to one VOC. */
export function ScreenInfoSection({ voc, className }: ScreenInfoSectionProps): React.ReactElement | null {
  const [open, setOpen] = React.useState(false);
  const listId = React.useId();
  const info = voc.screen_context;
  if (!info || (info.screen === null && info.items.length === 0 && info.path === null)) return null;

  const { screen, items, path } = info;
  const rows = conditionRows(items, voc.trace_id);
  return (
    <section className={className}>
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <PanelSectionTitle className="mb-0">{VOC_SCREEN_INFO_COPY.title}</PanelSectionTitle>
        {path !== null && (
          <Button asChild variant="ghost" size="sm">
            <a href={path} target="_blank" rel="noopener noreferrer">{VOC_SCREEN_INFO_COPY.open}</a>
          </Button>
        )}
      </div>
      {(screen !== null || items.length > 0) && (
        <div id={listId}>
          <FieldList>
            {screen !== null && <Row label={VOC_SCREEN_INFO_COPY.screen} value={screen} />}
            {rows.map(({ id, label, value, folded }) => (open || !folded) && <Row key={id} label={label} value={value} />)}
          </FieldList>
        </div>
      )}
      {rows.some((row) => row.folded) && (
        <div className="flex justify-center py-2">
          <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
            {open ? VOC_SCREEN_INFO_COPY.less : VOC_SCREEN_INFO_COPY.more}
          </Button>
        </div>
      )}
    </section>
  );
}
