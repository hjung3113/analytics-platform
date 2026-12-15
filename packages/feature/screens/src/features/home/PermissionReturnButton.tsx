import { useId } from 'react';
import { Button } from '@ap/ui';

export function PermissionReturnButton({ label, selectionNotice, disabled, onClick }: {
  label: string;
  selectionNotice: string | undefined;
  disabled?: boolean;
  onClick: () => void;
}) {
  const noticeId = useId();
  const notice = disabled ? undefined : selectionNotice;
  return <Button type="button" variant="secondary" size="sm" disabled={disabled}
    aria-describedby={notice ? noticeId : undefined} onClick={onClick}>
    {label}
    {notice && <span id={noticeId} aria-hidden="true" className="text-xs whitespace-normal">{notice}</span>}
  </Button>;
}
