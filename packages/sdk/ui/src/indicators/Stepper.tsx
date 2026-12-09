import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

type StepId = string | number;

export interface StepperProps {
  steps: readonly { id: StepId; label: ReactNode }[];
  current?: StepId | null;
  completed: readonly StepId[];
  'aria-label': string;
  completedLabel: string;
}

/** Read-only progress through caller-declared steps. Current and completed are independent. */
export function Stepper({ steps, current, completed, 'aria-label': label, completedLabel }: StepperProps) {
  const completedIds = new Set(completed);
  return (
    <ol role="list" aria-label={label} className="flex flex-wrap items-center gap-3 py-1">
      {steps.map(({ id, label: stepLabel }, index) => {
        const active = id === current;
        const done = completedIds.has(id);
        const circleTone = active ? 'border-accent-primary text-accent-primary' : 'border-border-subtle text-text-muted';
        return (
          <li key={`${typeof id}:${id}`} aria-current={active ? 'step' : undefined} className="flex flex-1 items-center gap-2 text-xs">
            <span aria-hidden className={`flex size-6 shrink-0 items-center justify-center rounded-full border ${circleTone}`}>
              {done && !active ? <Check className="size-3" /> : index + 1}
            </span>
            <span className={active ? 'font-semibold text-accent-primary' : 'text-text-secondary'}>
              {stepLabel}
              {done ? <span className="sr-only"> {completedLabel}</span> : null}
            </span>
            {index < steps.length - 1 ? <span aria-hidden className="h-px flex-1 bg-border-subtle" /> : null}
          </li>
        );
      })}
    </ol>
  );
}
