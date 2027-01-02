import { Callout } from '@ap/ui';
import { TriangleAlert } from 'lucide-react';
import type * as React from 'react';

import { ReadAgainButton } from '../../../../components/RereadFailedNotice';
import { PUBLISH_ACCESS_COPY } from '../../../../lib/copy/voc-views';
import type { PublishAccess } from '../../hooks/usePublicUpdateAccess';

/**
 * Why Publish is off: no permission for the System, or the read that owns the answer failed. The button keeps its place and focus while
 * that read runs again. While a check only runs there is nothing to say.
 */
export function PublishAccessNotice({ access: { state, failure } }: { access: PublishAccess }): React.ReactElement | null {
  if (failure === null) {
    return state === 'lost'
      ? <p role="status" className="mt-2 break-keep px-1 text-xs text-text-secondary">{PUBLISH_ACCESS_COPY.lost}</p>
      : null;
  }
  return (
    <div className="mt-2 px-1" role={failure.retrying ? 'status' : 'alert'}>
      <Callout
        tone="amber"
        icon={<TriangleAlert size={12} aria-hidden />}
        action={<div className="-my-1.5 flex"><ReadAgainButton failure={failure} label={PUBLISH_ACCESS_COPY.retry} /></div>}
      >
        <span key={failure.count} className="break-keep">{failure.retrying ? PUBLISH_ACCESS_COPY.checking : PUBLISH_ACCESS_COPY.failed}</span>
      </Callout>
    </div>
  );
}
