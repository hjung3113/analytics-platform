import { Button } from '@ap/ui';
import type * as React from 'react';

const LINE = 'flex items-center justify-center gap-2 text-sm text-text-muted';

/**
 * Stands above a detail that stays on screen after a failed re-read. It is announced and never takes focus (#4757).
 * It sticks to the top of the scroll area for as long as its parent box is in view, so draw it as a child of the box that holds
 * the whole detail. It is 4px wider than the content on each side, over focus rings and letter edges that stand out of it.
 * `framed`: the host draws it outside the scroll area, on a surface of its own.
 */
export function RereadFailedNotice({ onRetry, framed = false }: { onRetry: () => void; framed?: boolean }): React.ReactElement {
  return (
    <div
      role="alert"
      className={
        framed ? LINE : `sticky top-[var(--page-sticky-offset,0px)] z-20 -mx-1 mb-2 shrink-0 border-b border-border-subtle bg-surface-card px-1 py-2 ${LINE}`
      }
    >
      <span>데이터를 불러오지 못했습니다.</span>
      <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
        다시 시도
      </Button>
    </div>
  );
}
