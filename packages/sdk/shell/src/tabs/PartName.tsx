import { cn } from '@ap/ui';
import type { TabPart } from './tabNames';

/** One screen of a tab as a card or a tab of a pane names it. Only the name of the menu is cut, at `width`: its place and its period tell it from another. */
export function PartName({ part: { title, place, period }, width }: { part: TabPart; width: string }) {
  return <>
    <span className={cn('truncate', place || period ? 'max-w-40' : width)}>{title}</span>
    {[place, period].map((text, key) => text && <span key={key} className="shrink-0 whitespace-nowrap text-caption font-normal text-text-muted">{text}</span>)}
  </>;
}
