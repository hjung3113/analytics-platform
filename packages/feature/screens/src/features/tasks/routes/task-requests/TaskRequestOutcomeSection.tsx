import { RESPONSIBILITY_COPY } from '../../../../lib/copy/tasks';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { TaskRequestDto } from '@ap/feature-shared';
import { PanelSectionTitle, personFallbackLabel } from '@ap/ui';
import type * as React from 'react';

import { TaskRequestLinkedTask } from './TaskRequestLinkedTask';
import { TaskRequestBadge } from './TaskRequestRow';

export function TaskRequestOutcomeSection({
  headingRef,
  item,
  reviewerName,
  taskForOutcome,
}: {
  headingRef?: React.Ref<HTMLHeadingElement>;
  item: TaskRequestDto;
  reviewerName: string | undefined;
  taskForOutcome: { id: string; title: string; display_id: string } | null;
}) {
  return (
    <section data-anchor="outcome" className="border-t border-border-subtle px-4 py-4">
      <PanelSectionTitle ref={headingRef} tabIndex={-1}>
        결정 요약
      </PanelSectionTitle>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <TaskRequestBadge status={item.status} />
          <span className="text-xs text-text-muted">
            {RESPONSIBILITY_COPY.decider}{' '}
            <strong className="text-text-secondary">
              {personFallbackLabel({ id: item.reviewer_actor_id, displayName: reviewerName })}
            </strong>
            {item.decided_at && <> · <FeatureTimestamp at={item.decided_at} notation="summary" /></>}
          </span>
        </div>
        {item.decision_reason && (
          <div className="rounded border border-border-subtle bg-surface-card px-3 py-2">
            <span className="text-xs text-text-muted">사유</span>
            <p className="mt-1 whitespace-pre-wrap text-sm text-text-primary">
              {item.decision_reason}
            </p>
          </div>
        )}
        {item.status === 'converted' && taskForOutcome && (
          <div className="flex flex-col gap-1">
            <span className="text-xs text-text-muted">연결된 Task</span>
            <TaskRequestLinkedTask task={taskForOutcome} />
          </div>
        )}
      </div>
    </section>
  );
}
