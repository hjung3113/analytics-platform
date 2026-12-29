import { TaskRequestDraftCard } from '../../../cross-system/request-task/TaskRequestDraftCard';
import { findingEvidenceSummaryDefault } from '../../../cross-system/request-task/evidence-summary';
import { captureApiSession } from '../../../../lib/api/client';
import { errorMapper } from '../../../../lib/api/errorMapper';
import type { ApiError } from '../../../../lib/api/types';
import { useIdempotencyKey } from '../../../../lib/api/useIdempotencyKey';
import { TASK_REQUEST_COPY } from '../../../../lib/copy/task-requests';
import { useHostNotice, useHostSeam } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import type { FindingDto } from '@ap/feature-shared';
import type { FormExitRef } from '@ap/ui';
import type * as React from 'react';
import { useRequestTaskFromFinding } from '../../hooks/useRequestTaskFromFinding';
import { useFindingReadBusy } from '../../hooks/useFindingReadBusy';

export interface FindingRequestTaskDraftHostProps {
  findingId: string;
  finding: FindingDto | undefined;
  open: boolean;
  canSubmit?: boolean;
  onClose: () => void;
  /** Holds the draft's exit request, for an owner that can replace the draft itself. */
  leave?: FormExitRef | undefined;
}

function FindingRequestTaskDraftSubmission({
  finding,
  idempotencyKey,
  markConsumed,
  onClose,
  leave,
  canSubmit,
}: {
  finding: FindingDto;
  idempotencyKey: string;
  markConsumed: () => void;
  onClose: () => void;
  leave: FormExitRef | undefined;
  canSubmit: boolean;
}): React.ReactElement {
  const { canLink, notifyError, useNavigate } = useHostSeam();
  const navigate = useNavigate?.();
  const { notify } = useHostNotice();
  const isSessionCurrent = captureApiSession();
  const recordReading = useFindingReadBusy(finding.id);
  const mutation = useRequestTaskFromFinding({
    findingId: finding.id,
    idempotencyKey,
    onSuccess: (request) => {
      markConsumed();
      const to = searchHref('/tasks', { view: 'requests', param: request.id });
      notify({
        tone: 'success',
        message: TASK_REQUEST_COPY.created,
        durationMs: Number.POSITIVE_INFINITY,
        ...(navigate !== undefined && canLink(to)
          ? {
              action: {
                label: TASK_REQUEST_COPY.openRequest,
                onAction: () => { if (isSessionCurrent()) navigate(to); },
              },
            }
          : {}),
      });
    },
    onError: (err: ApiError) => {
      notifyError(errorMapper(err.envelope).message);
    },
  });
  const busy = mutation.isPending || recordReading;

  return (
    <TaskRequestDraftCard
      sourceKind="Finding"
      sourceDisplayId={finding.display_id}
      evidenceSummaryDefault={findingEvidenceSummaryDefault(finding)}
      isSubmitting={busy}
      canSubmit={canSubmit}
      source={{ type: 'finding', id: finding.id }}
      onClose={onClose}
      leave={leave}
      onSubmit={(values) => {
        if (!canSubmit || busy) return;
        mutation.mutate(values, {
          onSuccess: () => {
            if (isSessionCurrent()) onClose();
          },
        });
      }}
    />
  );
}

export function FindingRequestTaskDraftHost({
  findingId,
  finding,
  open,
  onClose,
  leave,
  canSubmit = true,
}: FindingRequestTaskDraftHostProps): React.ReactElement | null {
  const { key, markConsumed } = useIdempotencyKey();

  if (!open || !finding || finding.id !== findingId) return null;

  return (
    <FindingRequestTaskDraftSubmission
      key={findingId}
      finding={finding}
      idempotencyKey={key}
      markConsumed={markConsumed}
      onClose={onClose}
      leave={leave}
      canSubmit={canSubmit}
    />
  );
}
