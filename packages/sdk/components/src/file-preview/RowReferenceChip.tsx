import { useMessages } from '@ap/kernel';
import { Badge, cn } from '@ap/ui';
import { Quote } from 'lucide-react';
import { FILE_PREVIEW_MESSAGES } from './messages';

export interface RowReferenceChipProps {
  fileName: string | null;
  deleted: boolean;
  sheet: string | null;
  rowFrom: number;
  rowTo: number;
  onOpen: () => void;
}

export function RowReferenceChip({ fileName, deleted, sheet, rowFrom, rowTo, onOpen }: RowReferenceChipProps) {
  const m = useMessages(FILE_PREVIEW_MESSAGES);
  const range = m('rowRange', { from: rowFrom, to: rowTo });
  const name = deleted ? m('deletedFile') : fileName ?? m('unnamedFile');
  const label = [name, deleted ? null : sheet, range].filter(Boolean).join(' · ');
  return <Badge variant={deleted ? 'outline' : 'secondary'} className="relative max-w-full">
    <span aria-hidden={!deleted} className={cn('flex min-w-0 items-center gap-1 font-normal', deleted && 'text-text-muted')}>
      <Quote className="size-3 shrink-0 text-text-muted" aria-hidden />
      <span className="min-w-0 truncate break-keep">{label}</span>
    </span>
    {!deleted && <button type="button" aria-label={label} onClick={onOpen}
      className="absolute inset-0 rounded-full focus-visible:outline-2 focus-visible:outline-focus-ring" />}
  </Badge>;
}
