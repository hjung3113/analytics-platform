import { cn } from '@ap/ui';
import { useI18n } from '@ap/kernel';
import { absentLabel, type AbsentState } from './chartApplicability';

/** The key of an empty place in the plot: an open bracket and why nothing stands there. No state, no key. */
export function AbsentKey({ states, compact = false }: { states: readonly AbsentState[]; compact?: boolean }) {
  const { lang } = useI18n();
  if (!states.length) return null;
  return <span className={cn('inline-flex shrink-0 items-center gap-1 text-text-secondary', compact ? 'text-tiny' : 'text-xs')}>
    <svg aria-hidden width="12" height="12" className="shrink-0 text-text-muted"><path d="M0 11.5 H12 M0.5 9 V12 M11.5 9 V12" stroke="currentColor" fill="none" /></svg>
    {states.map(state => absentLabel(state, lang)).join(' · ')}
  </span>;
}
