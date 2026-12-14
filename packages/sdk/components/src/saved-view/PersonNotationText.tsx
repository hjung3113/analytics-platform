import { cn } from '@ap/ui';
import type { PersonNotation } from './people';

export function PersonNotationText({ notation, place }: { notation: PersonNotation; place: 'row' | 'chip' }) {
  const { parts: [name, remainder], suffixed } = notation;
  const affiliationGap = place === 'row' ? 'gap-x-2' : 'gap-x-1';
  return <span className={cn('flex min-w-0 flex-wrap items-center', !suffixed && affiliationGap)}>
    <span className="max-w-full shrink-0 break-keep wrap-anywhere">{name}</span>
    {suffixed
      ? <span className="min-w-0 max-w-full wrap-anywhere"><span className="whitespace-pre">{remainder[0]}</span>{remainder.slice(1)}</span>
      : <span className="min-w-0 max-w-full wrap-anywhere text-xs text-text-secondary">{remainder}</span>}
  </span>;
}
