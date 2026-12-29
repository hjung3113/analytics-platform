// VocStageLine — the reporter-facing progress stages of a VOC. The current one is the status badge itself, so the
// status is said once. Shared by the public detail and the reporter's own detail so both read the same.

import { REPORTER_FACING_STATUS_ALL, REPORTER_STATUS_LABELS } from '../../../../lib/copy/reporter-status-labels';
import { ReporterStatusBadge } from '../../../../ui/index';
import type * as React from 'react';

// `reopened` is a step back, not a stage of its own: it sits at the reviewing stage, under its own label.
const STAGES = REPORTER_FACING_STATUS_ALL.filter((status) => status !== 'reopened');

export function VocStageLine({ status }: { status: (typeof REPORTER_FACING_STATUS_ALL)[number] }): React.ReactElement {
  const stage = status === 'reopened' ? 'reviewing' : status;
  return (
    <ol aria-label="진행 단계" className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {STAGES.map((item) => (
        <li key={item} aria-current={item === stage ? 'step' : undefined}>
          {item === stage ? <ReporterStatusBadge status={status} /> : REPORTER_STATUS_LABELS[item]}
        </li>
      ))}
    </ol>
  );
}
