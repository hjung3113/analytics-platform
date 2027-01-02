import { Callout } from '@ap/ui';
import { TriangleAlert } from 'lucide-react';
import type * as React from 'react';

import { ReadAgainButton, type RereadFailure } from '../../../../components/RereadFailedNotice';
import { PUBLISH_ACCESS_COPY } from '../../../../lib/copy/voc-views';

/** Why Publish is off when the read that owns the answer failed. The button keeps its place and focus while that read runs again. */
export function PublishAccessNotice({ failure }: { failure: RereadFailure }): React.ReactElement {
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
