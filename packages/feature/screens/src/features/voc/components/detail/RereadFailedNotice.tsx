import { Button } from '@ap/ui';
import type * as React from 'react';

/** Stands above a detail that stays on screen after a failed re-read. It is announced and never takes focus (#4757). */
export function RereadFailedNotice({ onRetry }: { onRetry: () => void }): React.ReactElement {
  return (
    <div role="alert" className="flex items-center justify-center gap-2 py-2 text-sm text-text-muted">
      <span>데이터를 불러오지 못했습니다.</span>
      <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
        다시 시도
      </Button>
    </div>
  );
}
