import { X } from 'lucide-react';
import type { VocComposeContext } from '@ap/kernel';
import { useRowRemoval } from '@ap/ui';
import type { VocDrawerController } from './VocDrawer';

/** The screen details that go with the VOC, each with its own remove button. */
export default function VocChips({ voc, items, label, remove }: {
  voc: Pick<VocDrawerController, 'heading' | 'removeChip'>; items: VocComposeContext['items']; label: string; remove: string;
}) {
  const removal = useRowRemoval(voc.heading);
  return (
    <section aria-label={label} className="shrink-0 border-b border-border-subtle px-4 py-2">
      <p className="mb-1 text-caption text-text-muted">{label}</p>
      <ul className="flex flex-wrap gap-1.5">
        {items.map(item => <li key={item.id} className="min-w-0 max-w-full">
          <button ref={removal.control(item.id)} type="button" data-chip-id={item.id} aria-label={`${item.label}: ${item.value} ${remove}`} onClick={() => voc.removeChip(item.id)}
            className="inline-flex max-w-full items-center gap-1 rounded-pill border border-border-default bg-surface-card px-2 py-0.5 text-caption hover:bg-surface-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
            <span className="text-text-muted">{item.label}</span><span className="min-w-0 truncate">{item.value}</span><X className="size-3 shrink-0" aria-hidden />
          </button>
        </li>)}
      </ul>
    </section>
  );
}
