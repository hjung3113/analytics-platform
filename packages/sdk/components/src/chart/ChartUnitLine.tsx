import { cn } from '@ap/ui';
import { UNIT_GAP, unitLineText, type UnitPart } from './chartUnit';

/**
 * Where the line stands. `wrap`: first in a legend row that wraps, where its length must never add a row, so it asks for one slot and grows
 * from there. `stack`: first in a column of keys, as wide as they
 * make it: the length of a unit adds nothing to that column, whose width the plot pays for. `beside`: on one line with the colour ramp, which keeps
 * half of it. `row`: alone over the plot.
 */
const PLACES = {
  wrap: 'min-w-0 max-w-max shrink grow basis-24',
  stack: 'w-0 min-w-full shrink-0',
  beside: 'min-w-0 max-w-1/2 shrink-0',
  row: 'min-w-0',
} as const;

/**
 * The units that no value axis of the picture says, on one line that never wraps. Each unit is shortened by itself, so a long one hides no other,
 * and what it is of gives way before the unit does. The whole text stays in the page for a description and a pointer. `reserve` keeps the line
 * while it has nothing to say.
 */
export function ChartUnitLine({ id, parts, place = 'wrap', reserve = false, as: Tag = 'span' }: {
  id?: string; parts: readonly UnitPart[]; compact?: boolean; place?: keyof typeof PLACES; reserve?: boolean; as?: 'span' | 'li';
}) {
  if (!parts.length && !reserve) return null;
  const text = unitLineText(parts);
  const line = <Tag id={id} data-chart-unit aria-hidden={parts.length ? undefined : true} title={text || undefined}
    className={cn('flex whitespace-pre text-xs text-text-secondary', PLACES[place])}>
    {parts.length === 0 && '\u00a0'}
    {parts.map(({ word, name, joint, unit }, i) => <span key={i} className="flex min-w-0 max-w-max shrink grow basis-0">
      {(i > 0 || word) && <>
        <span className="shrink-0">{i > 0 && UNIT_GAP.trimEnd()}{word && `${i > 0 ? ' ' : ''}${word.trimEnd()}`}</span>
        {(i > 0 || word?.endsWith(' ')) && ' '}
      </>}
      {name && <span className="min-w-0 shrink-999 truncate">{name}</span>}
      {joint?.trim() && <span className="shrink-0">{joint.trimEnd()}</span>}
      {joint?.endsWith(' ') && ' '}
      <span className="min-w-0 truncate">{unit}</span>
    </span>)}
  </Tag>;
  return place === 'row' ? <div className="shrink-0 px-4 pt-2">{line}</div> : line;
}
