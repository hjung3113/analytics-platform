import { useMessages, usePlatformSelector } from '@ap/kernel';
import { File } from 'lucide-react';
import { FILE_ATTACH_MESSAGES } from './messages';

export type FileLinkProps =
  | { id: string; name: string; displayName?: string | undefined; deleted?: boolean }
  | { deleted: true; id?: string; name?: string | null };

export function FileLink(props: FileLinkProps) {
  const adapter = usePlatformSelector(platform => platform.adapter);
  const m = useMessages(FILE_ATTACH_MESSAGES);
  if (props.deleted) return <span>{m('fileDeleted')}</span>;

  const { id, name, displayName = name } = props;
  const href = adapter.fileDownloadHref?.(id) ?? null;
  return <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
    <File aria-hidden="true" className="size-3.5 shrink-0 text-text-muted" />
    {href
      ? <a href={href} download={name} title={displayName} className="min-w-0 truncate text-accent-primary hover:underline">{displayName}</a>
      : <span title={displayName} className="min-w-0 truncate">{displayName}</span>}
  </span>;
}
