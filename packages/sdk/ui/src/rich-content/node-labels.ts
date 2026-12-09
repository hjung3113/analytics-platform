// Clipboard cells include view labels. UI-03's plain-text.ts instead counts these
// atoms as zero because their labels are resolved at view time, outside stored text.
type LabelResolver = (id: string) => string | null | undefined;

export interface TableCopyLabels {
  resolveMentionLabel?: LabelResolver | undefined;
  resolveAttachmentName?: LabelResolver | undefined;
}

const attachmentFallback = 'attachment';

export function mentionLabel(actorId: unknown, resolve?: LabelResolver): string {
  const label = typeof actorId === 'string' && actorId ? resolve?.(actorId) : null;
  return `@${label || '멘션'}`;
}

export function attachmentLabel(name?: string | null, id?: string | null): string {
  return name || id || attachmentFallback;
}

export function imageLabel(id: string, resolve?: LabelResolver): string {
  return resolve?.(id) ?? attachmentFallback;
}
