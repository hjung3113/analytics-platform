import { useEffect, useId, useRef, type ReactNode } from 'react';
import { CircleAlert, RotateCcw } from 'lucide-react';
import { useI18n } from '@ap/kernel';
import type { Text } from '@ap/contracts';
import { Button, StatusBadge } from '@ap/ui';
import { T } from './text';

/** The column scrolls, so what a choice brings up can start below its visible part. jsdom has no `scrollIntoView`. */
export const reveal = (node: HTMLElement | null) => { node?.scrollIntoView?.({ block: 'nearest' }); };

export function Reasons({ reasons, id, children }: { reasons: readonly Text[]; id?: string; children?: ReactNode }) {
  const { tx } = useI18n();
  return <div role="alert" id={id} className="flex items-start gap-1.5 text-xs text-text-danger-label break-keep">
    <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
    <div className="grid gap-1">{reasons.map(reason => <p key={reason.ko}>{tx(reason)}</p>)}{children}</div>
  </div>;
}

/** One item: its name and hint, «바꿈» with the way back, its choices, and a failed save beside them. */
export function Setting({ item, name, hint, changed, onReset, problem, onAgain, children }: {
  item: string; name: string; hint: string; changed: boolean; onReset: () => void; problem: string | null; onAgain: () => void; children: ReactNode;
}) {
  const { tx } = useI18n();
  const id = useId();
  const box = useRef<HTMLElement>(null);
  // «기본값으로» and «다시 저장» go away when they are used, so the focus moves to the choice now in use.
  const used = useRef(false);
  useEffect(() => {
    if (!used.current) return;
    used.current = false;
    box.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
  });
  return <section ref={box} data-setting={item} aria-labelledby={id} className="grid gap-3 py-4 first:pt-0 last:pb-0">
    <div className="flex min-h-8 items-start justify-between gap-3">
      <div className="grid gap-0.5"><h3 id={id} className="t-card-title">{name}</h3><p className="text-xs text-text-secondary break-keep">{hint}</p></div>
      {changed && <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
        <StatusBadge tone="info">{tx(T.changed)}</StatusBadge>
        <Button type="button" variant="ghost" size="sm" aria-label={tx(T.resetOf).replace('{item}', name)} onClick={() => { used.current = true; onReset(); }}><RotateCcw className="size-3.5" aria-hidden />{tx(T.reset)}</Button>
      </span>}
    </div>
    {children}
    {problem && <div ref={reveal} role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-danger-label break-keep">
      <div className="flex min-w-0 items-start gap-1.5"><CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden /><span id={`${id}-problem`} className="min-w-0 break-words">{problem}</span></div>
      <Button type="button" variant="secondary" size="sm" aria-describedby={`${id}-problem`} onClick={() => { used.current = true; onAgain(); }}>{tx(T.again)}</Button>
    </div>}
  </section>;
}
