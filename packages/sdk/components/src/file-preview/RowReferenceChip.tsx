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
  /** Omit it when the file cannot be opened now. The chip is then plain text. */
  onOpen?: (() => void) | undefined;
}

export function RowReferenceChip({ fileName, deleted, sheet, rowFrom, rowTo, onOpen }: RowReferenceChipProps) {
  const m = useMessages(FILE_PREVIEW_MESSAGES);
  const range = m('rowRange', { from: rowFrom, to: rowTo });
  const name = deleted ? m('deletedFile') : fileName ?? m('unnamedFile');
  const fileLabel = [name, deleted ? null : sheet].filter(Boolean).join(' · ');
  const label = `${fileLabel} · ${range}`;
  const openable = !deleted && !!onOpen;
  return <Badge variant={deleted ? 'outline' : 'secondary'} className="relative max-w-full">
    <span aria-hidden={openable} className={cn('flex min-w-0 items-center gap-1 font-normal', deleted && 'text-text-muted')}>
      <Quote className="size-3 shrink-0 text-text-muted" aria-hidden />
      <span className="flex min-w-0">
        <span className="min-w-0 truncate break-keep">{fileLabel}</span>
        <span className="shrink-0 whitespace-pre">{' · '}<span>{range}</span></span>
      </span>
    </span>
    {openable && <button type="button" aria-label={label} onClick={onOpen}
      className="absolute inset-0 rounded-full focus-visible:outline-2 focus-visible:outline-focus-ring" />}
  </Badge>;
}
