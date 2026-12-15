import { useI18n } from '@ap/kernel';
import type { Text } from '@ap/contracts';
import { StatusBadge, type Tone } from '@ap/ui';
import type { ItemOwner } from '../../endpoints';
import { ownerText, type Axis } from './itemModel';
import { itemBadgeMessages as copy } from '../../messages';

/** Badge tone per state of each axis; the state-change controls take the same tones. */
export const TONE: Record<Axis, Record<string, Tone>> = {
  verification: { not_checked: 'neutral', observed: 'info', verified: 'success', disputed: 'warning' },
  processing: { open: 'info', under_investigation: 'warning', resolved: 'success' },
  publication: { published: 'info', archived: 'neutral' },
};

function labelFor(labels: Readonly<Record<string, Text>>, code: string, tx: (text: Text) => string): string {
  const label = Object.hasOwn(labels, code) ? labels[code] : undefined;
  return label ? tx(label) : code;
}

/** One state axis as a badge that names the axis in text, so the meaning never rests on colour alone (design §7.2: 발행 ≠ 검증). */
export function StateBadge({ axis, value }: { axis: Axis; value: string }) {
  const { tx } = useI18n();
  return <StatusBadge tone={TONE[axis][value] ?? 'neutral'}><span className="font-normal opacity-80">{tx(copy.axis[axis])}</span>&nbsp;{labelFor(copy[axis], value, tx)}</StatusBadge>;
}

/** The three axes side by side, each its own badge (never one merged status). */
export function StateBadges({ item, axes = ['publication', 'verification', 'processing'] }: {
  item: { publicationState: string; verificationState: string; processingState: string }; axes?: readonly Axis[];
}) {
  const value = { publication: item.publicationState, verification: item.verificationState, processing: item.processingState };
  return <span className="inline-flex flex-nowrap items-center gap-1 whitespace-nowrap">{axes.map(axis => <StateBadge key={axis} axis={axis} value={value[axis]} />)}</span>;
}

export function TypeBadge({ code }: { code: string }) {
  const { tx } = useI18n();
  return <span className="inline-flex h-5 items-center whitespace-nowrap rounded-sm border border-border-default px-1.5 text-xs text-text-secondary">{labelFor(copy.type, code, tx)}</span>;
}

/** Owner of an item: a kind chip (모델 / SW) and the model name, or model name / SW version. */
export function OwnerChip({ owner }: { owner: ItemOwner }) {
  const { tx } = useI18n();
  return <span className="inline-flex h-5 max-w-full items-center gap-1 overflow-hidden whitespace-nowrap rounded-sm bg-surface-sunken px-1.5 text-xs text-text-secondary">
    <span className="shrink-0 text-text-muted">{tx(copy.ownerKind[owner.kind])}</span>
    <span className="t-mono truncate text-text-primary" title={ownerText(owner)}>{ownerText(owner)}</span>
  </span>;
}
